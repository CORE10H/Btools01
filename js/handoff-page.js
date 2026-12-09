/* 一時端末を入れる（スマホ側の承認の画面。2026-12-10）
   設計：docs/planning/claude_クラウド同期_仕様書.md「スマホで承認して入る（一時利用）」
   一時端末の QR（handoff.html#r=依頼ID&k=公開鍵&t=作った時刻）を読むと開く。ランチャーもアプリも同期も読み込まない軽い画面。
   鍵の包み方は js/sync.js の approveHandoff。

   フールプルーフ：
     1) 依頼の形を確かめ、作ってから5分を過ぎた QR は受け付けない
     2) 一時端末と同じ照合用の絵文字を出し、違えば「入れない」を選べる
     3) 既定は「見るだけ」・3時間。同じ QR を二度承認しない（この画面を開き直したとき）
     4) URL の # は読んだらすぐ消す（履歴やほかのアプリに残さない） */
(() => {
  'use strict';
  const S = window.SideOpsSync;
  const $ = (id) => document.getElementById(id);
  const show = (id, on) => { $(id).hidden = !on; };
  const msg = (t, cls) => { $('hoMsg').textContent = t; $('hoMsg').className = cls || ''; show('hoMsgCard', true); };
  const REQ_KEY = 'sideops_handoff_req';
  const DONE_KEY = 'sideops_handoff_done';
  const msgOf = (err, fb) => (S && S.userFacing(err) ? err.message : fb);

  // ---- 依頼を読む（# から。ログインから戻ったときも # で戻ってくる） ----
  let hash = location.hash || '';
  if (hash) {
    try { sessionStorage.setItem(REQ_KEY, hash); } catch (e) { /* 覚えられなくても続ける */ }
    try { history.replaceState(null, '', location.pathname); } catch (e) { /* 消せなくても続ける */ }
  } else {
    try { hash = sessionStorage.getItem(REQ_KEY) || ''; } catch (e) { hash = ''; }
  }
  const q = new URLSearchParams(hash.replace(/^#/, ''));
  const req = { reqId: q.get('r') || '', pub: q.get('k') || '', t: Number(q.get('t')) || 0 };

  async function main() {
    if (!S || !S.approveHandoff) { msg('読み込みに失敗しました。開き直してください', 'err'); return; }
    if (!/^[0-9a-f]{32}$/.test(req.reqId) || !/^[A-Za-z0-9_-]{80,100}$/.test(req.pub)) {
      msg('QR の中身が正しくありません。一時端末の QR をもう一度読み取ってください。', 'err');
      return;
    }
    // 時計のずれを見込んで、作ってから「期限＋2分」を過ぎたもの・10分以上未来のものは受け付けない
    const age = Date.now() - req.t;
    if (!req.t || age > S.HANDOFF_TTL_MS + 2 * 60 * 1000 || age < -10 * 60 * 1000) {
      msg('この QR は期限（5分）が切れています。一時端末で「QR を出し直す」を押してから、もう一度読み取ってください。', 'err');
      return;
    }
    let done = '';
    try { done = sessionStorage.getItem(DONE_KEY) || ''; } catch (e) { done = ''; }
    if (done === req.reqId) { msg('この一時端末は、もう入れました。一時端末の画面を見てください。', 'ok'); return; }
    const st = await S.handoffState();
    if (!st.hasKeys) {
      msg('このブラウザは、まだ SIDE-OPS の同期を使っていません。いつも SIDE-OPS を使っているブラウザで QR を開いてください。', 'err');
      return;
    }
    const od = (window.SideOpsSyncProviders || {}).onedrive;
    if (!od || !od.configured() || (await od.status()) === 'off') { msg('OneDrive の設定がありません', 'err'); return; }
    if (!st.enabled) { show('hoMsgCard', false); show('hoEnable', true); return; }
    showApprove();
  }
  async function showApprove() {
    show('hoEnable', false);
    show('hoMsgCard', false);
    $('hoCheck').textContent = await S.handoffCheckCode(req.pub);
    show('hoApprove', true);
  }

  $('hoEnableBtn').addEventListener('click', async () => {
    const btn = $('hoEnableBtn');
    btn.disabled = true;
    $('hoEnableErr').textContent = '確認しています…';
    try {
      await S.enableHandoff($('hoPass').value);
      $('hoPass').value = '';
      $('hoEnableErr').textContent = '';
      showApprove();
    } catch (err) {
      $('hoEnableErr').textContent = msgOf(err, 'ON にできませんでした');
    } finally {
      btn.disabled = false;
    }
  });
  $('hoPass').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('hoEnableBtn').click(); });

  $('hoNo').addEventListener('click', () => {
    try { sessionStorage.removeItem(REQ_KEY); } catch (e) { /* なくてもよい */ }
    show('hoApprove', false);
    msg('入れませんでした。この画面は閉じてください。');
  });

  $('hoOk').addEventListener('click', async () => {
    const od = window.SideOpsSyncProviders.onedrive;
    const btn = $('hoOk');
    btn.disabled = true;
    $('hoErr').textContent = '確認しています…';
    try {
      if (!(await od.ensureToken({ interactive: false }))) {
        $('hoErr').textContent = '';
        show('hoApprove', false);
        show('hoLogin', true);
        return;
      }
      $('hoErr').textContent = '入れています…';
      const mode = document.querySelector('input[name=hoMode]:checked').value;
      const hours = Number($('hoHours').value);
      await S.approveHandoff(od.createBackend(), { reqId: req.reqId, pub: req.pub, mode, hours });
      try { sessionStorage.setItem(DONE_KEY, req.reqId); sessionStorage.removeItem(REQ_KEY); } catch (e) { /* なくてもよい */ }
      show('hoApprove', false);
      msg(`入れました（${mode === 'edit' ? '編集も' : '見るだけ'}・${hours}時間）。数秒で一時端末の画面が切り替わります。\nこの画面は閉じてかまいません。`, 'ok');
    } catch (err) {
      $('hoErr').textContent = msgOf(err, '入れられませんでした（通信に失敗しました）');
    } finally {
      btn.disabled = false;
    }
  });

  $('hoLoginBtn').addEventListener('click', async () => {
    // ログインの戻り先は本体（index.html）。本体がこの画面へ戻す（js/sync.js の HANDOFF_RETURN_KEY）
    try { sessionStorage.setItem(S.HANDOFF_RETURN_KEY, hash); } catch (e) { /* 戻れなければ、もう一度 QR を読む */ }
    await window.SideOpsSyncProviders.onedrive.ensureToken({ interactive: true });
  });

  main().catch((err) => msg(msgOf(err, '確認に失敗しました'), 'err'));
})();
