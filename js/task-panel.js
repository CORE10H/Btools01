/* =====================================================================
   タスクパネル：DONE MORE の玄関（2026-12-29）
   設計：docs/core/claude_ダッシュボードパネル群_仕様書.md「タスク/ToDo」

   - 見るだけのパネル。データを変えるのは常に DONE MORE の中（＝「チェックしたのに反映されない」が起きない）
   - 締切が近い順にプロジェクトのカード（16:9の画像）を並べる。1枚目だけ大きい。完了したものは最後
   - カードを押すと DONE MORE がStageに開き、そのタスクが選ばれた状態になる
   - 中身は DONE MORE が送ってくる要約の控え（この端末だけの sideops_taskpanel。同期しない）。本体は DONE MORE のDBを直接読まない
   - 控えの作り直し：SIDE-OPSを開いたとき・同期で DONE MORE のデータを受け取ったときに、見えない iframe で
     apps/done-more.html?panel=1 を開いて送らせ、終わったら消す

   フールプルーフ：
     1) DONE MORE をまだ使っていない端末では、裏で開かない（空のDBを作らない）
     2) 受け付けるのは、Stageに開いている DONE MORE か、自分で開いた見えない iframe からだけ。値は1つずつ確かめる
     3) 文字は textContent だけ。画像は大きさと種類を確かめる
     4) 裏の iframe は20秒で必ず消す
     （締切の知らせのフールプルーフは「締切の知らせ」に書いた）
     5) DONE MORE がもう開いていれば開き直さない（入力中の内容を消さない）
   ===================================================================== */
(() => {
  'use strict';

  const list = document.getElementById('tpList');
  if (!list) return;
  const SRC = 'apps/done-more.html';
  const APP_DB = 'sideops_donemore';
  const DB_NAME = 'sideops_taskpanel';
  const STORE = 'kv';
  const HIDDEN_MS = 20000;
  const PENDING_MS = 5 * 60 * 1000; // 開いた直後の同期を待つことがあるので長め
  const SOON_DAYS = 3;              // DONE MORE のカードと同じ
  const IMG_MAX = 400 * 1024;

  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  let items = [];             // 要約
  const imgs = new Map();     // プロジェクトのid → { key, blob, url }
  let loaded = false;
  let pending = null;         // 開いたら選ぶ項目
  let hidden = null;          // 裏の iframe
  const PLAN_SRC = 'apps/backroom.html'; // 公開計画（公開日。2026-12-29）
  const PLAN_DAYS = 31;       // これより先の公開日は、まだ並べない
  let pendingPlan = null;
  // 札から開けるアプリ（データの持ち主）。kind は、それぞれのアプリが受け取って開く
  const OWNERS = { donemore: { src: SRC, name: 'DONE MORE' }, manuscript: { src: 'apps/manuscript.html', name: 'MANUSCRIPT' }, recon: { src: 'apps/recon.html', name: 'RECON' }, backroom: { src: PLAN_SRC, name: 'BACKROOM' } };
  let pendingItem = null;     // 開いたら出す項目 { at, src, item }
  function cleanItem(v) {
    if (!v || typeof v !== 'object' || typeof v.kind !== 'string') return null;
    const o = { kind: v.kind.slice(0, 20) };
    ['id', 'workId'].forEach((k) => { if (typeof v[k] === 'string') o[k] = v[k].slice(0, 80); });
    return o;
  }

  /* ===================== 控えの保存 ===================== */
  let dbP = null;
  const openDb = () => dbP || (dbP = new Promise((resolve, reject) => {
    const q = indexedDB.open(DB_NAME, 1);
    q.onupgradeneeded = () => q.result.createObjectStore(STORE, { keyPath: 'key' });
    q.onsuccess = () => { q.result.onversionchange = () => { q.result.close(); dbP = null; }; resolve(q.result); };
    q.onerror = () => { dbP = null; reject(q.error); };
  }));
  async function save(fn) {
    try {
      const d = await openDb();
      await new Promise((res, rej) => { const t = d.transaction(STORE, 'readwrite'); fn(t.objectStore(STORE)); t.oncomplete = res; t.onerror = t.onabort = () => rej(t.error); });
    } catch (e) { console.warn('タスクパネルの控えを保存できませんでした', e); }
  }
  async function load() {
    try {
      const d = await openDb();
      const rows = await new Promise((res, rej) => { const q = d.transaction(STORE).objectStore(STORE).getAll(); q.onsuccess = () => res(q.result || []); q.onerror = () => rej(q.error); });
      if (!loaded) {
        rows.forEach((r) => {
          if (r.key === 'feed') items = clean(r.projects) || [];
          else if (r.key.startsWith('img:') && r.blob instanceof Blob) setImg(r.key.slice(4), r.imgKey, r.blob);
        });
        loaded = rows.some((r) => r.key === 'feed');
      }
    } catch (e) { console.warn('タスクパネルの控えを読めませんでした', e); }
    render();
  }
  function setImg(id, key, blob) {
    const old = imgs.get(id);
    if (old) URL.revokeObjectURL(old.url);
    imgs.set(id, { key, blob, url: URL.createObjectURL(blob) });
  }

  /* ===================== 受け取る ===================== */
  const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
  const num = (v) => (Number.isInteger(v) && v >= 0 && v < 1e6 ? v : 0);
  function clean(a) {
    if (!Array.isArray(a)) return null;
    return a.slice(0, 500).filter((p) => p && typeof p.id === 'string' && p.id).map((p) => ({
      id: p.id.slice(0, 80), name: str(p.name, 80) || '（名前なし）', due: /^\d{4}-\d{2}-\d{2}$/.test(p.due) ? p.due : '', taskId: str(p.taskId, 80), task: str(p.task, 80),
      done: num(p.done), total: num(p.total), complete: p.complete === true, color: /^#[0-9a-f]{6}$/i.test(p.color) ? p.color : '', order: num(p.order), img: str(p.img, 300),
      dues: (Array.isArray(p.dues) ? p.dues : []).slice(0, 21).filter((x) => x && /^\d{4}-\d{2}-\d{2}$/.test(x.date)).map((x) => ({ id: str(x.id, 80), title: str(x.title, 80), date: x.date })),
    }));
  }
  const reply = (win, msg) => { try { win.postMessage({ version: 1, ...msg }, location.origin && location.origin !== 'null' ? location.origin : '*'); } catch (e) { /* 閉じたあと */ } };
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.version !== 1 || typeof m.type !== 'string') return;
    const H = window.SideOpsHost;
    // アプリの中の札（「DONE MORE ›」など）：そのデータの持ち主のアプリの、その項目を開く（2026-12-30）
    if (m.type === 'sideops:open-item') {
      const from = H && H.stageSrcOf(e.source), item = cleanItem(m.item);
      if (item && Object.values(OWNERS).some((o) => o.src === from) && Object.prototype.hasOwnProperty.call(OWNERS, m.app)) openItem({ clientX: innerWidth / 2, clientY: innerHeight / 2 }, m.app, item);
      return;
    }
    if (!m.type.startsWith('sideops:panel-')) return;
    if (m.type === 'sideops:panel-ready' && H && pendingItem && H.stageSrcOf(e.source) === pendingItem.src) {
      const t = pendingItem; pendingItem = null; pending = null; pendingPlan = null;
      if (Date.now() - t.at < PENDING_MS) reply(e.source, { type: 'sideops:panel-open', item: t.item });
      return;
    }
    if (m.type === 'sideops:panel-ready' && H && H.stageSrcOf(e.source) === PLAN_SRC) {
      const t = pendingPlan; pendingPlan = null;
      if (t && Date.now() - t.at < PENDING_MS) reply(e.source, { type: 'sideops:panel-open', planId: t.id });
      return;
    }
    const fromHidden = !!hidden && e.source === hidden.contentWindow;
    if (!fromHidden && !(H && H.stageSrcOf(e.source) === SRC)) return;
    if (m.type === 'sideops:panel-feed' && m.panel === 'tasks') {
      const next = m.data && clean(m.data.projects);
      if (!next) return;
      items = next; loaded = true;
      const live = new Set(items.filter((p) => p.img).map((p) => p.id));
      const drop = Array.from(imgs.keys()).filter((id) => !live.has(id));
      drop.forEach((id) => { URL.revokeObjectURL(imgs.get(id).url); imgs.delete(id); });
      save((s) => { s.put({ key: 'feed', projects: items, at: Date.now() }); drop.forEach((id) => s.delete('img:' + id)); });
      render();
      if (fromHidden) checkDue();
      const need = items.filter((p) => p.img && (!imgs.has(p.id) || imgs.get(p.id).key !== p.img)).map((p) => p.id);
      if (need.length) reply(e.source, { type: 'sideops:panel-need', ids: need });
      else if (fromHidden) endHidden();
    } else if (m.type === 'sideops:panel-image') {
      const p = items.find((x) => x.id === m.id);
      if (!p || p.img !== m.key || !(m.blob instanceof Blob) || !/^image\/(webp|png)$/.test(m.blob.type) || m.blob.size > IMG_MAX) return;
      setImg(p.id, p.img, m.blob);
      save((s) => s.put({ key: 'img:' + p.id, imgKey: p.img, blob: m.blob }));
      renderSoon();
    } else if (m.type === 'sideops:panel-done') {
      if (fromHidden) endHidden();
    } else if (m.type === 'sideops:panel-ready' && !fromHidden) {
      const t = pending; pending = null;
      if (t && Date.now() - t.at < PENDING_MS) reply(e.source, { type: 'sideops:panel-open', ...t.msg });
    }
  });

  /* ===================== 裏で控えを作り直す ===================== */
  let hiddenTimer = 0;
  function endHidden() { clearTimeout(hiddenTimer); if (hidden) { hidden.remove(); hidden = null; } }
  const visible = () => !!list.offsetParent; // スマホの画面ではパネルを出していない
  async function refresh() {
    if (hidden || !visible() || typeof indexedDB.databases !== 'function') return;
    try { if (!(await indexedDB.databases()).some((d) => d.name === APP_DB)) return; } catch (e) { return; }
    if (hidden) return;
    hidden = document.createElement('iframe');
    hidden.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;visibility:hidden';
    hidden.setAttribute('aria-hidden', 'true');
    hidden.tabIndex = -1;
    hidden.src = SRC + '?panel=1';
    document.body.append(hidden);
    hiddenTimer = setTimeout(endHidden, HIDDEN_MS);
  }
  window.addEventListener('sideops:sync-applied', (e) => { if (e.detail && e.detail.dbs.includes(APP_DB)) { endHidden(); refresh(); } });

  // MANUSCRIPT などで公開の記録が変わったら、裏で DONE MORE を1回動かす（公開した枠を完了にし、次の枠を作るため。2026-12-31）。
  // DONE MORE を開いている間は、その画面が自分でする
  if (typeof BroadcastChannel === 'function') {
    let wait = 0;
    new BroadcastChannel('sideops_release').onmessage = () => {
      clearTimeout(wait);
      wait = setTimeout(() => {
        const H = window.SideOpsHost, open = Array.from(document.querySelectorAll('.stage-frame')).some((f) => H && H.stageSrcOf(f.contentWindow) === SRC);
        if (!open) { endHidden(); refresh(); }
      }, 700);
    };
  }

  /* ===================== 締切の知らせ（2026-12-29） =====================
     - 前日と当日に1回ずつ、通知パネルへ。まとめて1行（「明日が締切：3件（…）」）。キャラクターに言わせることもできる
     - 確かめるのは、裏で作り直した最新の要約が届いたときだけ（起動時・日付が変わったとき・同期の後）。
       DONE MORE で編集している最中には出さない（締切を入れたとたんに「明日が締切」と言わない）
     - 知らせたものは、その日のうちは覚えておき、開き直しても繰り返さない。日付を変えたら、また知らせる */
  const DUE_CFG = 'sideops_due_cfg', DUE_SEEN = 'sideops_due_seen'; // localStorage（この端末だけ）
  const readLs = (k) => { try { const v = JSON.parse(localStorage.getItem(k) || 'null'); return v && typeof v === 'object' ? v : {}; } catch (e) { return {}; } };
  const writeLs = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* 保存できなければ次も知らせる */ } };
  function dueCfg() { const c = readLs(DUE_CFG); return { on: c.on !== false, mascot: typeof c.mascot === 'string' && /^([a-z0-9]{0,40}|cat:[^\r\n]{1,12})$/.test(c.mascot) ? c.mascot : 'default' }; }
  const dueWord = (x) => (x.title ? `「${x.title}」（${x.name}）` : `「${x.name}」`);
  function checkDue() {
    const cfg = dueCfg(), H = window.SideOpsHost;
    if (!cfg.on || !H || !H.log) return;
    const day = today(), old = readLs(DUE_SEEN);
    const seen = new Set(old.day === day && Array.isArray(old.keys) ? old.keys : []);
    const fresh = [[], []]; // 0：今日、1：明日
    items.forEach((p) => p.dues.forEach((x) => {
      const n = dayNo(x.date) - day, key = `${p.id}|${x.id}|${x.date}`;
      if ((n !== 0 && n !== 1) || seen.has(key)) return;
      seen.add(key);
      fresh[n].push({ ...x, name: p.name, pid: p.id });
    }));
    (H.planUpcoming ? H.planUpcoming() : []).forEach((w) => { // 公開計画の公開日
      if (!w.date || w.wait || byTask(w)) return;
      const n = dayNo(w.date) - day, key = `plan|${w.id}|${w.date}`;
      if ((n !== 0 && n !== 1) || seen.has(key)) return;
      seen.add(key);
      fresh[n].push({ id: '', title: `${w.title} の公開`, name: '公開計画', pid: '', plan: w.id });
    });
    if (!fresh[0].length && !fresh[1].length) return;
    writeLs(DUE_SEEN, { day, keys: Array.from(seen).slice(-1000) });
    const line = (a, w) => (a.length === 1 ? `${w}が締切：${dueWord(a[0])}` : `${w}が締切：${a.length}件（${a.slice(0, 3).map((x) => x.title || x.name).join('・')}${a.length > 3 ? ' ほか' : ''}）`);
    const at = Date.now();
    [1, 0].forEach((n) => { // 今日の分が上に来るように、後から出す
      const a = fresh[n];
      if (a.length) setTimeout(() => H.log({ id: `due-${day}-${n}-${at}`, title: line(a, n ? '明日' : '今日'), open: a.length === 1 && a[0].plan ? { planId: a[0].plan } : a.length === 1 ? { projectId: a[0].pid, taskId: a[0].id } : { projectId: '', taskId: '' } }), n ? 0 : 40); // 同じ時刻だと順番が決まらないので、少しずらす
    });
    if (cfg.mascot && window.SideOpsMascot) {
      const say = (a, w) => (a.length === 1 ? `${w}が締切だよ！${a[0].title || a[0].name}` : `${w}が締切のものが${a.length}件あるよ！`);
      window.SideOpsMascot.show({ char: cfg.mascot, text: fresh[0].length ? say(fresh[0], '今日') + (fresh[1].length ? `（明日は${fresh[1].length}件）` : '') : say(fresh[1], '明日') });
    }
  }
  // キャラクターを消した・カテゴリの名前を変えたとき（js/mascot.js から）
  function mascotMove(from, to) { const c = dueCfg(); if (c.mascot === from) writeLs(DUE_CFG, { on: c.on, mascot: to }); }
  function initDueUi() {
    const on = document.getElementById('dueOn'), sel = document.getElementById('dueMascot');
    if (!on || !sel) return;
    const store = () => writeLs(DUE_CFG, { on: on.checked, mascot: sel.value });
    const fill = async () => {
      const c = dueCfg(), M = window.SideOpsMascot;
      on.checked = c.on;
      if (M) await M.fill(sel, c.mascot);
    };
    on.addEventListener('change', store);
    sel.addEventListener('change', store);
    const ov = document.getElementById('settingsOverlay'); // 開くたびに、足したキャラクターを選択肢へ
    if (ov) new MutationObserver(() => { if (ov.classList.contains('is-open')) fill(); }).observe(ov, { attributes: true, attributeFilter: ['class'] });
    fill();
  }

  /* ===================== 開く ===================== */
  function go(ev, msg) {
    const H = window.SideOpsHost;
    if (!H) return;
    const r = H.openApp(SRC, 'DONE MORE', ev);
    if (r === 'already') H.postToStage({ type: 'sideops:panel-open', version: 1, ...msg });
    else if (r) pending = { at: Date.now(), msg };
  }

  function openItem(ev, app, item) {
    const H = window.SideOpsHost, o = OWNERS[app];
    if (!H || !o) return;
    const r = H.openApp(o.src, o.name, ev);
    if (r === 'already') H.postToStage({ type: 'sideops:panel-open', version: 1, item });
    else if (r) { pending = null; pendingPlan = null; pendingItem = { at: Date.now(), src: o.src, item }; }
  }

  // 公開計画：作品の指定があれば、公開の記録の持ち主の DONE MORE でその記録を開く。なければ BACKROOM の棚（見るだけ）
  function openPlan(ev, id) {
    if (id) { openItem(ev, 'donemore', { kind: 'release', id }); return; }
    const H = window.SideOpsHost;
    if (!H) return;
    const r = H.openApp(PLAN_SRC, 'BACKROOM', ev);
    if (r === 'already') H.postToStage({ type: 'sideops:panel-open', version: 1, planId: id });
    else if (r) pendingPlan = { at: Date.now(), id };
  }

  /* ===================== 表示 ===================== */
  const dayNo = (s) => { const [y, m, d] = s.split('-').map(Number); return Math.round(Date.UTC(y, m - 1, d) / 86400000); };
  const today = () => { const d = new Date(); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 86400000); };
  function dueInfo(p) {
    if (p.complete) return { text: '完了', cls: '' };
    if (!p.due) return null;
    const n = dayNo(p.due) - today();
    if (n < 0) return { text: `${-n}日超過`, cls: ' is-over' };
    if (n === 0) return { text: '今日まで', cls: ' is-soon' };
    if (n <= 30) return { text: `あと${n}日`, cls: n <= SOON_DAYS ? ' is-soon' : '' };
    return { text: `${Number(p.due.slice(5, 7))}/${Number(p.due.slice(8))}`, cls: '' };
  }
  // 公開計画の作品もカードにして、締切と同じ並びに混ぜる。日が未定のものは、その月の終わりとして並べる
  // DONE MORE のタスクとつながっていて、そのタスクの締切がもう並んでいるものは、二重に出さない
  const byTask = (w) => !!w.taskId && !w.wait && items.some((p) => p.dues.some((x) => x.id === w.taskId));
  const isoToday = () => { const d = new Date(), z = (n) => String(n).padStart(2, '0'); return `${d.getFullYear()}-${z(d.getMonth() + 1)}-${z(d.getDate())}`; };
  function planCards() {
    const H = window.SideOpsHost;
    return (H && H.planUpcoming ? H.planUpcoming() : []).filter((w) => !byTask(w)).map((w) => {
      if (w.wait) return { plan: w.id, id: 'plan:' + w.id, name: w.title, due: isoToday(), dueText: '確認待ち', task: '公開できたか確認する', done: 0, total: 0, complete: false, color: '#dcb667', order: 0 };
      const [y, m] = w.ym.split('-').map(Number), due = w.date || `${w.ym}-${new Date(y, m, 0).getDate()}`;
      return { plan: w.id, id: 'plan:' + w.id, name: w.title, due, dueText: w.date || dayNo(due) < today() ? '' : `${m}月中`, task: (w.slot ? '枠：出すか決める' : '公開する') + (w.price ? `　${w.price.toLocaleString('ja-JP')}円` : ''), done: 0, total: 0, complete: false, color: '#dcb667', order: 0 };
    }).filter((p) => dayNo(p.due) - today() <= PLAN_DAYS);
  }
  const sorted = () => items.concat(planCards()).sort((a, b) => a.complete - b.complete || (a.due || '9999').localeCompare(b.due || '9999') || a.order - b.order);
  let soon = 0;
  function renderSoon() { clearTimeout(soon); soon = setTimeout(render, 60); }
  function render() {
    const keep = list.scrollTop;
    list.textContent = '';
    const s = sorted();
    const over = s.filter((p) => !p.complete && p.due && dayNo(p.due) < today()).length;
    document.getElementById('tpOver').textContent = over ? `超過${over}` : '';
    if (!s.length) {
      const e = el('div', 'tp-empty', loaded ? 'プロジェクトがまだありません。' : 'DONE MORE のプロジェクトがここに並びます。');
      const b = el('button', '', loaded ? '＋ プロジェクトを作る' : 'DONE MORE を開く'); b.type = 'button';
      b.addEventListener('click', (ev) => go(ev, { action: loaded ? 'add' : 'list' }));
      e.append(b); list.append(e);
      return;
    }
    for (const p of s) {
      const c = el('button', 'tp-card' + (p.complete ? ' is-complete' : '')); c.type = 'button';
      const im = imgs.get(p.id);
      if (im) c.style.backgroundImage = `url("${im.url}")`; else c.classList.add('is-noimg');
      if (p.color) c.style.setProperty('--tp-color', p.color);
      const tx = el('span', 'tp-tx');
      tx.append(el('span', 'tp-name', p.name), el('span', 'tp-task', p.complete ? 'すべて完了' : p.task || 'タスクはまだありません'));
      const bar = el('span', 'tp-bar'), fill = el('i');
      fill.style.width = (p.total ? Math.round(p.done / p.total * 100) : 0) + '%';
      bar.append(fill);
      c.append(tx);
      const d = dueInfo(p);
      if (d) c.append(el('span', 'tp-due' + d.cls, p.dueText || d.text));
      if (p.plan) {
        c.classList.add('is-plan');
        c.append(el('span', 'tp-pub', '公開'));
        c.title = `${p.name}\n${p.task}（公開計画）`;
        c.addEventListener('click', (ev) => openPlan(ev, p.plan));
        list.append(c);
        continue;
      }
      c.append(bar);
      c.title = `${p.name}\n${p.complete ? 'すべて完了' : p.task ? '次：' + p.task : 'タスクなし'}（${p.done}/${p.total}）`;
      c.addEventListener('click', (ev) => go(ev, { action: 'open', projectId: p.id, taskId: p.complete ? '' : p.taskId }));
      list.append(c);
    }
    list.scrollTop = keep;
  }
  document.getElementById('tpTitle').addEventListener('click', (ev) => go(ev, { action: 'list' }));
  // 「＋」：いちばん上のカードのプロジェクトを選んだ状態で、タスクの入力画面を開く（プロジェクトは中で変えられる）
  document.getElementById('tpAdd').addEventListener('click', (ev) => { const p = sorted().find((x) => !x.plan); go(ev, { action: 'add', projectId: p ? p.id : '' }); });

  // 文字の見せ方 A〜E（モックの5案。2026-12-29）：見出しの右の文字を押すたびに次へ。この端末だけに覚える
  const LOOKS = { A: '全体を暗く', B: '下だけ暗く', C: '帯の台紙', D: '名札の台紙', E: 'すりガラスの台紙' };
  const LOOK_KEY = 'sideops_taskpanel_look';
  const lookBtn = document.getElementById('tpLook');
  function setLook(k) {
    list.dataset.look = k;
    lookBtn.textContent = k;
    lookBtn.title = `文字の見せ方：${k} ${LOOKS[k]}（押すと次へ）`;
    lookBtn.setAttribute('aria-label', lookBtn.title);
  }
  setLook((() => { try { const k = localStorage.getItem(LOOK_KEY); return Object.prototype.hasOwnProperty.call(LOOKS, k) ? k : 'A'; } catch (e) { return 'A'; } })());
  lookBtn.addEventListener('click', () => {
    const ks = Object.keys(LOOKS), k = ks[(ks.indexOf(list.dataset.look) + 1) % ks.length];
    setLook(k);
    try { localStorage.setItem(LOOK_KEY, k); } catch (e) { /* 覚えられなくても今は変わる */ }
  });

  // 日付が変わったら「あと◯日」を描き直す
  let shownDay = today();
  setInterval(() => { if (today() !== shownDay) { shownDay = today(); render(); refresh(); } }, 60 * 1000);

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initDueUi); else initDueUi();
  load().then(() => setTimeout(refresh, 1500)); // 起動の処理と重ならないように少し待つ
  // 通知を押したとき（js/main.js）：1件ならその項目、まとめた知らせなら一覧
  window.addEventListener('sideops:plan-changed', renderSoon);
  const open = (ev, o) => o.planId ? openPlan(ev, o.planId) : go(ev, o.projectId ? { action: 'open', projectId: o.projectId, taskId: o.taskId } : { action: 'list' });
  window.SideOpsTaskPanel = { mascotMove, refresh, open, openPlan, openItem, items: () => sorted(), hasHidden: () => !!hidden };
})();
