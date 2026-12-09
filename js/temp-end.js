/* 一時利用の終了（2026-12-10。設計：docs/planning/claude_クラウド同期_仕様書.md「スマホで承認して入る」）
   このブラウザに SIDE-OPS が残したものを全部消す：IndexedDB（このサイトの全部）・localStorage・sessionStorage・Cache Storage。
   一時利用の印（localStorage の sideops_temp）があるブラウザでしか消さない。一時利用は「このサイトのデータがないブラウザ」でしか始められない（js/sync.js の tempAllowed）ので、このサイトの全部を消してよい。
   アプリのページ（Stage）を読み込まない専用のページで消す（開いているDBの接続に止められないため）。
   最後に、Microsoft のログインも消せるように、ログアウトの画面へ進むボタンを出す */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const msg = $('endMsg');
  const err = $('endErr');
  const logoutBtn = $('endLogout');
  const retryBtn = $('endRetry');
  const expired = location.hash === '#expired';
  // ログアウトの行き先は、消す前に決めておく（消したあとはプロバイダの設定も読めなくてよいように）
  const od = (window.SideOpsSyncProviders || {}).onedrive;
  const logoutUrl = od && od.logoutUrl ? od.logoutUrl() : 'https://login.microsoftonline.com/consumers/oauth2/v2.0/logout';

  function deleteDb(name) {
    return new Promise((resolve) => {
      let done = false;
      const req = indexedDB.deleteDatabase(name);
      const finish = (ok) => { if (!done) { done = true; resolve(ok); } };
      req.onsuccess = () => finish(true);
      req.onerror = () => finish(false);
      // ほかのタブが開いたままだと止められる。少し待って、だめなら知らせる（消す要求そのものは残り、タブを閉じると消える）
      req.onblocked = () => setTimeout(() => finish(false), 4000);
    });
  }
  async function wipe() {
    retryBtn.hidden = true;
    err.textContent = '';
    msg.textContent = 'このブラウザの SIDE-OPS のデータを消しています…';
    const failed = [];
    let names = [];
    try { names = (await indexedDB.databases()).map((d) => d.name).filter(Boolean); } catch (e) { /* 一覧が取れないブラウザ：知っている名前だけ消す */ }
    if (!names.length) names = ['sideops_sync', 'sideops_launcher', 'sideops_settings', 'sideops_log'];
    for (const n of names) { if (!(await deleteDb(n))) failed.push(n); }
    try { if (window.caches) for (const k of await caches.keys()) await caches.delete(k); } catch (e) { /* 使っていない */ }
    try { sessionStorage.clear(); } catch (e) { /* なくてもよい */ }
    // 一時利用の印は最後に消す（DBを消しきれなかったときに、開き直してもまた消せるように）
    if (!failed.length) { try { localStorage.clear(); } catch (e) { failed.push('localStorage'); } }
    if (failed.length) {
      msg.textContent = '一部を消せませんでした。';
      err.textContent = 'ほかのタブで SIDE-OPS を開いていたら閉じてから、「もう一度消す」を押してください。\n（' + failed.join('・') + '）';
      retryBtn.hidden = false;
      return;
    }
    msg.textContent = (expired ? '一時利用の期限が切れたため、' : '') + 'このブラウザの SIDE-OPS のデータ・鍵・ログインを消しました。';
    logoutBtn.hidden = false;
    $('endAfter').hidden = false;
  }
  logoutBtn.addEventListener('click', () => location.assign(logoutUrl));
  retryBtn.addEventListener('click', wipe);
  // 歯止め：一時利用の印（js/sync.js の receiveHandoff が置く）があるブラウザでしか消さない。
  // リンクを踏まされただけで、自分の端末のデータを消してしまうのを防ぐ
  let marked = false;
  try { marked = !!JSON.parse(localStorage.getItem('sideops_temp') || 'null'); } catch (e) { marked = false; }
  if (!marked) {
    msg.textContent = 'このブラウザは一時利用の端末ではありません。何も消していません。';
    const a = document.createElement('a');
    a.href = './';
    a.textContent = 'SIDE-OPS を開く';
    a.className = 'ok';
    msg.after(a);
    return;
  }
  wipe();
})();
