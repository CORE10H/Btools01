/* =====================================================================
   スマホで承認・一時利用（2026-12-10）
   設計：docs/planning/claude_クラウド同期_仕様書.md「スマホで承認して入る（一時利用）」
   鍵の受け渡しそのものは js/sync.js（approveHandoff / receiveHandoff）。ここは本体ページの画面だけ。
   スマホ側の承認の画面は handoff.html（js/handoff-page.js）、消す画面は temp-end.html（js/temp-end.js）。

   流れ（一時端末）：
     ☁ →「一時利用で入る」→ 確認 → OneDrive にログイン（ページを離れて戻る）→ QR を出してスマホの承認を待つ
     → 鍵を受け取る → 使うアプリを選ぶ → その分だけ同期 → 作業 →「終了して消す」（または期限切れ）→ temp-end.html

   フールプルーフ：
     1) SIDE-OPS のデータがあるブラウザ・同期を使っているブラウザでは一時利用を始めない（消す事故を防ぐ）
     2) 始める前に「終わると全部消える」ことを確認する
     3) 一時利用中は、左下の帯（見るだけ／編集も・残り時間・終了して消す）を出し続ける
     4) 期限が来たら自動で終える（編集もできる一時端末は、送れる分を送ってから消す）
     5) 「編集も」の一時端末は、消す前に送る。送れなかったら、送らずに消すかを選んでもらう
   ===================================================================== */
(() => {
  'use strict';
  const S = window.SideOpsSync;
  if (!S || !S.createHandoffRequest) return;
  const $ = (id) => document.getElementById(id);
  const overlay = $('tempOverlay');
  const titleEl = $('tempTitle');
  const bodyEl = $('tempBody');
  const errEl = $('tempErr');
  const actionsEl = $('tempActions');
  const banner = $('tempBanner');
  const bannerText = $('tempBannerText');
  const endBtn = $('tempEndBtn');
  const rowNote = $('syncHandoffNote');
  const rowActions = $('syncHandoffActions');
  const syncOverlay = $('syncOverlay');
  if (!overlay || !banner) return;

  const POLL_MS = 3000;
  const QR_LIB = 'apps/vendor/qrcode-generator.js';
  const provider = () => (window.SideOpsSyncProviders || {}).onedrive || null;
  const msgOf = (err, fallback) => (S.userFacing(err) ? err.message : fallback);

  // ---- 箱（QR・アプリの選択・パスフレーズ）の出し方 ----
  let onCancel = null;
  function boxOpen(title) {
    titleEl.textContent = title;
    bodyEl.textContent = '';
    errEl.textContent = '';
    actionsEl.textContent = '';
    overlay.classList.add('is-open');
  }
  function boxClose() {
    overlay.classList.remove('is-open');
    const f = onCancel;
    onCancel = null;
    if (f) f();
  }
  function boxText(text) {
    const d = document.createElement('div');
    d.textContent = text;
    bodyEl.appendChild(d);
    return d;
  }
  function boxButtons(list) {
    actionsEl.textContent = '';
    list.forEach((b) => {
      const el = document.createElement('button');
      el.className = 'btn' + (b.cls ? ' ' + b.cls : '');
      el.textContent = b.label;
      if (b.id) el.id = b.id;
      el.addEventListener('click', b.onClick);
      actionsEl.appendChild(el);
    });
  }
  overlay.addEventListener('click', (e) => { if (e.target === overlay && !overlay.dataset.locked) boxClose(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && overlay.classList.contains('is-open') && !overlay.dataset.locked) boxClose(); });
  function confirmBox(title, text, okLabel, danger) {
    return new Promise((resolve) => {
      boxOpen(title);
      boxText(text);
      onCancel = () => resolve(false);
      boxButtons([
        { label: 'やめる', onClick: () => boxClose() },
        { label: okLabel, cls: danger ? 'danger' : 'primary', onClick: () => { onCancel = null; overlay.classList.remove('is-open'); resolve(true); } },
      ]);
    });
  }

  // ---- QR（qrcode-generator を必要なときだけ読み込む） ----
  function loadQrLib() {
    if (window.qrcode) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = QR_LIB;
      s.onload = () => (window.qrcode ? resolve() : reject(new Error('QR の部品を読み込めませんでした')));
      s.onerror = () => reject(new Error('QR の部品を読み込めませんでした'));
      document.head.appendChild(s);
    });
  }
  function drawQr(text) {
    const qr = window.qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    const cell = Math.max(2, Math.floor(236 / n));
    const c = document.createElement('canvas');
    c.width = c.height = n * cell;
    c.className = 'temp-qr';
    c.setAttribute('role', 'img');
    c.setAttribute('aria-label', 'スマホで読み取る QR コード');
    const g = c.getContext('2d');
    g.fillStyle = '#fff';
    g.fillRect(0, 0, c.width, c.height);
    g.fillStyle = '#000';
    for (let r = 0; r < n; r++) for (let k = 0; k < n; k++) if (qr.isDark(r, k)) g.fillRect(k * cell, r * cell, cell, cell);
    return c;
  }

  // ===================== 一時端末：始める =====================
  async function startTemp() {
    const p = provider();
    if (!p || !p.configured()) { alertBox('使えません', 'OneDrive の設定がまだありません'); return; }
    const allowed = await S.tempAllowed();
    if (!allowed.ok) { alertBox('一時利用は使えません', allowed.reason); return; }
    const ok = await confirmBox('一時利用で入る',
      '借りた端末で、しばらくのあいだ SIDE-OPS のデータを使います。\n'
      + '1. OneDrive にログインします（スマホで承認・パスキーを選ぶと、パスワードを打たずに済みます）\n'
      + '2. 画面に QR が出るので、いつも使っているスマホで読み取って「入れる」を押します\n'
      + '3. 使うアプリを選ぶと、その分だけ読み込みます\n\n'
      + '終わるときは「終了して消す」を押してください。このブラウザの SIDE-OPS のデータ・鍵・ログインを全部消します（期限が来たときも消します）。\n'
      + '自分の端末では使わないでください。', 'ログインへ進む', false);
    if (!ok) return;
    if (await p.ensureToken({ interactive: false })) { afterTempLogin(p); return; }
    S.TEMP_INTENT();
    await p.ensureToken({ interactive: true }); // ページを離れる。戻ったら js/sync.js が afterTempLogin を呼ぶ
  }
  function alertBox(title, text) {
    boxOpen(title);
    boxText(text);
    boxButtons([{ label: 'OK', cls: 'primary', onClick: () => boxClose() }]);
  }

  // ログインできたら：クラウドの同期を確かめ、QR を出して承認を待つ
  let polling = 0;
  async function afterTempLogin(p) {
    boxOpen('スマホで承認してください');
    boxText('確認しています…');
    let req;
    try {
      const info = await S.inspect(p.createBackend());
      if (info.state === 'empty') throw new S.SyncError('このアカウントの OneDrive には、まだ SIDE-OPS の同期がありません');
      if (info.state === 'ready') throw new S.SyncError('このブラウザは、すでに同期の鍵を持っています');
      await loadQrLib();
      req = await S.createHandoffRequest();
    } catch (err) {
      bodyEl.textContent = '';
      boxText(msgOf(err, '準備に失敗しました'));
      boxButtons([{ label: '閉じる', cls: 'primary', onClick: () => boxClose() }]);
      return;
    }
    const url = new URL('handoff.html', location.href);
    url.hash = 'r=' + req.reqId + '&k=' + req.pub + '&t=' + req.createdAt;
    const check = await S.handoffCheckCode(req.pub);
    bodyEl.textContent = '';
    boxText('いつも使っているスマホのカメラで読み取り、開いた画面で「この端末を入れる」を押してください。');
    const qrEl = drawQr(url.toString());
    qrEl.dataset.url = url.toString(); // 公開鍵だけで秘密は入っていない（動作確認でも使う）
    bodyEl.appendChild(qrEl);
    const ck = boxText(check);
    ck.className = 'temp-check';
    boxText('スマホの画面にも同じ絵文字が出ます。違ったら承認しないでください。');
    const count = boxText('');
    count.className = 'temp-count';
    overlay.dataset.locked = '1';
    const stop = () => { clearInterval(polling); polling = 0; delete overlay.dataset.locked; };
    onCancel = stop;
    boxButtons([
      { label: 'やめる', onClick: () => boxClose() },
      { label: 'URL をコピー', onClick: async () => { try { await navigator.clipboard.writeText(url.toString()); errEl.textContent = 'コピーしました（スマホに送って開いても承認できます）'; } catch (err) { errEl.textContent = 'コピーできませんでした'; } } },
    ]);
    let busy = false;
    const tick = async () => {
      const left = S.HANDOFF_TTL_MS - (Date.now() - req.createdAt);
      if (left <= 0) {
        stop();
        count.textContent = '期限（5分）が切れました';
        boxButtons([{ label: '閉じる', onClick: () => boxClose() }, { label: 'QR を出し直す', cls: 'primary', onClick: () => afterTempLogin(p) }]);
        return;
      }
      count.textContent = `承認を待っています（あと ${Math.ceil(left / 60000)} 分）`;
      if (busy) return;
      busy = true;
      try {
        const got = await S.receiveHandoff(p.createBackend(), req);
        if (got && polling) { stop(); onCancel = null; await received(p, got); }
      } catch (err) {
        errEl.textContent = msgOf(err, '確認に失敗しました（続けて待ちます）');
        if (S.userFacing(err) && /期限|開けません|合いません|正しく/.test(err.message)) {
          stop();
          boxButtons([{ label: '閉じる', onClick: () => boxClose() }, { label: 'QR を出し直す', cls: 'primary', onClick: () => afterTempLogin(p) }]);
        }
      } finally {
        busy = false;
      }
    };
    clearInterval(polling);
    polling = setInterval(tick, POLL_MS);
    tick();
  }

  // 鍵を受け取ったら：ログインを覚え、使うアプリを選んでもらう
  async function received(p, got) {
    await p.persist();
    await S.connectCloud('onedrive');
    const mins = Math.max(1, Math.round((got.expiresAt - Date.now()) / 60000));
    boxOpen('入れました');
    boxText(`${got.approvedBy || 'スマホ'} が承認しました（${got.mode === 'edit' ? '編集もできる' : '見るだけ'}・あと ${fmtLeft(mins)}）。\n使うアプリを選んでください。選んだアプリの分だけ読み込みます（ランチャーとテーマは必ず読み込みます）。`);
    if (got.mode === 'view') boxText('見るだけ：この端末で変えた内容は、ほかの端末へ送られません。');
    const box = document.createElement('div');
    box.className = 'temp-apps';
    S.DB_RULES.filter((r) => r.name !== 'sideops_launcher' && r.name !== 'sideops_settings').forEach((r) => {
      const l = document.createElement('label');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.value = r.name;
      const sp = document.createElement('span');
      sp.textContent = r.label + (r.sensitive ? '（顧客データ）' : '');
      l.append(cb, sp);
      box.appendChild(l);
    });
    bodyEl.appendChild(box);
    overlay.dataset.locked = '1';
    boxButtons([{
      label: '読み込む', cls: 'primary', onClick: async () => {
        const names = Array.from(box.querySelectorAll('input:checked')).map((c) => c.value);
        await S.setTempDbs(names);
        delete overlay.dataset.locked;
        overlay.classList.remove('is-open');
        await showBanner();
        if (window.SideOpsSyncUi) window.SideOpsSyncUi.syncNow();
      },
    }]);
  }
  function fmtLeft(mins) { return mins >= 60 ? `${Math.floor(mins / 60)}時間${mins % 60 ? (mins % 60) + '分' : ''}` : `${mins}分`; }

  // ===================== 一時利用中の帯・終わり方 =====================
  let bannerTimer = 0;
  let ending = false;
  async function showBanner() {
    const t = await S.tempState();
    if (!t) { banner.hidden = true; return; }
    banner.hidden = false;
    const upd = () => {
      const left = t.expiresAt - Date.now();
      if (left <= 0) { clearInterval(bannerTimer); endTemp(true); return; }
      bannerText.textContent = `一時利用中（${t.mode === 'edit' ? '編集もできる' : '見るだけ'}）・あと ${fmtLeft(Math.ceil(left / 60000))}`;
    };
    clearInterval(bannerTimer);
    bannerTimer = setInterval(upd, 30 * 1000);
    upd();
  }
  // 終わる：編集もできる一時端末は、送れる分を送ってから消す（auto：期限が来て自動で終えるとき）
  async function endTemp(auto) {
    if (ending) return;
    const t = await S.tempState();
    if (!t) { location.replace('temp-end.html'); return; }
    if (!auto) {
      const ok = await confirmBox('終了して消す',
        (t.mode === 'edit' ? 'この端末で変えた内容をクラウドへ送ってから、' : '')
        + 'このブラウザの SIDE-OPS のデータ・鍵・ログインを全部消します。\n消したあと、Microsoft からもログアウトできます。', '終了して消す', true);
      if (!ok) return;
    }
    ending = true;
    if (t.mode === 'edit') {
      const ui = window.SideOpsSyncUi;
      if (ui && ui.stageBusy() && !auto) {
        ending = false;
        alertBox('アプリを閉じてください', '開いているアプリを閉じてから、もう一度「終了して消す」を押してください（書きかけの内容を送るため）。');
        return;
      }
      boxOpen('送っています');
      boxText('この端末で変えた内容をクラウドへ送っています…');
      overlay.dataset.locked = '1';
      try {
        await S.markTempEnded();
        const p = provider();
        if (!p || !(await p.ensureToken({ interactive: false }))) throw new S.SyncError('ログインが切れているため送れません');
        await S.syncWith(p.createBackend(), { pushOnly: true, scanAll: true });
      } catch (err) {
        bodyEl.textContent = '';
        boxText(`送れませんでした：${msgOf(err, '通信に失敗しました')}\n送らずに消すと、この端末で変えた内容は失われます。`);
        boxButtons([
          { label: 'もう一度', cls: 'primary', onClick: () => { ending = false; delete overlay.dataset.locked; endTemp(true); } },
          { label: '送らずに消す', cls: 'danger', onClick: () => location.replace('temp-end.html') },
        ]);
        return;
      }
    }
    location.replace('temp-end.html');
  }
  endBtn.addEventListener('click', () => endTemp(false));

  // ===================== ☁の画面の行 =====================
  async function refreshRow() {
    if (!rowNote || !rowActions) return;
    const t = await S.tempState();
    const st = await S.handoffState();
    rowActions.textContent = '';
    const btn = (label, cls, onClick) => {
      const b = document.createElement('button');
      b.className = 'btn' + (cls ? ' ' + cls : '');
      b.textContent = label;
      b.addEventListener('click', onClick);
      rowActions.appendChild(b);
      return b;
    };
    if (t) {
      rowNote.textContent = `この端末は一時利用中です（${t.mode === 'edit' ? '編集もできる' : '見るだけ'}・${t.approvedBy || 'スマホ'} が承認）。終わるときは「終了して消す」を押してください。`;
      btn('終了して消す', 'danger', () => endTemp(false));
      return;
    }
    if (!st.hasKeys) {
      rowNote.textContent = '借りた端末で使うときは「一時利用で入る」。いつも使っているスマホで QR を読んで承認すると、パスフレーズを打たずに入れます（終わったら全部消します）。';
      btn('一時利用で入る', 'primary', () => startTemp());
      return;
    }
    if (st.enabled) {
      rowNote.textContent = 'ON：一時端末に出る QR を、この端末のカメラで読むと承認の画面が開きます。\n※この端末は、一時端末へ渡すために鍵を「渡せる形」でも覚えています。';
      btn('OFF にする', '', async () => { await S.disableHandoff(); refreshRow(); });
    } else {
      rowNote.textContent = 'OFF：ON にすると、借りた端末（一時端末）を、この端末で QR を読むだけで入れられます。ON にするときに1回だけパスフレーズを入れます（この端末は、鍵を一時端末へ「渡せる形」でも覚えます）。';
      btn('ON にする', 'primary', () => enableFlow());
    }
  }
  function enableFlow() {
    boxOpen('スマホで承認を ON にする');
    boxText('同期のパスフレーズを入力してください（この端末で1回だけ）。');
    const inp = document.createElement('input');
    inp.type = 'password';
    inp.className = 'log-src-input temp-pass';
    inp.placeholder = 'パスフレーズ';
    inp.autocomplete = 'off';
    bodyEl.appendChild(inp);
    const go = async () => {
      errEl.textContent = '確認しています…';
      try {
        await S.enableHandoff(inp.value);
        inp.value = '';
        boxClose();
        refreshRow();
      } catch (err) {
        errEl.textContent = msgOf(err, 'ON にできませんでした');
      }
    };
    inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
    boxButtons([{ label: 'やめる', onClick: () => boxClose() }, { label: 'ON にする', cls: 'primary', onClick: go }]);
    inp.focus();
  }
  if (syncOverlay) {
    new MutationObserver(() => { if (syncOverlay.classList.contains('is-open')) refreshRow(); })
      .observe(syncOverlay, { attributes: true, attributeFilter: ['class'] });
  }

  window.SideOpsHandoff = { afterTempLogin, startTemp, endTemp };
  showBanner();
})();
