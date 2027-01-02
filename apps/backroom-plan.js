/* BACKROOM の「公開計画」：いつ・何を・どのプランに出すかと、プランごとの見返りが足りているか（2026-12-29。2026-12-30 から見るだけ）
   - 公開の記録の持ち主は DONE MORE（apps/sideops-release.js）、売上と作品の結びつけの持ち主は RECON。ここでは直せない。直すときは札（DONE MORE ›・RECON ›）から持ち主の画面へ行く
   - ここが持ち主なのは「note の売り方の決まり」（型・会費・目標）だけ
   - 見返り（倍）＝ その月に、そのプランで読めるものの見返りの額の合計 ÷ 会費
   - note の記録だけを出すで、会員が読めるものだけを出す（ほかの場所の記録・見返りにならない無料公開分は DONE MORE の「公開の記録」で見る） */
(function (g) {
  'use strict';
  const S = g.SORelease, { PLANS, LEVELS, FIXED, shiftYm, monthEnd, sums, linksOf, fullTitle, whenOf, byDate, priceText, squash } = S;
  const PCOL = ['#7fb8e8', '#8fd0a0', '#dcb667'];
  const COLORS = ['#ff8fa3', '#dcb667', '#a99bff', '#8fd0a0', '#7fb8e8', '#93a1ad', '#ffb454', '#e58fe0'];
  const yen = (n) => Math.round(n).toLocaleString('ja-JP');

  /* ---------- 画面。ctx：backroom.js の部品 ---------- */
  function create(ctx) {
    const { h, btn, btn2, field, input, check, modal, closeM, setGuard, toast, uid, today, C, masked, goto } = ctx;
    let notes = [], works = [], cfg = S.DEF; // notes：note の記録ぜんぶ、works：そのうち会員が読めるもの（棚と見返り）
    const opened = { past: false, future: false };
    const mn = (ym) => Number(ym.slice(5)) + '月', md = (d) => `${Number(d.slice(5, 7))}/${Number(d.slice(8))}`;
    async function load() { const r = await S.read(); notes = r.works.filter(S.isNote); works = notes.filter(S.forMember); cfg = r.cfg; if (r.works.length) S.send(r.works, cfg, today()); }
    const saleEnd = (w) => (w.status === 'done' && w.date && w.sale && w.saleDays ? C.addDays(w.date, w.saleDays - 1) : null);
    const toRelease = (id) => S.tag('DONE MORE', () => goto('donemore', { kind: 'release', id: id || '' }));
    const toRecon = () => S.tag('RECON', () => goto('recon', { kind: 'works' }));

    /* ---- RECON の売上：何本・いくら・誰が ---- */
    function salesOf(w) {
      const R = ctx.recon(); if (!R || !R.txs) return null;
      const L = new Set(linksOf(w, R.workNames, R.relMap)); if (!L.size) return null;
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
      const st = w.status === 'done' ? '✓ 公開済み' : w.status === 'wait' ? '公開の確認待ち' : late ? '公開日を過ぎています' : w.status === 'slot' ? '自動でできた枠' : w.date ? `あと${C.diffDays(t, w.date)}日` : '日は未定';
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
      return [h('section', { class: 'card plCard' }, h('div', { class: 'plTop' }, h('h2', {}, '公開計画'), h('div', { class: 'acts' }, btn('型・会費を変える', typesForm), toRelease())),
        h('p', { class: 'hint' }, '見るだけの画面です。作品を足す・直す・「公開した」は DONE MORE の「公開の記録」でします。'),
        notes.length > works.length ? h('p', { class: 'hint' }, `無料公開分 ${notes.length - works.length}件は、だれでも読めてプランの見返りにならないので、ここには載せていません（DONE MORE の「公開の記録」で見られます）。`) : null,
        shortage(cur), shortage(next),
        h('div', { class: 'plLegend' }, ...cfg.types.map((t) => h('span', {}, h('i', { style: `background:${t.color}` }), t.name))),
        ...(narrow.matches ? [fold('past', '前月以前', ms.filter((m) => m < cur)), shelf([cur, next]), fold('future', '翌々月以降', ms.filter((m) => m > next))] : strip(Array.from(new Set([...ms, cur, next])).sort())))];
    }
    /* ---- 1つの作品：見るだけ。直すときは札から ---- */
    function workForm(id) {
      const w = notes.find((x) => x.id === id); if (!w) { toast('その作品は見つかりませんでした'); return; }
      const done = w.status === 'done', out = [h('p', { class: 'hint' }, `${w.date ? `${w.date}` : mn(w.ym) + '（日は未定）'}・${w.kind}・${priceText(w)}・${S.forMember(w) ? `${LEVELS[w.level]}・見返り ${yen(w.value)}円分` : '無料公開分（見返りに数えません）'}`)];
      const row = (text, t) => h('div', { class: 'plOwn' }, h('span', {}, text), t);
      if (done) {
        const R = ctx.recon(), s = salesOf(w);
        if (s && s.n) out.push(h('p', { class: 'plBig' }, `${s.n}本・${masked() ? '•••' : yen(s.yen)}円`), h('p', {}, masked() ? '買った人の名前は伏せています。' : '買った人：' + s.who.map(nameText).join('、')));
        else out.push(h('p', {}, !w.price ? `${S.forMember(w) ? '会員専用' : '無料'}なので、単品の売上はありません。` : s ? 'まだ売れていません。' : 'RECON の作品名と結びついていません。'));
        if (s && s.premium) out.push(h('div', { class: 'note bad' }, `プレミアムの人が${s.premium}人、単品を買っています。note の記事の設定で「プレミアム」が読めるプランに入っているか確かめてください。`, !masked() && h('ul', { class: 'plWhy' }, ...s.who.filter((x) => x.premium).map((x) => h('li', {}, `${x.name}：${x.premium}`)))));
        if (R && w.price) out.push(row(`売上の作品名：${linksOf(w, R.workNames, R.relMap).join('、') || 'まだありません'}`, toRecon()));
        if (w.url && /^https?:\/\//.test(w.url)) out.push(h('p', {}, h('a', { href: w.url, target: '_blank', rel: 'noopener noreferrer' }, '公開したページを開く')));
      } else out.push(h('p', {}, w.status === 'wait' ? `タスクが完了になりました（${w.waitAt}）。DONE MORE で note の設定を確かめて「公開した」を押すと、公開済みになります。` : w.status === 'slot' ? '自動でできた完全版の枠です。' : 'まだ公開していません。'));
      out.push(row(done ? '公開の記録（日付・値段・URL・公開前に戻す）' : '公開の記録（日付・値段・公開した）', toRelease(id)));
      modal(fullTitle(w), out);
    }
    const intOf = (el, label, max = 100000) => { const n = Number(el.value || 0); if (!Number.isInteger(n) || n < 0 || n > max) throw new Error(`${label}を確かめてください`); return n; };
    const num = (v) => input(v, { type: 'number', min: 0, step: 10, inputMode: 'numeric' });
    const levelSel = (v) => h('select', { class: 'field-select' }, ...LEVELS.map((x, i) => h('option', { value: i, selected: i === v }, x)));

    /* ---- 型・会費・目標 ---- */
    function typesForm() {
      let touched = false; const rows = [], list = h('div'), fees = cfg.fees.map(num), goals = cfg.goals.map((x) => input(x, { type: 'number', min: 0.1, step: 0.1 }));
      const add = (t) => {
        const f = { n: input(t.name, { maxLength: 20 }), note: input(t.note, { maxLength: 60 }), p: num(t.price), s: num(t.sale), d: num(t.saleDays), v: input(t.value ?? '', { type: 'number', min: 0, step: 10, placeholder: '空ならセール（なければ値段）と同じ' }), l: levelSel(t.level), fo: check('翌月に完全版の枠を作る', t.follow), t };
        const el = h('div', { class: 'plType', style: `--c:${t.color}` }, h('div', { class: 'two' }, field('名前', f.n), field('メモ', f.note), field('値段（0＝会員専用）', f.p), field('セールの値段（0＝なし）', f.s), field('セールの日数', f.d), field('見返りの額', f.v), field('読めるプラン', f.l)), FIXED.includes(t.id) ? h('p', { class: 'hint' }, t.id === 'full' ? '完全版の枠を自動で作るときに使う型です。' : '無料で公開したものに使う型です。') : h('div', { class: 'acts' }, f.fo, btn2('この型をやめる', '足した作品は残ります。もう一度押すとやめる', () => { if (rows.length <= FIXED.length + 1) throw new Error('型は1つ以上残してください'); rows.splice(rows.indexOf(f), 1); el.remove(); touched = true; })));
        rows.push(f); list.append(el); return f;
      };
      cfg.types.forEach(add); const body = h('div', {}, h('div', { class: 'field' }, h('span', {}, '会費と目標（目標：会費の何倍ぶんを用意するか）'), h('div', { class: 'plFees' }, ...[2, 1, 0].map((p) => h('div', {}, h('b', { style: `color:${PCOL[p]}` }, PLANS[p]), field('会費（円）', fees[p]), field('目標（倍）', goals[p]))))), list);
      body.addEventListener('input', () => { touched = true; });
      modal('note の売り方の決まり（型・会費・目標）', [h('p', { class: 'hint' }, '変えた値は、これから足す公開の記録だけに使います。もう足した記録の値段や見返りは変わりません（会費と目標は、すべての月に効きます）。'), body, btn('＋ 型を足す', () => { const f = add({ id: uid('t'), name: '', note: '', price: 300, sale: 0, saleDays: 0, value: null, level: 2, color: COLORS[rows.length % COLORS.length] }); touched = true; f.n.focus(); })], btn('保存', async () => {
        const types = rows.map((f) => { const name = f.n.value.trim(); if (!name) throw new Error('名前のない型があります'); const o = { ...f.t, name, note: f.note.value.trim(), price: intOf(f.p, `${name}の値段`), sale: intOf(f.s, `${name}のセールの値段`), saleDays: intOf(f.d, `${name}のセールの日数`, 365), level: Number(f.l.value), follow: !FIXED.includes(f.t.id) && f.fo.box.checked }; if (o.sale && (o.sale >= o.price || !o.saleDays)) throw new Error(`${name}：セールの値段は値段より安く、日数は1日以上にしてください`); if (o.level === 3) Object.assign(o, { price: 0, sale: 0, saleDays: 0 }); // 無料公開分に値段はない
          o.value = o.level === 3 ? 0 : f.v.value === '' ? o.sale || o.price : intOf(f.v, `${name}の見返りの額`); return o; });
        const fe = fees.map((x, i) => { const n = intOf(x, PLANS[i] + 'の会費'); if (!n) throw new Error('会費を入れてください'); return n; }), go = goals.map((x) => { const n = Number(x.value); if (!(n >= 0.1 && n <= 100)) throw new Error('目標は0.1〜100で入れてください'); return n; });
        await S.saveCfg({ types, fees: fe, goals: go }); setGuard(null); closeM(); await ctx.refresh(); toast('保存しました');
      }, 'primary')); setGuard(() => touched);
    }    return { load, view, open: workForm, home: () => { at = null; } };
  }
  g.BRPlan = { create };
})(globalThis);
