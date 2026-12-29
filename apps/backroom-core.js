/* BACKROOM のルール（画面にもDBにも触れない純粋な計算だけ。node でそのまま試験できる）
   日付はすべて 'YYYY-MM-DD' の文字列。日本時間の「日」で考え、時刻は持たない。
   ・招待 ＝ 申込日から6か月経った、翌月の1日（1/15 → 8/1）
   ・除外 ＝ 退会日の、翌々月の1日（1/15 → 3/1）。その前日までに再加入すれば継続扱い
   ・延長 ＝ 確認した日の、翌々月の1日まで（除外と同じ計算） */
(function (g) {
  'use strict';
  const INVITE_MONTHS = 6;
  const PAY_SLACK_DAYS = 7;    // 決済の遅れをみて、支払い期間の終わりから待つ日数
  const SEEN_DAYS = 35;        // 「まだいる」と手で確かめた印が効く日数
  const STALE_DAYS = 35;       // 販売履歴の取込がこれより古ければ除外を止める

  const isDate = (s) => typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && !isNaN(Date.parse(s + 'T00:00:00Z'))
    && new Date(s + 'T00:00:00Z').toISOString().slice(0, 10) === s;
  const pad = (n) => String(n).padStart(2, '0');
  function addDays(s, n) { const d = new Date(s + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  function diffDays(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); }
  // 月を足す。31日などその月にない日は月末にする（8/31 の6か月後 → 2/28）
  function addMonths(s, n) {
    const [y, m, d] = s.split('-').map(Number);
    const t = y * 12 + (m - 1) + n, ny = Math.floor(t / 12), nm = t % 12;
    const last = new Date(Date.UTC(ny, nm + 1, 0)).getUTCDate();
    return `${ny}-${pad(nm + 1)}-${pad(Math.min(d, last))}`;
  }
  const firstOf = (s, n) => addMonths(s.slice(0, 7) + '-01', n);
  const inviteDate = (start) => firstOf(addMonths(start, INVITE_MONTHS), 1);
  const removalDate = (quit) => firstOf(quit, 2);
  const extendTo = (today) => firstOf(today, 2);

  // 1回の支払いは1か月分。退会日が分からない間は「払った期間の終わり」を退会日とみなす（遅い側＝会員に有利な側）
  function streak(pays) {
    const p = Array.from(new Set(pays.filter(isDate))).sort();
    if (!p.length) return { start: null, last: null, count: 0, gapMonths: 0 };
    let start = p[0], from = 0;
    for (let i = 1; i < p.length; i++) if (p[i] >= removalDate(addMonths(p[i - 1], 1))) { start = p[i]; from = i; }
    const cur = p.slice(from), months = new Set(cur.map((d) => d.slice(0, 7)));
    let gap = 0;
    for (let m = firstOf(start, 0); m < firstOf(cur[cur.length - 1], 0); m = addMonths(m, 1)) if (!months.has(m.slice(0, 7))) gap++;
    return { start, last: cur[cur.length - 1], count: cur.length, gapMonths: gap };
  }

  /* 状態：active 継続／check 要確認／grace 猶予中／remove 除外できる／rejoined 猶予内に戻った／restart 猶予のあとに戻った／stopped 停止中
     保護（protected）の人は、どんなデータでも check・remove 等にならない */
  function evaluate(person, info, today) {
    const pays = (info.pays || []).filter((d) => d <= today).sort();
    const last = pays[pays.length - 1] || null;
    if (person.protected) return { status: 'active', why: '保護しているので止まりません', last };
    const q = person.quitDate;
    if (q) {
      const back = pays.find((d) => d > q) || (person.seenAt && person.seenAt > q ? person.seenAt : null);
      const lim = removalDate(q);
      if (back) return back < lim ? { status: 'rejoined', why: `${back} に戻りました（猶予の内）`, last, back }
        : { status: 'restart', why: `${back} に戻りました（猶予のあと）`, last, back };
      if (person.stage === 'stopped') return { status: 'stopped', why: '停止しています', last };
      return today >= lim ? { status: 'remove', why: `猶予が ${lim} に終わりました`, last, limit: lim }
        : { status: 'grace', why: `${lim} まで見られます`, last, limit: lim };
    }
    if (person.stage === 'stopped') return { status: 'stopped', why: '停止しています', last };
    if (person.seenAt && person.seenAt <= today && diffDays(person.seenAt, today) <= SEEN_DAYS) return { status: 'active', why: `${person.seenAt} に手で確認`, last };
    const s = info.snapshot; // 最新のメンバー一覧：{ date, present }
    const fresh = s && s.date <= today && diffDays(s.date, today) <= SEEN_DAYS && (!last || s.date >= last);
    if (fresh && s.present) return { status: 'active', why: `${s.date} の一覧にいます`, last };
    if (fresh && !s.present && last) return { status: 'check', why: `${s.date} の一覧にいません（最後の支払い ${last}）`, last };
    if (last && today <= addDays(addMonths(last, 1), PAY_SLACK_DAYS)) return { status: 'active', why: `${last} に支払い`, last };
    return { status: 'check', why: last ? `${last} のあと、支払いが見えません` : '支払いが見つかりません', last };
  }
  const inviteDue = (person, ev, today) => person.stage === 'watch' && ev.status === 'active' && isDate(person.startDate) && today >= inviteDate(person.startDate);

  // 除外の前の歯止め。1つでもあれば除外できない
  function removalBlocks({ pendingCount, hintCount, lastImport, today, dirty }) {
    const out = [];
    if (pendingCount > 0) out.push(`持ち主の決まっていないプレミアムの支払いが${pendingCount}件あります`);
    if (hintCount > 0) out.push(`再加入かもしれない人が${hintCount}人、まだ決まっていません`);
    if (!lastImport) out.push('販売履歴が見つかりません');
    else if (diffDays(lastImport, today) > STALE_DAYS) out.push(`販売履歴の取込が古いです（最後は ${lastImport}）`);
    if (dirty) out.push('前の変更がまだ閲覧ページに届いていません');
    return out;
  }
  const isMass = (n, total) => n >= 3 || (n >= 2 && n / Math.max(total, 1) >= 0.2);

  const ALPHA = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'; // 0/O・1/I/L は見間違えるので使わない
  function newPass() {
    let s = '';
    while (s.length < 16) { const b = crypto.getRandomValues(new Uint8Array(1))[0]; if (b < 248) s += ALPHA[b % 31]; }
    return s.match(/.{4}/g).join('-');
  }
  const normPass = (s) => String(s || '').normalize('NFKC').toUpperCase().replace(/[^0-9A-Z]/g, '');
  async function hashPass(s) {
    const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode('backroom:' + normPass(s)));
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
  }
  /* 買った時点でプレミアムだったか。だったなら理由の文、違う・分からないなら空（間違った警告を出さない側に倒す）
     at・pays：日時（同じ形の文字）。lists：メンバー一覧 { date, present:true／false／null（分からない）}。quit：退会日
     1回の支払いは1か月分。買ったより後の支払い（後から入会）は数えない。支払いの後に退会した・一覧から消えた人も数えない */
  function premiumAt(at, pays, lists, quit) {
    const day = at.slice(0, 10), last = pays.filter((p) => p < at).sort().at(-1);
    if (last) {
      const d = last.slice(0, 10);
      if (day > addMonths(d, 1) || (quit && quit >= d && quit < day) || lists.some((l) => l.present === false && l.date > d && l.date < day)) return '';
      return `${d} にプレミアムの支払い`;
    }
    // 支払いの記録がない人：買った日の前と後、両方の一覧にいるときだけ
    const s = lists.slice().sort((a, b) => (a.date < b.date ? -1 : 1)), a = s.filter((l) => l.date < day).at(-1), b = s.find((l) => l.date >= day);
    return a && b && a.present && b.present && diffDays(a.date, day) <= SEEN_DAYS && diffDays(day, b.date) <= SEEN_DAYS && !(quit && quit >= a.date && quit < day) ? `${a.date} と ${b.date} のメンバー一覧にいる` : '';
  }

  const PAID_LINE = 'このラインより上のエリアが無料で表示されます';
  function articleProblems(a) {
    const out = [];
    if (!String(a.title || '').trim()) out.push('タイトルがありません');
    if (!String(a.body || '').trim()) out.push('本文がありません');
    if (a.rule !== 'ok') out.push(a.rule === 'ng' ? '「対象外」の記事は公開できません' : '規約の確認がまだです');
    if ((a.images || []).length && !a.imagesOk) out.push('画像の見直しがまだです');
    if (String(a.body || '').includes(PAID_LINE)) out.push('note の有料ラインの文が残っています');
    return out;
  }
  g.BRCore = { isDate, addDays, diffDays, addMonths, inviteDate, removalDate, extendTo, streak, evaluate, inviteDue, removalBlocks, isMass, premiumAt, newPass, normPass, hashPass, articleProblems };
})(globalThis);
