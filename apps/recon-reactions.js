/* RECON「反応」タブ（2027-01-02）：noteのダッシュボードの記事一覧を貼り付けて、表示・ページビュー・スキ・売上・高評価を見比べる
   - 貼るたびに「その日の記録」として残す（reactions ストア：{ id: 'ブランド|日付', brand, date, createdAt, items: [{ t, d, i, p, l, c, y }] }）
     t＝題名・d＝公開日・i＝インプレッション・p＝ページビュー・l＝スキ・c＝コメント・y＝売上。数字はその日までの合計
   - 画面に出すのは、記事ごとの「いちばん新しい記録」。同じ日にもう一度貼ると、同じ記事は上書き・ほかの記事はそのまま（数ページに分けて貼れる）
   - 高評価は一覧に出てこないので、メールの通知から受け取った rates（recon.js）を題名で突き合わせる
   DBの読み書きは recon.js から渡してもらう（ctx）。このファイルは recon.js より先に読み込む */
(function (g) {
  'use strict';
  const MAX_TEXT = 2 * 1024 * 1024, MAX_ITEMS = 5000, MAX_SNAPS = 400, TITLE_MAX = 300, SERIES_MAX = 60;
  const RE_YMD = /^\d{4}-\d{2}-\d{2}$/;
  const isYmd = (s) => RE_YMD.test(s) && !Number.isNaN(Date.parse(s + 'T00:00:00Z')) && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  const pct = (a, b) => (b ? a / b * 100 : 0);
  const fmt = (n) => n.toLocaleString('ja-JP');
  const p1 = (n) => n.toFixed(1) + '%';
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
    return { id: s.id, brand: typeof s.brand === 'string' ? s.brand : '', date: s.date, createdAt: Number(s.createdAt) || 0, items };
  };

  function create(ctx) {
    const { $, el, yen, normKey } = ctx;
    let snaps = [], series = {}, view = 'art', who = 'all', sort = { k: 'd', dir: -1 }, openSeries = null, brandSel = '', parsed = null, detailKey = null;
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
        const a = m.get(k) || { key: k, points: [] };
        Object.assign(a, x, { at: s.date, brand: s.brand });
        a.points.push({ date: s.date, i: x.i, p: x.p, l: x.l, y: x.y });
        m.set(k, a);
      }));
      const rateBy = new Map();
      ctx.rates().forEach((r) => rateBy.set(r.titleKey, (rateBy.get(r.titleKey) || 0) + 1));
      const list = Array.from(m.values());
      list.forEach((a) => { a.ser = seriesOf(a.t); a.r = pct(a.p, a.i); a.lr = pct(a.l, a.p); a.h = rateBy.get(normKey(a.t)) || 0; a.age = dayDiff(a.at, a.d); });
      return list;
    }
    function flags(a, mid) {
      const f = [];
      if (a.age < 7) f.push(['new', `公開${Math.max(a.age, 0)}日目`, 'まだ数字が伸びる途中です']);
      if (mid && a.r < mid / 1.5) f.push(['low', '開かれにくい', `閲覧率が、まん中の値（${p1(mid)}）の3分の2より低い記事です`]);
      if (mid && a.r > mid * 1.5) f.push(['good', '開かれやすい', `閲覧率が、まん中の値（${p1(mid)}）の1.5倍より高い記事です`]);
      if (a.l > a.p) f.push(['warn', '開かずにスキ', 'スキがページビューより多い記事です']);
      return f;
    }
    const bar = (v, max) => { const b = el('span', 'rx-bar'), i = el('i'); i.style.width = Math.max(2, pct(v, max)) + '%'; b.append(i); return b; };
    const pill = (label, on, fn, data) => { const b = el('button', 'fans-who-btn', label); b.type = 'button'; b.setAttribute('aria-pressed', String(on)); b.dataset.rx = data; b.addEventListener('click', () => { fn(); render(); const n = $('reactInner').querySelector(`[data-rx="${data}"]`); if (n) n.focus({ preventScroll: true }); }); return b; };
    const COLS = [['t', '記事'], ['d', '公開日'], ['i', '表示'], ['p', 'PV'], ['r', '閲覧率'], ['l', 'スキ'], ['lr', 'スキ率'], ['h', '高評価'], ['y', '売上']];
    const CELL = { d: (a) => a.d.slice(2).replace(/-/g, '/'), i: (a) => fmt(a.i), p: (a) => fmt(a.p), r: (a) => p1(a.r), l: (a) => fmt(a.l), lr: (a) => p1(a.lr), h: (a) => (a.h ? String(a.h) : ''), y: (a) => (a.y ? yen(a.y) : '') };
    function numCell(label, text, b) { const d = el('td', 'rx-r num'); d.dataset.l = label; if (b) d.append(b); d.append(document.createTextNode(text)); return d; }

    function artTable(list, mid, max) {
      const t = el('table', 'rx-tbl'), h = el('tr');
      const setSort = (k) => { sort = { k, dir: sort.k === k ? -sort.dir : k === 't' ? 1 : -1 }; };
      COLS.forEach(([k, l]) => {
        const th = el('th', k === 't' ? '' : 'rx-r'), b = el('button', 'rx-sort', l + (sort.k === k ? (sort.dir < 0 ? ' ▼' : ' ▲') : ''));
        b.type = 'button'; b.addEventListener('click', () => { setSort(k); render(); });
        if (sort.k === k) th.setAttribute('aria-sort', sort.dir < 0 ? 'descending' : 'ascending');
        th.append(b); h.append(th);
      });
      const head = el('thead'); head.append(h);
      const body = el('tbody');
      list.slice().sort((a, b) => ((a[sort.k] < b[sort.k] ? -1 : a[sort.k] > b[sort.k] ? 1 : 0) * sort.dir) || (a.d < b.d ? 1 : -1)).forEach((a) => {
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
      return Array.from(m, ([k, a]) => { const s = (f) => a.reduce((x, r) => x + r[f], 0), i = s('i'), p = s('p'), l = s('l'); return { k, a, n: a.length, i, p, l, y: s('y'), h: s('h'), r: pct(p, i), lr: pct(l, p) }; });
    }
    function groupTable(gs, label, drill) {
      const t = el('table', 'rx-tbl'), h = el('tr'), max = Math.max(...gs.map((x) => x.r));
      [label, '本数', '表示 / 本', 'PV / 本', '閲覧率', 'スキ / 本', 'スキ率', '高評価', '売上'].forEach((l, n) => h.append(el('th', n ? 'rx-r' : '', l)));
      const head = el('thead'); head.append(h);
      const body = el('tbody');
      gs.forEach((x) => {
        const tr = el('tr'), td = el('td', 'rx-ttl'), on = drill && openSeries === x.k;
        if (drill) { const b = el('button', 'rx-link', x.k); b.type = 'button'; b.setAttribute('aria-expanded', String(on)); b.addEventListener('click', () => { openSeries = on ? null : x.k; render(); }); td.append(b); } else td.append(document.createTextNode(x.k));
        tr.append(td, numCell('本数', String(x.n)), numCell('表示 / 本', fmt(Math.round(x.i / x.n))), numCell('PV / 本', (x.p / x.n).toFixed(1)), numCell('閲覧率', p1(x.r), bar(x.r, max)), numCell('スキ / 本', (x.l / x.n).toFixed(1)), numCell('スキ率', p1(x.lr)), numCell('高評価', x.h ? String(x.h) : ''), numCell('売上', x.y ? yen(x.y) : ''));
        body.append(tr);
        if (on) { const r = el('tr', 'rx-drop'), c = el('td'); c.colSpan = 9; c.append(fall(x.a)); r.append(c); body.append(r); }
      });
      t.append(head, body);
      return t;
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

    function render() {
      const box = $('reactInner');
      if (!box) return;
      box.textContent = '';
      const brands = ctx.brands(), used = new Set(snaps.map((s) => s.brand));
      if (brandSel && !used.has(brandSel)) brandSel = '';
      const mine = snaps.filter((s) => !brandSel || s.brand === brandSel);
      const top = el('div', 'rx-row'), add = el('button', 'btn primary', 'note の一覧を貼り付ける');
      add.type = 'button'; add.id = 'rxPasteBtn'; add.addEventListener('click', openPaste);
      top.append(add);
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
      const list = articles(brandSel), sum = (f) => list.reduce((x, a) => x + a[f], 0), mid = median(list.map((a) => a.r)), max = Math.max(...list.map((a) => a.r));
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
        // スマホの幅では表の見出しが出ないので、並べ替えは選ぶ形で
        const sw = el('div', 'rx-row rx-msort'), s = el('select', 'field-input rx-auto'); s.setAttribute('aria-label', '並べ替え');
        COLS.forEach(([k, l]) => { const o = el('option', '', l + 'で並べる'); o.value = k; s.append(o); });
        s.value = sort.k; s.addEventListener('change', () => { sort = { k: s.value, dir: s.value === 't' ? 1 : -1 }; render(); });
        const dir = el('button', 'btn', sort.dir < 0 ? '大きい順 ▼' : '小さい順 ▲'); dir.type = 'button'; dir.addEventListener('click', () => { sort.dir = -sort.dir; render(); });
        sw.append(s, dir);
        const shown = list.filter((a) => who === 'all' || (who === 'sold' ? a.y : who === 'rate' ? a.h : flags(a, mid).some((x) => x[0] === who)));
        box.append(f, sw, shown.length ? artTable(shown, mid, max) : el('p', 'field-hint', '当てはまる記事はありません。'));
      } else if (view === 'ser') {
        box.append(el('p', 'field-hint', 'シリーズ名を押すと、話ごとの減り方が開きます。シリーズは題名の「」から自動で分けています。違うときは、「記事ごと」で題名を押すと直せます。'), groupTable(groups(list, (a) => a.ser).sort((a, b) => b.r - a.r), 'シリーズ', true));
      } else {
        box.append(el('p', 'field-hint', '公開した月で分けています。数字は合計なので、新しい月ほど、これから伸びる余地があります。'), groupTable(groups(list, (a) => a.d.slice(0, 7)).sort((a, b) => (a.k < b.k ? 1 : -1)), '公開した月', false));
      }
      // 一覧にない記事に付いた高評価（古い記事など）を、黙って落とさない
      const known = new Set(list.map((a) => normKey(a.t))), other = ctx.rates().filter((r) => !known.has(r.titleKey));
      if (!brandSel && other.length) box.append(el('p', 'field-hint', `貼った一覧にない記事への高評価が ${other.length}件あります（${Array.from(new Set(other.map((r) => shortTitle(r.title)))).slice(0, 3).join('、')}${new Set(other.map((r) => r.titleKey)).size > 3 ? ' など' : ''}）。ファンのタブで見られます。`));
      const hist = el('details', 'rx-hist');
      hist.append(el('summary', '', `貼り付けた記録（${mine.length}回）`));
      mine.slice().reverse().forEach((s) => {
        const r = el('div', 'rx-row'), del = el('button', 'btn danger', '消す'); del.type = 'button';
        del.addEventListener('click', async () => {
          if (!await ctx.confirm(`${s.date} の記録（${s.items.length}記事）を消しますか？\n元に戻せません。ほかの日の記録は残ります。`, '消す')) return;
          try { await ctx.del(s.id); } catch (e) { console.error(e); ctx.toast('消せませんでした', true); return; }
          snaps = snaps.filter((x) => x.id !== s.id); render(); ctx.changed(); ctx.toast(`${s.date} の記録を消しました`);
        });
        const b = brands.find((x) => x.id === s.brand);
        r.append(el('span', 'num', s.date), el('span', 'field-hint', `${s.items.length}記事${brands.length > 1 && b ? '・' + b.name : ''}`), del);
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
      check(); ctx.open('reactPasteOverlay'); $('rxText').focus();
    }
    function check() {
      const out = $('rxResult'), text = $('rxText').value, date = $('rxDate').value;
      out.textContent = ''; parsed = null; $('rxSave').disabled = true;
      const line = (t, warn) => out.append(el('div', warn ? 'rx-warn' : 'rx-ok', t));
      if (!text.trim()) return;
      if (text.length > MAX_TEXT) { line('⚠ 文字が多すぎます（2MBまで）', true); return; }
      const r = parse(text);
      if (!r.rows.length) { line('⚠ 記事を読み取れません。note のダッシュボードの記事一覧を、見出しごとコピーして貼ってください', true); return; }
      if (!isYmd(date) || date > today()) { line('⚠ 「いつの一覧か」に、今日までの日付を入れてください', true); return; }
      const brand = $('rxBrand').value || '', id = `${brand}|${date}`, same = snaps.find((s) => s.id === id);
      const m = new Map(); r.rows.forEach((x) => m.set(keyOf(x), x));
      const before = new Map(), after = new Map();
      snaps.filter((s) => s.brand === brand && s.id !== id).forEach((s) => s.items.forEach((x) => { if (s.date < date) before.set(keyOf(x), x); else if (!after.has(keyOf(x))) after.set(keyOf(x), x); }));
      const all = new Set([...before.keys(), ...after.keys(), ...(same ? same.items.map(keyOf) : [])]);
      const rows = Array.from(m.values()), nNew = rows.filter((x) => !all.has(keyOf(x))).length;
      // 合計の数字なので、ふつうは減らない。減っていたら、日付か貼ったものが違うかもしれない（スキは取り消しで少し減ることがあるので見ない）
      const odd = rows.filter((x) => { const b = before.get(keyOf(x)), a = after.get(keyOf(x)); return (b && (x.i < b.i || x.p < b.p)) || (a && (x.i > a.i || x.p > a.p)); });
      line(`${rows.length}記事を読み取りました（前からある記事 ${rows.length - nNew}・新しい記事 ${nNew}）`);
      if (same) line(`${date} の記録がもうあります。同じ記事は上書きし、ほかの記事は残します`);
      if (r.bad.length) line(`⚠ 読み取れない記事が ${r.bad.length}件あります（入れません）：${r.bad.slice(0, 5).join('、')}`, true);
      const future = rows.filter((x) => x.d > date).length;
      if (future) line(`⚠ 公開日が「いつの一覧か」より後の記事が ${future}件あります。日付を確かめてください`, true);
      if (odd.length) line(`⚠ 前後の記録と数字の増え方が合わない記事が ${odd.length}件あります（${shortTitle(odd[0].t)} など）。日付やブランドが違っていないか確かめてください`, true);
      if (!same && snaps.length >= MAX_SNAPS) { line(`⚠ 記録は${MAX_SNAPS}回までです。「貼り付けた記録」から古いものを消してください`, true); return; }
      parsed = { id, brand, date, rows, doubt: odd.length + future, same };
      $('rxSave').disabled = false;
    }
    async function save() {
      if (!parsed) return;
      const p = parsed;
      if (p.doubt && !await ctx.confirm('数字や日付に、つじつまの合わない所があります。このまま残しますか？\n（あとから「貼り付けた記録」で消せます）', 'このまま残す')) return;
      const m = new Map((p.same ? p.same.items : []).map((x) => [keyOf(x), x]));
      const merged = p.rows.concat(Array.from(m.values()).filter((x) => !p.rows.some((y) => keyOf(y) === keyOf(x))));
      const rec = { id: p.id, brand: p.brand, date: p.date, createdAt: p.same ? p.same.createdAt : Date.now(), items: merged };
      $('rxSave').disabled = true;
      try { await ctx.put(rec); } catch (e) { console.error('反応の記録を保存できませんでした', e); ctx.toast('保存できませんでした。データは変わっていません', true); $('rxSave').disabled = false; return; }
      snaps = snaps.filter((s) => s.id !== rec.id).concat(rec).sort((a, b) => (a.date < b.date ? -1 : 1));
      parsed = null;
      ctx.close('reactPasteOverlay'); render(); ctx.changed();
      ctx.toast(`${rec.date} の記録を残しました（${p.rows.length}記事）`);
    }

    // ---- 記事1つ：これまでの動き・高評価・シリーズの直し ----
    function openDetail(key) {
      const list = articles(''), a = list.find((x) => x.key === key);
      if (!a) return;
      detailKey = key;
      $('rxDTitle').textContent = a.t;
      const body = $('rxDBody');
      body.textContent = '';
      body.append(el('p', 'field-hint', `公開日 ${a.d}`));
      const t = el('table', 'rx-tbl rx-plain'), h = el('tr');
      ['記録した日', '表示', 'PV', 'スキ', '売上'].forEach((l, n) => h.append(el('th', n ? 'rx-r' : '', l)));
      const head = el('thead'); head.append(h);
      const tb = el('tbody');
      const diff = (now, prev) => (prev == null ? '' : `（${now - prev < 0 ? '−' : '+'}${fmt(Math.abs(now - prev))}）`);
      a.points.slice().reverse().forEach((x, n, arr) => {
        const pv = arr[n + 1], tr = el('tr');
        tr.append(el('td', 'num', `${x.date.slice(5).replace('-', '/')}・公開${Math.max(dayDiff(x.date, a.d), 0)}日目`), el('td', 'rx-r num', fmt(x.i) + diff(x.i, pv && pv.i)), el('td', 'rx-r num', fmt(x.p) + diff(x.p, pv && pv.p)), el('td', 'rx-r num', fmt(x.l) + diff(x.l, pv && pv.l)), el('td', 'rx-r num', x.y ? yen(x.y) : ''));
        tb.append(tr);
      });
      t.append(head, tb); body.append(t);
      if (a.points.length < 2) body.append(el('p', 'field-hint', '記録が1回だけなので、伸び方はまだ分かりません。日をあけてもう一度貼ると、増えた分が出ます。'));
      const rs = ctx.rates().filter((r) => r.titleKey === normKey(a.t));
      if (rs.length) { body.append(el('div', 'fans-sub', `高評価 ${rs.length}件`)); const ul = el('ul', 'fans-list'); rs.forEach((r) => ul.append(el('li', '', `${r.date}　${ctx.shownName(r.name)}`))); body.append(ul); }
      $('rxSeries').value = a.ser;
      $('rxSeries').placeholder = guessSeries(a.t);
      const dl = $('rxSeriesList'); dl.textContent = '';
      Array.from(new Set(list.map((x) => x.ser))).sort().forEach((s) => { const o = el('option'); o.value = s; dl.append(o); });
      ctx.open('reactDetailOverlay');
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
    ['rxDate', 'rxBrand'].forEach((id) => $(id).addEventListener('change', check));
    $('rxSave').addEventListener('click', save);
    $('rxCancel').addEventListener('click', () => ctx.close('reactPasteOverlay'));
    $('rxSeriesSave').addEventListener('click', saveSeries);
    return { load, render, hasData, since };
  }
  g.ReconReactions = { create, parse, guessSeries };
})(globalThis);
