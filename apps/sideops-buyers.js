/* RECON の売上の読み方：「この支払いはだれか」「この売上はどの公開の記録か」の決め方を1か所にまとめたもの（2026-12-30）
   使う所：RECON（recon.js）・BACKROOM（backroom.js）・DONE MORE（公開の記録を売上から足すとき）
   - ここは決め方だけ。DB は読み書きしない。割り当て・結びつけを保存するのは RECON だけ
   - 売上のデータの形（取引・aliases）の持ち主は RECON */
(function (g) {
  'use strict';
  // 名前では個人を指さない表記（取引ごとに note ID を入れて決める）
  const GENERIC = ['ゲスト', 'ゲストユーザー', '退会したユーザー', '退会済みユーザー', '退会ユーザー', '名無し', '匿名', 'unknown', 'guest', '-', '―', '−', ''];
  // アカウントのない購入。だれかを追えないので対象外（売上には数える）
  const EXCLUDED = ['ゲストユーザー'];
  const norm = (s) => String(s == null ? '' : s).normalize('NFKC').replace(/\s+/g, ' ').trim();
  const low = (s) => norm(s).toLowerCase();
  const EX = new Set(EXCLUDED.map(low)), GE = new Set(GENERIC.map(low));
  const buyerId = (key) => JSON.stringify(['buyer', key]), buyerTxId = (txId) => JSON.stringify(['buyerTx', txId]), releaseId = (brand, contentKey) => JSON.stringify(['release', brand, contentKey]);
  // person：名前で決まる／excluded：対象外／pending：特定待ち
  const category = (t) => (t.buyerStatus !== 'unidentifiable' ? 'person' : EX.has(low(t.buyerKey)) ? 'excluded' : 'pending');
  // 顧客の単位：'r:顧客のid'（まとめた・割り当てた人）か 'n:名前'。決まらなければ null。alias：(id) → aliases のレコード、hasReader：(id) → 顧客がいるか
  function gidOf(t, alias, hasReader) {
    const ax = alias(buyerTxId(t.id)); if (ax && hasReader(ax.readerId)) return 'r:' + ax.readerId;
    if (category(t) !== 'person') return null;
    const an = alias(buyerId(t.buyerKey)); return an && hasReader(an.readerId) ? 'r:' + an.readerId : 'n:' + t.buyerKey;
  }
  // RECON の作品名 → 公開の記録の id（'' ＝どれとも結びつけない）。RECON で結びつけたものだけが入る
  function releaseMap(txs, alias) { const m = new Map(); txs.forEach((t) => { const a = alias(releaseId(t.brand, t.contentKey)); if (a && typeof a.relId === 'string') m.set(t.contentName, a.relId); }); return m; }
  // 返金された取引の id
  const refundedOf = (txs) => new Set(txs.filter((x) => x.kind === 'refund').map((x) => x.ptx));
  g.SOBuyers = { GENERIC, EXCLUDED, isGeneric: (n) => GE.has(low(n)), buyerId, buyerTxId, releaseId, category, gidOf, releaseMap, refundedOf };
})(globalThis);
