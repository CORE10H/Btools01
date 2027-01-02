/* RECON「反応」タブ（2027-01-02）：noteのダッシュボードの記事一覧を貼り付けて、表示・ページビュー・スキ・売上・高評価を見比べる
   - 貼るたびに「その日の記録」として残す（reactions ストア：{ id: 'ブランド|日付', brand, date, createdAt, items: [{ t, d, i, p, l, c, y }] }）
     date＝いつまでの数字か・from＝いつからの数字か（'all'＝公開から全部、日付、''＝不明）。2027-01-02〜。1日だけ使った per（直近N日）は、読むときに from に直す
     t＝題名・d＝公開日・i＝インプレッション・p＝ページビュー・l＝スキ・c＝コメント・y＝売上。数字は、from が 'all' ならその日までの合計。期間で取った数字は、その期間の中で公開した記事だけ合計と同じ（isTotal）
   - 画面に出すのは、記事ごとの「いちばん新しい記録」。同じ期間でもう一度貼ると、同じ記事は上書き・ほかの記事はそのまま（数ページに分けて貼れる）
   - 高評価は一覧に出てこないので、メールの通知から受け取った rates（recon.js）を題名で突き合わせる
   DBの読み書きは recon.js から渡してもらう（ctx）。このファイルは recon.js より先に読み込む */
(function (g) {
  'use strict';
  const MAX_TEXT = 2 * 1024 * 1024, MAX_ITEMS = 5000, MAX_SNAPS = 400, TITLE_MAX = 300, SERIES_MAX = 60;
  const METRICS = { p: 'PV', i: '表示', l: 'スキ' };
  const RE_YMD = /^\d{4}-\d{2}-\d{2}$/;
  const isYmd = (s) => RE_YMD.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  const pct = (a, b) => (b ? a / b * 100 : 0);
  const fmt = (n) => n.toLocaleString('ja-JP');
  const p1 = (n) => n.toFixed(1) + '%';
  // その数字が「公開してからの合計」と言えるか。伸び・減退・前の記録との比較は、合計どうしだけで行う
  const isTotal = (from, pub) => from === 'all' || (!!from && from <= pub);
  const addDays = (s, n) => new Date(Date.parse(s + 'T00:00:00Z') + n * 86400000).toISOString().slice(0, 10);
  const md = (s) => `${Number(s.slice(5, 7))}/${Number(s.slice(8))}`;
  const ymd = (s) => `${s.slice(0, 4)}/${md(s)}`;
  const span = (from, to) => (from === 'all' ? `公開〜${md(to)}の合計` : from ? `${ymd(from)}〜${from.slice(0, 4) === to.slice(0, 4) ? md(to) : ymd(to)}の分` : '期間が不明');
  // 合計の記録を、1日に1つだけ（同じ日に期間の分もあれば、全期間で取ったほう）
  const totals = (points) => { const m = new Map(); points.filter((x) => x.total).forEach((x) => { if (!m.has(x.date) || x.from === 'all') m.set(x.date, x); }); return Array.from(m.values()); };
  const perDay = (n) => (n >= 10 ? Math.round(n).toLocaleString('ja-JP') : n.toFixed(1));
  // 合計の記録の並びから、1日あたりの増え方を出す。最初の区間（公開〜1回目の記録）は、公開から7日以内に貼ったときだけ使う（長いと、最初の勢いが薄まって見えるため）
  function rates(points, pub, f) {
    const a = totals(points), out = [];
    a.forEach((x, n) => {
      const age = dayDiff(x.date, pub), prev = a[n - 1];
      if (prev) out.push({ date: x.date, v: Math.max(0, x[f] - prev[f]) / Math.max(1, dayDiff(x.date, prev.date)) });
      else if (age >= 0 && age <= 7) out.push({ date: x.date, v: x[f] / Math.max(1, age) });
    });
    return out;
  }
  function momentum(rs) {
    const max = Math.max(0, ...rs.map((r) => r.v));
    return rs.length >= 2 && max > 0 ? { now: rs[rs.length - 1].v, max, left: Math.round(rs[rs.length - 1].v / max * 100) } : null;
  }
  // 公開からn日目の数字（記録と記録の間は、まっすぐ増えたものとして見積もる。外側は見積もらない）
  function curve(points, pub, f) {
    const c = totals(points).filter((x) => dayDiff(x.date, pub) >= 0).map((x) => ({ n: dayDiff(x.date, pub), v: x[f] }));
    if (c.length && c[0].n > 0 && c[0].n <= 7) c.unshift({ n: 0, v: 0, start: true });
    return c;
  }
  function valueAt(c, n) {
    for (let k = 0; k < c.length; k++) { if (c[k].n === n) return c[k].v; if (k && c[k - 1].n < n && n < c[k].n) return c[k - 1].v + (c[k].v - c[k - 1].v) * (n - c[k - 1].n) / (c[k].n - c[k - 1].n); }
    return null;
  }
  const median = (a) => { const s = a.slice().sort((x, y) => x - y), h = s.length >> 1; return s.length ? (s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2) : 0; };

  // 一覧の文字を読む。「2026年12月28日」の行を目印に、2行上＝題名・1行上＝状態・次の行＝数字5つ。読めない所は捨てずに返す
  function parse(text) {
    const L = String(text || '').replace(/\r\n?/g, '\n').split('\n').map((s) => s.trim()).filter(Boolean);
    const rows = [], bad = [], num = (x) => (/^[-‐−–—ー－]$/.test(x) ? 0 : /^[¥￥]?\d{1,3}(,\d{3})*円?$|^[¥￥]?\d+円?$/.test(x) ? Number(x.replace(/[^\d]/g, '')) : NaN);
    L.forEach((s, k) => {
      const m = /^(\d{4})年(\d{1,2})月(\d{1,2})日$/.exec(s);
      if (!m) return;
      const d = `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`, t = (L[k - 2] || '').slice(0, TITLE_MAX);
      // 数字は1行にまとまっていることも、1つずつ改行されていることもある
      let v = (L[k + 1] || '').split(/\s+/);
      if (v.length === 1) v = L.slice(k + 1, k + 6);
      v = v.map(num);
      if (!t || !isYmd(d) || v.length !== 5 || v.some((n) => !Number.isSafeInteger(n))) { bad.push((t || '（題名なし）').slice(0, 40)); return; }
      rows.push({ t, d, i: v[0], p: v[1], l: v[2], c: v[3], y: v[4] });
    });
    return { rows, bad };
  }
  // 題名からシリーズ名を推測する（手で直したものが優先）
  function guessSeries(t) {
    if (/お知らせ|ご案内/.test(t)) return 'お知らせ・案内';
    if (/^Vol\./i.test(t)) return 'Vol.';
    const m = /「(.+?)」/.exec(t);
    return (m ? m[1].split(/[~〜～]/)[0] : t).trim().slice(0, SERIES_MAX) || t.slice(0, SERIES_MAX);
  }
  const shortTitle = (t) => { const m = /^(.*?「)([^~〜～」]+)[~〜～][^」]*(」.*)$/.exec(t); return m ? m[1] + m[2] + '…' + m[3] : t; };
  const sanitizeSnap = (s) => {
    if (!s || typeof s.id !== 'string' || !isYmd(s.date) || !Array.isArray(s.items)) return null;
    const n = (v) => (Number.isSafeInteger(v) && v >= 0 ? v : 0);
    const items = s.items.slice(0, MAX_ITEMS).filter((x) => x && typeof x.t === 'string' && x.t && isYmd(x.d)).map((x) => ({ t: x.t.slice(0, TITLE_MAX), d: x.d, i: n(x.i), p: n(x.p), l: n(x.l), c: n(x.c), y: n(x.y) }));
    return { id: s.id, brand: typeof s.brand === 'string' ? s.brand : '', date: s.date, from: s.from === 'all' || (isYmd(s.from) && s.from <= s.date) ? s.from : s.from == null && s.per === 'all' ? 'all' : s.from == null && /^(7|28|365)$/.test(s.per) ? addDays(s.date, 1 - Number(s.per)) : '', createdAt: Number(s.createdAt) || 0, items };
  };

  function create(ctx) {
    const { $, el, yen, normKey } = ctx;
    let snaps = [], series = {}, view = 'art', who = 'all', sort = { k: 'd', dir: -1 }, gsort = { ser: { k: 'r', dir: -1 }, mon: { k: 'k', dir: -1 } }, range = '', histOpen = false, openSeries = null, brandSel = '', parsed = null, detailKey = null, metric = 'p', mates = [];
    const keyOf = (x) => x.d + '\n' + normKey(x.t);
    const seriesOf = (t) => series[normKey(t)] || guessSeries(t);
    const today = () => ctx.today();

    function load(rows, seriesValue) {
      snaps = rows.map(sanitizeSnap).filter(Boolean).sort((a, b) => (a.date < b.date ? -1 : 1));
      series = {};
      if (seriesValue && typeof seriesValue === 'object') Object.entries(seriesValue).forEach(([k, v]) => { if (typeof v === 'string' && v.trim()) series[k] = v.trim().slice(0, SERIES_MAX); });
    }
    const hasData = () => snaps.length > 0;
    const since = () => snaps.map((s) => s.createdAt).filter(Boolean);

    // 記事ごとに、いちばん新しい記録と、これまでの動き
    function articles(brand) {
      const m = new Map();
      snaps.filter((s) => !brand || s.brand === brand).forEach((s) => s.items.forEach((x) => {
        const k = s.brand + '\n' + keyOf(x);
        const a = m.get(k) || { key: k, points: [] }, total = isTotal(s.from, x.d);
        // 出す数字は、いちばん新しい「合計」。合計が1つもないときだけ、期間の分の数字を出す
        if (total || !a.total) Object.assign(a, x, { at: s.date, brand: s.brand, from: s.from, total });
        a.points.push({ date: s.date, i: x.i, p: x.p, l: x.l, y: x.y, from: s.from, total });
        m.set(k, a);
      }));
      const rateBy = new Map();
      ctx.rates().forEach((r) => rateBy.set(r.titleKey, (rateBy.get(r.titleKey) || 0) + 1));
      const list = Array.from(m.values());
      list.forEach((a) => { a.ser = seriesOf(a.t); a.r = pct(a.p, a.i); a.lr = pct(a.l, a.p); a.h = rateBy.get(normKey(a.t)) || 0; a.age = dayDiff(a.at, a.d); });
      return list;
    }
    /* 見る期間：'' ＝公開からの合計／'diff|前|後' ＝全期間で貼った2回の差（増えた分）／'rec|いつから|いつまで' ＝期間を指定して貼った記録そのまま */
    function ranges(list) {
      const out = new Map(), byBrand = new Map();
      list.forEach((s) => {
        if (s.from === 'all') { if (!byBrand.has(s.brand)) byBrand.set(s.brand, []); byBrand.get(s.brand).push(s.date); }
        else if (s.from) out.set(`rec|${s.from}|${s.date}`, { to: s.date, label: `${span(s.from, s.date)}（貼った記録）` });
      });
      byBrand.forEach((d) => {
        for (let n = 1; n < d.length; n++) out.set(`diff|${d[n - 1]}|${d[n]}`, { to: d[n], label: `${ymd(d[n - 1])} → ${md(d[n])} に増えた分` });
        if (d.length > 2) out.set(`diff|${d[0]}|${d[d.length - 1]}`, { to: d[d.length - 1], label: `${ymd(d[0])} → ${md(d[d.length - 1])} に増えた分（最初の記録から）` });
      });
      return Array.from(out, ([id, v]) => ({ id, ...v })).sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : a.id < b.id ? 1 : -1));
    }
    function inRange(list, sel) {
      const [kind, from, to] = sel.split('|'), got = [];
      const hs = new Map();
      ctx.rates().forEach((r) => { if (r.date <= to && (kind === 'rec' ? r.date >= from : r.date > from)) hs.set(r.titleKey, (hs.get(r.titleKey) || 0) + 1); });
      let skip = 0;
      list.forEach((a) => {
        const at = (date, f) => a.points.find((x) => x.date === date && x.from === f);
        let v;
        if (kind === 'rec') { v = at(to, from); if (!v) return; } else {
          const b = at(to, 'all'), p = at(from, 'all');
          if (!b) return;
          if (!p && a.d < from) { skip++; return; } // 前の記録に無い古い記事は、いつ増えたか分からないので出さない
          const g = (f) => Math.max(0, b[f] - (p ? p[f] : 0));
          v = { i: g('i'), p: g('p'), l: g('l'), y: g('y') };
        }
        const o = { ...a, i: v.i, p: v.p, l: v.l, y: v.y, h: hs.get(normKey(a.t)) || 0, at: to, age: dayDiff(to, a.d), ranged: true };
        o.r = pct(o.p, o.i); o.lr = pct(o.l, o.p);
        got.push(o);
      });
      return { list: got, skip };
    }
    function flags(a, mid) {
      const f = [];
      if (!a.ranged && !a.total && a.from) f.push(['warn', `${span(a.from, a.at)}だけ`, '公開してからの合計ではありません。全期間で取って貼ると、合計になります']);
      if (a.age < 7) f.push(['new', `公開${Math.max(a.age, 0)}日目`, 'まだ数字が伸びる途中です']);
      if (mid && a.i && a.r < mid / 1.5) f.push(['low', '開かれにくい', `閲覧率が、まん中の値（${p1(mid)}）の3分の2より低い記事です`]);
      if (mid && a.r > mid * 1.5) f.push(['good', '開かれやすい', `閲覧率が、まん中の値（${p1(mid)}）の1.5倍より高い記事です`]);
      if (a.l > a.p) f.push(['warn', '開かずにスキ', 'スキがページビューより多い記事です']);
      return f;
    }
    const bar = (v, max) => { const b = el('span', 'rx-bar'), i = el('i'); i.style.width = Math.max(2, pct(v, max)) + '%'; b.append(i); return b; };
    const pill = (label, on, fn, data) => { const b = el('button', 'fans-who-btn', label); b.type = 'button'; b.setAttribute('aria-pressed', String(on)); b.dataset.rx = data; b.addEventListener('click', () => { fn(); render(); const n = $('reactInner').querySelector(`[data-rx="${data}"]`); if (n) n.focus({ preventScroll: true }); }); return b; };
    const COLS = [['t', '記事'], ['d', '公開日'], ['i', '表示'], ['p', 'PV'], ['r', '閲覧率'], ['l', 'スキ'], ['lr', 'スキ率'], ['h', '高評価'], ['y', '売上']];
    const CELL = { d: (a) => a.d.slice(2).replace(/-/g, '/'), i: (a) => fmt(a.i), p: (a) => fmt(a.p), r: (a) => p1(a.r), l: (a) => fmt(a.l), lr: (a) => p1(a.lr), h: (a) => (a.h ? String(a.h) : ''), y: (a) => (a.y ? yen(a.y) : '') };
    function numCell(label, text, b) { const d = el('td', 'rx-r num'); d.dataset.l = label; if (b) d.append(b); d.append(document.createTextNode(text)); return d; }

    const TIPS = {
      t: '記事の題名です。題名を押すと、伸び方・勢い・高評価をくれた人が開きます。', d: '記事を公開した日です。',
      i: '記事が note の一覧やおすすめなどに表示された回数（インプレッション）です。開かれたかどうかは問いません。', p: '記事のページが開かれた回数（ページビュー）です。',
      r: 'ページビュー ÷ 表示。見かけた人のうち、どれだけ開いたか。題名と見出し画像の引きの強さの目安です。', l: '付いたスキの数です。', lr: 'スキ ÷ ページビュー。一覧から開かずにスキを付けられるので、100%を超えることがあります。',
      h: '「記事が高評価されました！」のメールから数えた数です。同じ人が同じ記事に付け直した分は1つに数えます。', y: 'note の一覧に出ている売上です。CSV から取り込んだ売上とは別です。',
      n: 'まとめた記事の本数です。', ia: '1本あたりの表示（インプレッション）の平均です。', pa: '1本あたりのページビューの平均です。', la: '1本あたりのスキの平均です。',
      ser: '題名の「」から自動で分けたシリーズです。名前を押すと、話ごとの減り方が開きます。', mon: '記事を公開した月です。売れた月ではありません。', gr: 'まとめた記事ぜんぶの、ページビュー ÷ 表示です。', gy: 'まとめた記事の、note の一覧に出ている売上の合計です。',
    };
    const GCOLS = [['k', ''], ['n', '本数', 'n'], ['ia', '表示 / 本', 'ia'], ['pa', 'PV / 本', 'pa'], ['r', '閲覧率', 'gr'], ['la', 'スキ / 本', 'la'], ['lr', 'スキ率', 'lr'], ['h', '高評価', 'h'], ['y', '売上', 'gy']];
    // 項目の説明：カーソルを合わせる・キーボードで選ぶと出る
    function hideTip() { const t = document.getElementById('rxTip'); if (t) t.remove(); }
    function showTip(b, text) {
      hideTip();
      const t = el('div', 'rx-tip', text), r = b.getBoundingClientRect();
      t.id = 'rxTip'; t.setAttribute('role', 'tooltip');
      document.body.append(t);
      t.style.left = Math.max(8, Math.min(r.left, innerWidth - t.offsetWidth - 8)) + 'px';
      t.style.top = (r.bottom + 6 + t.offsetHeight > innerHeight ? r.top - t.offsetHeight - 6 : r.bottom + 6) + 'px';
    }
    function headRow(cols, st, set) {
      const h = el('tr');
      cols.forEach(([k, l, tip]) => {
        const th = el('th', k === cols[0][0] ? '' : 'rx-r'), b = el('button', 'rx-sort', l + (st.k === k ? (st.dir < 0 ? ' ▼' : ' ▲') : ''));
        b.type = 'button'; b.dataset.sort = k; b.setAttribute('aria-describedby', 'rxTip');
        b.addEventListener('click', () => { set({ k, dir: st.k === k ? -st.dir : k === 't' ? 1 : -1 }); render(); const n = $('reactInner').querySelector(`[data-sort="${k}"]`); if (n) n.focus({ preventScroll: true }); hideTip(); });
        b.addEventListener('mouseenter', () => showTip(b, TIPS[tip || k])); b.addEventListener('mouseleave', hideTip);
        b.addEventListener('focus', () => { if (b.matches(':focus-visible')) showTip(b, TIPS[tip || k]); }); b.addEventListener('blur', hideTip);
        if (st.k === k) th.setAttribute('aria-sort', st.dir < 0 ? 'descending' : 'ascending');
        th.append(b); h.append(th);
      });
      const head = el('thead'); head.append(h);
      return head;
    }
    // スマホの幅では表の見出しが出ないので、並べ替えは選ぶ形で。項目の説明もここに
    function phoneSort(cols, st, set) {
      const box = el('div', 'rx-msort'), sw = el('div', 'rx-row'), s = el('select', 'field-input rx-auto'); s.setAttribute('aria-label', '並べ替え');
      cols.forEach(([k, l]) => { const o = el('option', '', l + 'で並べる'); o.value = k; s.append(o); });
      s.value = st.k; s.addEventListener('change', () => { set({ k: s.value, dir: s.value === 't' ? 1 : -1 }); render(); });
      const dir = el('button', 'btn', st.dir < 0 ? '大きい順 ▼' : '小さい順 ▲'); dir.type = 'button'; dir.addEventListener('click', () => { set({ k: st.k, dir: -st.dir }); render(); });
      const d = el('details', 'rx-hist rx-words'); d.append(el('summary', '', '項目の説明'));
      cols.forEach(([k, l, tip]) => { const p = el('p', 'field-hint'); p.append(el('b', '', l + '：'), document.createTextNode(TIPS[tip || k])); d.append(p); });
      sw.append(s, dir); box.append(sw, d);
      return box;
    }
    const sorted = (list, st, tie) => list.slice().sort((a, b) => ((a[st.k] < b[st.k] ? -1 : a[st.k] > b[st.k] ? 1 : 0) * st.dir) || tie(a, b));

    function artTable(list, mid, max) {
      const t = el('table', 'rx-tbl'), head = headRow(COLS, sort, (v) => { sort = v; });
      const body = el('tbody');
      sorted(list, sort, (a, b) => (a.d < b.d ? 1 : -1)).forEach((a) => {
        const tr = el('tr'), td = el('td', 'rx-ttl'), b = el('button', 'rx-link', shortTitle(a.t));
        b.type = 'button'; b.title = a.t; b.addEventListener('click', () => openDetail(a.key));
        const fl = el('div', 'rx-flags');
        flags(a, mid).forEach(([c, l, tip]) => { const s = el('span', 'rx-flag is-' + c, l); s.title = tip; fl.append(s); });
        td.append(b, fl); tr.append(td);
        COLS.slice(1).forEach(([k, l]) => tr.append(numCell(l, CELL[k](a), k === 'r' ? bar(a.r, max) : null)));
        body.append(tr);
      });
      t.append(head, body);
      return t;
    }
    function groups(list, keyFn) {
      const m = new Map();
      list.forEach((a) => { const k = keyFn(a); if (!m.has(k)) m.set(k, []); m.get(k).push(a); });
      return Array.from(m, ([k, a]) => { const s = (f) => a.reduce((x, r) => x + r[f], 0), i = s('i'), p = s('p'), l = s('l'); return { k, a, n: a.length, i, p, l, y: s('y'), h: s('h'), ia: i / a.length, pa: p / a.length, la: l / a.length, r: pct(p, i), lr: pct(l, p) }; });
    }
    function groupTable(all, label, which) {
      const drill = which === 'ser', cols = [['k', label, which], ...GCOLS.slice(1)], set = (v) => { gsort[which] = v; }, gs = sorted(all, gsort[which], (a, b) => (a.k < b.k ? 1 : -1));
      const wrap = el('div'), t = el('table', 'rx-tbl'), max = Math.max(...gs.map((x) => x.r)), head = headRow(cols, gsort[which], set);
      const body = el('tbody');
      gs.forEach((x) => {
        const tr = el('tr'), td = el('td', 'rx-ttl'), on = drill && openSeries === x.k;
        if (drill) { const b = el('button', 'rx-link', x.k); b.type = 'button'; b.setAttribute('aria-expanded', String(on)); b.addEventListener('click', () => { openSeries = on ? null : x.k; render(); }); td.append(b); } else td.append(document.createTextNode(x.k));
        tr.append(td, numCell('本数', String(x.n)), numCell('表示 / 本', fmt(Math.round(x.i / x.n))), numCell('PV / 本', (x.p / x.n).toFixed(1)), numCell('閲覧率', p1(x.r), bar(x.r, max)), numCell('スキ / 本', (x.l / x.n).toFixed(1)), numCell('スキ率', p1(x.lr)), numCell('高評価', x.h ? String(x.h) : ''), numCell('売上', x.y ? yen(x.y) : ''));
        body.append(tr);
        if (on) { const r = el('tr', 'rx-drop'), c = el('td'); c.colSpan = 9; c.append(fall(x.a)); r.append(c); body.append(r); }
      });
      t.append(head, body);
      wrap.append(phoneSort(cols, gsort[which], set), t);
      return wrap;
    }
    // 公開順のページビュー：1本目を100%として、どこで減るか（同じ日に公開したものは、一覧の下＝先に公開したもの から）
    function fall(list) {
      const order = new Map(list.map((a, n) => [a.key, n]));
      const a = list.slice().sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : order.get(y.key) - order.get(x.key))), max = Math.max(1, ...a.map((x) => x.p));
      const w = el('div', 'rx-fall');
      w.append(el('div', 'field-hint', '公開した順のページビュー（1本目を100%とした割合）'));
      a.forEach((x) => {
        const r = el('div', 'rx-fr'), m = /」\s*(\S.*)$/.exec(x.t), n = el('span', 'rx-fn', m ? m[1] : shortTitle(x.t));
        n.title = x.t;
        r.append(n, bar(x.p, max), el('span', 'num rx-r', fmt(x.p)), el('span', 'num rx-r', a[0].p ? Math.round(pct(x.p, a[0].p)) + '%' : '—'), el('span', 'rx-mid', x.age < 7 ? '途中' : ''));
        w.append(r);
      });
      return w;
    }

    // 描き直しても、見ていた位置を保つ（下まで見ながら見出しで並べ替えられるように）
    function render() {
      const v = $('view-react'), keep = v ? v.scrollTop : 0;
      hideTip(); paint();
      if (v) v.scrollTop = keep;
    }
    function paint() {
      const box = $('reactInner');
      if (!box) return;
      box.textContent = '';
      const brands = ctx.brands(), used = new Set(snaps.map((s) => s.brand));
      if (brandSel && !used.has(brandSel)) brandSel = '';
      const mine = snaps.filter((s) => !brandSel || s.brand === brandSel);
      const top = el('div', 'rx-row'), add = el('button', 'btn primary', 'note の一覧を貼り付ける');
      add.type = 'button'; add.id = 'rxPasteBtn'; add.addEventListener('click', openPaste);
      const week = el('button', 'btn', '週1回の作業にする（DONE MORE ›）');
      week.type = 'button'; week.id = 'rxWeekly'; week.title = 'DONE MORE に、毎週くり返すタスクを作ります。もうあれば、そのタスクを開きます'; week.addEventListener('click', () => ctx.openOwner('donemore', { kind: 'rxTask' }));
      top.append(add, week);
      if (mine.length) top.append(el('span', 'field-hint', `${mine[mine.length - 1].date.replace(/-/g, '/')} 時点`));
      if (used.size > 1) {
        const s = el('select', 'field-input rx-auto'); s.setAttribute('aria-label', 'ブランドで絞り込み');
        [['', 'すべてのブランド'], ...Array.from(used, (id) => [id, (brands.find((b) => b.id === id) || {}).name || '（ブランドなし）'])].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; s.append(o); });
        s.value = brandSel; s.addEventListener('change', () => { brandSel = s.value; render(); }); top.append(s);
      }
      box.append(top);
      if (!mine.length) {
        box.append(el('p', 'field-hint', 'note のダッシュボードの記事一覧をコピーして貼ると、表示・ページビュー・スキ・売上を記事ごと・シリーズごと・月ごとに見比べられます。週に1回ほど貼ると、公開してからの伸び方も分かります。'));
        return;
      }
      const unk = mine.filter((s) => !s.from).length;
      if (unk) box.append(el('p', 'rx-warn rx-note', `いつからの数字か分からない記録が ${unk}回あります。いちばん下の「貼り付けた記録」で選ぶと、伸び方や「見る期間」に使えます。`));
      const rs = ranges(mine), whole = articles(brandSel);
      if (range && !rs.some((r) => r.id === range)) range = '';
      const pick = el('div', 'rx-row'), lab = el('label', '', '見る期間'), ps = el('select', 'field-input rx-auto'); ps.id = 'rxRange'; lab.htmlFor = 'rxRange';
      [{ id: '', label: '公開からの合計' }, ...rs].forEach((r) => { const o = el('option', '', r.label); o.value = r.id; ps.append(o); });
      ps.value = range; ps.addEventListener('change', () => { range = ps.value; render(); $('rxRange').focus({ preventScroll: true }); });
      pick.append(lab, ps);
      if (!rs.length) pick.append(el('span', 'field-hint', 'もう1回貼ると、その間に増えた分だけを見られます'));
      box.append(pick);
      const cutd = range ? inRange(whole, range) : { list: whole, skip: 0 }, list = cutd.list;
      if (cutd.skip) box.append(el('p', 'field-hint', `前の記録に入っていない古い記事 ${cutd.skip}本は、いつ増えたか分からないので出していません。`));
      const sum = (f) => list.reduce((x, a) => x + a[f], 0), mid = median(list.filter((a) => a.i).map((a) => a.r)), max = Math.max(...list.map((a) => a.r));
      const tiles = el('div', 'rx-tiles');
      const tile = (l, v, n) => { const d = el('div', 'rx-tile'); d.append(el('div', 'field-hint', l), el('div', 'rx-big num', v), el('div', 'field-hint', n)); tiles.append(d); };
      tile('表示（インプレッション）', fmt(sum('i')), `${list.length}記事`);
      tile('ページビュー', fmt(sum('p')), `閲覧率 ${p1(pct(sum('p'), sum('i')))}`);
      tile('スキ', fmt(sum('l')), `ページビューの ${p1(pct(sum('l'), sum('p')))}`);
      tile('高評価', fmt(sum('h')), `${list.filter((a) => a.h).length}記事（メールの記録から）`);
      tile('売上', yen(sum('y')), `${list.filter((a) => a.y).length}記事で売上`);
      box.append(tiles);
      const tabs = el('div', 'rx-row');
      [['art', '記事ごと'], ['ser', 'シリーズごと'], ['mon', '月ごと']].forEach(([v, l]) => tabs.append(pill(l, view === v, () => { view = v; }, 'v-' + v)));
      box.append(tabs);
      if (view === 'art') {
        const f = el('div', 'rx-row');
        [['all', 'すべて'], ['good', '開かれやすい'], ['low', '開かれにくい'], ['warn', '開かずにスキ'], ['rate', '高評価あり'], ['sold', '売れた']].forEach(([v, l]) => f.append(pill(l, who === v, () => { who = v; }, 'w-' + v)));
        const shown = list.filter((a) => who === 'all' || (who === 'sold' ? a.y : who === 'rate' ? a.h : flags(a, mid).some((x) => x[0] === who)));
        box.append(f, phoneSort(COLS, sort, (v) => { sort = v; }), shown.length ? artTable(shown, mid, max) : el('p', 'field-hint', '当てはまる記事はありません。'));
      } else if (view === 'ser') {
        box.append(el('p', 'field-hint', 'シリーズ名を押すと、話ごとの減り方が開きます。シリーズは題名の「」から自動で分けています。違うときは、「記事ごと」で題名を押すと直せます。'), groupTable(groups(list, (a) => a.ser), 'シリーズ', 'ser'));
      } else {
        box.append(el('p', 'field-hint', range ? '公開した月で分けています。数字は、選んだ期間の分だけです。' : '公開した月で分けています。数字は合計なので、新しい月ほど、これから伸びる余地があります。'), groupTable(groups(list, (a) => a.d.slice(0, 7)), '公開した月', 'mon'));
      }
      // 一覧にない記事に付いた高評価（古い記事など）を、黙って落とさない
      const known = new Set(whole.map((a) => normKey(a.t))), other = ctx.rates().filter((r) => !known.has(r.titleKey));
      if (!brandSel && other.length) box.append(el('p', 'field-hint', `貼った一覧にない記事への高評価が ${other.length}件あります（${Array.from(new Set(other.map((r) => shortTitle(r.title)))).slice(0, 3).join('、')}${new Set(other.map((r) => r.titleKey)).size > 3 ? ' など' : ''}）。ファンのタブで見られます。`));
      const hist = el('details', 'rx-hist');
      hist.open = histOpen; hist.addEventListener('toggle', () => { histOpen = hist.open; });
      hist.append(el('summary', '', `貼り付けた記録（${mine.length}回）`));
      mine.slice().reverse().forEach((s) => {
        const r = el('div', 'rx-row'), del = el('button', 'btn danger', '消す'); del.type = 'button';
        del.addEventListener('click', async () => {
          if (!await ctx.confirm(`${span(s.from, s.date)}（${s.date}）の記録（${s.items.length}記事）を消しますか？\n元に戻せません。ほかの記録は残ります。`, '消す')) return;
          try { await ctx.del(s.id); } catch (e) { console.error(e); ctx.toast('消せませんでした', true); return; }
          snaps = snaps.filter((x) => x.id !== s.id); render(); ctx.changed(); ctx.toast(`${s.date} の記録を消しました`);
        });
        const b = brands.find((x) => x.id === s.brand);
        const per = el('select', 'field-input rx-auto rx-per'), fd = el('input', 'field-input rx-auto rx-from'); per.setAttribute('aria-label', `${s.date} の記録は、いつからの数字か`);
        [['', '期間が不明'], ['all', '公開から全部'], ['day', '日付から']].forEach(([v, l]) => { const o = el('option', '', l); o.value = v; per.append(o); });
        fd.type = 'date'; fd.max = s.date; fd.setAttribute('aria-label', 'いつから');
        const reset = () => { per.value = isYmd(s.from) ? 'day' : s.from; fd.value = isYmd(s.from) ? s.from : ''; fd.style.display = per.value === 'day' ? '' : 'none'; };
        const change = async (from) => {
          if (snaps.some((x) => x.id !== s.id && x.brand === s.brand && x.date === s.date && x.from === from && from)) { ctx.toast('同じ期間の記録がもうあります。どちらかを消してください', true); reset(); return; }
          const next = { ...s, from };
          try { await ctx.put(next); } catch (e) { console.error(e); ctx.toast('保存できませんでした', true); reset(); return; }
          snaps = snaps.map((x) => (x.id === s.id ? next : x)); render(); ctx.changed(); ctx.toast(`「${span(from, s.date)}」の記録にしました`);
        };
        reset();
        per.addEventListener('change', () => { if (per.value === 'day') { fd.style.display = ''; fd.focus(); } else change(per.value); });
        fd.addEventListener('change', () => { if (isYmd(fd.value) && fd.value <= s.date) change(fd.value); });
        r.append(per, fd, el('span', 'num', `〜 ${s.date}`), el('span', 'field-hint', `${s.items.length}記事${brands.length > 1 && b ? '・' + b.name : ''}`), del);
        hist.append(r);
      });
      box.append(hist);
    }

    // ---- 貼り付け ----
    function openPaste() {
      const brands = ctx.brands(), s = $('rxBrand');
      $('rxText').value = ''; $('rxDate').value = today(); $('rxDate').max = today();
      s.textContent = ''; brands.forEach((b) => { const o = el('option', '', b.name); o.value = b.id; s.append(o); });
      if (brandSel) s.value = brandSel;
      $('rxBrandRow').hidden = brands.length < 2;
      $('rxFrom').value = ''; $('rxFrom').max = today();
      // はじめは選んでもらう。前回が全期間なら、今回も全期間
      const last = snaps[snaps.length - 1];
      setPer(last && last.from === 'all' ? 'all' : '');
      check(); ctx.open('reactPasteOverlay'); $('rxText').focus();
    }
    // 期間の選び方：選ぶと日付が入る。日付を直すと「日付を指定」になる
    function setPer(v) {
      const t = today(), to = $('rxDate'), from = $('rxFrom');
      $('rxPer').value = v;
      if (/^\d+$/.test(v)) { if (isYmd(to.value)) from.value = addDays(to.value, 1 - Number(v)); }
      else if (v === 'month') { from.value = t.slice(0, 8) + '01'; to.value = t; }
      else if (v === 'last') { to.value = addDays(t.slice(0, 8) + '01', -1); from.value = to.value.slice(0, 8) + '01'; }
      else if (v !== 'custom') from.value = '';
      from.disabled = v === 'all';
    }
    function check() {
      const out = $('rxResult'), text = $('rxText').value, date = $('rxDate').value;
      out.textContent = ''; parsed = null; $('rxSave').disabled = true;
      const line = (t, warn) => out.append(el('div', warn ? 'rx-warn' : 'rx-ok', t));
      if (!text.trim()) return;
      if (text.length > MAX_TEXT) { line('⚠ 文字が多すぎます（2MBまで）', true); return; }
      const r = parse(text);
      if (!r.rows.length) { line('⚠ 記事を読み取れません。note のダッシュボードの記事一覧を、見出しごとコピーして貼ってください', true); return; }
      const per = $('rxPer').value, from = per === 'all' ? 'all' : $('rxFrom').value;
      if (!per) { line(`${r.rows.length}記事を読み取りました`); line('⚠ 「期間」を選んでください。note の一覧の上で選んでいる期間です', true); return; }
      if (!isYmd(date) || date > today()) { line('⚠ 「いつまで」に、今日までの日付を入れてください', true); return; }
      if (from !== 'all' && (!isYmd(from) || from > date)) { line('⚠ 「いつから」に、「いつまで」と同じか前の日付を入れてください', true); return; }
      const brand = $('rxBrand').value || '', same = snaps.find((s) => s.brand === brand && s.date === date && s.from === from);
      let id = same ? same.id : from === 'all' ? `${brand}|${date}` : `${brand}|${date}|${from}`;
      if (!same && snaps.some((s) => s.id === id)) id = `${brand}|${date}|${from}|2`; // 期間を後から直した記録と、idがぶつかったとき
      const m = new Map(); r.rows.forEach((x) => m.set(keyOf(x), x));
      const before = new Map(), after = new Map();
      snaps.filter((s) => s.brand === brand && s.id !== id).forEach((s) => s.items.filter((x) => isTotal(s.from, x.d)).forEach((x) => { if (s.date < date) before.set(keyOf(x), x); else if (!after.has(keyOf(x))) after.set(keyOf(x), x); }));
      const all = new Set(snaps.filter((s) => s.brand === brand).flatMap((s) => s.items.map(keyOf)));
      const rows = Array.from(m.values()), nNew = rows.filter((x) => !all.has(keyOf(x))).length;
      // 合計の数字なので、ふつうは減らない。減っていたら、日付か貼ったものが違うかもしれない（スキは取り消しで少し減ることがあるので見ない）
      const odd = rows.filter((x) => { if (!isTotal(from, x.d)) return false; const b = before.get(keyOf(x)), a = after.get(keyOf(x)); return (b && (x.i < b.i || x.p < b.p)) || (a && (x.i > a.i || x.p > a.p)); });
      line(`${rows.length}記事を読み取りました（前からある記事 ${rows.length - nNew}・新しい記事 ${nNew}）`);
      if (same) line(`「${span(from, date)}」の記録がもうあります。同じ記事は上書きし、ほかの記事は残します`);
      line(from === 'all' ? `${date} までの合計として残します` : `「${span(from, date)}」として残します。一覧の上の「見る期間」で選ぶと見られます`);
      if (from !== 'all' && !snaps.some((s) => s.brand === brand && s.from === 'all')) line('⚠ 全期間の記録がまだありません。公開からの合計や伸び方を見るには、全期間の一覧も貼ってください', true);
      if (!same && snaps.some((s) => s.brand === brand && s.date === date && !s.from)) line('⚠ 同じ日に、期間が不明の記録があります。同じものなら、あとで「貼り付けた記録」から消してください', true);
      if (r.bad.length) line(`⚠ 読み取れない記事が ${r.bad.length}件あります（入れません）：${r.bad.slice(0, 5).join('、')}`, true);
      const future = rows.filter((x) => x.d > date).length;
      if (future) line(`⚠ 公開日が「いつまで」より後の記事が ${future}件あります。日付を確かめてください`, true);
      if (odd.length) line(`⚠ 前後の記録と数字の増え方が合わない記事が ${odd.length}件あります（${shortTitle(odd[0].t)} など）。日付やブランドが違っていないか確かめてください`, true);
      if (!same && snaps.length >= MAX_SNAPS) { line(`⚠ 記録は${MAX_SNAPS}回までです。「貼り付けた記録」から古いものを消してください`, true); return; }
      parsed = { id, brand, date, from, rows, doubt: odd.length + future, same };
      $('rxSave').disabled = false;
    }
    async function save() {
      if (!parsed) return;
      const p = parsed;
      if (p.doubt && !await ctx.confirm('数字や日付に、つじつまの合わない所があります。このまま残しますか？\n（あとから「貼り付けた記録」で消せます）', 'このまま残す')) return;
      const m = new Map((p.same ? p.same.items : []).map((x) => [keyOf(x), x]));
      const merged = p.rows.concat(Array.from(m.values()).filter((x) => !p.rows.some((y) => keyOf(y) === keyOf(x))));
      const rec = { id: p.id, brand: p.brand, date: p.date, from: p.from, createdAt: p.same ? p.same.createdAt : Date.now(), items: merged };
      $('rxSave').disabled = true;
      try { await ctx.put(rec); } catch (e) { console.error('反応の記録を保存できませんでした', e); ctx.toast('保存できませんでした。データは変わっていません', true); $('rxSave').disabled = false; return; }
      snaps = snaps.filter((s) => s.id !== rec.id).concat(rec).sort((a, b) => (a.date < b.date ? -1 : 1));
      parsed = null;
      ctx.close('reactPasteOverlay'); render(); ctx.changed();
      ctx.toast(`「${span(rec.from, rec.date)}」の記録を残しました（${p.rows.length}記事）`);
    }

    // ---- 記事1つ：これまでの動き・高評価・シリーズの直し ----
    function openDetail(key) { mates = []; paintDetail(key); ctx.open('reactDetailOverlay'); }
    // 公開から何日目かをそろえた、数字の伸び。ほかの記事を3つまで重ねる
    function growth(a, list) {
      const box = el('div', 'rx-grow'), pills = el('div', 'rx-row');
      Object.entries(METRICS).forEach(([k, l]) => { const b = el('button', 'fans-who-btn', l); b.type = 'button'; b.dataset.m = k; b.setAttribute('aria-pressed', String(metric === k)); b.addEventListener('click', () => { metric = k; paintDetail(a.key); const n = $('rxDBody').querySelector(`[data-m="${k}"]`); if (n) n.focus({ preventScroll: true }); }); pills.append(b); });
      box.append(pills);
      const rs = rates(a.points, a.d, metric), mo = momentum(rs), unit = METRICS[metric];
      const tiles = el('div', 'rx-tiles rx-two'), tile = (l, v, n) => { const d = el('div', 'rx-tile'); d.append(el('div', 'field-hint', l), el('div', 'rx-big num', v), el('div', 'field-hint', n)); tiles.append(d); };
      tile(`いまの増え方（${unit}）`, rs.length ? `1日 ${perDay(rs[rs.length - 1].v)}` : '—', rs.length ? `${rs[rs.length - 1].date.slice(5).replace('-', '/')} までの平均` : '合計の記録が2回いります');
      tile('勢いの残り', mo ? mo.left + '%' : '—', mo ? `いちばん勢いがあったとき（1日 ${perDay(mo.max)}）と比べて` : rs.length >= 2 ? '増えていないので比べられません' : '記録がたまると出ます');
      box.append(tiles);
      const withCurve = (x) => ({ x, c: curve(x.points, x.d, metric) });
      const lines = [withCurve(a), ...mates.map((k) => list.find((x) => x.key === k)).filter(Boolean).map(withCurve)];
      if (lines.some((l) => l.c.length >= 2)) box.append(chart(lines));
      const leg = el('div', 'rx-legend');
      lines.forEach((l, n) => { const r = el('div', 'rx-leg is-l' + n); r.append(el('i'), el('span', '', shortTitle(l.x.t))); if (n) { const d = el('button', 'rx-link', '✕'); d.type = 'button'; d.setAttribute('aria-label', `${l.x.t} を外す`); d.addEventListener('click', () => { mates = mates.filter((k) => k !== l.x.key); paintDetail(a.key); }); r.append(d); } leg.append(r); });
      if (lines.length > 1) box.append(leg);
      // 全部の記事に記録がある、いちばん後の日でそろえて比べる
      const from = Math.max(...lines.map((l) => (l.c.length ? l.c[0].n : Infinity))), to = Math.min(...lines.map((l) => (l.c.length ? l.c[l.c.length - 1].n : -1)));
      if (lines.length > 1) box.append(el('p', 'field-hint', to >= from && to > 0 ? `公開${to}日目でそろえると：${lines.map((l) => `${shortTitle(l.x.t)} ${fmt(Math.round(valueAt(l.c, to)))}`).join('／')}（記録の間の日は見積もり）` : '記録のある日数が重ならないので、同じ日数では比べられません。'));
      const can = list.filter((x) => x.key !== a.key && !mates.includes(x.key) && curve(x.points, x.d, metric).length);
      if (mates.length < 3 && can.length) {
        const s = el('select', 'field-input'); s.id = 'rxMate'; s.setAttribute('aria-label', '重ねる記事');
        const o0 = el('option', '', '＋ ほかの記事を重ねる（3つまで）'); o0.value = ''; s.append(o0);
        can.sort((x, y) => (x.ser === a.ser ? 0 : 1) - (y.ser === a.ser ? 0 : 1) || (x.d < y.d ? 1 : -1)).forEach((x) => { const o = el('option', '', shortTitle(x.t)); o.value = x.key; s.append(o); });
        s.addEventListener('change', () => { if (s.value) { mates.push(s.value); paintDetail(a.key); } });
        box.append(s);
      }
      return box;
    }
    function chart(lines) {
      const NS = 'http://www.w3.org/2000/svg', W = 560, H = 220, L = 62, R = 10, T = 10, B = 24;
      const mk = (tag, at, text) => { const e = document.createElementNS(NS, tag); Object.entries(at).forEach(([k, v]) => e.setAttribute(k, v)); if (text != null) e.textContent = text; return e; };
      const pts = lines.flatMap((l) => l.c), xm = Math.max(1, ...pts.map((p) => p.n)), top = Math.max(1, ...pts.map((p) => p.v));
      const step = (m) => { const e = 10 ** Math.floor(Math.log10(m / 4 || 1)); return Math.max(1, [1, 2, 5, 10].map((k) => k * e).find((k) => m / k <= 4.01) || 10 * e); };
      const ys = step(top), ym = Math.ceil(top / ys) * ys, xs = step(xm), X = (n) => L + n / xm * (W - L - R), Y = (v) => H - B - v / ym * (H - T - B);
      const svg = mk('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rx-chart', role: 'img', 'aria-label': `公開から何日目かと、${METRICS[metric]}の合計のグラフ` });
      for (let v = 0; v <= ym; v += ys) svg.append(mk('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: 'rx-grid' }), mk('text', { x: L - 6, y: Y(v) + 4, 'text-anchor': 'end' }, fmt(v)));
      for (let n = 0; n <= xm; n += xs) svg.append(mk('text', { x: X(n), y: H - 7, 'text-anchor': n ? 'middle' : 'start' }, n ? `${n}日` : '公開'));
      lines.slice().reverse().forEach((l, k) => {
        const g = mk('g', { class: 'rx-line is-l' + (lines.length - 1 - k) });
        if (l.c.length > 1) g.append(mk('polyline', { points: l.c.map((p) => `${X(p.n).toFixed(1)},${Y(p.v).toFixed(1)}`).join(' ') }));
        l.c.filter((p) => !p.start).forEach((p) => { const c = mk('circle', { cx: X(p.n).toFixed(1), cy: Y(p.v).toFixed(1), r: 3.5 }); c.append(mk('title', {}, `${shortTitle(l.x.t)}：公開${p.n}日目 ${fmt(p.v)}`)); g.append(c); });
        svg.append(g);
      });
      return svg;
    }
    function paintDetail(key) {
      const list = articles(''), a = list.find((x) => x.key === key);
      if (!a) return;
      detailKey = key;
      const detailShown = $('reactDetailOverlay').classList.contains('is-open') ? key : null;
      $('rxDTitle').textContent = a.t;
      const body = $('rxDBody');
      body.textContent = '';
      const typed = detailShown === key ? $('rxSeries').value : null; // 描き直しても、書きかけのシリーズ名は消さない
      body.append(el('p', 'field-hint', `公開日 ${a.d}`), growth(a, list));
      const t = el('table', 'rx-tbl rx-plain'), h = el('tr');
      ['記録した日', `1日の${METRICS[metric]}`, '表示', 'PV', 'スキ', '売上'].forEach((l, n) => h.append(el('th', n ? 'rx-r' : '', l)));
      const head = el('thead'); head.append(h);
      const tb = el('tbody');
      const diff = (now, prev) => (prev == null ? '' : `（${now - prev < 0 ? '−' : '+'}${fmt(Math.abs(now - prev))}）`);
      const rate = new Map(rates(a.points, a.d, metric).map((r) => [r.date, r.v]));
      a.points.slice().reverse().forEach((x, n, arr) => {
        // 増えた分は、合計どうしでだけ出す（期間の違う数字の差を「伸び」に見せない）
        const pv = x.total ? arr.slice(n + 1).find((y) => y.total && y.date < x.date) : null, tr = el('tr');
        tr.append(el('td', 'num', `${x.date.slice(5).replace('-', '/')}・公開${Math.max(dayDiff(x.date, a.d), 0)}日目${x.total ? '' : `（${span(x.from, x.date)}）`}`), el('td', 'rx-r num', x.total && rate.has(x.date) ? perDay(rate.get(x.date)) : ''), el('td', 'rx-r num', fmt(x.i) + diff(x.i, pv && pv.i)), el('td', 'rx-r num', fmt(x.p) + diff(x.p, pv && pv.p)), el('td', 'rx-r num', fmt(x.l) + diff(x.l, pv && pv.l)), el('td', 'rx-r num', x.y ? yen(x.y) : ''));
        tb.append(tr);
      });
      t.append(head, tb); body.append(t);
      if (a.points.length < 2) body.append(el('p', 'field-hint', '記録が1回だけなので、伸び方はまだ分かりません。日をあけてもう一度貼ると、増えた分が出ます。'));
      const rs = ctx.rates().filter((r) => r.titleKey === normKey(a.t));
      if (rs.length) { body.append(el('div', 'fans-sub', `高評価 ${rs.length}件`)); const ul = el('ul', 'fans-list'); rs.forEach((r) => ul.append(el('li', '', `${r.date}　${ctx.shownName(r.name)}`))); body.append(ul); }
      $('rxSeries').value = typed == null ? a.ser : typed;
      $('rxSeries').placeholder = guessSeries(a.t);
      const dl = $('rxSeriesList'); dl.textContent = '';
      Array.from(new Set(list.map((x) => x.ser))).sort().forEach((s) => { const o = el('option'); o.value = s; dl.append(o); });
    }
    async function saveSeries() {
      const a = articles('').find((x) => x.key === detailKey);
      if (!a) return;
      const v = $('rxSeries').value.trim().slice(0, SERIES_MAX), k = normKey(a.t), next = { ...series };
      if (!v || v === guessSeries(a.t)) delete next[k]; else next[k] = v; // 空欄・自動と同じなら、自動に戻す
      try { await ctx.putSeries(next); } catch (e) { console.error(e); ctx.toast('保存できませんでした', true); return; }
      series = next; ctx.close('reactDetailOverlay'); render(); ctx.toast('シリーズを保存しました');
    }
    $('rxText').addEventListener('input', check);
    $('rxBrand').addEventListener('change', check);
    $('rxPer').addEventListener('change', () => { setPer($('rxPer').value); check(); });
    $('rxFrom').addEventListener('change', () => { if ($('rxPer').value !== 'all') $('rxPer').value = 'custom'; check(); });
    $('rxDate').addEventListener('change', () => { const v = $('rxPer').value; if (/^\d+$/.test(v)) setPer(v); else if (v === 'month' || v === 'last') $('rxPer').value = 'custom'; check(); });
    $('view-react').addEventListener('scroll', hideTip, { passive: true });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape') hideTip(); });
    $('rxSave').addEventListener('click', save);
    $('rxCancel').addEventListener('click', () => ctx.close('reactPasteOverlay'));
    $('rxSeriesSave').addEventListener('click', saveSeries);
    // TOP 用：いちばん新しい2回の間に増えたPVと、いちばん伸びた記事。全期間の記録が1回だけなら、その合計
    const lastDate = () => snaps.reduce((m, s) => (s.date > m ? s.date : m), '');
    function summary(brand) {
      const mine = snaps.filter((s) => (!brand || s.brand === brand) && s.from === 'all');
      if (!mine.length) return null;
      const d = ranges(mine).filter((r) => r.id.startsWith('diff|'))[0], list = articles(brand); // 並びは新しい順で、隣どうしが先
      if (!d) return { grown: false, label: '公開からの合計', pv: list.reduce((x, a) => x + a.p, 0) };
      const got = inRange(list, d.id).list, best = got.slice().sort((a, b) => b.p - a.p)[0], [, from, to] = d.id.split('|');
      return { grown: true, label: `${md(from)}→${md(to)}に増えた分`, pv: got.reduce((x, a) => x + a.p, 0), best: best && best.p ? { t: shortTitle(best.t), p: best.p } : null };
    }
    return { load, render, hasData, since, openPaste, lastDate, summary };
  }
  g.ReconReactions = { create, parse, guessSeries };
})(globalThis);
