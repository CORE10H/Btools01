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
    }));
  }
  const reply = (win, msg) => { try { win.postMessage({ version: 1, ...msg }, location.origin && location.origin !== 'null' ? location.origin : '*'); } catch (e) { /* 閉じたあと */ } };
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (!m || m.version !== 1 || typeof m.type !== 'string' || !m.type.startsWith('sideops:panel-')) return;
    const H = window.SideOpsHost;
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

  /* ===================== 開く ===================== */
  function go(ev, msg) {
    const H = window.SideOpsHost;
    if (!H) return;
    const r = H.openApp(SRC, 'DONE MORE', ev);
    if (r === 'already') H.postToStage({ type: 'sideops:panel-open', version: 1, ...msg });
    else if (r) pending = { at: Date.now(), msg };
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
  const sorted = () => items.slice().sort((a, b) => a.complete - b.complete || (a.due || '9999').localeCompare(b.due || '9999') || a.order - b.order);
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
      if (d) c.append(el('span', 'tp-due' + d.cls, d.text));
      c.append(bar);
      c.title = `${p.name}\n${p.complete ? 'すべて完了' : p.task ? '次：' + p.task : 'タスクなし'}（${p.done}/${p.total}）`;
      c.addEventListener('click', (ev) => go(ev, { action: 'open', projectId: p.id, taskId: p.complete ? '' : p.taskId }));
      list.append(c);
    }
    list.scrollTop = keep;
  }
  document.getElementById('tpTitle').addEventListener('click', (ev) => go(ev, { action: 'list' }));
  // 「＋」：いちばん上のカードのプロジェクトを選んだ状態で、タスクの入力画面を開く（プロジェクトは中で変えられる）
  document.getElementById('tpAdd').addEventListener('click', (ev) => { const p = sorted()[0]; go(ev, { action: 'add', projectId: p ? p.id : '' }); });

  // 日付が変わったら「あと◯日」を描き直す
  let shownDay = today();
  setInterval(() => { if (today() !== shownDay) { shownDay = today(); render(); } }, 60 * 1000);

  load().then(() => setTimeout(refresh, 1500)); // 起動の処理と重ならないように少し待つ
  window.SideOpsTaskPanel = { refresh, items: () => sorted(), hasHidden: () => !!hidden };
})();
