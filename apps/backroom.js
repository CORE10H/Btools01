/* BACKROOM：エグゼクティブの会員と記事の管理（SIDE-OPS のアプリの形）
   - 会員は「アカウント」ではなく「人」で持つ（persons）。1人に RECON の顧客を何件でも結びつけられる
   - 支払いは RECON の取引を読む。RECON に書くのは、ゲストの取引の割り当て（RECON の「割り当て」と同じ形）だけ
   - 閲覧ページへ送るのは、ランダムな番号・パスのハッシュ・期限だけ。名前や note ID は送らない */
(async function () {
  'use strict';
  const C = globalThis.BRCore, DEMO = globalThis.BRDemo || null; // BRDemo は手元の試作（非公開の backroom リポジトリ）だけにある
  const today = () => (DEMO && DEMO.today()) || new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
  // 本体が裏で開いたとき（?panel=1）は、公開計画の要約を送るだけ。会員のDB・閲覧ページには触れない（2026-12-29）
  if (new URLSearchParams(location.search).get('panel') === '1') { await globalThis.BRPlan.panelOnly(today()); return; }
  // 金額と名前を伏せる（本体の⚙の設定）。localStorage で受け取るので、開いた瞬間から効く。外すとその場で戻る
  let peek = false; const masked = () => { try { return localStorage.getItem('sideops_mask') === '1'; } catch { return false; } };
  const uid = (p) => p + '_' + Date.now().toString(36) + Array.from(crypto.getRandomValues(new Uint8Array(5)), (b) => (b % 36).toString(36)).join('');
  const $ = (id) => document.getElementById(id);
  const norm = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim();
  function h(tag, props, ...kids) {
    const e = document.createElement(tag);
    Object.entries(props || {}).forEach(([k, v]) => { if (v == null || v === false) return; if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k in e && k !== 'list') e[k] = v; else e.setAttribute(k, v); });
    e.append(...kids.flat().filter((x) => x != null && x !== false && x !== 0)); return e;
  }
  const btn = (t, fn, cls = '', dis = false) => h('button', { type: 'button', class: 'btn ' + cls, disabled: dis, onclick: (e) => run(fn, e.currentTarget) }, t);
  // 2回押し：1回目は色と文を変えるだけ。4秒たつか、ほかを押すと元に戻る
  function btn2(t, armed, fn, dis = false) {
    let on = false, timer; const b = h('button', { type: 'button', class: 'btn danger', disabled: dis }, t);
    const off = () => { on = false; clearTimeout(timer); b.textContent = t; b.classList.remove('armed'); };
    b.addEventListener('click', () => { if (!on) { on = true; b.textContent = armed; b.classList.add('armed'); timer = setTimeout(off, 4000); return; } off(); run(fn, b); });
    b.addEventListener('blur', off); return b;
  }
  let toastT; function toast(m) { $('toast').textContent = m; $('toast').classList.add('on'); clearTimeout(toastT); toastT = setTimeout(() => $('toast').classList.remove('on'), 3500); }
  let working = false;
  async function run(fn, b) { if (working) return; working = true; if (b) b.disabled = true; try { await fn(); } catch (e) { console.error(e); toast(e.message || 'うまくいきませんでした'); } finally { working = false; if (b && b.isConnected) b.disabled = false; } }

  /* ---------- 保存 ---------- */
  const req = (r) => new Promise((ok, ng) => { r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const done = (t) => new Promise((ok, ng) => { t.oncomplete = ok; t.onerror = t.onabort = () => ng(t.error || new Error('保存できませんでした')); });
  if (DEMO) await DEMO.prepare();
  const db = await new Promise((ok, ng) => { const r = indexedDB.open('sideops_backroom', 1); r.onupgradeneeded = () => ['persons', 'articles', 'images', 'log', 'settings'].forEach((s) => r.result.createObjectStore(s, { keyPath: s === 'settings' ? 'key' : 'id' })); r.onsuccess = () => ok(r.result); r.onerror = () => ng(r.error); });
  const all = (s) => req(db.transaction(s).objectStore(s).getAll());
  async function put(s, ...v) { const t = db.transaction(s, 'readwrite'); v.forEach((x) => t.objectStore(s).put(x)); await done(t); }
  async function del(s, ...ids) { const t = db.transaction(s, 'readwrite'); ids.forEach((x) => t.objectStore(s).delete(x)); await done(t); }
  // ほかのアプリの DB は「あるときだけ」開く（無いのに開くと空の DB を作って、そのアプリを壊す）
  async function openOther(name) {
    if (!(await indexedDB.databases()).some((d) => d.name === name)) return null;
    return new Promise((ok) => { const r = indexedDB.open(name); r.onupgradeneeded = () => r.transaction.abort(); r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); }; r.onerror = () => ok(null); });
  }
  let persons = [], articles = [], images = [], logs = [], cfg = {}, R = null, tab = 'month', plan = null, ageUrl = null;
  const SITE_URL = 'https://executive-room.eromaman.workers.dev'; // 閲覧ページの場所。変えるときは backroom.html の connect-src も同じにする
  const DEF = { salePlans: [], memberPlans: [], url: '', key: '', siteName: 'EXECUTIVE ROOM', tagline: '', look: 'library', siteDirty: true, rev: 0, dirty: false, review: null, ignore: [],
    template: '{名前} 様\n\nいつもプレミアムプランをご継続いただき、ありがとうございます。\n感謝の気持ちとして、専用記事をお読みいただけるエグゼクティブプランへご招待します。\n\n閲覧ページ：{URL}\nあなた専用のパス：{パス}\n\n・プレミアムプランをご継続の間、追加料金なしでお読みいただけます。\n・退会された場合は、退会日の翌々月1日から見られなくなり、継続月数は数え直しになります。それまでに再加入されれば、そのまま継続になります。\n・パスはお一人ずつ違います。ほかの方には渡さないでください。' };
  const setCfg = async (o) => { Object.assign(cfg, o); await put('settings', { key: 'main', value: cfg }); };
  const log = (text) => put('log', { id: uid('log'), at: today(), t: Date.now(), text });
  async function load() {
    [persons, articles, images, logs] = await Promise.all(['persons', 'articles', 'images', 'log'].map(all));
    const st = await all('settings'), c = st.find((x) => x.key === 'main'), ag = st.find((x) => x.key === 'ageImage'); if (ageUrl) URL.revokeObjectURL(ageUrl); ageUrl = ag ? URL.createObjectURL(ag.blob) : null; cfg = { ...DEF, ...(c ? c.value : {}) };
    R = await readRecon();
    await plan.load();
  }

  /* ---------- RECON を読む（購入者の決め方は recon.js の customerGidOf と同じ） ---------- */
  const GENERIC = new Set(['ゲスト', '退会したユーザー', '退会済みユーザー', '退会ユーザー', '名無し', '匿名', 'unknown', 'guest', '-', '―', '']);
  async function readRecon() {
    const d = await openOther('sideops_recon'); if (!d) return null;
    try {
      const t = d.transaction(['transactions', 'imports', 'readers', 'aliases', 'settings']);
      const [tx, im, readers, al, st] = await Promise.all(['transactions', 'imports', 'readers', 'aliases', 'settings'].map((s) => req(t.objectStore(s).getAll())));
      const rd = new Map(readers.map((r) => [r.id, r])), am = new Map(al.map((a) => [a.id, a]));
      const refunded = new Set(tx.filter((x) => x.kind === 'refund').map((x) => x.ptx));
      const sales = tx.filter((x) => x.kind === 'sale' && !refunded.has(x.ptx));
      const accounts = new Map(), pending = [], atOf = (x) => x.paidAt || x.date + 'T00:00:00+09:00';
      for (const x of sales) {
        if (!cfg.salePlans.includes(x.contentName)) continue;
        const a = am.get(JSON.stringify(['buyerTx', x.id])); let gid = null, name = '', noteId = '';
        if (a && rd.has(a.readerId)) gid = 'r:' + a.readerId;
        else if (norm(x.buyerKey) === 'ゲストユーザー') continue; // アカウントのない購入
        else if (x.buyerStatus === 'unidentifiable') { pending.push(x); continue; }
        else { const n = am.get(JSON.stringify(['buyer', x.buyerKey])); gid = n && rd.has(n.readerId) ? 'r:' + n.readerId : 'n:' + x.buyerKey; }
        const r = gid[0] === 'r' ? rd.get(gid.slice(2)) : null; name = r ? r.name : x.buyerName; noteId = (r && r.noteId) || '';
        if (!accounts.has(gid)) accounts.set(gid, { gid, name, noteId, pays: [], ats: [] });
        accounts.get(gid).pays.push(x.date); accounts.get(gid).ats.push(atOf(x));
      }
      const planNames = new Set(cfg.salePlans);
      const ms = st.find((s) => s.key === 'membership'), snaps = ((ms && ms.value && ms.value.snapshots) || []).slice().sort((a, b) => (a.date < b.date ? -1 : 1));
      // 公開計画用：作品ごとの売上。プレミアムの人が単品を買っていれば印を付ける（記事のプランの設定もれに気づくため）
      snaps.forEach((s) => s.members.forEach((m) => planNames.add(m.plan)));
      const txs = sales.filter((x) => !planNames.has(x.contentName)).map((x) => {
        const a = am.get(JSON.stringify(['buyerTx', x.id])) || am.get(JSON.stringify(['buyer', x.buyerKey])), r = a && rd.get(a.readerId), name = r ? r.name : x.buyerName || '名前なし', noteId = (r && r.noteId) || '';
        // 同じ人の別のアカウントの支払いも合わせて見る（毎月入り直す人がいるため）
        const gid = r ? 'r:' + r.id : 'n:' + x.buyerKey, p = persons.find((q) => (q.links || []).includes(gid)), ats = (p ? p.links : [gid]).flatMap((g) => (accounts.get(g) || { ats: [] }).ats);
        const lists = cfg.memberPlans.length ? snaps.map((s) => ({ date: s.date, present: snapHas(s, { name, noteId }) ? true : noteId && !(p && p.links.length > 1) ? false : null })) : [];
        return { content: x.contentName, date: x.date, amount: x.amount || 0, price: x.priceRaw || 0, gid, name, premium: C.premiumAt(atOf(x), ats, lists, p && p.quitDate) };
      });
      const last = im.reduce((m, x) => Math.max(m, x.importedAt || 0), 0);
      return { txs, workNames: Array.from(new Set(txs.map((x) => x.content))).sort(), accounts, pending: pending.sort((a, b) => (a.date < b.date ? -1 : 1)), snaps, readers, names: Array.from(new Set(sales.map((x) => x.contentName))).sort(), plans: Array.from(new Set(snaps.flatMap((s) => s.members.map((m) => m.plan)))).filter(Boolean),
        lastImport: last ? new Date(last + 9 * 3600000).toISOString().slice(0, 10) : null };
    } finally { d.close(); }
  }
  const inPlan = (m) => cfg.memberPlans.includes(m.plan);
  const snapHas = (s, a) => s.members.find((m) => inPlan(m) && (a.noteId ? m.noteId.toLowerCase() === a.noteId.toLowerCase() : norm(m.name) === norm(a.name) && !GENERIC.has(norm(m.name).toLowerCase())));
  function infoOf(p) {
    const acc = (p.links || []).map((g) => R && R.accounts.get(g)).filter(Boolean), pays = acc.flatMap((a) => a.pays);
    const s = R && R.snaps.filter((x) => x.date <= today()).at(-1);
    const ids = acc.concat((p.noteIds || []).map((n) => ({ noteId: n, name: '' })));
    return { pays, snapshot: s && cfg.memberPlans.length ? { date: s.date, present: ids.some((a) => snapHas(s, a)) } : null };
  }
  const ev = (p) => C.evaluate(p, infoOf(p), today());
  const noOf = (a) => { const o = new Set(); if (R && a.noteId) R.snaps.forEach((s) => s.members.forEach((m) => { if (m.no != null && m.noteId.toLowerCase() === a.noteId.toLowerCase()) o.add(m.no); })); return o; };
  const linked = () => new Set(persons.flatMap((p) => p.links || []));
  const free = () => (R ? Array.from(R.accounts.values()).filter((a) => !linked().has(a.gid)) : []);
  // 再加入かも：結びついていない人の初めての支払いが、途切れた人の最後の支払いの後、近い時期にある
  function rejoinHints() {
    const out = [];
    for (const a of free()) {
      const first = a.pays.slice().sort()[0], nos = noOf(a); let c = [];
      for (const p of persons) {
        if (cfg.ignore.includes(a.gid + '|' + p.id)) continue;
        const e = ev(p), i = infoOf(p).pays.sort().at(-1); if (!i || first <= i) continue;
        const same = (p.links || []).some((g) => R.accounts.get(g) && [...noOf(R.accounts.get(g))].some((n) => nos.has(n)));
        const lapsed = p.quitDate || ['check', 'grace', 'remove', 'stopped'].includes(e.status);
        if (same || (lapsed && C.diffDays(i, first) <= 92)) c.push({ p, same, i, why: same ? '会員番号が同じです' : `最後の支払い ${i} のあと、${first} から払っています` });
      }
      if (c.some((x) => x.same)) c = c.filter((x) => x.same);
      if (c.length) out.push({ a, c: c.sort((x, y) => (x.i < y.i ? 1 : -1)) });
    }
    return out;
  }
  function guestHints(x) { // その支払いに近い日のメンバー一覧から、まだその頃の支払いと結びついていないプレミアムの人を出す
    const near = R.snaps.map((q) => ({ q, d: C.diffDays(x.date, q.date) })).filter((o) => Math.abs(o.d) <= 35).sort((a, b) => (a.d < 0) - (b.d < 0) || Math.abs(a.d) - Math.abs(b.d)); // 払った後の一覧を先に見る（払う前の一覧には、まだ載っていないことがある）
    const s = near[0] && near[0].q;
    if (!s) return { date: null, list: [] };
    const accs = Array.from(R.accounts.values());
    return { date: s.date, list: s.members.filter((m) => inPlan(m) && !accs.some((a) => snapHas({ members: [m] }, a) && a.pays.some((d) => Math.abs(C.diffDays(d, x.date)) <= 20))) };
  }
  async function assignGuest(x, noteId) { // RECON の「割り当て」と同じ記録を作る
    const id = norm(noteId).replace(/^(https?:\/\/)?(www\.)?note\.com\//i, '').replace(/^@/, '').replace(/[/?#].*$/, '');
    if (!/^[A-Za-z0-9_]{1,64}$/.test(id)) throw new Error('note ID は英数字と「_」です');
    const d = await openOther('sideops_recon'); if (!d) throw new Error('RECON のデータが見つかりません');
    try {
      const t = d.transaction(['readers', 'aliases'], 'readwrite'), end = done(t), now = Date.now();
      let r = (await req(t.objectStore('readers').getAll())).find((q) => String(q.noteId || '').toLowerCase() === id.toLowerCase());
      if (!r) { r = { id: uid('r'), name: id, noteId: id, createdAt: now, updatedAt: now }; t.objectStore('readers').put(r); }
      t.objectStore('aliases').put({ id: JSON.stringify(['buyerTx', x.id]), type: 'buyerTx', txRecordId: x.id, readerId: r.id, createdAt: now });
      await end; await log(`${x.date} のゲストの支払いを ${r.name} に割り当て`);
    } finally { d.close(); }
  }

  /* ---------- 閲覧ページへ送る ---------- */
  async function api(method, path, body, to = cfg) { // to：保存する前の場所とキーで試すとき
    if (!to.url || !to.key) throw new Error('「設定」で閲覧ページの場所と管理キーを入れてください');
    let r; try { r = await fetch(to.url.replace(/\/+$/, '') + '/api/admin/' + path, { method, headers: { authorization: 'Bearer ' + to.key, ...(body ? { 'content-type': body instanceof Blob ? body.type : 'application/json' } : {}) }, body: body instanceof Blob ? body : body ? JSON.stringify(body) : undefined, credentials: 'omit' }); }
    catch { throw new Error('閲覧ページにつながりませんでした'); }
    const j = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(j.error || '閲覧ページが受け付けませんでした'), { status: r.status, rev: j.rev }); return j;
  }
  async function pushMembers(force) {
    await setCfg({ dirty: true });
    if (force) await setCfg({ rev: (await api('GET', 'status')).rev });
    const ms = [];
    for (const p of persons) if (p.stage === 'invited' && p.pass) ms.push({ id: p.viewId, hash: await C.hashPass(p.pass), until: p.protected ? null : p.until });
      else if (p.stage === 'stopped' && p.pass) ms.push({ id: p.viewId, hash: await C.hashPass(p.pass), until: p.stoppedAt || today() }); // 止めた人には「期間が終わった」と出す（消すと「パスが違う」になる）
    if (cfg.review && today() < cfg.review.until) ms.push({ id: cfg.review.viewId, hash: await C.hashPass(cfg.review.pass), until: cfg.review.until });
    const r = await api('PUT', 'members', { rev: cfg.rev, members: ms, allowEmpty: persons.length > 0 });
    await setCfg({ rev: r.rev, dirty: false, sentAt: today() });
  }
  const upload = async (blob) => (await api('POST', 'images', blob)).id; // 画像は1枚ずつそのまま送る
  // 名前・見た目・18歳確認の画像を送る
  async function pushSite() {
    await setCfg({ siteDirty: true });
    const a = (await all('settings')).find((x) => x.key === 'ageImage');
    await api('PUT', 'site', { name: cfg.siteName, look: cfg.look, tagline: cfg.tagline, ageImage: a ? await upload(a.blob) : null });
    await setCfg({ siteDirty: false });
  }
  async function savePersons(list, msg) {
    await put('persons', ...list.map((p) => ({ ...p, updatedAt: Date.now() }))); if (msg) await log(msg); await load();
    try { await pushMembers(); toast(msg || '保存しました'); } catch (e) { toast('この端末には保存しました。閲覧ページへは未反映です：' + e.message); }
    await refresh();
  }

  /* ---------- 画面 ---------- */
  const TABS = [['month', '今月'], ['plan', '公開計画'], ['people', '会員'], ['posts', '記事'], ['conf', '設定']];
  const ST = { active: ['継続', 'ok'], check: ['要確認', 'warn'], grace: ['猶予中', 'warn'], remove: ['除外できる', 'bad'], rejoined: ['再加入', 'warn'], restart: ['数え直し', 'warn'], stopped: ['停止中', 'dim'] };
  const SG = { watch: '招待前', invited: 'エグゼクティブ', stopped: '停止' };
  const tagOf = (e) => h('span', { class: 'tag ' + ST[e.status][1] }, ST[e.status][0]);
  // 「1. データ」の形の見出しは、番号を丸に入れて出す
  // 伏せているあいだ、名前の並ぶタブは中身を作らない（隠し忘れが出ないように、部分ではなく丸ごと）
  const covered = () => card('名前を伏せています', '本体の設定（⚙）の「金額と名前を伏せる」が入っています。', h('div', { class: 'acts' }, btn('この画面を閉じるまで見せる', () => { peek = true; draw(); })));
  const card = (t, hint, ...k) => { const m = typeof t === 'string' && /^(\d)\. (.+)$/.exec(t); return h('section', { class: 'card', id: m ? 'step' + m[1] : '' }, h('h2', {}, ...(m ? [h('span', { class: 'num' }, m[1]), m[2]] : [t].flat())), hint && h('p', { class: 'hint' }, hint), ...k); };
  // 触ると止まる設定は、いつも畳んでおく。2回押すと開く。タブを移る・アプリを閉じる（隠れる）と、また畳む
  const opened = new Set(); let foldT = 0;
  const fold = () => { opened.clear(); clearInterval(foldT); foldT = 0; };
  const locked = (t, hint, now, ...k) => opened.has(t)
    ? card(t, hint, ...k, h('div', { class: 'acts foldEnd' }, btn('畳む', () => { opened.delete(t); draw(); })))
    : card(t, null, h('p', { class: 'lockNow' }, now), h('div', { class: 'acts' }, btn2('変更する', 'もう一度押すと開きます', async () => {
      opened.add(t); draw(); if (!foldT) foldT = setInterval(() => { if (frameElement && !frameElement.getClientRects().length) { fold(); draw(); } }, 1000);
    })));
  const row = (main, sub, ...acts) => h('div', { class: 'row' }, h('div', { class: 'grow' }, ...[main].flat(), sub && h('small', {}, sub)), h('div', { class: 'acts' }, ...acts));
  const nameOf = (p) => h('span', {}, p.name + ' ', p.protected && h('span', { class: 'tag ok' }, '保護'), p.guest && h('span', { class: 'tag dim' }, 'ゲスト'));
  const field = (label, el) => h('label', { class: 'field' }, h('span', {}, label), el);
  const input = (v, o = {}) => h('input', { class: 'field-input', value: v ?? '', ...o });
  const check = (label, on, o = {}) => { const i = h('input', { type: 'checkbox', checked: !!on, ...o }); return Object.assign(h('label', { class: 'check' }, i, h('span', {}, label)), { box: i }); };
  async function refresh() { await load(); draw(); }
  function draw() {
    $('tabs').replaceChildren(...TABS.map(([k, t]) => h('button', { type: 'button', class: 'tab', role: 'tab', 'aria-selected': String(tab === k), onclick: () => { tab = k; fold(); plan.home(); draw(); scrollTo(0, 0); } }, t)));
    const top = [];
    if (cfg.dirty) top.push(h('div', { class: 'note bad' }, '会員の変更が、まだ閲覧ページに届いていません。', h('div', { class: 'acts' }, btn('もう一度送る', async () => { try { await pushMembers(); toast('届きました'); } finally { await refresh(); } }), btn2('この端末の内容で上書き', 'もう一度押すと上書き', async () => { await pushMembers(true); await log('この端末の会員一覧で上書き'); await refresh(); toast('上書きしました'); }))));
    if (!R) top.push(h('div', { class: 'note' }, 'RECON のデータが見つかりません。RECON で販売履歴とメンバー一覧を取り込んでください。'));
    else if (!cfg.salePlans.length || !cfg.memberPlans.length) top.push(h('div', { class: 'note' }, 'どれがプレミアムの支払いか、まだ決まっていません。「設定」で選んでください。'));
    $('main').replaceChildren(...top, ...(masked() && !peek && ['month', 'people'].includes(tab) ? [covered()] : { month: vMonth, plan: plan.view, people: vPeople, posts: vPosts, conf: vConf }[tab]()));
  }

  function vMonth() {
    if (!R) return [];
    const t = today(), list = persons.map((p) => ({ p, e: ev(p) })), out = [], snap = R.snaps.filter((s) => s.date <= t).at(-1), upto = C.extendTo(t);
    const old = !R.lastImport || C.diffDays(R.lastImport, t) > 35, oldS = !snap || C.diffDays(snap.date, t) > 35;
    out.push(card('1. データ', 'RECON に、販売履歴とメンバー一覧を同じ日に取り込みます。', h('div', { class: old ? 'warn' : 'ok' }, `販売履歴：${R.lastImport || 'なし'}${old ? '（古いです）' : ''}`), h('div', { class: oldS ? 'warn' : 'ok' }, `メンバー一覧：${snap ? snap.date : 'なし'}${oldS ? '（古いです）' : ''}`)));
    if (R.pending.length) out.push(card(`2. ゲストの支払い（${R.pending.length}件）`, 'だれの支払いかを選びます。残っている間は、だれも除外できません。', ...R.pending.map((x) => {
      const g = guestHints(x), sel = h('select', { class: 'field-select', 'aria-label': `${x.date} の支払いの人` }, h('option', { value: '' }, g.list.length ? `選ぶ（${g.date} の一覧から ${g.list.length}人）` : '候補がありません'), ...g.list.map((m) => { const r = R.readers.find((q) => String(q.noteId || '').toLowerCase() === m.noteId.toLowerCase()); return h('option', { value: m.noteId }, `${r ? r.name : m.name || '名前なし'}（@${m.noteId}・会員No ${m.no ?? '—'}）`); }));
      const free1 = input('', { placeholder: 'または note ID', 'aria-label': 'note ID' });
      return h('div', { class: 'row' }, h('div', { class: 'grow' }, `${x.date} ゲスト`, h('small', {}, x.contentName)), h('div', { class: 'grow' }, sel), h('div', { class: 'grow' }, free1), btn('割り当て', async () => { const v = free1.value.trim() || sel.value; if (!v) throw new Error('人を選ぶか、note ID を入れてください'); await assignGuest(x, v); toast('割り当てました'); await refresh(); }));
    })));
    const hints = rejoinHints();
    if (hints.length) out.push(card(`3. 再加入かもしれない人（${hints.length}件）`, '同じ人なら、継続月数を引き継ぎます。自動では決めません。', ...hints.map(({ a, c }) => {
      const sel = h('select', { class: 'field-select', 'aria-label': a.name + ' と同じ人' }, c.length > 1 && h('option', { value: '' }, `前からいる人を選ぶ（候補 ${c.length}人）`), ...c.map((x) => h('option', { value: x.p.id }, `${x.p.name}：${x.why}`)));
      return h('div', { class: 'row' }, h('div', { class: 'grow' }, `${a.name}${a.noteId ? `（@${a.noteId}）` : ''}`, h('small', {}, `${a.pays.slice().sort()[0]} から支払い`)), h('div', { class: 'grow' }, sel), h('div', { class: 'acts' },
        btn('同じ人', async () => { const p = persons.find((x) => x.id === sel.value); if (!p) throw new Error('だれと同じ人かを選んでください'); p.links = [...(p.links || []), a.gid]; await savePersons([p], `${a.name} を ${p.name} に結びつけ`); }, 'primary'),
        btn('どれも違う', async () => { await setCfg({ ignore: [...cfg.ignore, ...c.map((x) => a.gid + '|' + x.p.id)] }); await refresh(); toast('新しい人として「会員」の候補に出します'); })));
    })));
    const ask = list.filter(({ e }) => ['check', 'rejoined', 'restart'].includes(e.status));
    if (ask.length) out.push(card(`4. 確かめてほしい人（${ask.length}人）`, 'note の管理ページを見て決めてください。', ...ask.map(({ p, e }) => row([nameOf(p), ' ', tagOf(e)], e.why, ...(e.status === 'check' ? [btn('まだいる', async () => { p.seenAt = t; await savePersons([p], `${p.name}：いることを手で確認`); }), btn('退会した', () => quitForm(p))]
      : e.status === 'rejoined' ? [btn('継続にする', async () => { p.quitDate = null; await savePersons([p], `${p.name}：猶予の内の再加入なので継続`); }, 'primary')]
        : [btn2('数え直しにする', 'もう一度押すと数え直し', async () => { p.history = [...(p.history || []), { startDate: p.startDate, quitDate: p.quitDate }]; Object.assign(p, { startDate: e.back, quitDate: null, stage: 'watch', pass: null, until: null, invitedAt: null, sentAt: null }); await savePersons([p], `${p.name}：${e.back} から数え直し`); }), btn('特別に継続', async () => { p.quitDate = null; if (p.stage === 'stopped') { p.stage = p.pass ? 'invited' : 'watch'; p.until = p.pass ? upto : null; } await savePersons([p], `${p.name}：特別に継続`); })])))));
    const inv = list.filter(({ p, e }) => C.inviteDue(p, e, t)), unsent = list.filter(({ p }) => p.stage === 'invited' && !p.sentAt), soon = list.filter(({ p, e }) => p.stage === 'watch' && e.status === 'active' && !C.inviteDue(p, e, t) && p.startDate).sort((a, b) => (a.p.startDate < b.p.startDate ? -1 : 1));
    if (inv.length || unsent.length || soon.length) out.push(card(`5. 招待（${inv.length + unsent.length}人）`, '申込日から6か月経った、翌月の1日から招待できます。メールは自動では送りません。',
      ...inv.map(({ p }) => row(nameOf(p), `${p.startDate} 申込 → ${C.inviteDate(p.startDate)} から招待できます`, btn('招待を用意', async () => { Object.assign(p, { stage: 'invited', viewId: p.viewId || uid('m'), pass: C.newPass(), invitedAt: t, sentAt: null, until: upto }); await savePersons([p], `${p.name}：招待を用意`); inviteForm(p.id); }, 'primary'))),
      ...unsent.map(({ p }) => row([nameOf(p), ' ', h('span', { class: 'tag warn' }, '未送付')], `${p.invitedAt} に用意`, btn('文面を開く', () => inviteForm(p.id), 'primary'))),
      soon.length && h('p', { class: 'hint' }, 'このあと：' + soon.slice(0, 5).map(({ p }) => `${p.name}（${C.inviteDate(p.startDate)}）`).join('、'))));
    const rem = list.filter(({ p, e }) => e.status === 'remove'), gr = list.filter(({ e }) => e.status === 'grace');
    if (rem.length || gr.length) {
      const blocks = C.removalBlocks({ pendingCount: R.pending.length, hintCount: hints.length, lastImport: R.lastImport, today: t, dirty: cfg.dirty }), mass = C.isMass(rem.length, persons.filter((p) => p.stage === 'invited').length);
      const boxes = rem.map(({ p, e }) => { const c = check(`${p.name}（${SG[p.stage]}・退会 ${p.quitDate}）`, true); c.p = p; return c; }), conf = mass && check(`一度に${rem.length}人は多めです。取り込んだデータに抜けがないことを確かめました`, false);
      out.push(card(`6. 除外（${rem.length}人）`, '退会日の翌々月の1日になった人です。', ...boxes, ...blocks.map((b) => h('div', { class: 'note bad' }, b)), conf,
        rem.length && h('div', { class: 'acts' }, btn2('選んだ人を除外', 'もう一度押すと除外', async () => { const sel = boxes.filter((b) => b.box.checked).map((b) => b.p); if (!sel.length) throw new Error('人を選んでください'); if (conf && !conf.box.checked) throw new Error('人数の確認に印を付けてください'); sel.forEach((p) => Object.assign(p, { stage: 'stopped', until: null, stoppedAt: t })); await savePersons(sel, `除外：${sel.map((p) => p.name).join('、')}`); }, blocks.length > 0)),
        gr.length && h('p', { class: 'hint' }, '猶予中：' + gr.map(({ p, e }) => `${p.name}（${e.limit} まで）`).join('、'))));
    }
    const ext = list.filter(({ p, e }) => p.stage === 'invited' && !p.protected && e.status === 'active' && p.until < upto), exp = list.filter(({ p }) => p.stage === 'invited' && !p.protected && p.until && p.until <= upto && C.diffDays(t, p.until) <= 10 && !p.quitDate);
    out.push(card('7. 閲覧の期限', `続いている人の期限を ${upto} の前日まで延ばします。来月の確認が遅れても、止まりません。`, ...exp.map(({ p }) => h('div', { class: 'note' }, p.until <= t ? `${p.name} さんは、期限（${p.until}）が過ぎて見られません` : `${p.name} さんは ${p.until} から見られなくなります`)),
      ext.length ? h('div', { class: 'acts' }, btn(`${ext.length}人の期限を延ばす`, async () => { const l = ext.map(({ p }) => p); l.forEach((p) => { p.until = upto; }); await savePersons(l, `${l.length}人の期限を ${upto} まで延長`); }, 'primary'), h('span', { class: 'dim' }, ext.map(({ p }) => p.name).join('、'))) : h('div', { class: 'ok' }, '延ばす人はいません')));
    const steps = [['データ', old || oldS ? 1 : 0], ['ゲスト', R.pending.length], ['再加入', hints.length], ['確認', ask.length], ['招待', inv.length + unsent.length], ['除外', rem.length], ['期限', ext.length]], left = steps.filter((s) => s[1]).length, [y, mo] = t.split('-').map(Number);
    out.unshift(h('section', { class: 'hero' }, h('div', { class: 'heroTop' }, h('div', {}, h('p', { class: 'heroMonth' }, `${y}年`, h('b', {}, `${mo}月`)), h('p', { class: 'heroMsg' }, left ? `あと${left}つで、今月の作業が終わります` : '今月の作業は、すべて終わりました')),
      h('dl', { class: 'stats' }, ...[['エグゼクティブ', persons.filter((p) => p.stage === 'invited').length, '人'], ['招待前', persons.filter((p) => p.stage === 'watch').length, '人'], ['公開中の記事', articles.filter((a) => a.publishedAt).length, '本']].map(([k, v, u]) => h('div', {}, h('dt', {}, k), h('dd', {}, String(v), h('small', {}, u)))))),
      h('ol', { class: 'rail' }, ...steps.map(([k, n], i) => h('li', {}, h('button', { type: 'button', class: n ? 'todo' : 'fin', disabled: !out.some((c) => c.id === 'step' + (i + 1)), onclick: () => $('step' + (i + 1))?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, h('i', {}, n ? String(n) : '✓'), h('span', {}, k)))))));
    return out;
  }

  const monthsSince = (d) => { const t = today(); let n = 0; while (n < 600 && C.addMonths(d, n + 1) <= t) n++; return n; };
  function memberCard(p, e, sub, ...acts) {
    const m = p.startDate ? monthsSince(p.startDate) : 0, gold = p.stage === 'invited';
    return h('article', { class: 'member' + (gold ? ' gold' : '') + (p.stage === 'stopped' ? ' off' : '') }, h('div', { class: 'mTop' }, h('span', { class: 'ava', 'aria-hidden': 'true' }, Array.from(p.name)[0]), h('div', { class: 'grow' }, h('b', {}, p.name), h('div', { class: 'tags' }, h('span', { class: 'tag ' + (gold ? 'goldT' : 'dim') }, SG[p.stage]), tagOf(e), p.protected && h('span', { class: 'tag ok' }, '保護'), p.guest && h('span', { class: 'tag dim' }, 'ゲスト'))),
      p.stage !== 'stopped' && h('div', { class: 'streak' }, h('b', {}, String(m)), 'か月')),
      p.stage === 'watch' && h('div', { class: 'meter', title: '招待までの6か月' }, ...Array.from({ length: 6 }, (_, i) => h('i', { class: i < m ? 'on' : '' })), h('small', {}, `${C.inviteDate(p.startDate)} 招待`)),
      h('small', { class: 'dim' }, sub), h('div', { class: 'acts' }, ...acts));
  }
  function vPeople() {
    const f = free().map((a) => ({ a, s: C.streak(a.pays) })), out = [];
    out.push(card(`会員（${persons.length}人）`, null, h('div', { class: 'members' }, ...persons.slice().sort((a, b) => String(a.startDate).localeCompare(String(b.startDate))).map((p) => { const e = ev(p); return memberCard(p, e, `${p.startDate || '申込日なし'} 申込・${e.why}${p.stage === 'invited' ? `・閲覧 ${p.protected ? '期限なし' : p.until + ' の前日まで'}` : ''}`, p.stage === 'invited' && btn('文面', () => inviteForm(p.id)), btn('編集', () => personForm(p))); })), !persons.length && h('p', { class: 'hint' }, 'まだいません。下の候補から登録してください。'), h('div', { class: 'acts' }, btn('手で追加', () => personForm(null)))));
    if (f.length) out.push(card(`プレミアムを払っていて、まだ登録していない人（${f.length}人）`, '申込日は、続いている支払いの最初の日から出した候補です。note の管理ページと見比べてください。', ...f.map(({ a, s }) => row(`${a.name}${a.noteId ? `（@${a.noteId}）` : ''}`, `${s.start} から ${s.count}回・最後 ${s.last}${s.gapMonths ? `・支払いのない月 ${s.gapMonths}` : ''}`, btn('登録', () => personForm(null, a, s))))));
    return out;
  }
  function modal(title, body, ...foot) { $('modalBox').replaceChildren(h('h2', { class: 'modal-title' }, title), ...body, h('div', { class: 'foot' }, btn('閉じる', closeM), ...foot)); $('modal').classList.add('is-open'); $('modalBox').scrollTop = 0; }
  let guard = null;
  function closeM() { if (guard && guard() && !confirm('保存していない変更があります。閉じますか？')) return; guard = null; $('modal').classList.remove('is-open'); $('modalBox').replaceChildren(); }
  $('modal').addEventListener('mousedown', (e) => { if (e.target === $('modal')) closeM(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('modal').classList.contains('is-open')) closeM(); });

  function quitForm(p) {
    const d = input(p.quitDate || today(), { type: 'date', max: today() }), o = h('p', { class: 'hint' }), up = () => { o.textContent = C.isDate(d.value) ? `${C.removalDate(d.value)} から見られなくなります。その前日までに再加入すれば継続扱いです。` : '日付を入れてください'; }; d.oninput = up; up();
    modal(`${p.name} さんの退会日`, [field('退会日', d), o], btn('決める', async () => { if (!C.isDate(d.value) || d.value > today()) throw new Error('退会日を確かめてください'); p.quitDate = d.value; if (p.stage === 'invited') p.until = C.removalDate(d.value); closeM(); await savePersons([p], `${p.name}：退会日 ${d.value}`); }, 'primary'));
  }
  function personForm(p, a, s) {
    const isNew = !p; p = p ? { ...p } : { id: uid('p'), viewId: uid('m'), name: a ? a.name : '', startDate: s ? s.start : '', quitDate: null, links: a ? [a.gid] : [], stage: 'watch', protected: false, guest: false, memo: '', createdAt: Date.now() };
    const n = input(p.name, { maxLength: 60 }), st = input(p.startDate, { type: 'date' }), q = input(p.quitDate, { type: 'date' }), pr = check('保護（どんなデータでも止まらない・期限なし）', p.protected), gu = check('ゲストアカウントの人', p.guest), me = h('textarea', { class: 'field-textarea', style: 'min-height:60px', value: p.memo || '' });
    let links = [...p.links]; const lk = h('div'), inv = h('p', { class: 'hint' }), upI = () => { inv.textContent = C.isDate(st.value) ? `招待できる日：${C.inviteDate(st.value)}` : '申込日を入れると、招待できる日が出ます'; }; st.oninput = upI; upI();
    const drawL = () => { const f = free().filter((x) => !links.includes(x.gid)), sel = h('select', { class: 'field-select', 'aria-label': 'アカウントを足す', onchange: () => { if (sel.value) { links.push(sel.value); drawL(); } } }, h('option', { value: '' }, 'アカウントを足す…'), ...f.map((x) => h('option', { value: x.gid }, x.name + (x.noteId ? `（@${x.noteId}）` : ''))));
      lk.replaceChildren(...links.map((g) => { const x = R && R.accounts.get(g); return row(x ? x.name + (x.noteId ? `（@${x.noteId}）` : '') : '（RECON に見つかりません）', x ? `支払い ${x.pays.length}回・会員No ${[...noOf(x)].join('、') || '—'}` : g, btn('外す', () => { links = links.filter((y) => y !== g); drawL(); })); }), sel); }; drawL();
    modal(isNew ? '会員を登録' : p.name, [field('呼び名（この画面と招待文だけで使います）', n), h('div', { class: 'two' }, field('最初の申込日', st), field('退会日（いる間は空）', q)), inv, pr, gu, h('div', { class: 'field' }, h('span', {}, '結びつけたアカウント（RECON の顧客）'), lk), field('メモ', me)],
      !isNew && p.stage !== 'invited' && btn2('台帳から消す', 'もう一度押すと消えます', async () => { await del('persons', p.id); await log(`${p.name} を台帳から消した`); closeM(); await refresh(); }),
      p.stage === 'invited' && btn2('パスを作り直す', '今のパスは使えなくなります', async () => { p.pass = C.newPass(); p.sentAt = null; closeM(); await savePersons([p], `${p.name}：パスを作り直し`); inviteForm(p.id); }),
      btn('保存', async () => {
        if (!n.value.trim()) throw new Error('呼び名を入れてください'); if (!C.isDate(st.value) || st.value > today()) throw new Error('申込日を確かめてください'); if (q.value && (!C.isDate(q.value) || q.value < st.value || q.value > today())) throw new Error('退会日を確かめてください');
        const was = p.quitDate; Object.assign(p, { name: n.value.trim(), startDate: st.value, quitDate: q.value || null, protected: pr.box.checked, guest: gu.box.checked, memo: me.value, links });
        if (p.stage === 'invited' && p.quitDate && p.quitDate !== was) p.until = C.removalDate(p.quitDate); if (p.stage === 'invited' && !p.protected && !p.until) p.until = C.extendTo(today());
        closeM(); await savePersons([p], `${p.name}：${isNew ? '登録' : '変更'}`);
      }, 'primary'));
  }
  function inviteForm(id) {
    const p = persons.find((x) => x.id === id), txt = cfg.template.replaceAll('{名前}', p.name).replaceAll('{URL}', cfg.url).replaceAll('{パス}', p.pass);
    modal(`${p.name} さんへの招待`, [cfg.dirty ? h('div', { class: 'note bad' }, 'まだ閲覧ページに届いていないので、このパスでは入れません。') : null, h('p', { class: 'hint' }, 'コピーして、メールか note のメッセージで送ってください。'), h('pre', { id: 'inviteText' }, txt)].filter(Boolean),
      btn('文面をコピー', async () => { try { await navigator.clipboard.writeText(txt); toast('コピーしました'); } catch { const r = document.createRange(); r.selectNodeContents($('inviteText')); getSelection().removeAllRanges(); getSelection().addRange(r); toast('選びました。Ctrl+C でコピーしてください'); } }),
      !p.sentAt && btn('送付済みにする', async () => { p.sentAt = today(); await put('persons', p); await log(`${p.name}：招待を送付`); closeM(); await refresh(); }, 'primary', cfg.dirty));
  }

  /* ---------- 記事 ---------- */
  const RULE = { review: ['要確認', 'warn'], ok: ['規約内', 'ok'], ng: ['対象外', 'bad'] };
  const imgsOf = (id) => images.filter((i) => i.articleId === id).sort((a, b) => a.ord - b.ord);
  const sigOf = async (a, im) => C.hashPass(JSON.stringify([a.title, a.body, !!a.adult, im.map((i) => i.id)]).split('').map((c) => c.codePointAt(0).toString(36)).join('Z'));
  let thumbs = [];
  const thumb = (a) => { const i = imgsOf(a.id)[0]; if (!i) return h('span', { class: 'th' }, Array.from(a.title || '？')[0]); const u = URL.createObjectURL(i.blob); thumbs.push(u); return h('img', { class: 'th', src: u, alt: '' }); };
  function vPosts() {
    thumbs.splice(0).forEach((u) => URL.revokeObjectURL(u));
    return [card('記事', 'エグゼクティブの会員全員が読めます。「規約内」にして画像を見直した記事だけ公開できます。', h('div', { class: 'acts' }, btn('新しく書く', () => postForm(null), 'primary'), btn('MANUSCRIPT から取り込む', importForm)),
      ...articles.slice().sort((a, b) => b.updatedAt - a.updatedAt).map((a) => row([thumb(a), a.title || '（無題）', ' ', h('span', { class: 'tag ' + (a.publishedAt ? 'ok' : 'dim') }, a.publishedAt ? (a.changed ? '公開中・変更あり' : '公開中') : '下書き'), ' ', h('span', { class: 'tag ' + RULE[a.rule][1] }, RULE[a.rule][0])], `${a.body.length.toLocaleString()}字・画像 ${imgsOf(a.id).length}枚`, btn('編集', () => postForm(a)), btn(a.publishedAt ? '出し直す' : '公開へ', () => pubForm(a), a.publishedAt && !a.changed ? '' : 'primary'))))];
  }
  async function shrink(file) { // 長い辺1600pxに縮め、位置情報なども落とす
    const b = await createImageBitmap(file).catch(() => { throw new Error('読めない画像です：' + (file.name || '')); }), k = Math.min(1, 1600 / Math.max(b.width, b.height)), c = h('canvas', { width: Math.round(b.width * k), height: Math.round(b.height * k) });
    c.getContext('2d').drawImage(b, 0, 0, c.width, c.height); b.close();
    for (const q of [0.9, 0.8, 0.65, 0.5]) { const o = await new Promise((r) => c.toBlob(r, 'image/webp', q)); if (o && o.size <= 1300000 && ['image/webp', 'image/png'].includes(o.type)) return o; }
    throw new Error('画像を小さくできませんでした');
  }
  function postForm(a0, preset) {
    const a = a0 ? { ...a0 } : { id: uid('a'), title: '', body: '', rule: 'review', imagesOk: false, adult: false, createdAt: Date.now(), ...(preset || {}) }; let im = a0 ? imgsOf(a.id) : (preset && preset._im) || []; delete a._im; let touched = !a0 && !!preset;
    const t = input(a.title, { maxLength: 200 }), b = h('textarea', { class: 'field-textarea', style: 'min-height:260px', value: a.body, maxLength: 300000 }), r = h('select', { class: 'field-select' }, ...Object.entries(RULE).map(([k, v]) => h('option', { value: k, selected: a.rule === k }, v[0]))), ad = check('18歳以上向け（開く前に確認を出す）', a.adult), th = h('div', { class: 'thumbs' });
    [t, b, r, ad.box].forEach((x) => x.addEventListener('input', () => { touched = true; }));
    const urls = [], dt = () => th.replaceChildren(...im.map((i, n) => { const u = URL.createObjectURL(i.blob); urls.push(u); return h('figure', {}, h('img', { src: u, alt: `画像${n + 1}` }), h('figcaption', { class: 'acts' }, btn(`本文に置く [[画像${n + 1}]]`, () => { b.setRangeText(`\n[[画像${n + 1}]]\n`, b.selectionStart, b.selectionEnd, 'end'); touched = true; }), btn('外す', () => { im = im.filter((x) => x !== i); touched = true; a.imagesOk = false; dt(); toast('番号が変わります。本文の [[画像n]] を確かめてください'); }))); })); dt();
    const file = h('input', { type: 'file', accept: 'image/*', multiple: true, onchange: () => run(async () => { for (const f of file.files) { if (im.length >= 30) throw new Error('画像は30枚までです'); im.push({ id: uid('i'), articleId: a.id, blob: await shrink(f) }); } a.imagesOk = false; touched = true; file.value = ''; dt(); }) });
    modal(a0 ? '記事を編集' : '新しい記事', [field('タイトル', t), field('本文（｜漢字《かな》でルビ、行頭の # で見出し）', b), field('画像', file), th, field('note の規約の確認（迷ったら「note のプレミアムにそのまま載せられるか」で決める）', r), ad],
      a0 && !a0.publishedAt && btn2('消す', 'もう一度押すと消えます', async () => { await del('images', ...imgsOf(a.id).map((i) => i.id)); await del('articles', a.id); guard = null; closeM(); await refresh(); }),
      btn('保存', async () => {
        Object.assign(a, { title: t.value.trim(), body: b.value, rule: r.value, adult: ad.box.checked, updatedAt: Date.now() }); if (!a.title) throw new Error('タイトルを入れてください');
        im.forEach((i, n) => { i.ord = n; i.articleId = a.id; }); const keep = new Set(im.map((i) => i.id)), gone = imgsOf(a.id).filter((i) => !keep.has(i.id)).map((i) => i.id);
        a.changed = !!a.publishedAt && (await sigOf(a, im)) !== a.pubSig;
        await put('images', ...im); await del('images', ...gone); await put('articles', a); guard = null; closeM(); await refresh(); toast('保存しました（まだ公開していません）');
      }, 'primary'));
    guard = () => touched;
  }
  function pubForm(a) {
    const im = imgsOf(a.id), draft = { ...a, images: im }, ok = im.length ? check('全部の画像を見直しました', a.imagesOk) : null, area = h('div'), bt = btn2(a.publishedAt ? '出し直す' : '公開する', 'もう一度押すと、エグゼクティブの全員に見えます', async () => {
      const send = []; for (const i of im) { if (im.length > 1) toast(`画像を送っています（${send.length + 1}／${im.length}）`); send.push(await upload(i.blob)); }
      await api('PUT', 'articles/' + a.id, { title: a.title, body: a.body, adult: a.adult, rule: a.rule, images: send });
      Object.assign(a, { imagesOk: true, publishedAt: a.publishedAt || today(), changed: false, pubSig: await sigOf(a, im) }); await put('articles', a); await log(`公開：${a.title}`); closeM(); await refresh(); toast('公開しました');
    });
    const up = () => { draft.imagesOk = !ok || ok.box.checked; const pr = C.articleProblems(draft); area.replaceChildren(...pr.map((x) => h('div', { class: 'note bad' }, x))); bt.disabled = pr.length > 0; }; if (ok) ok.box.onchange = up; up();
    const n = persons.filter((p) => p.stage === 'invited').length;
    modal(`「${a.title}」を公開`, [h('p', {}, `見える人：エグゼクティブの会員 ${n}人（${masked() && !peek ? '名前は伏せています' : persons.filter((p) => p.stage === 'invited').map((p) => p.name).join('、') || 'まだいません'}）`),
      im.length ? h('div', { class: 'big' }, h('div', { class: 'thumbs' }, ...im.map((i, k) => h('figure', {}, h('img', { src: URL.createObjectURL(i.blob), alt: `画像${k + 1}` }))))) : null, im.length ? h('div', { class: 'hint' }, '見直す：体の一部だけを大きく写した構図・透け・下着姿・性的なポーズ。　載せない：露出（隠したものも）・性行為・未成年に見える人物の性的な表現。') : null, ok, area].filter(Boolean),
      a.publishedAt && btn2('公開をやめる', 'もう一度押すと消えます', async () => { await api('DELETE', 'articles/' + a.id); Object.assign(a, { publishedAt: null, changed: false }); await put('articles', a); await log(`公開をやめた：${a.title}`); closeM(); await refresh(); toast('閲覧ページから消しました'); }), bt);
  }
  async function importForm() {
    const d = await openOther('sideops_manuscript'); if (!d) throw new Error('MANUSCRIPT のデータが見つかりません');
    let ws, cs, is; try { const t = d.transaction(['works', 'chapters', 'images']); [ws, cs, is] = await Promise.all(['works', 'chapters', 'images'].map((s) => req(t.objectStore(s).getAll()))); } finally { d.close(); }
    const ls = ws.flatMap((w) => cs.filter((c) => c.workId === w.id && String(c.final || '').trim()).sort((x, y) => x.order - y.order).map((c) => ({ w, c, i: is.find((q) => q.id === c.id + ':img') })));
    modal('MANUSCRIPT から取り込む', [h('p', { class: 'hint' }, '本文のある章だけ出ます。写しを作るので、元の原稿は変わりません。'), ...ls.map(({ w, c, i }) => row(`${w.title}　${c.title || ''}`, `${c.final.length.toLocaleString()}字${i ? '・画像あり' : ''}${c.done ? '' : '・推敲中'}`, btn('取り込む', async () => { const im = i && i.blob ? [{ id: uid('i'), blob: await shrink(i.blob) }] : []; closeM(); postForm(null, { title: [w.title, c.title].filter(Boolean).join('　'), body: c.final, source: c.id, _im: im }); }))), !ls.length && h('p', {}, '取り込める章がありません。')].filter(Boolean));
  }

  /* ---------- 設定 ---------- */
  const LOOKS = [['lounge', 'ラウンジ', '濃い緑と真鍮。会員証と絵のカード'], ['library', '書斎', '木の本棚に、背表紙が並ぶ'], ['gallery', '図録', '白い余白と、大きな番号']];
  function vConf() {
    const pick = (label, opts, key) => h('div', { class: 'field' }, h('span', {}, label), ...(opts.length ? opts : cfg[key]).map((o) => check(o, cfg[key].includes(o), { onchange: (e) => run(async () => { await setCfg({ [key]: e.target.checked ? [...cfg[key], o] : cfg[key].filter((x) => x !== o) }); await refresh(); }) })), !opts.length && h('p', { class: 'hint' }, 'RECON に取り込むと、ここに出ます。'));
    const u = input(cfg.url || SITE_URL, { type: 'url', placeholder: 'https://…' }), k = input(cfg.key, { type: 'password', autocomplete: 'off' }), s = input(cfg.siteName, { maxLength: 60 }), tg = input(cfg.tagline, { maxLength: 120, placeholder: '例：続けてくださる方だけの、奥の部屋' }), t = h('textarea', { class: 'field-textarea', style: 'min-height:240px', value: cfg.template }), rv = cfg.review && today() < cfg.review.until ? cfg.review : null;
    const sel = [...new Set([...cfg.salePlans, ...cfg.memberPlans])];
    return [locked('プレミアムの見分け方', 'エグゼクティブの条件になるプランを選びます。', cfg.salePlans.length && cfg.memberPlans.length ? '選択中：' + sel.join('、') : 'まだ決まっていません。', pick('販売履歴の作品名', R ? R.names : [], 'salePlans'), pick('メンバー一覧のプラン名', R ? R.plans : [], 'memberPlans')),
      locked('閲覧ページ', 'つながったときだけ、この端末の中に保存します。', cfg.url && cfg.key ? `${cfg.url}（管理キーは保存済み）` : 'まだつながっていません。', field('場所（URL）', u), field('管理キー', k), h('div', { class: 'acts' }, btn('管理キーを新しく作ってコピー', async () => { const v = Array.from(crypto.getRandomValues(new Uint8Array(24)), (x) => x.toString(16).padStart(2, '0')).join(''); await navigator.clipboard.writeText(v); k.value = v; toast('コピーしました。閲覧ページの側にも同じ管理キーを入れてから、「つながるか試して保存」を押してください'); }), btn('つながるか試して保存', async () => { const to = { url: u.value.trim().replace(/\/+$/, ''), key: k.value.trim() }; let r; try { r = await api('GET', 'status', null, to); } catch (e) { throw new Error(e.message + '（保存していません。前の設定のままです）'); } await setCfg(to); await pushMembers(); await pushSite(); opened.delete('閲覧ページ'); await refresh(); toast(`つながりました（会員 ${r.members.length}人・記事 ${r.articles.length}本）`); }, 'primary'))),
      card('閲覧ページの見た目', cfg.siteDirty ? '変更がまだ閲覧ページに届いていません。' : null, h('div', { class: 'looks', role: 'radiogroup', 'aria-label': '見た目' }, ...LOOKS.map(([k, t, d]) => h('button', { type: 'button', class: 'look ' + k, role: 'radio', 'aria-checked': String(cfg.look === k), onclick: () => run(async () => { await setCfg({ look: k }); try { await pushSite(); toast(`「${t}」にしました`); } finally { await refresh(); } }) }, h('span', { class: 'sw', 'aria-hidden': 'true' }), h('b', {}, t), h('small', {}, d)))),
        field('閲覧ページの名前', s), field('入口のひとこと（パスを入れる前の人にも見えます）', tg), h('div', { class: 'acts' }, btn('保存', async () => { await setCfg({ siteName: s.value.trim() || DEF.siteName, tagline: tg.value.trim() }); await pushSite(); await refresh(); toast('閲覧ページに反映しました'); }, 'primary'))),
      card('18歳以上の確認に出す画像', '18歳以上向けの記事を開く前に出します。確認の前に見える絵なので、だれが見てもよいものにしてください。', ageUrl && h('img', { class: 'agePrev', src: ageUrl, alt: '今の画像' }), h('div', { class: 'acts' }, h('input', { type: 'file', accept: 'image/*', 'aria-label': '画像を選ぶ', onchange: (e) => run(async () => { const f = e.target.files[0]; if (!f) return; await put('settings', { key: 'ageImage', blob: await shrink(f) }); try { await pushSite(); toast('画像を反映しました'); } finally { await refresh(); } }) }), ageUrl && btn2('画像を外す', 'もう一度押すと外れます', async () => { await del('settings', 'ageImage'); try { await pushSite(); } finally { await refresh(); } }))),
      card('招待の文', '{名前}・{URL}・{パス} は、送る相手に合わせて入ります。', t, h('div', { class: 'acts' }, btn('保存', async () => { if (!t.value.includes('{URL}') || !t.value.includes('{パス}')) throw new Error('{URL} と {パス} は消さないでください'); await setCfg({ template: t.value }); toast('保存しました'); }, 'primary'))),
      card('確認用の閲覧者', 'note から中身の確認を求められたときに渡す、14日だけのパスです。', rv ? row(rv.pass, `${rv.until} の前日まで`, btn2('止める', 'もう一度押すと止まります', async () => { await setCfg({ review: null }); try { await pushMembers(); } finally { await refresh(); } })) : h('div', { class: 'acts' }, btn('作る', async () => { await setCfg({ review: { viewId: uid('m'), pass: C.newPass(), until: C.addDays(today(), 14) } }); try { await pushMembers(); await log('確認用の閲覧者を作成'); } finally { await refresh(); } }))),
      masked() && !peek ? card('記録', '名前を伏せているので、出していません。') : card('記録', null, ...logs.slice().sort((a, b) => b.t - a.t).slice(0, 60).map((l) => h('div', {}, h('span', { class: 'dim' }, l.at + '　'), l.text)), !logs.length && h('p', { class: 'hint' }, 'まだありません。'))];
  }
  plan = globalThis.BRPlan.create({ h, btn, btn2, field, input, check, card, modal, closeM, toast, uid, today, C, refresh, redraw: () => { if (tab === 'plan') draw(); }, setGuard: (f) => { guard = f; }, recon: () => R, masked: () => masked() && !peek });
  addEventListener('storage', (e) => { if (e.key === 'sideops_mask') { peek = false; if ($('modal').classList.contains('is-open') && masked()) { guard = null; closeM(); } draw(); } });
  // 本体のINTEL・タスクパネル・通知から：公開計画を開く（作品の指定があれば、その作品も）
  addEventListener('message', (e) => {
    if (e.source !== parent || parent === window || !e.data || e.data.type !== 'sideops:panel-open' || e.data.version !== 1) return;
    if ($('modal').classList.contains('is-open')) { toast('開いている画面を閉じてから、もう一度押してください'); return; }
    tab = 'plan'; fold(); plan.home(); draw(); scrollTo(0, 0); if (typeof e.data.planId === 'string' && e.data.planId) plan.open(e.data.planId);
  });
  if (DEMO) DEMO.bar($('demo'), refresh);
  addEventListener('focus', () => { if (!working && !$('modal').classList.contains('is-open') && !['INPUT', 'TEXTAREA', 'SELECT'].includes(document.activeElement?.tagName)) refresh(); }); // RECON で取り込んで戻ってきたとき
  await load(); if (cfg.dirty && cfg.url && cfg.key) await pushMembers().catch(() => {}); if (cfg.siteDirty && cfg.url && cfg.key) await pushSite().catch(() => {}); // 前に届かなかった変更を送り直す
  await refresh(); document.documentElement.dataset.ready = '1';
  if (parent !== window) parent.postMessage({ type: 'sideops:panel-ready', version: 1 }, location.origin && location.origin !== 'null' ? location.origin : '*');
})();
