/* RECON「TOP」タブと、売上のグラフ（2027-01-02。もとの「月別売上」を作り直した）
   - TOP は「今どうなっているか・次に何をするか」を見る所。1件ずつ探して確かめるのは「取引履歴」
   - 見るだけ。ここから直すものはない（「これで全部」を押した月だけ、settings の topSeen に覚える）
   - chart() は取引履歴と共通：売上をブランドごとに積み上げ、返金は0の線より下に描く
   DBの読み書きとデータは recon.js から渡してもらう（ctx）。このファイルは recon.js より先に読み込む */
(function (g) {
  'use strict';
  const NS = 'http://www.w3.org/2000/svg', MONTHS = 12, REACT_DAYS = 7, RECENT_DAYS = 30;
  const pad = (n) => String(n).padStart(2, '0');
  const dim = (ym) => new Date(Number(ym.slice(0, 4)), Number(ym.slice(5)), 0).getDate();
  const daysOf = (ym) => Array.from({ length: dim(ym) }, (_, i) => `${ym}-${pad(i + 1)}`);
  const dayDiff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 86400000);
  function sum(list) {
    let sale = 0, refund = 0, n = 0;
    list.forEach((t) => { if (t.kind === 'sale') { sale += t.amount || 0; n++; } else if (t.kind === 'refund') refund += Math.abs(t.amount || 0); });
    return { sale, refund, n, net: sale - refund };
  }

  function create(ctx) {
    const { $, el, yen, shiftYm, fmtYm } = ctx;
    const narrow = g.matchMedia('(max-width: 760px)');
    let brand = '', tableOpen = false, seen = {};
    const load = (v) => { seen = v && typeof v === 'object' && !Array.isArray(v) ? { ...v } : {}; };
    const monthLabel = (k, full) => (full ? fmtYm(k) : `${Number(k.slice(5))}月`);
    const dayLabel = (k, full) => (full ? `${Number(k.slice(5, 7))}月${Number(k.slice(8))}日` : String(Number(k.slice(8))));
    const monthsBetween = (from, to) => { const a = []; for (let y = from; y <= to && a.length < 600; y = shiftYm(y, 1)) a.push(y); return a; };

    /* ---- グラフ ---- */
    function hideTip() { const t = document.getElementById('chTip'); if (t) t.remove(); }
    function showTip(text, x, y) {
      hideTip();
      const t = el('div', 'rx-tip num', text);
      t.id = 'chTip'; document.body.append(t);
      t.style.left = Math.max(8, Math.min(x + 12, innerWidth - t.offsetWidth - 8)) + 'px';
      t.style.top = Math.max(8, Math.min(y + 14, innerHeight - t.offsetHeight - 8)) + 'px';
    }
    const svgEl = (tag, at, text) => { const e = document.createElementNS(NS, tag); Object.entries(at).forEach(([k, v]) => e.setAttribute(k, v)); if (text != null) e.textContent = text; return e; };
    const axis = (v) => (v >= 10000 ? `${v / 10000}万` : v.toLocaleString('ja-JP'));
    function chart(list, buckets, keyOf, label, onPick, H) {
      const W = 760, L = 58, R = 6, T = 16, B = 24, order = brandIds(list);
      const by = new Map(buckets.map((k) => [k, []]));
      list.forEach((t) => { const a = by.get(keyOf(t)); if (a) a.push(t); });
      const data = buckets.map((k) => ({ k, parts: order.map((id) => sum(by.get(k).filter((t) => t.brand === id)).sale), ...sum(by.get(k)) }));
      const top = Math.max(1000, ...data.map((d) => d.sale)), low = Math.max(0, ...data.map((d) => d.refund));
      const e = 10 ** Math.floor(Math.log10(top / 4)), step = [1, 2, 5, 10].map((x) => x * e).find((x) => top / x <= 4.01) || 10 * e;
      const mx = Math.ceil(top / step) * step, mn = low * 1.08, Y = (v) => T + (mx - v) / (mx + mn) * (H - T - B), bw = (W - L - R) / data.length;
      const svg = svgEl('svg', { viewBox: `0 0 ${W} ${H}`, class: 'ch-svg', role: 'group', 'aria-label': '売上のグラフ' });
      for (let v = 0; v <= mx; v += step) svg.append(svgEl('line', { x1: L, x2: W - R, y1: Y(v), y2: Y(v), class: v ? 'ch-grid' : 'ch-zero' }), svgEl('text', { x: L - 7, y: Y(v) + 4, 'text-anchor': 'end' }, axis(v)));
      const every = Math.ceil(data.length / (narrow.matches ? 6 : 16)), w = Math.min(bw * .64, 64);
      data.forEach((d, i) => {
        const x = L + i * bw + (bw - w) / 2;
        let y = 0;
        d.parts.forEach((v, n) => { if (v <= 0) return; const r = svgEl('rect', { x, width: w, y: Y(y + v), height: Math.max(1, Y(y) - Y(y + v) - 1), rx: 1.5 }); r.style.fill = colorOf(order[n]); svg.append(r); y += v; });
        if (d.refund) svg.append(svgEl('rect', { x, width: w, y: Y(0) + 1, height: Math.max(2, Y(-d.refund) - Y(0) - 1), rx: 1.5, class: 'ch-refund' }));
        if (i % every === 0) svg.append(svgEl('text', { x: L + i * bw + bw / 2, y: H - 6, 'text-anchor': 'middle' }, label(d.k)));
        const text = `${label(d.k, true)}　差引 ${yen(d.net)}　${d.n}件${d.refund ? `　返金 −${yen(d.refund)}` : ''}`;
        const hit = svgEl('rect', { x: L + i * bw, y: T, width: bw, height: H - T - B, class: 'ch-hit', 'aria-label': text, 'data-k': d.k });
        hit.addEventListener('mousemove', (ev) => showTip(text, ev.clientX, ev.clientY));
        hit.addEventListener('mouseleave', hideTip);
        if (onPick) {
          const go = () => { hideTip(); onPick(d.k); };
          hit.setAttribute('role', 'button'); hit.setAttribute('tabindex', '0'); hit.classList.add('is-pick');
          hit.addEventListener('click', go);
          hit.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); go(); } });
        } else { hit.setAttribute('role', 'img'); hit.addEventListener('click', (ev) => showTip(text, ev.clientX, ev.clientY)); }
        svg.append(hit);
      });
      return svg;
    }
    function brandIds(list) {
      const used = new Set(list.map((t) => t.brand)), ids = ctx.brands().map((b) => b.id).filter((id) => used.has(id));
      used.forEach((id) => { if (!ids.includes(id)) ids.push(id); });
      return ids;
    }
    const brandOf = (id) => ctx.brands().find((b) => b.id === id);
    const colorOf = (id) => (brandOf(id) || {}).color || 'var(--text-faint)';
    const nameOf = (id) => (brandOf(id) || {}).name || '（不明なブランド）';
    function legend(list) {
      const w = el('div', 'ch-legend'), add = (c, n) => { const s = el('span', 'ch-leg'), i = el('i'); i.style.background = c; s.append(i, document.createTextNode(n)); w.append(s); };
      brandIds(list.filter((t) => t.kind === 'sale')).forEach((id) => add(colorOf(id), nameOf(id)));
      if (list.some((t) => t.kind === 'refund')) add('var(--magenta)', '返金');
      return w;
    }
    function figures(s) {
      const w = el('div', 'hero-trio');
      [['売上', yen(s.sale)], ['返金', s.refund ? '−' + yen(s.refund) : yen(0), s.refund ? ' is-neg' : ''], ['件数', `${s.n}件`]].forEach(([l, v, c]) => { const d = el('div', 'field-hint', l); d.append(el('b', 'num' + (c || ''), v)); w.append(d); });
      return w;
    }

    /* ---- 取引履歴：絞り込みに合わせた合計とグラフ ---- */
    function txHero(rows, ym, caption, pickMonth) {
      const box = el('div', 'hero'), left = el('div'), right = el('div', 'hero-chart'), s = sum(rows), cnt = rows.filter((t) => t.kind !== 'ignore');
      left.append(el('div', 'field-hint', caption), el('div', 'field-hint', '差引'), el('div', 'hero-net num' + (s.net < 0 ? ' is-neg' : ''), yen(s.net)), figures(s));
      const skip = rows.length - cnt.length;
      if (skip) left.append(el('div', 'field-hint hero-more', `集計しない取引 ${skip}件は、金額に入れていません`));
      box.append(left);
      if (!cnt.length) return box;
      const head = el('div', 'ch-head');
      let buckets;
      if (ym) {
        buckets = daysOf(ym);
        const back = el('button', 'hero-go', '‹ すべての月に戻る'); back.type = 'button'; back.addEventListener('click', () => pickMonth(''));
        head.append(back, el('span', 'field-hint', `${fmtYm(ym)}・日ごと`));
      } else {
        const yms = cnt.map((t) => t.ym).sort(), last = yms[yms.length - 1];
        let from = yms[0] > shiftYm(last, -5) ? shiftYm(last, -5) : yms[0], cut = false; // 1〜2本だけの棒にならないように
        if (from < shiftYm(last, -35)) { from = shiftYm(last, -35); cut = true; }
        buckets = monthsBetween(from, last);
        head.append(el('span', 'field-hint', `月ごと${cut ? '（新しい36か月）' : ''}・棒を押すと日ごと`));
      }
      head.append(legend(cnt));
      right.append(head, chart(cnt, buckets, ym ? (t) => t.date : (t) => t.ym, ym ? dayLabel : monthLabel, ym ? null : pickMonth, 200));
      box.append(right);
      return box;
    }

    /* ---- やること ---- */
    function todos() {
      const out = [], today = ctx.today(), prev = shiftYm(today.slice(0, 7), -1), prevEnd = `${prev}-${pad(dim(prev))}`, txs = ctx.txs();
      // 先月分のCSV：この3か月に取引のあったブランドだけ。売上がなかった月は「これで全部」で消せる
      ctx.brands().forEach((b) => {
        const mine = txs.filter((t) => t.brand === b.id && t.ym >= shiftYm(prev, -3));
        if (!mine.length || seen[b.id] === prev) return;
        const done = ctx.imports().some((i) => i.brand === b.id && String(i.periodTo || '').slice(0, 7).replace('/', '-') >= prev && ctx.ymd(new Date(i.importedAt)) > prevEnd);
        if (done) return;
        const some = mine.some((t) => t.ym === prev);
        out.push({ id: 'csv', text: some ? `${b.name}の${fmtYm(prev)}分は、月の途中で取り込んだままです` : `${b.name}の${fmtYm(prev)}分の取引が、まだありません`, go: 'データ取込 ›', act: () => ctx.go('import'),
          skip: async () => { const next = { ...seen, [b.id]: prev }; try { await ctx.putSeen(next); } catch (e) { console.error(e); ctx.toast('保存できませんでした', true); return; } seen = next; render(); ctx.toast(`${b.name}の${fmtYm(prev)}分は、これで全部としました`); } });
      });
      const guests = ctx.pending();
      if (guests) out.push({ id: 'guest', text: `だれか分からない購入者（ゲスト）が ${guests}件あります`, go: '顧客管理 ›', act: () => ctx.go('guests') });
      const last = ctx.reactions().lastDate(), days = last ? dayDiff(today, last) : 0;
      if (last && days >= REACT_DAYS) out.push({ id: 'react', text: `note の一覧を貼ってから ${days}日たちました`, go: '反応 ›', act: () => ctx.go('react') });
      const bk = ctx.backup();
      if (bk.warn) out.push({ id: 'backup', text: bk.never ? 'バックアップを、まだ書き出していません' : `バックアップを書き出してから ${bk.days}日たちました`, go: '書き出す', act: () => ctx.go('backup') });
      return out;
    }

    /* ---- TOP ---- */
    function section(title, goText, act) {
      const s = el('section', 'top-sec'), h = el('h2', 'top-h', title), b = el('button', 'hero-go', goText);
      b.type = 'button'; b.addEventListener('click', act); h.append(b); s.append(h);
      return s;
    }
    function line(name, value, o) {
      const r = el('div', 'top-li'), x = o || {}, n = x.act ? el('button', 'top-name', name) : el('span', 'top-name', name);
      if (x.act) { n.type = 'button'; n.addEventListener('click', x.act); }
      n.title = name;
      r.append(n, el('span', 'num', value));
      if (x.ratio != null) { const b = el('span', 'top-bar'), i = el('i'); i.style.width = Math.max(2, x.ratio * 100) + '%'; b.append(i); r.append(b); }
      return r;
    }
    function render() {
      const box = $('topInner');
      if (!box) return;
      hideTip();
      box.textContent = '';
      const all = ctx.txs().filter((t) => t.kind !== 'ignore');
      if (!all.length) {
        const es = el('div', 'empty-state'), go = el('button', 'btn primary', '取込を開く');
        go.type = 'button'; go.addEventListener('click', () => ctx.go('import'));
        es.append(el('div', 'big', 'まだ集計するデータがありません'), el('div', 'small', '「データ取込」タブから、noteの販売履歴CSVを読み込んでください。'), go);
        box.append(es);
        return;
      }
      const ids = brandIds(all);
      if (brand && !ids.includes(brand)) brand = '';
      const list = all.filter((t) => !brand || t.brand === brand);
      if (ids.length > 1) {
        const row = el('div', 'top-pills');
        ['', ...ids].forEach((id) => { const b = el('button', 'fans-who-btn', id ? nameOf(id) : 'すべてのブランド'); b.type = 'button'; b.dataset.tb = id; b.setAttribute('aria-pressed', String(brand === id)); b.addEventListener('click', () => { brand = id; render(); const n = Array.from(box.querySelectorAll('[data-tb]')).find((x) => x.dataset.tb === id); if (n) n.focus({ preventScroll: true }); }); row.append(b); });
        box.append(row);
      }
      const todo = todos();
      if (todo.length) {
        const t = el('div', 'top-todo'); t.setAttribute('aria-label', 'やること'); t.setAttribute('role', 'group');
        todo.forEach((x) => {
          const r = el('div', 'top-do'), b = el('button', 'hero-go', x.go); r.dataset.todo = x.id;
          b.type = 'button'; b.addEventListener('click', x.act); r.append(el('span', 'top-do-text', x.text));
          if (x.skip) { const s = el('button', 'hero-go is-sub', 'これで全部'); s.type = 'button'; s.title = '売上がなかった・もう全部取り込んであるときに押すと、この月の知らせを消します'; s.addEventListener('click', x.skip); r.append(s); }
          r.append(b); t.append(r);
        });
        box.append(t);
      }

      // いちばん新しい月。今月なら、前の月も同じ日までで比べる（月の初めに「大きく減った」と見せない）
      const today = ctx.today(), ym = list.map((t) => t.ym).sort().pop(), prev = shiftYm(ym, -1), live = ym === today.slice(0, 7), day = today.slice(8);
      const cur = list.filter((t) => t.ym === ym), before = list.filter((t) => t.ym === prev && (!live || t.date.slice(8) <= day)), s = sum(cur), d = s.net - sum(before).net;
      const hero = el('div', 'hero'), left = el('div'), right = el('div', 'hero-chart');
      left.append(el('div', 'field-hint', `${fmtYm(ym)}の差引${live ? '（今月の途中）' : ''}`), el('div', 'hero-net num' + (s.net < 0 ? ' is-neg' : ''), yen(s.net)));
      if (list.some((t) => t.ym < ym)) left.append(el('div', 'hero-diff num' + (d < 0 ? ' is-neg' : ''), `前の月${live ? `の${Number(day)}日まで` : ''}より ${d < 0 ? '−' : '+'}${yen(Math.abs(d))}`));
      left.append(figures(s));
      const year = sum(list.filter((t) => t.ym.slice(0, 4) === ym.slice(0, 4)));
      left.append(el('div', 'field-hint hero-more', `${ym.slice(0, 4)}年の合計 ${yen(year.net)}`));
      const months = monthsBetween(shiftYm(ym, 1 - MONTHS), ym), shown = list.filter((t) => t.ym >= months[0]), head = el('div', 'ch-head');
      head.append(el('span', 'field-hint', `この${MONTHS}か月・棒を押すと、その月の取引履歴`), legend(shown));
      right.append(head, chart(shown, months, (t) => t.ym, monthLabel, (k) => ctx.openTx(k, brand), 220));
      hero.append(left, right); box.append(hero);

      const cols = el('div', 'top-cols'), m = Number(ym.slice(5));
      const wk = section(`${m}月に売れた作品`, '作品別売上 ›', () => ctx.openWorks(ym, brand)), works = ctx.works(cur).filter((x) => x.net > 0).sort((a, b) => b.net - a.net || b.sales - a.sales).slice(0, 5);
      works.forEach((w) => wk.append(line(w.name || '（作品名なし）', yen(w.net), { ratio: w.net / works[0].net, act: () => ctx.openWorkTx(w, 'm:' + ym) })));
      if (!works.length) wk.append(el('p', 'field-hint', '売れた作品はありません。'));
      // 購入者：はじめて＝取り込んであるデータの中で、その月より前に買っていない人
      const by = section(`${m}月の購入者`, '顧客管理 ›', () => ctx.go('customers')), past = ctx.customers(list.filter((t) => t.ym < ym)), now = ctx.customers(cur).filter((x) => x.sales > 0), old = new Set(past.filter((x) => x.sales > 0).map((x) => x.gid));
      if (!now.length) by.append(el('p', 'field-hint', '名前の分かる購入者はいません。'));
      else {
        if (past.length) { const first = now.filter((x) => !old.has(x.gid)).length; by.append(line('はじめて買った人', `${first}人`), line('前にも買った人', `${now.length - first}人`)); } else by.append(line('買った人', `${now.length}人`));
        const best = now.slice().sort((a, b) => b.net - a.net)[0];
        by.append(line('いちばん買った人', `${ctx.shownName(best.name)}　${yen(best.net)}`));
      }
      const rd = section('読まれ方', '反応 ›', () => ctx.go('react')), r = ctx.reactions().summary(brand), since = ctx.ymd(new Date(Date.now() - RECENT_DAYS * 86400000)), recent = (a) => a.filter((x) => x.date > since).length;
      if (r && r.grown) { rd.append(line(`PV（${r.label}）`, `+${r.pv.toLocaleString('ja-JP')}`)); if (r.best) rd.append(line('いちばん伸びた記事', `+${r.best.p.toLocaleString('ja-JP')}`), el('div', 'field-hint top-best', r.best.t)); } else if (r) rd.append(line(`PV（${r.label}）`, r.pv.toLocaleString('ja-JP')));
      else rd.append(el('p', 'field-hint', '反応タブで note の一覧を貼ると、ここにも出ます。'));
      rd.append(line(`この${RECENT_DAYS}日のスキ`, `${recent(ctx.likes())}件`), line(`この${RECENT_DAYS}日の高評価`, `${recent(ctx.rates())}件`));
      if (brand) rd.append(el('div', 'field-hint', 'スキと高評価は、全ブランドの数です。'));
      cols.append(wk, by, rd); box.append(cols);

      const det = el('details', 'top-table'), body = el('div');
      det.open = tableOpen; det.addEventListener('toggle', () => { tableOpen = det.open; });
      det.append(el('summary', '', '月 × ブランドの表'), body);
      ctx.monthTable(body); box.append(det);
    }
    narrow.addEventListener('change', () => { render(); ctx.renderTx(); });
    document.addEventListener('scroll', hideTip, { passive: true, capture: true });
    return { load, render, txHero, hideTip };
  }
  g.ReconTop = { create };
})(globalThis);
