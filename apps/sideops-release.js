/* 公開の記録（台帳）：「何を・どこに・いつ・いくらで公開したか」の共通の部品（2026-12-30。もとは backroom-plan.js の保存の部分）
   設計：docs/planning/claude_データの持ち主_仕様書.md

   - 持ち主は DONE MORE。直せるのは、この部品の「記入窓」だけ（DONE MORE の中と、MANUSCRIPT の「公開」から開く。どちらでも「DONE MORE に記録します」と出す）
   - BACKROOM・RECON・本体は読むだけ
   - DB は sideops_plan（works・settings）。名前は公開計画だったころのまま（変えると、端末に入っている記録を引っ越すことになるため）
   - 題名の持ち主は、MANUSCRIPT の公開分（src）があれば MANUSCRIPT、DONE MORE のタスク（taskId）につながっていればタスク、どちらもなければこの記録
   - 日付の持ち主は、公開前でタスクにつながっていればタスク、それ以外はこの記録
   - 型（単話・短編…）は note の決まり（BACKROOM で直す）。記録は足した時点の値を自分で持つので、型を変えても過去の記録は変わらない
   - 本体（INTEL・タスクパネル）へ送るのは、月ごとの合計と、まだ公開していない作品の名前・公開日・値段だけ */
(function (g) {
  'use strict';
  const PLANS = ['ライト', 'スタンダード', 'プレミアム'], LEVELS = ['全プラン', 'スタンダード以上', 'プレミアムだけ', '無料公開分（見返りに数えない）'], OPEN = 3, NOTE = 'note';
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
    T('free', '無料公開', 'だれでも読める', 0, 0, 0, 0, OPEN, '#c9d3da'),
  ];
  const FIXED = ['full', 'free']; // 消せない型（自動で使う）
  const DEF = { types: TYPES, fees: [150, 540, 1150], goals: [1, 1, 2] };
  const pad = (n) => String(n).padStart(2, '0');
  const yen = (n) => Math.round(n).toLocaleString('ja-JP');
  const isDate = (s) => { const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || '')); if (!m) return false; const d = new Date(Date.UTC(+m[1], m[2] - 1, +m[3])); return d.getUTCMonth() === m[2] - 1 && d.getUTCDate() === +m[3]; };
  const localToday = () => { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
  const shiftYm = (ym, n) => { const t = Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5)) - 1 + n; return `${Math.floor(t / 12)}-${pad(t % 12 + 1)}`; };
  const monthEnd = (ym) => `${ym}-${new Date(Date.UTC(+ym.slice(0, 4), +ym.slice(5), 0)).getUTCDate()}`;
  const squash = (s) => String(s || '').normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu, '');
  const thisY = () => localToday().slice(0, 4), mn = (ym) => (ym.slice(0, 4) === thisY() ? '' : ym.slice(0, 4) + '年') + Number(ym.slice(5)) + '月', md = (d) => (d.slice(0, 4) === thisY() ? '' : d.slice(0, 4) + '/') + `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
  const placeOf = (w) => w.to || NOTE;
  const isNote = (w) => placeOf(w) === NOTE;
  const isFree = (w) => w.typeId === 'free';
  // 会員の見返りになる記録か（2027-01-02）。無料公開分は、会員でなくても読めるので見返りにならない。型が無料公開のもの（前に足した分は level が 0 のまま）と level 3 が当たり、公開計画の棚にも見返りにも入れない
  const forMember = (w) => isNote(w) && !isFree(w) && w.level < OPEN;
  const fullTitle = (w) => w.title + (w.sub ? '　' + w.sub : '');
  const whenOf = (w) => w.date || monthEnd(w.ym);
  const byDate = (a, b) => (whenOf(a) < whenOf(b) ? -1 : whenOf(a) > whenOf(b) ? 1 : (a.createdAt || 0) - (b.createdAt || 0));
  const priceText = (w) => (w.price ? `${yen(w.price)}円${w.sale ? `（${w.saleDays}日間 ${yen(w.sale)}円）` : ''}` : forMember(w) ? '会員専用' : '無料');
  // 札に出す短い文：「✓ 12/10」「予定 1/15」「1月ごろ」「公開の確認待ち」
  const stateText = (w, today) => (w.status === 'done' ? '✓ ' + (w.date ? md(w.date) : mn(w.ym)) : w.status === 'wait' ? '公開の確認待ち' : whenOf(w) < (today || localToday()) ? `予定日を過ぎています（${w.date ? md(w.date) : mn(w.ym)}）` : w.date ? '予定 ' + md(w.date) : mn(w.ym) + 'ごろ');
  // その月・そのプランの見返り（note だけ）。done：公開済みだけ、all：予定と枠も入れて
  function sums(works, cfg, ym) {
    return [0, 1, 2].map((p) => { const a = works.filter((w) => forMember(w) && w.ym === ym && w.level <= p), s = (l) => l.reduce((x, w) => x + w.value, 0); return { fee: cfg.fees[p], goal: cfg.goals[p], done: s(a.filter((w) => w.status === 'done')), all: s(a) }; });
  }
  // DONE MORE のタスクが完了になり、公開の確認を待っている記録（status: 'wait'）は、確認が済むまで「公開済み」に数えない
  function feedOf(works, cfg, today) {
    const cur = today.slice(0, 7);
    return { today, months: Array.from({ length: 8 }, (_, i) => shiftYm(cur, i - 1)).map((ym) => ({ ym, plans: sums(works, cfg, ym) })),
      upcoming: works.filter((w) => w.status !== 'done' && (w.status !== 'slot' || w.ym <= cur) && w.ym <= shiftYm(cur, 2)).map((w) => ({ id: w.id, title: fullTitle(w) + (isNote(w) ? '' : `［${placeOf(w)}］`), ym: w.ym, date: w.date || '', price: w.price, slot: w.status === 'slot', wait: w.status === 'wait', taskId: w.taskId || '' })) };
  }
  /* RECON の作品名との結びつき。決め方の順：
     1) RECON で結びつけたもの（map：RECON の作品名 → 記録の id。'' は「どれとも結びつけない」）
     2) 前に BACKROOM で選んだもの・RECON の売上から作った記録（w.links）
     3) 題名を含むもの（完全版・特別編どうしは取り違えない。前の題名 w.aka でも探す） */
  function linksOf(w, names, map) {
    const own = map ? names.filter((n) => map.get(n) === w.id) : [], rest = map ? names.filter((n) => !map.has(n)) : names;
    if (!isNote(w)) return own;
    if (Array.isArray(w.links)) return own.concat(w.links.filter((n) => !map || !map.has(n)));
    const s = squash(w.sub), ts = [w.title, ...(w.aka || [])].map(squash).filter((t) => t.length >= 3); if (!ts.length || !w.price) return own;
    return own.concat(rest.filter((n) => { const q = squash(n); return (!s || q.includes(s)) && ts.some((t) => q.includes(t) && ['完全版', '特別編'].every((k) => q.includes(k) === (t + s).includes(k))); }));
  }

  /* ---------- 保存 ---------- */
  const req = (r) => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const openDb = () => new Promise((ok, ng) => { const r = indexedDB.open('sideops_plan', 1); r.onupgradeneeded = () => { r.result.createObjectStore('works', { keyPath: 'id' }); r.result.createObjectStore('settings', { keyPath: 'key' }); }; r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); }; r.onerror = () => ng(r.error); });
  const exists = async (name = 'sideops_plan') => (await indexedDB.databases()).some((d) => d.name === name);
  async function withDb(fn) { const db = await openDb(); try { return await fn(db); } finally { db.close(); } }
  async function readDb(db) {
    const [works, st] = await Promise.all([req(db.transaction('works').objectStore('works').getAll()), req(db.transaction('settings').objectStore('settings').get('main'))]);
    const cfg = { ...DEF, ...(st ? st.value : {}) };
    FIXED.forEach((id) => { if (!cfg.types.some((t) => t.id === id)) cfg.types = cfg.types.concat(TYPES.find((t) => t.id === id)); });
    cfg.types = cfg.types.map((t) => (t.id === 'free' ? { ...t, value: 0, level: OPEN } : t)); // 前に保存した決まりでは、無料公開が「全プラン」になっている
    return { works, cfg };
  }
  // まだ1件も記録のない端末では、空の DB を作らない
  const read = async () => ((await exists()) ? withDb(readDb) : { works: [], cfg: DEF });
  // ほかのアプリの DB は「あるときだけ」読む（無いのに開くと空の DB を作って、そのアプリを壊す）
  // keysOnly：id だけ（本文などの重い中身を読まずに、増減だけ知りたいとき）
  async function peek(name, store, keysOnly) {
    if (!(await exists(name))) return null;
    const db = await new Promise((ok) => { const r = indexedDB.open(name); r.onupgradeneeded = () => r.transaction.abort(); r.onsuccess = () => ok(r.result); r.onerror = () => ok(null); });
    if (!db) return null;
    try { return db.objectStoreNames.contains(store) ? await req(((s) => (keysOnly ? s.getAllKeys() : s.getAll()))(db.transaction(store).objectStore(store))) : null; } finally { db.close(); }
  }
  // 書いたら、同じブラウザで開いているほかの画面（DONE MORE・MANUSCRIPT・BACKROOM）へ知らせる。中身は送らない（読み直すだけ）
  const chan = typeof BroadcastChannel === 'function' ? new BroadcastChannel('sideops_release') : null;
  const subs = new Set();
  if (chan) chan.onmessage = () => subs.forEach((f) => f());
  const onChange = (f) => { subs.add(f); };
  function post(msg) { if (parent === window) return; try { parent.postMessage({ version: 1, ...msg }, location.origin && location.origin !== 'null' ? location.origin : '*'); } catch { /* 閉じたあと */ } }
  const send = (works, cfg, today) => post({ type: 'sideops:panel-feed', panel: 'intel', feed: 'plan', data: feedOf(works, cfg, today) });
  async function commit(db, puts, dels, today) {
    if (!puts.length && !dels.length) return;
    const t = db.transaction('works', 'readwrite'), s = t.objectStore('works'), now = Date.now(); puts.forEach((w) => s.put({ ...w, updatedAt: now })); dels.forEach((id) => s.delete(id));
    await new Promise((ok, ng) => { t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error || new Error('保存できませんでした')); });
    if (chan) chan.postMessage({ at: now });
    const r = await readDb(db); send(r.works, r.cfg, today || localToday());
  }
  const write = (puts, dels, today) => withDb((db) => commit(db, puts, dels || [], today));
  async function saveCfg(value) {
    await withDb(async (db) => { const t = db.transaction('settings', 'readwrite'); t.objectStore('settings').put({ key: 'main', value }); await new Promise((ok, ng) => { t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error || new Error('保存できませんでした')); }); const r = await readDb(db); send(r.works, r.cfg, localToday()); });
    if (chan) chan.postMessage({ at: Date.now() });
  }
  // 本体が裏で開いたとき（?panel=1）：要約を送るだけ
  async function panelOnly(today) {
    try { if (await exists()) { const r = await read(); send(r.works, r.cfg, today); } } finally { post({ type: 'sideops:panel-done' }); }
  }

  const newId = (p) => p + '_' + Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => (b % 36).toString(36)).join('');
  const typeVals = (t) => ({ typeId: t.id, kind: t.name, color: t.color, price: t.price, sale: t.sale, saleDays: t.saleDays, value: t.value, level: t.level });
  const PLAIN = { typeId: '', kind: '', color: '#93a1ad', price: 0, sale: 0, saleDays: 0, value: 0, level: 0 }; // note 以外：型・見返り・プランはない
  const make = (t, o) => ({ id: newId('w'), to: NOTE, title: '', sub: '', ...(t ? typeVals(t) : PLAIN), status: 'plan', date: '', createdAt: Date.now(), ...o });
  const slotFor = (cfg, w) => make(cfg.types.find((t) => t.id === 'full') || TYPES.find((t) => t.id === 'full'), { title: w.title, sub: '完全版', ym: shiftYm(w.ym, 1), status: 'slot', parentId: w.id, projectId: w.projectId || '' });
  // 完全版の枠を、もとの記録に合わせる（「予定にする」を押した後の枠には触れない）
  const slotMoved = (slot, w) => ({ ...slot, title: w.title, ym: shiftYm(w.ym, 1), date: slot.ym === shiftYm(w.ym, 1) ? slot.date : '' });

  /* ---------- DONE MORE のタスクとのつなぎ ----------
     タスクに公開先を付けると記録ができ、完了にすると「公開の確認待ち」になる。「公開済み」にするのは記入窓だけ。
     - 記録の id はタスクの id から決める（2台で同じタスクを保存しても、2つにならない）
     - 公開済みの記録は、タスクからは決して変えない
     - 一度できた記録（task.pub.rel）が無くなっていたら、作り直さない（消したものが、タスクの保存や完了で復活しないように。2026-12-30） */
  const relId = (taskId) => 'dm_' + taskId;
  const link = {
    async types() { return (await read()).cfg.types; },
    // task：{ id, done, date, pub: { typeId, title, rel } }。戻り値：{ was, now, dateChanged, work }（was・now：none／plan／wait／done／gone）
    async apply(task, today) {
      return withDb(async (db) => {
        const { works, cfg } = await readDb(db), id = task.pub.rel || relId(task.id), old = works.find((w) => w.id === id), { typeId, title } = task.pub, date = task.date, puts = [], dels = [];
        if (!old && task.pub.rel) return { was: 'gone', now: 'gone', work: null, dateChanged: false };
        if (old && old.status === 'done') { if (old.linkDone !== task.done) await commit(db, [{ ...old, linkDone: task.done }], [], today); return { was: 'done', now: 'done', work: old, dateChanged: !!date && date !== old.linkDate }; }
        const type = cfg.types.find((t) => t.id === typeId), base = type || cfg.types[0];
        const w = old ? { ...old, taskId: task.id } : make(base, { id, taskId: task.id, title, date, ym: (date || today).slice(0, 7) });
        if (old && type && old.typeId !== typeId) Object.assign(w, typeVals(type));
        const dateChanged = !!old && !!date && date !== old.linkDate; if (dateChanged) { w.date = date; w.ym = date.slice(0, 7); }
        if (old && title !== old.linkTitle && !old.src) w.title = title; // MANUSCRIPT の公開分とつながっていれば、題名はそちらのもの
        Object.assign(w, { linkDate: date, linkTitle: title, linkDone: task.done, status: task.done ? 'wait' : 'plan', waitAt: task.done ? (old && old.status === 'wait' && old.waitAt) || today : '' });
        puts.push(w);
        const slot = works.find((x) => x.parentId === id), follow = !!(type && type.follow);
        if (!slot && follow && (!old || old.typeId !== typeId)) puts.push(slotFor(cfg, w));
        else if (slot && slot.status === 'slot') { if (!follow && old && old.typeId !== typeId) dels.push(slot.id); else if (slot.title !== w.title || slot.ym !== shiftYm(w.ym, 1)) puts.push(slotMoved(slot, w)); }
        await commit(db, puts, dels, today);
        return { was: old ? old.status : 'none', now: w.status, work: w, dateChanged };
      });
    },
    // タスクを消した・公開先を外した：記録は残し、つながりだけを切る。プロジェクトは、切る前のタスクのもの（projOf）を記録に移す。戻り値：残した記録
    async cut(taskIds, today, projOf) {
      if (!taskIds.length || !(await exists())) return [];
      return withDb(async (db) => { const { works } = await readDb(db), ids = new Set(taskIds), hit = works.filter((w) => w.taskId && ids.has(w.taskId)).map((w) => ({ ...w, taskId: '', projectId: (projOf && projOf(w.taskId)) || w.projectId || '' })); await commit(db, hit, [], today); return hit; });
    },
    async count(taskIds) { if (!taskIds.length || !(await exists())) return 0; const ids = new Set(taskIds); return (await read()).works.filter((w) => w.taskId && ids.has(w.taskId)).length; },
    fullTitle,
  };
  /* MANUSCRIPT の題名・公開分の名前を、つながっている記録へ写す（MANUSCRIPT → 台帳の一方通行）。list：[{ relId, title, sub }]。変わったものだけ書く。
     公開済みの記録の題名が変わったときは、前の題名を aka に残す（RECON の売上は前の題名のままなので） */
  async function pushTitles(list) {
    if (!list.length || !(await exists())) return 0;
    return withDb(async (db) => {
      const { works } = await readDb(db), puts = [];
      list.forEach((x) => {
        const w = works.find((y) => y.id === x.relId); if (!w || !x.title || (w.title === x.title && (w.sub || '') === x.sub)) return;
        const n = { ...w, title: x.title, sub: x.sub };
        if (w.status === 'done' && w.title !== x.title) n.aka = Array.from(new Set([...(w.aka || []), w.title])).filter((t) => t !== x.title).slice(-10);
        puts.push(n); const s = works.find((y) => y.parentId === w.id); if (s && s.status === 'slot' && s.title !== n.title) puts.push({ ...s, title: n.title });
      });
      await commit(db, puts, []); return puts.length;
    });
  }
  /* MANUSCRIPT の公開分と、もうある記録をつなぐ・切る。つなぐと、題名の持ち主は MANUSCRIPT になる（前の題名は aka に残す）。枠だった記録は予定になる */
  async function bind(id, src, title, sub) {
    return withDb(async (db) => {
      const { works } = await readDb(db), w = works.find((x) => x.id === id); if (!w) throw new Error('この公開の記録は、もうありません');
      const n = { ...w, src, title, sub, status: w.status === 'slot' ? 'plan' : w.status }; if (w.title !== title) n.aka = Array.from(new Set([...(w.aka || []), w.title])).filter((t) => t !== title).slice(-10);
      const s = works.find((y) => y.parentId === id); await commit(db, [n, ...(s && s.status === 'slot' ? [{ ...s, title }] : [])], []); return n;
    });
  }
  async function unbind(id) { return withDb(async (db) => { const { works } = await readDb(db), w = works.find((x) => x.id === id); if (!w || !w.src) return; const n = { ...w }; delete n.src; await commit(db, [n], []); }); }
  // 記録とその枠を消す（DONE MORE の「消す」と、MANUSCRIPT で公開分をやめたときの、そこから入れた予定だけ）
  async function remove(id) {
    return withDb(async (db) => { const { works } = await readDb(db), slot = works.find((w) => w.parentId === id && w.status === 'slot'); await commit(db, [], [id, ...(slot ? [slot.id] : [])]); });
  }

  /* ---------- 記入窓 ---------- */
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => { if (v == null || v === false) return; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); });
    e.append(...kids.flat().filter((x) => x != null && x !== false)); return e;
  }
  const CSS = `.sor-ov [hidden]{display:none!important}.sor-ov{display:none;position:fixed;inset:0;z-index:70;align-items:center;justify-content:center;padding:14px;background:rgba(0,0,0,.6)}.sor-ov.is-open{display:flex}
  .sor-ov .sor-box{width:100%;max-width:600px;max-height:92vh;max-height:92dvh;display:flex;flex-direction:column;overflow:hidden;padding:0;background-color:var(--panel);border:1px solid var(--line);color:var(--text);font-size:13px;line-height:1.65}
  .sor-head{display:flex;align-items:flex-start;gap:10px;padding:14px 16px 10px;border-bottom:1px solid var(--line)}.sor-head h2{margin:0;font-size:15px;line-height:1.4;overflow-wrap:anywhere}.sor-head>div{flex:1;min-width:0}
  .sor-own{display:inline-block;margin-top:4px;font-size:11.5px;color:var(--cyan)}.sor-body{flex:1;min-height:0;overflow-y:auto;overflow-x:hidden;padding:12px 16px;overscroll-behavior:contain}
  .sor-foot{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:8px;padding:10px 16px 14px;border-top:1px solid var(--line)}.sor-foot .sor-left{margin-right:auto}
  .sor-f{display:block;margin:0 0 12px;min-width:0}.sor-f>span{display:block;margin-bottom:4px;font-size:12px;color:var(--text-dim)}.sor-f input,.sor-f select{width:100%;min-width:0;box-sizing:border-box}
  .sor-two{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:0 12px}.sor-val{display:flex;flex-wrap:wrap;gap:6px 10px;align-items:center;padding:6px 0;overflow-wrap:anywhere;font-size:14px}
  .so-tag{display:inline-flex;align-items:center;gap:4px;padding:2px 9px;border:1px solid color-mix(in srgb,var(--cyan) 45%,var(--line));border-radius:99px;background:transparent;color:var(--cyan);font:inherit;font-size:11.5px;line-height:1.7;cursor:pointer;white-space:nowrap}.so-tag:disabled{cursor:default;opacity:.75}
  .sor-hint{margin:0 0 10px;font-size:12px;color:var(--text-dim)}.sor-note{margin:0 0 12px;padding:7px 11px;border-left:3px solid var(--amber);font-size:12.5px}.sor-sec{margin:14px 0 8px;font-size:12.5px;font-weight:700}
  .sor-ck{display:flex;gap:9px;align-items:flex-start;padding:8px 10px;margin-bottom:6px;border:1px solid var(--line);cursor:pointer}.sor-ck input{margin-top:4px;flex:none;width:auto}.sor-ck small{display:block;color:var(--text-dim)}.sor-ck.key{border-color:var(--amber)}
  .sor-kit{margin:0 0 12px;border:1px solid var(--line)}.sor-kit>.sor-kh{padding:6px 10px;border-bottom:1px solid var(--line);font-size:12px;color:var(--text-dim)}.sor-kr{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:4px 10px;align-items:center;padding:8px 10px}.sor-kr+.sor-kr{border-top:1px solid var(--line)}
  .sor-kr b{font-size:12.5px}.sor-kr b i{margin-left:8px;font-style:normal;font-weight:400;font-size:11.5px;color:var(--text-dim)}.sor-kr.is-copied b::after{content:'✓ コピー済み';margin-left:8px;font-weight:400;font-size:11.5px;color:var(--cyan)}.sor-kr p{margin:2px 0 0;font-size:12px;color:var(--text-dim);display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;overflow-wrap:anywhere}.sor-kr .sor-kw{color:var(--amber);display:block}.sor-kr select{grid-column:1/-1;width:100%;min-width:0;box-sizing:border-box}
  .sor-err{flex-basis:100%;margin:0;color:var(--magenta);font-size:12.5px}.sor-err:empty{display:none}.sor-d{margin-bottom:12px;border:1px solid var(--line);padding:6px 11px}.sor-d summary{cursor:pointer;font-size:12.5px}.sor-d[open] summary{margin-bottom:10px}
  .sor-list{display:grid;gap:6px;max-height:46vh;overflow:auto;margin:8px 0}.sor-imp{display:grid;grid-template-columns:minmax(0,1fr) 140px;gap:10px;align-items:center;border-top:1px solid var(--line);padding:6px 2px}.sor-imp .sor-ck{border:0;padding:2px 0;margin:0}
  .sor-box .btn.armed{color:#fff;background:var(--magenta)}@media(max-width:520px){.sor-ov{padding:8px}.sor-imp{grid-template-columns:1fr}}`;
  let ov = null, guard = null, armedClose = 0;
  function ensure() {
    if (ov) return;
    document.head.append(h('style', {}, CSS)); ov = h('div', { class: 'modal-overlay sor-ov' }, h('div', { class: 'modal sor-box', role: 'dialog', 'aria-modal': 'true' })); document.body.append(ov);
    ov.addEventListener('click', (e) => { if (e.target === ov) closeForm(); });
    // Esc・スマホの戻るは、いちばん手前のこの窓が先に受ける（下の画面を閉じさせない）
    window.addEventListener('keydown', (e) => { if (e.key === 'Escape' && isOpen()) { e.stopImmediatePropagation(); e.preventDefault(); closeForm(); } }, true);
  }
  const isOpen = () => !!ov && ov.classList.contains('is-open');
  // 直しかけなら、1回目は知らせるだけ。もう一度で捨てて閉じる
  function closeForm(force) {
    if (!isOpen()) return false;
    if (!force && guard && guard() && Date.now() - armedClose > 5000) { armedClose = Date.now(); const er = ov.querySelector('.sor-err'); if (er) er.textContent = '保存していません。もう一度閉じると、入れた内容は捨てられます。'; return true; }
    ov.classList.remove('is-open'); guard = null; armedClose = 0; return true;
  }
  const button = (t, fn, cls = '', dis = false) => h('button', { type: 'button', class: 'btn ' + cls, disabled: dis, onclick: (e) => run(fn, e.currentTarget) }, t);
  function button2(t, armed, fn, cls = 'danger') {
    let on = false, timer; const b = h('button', { type: 'button', class: 'btn ' + cls }, t), off = () => { on = false; clearTimeout(timer); b.textContent = t; b.classList.remove('armed'); };
    b.addEventListener('click', () => { if (!on) { on = true; b.textContent = armed; b.classList.add('armed'); timer = setTimeout(off, 4000); return; } off(); run(fn, b); }); b.addEventListener('blur', off); return b;
  }
  let busy = false;
  async function run(fn, b) {
    if (busy) return; busy = true; if (b) b.disabled = true; const er = ov.querySelector('.sor-err'); if (er) er.textContent = '';
    try { await fn(); } catch (e) { if (!e.plain) console.error(e); const x = ov.querySelector('.sor-err'); if (x) x.textContent = e.message || 'うまくいきませんでした'; } finally { busy = false; if (b && b.isConnected) b.disabled = false; }
  }
  const bad = (m) => Object.assign(new Error(m), { plain: true });
  function show(title, own, body, foot, dirty) {
    ensure(); ov.firstChild.replaceChildren(
      h('div', { class: 'sor-head' }, h('div', {}, h('h2', {}, title), own && h('span', { class: 'sor-own' }, own)), h('button', { type: 'button', class: 'modal-close', 'aria-label': '閉じる', onclick: () => closeForm() }, '✕')),
      h('div', { class: 'sor-body' }, body), h('div', { class: 'sor-foot' }, h('p', { class: 'sor-err', role: 'alert' }), ...foot.filter(Boolean)));
    guard = dirty || null; armedClose = 0; ov.classList.add('is-open'); ov.querySelector('.sor-body').scrollTop = 0;
  }
  const field = (label, el) => h('label', { class: 'sor-f' }, h('span', {}, label), el);
  const input = (v, o = {}) => h('input', { class: 'field-input', value: v ?? '', ...o });
  const check = (label, small, o = {}) => { const i = h('input', { type: 'checkbox', ...o }); return Object.assign(h('label', { class: 'sor-ck' }, i, h('span', {}, label, small && h('small', {}, small))), { box: i }); };
  // よそのアプリが持ち主のデータに付ける札。押すと持ち主のアプリのその項目が開く
  const tag = (name, fn) => h('button', { type: 'button', class: 'so-tag', disabled: !fn, title: fn ? `${name} で直します` : '', onclick: fn || null }, fn ? `${name} ›` : name);
  // note の設定で確かめること（ほかの場所は、共通の2つ）
  function checksOf(w) {
    if (!isNote(w)) return [['値段を確かめた', w.price ? `${yen(w.price)}円` : '無料'], ['タグと紹介文を入れた', '']];
    if (!forMember(w)) return [['無料で最後まで読めるようにした', '有料ラインを入れていない'], ['タグを入れた', '']];
    const yes = PLANS.slice(w.level).map((x) => `「${x}」`).join(''), no = PLANS.slice(0, w.level).map((x) => `「${x}」`).join('');
    return [w.price ? [`値段を ${yen(w.price)}円 にした`, w.sale ? `${w.saleDays}日間だけ ${yen(w.sale)}円。終わる日も入れる` : '値引きなし'] : ['単品では売らない設定にした', '会員専用の記事'], [`読めるプランに${yes}を入れた`, w.price ? 'ここを忘れると、いちばん大事な人に単品を買わせてしまいます' : '', 1], no && [`${no}は入れていない`, ''], ['「エグゼクティブ」は入れていない', 'プレミアムをやめた後も読めてしまうのを防ぎます'], w.price && ['有料ラインの位置を見た', '']].filter(Boolean);
  }
  const intOf = (el, label, max = 1000000) => { const n = Number(el.value || 0); if (!Number.isInteger(n) || n < 0 || n > max) throw bad(`${label}を確かめてください`); return n; };
  const num = (v) => input(v, { type: 'number', min: 0, step: 10, inputMode: 'numeric' });
  const sel = (opts, v, o = {}) => h('select', { class: 'field-select', ...o }, ...opts.map(([k, t]) => h('option', { value: k, selected: k === v }, t)));

  /* opts：
       id       … 直す記録の id。無ければ新しく足す
       preset   … 新しく足すときの初めの値（title・sub・src・projectId・id・to など）
       app      … 'donemore' | 'manuscript'（開いている画面。札を出すか・消すボタンを出すか）
       projects … [{ id, name }]（DONE MORE のプロジェクト）
       taskOf   … (taskId) => { id, title } | null
       openTask … (taskId) => void、openSource … (src) => void
       kit      … () => [{ key, label, info, text, warn, empty, act:{ label, fn }, pick:{ options:[[id, 名前]], value, set } }]（公開先に貼るもの。持ち主は呼んだ側で、ここではコピーするだけ）
       copy     … (文字, ボタン) => Promise<bool>（kit のコピーに使う）
       onDone   … (kind, 記録, 前の記録) => void。kind：saved／added／published／reverted／removed */
  async function openForm(opts) {
    const today = localToday(), { works, cfg } = await read(), app = opts.app || 'donemore', cur = today.slice(0, 7);
    const old = opts.id ? works.find((w) => w.id === opts.id) : null; if (opts.id && !old) { show('公開の記録', '', [h('p', {}, 'この記録は見つかりませんでした。消したか、まだ同期されていません。')], [button('閉じる', () => closeForm(true))]); return; }
    const isNew = !old, pre = opts.preset || {}, w = old || make(cfg.types.find((t) => t.id === pre.typeId) || cfg.types[0], { ym: cur, ...pre });
    // 原稿が消えていれば、題名はこの記録のものに戻る
    let src = w.src || null; if (src && !(app === 'manuscript' && isNew)) { const ms = await peek('sideops_manuscript', 'works').catch(() => null); if (ms && !ms.some((m) => m.id === src.workId)) src = null; }
    const orphan = !!w.src && !src, task = w.taskId ? (opts.taskOf ? opts.taskOf(w.taskId) : { id: w.taskId }) : null, done = w.status === 'done';
    const child = works.find((x) => x.parentId === w.id), slot = child && child.status === 'slot' ? child : null, parentRec = w.parentId ? works.find((x) => x.id === w.parentId) : null;
    const ownTitle = !src && !task && !(w.status === 'slot' && parentRec), ownDate = !task || done;
    let dirty = false; const E = {}, body = h('div', {}); body.addEventListener('input', () => { dirty = true; });
    const srcTag = src && tag('MANUSCRIPT', app === 'manuscript' ? null : opts.openSource && (() => { closeForm(); if (!isOpen()) opts.openSource(src); })), taskTag = () => task && tag('DONE MORE のタスク', opts.openTask && (() => { closeForm(true); opts.openTask(task.id); }));

    /* なにを・どこに */
    if (w.status === 'wait') body.append(h('div', { class: 'sor-note' }, `タスクが完了になりました（${w.waitAt}）。${isNote(w) ? 'note の設定' : '公開先'}を確かめて「公開した」を押すと、公開済みになります。`));
    if (w.status === 'slot') body.append(h('div', { class: 'sor-note' }, '自動でできた枠です。出すと決めたら「予定にする」、出さないなら「消す」を押してください。'));
    if (orphan) body.append(h('div', { class: 'sor-note' }, '元の原稿はありません（MANUSCRIPT で消されています）。公開の記録は残ります。'));
    if (ownTitle) { E.title = input(w.title, { maxLength: 80, placeholder: '作品名' }); E.sub = input(w.sub, { maxLength: 40, placeholder: '前編・完全版 など' }); body.append(field('作品名', E.title), field('副題（なくてもよい）', E.sub)); }
    else body.append(h('div', { class: 'sor-f' }, h('span', {}, '作品名'), h('div', { class: 'sor-val' }, h('b', {}, fullTitle(w)), srcTag || taskTag() || tag('もとの作品', () => { closeForm(true); openForm({ ...opts, id: w.parentId }); }))));
    const names = Array.from(new Set([NOTE, ...works.map(placeOf), placeOf(w)]));
    E.to = sel([...names.map((n) => [n, n]), ['*', 'ほかの場所…']], placeOf(w)); E.toNew = input('', { maxLength: 20, placeholder: '場所の名前（販売サイトの名前など）', 'aria-label': '場所の名前' }); E.toNew.hidden = true;
    const place = () => (E.to.value === '*' ? E.toNew.value.trim() : E.to.value);
    E.type = sel(cfg.types.concat(w.typeId && !cfg.types.some((t) => t.id === w.typeId) ? [{ id: w.typeId, name: w.kind }] : []).map((t) => [t.id, t.name + (t.note ? `（${t.note}）` : '')]), w.typeId || 'free'); const typeF = field('型（note の決まり）', E.type);
    body.append(h('div', { class: 'sor-two' }, field('どこに', E.to), typeF)); body.append(E.toNew);
    if (opts.projects) { E.proj = sel([['', 'なし'], ...opts.projects.map((p) => [p.id, p.name])], (task && opts.projectOf && opts.projectOf(w)) || w.projectId || '', { disabled: !!task }); body.append(field(task ? 'プロジェクト（タスクと同じ）' : 'プロジェクト', E.proj)); }

    /* いつ・いくら */
    if (ownDate) {
      E.date = input(w.date, { type: 'date' }); E.ym = input(w.ym, { type: 'month' }); E.date.addEventListener('change', () => { if (isDate(E.date.value)) E.ym.value = E.date.value.slice(0, 7); });
      body.append(h('div', { class: 'sor-two' }, field(done ? '公開した日' : '予定日（決まっていれば）', E.date), field(done ? '公開した月' : '公開する月', E.ym)));
    } else body.append(h('div', { class: 'sor-f' }, h('span', {}, '予定日'), h('div', { class: 'sor-val' }, w.date ? w.date.replace(/-/g, '/') : '日は未定', taskTag())));
    E.price = num(w.price); E.sale = num(w.sale); E.days = num(w.saleDays); E.value = num(w.value); E.level = sel(LEVELS.map((x, i) => [String(i), x]), String(isNote(w) && isFree(w) ? OPEN : w.level));
    const levelF = field('読めるプラン（だれでも読める記事は「無料公開分」）', E.level); body.append(levelF); // 畳むと見落とすので、外に出す（2027-01-02）
    const noteOnly = h('div', { class: 'sor-two' }, field('見返りの額', E.value)), sumLine = h('summary', {}), money = h('details', { class: 'sor-d' }, sumLine, h('div', { class: 'sor-two' }, field('値段（0＝単品では売らない）', E.price), field('セールの値段（0＝なし）', E.sale), field('セールの日数', E.days)), noteOnly);
    body.append(money);
    E.url = input(w.url, { type: 'url', maxLength: 2000, placeholder: 'https://', inputMode: 'url' });
    // 画面の値を1つの記録にする（確かめてから）
    function collect(strict) {
      const to = place(), note = to === NOTE, n = { ...w, to };
      if (!to) throw bad('場所の名前を入れてください');
      if (E.title) { n.title = E.title.value.trim(); n.sub = E.sub.value.trim(); } if (!n.title) throw bad('作品名を入れてください');
      if (E.proj && !task) n.projectId = E.proj.value;
      if (note) { const t = cfg.types.find((x) => x.id === E.type.value); if (t && t.id !== w.typeId) Object.assign(n, { typeId: t.id, kind: t.name, color: t.color }); } else Object.assign(n, { ...PLAIN });
      Object.assign(n, { price: intOf(E.price, '値段'), sale: intOf(E.sale, 'セールの値段'), saleDays: intOf(E.days, 'セールの日数', 365), value: note ? intOf(E.value, '見返りの額') : 0, level: note ? Number(E.level.value) : 0 }); if (note && isFree(n)) n.level = OPEN; if (note && !forMember(n)) Object.assign(n, { price: 0, sale: 0, saleDays: 0, value: 0 }); // 無料公開分に値段と見返りはない
      if (n.sale && (n.sale >= n.price || !n.saleDays)) throw bad('セールの値段は値段より安く、日数は1日以上にしてください');
      if (E.date) { if (E.date.value && !isDate(E.date.value)) throw bad('日付を確かめてください'); if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(E.ym.value)) throw bad('公開する月を確かめてください'); if (E.date.value && E.date.value.slice(0, 7) !== E.ym.value) throw bad('日付と月が合っていません'); n.date = E.date.value; n.ym = E.ym.value; }
      n.url = E.url.value.trim(); if (n.url && !/^https?:\/\/\S+$/.test(n.url)) throw bad('URL は https:// から入れてください');
      if (strict && done && (n.date || n.ym + '-01') > today) throw bad('公開済みの記録を、先の日付にはできません');
      return n;
    }
    // 型・場所を変えたら、値段などの初めの値も変える（自分で直した後は、押し直したときだけ）
    function sync(fill) {
      const note = place() === NOTE, t = cfg.types.find((x) => x.id === E.type.value); E.toNew.hidden = E.to.value !== '*'; typeF.hidden = !note; levelF.hidden = !note;
      if (fill && note && t) { E.price.value = t.price; E.sale.value = t.sale; E.days.value = t.saleDays; E.value.value = t.value; E.level.value = String(t.level); }
      E.level.disabled = E.type.value === 'free'; if (note && E.level.disabled) E.level.value = String(OPEN); money.hidden = note && Number(E.level.value) >= OPEN;
      let line = '値段と見返り'; try { const n = collect(); line = `${priceText(n)}${!note ? '' : forMember(n) ? `・${LEVELS[n.level]}・見返り ${yen(n.value)}円分` : '分（見返りに数えません）'}`; } catch { /* 入れている途中 */ } sumLine.textContent = line; paintChecks();
    }

    /* 公開先に貼るもの（2026-12-30）：タグや紹介文を取りに、この窓を閉じなくてよいように、設定の確認のすぐ上に置く */
    const kitBox = h('div', { class: 'sor-kit', hidden: true }), copied = new Set(); ['input', 'change'].forEach((k) => kitBox.addEventListener(k, (e) => e.stopPropagation())); // セットを選んでも「直しかけ」にはしない
    function paintKit() {
      const L = opts.kit ? opts.kit() : []; kitBox.hidden = !L.length;
      kitBox.replaceChildren(h('div', { class: 'sor-kh' }, '公開先に貼るもの（閉じずにコピーできます）'), ...L.map((x) => {
        const row = h('div', { class: 'sor-kr' + (copied.has(x.key) ? ' is-copied' : ''), 'data-kit': x.key }), b = x.act ? h('button', { type: 'button', class: 'btn small', onclick: x.act.fn }, x.act.label)
          : h('button', { type: 'button', class: 'btn small', disabled: !x.text, 'aria-label': `${x.label}をコピー`, onclick: async (e) => { if (await opts.copy(x.text, e.currentTarget)) { copied.add(x.key); row.classList.add('is-copied'); } } }, 'コピー');
        const s = x.pick && x.pick.options.length > 1 && sel(x.pick.options, x.pick.value, { 'aria-label': `${x.label}のセット`, onchange: (e) => { x.pick.set(e.currentTarget.value); copied.delete(x.key); paintKit(); } });
        row.append(h('div', {}, h('b', {}, x.label, x.info && h('i', {}, x.info)), (x.text || x.empty) && h('p', {}, x.text ? x.text.slice(0, 300) : x.empty), x.warn && h('p', { class: 'sor-kw' }, x.warn)), b, ...(s ? [s] : [])); return row;
      }));
    }
    paintKit();

    /* 公開した */
    const ckBox = h('div', {}), pub = button('公開した', () => publish(), 'primary', true); let cks = [], ckSig = '';
    const past = w.date && w.date <= today, pd = input(w.status === 'wait' && w.waitAt ? w.waitAt : past ? w.date : w.ym < cur ? '' : today, { type: 'date', max: today });
    function paintChecks() {
      if (done) return; let n; try { n = collect(); } catch { n = w; } const L = checksOf(n), sig = JSON.stringify(L); if (sig === ckSig) return; ckSig = sig;
      cks = L.map(([t, s, k]) => { const c = check(t, s, { onchange: () => { pub.disabled = cks.some((x) => !x.box.checked); } }); if (k) c.classList.add('key'); return c; }); ckBox.replaceChildren(...cks); pub.disabled = true;
    }
    const slotPuts = (n) => { const t = cfg.types.find((x) => x.id === n.typeId), f = isNote(n) && t && t.follow; if (slot) return isNote(n) && (n.typeId === w.typeId || f) ? [slotMoved(slot, n)] : []; return f && !child && (isNew || n.typeId !== w.typeId) && (n.status !== 'done' || shiftYm(n.ym, 1) >= cur) ? [slotFor(cfg, n)] : []; };
    const slotDels = (n) => (slot && !slotPuts(n).length ? [slot.id] : []);
    async function finish(kind, n) { dirty = false; closeForm(true); if (opts.onDone) await opts.onDone(kind, n, old); }
    async function save() {
      const n = collect(true); if (isNew && works.some((x) => x.id === n.id)) throw bad('この公開の記録は、もうあります。画面を開き直してください');
      if (isNew && works.some((x) => placeOf(x) === n.to && fullTitle(x) === fullTitle(n) && x.ym === n.ym && x.typeId === n.typeId)) throw bad('同じ月・同じ場所に、同じ作品がもうあります');
      await write([n, ...slotPuts(n)], slotDels(n), today); await finish(isNew ? 'added' : 'saved', n);
    }
    async function publish() {
      const t = pd.value; if (!isDate(t)) throw bad('公開した日を入れてください'); if (t > today) throw bad('まだ来ていない日は、公開した日にできません');
      const n = { ...collect(), status: 'done', date: t, ym: t.slice(0, 7), doneAt: Date.now() }; if (isNew && works.some((x) => x.id === n.id)) throw bad('この公開の記録は、もうあります。画面を開き直してください');
      await write([n, ...slotPuts(n)], slotDels(n), today); await finish('published', n);
    }
    if (done) body.append(field('公開したページのURL（あれば）', E.url));
    else {
      const now = h('div', {}, h('p', { class: 'sor-hint' }, '公開先の設定を見ながら、全部にチェックを入れると「公開した」が押せます。'), kitBox, src && app === 'donemore' && opts.openSource && h('p', { class: 'sor-hint' }, 'タグ・紹介文・本文は、原稿の「04 公開」の「公開した」から開くと、この窓でコピーできます。 ', tag('MANUSCRIPT', () => { closeForm(); if (!isOpen()) opts.openSource(src); })), ckBox, h('div', { class: 'sor-two' }, field('公開した日', pd), field('公開したページのURL（あとからでもよい）', E.url)));
      body.append(isNew ? h('details', { class: 'sor-d', open: !!opts.publish }, h('summary', {}, 'もう公開した'), now) : h('div', {}, h('div', { class: 'sor-sec' }, '公開したら'), now));
      now.append(h('div', { style: 'text-align:right' }, pub));
    }
    E.to.addEventListener('change', () => { sync(true); if (E.to.value === '*') E.toNew.focus(); }); E.type.addEventListener('change', () => sync(true)); E.level.addEventListener('change', () => { const t = cfg.types.find((x) => x.id === E.type.value); if (Number(E.level.value) < OPEN && w.level >= OPEN && !Number(E.price.value) && !Number(E.value.value) && t) { E.price.value = t.price; E.sale.value = t.sale; E.days.value = t.saleDays; E.value.value = t.value; } sync(); }); /* 無料公開分をやめたら、値段と見返りを型の値に戻す */ E.toNew.addEventListener('input', () => sync()); money.addEventListener('input', () => sync()); sync();

    const foot = [
      !isNew && app === 'donemore' && Object.assign(button2('消す', done ? '公開の記録が消えます。もう一度押すと消えます' : slot ? 'もう一度押すと、完全版の枠ごと消えます' : 'もう一度押すと消えます', async () => { await remove(w.id); await finish('removed', w); }), { className: 'btn danger sor-left' }),
      done && button2('公開前に戻す', `${isNote(w) ? 'note の記事' : '公開したページ'}は公開されたままです。もう一度押すと、記録だけ戻します`, async () => { const n = { ...w, status: task && w.linkDone ? 'wait' : 'plan', waitAt: task && w.linkDone ? w.date : '' }; delete n.doneAt; await write([n], [], today); await finish('reverted', n); }),
      w.status === 'slot' && button('予定にする', async () => { const n = { ...collect(), status: 'plan' }; await write([n], [], today); await finish('saved', n); }),
      button(isNew ? '予定に入れる' : '保存', save, isNew || done ? 'primary' : '')];
    show(isNew ? '公開の記録を足す' : fullTitle(w), app === 'donemore' ? (isNew ? '' : `${placeOf(w)}・${stateText(w, today)}`) : 'DONE MORE に記録します', body, foot, () => dirty);
  }

  /* ---------- まとめて足す：RECON で売れたことのある作品のうち、まだ記録がないもの（DONE MORE の一覧から開く） ----------
     sales：[{ name, n, price, first }]（RECON の作品名ごと）、map：RECON での結びつけ */
  async function openBulk(opts) {
    const today = localToday(), cur = today.slice(0, 7), { works, cfg } = await read(), names = opts.sales.map((s) => s.name), used = new Set([...works.flatMap((w) => linksOf(w, names, opts.map)), ...(opts.map ? opts.map.keys() : [])]);
    const list = opts.sales.filter((s) => !used.has(s.name)).sort((a, b) => (a.first < b.first ? 1 : -1)), picks = new Map(), box = h('div', { class: 'sor-list' }), n = h('p', { class: 'sor-hint' }), old = check('半年より前の作品も出す', '', { onchange: () => fill() });
    const guess = (p) => (cfg.types.find((t) => t.price && t.price === p) || {}).id || '', types = cfg.types.map((t) => [t.id, t.name]);
    const go = button('選んだ作品を記録する', async () => {
      const add = []; picks.forEach((tid, name) => { const q = cfg.types.find((t) => t.id === tid), e = list.find((x) => x.name === name); if (!q) throw bad(`型を選んでいない作品があります：${name}`);
        const w = make(q, { title: name.slice(0, 80), date: e.first, ym: e.first.slice(0, 7), price: e.price || q.price, status: 'done', links: [name] }); if (w.sale >= w.price) { w.sale = 0; w.saleDays = 0; } add.push(w); if (q.follow && shiftYm(w.ym, 1) >= cur) add.push(slotFor(cfg, w)); });
      await write(add, [], today); const k = picks.size; picks.clear(); closeForm(true); if (opts.onDone) await opts.onDone(k);
    }, 'primary', true);
    const count = () => { n.textContent = `選んだ作品：${picks.size}件`; go.disabled = !picks.size; };
    const fill = () => { const a = list.filter((e) => old.box.checked || picks.has(e.name) || e.first.slice(0, 7) >= shiftYm(cur, -6)); box.replaceChildren(...a.map((e) => {
      const s = sel([['', '型を選ぶ'], ...types], picks.get(e.name) || guess(e.price), { 'aria-label': `${e.name} の型` }), c = check(e.name, `最初に売れた日 ${e.first}・${opts.masked ? '•••' : yen(e.price)}円・${e.n}本`, { checked: picks.has(e.name), onchange: () => { if (c.box.checked) picks.set(e.name, s.value); else picks.delete(e.name); count(); } });
      s.onchange = () => { picks.set(e.name, s.value); c.box.checked = true; count(); }; return h('div', { class: 'sor-imp' }, c, s); }), ...(a.length ? [] : [h('p', {}, '記録していない作品はありません。')])); };
    show('RECON の売上から足す', '公開済みの記録として入れます', [h('p', { class: 'sor-hint' }, '売れたことのある作品だけが出ます。公開した日は最初に売れた日、値段は売れた中でいちばん高い額を、仮に入れます。違うときは、入れた後に直せます。'), old, box, n], [go], () => picks.size > 0); fill(); count();
  }

  g.SORelease = { PLANS, LEVELS, TYPES, FIXED, DEF, NOTE, read, write, saveCfg, remove, bind, unbind, pushTitles, peek, exists, onChange, send, panelOnly, link, sums, feedOf, linksOf, shiftYm, monthEnd, squash, placeOf, isNote, isFree, forMember, fullTitle, whenOf, byDate, priceText, stateText, isDate, tag, openForm, openBulk, closeTop: () => closeForm(), isOpen };
})(globalThis);
