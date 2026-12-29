/* BACKROOM の「公開計画」：いつ・何を・どのプランに出すかと、プランごとの見返りが足りているか（2026-12-29）
   - DB は sideops_plan（works・settings）。会員・記事の DB（画像を含む）と分けてあるのは、作品を1つ直すたびに全部を同期し直さないため
   - 型（単話・短編…）は、作品を足すときの「初期値」。作品は足した時点の値を自分で持つので、型を変えても過去の作品は変わらない
   - 見返り（倍）＝ その月に、そのプランで読めるものの見返りの額の合計 ÷ 会費。会費と目標は「型を変える」で直せる
   - 自動でできるのは「完全版の枠」だけ（follow の付いた型。翌月に1つ）
   - 本体（INTEL・タスクパネル）へ送るのは、月ごとの合計と、まだ公開していない作品の名前・公開日・値段だけ。会員や購入者の情報は送らない */
(function (g) {
  'use strict';
  const PLANS = ['ライト', 'スタンダード', 'プレミアム'], PCOL = ['#7fb8e8', '#8fd0a0', '#dcb667'], LEVELS = ['全プラン', 'スタンダード以上', 'プレミアムだけ'];
  const T = (id, name, note, price, sale, saleDays, value, level, color, follow) => ({ id, name, note, price, sale, saleDays, value, level, color, follow: !!follow });
  const TYPES = [
    T('t1', '単話', '初週半額', 300, 150, 7, 150, 2, '#ff8fa3'),
    T('t2', '単話＋完全版', '初週半額・翌月に完全版', 300, 150, 7, 150, 2, '#ff5f8a', true),
    T('t3', '単話（セールなし）', '', 300, 0, 0, 300, 2, '#ffb3a0'),
    T('t4', '短編', '15,000文字前後', 600, 300, 7, 300, 2, '#ffb454'),
    T('t5', '中編', '30,000文字前後', 800, 500, 14, 500, 2, '#dcb667'),
    T('t6', '長編', '50,000文字前後', 1000, 700, 21, 700, 2, '#f0e08a'),
    T('t7', '特別編', '', 0, 0, 0, 150, 0, '#7fb8e8'),
    T('t8', '過去作', '', 450, 0, 0, 450, 2, '#a99bff'),
    T('t9', 'エッセイ', '', 0, 0, 0, 100, 0, '#5ed0c8'),
    T('t10', '漫画', '1ページもの', 0, 0, 0, 100, 0, '#e58fe0'),
    T('t11', '素材閲覧', '画像や楽曲', 0, 0, 0, 100, 0, '#93a1ad'),
    T('full', '完全版', '単話＋完全版の続き', 0, 0, 0, 300, 1, '#8fd0a0'),
  ];
  const DEF = { types: TYPES, fees: [150, 540, 1150], goals: [1, 1, 2] };
  const COLORS = ['#ff8fa3', '#dcb667', '#a99bff', '#8fd0a0', '#7fb8e8', '#93a1ad', '#ffb454', '#e58fe0'];
  const yen = (n) => Math.round(n).toLocaleString('ja-JP');
  const shiftYm = (ym, n) => { const t = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${String(t % 12 + 1).padStart(2, '0')}`; };
  const monthEnd = (ym) => `${ym}-${new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate()}`;
  const squash = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  // その月・そのプランの見返り。done：公開済みだけ、all：予定と枠も入れて
  function sums(works, cfg, ym) {
    return [0, 1, 2].map((p) => { const a = works.filter((w) => w.ym === ym && w.level <= p), s = (l) => l.reduce((x, w) => x + w.value, 0); return { fee: cfg.fees[p], goal: cfg.goals[p], done: s(a.filter((w) => w.status === 'done')), all: s(a) }; });
  }
  // DONE MORE のタスクが完了になり、公開の確認を待っている作品（status: 'wait'）は、確認が済むまで「公開済み」に数えない
  function feedOf(works, cfg, today) {
    const cur = today.slice(0, 7);
    return { today, months: Array.from({ length: 8 }, (_, i) => shiftYm(cur, i - 1)).map((ym) => ({ ym, plans: sums(works, cfg, ym) })),
      upcoming: works.filter((w) => w.status !== 'done' && (w.status !== 'slot' || w.ym <= cur) && w.ym <= shiftYm(cur, 2)).map((w) => ({ id: w.id, title: fullTitle(w), ym: w.ym, date: w.date || '', price: w.price, slot: w.status === 'slot', wait: w.status === 'wait', taskId: w.taskId || '' })) };
  }
  const fullTitle = (w) => w.title + (w.sub ? '　' + w.sub : '');
  // RECON の作品名との結びつけ。手で選んであればそれ、なければ題名を含むもの（完全版・特別編どうしは取り違えない）
  function linksOf(w, names) {
    if (Array.isArray(w.links)) return w.links;
    const t = squash(w.title), s = squash(w.sub); if (t.length < 3 || !w.price) return [];
    return names.filter((n) => { const q = squash(n); return q.includes(t) && (!s || q.includes(s)) && ['完全版', '特別編'].every((k) => q.includes(k) === (t + s).includes(k)); });
  }

  const req = (r) => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const openDb = () => new Promise((ok, ng) => { const r = indexedDB.open('sideops_plan', 1); r.onupgradeneeded = () => { r.result.createObjectStore('works', { keyPath: 'id' }); r.result.createObjectStore('settings', { keyPath: 'key' }); }; r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  async function read(db) {
    const [works, st] = await Promise.all([req(db.transaction('works').objectStore('works').getAll()), req(db.transaction('settings').objectStore('settings').get('main'))]);
    return { works, cfg: { ...DEF, ...(st ? st.value : {}) } };
  }
  function post(msg) { if (parent === window) return; try { parent.postMessage({ version: 1, ...msg }, location.origin && location.origin !== 'null' ? location.origin : '*'); } catch { /* 閉じたあと */ } }
  const send = (works, cfg, today) => post({ type: 'sideops:panel-feed', panel: 'intel', feed: 'plan', data: feedOf(works, cfg, today) });
  // 本体が裏で開いたとき（?panel=1）：要約を送るだけ。会員・閲覧ページには触れない
  async function panelOnly(today) {
    try { if ((await indexedDB.databases()).some((d) => d.name === 'sideops_plan')) { const db = await openDb(), r = await read(db); db.close(); send(r.works, r.cfg, today); } } finally { post({ type: 'sideops:panel-done' }); }
  }

  const newId = (p) => p + '_' + Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => (b % 36).toString(36)).join('');
  const make = (t, o) => ({ id: newId('w'), to: 'note', title: '', sub: '', typeId: t.id, kind: t.name, color: t.color, price: t.price, sale: t.sale, saleDays: t.saleDays, value: t.value, level: t.level, status: 'plan', date: '', createdAt: Date.now(), ...o });
  const slotFor = (cfg, w) => make(cfg.types.find((t) => t.id === 'full') || TYPES.find((t) => t.id === 'full'), { title: w.title, sub: '完全版', ym: shiftYm(w.ym, 1), status: 'slot', parentId: w.id });

  /* ---------- DONE MORE とのつなぎ（2026-12-29。done-more.html から使う） ----------
     タスクに公開先を付けると作品ができ、完了にすると「公開の確認待ち」になる。確認（公開前のチェック）と「公開済み」にするのは BACKROOM だけ。
     - 作品の id はタスクの id から決める（2台で同じタスクを保存しても、作品が2つにならない）
     - 公開済みの作品は、DONE MORE からは決して変えない
     - 日付と題名は「DONE MORE 側で変わったとき」だけ写す（BACKROOM で直した値を、完了にしただけで戻さない） */
  const workId = (taskId) => 'dm_' + taskId;
  async function withDb(fn) { const db = await openDb(); try { return await fn(db); } finally { db.close(); } }
  const planExists = async () => (await indexedDB.databases()).some((d) => d.name === 'sideops_plan');
  async function commit(db, puts, dels) {
    if (!puts.length && !dels.length) return;
    const t = db.transaction('works', 'readwrite'), s = t.objectStore('works'), now = Date.now(); puts.forEach((w) => s.put({ ...w, updatedAt: now })); dels.forEach((id) => s.delete(id));
    await new Promise((ok, ng) => { t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error || new Error('保存できませんでした')); });
  }
  const link = {
    async types() { return (await planExists()) ? withDb(async (db) => (await read(db)).cfg.types) : TYPES; },
    // task：{ id, done, date, pub: { typeId, title } }。戻り値：{ was, now, dateChanged, work }（was・now：none／plan／wait／done）
    async apply(task, today) {
      return withDb(async (db) => {
        const { works, cfg } = await read(db), id = workId(task.id), old = works.find((w) => w.id === id), { typeId, title } = task.pub, date = task.date, puts = [], dels = [];
        if (old && old.status === 'done') { if (old.linkDone !== task.done) { await commit(db, [{ ...old, linkDone: task.done }], []); } return { was: 'done', now: 'done', work: old, dateChanged: !!date && date !== old.linkDate }; }
        const type = cfg.types.find((t) => t.id === typeId), base = type || cfg.types[0];
        let w = old ? { ...old, taskId: task.id } : make(base, { id, taskId: task.id, title, date, ym: (date || today).slice(0, 7) });
        if (old && type && old.typeId !== typeId) { const m = make(type, {}); ['typeId', 'kind', 'color', 'price', 'sale', 'saleDays', 'value', 'level'].forEach((k) => { w[k] = m[k]; }); }
        const dateChanged = !!old && !!date && date !== old.linkDate; if (dateChanged) { w.date = date; w.ym = date.slice(0, 7); }
        if (old && title !== old.linkTitle) w.title = title;
        Object.assign(w, { linkDate: date, linkTitle: title, linkDone: task.done, status: task.done ? 'wait' : 'plan', waitAt: task.done ? (old && old.status === 'wait' && old.waitAt) || today : '' });
        puts.push(w);
        // 完全版の枠：型に合わせて作る・消す・動かす（「予定にする」を押した後の枠には触れない）
        const slot = works.find((x) => x.parentId === id), follow = !!(type && type.follow);
        if (!slot && follow && (!old || old.typeId !== typeId)) puts.push(slotFor(cfg, w));
        else if (slot && slot.status === 'slot') { if (!follow && old && old.typeId !== typeId) dels.push(slot.id); else if (slot.title !== w.title || slot.ym !== shiftYm(w.ym, 1)) puts.push({ ...slot, title: w.title, ym: shiftYm(w.ym, 1), date: slot.ym === shiftYm(w.ym, 1) ? slot.date : '' }); }
        await commit(db, puts, dels); send(works.filter((x) => !dels.includes(x.id) && !puts.some((y) => y.id === x.id)).concat(puts), cfg, today);
        return { was: old ? old.status : 'none', now: w.status, work: w, dateChanged };
      });
    },
    // タスクを消した・公開先を外した：作品は残し、つながりだけを切る。戻り値：残した作品
    async cut(taskIds, today) {
      if (!taskIds.length || !(await planExists())) return [];
      return withDb(async (db) => { const { works, cfg } = await read(db), ids = new Set(taskIds), hit = works.filter((w) => w.taskId && ids.has(w.taskId)).map((w) => ({ ...w, taskId: '' })); await commit(db, hit, []); if (hit.length) send(works.filter((w) => !hit.some((x) => x.id === w.id)).concat(hit), cfg, today); return hit; });
    },
    async count(taskIds) { if (!taskIds.length || !(await planExists())) return 0; const ids = new Set(taskIds); return withDb(async (db) => (await read(db)).works.filter((w) => w.taskId && ids.has(w.taskId)).length); },
    fullTitle,
  };

  /* ---------- 画面。ctx：backroom.js の部品 ---------- */
  function create(ctx) {
    const { h, btn, btn2, field, input, check, card, modal, closeM, setGuard, toast, uid, today, C, masked } = ctx;
    let db = null, works = [], cfg = DEF; const opened = { past: false, future: false };
    const typeOf = (id) => cfg.types.find((t) => t.id === id);
    const mn = (ym) => Number(ym.slice(5)) + '月', md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    async function load() { if (!db) { db = await openDb(); db.onversionchange = () => { db.close(); db = null; }; } ({ works, cfg } = await read(db)); send(works, cfg, today()); }
    async function write(fn) { if (!db) db = await openDb(); const t = db.transaction(['works', 'settings'], 'readwrite'); fn(t.objectStore('works'), t.objectStore('settings')); await new Promise((ok, ng) => { t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error || new Error('保存できませんでした')); }); }
    const stamp = (w) => ({ ...w, updatedAt: Date.now() });
    const whenOf = (w) => w.date || monthEnd(w.ym);
    const byDate = (a, b) => (whenOf(a) < whenOf(b) ? -1 : whenOf(a) > whenOf(b) ? 1 : a.createdAt - b.createdAt);
    const priceText = (w) => (w.price ? `${yen(w.price)}円${w.sale ? `（${w.saleDays}日間 ${yen(w.sale)}円）` : ''}` : '会員専用');
    const saleEnd = (w) => (w.status === 'done' && w.date && w.sale && w.saleDays ? C.addDays(w.date, w.saleDays - 1) : null);
    const slotOf = (id) => works.find((w) => w.parentId === id);

    /* ---- RECON の売上：何本・いくら・誰が ---- */
    function salesOf(w) {
      const R = ctx.recon(); if (!R || !R.txs) return null;
      const L = new Set(linksOf(w, R.workNames)); if (!L.size) return null;
      const tx = R.txs.filter((x) => L.has(x.content)), who = new Map();
      tx.forEach((x) => { const e = who.get(x.gid) || { name: x.name, n: 0, premium: '' }; e.n++; if (x.premium && !e.premium) e.premium = `${x.date} に購入／${x.premium}`; who.set(x.gid, e); });
      return { n: tx.length, yen: tx.reduce((s, x) => s + x.amount, 0), who: Array.from(who.values()), premium: Array.from(who.values()).filter((x) => x.premium).length };
    }
    const nameText = (e) => e.name + (e.n > 1 ? `×${e.n}` : '');
    function salesLine(w) {
      const s = salesOf(w); if (!s) return null;
      if (!s.n) return h('span', { class: 'plSale' }, '0本');
      return h('span', { class: 'plSale' }, h('b', {}, `${s.n}本・${masked() ? '•••' : yen(s.yen)}円`), h('span', {}, masked() ? '名前は伏せています' : s.who.slice(0, 3).map(nameText).join('、') + (s.who.length > 3 ? ` ほか${s.who.length - 3}人` : '')), s.premium ? h('em', {}, `⚠ プレミアムの人が${s.premium}人買っています`) : null);
    }

    /* ---- 棚 ---- */
    function item(w) {
      const e = saleEnd(w), t = today(), late = ['plan', 'slot'].includes(w.status) && whenOf(w) < t;
      const st = w.status === 'done' ? '✓ 公開済み' : w.status === 'wait' ? '公開の確認待ち（押して確認）' : late ? '公開日を過ぎています' : w.status === 'slot' ? '自動でできた枠' : w.date ? `あと${C.diffDays(t, w.date)}日` : '日は未定';
      return h('button', { type: 'button', class: `plItem ${w.status}${late ? ' late' : ''}`, style: `--c:${w.color}`, onclick: () => workForm(w.id) }, h('b', {}, fullTitle(w)), h('span', {}, `${w.date ? md(w.date) : mn(w.ym)}　${w.kind}・${priceText(w)}`), h('span', { class: 'plSt' }, st + (e ? (e >= t ? `・セールは${md(e)}まで` : '・セール終了') : '')), w.status === 'done' ? salesLine(w) : null);
    }
    function gauge(p, x) {
      const r = x.all / x.fee, low = x.all < x.fee * x.goal, a = h('i'), d = h('i', { class: 'd' }), W = (v) => Math.min(100, v / (x.fee * x.goal) * 100) + '%';
      a.style.cssText = `width:${W(x.all)};background:${PCOL[p]}`; d.style.cssText = `width:${W(x.done)};background:${PCOL[p]}`;
      return h('div', { class: 'plGauge', title: `公開済み ${yen(x.done)}円分・予定も入れて ${yen(x.all)}円分（目標 ${yen(x.fee * x.goal)}円分）` }, h('p', {}, h('span', {}, `${yen(x.all)}円分`), h('b', { class: low ? 'bad' : 'ok' }, r.toFixed(1) + '倍')), h('div', {}, a, d));
    }
    function shelf(yms) {
      const cur = today().slice(0, 7), S = yms.map((m) => sums(works, cfg, m));
      return h('div', { class: 'plShelf', style: `--n:${yms.length}` }, h('div', { class: 'plCorner' }), ...yms.map((m) => h('div', { class: 'plHd' + (m === cur ? ' now' : '') }, mn(m), h('small', {}, m === cur ? '今月' : m === shiftYm(cur, 1) ? '来月' : m.slice(0, 4) + '年'))),
        ...[2, 1, 0].flatMap((p) => [h('div', { class: 'plName', style: `color:${PCOL[p]}` }, h('b', {}, PLANS[p]), h('small', {}, `月${yen(cfg.fees[p])}円・目標${cfg.goals[p]}倍`)), ...yms.map((m, i) => h('div', { class: 'plCell' + (m === cur ? ' now' : '') }, h('small', { class: 'plM' }, `${mn(m)}・${PLANS[p]}`), gauge(p, S[i][p]), ...works.filter((w) => w.ym === m && w.level === p).sort(byDate).map(item)))]));
    }
    function shortage(ym) {
      const bad = sums(works, cfg, ym).map((x, p) => ({ p, left: x.fee * x.goal - x.all })).filter((x) => x.left > 0).reverse();
      return h('div', { class: 'note' + (bad.length ? ' bad' : ' fine') }, bad.length ? `${mn(ym)}：${bad.map((x) => `${PLANS[x.p]}があと${yen(x.left)}円分`).join('、')} 足りません。` : `${mn(ym)}：どのプランも目標に届く予定です。`);
    }
    function fold(key, title, yms) {
      const n = works.filter((w) => yms.includes(w.ym)).length, late = works.some((w) => yms.includes(w.ym) && w.status !== 'done' && whenOf(w) < today());
      const body = h('div'), d = h('details', { class: 'plFold' }, h('summary', {}, `${title}（${n}作品）`, late ? h('span', { class: 'tag warn' }, '公開していない作品があります') : null), body);
      const fill = () => { opened[key] = d.open; if (d.open && !body.firstChild) for (let i = 0; i < yms.length; i += 2) body.append(shelf(yms.slice(i, i + 2))); };
      d.addEventListener('toggle', fill); if (opened[key]) { d.open = true; fill(); } return d;
    }
    // PC：全部の月を1枚の表に並べ、左右に動かす（左が過去・右が未来）。はじめは今月と来月が見える位置
    const narrow = matchMedia('(max-width:560px)'); let at = null; // at：左端に見えている月（描き直しても動かさない）
    narrow.addEventListener('change', () => ctx.redraw());
    function strip(yms) {
      const cur = today().slice(0, 7), box = h('div', { class: 'plScroll', tabIndex: 0, role: 'region', 'aria-label': '公開計画の表（左右に動かせます）' }, shelf(yms)), step = () => box.querySelector('.plHd').getBoundingClientRect().width + 1;
      const idx = () => Math.round(box.scrollLeft / step()), go = (i, smooth) => box.scrollTo({ left: Math.max(0, i) * step(), behavior: smooth ? 'smooth' : 'instant' });
      const nav = (t, label, fn) => h('button', { type: 'button', class: 'btn', 'aria-label': label, onclick: fn }, t);
      const prev = nav('‹ 前の月', '前の月へ', () => go(idx() - 1, true)), home = nav('今月', '今月へ戻る', () => go(yms.indexOf(cur), true)), next = nav('次の月 ›', '次の月へ', () => go(idx() + 1, true));
      const up = () => { const i = idx(); at = yms[i]; prev.disabled = i <= 0; next.disabled = i >= yms.length - 2; home.disabled = at === cur; };
      box.addEventListener('scroll', up, { passive: true });
      const late = works.some((w) => w.ym < cur && ['plan', 'slot', 'wait'].includes(w.status));
      queueMicrotask(() => { if (!box.isConnected) return; go(yms.indexOf(yms.includes(at) ? at : cur)); up(); }); // 画面に入った直後（描く前）に位置を合わせる
      return [h('div', { class: 'plNav' }, prev, late ? h('span', { class: 'tag warn' }, '前の月に、公開していない作品があります') : null, h('span', { class: 'plNavMid' }), home, next), box];
    }
    function view() {
      const cur = today().slice(0, 7), next = shiftYm(cur, 1), ms = Array.from(new Set([...works.map((w) => w.ym), shiftYm(cur, -1), shiftYm(cur, 2)])).sort(); // 作品がなくても、前月と翌々月は開けるようにしておく
      return [h('section', { class: 'card plCard' }, h('div', { class: 'plTop' }, h('h2', {}, '公開計画'), h('div', { class: 'acts' }, btn('型を変える', typesForm), ctx.recon() && btn('RECON から入れる', importForm), btn('＋ 作品を足す', () => addForm(), 'primary'))),
        shortage(cur), shortage(next),
        h('div', { class: 'plLegend' }, ...cfg.types.map((t) => h('span', {}, h('i', { style: `background:${t.color}` }), t.name))),
        ...(narrow.matches ? [fold('past', '前月以前', ms.filter((m) => m < cur)), shelf([cur, next]), fold('future', '翌々月以降', ms.filter((m) => m > next))] : strip(Array.from(new Set([...ms, cur, next])).sort())))];
    }

    /* ---- 足す ---- */
    const brief = (t) => (t.price ? `${yen(t.price)}円${t.sale ? `→${t.saleDays}日間 ${yen(t.sale)}円` : ''}` : `会員専用・${yen(t.value)}円分`);
    function addForm() {
      const cur = today().slice(0, 7); let tid = cfg.types[0].id, touched = false;
      const t = input('', { maxLength: 80, placeholder: '作品名', 'aria-label': '作品名' }), m = h('select', { class: 'field-select' }, ...Array.from({ length: 13 }, (_, i) => shiftYm(cur, i - 6)).map((y) => h('option', { value: y, selected: y === cur }, `${y.slice(0, 4)}年${mn(y)}${y === cur ? '（今月）' : ''}`))), d = input('', { type: 'date' }), dn = check('もう公開してある（前の作品を入れるとき）', false), box = h('div', { class: 'plTypes', role: 'radiogroup', 'aria-label': '型' }), info = h('p', { class: 'hint' });
      const up = () => { const q = typeOf(tid); box.replaceChildren(...cfg.types.map((x) => h('button', { type: 'button', role: 'radio', 'aria-checked': String(x.id === tid), style: `--c:${x.color}`, onclick: () => { tid = x.id; up(); } }, h('b', {}, x.name), h('small', {}, brief(x))))); info.textContent = `自動で入るもの：${LEVELS[q.level]}・見返り ${yen(q.value)}円分` + (q.follow ? `・${mn(shiftYm(m.value, 1))}に完全版の枠` : ''); };
      t.oninput = () => { touched = true; }; m.onchange = () => { if (d.value && d.value.slice(0, 7) !== m.value) d.value = ''; up(); }; d.onchange = () => { const y = d.value.slice(0, 7); if (C.isDate(d.value) && [...m.options].some((o) => o.value === y)) m.value = y; up(); }; up();
      modal('作品を足す', [field('作品名', t), h('div', { class: 'field' }, h('span', {}, '型'), box), h('div', { class: 'two' }, field('公開する月', m), field('公開日（決まっていれば）', d)), dn, info], btn('足す', async () => {
        const title = t.value.trim(), q = typeOf(tid); if (!title) throw new Error('作品名を入れてください'); if (d.value && (!C.isDate(d.value) || d.value.slice(0, 7) !== m.value)) throw new Error('公開日を確かめてください');
        const done = dn.box.checked; if (done && (d.value || m.value + '-01') > today()) throw new Error('まだ来ていない日の作品は、公開済みにできません');
        if (works.some((w) => w.title === title && w.ym === m.value && w.typeId === tid)) throw new Error('同じ月に、同じ作品がもうあります');
        const was = sums(works, cfg, m.value)[2], w = make(q, { title, ym: m.value, date: d.value, status: done ? 'done' : 'plan' });
        await write((s) => { s.put(stamp(w)); if (q.follow) s.put(stamp(slotFor(cfg, w))); }); setGuard(null); closeM(); await ctx.refresh();
        const now = sums(works, cfg, m.value)[2]; toast(now.all !== was.all ? `${mn(w.ym)}のプレミアムの見返り ${(was.all / was.fee).toFixed(1)}倍 → ${(now.all / now.fee).toFixed(1)}倍` : '足しました');
      }, 'primary')); setGuard(() => touched && !!t.value.trim()); t.focus();
    }

    /* ---- RECON から：売れたことのある作品のうち、まだ公開計画にないもの ---- */
    function importForm() {
      const R = ctx.recon(), used = new Set(works.flatMap((w) => linksOf(w, R.workNames))), cur = today().slice(0, 7), m = new Map();
      R.txs.forEach((x) => { if (used.has(x.content)) return; const e = m.get(x.content) || { name: x.content, n: 0, yen: 0, price: 0, first: x.date }; e.n++; e.yen += x.amount; e.price = Math.max(e.price, x.price || 0); if (x.date < e.first) e.first = x.date; m.set(x.content, e); });
      const list = Array.from(m.values()).sort((a, b) => (a.first < b.first ? 1 : -1)), picks = new Map(), box = h('div', { class: 'plImport' }), old = check('半年より前の作品も出す', false, { onchange: () => fill() }), n = h('p', { class: 'hint' });
      const guess = (p) => (cfg.types.find((t) => t.price && t.price === p) || {}).id || '';
      const count = () => { n.textContent = `選んだ作品：${picks.size}件`; go.disabled = !picks.size; };
      const fill = () => { const a = list.filter((e) => old.box.checked || picks.has(e.name) || e.first.slice(0, 7) >= shiftYm(cur, -6)); box.replaceChildren(...a.map((e) => {
        const sel = h('select', { class: 'field-select', 'aria-label': `${e.name} の型` }, h('option', { value: '' }, '型を選ぶ'), ...cfg.types.map((t) => h('option', { value: t.id }, t.name))); sel.value = picks.get(e.name) || guess(e.price);
        const c = check('', picks.has(e.name), { onchange: () => { if (c.box.checked) picks.set(e.name, sel.value); else picks.delete(e.name); count(); } }); c.lastChild.append(e.name, h('small', { class: 'dim' }, `最初に売れた日 ${e.first}・${masked() ? '•••' : yen(e.price)}円・${e.n}本`)); sel.onchange = () => { picks.set(e.name, sel.value); c.box.checked = true; count(); };
        return h('div', { class: 'plImp' }, c, sel); }), ...(a.length ? [] : [h('p', {}, '入れられる作品はありません。')])); };
      const go = btn('選んだ作品を入れる', async () => {
        const no = Array.from(picks).filter(([, t]) => !typeOf(t)); if (no.length) throw new Error(`型を選んでいない作品があります：${no[0][0]}`);
        const add = []; picks.forEach((tid, name) => { const e = m.get(name), q = typeOf(tid), w = make(q, { title: name.slice(0, 80), date: e.first, ym: e.first.slice(0, 7), price: e.price || q.price, status: 'done', links: [name] }); if (w.sale >= w.price) { w.sale = 0; w.saleDays = 0; } add.push(w); if (q.follow && shiftYm(w.ym, 1) >= cur) add.push(slotFor(cfg, w)); });
        await write((s) => add.forEach((w) => s.put(stamp(w)))); setGuard(null); closeM(); await ctx.refresh(); toast(`${picks.size}作品を入れました`);
      }, 'primary', true);
      modal('RECON から入れる', [h('p', { class: 'hint' }, '売れたことのある作品だけが出ます（会員専用の作品は「＋ 作品を足す」から）。公開日は、最初に売れた日を仮に入れます。値段は、売れた中でいちばん高い額です。違うときは、入れた後に直せます。'), old, box, n], go); fill(); count(); setGuard(() => picks.size > 0);
    }

    /* ---- 1つの作品：公開前の確認・売上・直す ---- */
    function workForm(id) {
      const w = works.find((x) => x.id === id); if (!w) { toast('その作品は見つかりませんでした'); return; }
      const sub = h('p', { class: 'hint' }, `${w.date ? `${w.date}` : mn(w.ym) + '（日は未定）'}・${w.kind}・${priceText(w)}・${LEVELS[w.level]}・見返り ${yen(w.value)}円分`), edit = btn('直す', () => editForm(id));
      if (w.status === 'done') {
        const R = ctx.recon(), s = salesOf(w), out = [sub];
        if (s && s.n) out.push(h('p', { class: 'plBig' }, `${s.n}本・${masked() ? '•••' : yen(s.yen)}円`), h('p', {}, masked() ? '買った人の名前は伏せています。' : '買った人：' + s.who.map(nameText).join('、')));
        else out.push(h('p', {}, !w.price ? '会員専用なので、単品の売上はありません。' : s ? 'まだ売れていません。' : 'RECON の作品名と結びついていません。下から選んでください。'));
        if (s && s.premium) out.push(h('div', { class: 'note bad' }, `プレミアムの人が${s.premium}人、単品を買っています。note の記事の設定で「プレミアム」が読めるプランに入っているか確かめてください。`, !masked() && h('ul', { class: 'plWhy' }, ...s.who.filter((x) => x.premium).map((x) => h('li', {}, `${x.name}：${x.premium}`)))));
        if (R && w.price) {
          const L = new Set(linksOf(w, R.workNames)), q = input('', { placeholder: '作品名でさがす', 'aria-label': '作品名でさがす' }), list = h('div', { class: 'plLinks' });
          const fill = () => { const k = squash(q.value); list.replaceChildren(...R.workNames.filter((n) => L.has(n) || (k ? squash(n).includes(k) : false)).slice(0, 40).map((n) => check(n, L.has(n), { onchange: (e) => { if (e.target.checked) L.add(n); else L.delete(n); } }))); }; q.oninput = fill; fill();
          out.push(h('details', { open: !L.size }, h('summary', {}, `RECON の作品名（${L.size}件${Array.isArray(w.links) ? '' : '・自動'}）`), q, list, btn('この結びつきで保存', async () => { await write((x) => x.put(stamp({ ...w, links: Array.from(L) }))); await ctx.refresh(); workForm(id); })));
        }
        modal(fullTitle(w), out, btn2('公開前に戻す', 'もう一度押すと戻ります', async () => { await write((x) => x.put(stamp({ ...w, status: w.taskId && w.linkDone ? 'wait' : 'plan', waitAt: w.taskId && w.linkDone ? w.date : '' }))); closeM(); await ctx.refresh(); }), edit); return;
      }
      const yes = PLANS.slice(w.level).map((x) => `「${x}」`).join(''), no = PLANS.slice(0, w.level).map((x) => `「${x}」`).join('');
      const L = [w.price ? [`値段を ${yen(w.price)}円 にした`, w.sale ? `${w.saleDays}日間だけ ${yen(w.sale)}円。終わる日も入れる` : '値引きなし'] : ['単品では売らない設定にした', '会員専用の記事'], [`読めるプランに${yes}を入れた`, w.price ? 'ここを忘れると、いちばん大事な人に単品を買わせてしまいます' : '', 1], no && [`${no}は入れていない`, ''], ['「エグゼクティブ」は入れていない', 'プレミアムをやめた後も読めてしまうのを防ぎます'], w.price && ['有料ラインの位置を見た', '']].filter(Boolean);
      // 公開日は画面で決める（黙って今日にしない）。はじめの値：ここで直した日 → DONE MORE で完了にした日 → 過ぎた予定日 → 今日。前の月で日が未定なら空にして、入れてもらう
      const past = w.date && w.date <= today(), edited = w.status === 'wait' && past && w.date !== w.linkDate;
      const pd = input(edited ? w.date : w.status === 'wait' && w.waitAt ? w.waitAt : past ? w.date : w.ym < today().slice(0, 7) ? '' : today(), { type: 'date', max: today() });
      const pub = btn('公開した', async () => {
        const t = pd.value; if (!C.isDate(t)) throw new Error('公開した日を入れてください'); if (t > today()) throw new Error('まだ来ていない日は、公開した日にできません');
        const moved = w.ym !== t.slice(0, 7), n = { ...w, status: 'done', date: t, ym: t.slice(0, 7) }; const sl = slotOf(id);
        await write((x) => { x.put(stamp(n)); if (moved && sl && sl.status === 'slot') x.put(stamp({ ...sl, ym: shiftYm(n.ym, 1), date: '' })); }); closeM(); await ctx.refresh();
        const f = works.filter((x) => x.status !== 'done').sort(byDate)[0]; toast(`${md(t)}の公開にしました。おめでとうございます！${moved ? `${mn(n.ym)}の作品にしました。` : ''}${f ? `次は「${fullTitle(f)}」（${f.date ? md(f.date) : mn(f.ym)}）` : ''}${w.taskId && w.status === 'plan' ? '　DONE MORE のタスクは、まだ完了になっていません。' : ''}`);
      }, 'primary', true);
      const cks = L.map(([t, s, k]) => { const c = check('', false, { onchange: () => { pub.disabled = cks.some((x) => !x.box.checked); } }); c.lastChild.append(t, s ? h('small', { class: 'dim' }, s) : ''); c.classList.add('plCk'); if (k) c.classList.add('key'); return c; });
      modal(fullTitle(w), [sub, w.status === 'wait' && h('div', { class: 'note' }, `DONE MORE で完了になりました（${w.waitAt}）。note の設定を確かめて「公開した」を押すと、公開済みになります。`), w.status === 'slot' && h('div', { class: 'note' }, '自動でできた枠です。出すと決めたら「予定にする」、出さないなら「直す」から消してください。'), h('p', { class: 'hint' }, 'note の設定を見ながら、全部にチェックを入れると「公開した」が押せます。'), ...cks, field('公開した日', pd), h('p', { class: 'hint' }, 'この日の月に並びます。前に公開した作品なら、その日に直してください。')].filter(Boolean), edit, w.status === 'slot' && btn('予定にする', async () => { await write((x) => x.put(stamp({ ...w, status: 'plan' }))); closeM(); await ctx.refresh(); }), pub);
    }
    const intOf = (el, label, max = 100000) => { const n = Number(el.value || 0); if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${label}を確かめてください`); return n; };
    const num = (v) => input(v, { type: 'number', min: 0, step: 10, inputMode: 'numeric' });
    const levelSel = (v) => h('select', { class: 'field-select' }, ...LEVELS.map((x, i) => h('option', { value: i, selected: i === v }, x)));
    function editForm(id) {
      const w = works.find((x) => x.id === id); let touched = false; if (!w) return;
      const t = input(w.title, { maxLength: 80 }), s = input(w.sub, { maxLength: 40, placeholder: '前後編・完全版 など' }), ym = input(w.ym, { type: 'month' }), d = input(w.date, { type: 'date' }), p = num(w.price), sa = num(w.sale), sd = num(w.saleDays), v = num(w.value), lv = levelSel(w.level), child = slotOf(id), slot = child && child.status === 'slot' ? child : null;
      d.addEventListener('change', () => { if (C.isDate(d.value)) ym.value = d.value.slice(0, 7); });
      const body = h('div', {}, field('作品名', t), field('副題', s), h('div', { class: 'two' }, field('公開する月', ym), field('公開日（決まっていれば）', d), field('値段（0＝会員専用）', p), field('セールの値段（0＝なし）', sa), field('セールの日数', sd), field('見返りの額', v), field('読めるプラン', lv))); body.addEventListener('input', () => { touched = true; });
      modal('作品を直す', [w.taskId && h('p', { class: 'hint' }, 'DONE MORE のタスクとつながっています。ここで直しても、DONE MORE の日付や名前は変わりません。'), body, slot && h('p', { class: 'hint' }, '月を変えると、完全版の枠もその翌月に動きます。')].filter(Boolean), btn2('消す', slot ? 'もう一度押すと、完全版の枠ごと消えます' : 'もう一度押すと消えます', async () => { await write((x) => { x.delete(id); if (slot) x.delete(slot.id); }); setGuard(null); closeM(); await ctx.refresh(); toast('消しました'); }),
        btn('保存', async () => {
          if (!t.value.trim()) throw new Error('作品名を入れてください'); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(ym.value)) throw new Error('公開する月を確かめてください'); if (d.value && d.value.slice(0, 7) !== ym.value) throw new Error('公開日と月が合っていません');
          const n = { ...w, title: t.value.trim(), sub: s.value.trim(), ym: ym.value, date: d.value, price: intOf(p, '値段'), sale: intOf(sa, 'セールの値段'), saleDays: intOf(sd, 'セールの日数', 365), value: intOf(v, '見返りの額'), level: Number(lv.value) };
          if (n.sale && (n.sale >= n.price || !n.saleDays)) throw new Error('セールの値段は値段より安く、日数は1日以上にしてください'); if (n.status === 'done' && (n.date || n.ym + '-01') > today()) throw new Error('公開済みの作品を、先の日付にはできません');
          await write((x) => { x.put(stamp(n)); if (slot) x.put(stamp({ ...slot, title: n.title, ym: shiftYm(n.ym, 1), date: slot.ym === shiftYm(n.ym, 1) ? slot.date : '' })); }); setGuard(null); closeM(); await ctx.refresh(); toast('保存しました');
        }, 'primary')); setGuard(() => touched);
    }

    /* ---- 型・会費・目標 ---- */
    function typesForm() {
      let touched = false; const rows = [], list = h('div'), fees = cfg.fees.map(num), goals = cfg.goals.map((x) => input(x, { type: 'number', min: 0.1, step: 0.1 }));
      const add = (t) => {
        const f = { n: input(t.name, { maxLength: 20 }), note: input(t.note, { maxLength: 60 }), p: num(t.price), s: num(t.sale), d: num(t.saleDays), v: input(t.value ?? '', { type: 'number', min: 0, step: 10, placeholder: '空ならセール（なければ値段）と同じ' }), l: levelSel(t.level), fo: check('翌月に完全版の枠を作る', t.follow), t };
        const el = h('div', { class: 'plType', style: `--c:${t.color}` }, h('div', { class: 'two' }, field('名前', f.n), field('メモ', f.note), field('値段（0＝会員専用）', f.p), field('セールの値段（0＝なし）', f.s), field('セールの日数', f.d), field('見返りの額', f.v), field('読めるプラン', f.l)), t.id === 'full' ? h('p', { class: 'hint' }, '完全版の枠を自動で作るときに使う型です。') : h('div', { class: 'acts' }, f.fo, btn2('この型をやめる', '足した作品は残ります。もう一度押すとやめる', () => { if (rows.length < 3) throw new Error('型は1つ以上残してください'); rows.splice(rows.indexOf(f), 1); el.remove(); touched = true; })));
        rows.push(f); list.append(el); return f;
      };
      cfg.types.forEach(add); const body = h('div', {}, h('div', { class: 'field' }, h('span', {}, '会費と目標（目標：会費の何倍ぶんを用意するか）'), h('div', { class: 'plFees' }, ...[2, 1, 0].map((p) => h('div', {}, h('b', { style: `color:${PCOL[p]}` }, PLANS[p]), field('会費（円）', fees[p]), field('目標（倍）', goals[p]))))), list);
      body.addEventListener('input', () => { touched = true; });
      modal('型を変える', [h('p', { class: 'hint' }, '変えた値は、これから足す作品だけに使います。もう足した作品の値段や見返りは変わりません（会費と目標は、すべての月に効きます）。'), body, btn('＋ 型を足す', () => { const f = add({ id: uid('t'), name: '', note: '', price: 300, sale: 0, saleDays: 0, value: null, level: 2, color: COLORS[rows.length % COLORS.length] }); touched = true; f.n.focus(); })], btn('保存', async () => {
        const types = rows.map((f) => { const name = f.n.value.trim(); if (!name) throw new Error('名前のない型があります'); const o = { ...f.t, name, note: f.note.value.trim(), price: intOf(f.p, `${name}の値段`), sale: intOf(f.s, `${name}のセールの値段`), saleDays: intOf(f.d, `${name}のセールの日数`, 365), level: Number(f.l.value), follow: f.t.id !== 'full' && f.fo.box.checked }; if (o.sale && (o.sale >= o.price || !o.saleDays)) throw new Error(`${name}：セールの値段は値段より安く、日数は1日以上にしてください`); o.value = f.v.value === '' ? o.sale || o.price : intOf(f.v, `${name}の見返りの額`); return o; });
        const fe = fees.map((x, i) => { const n = intOf(x, PLANS[i] + 'の会費'); if (!n) throw new Error('会費を入れてください'); return n; }), go = goals.map((x) => { const n = Number(x.value); if (!(n >= 0.1 && n <= 100)) throw new Error('目標は0.1〜100で入れてください'); return n; });
        await write((_, st) => st.put({ key: 'main', value: { types, fees: fe, goals: go } })); setGuard(null); closeM(); await ctx.refresh(); toast('保存しました');
      }, 'primary')); setGuard(() => touched);
    }
    return { load, view, open: workForm, home: () => { at = null; } };
  }
  g.BRPlan = { create, link, panelOnly, sums, feedOf, linksOf, shiftYm };
})(globalThis);
