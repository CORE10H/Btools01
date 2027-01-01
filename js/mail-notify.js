/* =====================================================================
   メールの通知（Outlook.com）と定型文変換（2026-11-29）
   設計：docs/core/claude_ダッシュボードパネル群_仕様書.md「メールの通知」

   - Outlook.com の受信箱の新着を、Microsoft Graph で数分おきに確かめ、LOGパネルに流す
     （SIDE-OPSの画面を開いている間だけ。裏に回っている間は止める）
   - 取ってくるのは 差出人・件名・受信日時・本文の冒頭（bodyPreview、255文字まで）だけ。メール本体は取らない・保存しない
   - ログインは OneDrive 同期と同じ Microsoft のアプリ登録を使うが、**同期とは別のログイン・別のトークン**
     （同期の権限にメールを読む権限を混ぜない。メールの通知だけを止められるように）。求める権限は Mail.Read と offline_access だけ
     （読むだけ。消す・送るはできない）
   - Microsoft の決まりで、ブラウザのアプリの更新用トークンは24時間で切れる。切れたら設定の「Outlookにログイン」を押し直す
   - 定型文変換：件名（と本文の冒頭）を「型」に当てて、決まった文に置き換えて通知する。ルールは sideops_settings の
     mailRules（同期する）。名前など {〇〇} で受けた部分は、通知の文に書いたときだけ差し込む
   - スキの記録：ルールに「スキとして記録」を付けると、本文の冒頭から {名前}・{記事} を取り出して受け渡し箱（localStorage）に貯め、
     RECON を開いたときに渡す（RECON が受け取ったと返したら箱から消す）

   フールプルーフ：
     1) 初めて有効にしたときは、それより前のメールを知らせない（溜まった未読を一度に流さない）
     2) 同じメールは id で1回だけ（受信日時が同じでも、知らせた id を覚えておく）
     3) ルールの型は保存前に確かめる（{ } の閉じ忘れ・名前の長さ・数）。正規表現は使わせず、中で安全に変換する
     4) 差し込む文字は40文字まで・すべて textContent で表示（HTMLは実行されない）
     5) 設定の「金額を伏せる」が入っていると、差し込んだ部分と、ルールに当たらないメールの件名を伏せる
     6) 通信の失敗では表示を壊さない。ログイン切れは1日1回だけLOGで知らせる
   ===================================================================== */
(() => {
  'use strict';

  const CLIENT_ID = '2614141e-d905-4b0d-8a43-748e14b1fd27'; // OneDrive同期と同じアプリ登録（秘密ではない）
  // openid・email・profile：どのアカウントでログインしたか（メールアドレス）を画面に出すためだけに求める（2026-12-10）
  const SCOPE = 'openid email profile https://graph.microsoft.com/Mail.Read offline_access';
  const PENDING_KEY = 'sideops_mail_pending';   // sessionStorage：ログインに出た要求（js/sync-onedrive.js もこの名前を見て、触らない）
  const STATE_KEY = 'sideops_mail_state';       // localStorage：有効・間隔・どこまで知らせたか（端末ごと）
  const INBOX_KEY = 'sideops_like_inbox';       // localStorage：RECONへ渡すスキの記録の受け渡し箱（端末ごと）
  const SECRET_NAME = 'outlook-mail-refresh';
  const SETTINGS_DB = 'sideops_settings';
  const RULES_KEY = 'mailRules';
  const SEEN_MAX = 300;
  const INBOX_MAX = 3000;
  const FETCH_TOP = 50;
  const CAPTURE_MAX = 200;  // { } で受けた文字をとっておく長さ（記事名は長い。40文字で切ると、章の違う記事が同じ名前になる。2027-01-02）
  const FILL_MAX = 40;      // 通知の文に差し込む長さ
  const MISS_DAYS = 30;     // 読み取れなかったスキのメールを数える日数
  const MISS_MAX = 500;
  const LIKE_BODY_OLD = '{名前}さんが「{記事}」にスキしました！'; // 2027-01-02 までの既定（本物のメールと違っていた）
  const RATE_SUBJECT = '記事が高評価されました！';
  const RATE_BODY = '{名前}さんが高評価しました。'; // 高評価（有料記事向け。スキとは別）。記事名は recordOf が次の行から取り出す（2027-01-02）
  const LIKE_BODY = '{名前}さんがスキしました！ 作品が読者に届いています！ {記事}';
  const RULES_MAX = 100;
  const INTERVALS = [3, 5, 10, 15];
  const DEFAULT_INTERVAL = 5;
  const RECON_SRC = 'apps/recon.html';

  const isLocal = location.hostname === 'localhost' || location.hostname === '127.0.0.1';
  const hook = isLocal && window.__SIDEOPS_MAIL_TEST__ ? window.__SIDEOPS_MAIL_TEST__ : null;
  const clientId = hook ? String(hook.clientId) : CLIENT_ID;
  const AUTH = hook ? String(hook.authBase).replace(/\/+$/, '') + '/consumers/oauth2/v2.0' : 'https://login.microsoftonline.com/consumers/oauth2/v2.0';
  const GRAPH = hook ? String(hook.graphBase).replace(/\/+$/, '') : 'https://graph.microsoft.com';

  const $ = (id) => document.getElementById(id);
  const host = () => window.SideOpsHost || null;
  function ymd(ms) { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function nfkc(s) { return String(s == null ? '' : s).normalize('NFKC'); }

  /* ===================== 状態（端末ごと） ===================== */
  function loadState() {
    let s = null;
    try { s = JSON.parse(localStorage.getItem(STATE_KEY) || 'null'); } catch (e) { s = null; }
    s = s && typeof s === 'object' ? s : {};
    return {
      enabled: s.enabled === true,
      intervalMin: INTERVALS.includes(s.intervalMin) ? s.intervalMin : DEFAULT_INTERVAL,
      lastAt: typeof s.lastAt === 'string' && !isNaN(Date.parse(s.lastAt)) ? s.lastAt : '',
      seen: Array.isArray(s.seen) ? s.seen.filter((x) => typeof x === 'string').slice(-SEEN_MAX) : [],
      lastCheckAt: Number(s.lastCheckAt) || 0,
      lastError: typeof s.lastError === 'string' ? s.lastError.slice(0, 200) : '',
      likeMiss: Array.isArray(s.likeMiss) ? s.likeMiss.filter((x) => Number.isFinite(x)).slice(-MISS_MAX) : [], // 記事名を読み取れなかったスキのメールの受信時刻
      account: typeof s.account === 'string' ? s.account.slice(0, 200) : '', // ログイン中のアカウントのメールアドレス（表示用・端末ごと）
    };
  }
  let state = loadState();
  function saveState() { try { localStorage.setItem(STATE_KEY, JSON.stringify(state)); } catch (e) { /* 容量不足などは次回に */ } }

  /* ===================== ログイン（OAuth 2.0 認可コード＋PKCE。js/sync-onedrive.js と同じ手順） ===================== */
  class MailError extends Error { constructor(m, code) { super(m); this.code = code || 'error'; } }
  let access = null;
  let refresh = null;
  function redirectUri() { return location.origin + location.pathname.replace(/index\.html$/, ''); }
  function b64url(bytes) { let s = ''; bytes.forEach((b) => { s += String.fromCharCode(b); }); return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
  function randomUrlSafe(n) { return b64url(crypto.getRandomValues(new Uint8Array(n))); }
  async function persistRefresh() {
    const S = window.SideOpsSync;
    if (!refresh || !S || !S.saveSecret) return false;
    try { return await S.saveSecret(SECRET_NAME, JSON.stringify(refresh)); } catch (e) { return false; }
  }
  async function restoreRefresh() {
    const S = window.SideOpsSync;
    if (refresh || !S || !S.loadSecret) return;
    try {
      const raw = await S.loadSecret(SECRET_NAME);
      const r = raw ? JSON.parse(raw) : null;
      if (r && typeof r.value === 'string' && Number.isFinite(r.expiresAt) && Date.now() < r.expiresAt) refresh = r;
    } catch (e) { /* 読めなければログインし直す */ }
  }
  async function forgetRefresh() {
    const S = window.SideOpsSync;
    if (S && S.deleteSecret) { try { await S.deleteSecret(SECRET_NAME); } catch (e) { /* 次のログインで上書き */ } }
  }
  async function tokenRequest(params) {
    let res;
    try {
      res = await fetch(AUTH + '/token', { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(params).toString() });
    } catch (e) { throw new MailError('Microsoftにつながりません', 'network'); }
    let j = null;
    try { j = await res.json(); } catch (e) { j = null; }
    if (!res.ok || !j || !j.access_token) {
      const e = j && j.error;
      if (['invalid_grant', 'interaction_required', 'consent_required', 'login_required'].includes(e)) throw new MailError('Outlookのログインが切れました', 'login');
      throw new MailError(`Microsoftのログインでエラーが起きました（${e || res.status}）`, 'http');
    }
    return j;
  }
  // id_token（JWT）の中身から、アカウントのメールアドレスだけを取り出す（署名は確かめない：表示に使うだけで、権限の判断には使わない）
  function accountFromIdToken(t) {
    try {
      const part = String(t || '').split('.')[1];
      if (!part) return '';
      const json = decodeURIComponent(escape(atob(part.replace(/-/g, '+').replace(/_/g, '/').padEnd(Math.ceil(part.length / 4) * 4, '='))));
      const p = JSON.parse(json);
      const v = p.preferred_username || p.email || '';
      return typeof v === 'string' ? v.slice(0, 200) : '';
    } catch (e) { return ''; }
  }
  function takeTokens(j, keepExpiry) {
    const acc = accountFromIdToken(j.id_token);
    if (acc && acc !== state.account) { state.account = acc; saveState(); }
    const now = Date.now();
    access = { value: j.access_token, expiresAt: now + (Number(j.expires_in) || 3600) * 1000 };
    if (j.refresh_token) {
      const life = Number(j.refresh_token_expires_in) > 0 ? Number(j.refresh_token_expires_in) * 1000 : 24 * 3600 * 1000;
      const expiresAt = keepExpiry && refresh ? Math.min(refresh.expiresAt, now + life) : now + life;
      refresh = { value: j.refresh_token, expiresAt: expiresAt - 5 * 60 * 1000 };
    }
  }
  async function startLogin() {
    const verifier = randomUrlSafe(32);
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    const st = randomUrlSafe(16);
    sessionStorage.setItem(PENDING_KEY, JSON.stringify({ state: st, verifier, at: Date.now(), redirectUri: redirectUri() }));
    const u = new URL(AUTH + '/authorize');
    u.searchParams.set('client_id', clientId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', redirectUri());
    u.searchParams.set('response_mode', 'fragment');
    u.searchParams.set('scope', SCOPE);
    u.searchParams.set('state', st);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    // 毎回アカウントを選ぶ画面を出す（ブラウザでサインイン済みの別のアカウント＝OneDrive同期のものなど が黙って使われないように。2026-12-10）
    u.searchParams.set('prompt', 'select_account');
    location.assign(u.toString());
  }
  // ログインから戻ったとき（自分の要求の state と一致したときだけ受け取る。違えば OneDrive 側に任せる）
  const redirectResult = (async () => {
    const h = location.hash || '';
    if (!/[#&](code|error)=/.test(h)) return null;
    const p = new URLSearchParams(h.slice(1));
    let pending = null;
    try { pending = JSON.parse(sessionStorage.getItem(PENDING_KEY) || 'null'); } catch (e) { pending = null; }
    if (!pending || pending.state !== p.get('state')) return null;
    sessionStorage.removeItem(PENDING_KEY);
    try { history.replaceState(history.state, '', location.pathname + location.search); } catch (e) { /* 消せなくても続ける */ }
    if (Date.now() - pending.at > 10 * 60 * 1000) return { error: 'ログインの確認に失敗しました（時間がたちすぎました）' };
    if (p.get('error')) return { error: p.get('error') === 'access_denied' ? 'ログインを中止しました' : `ログインに失敗しました（${p.get('error')}）` };
    try {
      const j = await tokenRequest({ client_id: clientId, grant_type: 'authorization_code', code: p.get('code'), redirect_uri: pending.redirectUri, code_verifier: pending.verifier, scope: SCOPE });
      takeTokens(j, false);
      await persistRefresh();
      return { ok: true };
    } catch (e) { return { error: e.message || 'ログインに失敗しました' }; }
  })();
  async function ensureToken() {
    await redirectResult;
    if (access && Date.now() < access.expiresAt - 60 * 1000) return true;
    await restoreRefresh();
    if (refresh && Date.now() < refresh.expiresAt) {
      try {
        const j = await tokenRequest({ client_id: clientId, grant_type: 'refresh_token', refresh_token: refresh.value, scope: SCOPE });
        takeTokens(j, true);
        await persistRefresh();
        return true;
      } catch (e) {
        if (e.code === 'login') { refresh = null; await forgetRefresh(); return false; }
        throw e;
      }
    }
    return false;
  }
  async function loginStatus() {
    await redirectResult;
    if (access && Date.now() < access.expiresAt - 60 * 1000) return 'ready';
    await restoreRefresh();
    return refresh && Date.now() < refresh.expiresAt ? 'ready' : 'login';
  }
  async function signOut() { access = null; refresh = null; state.account = ''; saveState(); await forgetRefresh(); }

  /* ===================== 定型文変換のルール ===================== */
  // rule：{ id, on, name（通知の頭に付ける名前）, from（差出人に含まれる文字）, subject（件名の型）, body（本文の冒頭の型）,
  //         text（通知の文）, action（'notify'｜'hide'）, group（続いたらまとめる）, record（''｜'like'） }
  function defaultRules() {
    const r = (id, subject, text, extra) => ({ id, on: true, name: 'note', from: 'note.com', subject, body: '', text, action: 'notify', group: false, record: '', ...extra });
    return {
      unmatched: 'notify',
      senderMode: 'all',      // 通知するメール：'all'＝すべて／'list'＝指定した送り主だけ（2026-12-15）
      senders: ['note.com'],  // 指定した送り主（ドメイン or メールアドレス）
      rules: [
        r('d1', RATE_SUBJECT, '記事が高評価されました', { body: RATE_BODY, record: 'rate' }),
        r('d2', '{名前}さんからメッセージが届きました', 'メッセージが届きました', { flash: true, mascot: 'default' }),
        r('d3', '{名前}さんにスキされました！', '記事にスキがつきました', { body: LIKE_BODY, group: true, record: 'like' }),
        r('d4', '{名前}さんにフォローされました！', 'フォローされました', { group: true }),
        r('d5', '記事が購入されました！', '記事が売れました', { flash: true, mascot: 'default', happy: true }),
        r('d6', 'フォローされました！', 'フォローされました', { group: true }),
        r('d7', 'メンバーシップに参加者が増えました！', 'メンバーシップの参加者が増えました'),
      ],
    };
  }
  const PLACE_RE = /\{([^{}]*)\}/g;
  // 型を確かめる。正しければ { ok: true, names }、だめなら { ok: false, msg }
  function checkPattern(pat) {
    const s = String(pat || '');
    if (s.length > 200) return { ok: false, msg: '200文字までにしてください' };
    const stripped = s.replace(PLACE_RE, '');
    if (/[{}]/.test(stripped)) return { ok: false, msg: '{ と } の組が合っていません' };
    const names = [];
    let m;
    PLACE_RE.lastIndex = 0;
    while ((m = PLACE_RE.exec(s))) {
      const n = m[1].trim();
      if (!n || n.length > 10) return { ok: false, msg: '{ } の中の名前は1〜10文字にしてください' };
      names.push(n);
    }
    if (names.length > 6) return { ok: false, msg: '{ } は6つまでにしてください' };
    if (/\}\s*\{/.test(s)) return { ok: false, msg: '{ } と { } の間には文字をはさんでください（どこで分けるか決められないため）' };
    return { ok: true, names };
  }
  // 本文の型の最後が { } のときは、その行の終わりまで（リンクのURLや見出し画像の手前まで）を受ける
  const TAIL_SRC = '(?:\\[?見出し画像\\]?(?:[(<]https?:\\S*)?\\s*)*([^\\r\\n]+?)(?=\\s*(?:[\\r\\n]|\\]?[(<]https?:|\\[?見出し画像|$))';
  // 型 → 正規表現（文字はすべてエスケープ。{名前} は (.+?)。比べる前に両方NFKCにそろえる）
  const compiled = new Map();
  function compile(pat, anchored) {
    const key = (anchored ? 'a:' : 'u:') + pat;
    if (compiled.has(key)) return compiled.get(key);
    const chk = checkPattern(pat);
    if (!chk.ok) { compiled.set(key, null); return null; }
    const parts = nfkc(pat).split(/\{[^{}]*\}/);
    const esc = parts.map((x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s*'));
    const tail = !anchored && esc.length > 1 && esc[esc.length - 1] === '';
    const src = tail ? esc.slice(0, -1).join('(.+?)') + TAIL_SRC : esc.join('(.+?)');
    const re = { re: new RegExp(anchored ? `^\\s*${src}\\s*$` : src), names: chk.names };
    compiled.set(key, re);
    return re;
  }
  function matchPattern(pat, text, anchored) {
    if (!pat) return {};
    const c = compile(pat, anchored);
    if (!c) return null;
    const m = c.re.exec(nfkc(text).slice(0, 600));
    if (!m) return null;
    const out = {};
    c.names.forEach((n, i) => { out[n] = String(m[i + 1] || '').trim().slice(0, CAPTURE_MAX); });
    return out;
  }
  function fill(template, caps, masked) {
    return String(template || '').replace(PLACE_RE, (all, n) => {
      const k = n.trim();
      if (!Object.prototype.hasOwnProperty.call(caps, k)) return all;
      return masked ? '•••' : caps[k].slice(0, FILL_MAX);
    });
  }
  function sanitizeRule(x, i) {
    if (!x || typeof x !== 'object') return null;
    const str = (v, n) => (typeof v === 'string' ? v.slice(0, n) : '');
    // 保存済みのルールが前の既定のままなら、本物のメールに合う型へ差し替える（自分で直した型はさわらない）
    let body = x.record === 'like' && x.body === LIKE_BODY_OLD ? LIKE_BODY : str(x.body, 200);
    let record = ['like', 'rate'].includes(x.record) ? x.record : '';
    if (x.id === 'd1' && x.subject === RATE_SUBJECT && !body && !record) { body = RATE_BODY; record = 'rate'; } // 前の既定のままの高評価のルールは、記録するようにする
    return {
      id: typeof x.id === 'string' && x.id ? x.id.slice(0, 40) : 'r' + i + '_' + Date.now().toString(36),
      on: x.on !== false, name: str(x.name, 20), from: str(x.from, 100), subject: str(x.subject, 200), body,
      text: str(x.text, 120), action: x.action === 'hide' ? 'hide' : 'notify', group: x.group === true, record,
      flash: x.flash === true, // 届いたらINTELパネルを点滅させる（2026-12-13）
      // 通知のキャラクター（js/mascot.js。2026-12-29）：''＝出さない・'default'＝イルカ・'random'＝おまかせ・'cat:名前'＝そのカテゴリからランダム・それ以外＝足したキャラクターの id（固定）
      mascot: typeof x.mascot === 'string' && /^([a-z0-9]{1,40}|cat:[^\r\n]{1,12})$/.test(x.mascot) ? x.mascot : '', happy: x.happy === true,
    };
  }
  // ---- 通知する送り主（2026-12-15。ユーザー：「ドメインを指定して通知させる方法も欲しい」） ----
  // 「example.com」＝そのドメイン（とサブドメイン：mail.example.com）からのメール、「taro@example.com」＝そのアドレスだけ。大文字小文字は区別しない
  const SENDERS_MAX = 100;
  const RE_SENDER_DOMAIN = /^(?=.{3,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  const RE_SENDER_ADDR = /^[^\s@]{1,64}@([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
  // 入力を正規化して確かめる。だめなら null（@ から始まるドメイン・前後の空白・大文字を受け付ける）
  function normSender(v) {
    const s = nfkc(v).trim().toLowerCase().replace(/^@/, '');
    if (!s) return null;
    return RE_SENDER_ADDR.test(s) || RE_SENDER_DOMAIN.test(s) ? s : null;
  }
  function senderMatches(entry, addr) {
    const a = String(addr || '').trim().toLowerCase();
    if (!a.includes('@')) return false;
    if (entry.includes('@')) return a === entry;
    const dom = a.slice(a.lastIndexOf('@') + 1);
    return dom === entry || dom.endsWith('.' + entry);
  }
  function senderAllowed(cfg, mail) {
    if (cfg.senderMode !== 'list') return true;
    return (cfg.senders || []).some((e) => senderMatches(e, mail.fromAddr));
  }
  function sanitizeRules(v) {
    if (!v || typeof v !== 'object' || !Array.isArray(v.rules)) return null;
    const senders = Array.isArray(v.senders) ? Array.from(new Set(v.senders.map(normSender).filter(Boolean))).slice(0, SENDERS_MAX) : ['note.com'];
    return { unmatched: v.unmatched === 'hide' ? 'hide' : 'notify', senderMode: v.senderMode === 'list' ? 'list' : 'all', senders, rules: v.rules.slice(0, RULES_MAX).map(sanitizeRule).filter(Boolean) };
  }
  // メール1通に当てる。戻り値 { rule, caps, likeCaps } または null（どれにも当たらない）
  function applyRules(cfg, mail) {
    for (const rule of cfg.rules) {
      if (!rule.on) continue;
      if (rule.from && !(`${mail.fromAddr} ${mail.fromName}`.toLowerCase().includes(rule.from.toLowerCase()))) continue;
      const caps = matchPattern(rule.subject, mail.subject, true);
      if (!caps) continue;
      const bodyCaps = rule.body ? matchPattern(rule.body, mail.preview, false) : null;
      if (rule.body && !bodyCaps && !rule.record) continue; // 本文の型があるルールは、本文にも当たったときだけ（記録用のルールは件名だけでも通知する）
      return { rule, caps: { ...(bodyCaps || {}), ...caps }, bodyHit: !!bodyCaps };
    }
    return null;
  }
  // スキのメールから { name, title } を取り出す。読み取れなければ null（間違った記事名で記録するより、読み取れなかった数に入れる）
  function likeOf(hit, mail) {
    if (!hit || hit.rule.record !== 'like' || !hit.bodyHit || !hit.caps['名前'] || !hit.caps['記事']) return null;
    let title = hit.caps['記事'];
    if (title.startsWith('[') && !title.includes(']')) title = title.slice(1).trim(); // [記事名](URL) の形
    const text = nfkc(mail.preview).trim();
    if (!/[\r\n]/.test(text)) { // 改行がつぶれて届いたとき：記事名の後ろの「クリエイター名 クリエイター名 スキ12」を落とす
      title = title.replace(/\s+(\S.*?)\s+\1\s*スキ\s*[\d,]+.*$/, '');
      if (/\{記事\}\s*$/.test(hit.rule.body) && text.endsWith(title)) return null; // どこまでが記事名か決められない
    }
    if (!title || /^https?:/.test(title) || /^スキ\s*[\d,]+$/.test(title) || title.includes('スキしてくれた人')) return null;
    return { name: hit.caps['名前'], title };
  }
  // 高評価のメールから { name, title } を取り出す。本文は「○○さんが高評価しました。／○○／記事名／クリエイター名／配信停止…」（2027-01-02 に本物で確認）
  function rateOf(hit, mail) {
    if (!hit || hit.rule.record !== 'rate' || !hit.bodyHit || !hit.caps['名前']) return null;
    const name = hit.caps['名前'];
    const lines = nfkc(mail.preview).split(/\r?\n|\r/).map((x) => x.trim()).filter(Boolean);
    const at = lines.findIndex((x) => x.includes('高評価しました'));
    if (at < 0) return null;
    const rest = lines.slice(at + 1)
      .map((x) => x.replace(/\]?\s*[(<]https?:.*$/, '').replace(/^\[(?=[^\]]*$)/, '').trim())
      .filter((x) => x && !/^https?:/.test(x) && !/^\[?見出し画像\]?$/.test(x));
    if (rest.length > 1 && rest[0] === name) rest.shift(); // 付けた人の名前がもう一度出る
    const title = rest[0] || '';
    if (!title || /^(配信停止|ヘルプ)/.test(title)) return null;
    return { name, title: title.slice(0, CAPTURE_MAX) };
  }
  // 記録するもの：{ kind: 'like'｜'rate', name, title } または null
  function recordOf(hit, mail) {
    const r = likeOf(hit, mail) || rateOf(hit, mail);
    return r ? { kind: hit.rule.record, ...r } : null;
  }
  const RECORD_LABEL = { like: 'スキ', rate: '高評価' };
  // 通知に変える。戻り値は SideOpsHost.log に渡す形（null＝通知しない）
  function toLogEntry(cfg, mail) {
    if (!senderAllowed(cfg, mail)) return null; // 「指定した送り主だけ」で、一覧にない送り主
    const hit = applyRules(cfg, mail);
    const id = 'mail:' + mail.id.slice(0, 200);
    if (!hit) {
      if (cfg.unmatched === 'hide') return null;
      const who = (mail.fromName || mail.fromAddr || '差出人不明').slice(0, 30);
      return { id, source: 'mail', title: `✉ ${who}：${mail.subject.slice(0, 80) || '（件名なし）'}`, maskTitle: '✉ メールが届きました' };
    }
    if (hit.rule.action === 'hide') return null;
    const head = hit.rule.name ? `${hit.rule.name}：` : '✉ ';
    const text = fill(hit.rule.text || mail.subject, hit.caps, false);
    const masked = fill(hit.rule.text || '', hit.caps, true) || 'メールが届きました';
    const entry = { id, source: 'mail', title: head + text, maskTitle: head + masked };
    if (hit.rule.group) {
      entry.group = 'mail:' + head + (hit.rule.text || '');
      entry.groupTitle = (n) => `${head}${hit.rule.text.replace(PLACE_RE, "")}（${n}件）`;
      entry.groupMaskTitle = entry.groupTitle; // まとめた行には名前を出さない
    }
    return { entry, hit };
  }

  // ---- 通知のキャラクター（2026-12-29） ----
  // 吹き出しの文：通知の文と同じ（「知らせない」ルールでも、キャラクターだけ出すことはできる）
  function mascotText(hit) {
    return { text: fill(hit.rule.text, hit.caps, false) || 'メールが届きました', maskText: fill(hit.rule.text, hit.caps, true) || 'メールが届きました' };
  }
  // 1回の確認で何通あっても、出てくるのは1回。同じルールなら「（3件）」（名前は出さない）、違うルールが混ざれば「ほか2件」
  function showMascot(shows) {
    const M = window.SideOpsMascot;
    if (!M || !shows.length) return;
    const a = shows.find((s) => s.rule.happy) || shows[0];
    const same = shows.every((s) => s.rule.id === a.rule.id);
    const plain = a.rule.text.replace(PLACE_RE, '') || 'メールが届きました';
    const tail = same ? `（${shows.length}件）` : ` ほか${shows.length - 1}件`;
    M.show({ char: a.rule.mascot, happy: a.rule.happy, text: shows.length > 1 ? (same ? plain : a.text) + tail : a.text, maskText: shows.length > 1 ? (same ? plain : a.maskText) + tail : a.maskText });
  }

  let rulesCfg = defaultRules();
  function settingsDb() {
    return new Promise((resolve, reject) => {
      const q = indexedDB.open(SETTINGS_DB);
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
      q.onupgradeneeded = (e) => { // 本体（js/main.js）より先に開いた場合だけ。本体と同じ形で作る
        const d = e.target.result;
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'key' });
      };
    });
  }
  async function loadRules() {
    try {
      const d = await settingsDb();
      const rec = await new Promise((res, rej) => { const g = d.transaction('settings').objectStore('settings').get(RULES_KEY); g.onsuccess = () => res(g.result); g.onerror = () => rej(g.error); });
      d.close();
      const r = rec ? sanitizeRules(rec.rules) : null;
      rulesCfg = r || defaultRules();
    } catch (e) { rulesCfg = defaultRules(); }
  }
  async function saveRules() {
    try {
      const d = await settingsDb();
      await new Promise((res, rej) => { const t = d.transaction('settings', 'readwrite'); t.objectStore('settings').put({ key: RULES_KEY, rules: rulesCfg, updatedAt: Date.now() }); t.oncomplete = res; t.onerror = () => rej(t.error); });
      d.close();
      return true;
    } catch (e) { console.error('定型文変換のルールを保存できませんでした', e); return false; }
  }

  /* ===================== スキの記録の受け渡し箱（RECONへ） ===================== */
  function loadInbox() {
    try { const a = JSON.parse(localStorage.getItem(INBOX_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (e) { return []; }
  }
  function saveInbox(a) { try { localStorage.setItem(INBOX_KEY, JSON.stringify(a.slice(-INBOX_MAX))); return true; } catch (e) { return false; /* 容量不足 */ } }
  function addToInbox(item) {
    const a = loadInbox();
    if (a.some((x) => x.id === item.id)) return;
    a.push(item);
    saveInbox(a);
    offerInbox();
  }
  // RECON が開いていれば渡す
  function offerInbox() {
    const H = host();
    const a = loadInbox();
    if (!H) return;
    const from = Date.now() - MISS_DAYS * 86400000;
    // status：ファンのタブに「止まっていないか・読み取れなかった数」を出すため（この端末の分。名前や件名は入れない）
    const status = { enabled: state.enabled, loginLost: state.lastError === 'login', lastCheckAt: state.lastCheckAt, missed: state.likeMiss.filter((t) => t >= from).length, missDays: MISS_DAYS };
    const rate = (x) => x.kind === 'rate';
    H.postToStage({ type: 'sideops:inbox', version: 1, kind: 'likes', items: a.filter((x) => !rate(x)).slice(0, 500), status });
    H.postToStage({ type: 'sideops:inbox', version: 1, kind: 'rates', items: a.filter(rate).slice(0, 500) }); // 高評価は別に送る（古い画面のRECONがスキと取り違えないように）
  }
  window.addEventListener('message', (e) => {
    const H = host();
    if (!H || H.stageSrcOf(e.source) !== RECON_SRC) return;
    const m = e.data;
    if (!m || m.version !== 1 || !['likes', 'rates'].includes(m.kind)) return;
    if (m.type === 'sideops:inbox-request') offerInbox();
    if (m.type === 'sideops:inbox-ack' && Array.isArray(m.ids)) {
      const done = new Set(m.ids.filter((x) => typeof x === 'string'));
      const rest = loadInbox().filter((x) => !done.has(x.id));
      saveInbox(rest);
      if (rest.length) offerInbox();
    }
  });

  /* ===================== 新着を確かめる ===================== */
  let checking = false;
  let timer = null;
  async function graphGet(url) {
    const res = await fetch(url, { headers: { Authorization: 'Bearer ' + access.value } });
    if (res.status === 401) { access = null; throw new MailError('Outlookのログインが切れました', 'login'); }
    if (!res.ok) throw new MailError(`メールを確かめられませんでした（${res.status}）`, 'http');
    return res.json();
  }
  // ログイン切れ：1日1回だけLOGで知らせる（有効にしているときだけ）
  function notifyLoginLost() {
    const H = host();
    if (H && state.enabled) H.log({ id: `mail-login-${ymd(Date.now())}`, title: '✉ Outlookのログインが切れました（メールの通知が止まっています。設定の「ログインし直す」から）' });
  }
  async function checkNow(manual) {
    if (checking) return;
    checking = true;
    try {
      const ok = await ensureToken();
      if (!ok) {
        state.lastError = 'login';
        saveState();
        notifyLoginLost();
        if (manual) say('Outlookのログインが切れています。「ログインし直す」を押してください', 'is-error');
        return;
      }
      // 初めて：これより前のメールは知らせない
      if (!state.lastAt) {
        state.lastAt = new Date().toISOString();
        state.seen = [];
        saveState();
        const H = host();
        if (H) H.log({ id: `mail-start-${Date.now()}`, title: '✉ メールの通知を始めました（これより前に届いたメールは知らせません）' });
      }
      const filter = encodeURIComponent(`receivedDateTime ge ${state.lastAt}`);
      const url = `${GRAPH}/v1.0/me/mailFolders/inbox/messages?$select=id,subject,from,receivedDateTime,bodyPreview&$filter=${filter}&$orderby=receivedDateTime asc&$top=${FETCH_TOP}`;
      const j = await graphGet(url);
      const list = Array.isArray(j && j.value) ? j.value : [];
      const seen = new Set(state.seen);
      const H = host();
      let latest = state.lastAt;
      let fresh = 0;
      let wantFlash = false;
      const shows = []; // キャラクターで知らせるメール
      for (const raw of list) {
        if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
        const mail = {
          id: raw.id,
          subject: typeof raw.subject === 'string' ? raw.subject.slice(0, 300) : '',
          preview: typeof raw.bodyPreview === 'string' ? raw.bodyPreview.slice(0, 600) : '',
          fromName: raw.from && raw.from.emailAddress && typeof raw.from.emailAddress.name === 'string' ? raw.from.emailAddress.name.slice(0, 100) : '',
          fromAddr: raw.from && raw.from.emailAddress && typeof raw.from.emailAddress.address === 'string' ? raw.from.emailAddress.address.slice(0, 200) : '',
          at: typeof raw.receivedDateTime === 'string' && !isNaN(Date.parse(raw.receivedDateTime)) ? raw.receivedDateTime : new Date().toISOString(),
        };
        seen.add(mail.id);
        fresh++;
        state.seen.push(mail.id);
        if (Date.parse(mail.at) > Date.parse(latest)) latest = mail.at;
        const res = toLogEntry(rulesCfg, mail);
        if (res && H) H.log(res.entry || res);
        const fh = senderAllowed(rulesCfg, mail) ? applyRules(rulesCfg, mail) : null; // 「知らせない」ルールでも、点滅だけさせることはできる（一覧にない送り主は光らせない）
        if (fh && fh.rule.flash) wantFlash = true;
        if (fh && fh.rule.mascot) shows.push({ rule: fh.rule, ...mascotText(fh) });
        // スキ・高評価の記録：「知らせない」ルールでも記録はする（通知と記録は別）
        if (fh && fh.rule.record) {
          const rec = recordOf(fh, mail);
          if (rec) addToInbox({ id: 'mail:' + mail.id.slice(0, 200), at: mail.at, kind: rec.kind, name: rec.name, title: rec.title });
          else state.likeMiss.push(Date.parse(mail.at));
        }
      }
      if (wantFlash && H && H.flashIntel) H.flashIntel();
      showMascot(shows);
      state.seen = state.seen.slice(-SEEN_MAX);
      state.likeMiss = state.likeMiss.slice(-MISS_MAX);
      state.lastAt = latest;
      state.lastCheckAt = Date.now();
      state.lastError = '';
      saveState();
      if (manual) say(fresh ? `確かめました（新しいメール ${fresh} 通）` : '確かめました（新しいメールはありません）', 'is-ok');
    } catch (e) {
      state.lastError = e.code === 'login' ? 'login' : (e.message || 'error');
      saveState();
      if (e.code === 'login') notifyLoginLost();
      if (manual) say(e.message || 'メールを確かめられませんでした', 'is-error');
    } finally {
      checking = false;
      offerInbox(); // RECON を開いていれば、受け取りの状況も新しくする
      renderStatus();
    }
  }
  // 確認用（2026-12-10）：ログイン中のアカウントの受信箱の最新5通と、いつより後を知らせるかを見せる。
  // 「新着はありません」なのに届いているとき、①有効にする前のメールか ②別のアカウントか ③受信箱以外か を見分けるため。通知はしない・何も覚えない
  function fmtAt(iso) { const t = Date.parse(iso); return Number.isFinite(t) ? new Date(t).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '?'; }
  async function peekInbox() {
    const out = $('mailPeek');
    if (!out) return;
    out.textContent = '受信箱を見ています…';
    try {
      if (!(await ensureToken())) { out.textContent = 'Outlookにログインしていません（「ログインし直す」を押してください）'; return; }
      const j = await graphGet(`${GRAPH}/v1.0/me/mailFolders/inbox/messages?$select=subject,from,receivedDateTime&$orderby=receivedDateTime desc&$top=5`);
      const list = Array.isArray(j && j.value) ? j.value : [];
      const since = state.lastAt ? Date.parse(state.lastAt) : 0;
      out.textContent = '';
      const line = (t) => out.append(el('div', '', t));
      line(state.lastAt ? `知らせるのは ${fmtAt(state.lastAt)} より後に届いたメールです` : 'まだ「新着を確かめる」を入れていません（入れた時刻より後のメールから知らせます）');
      if (rulesCfg.senderMode === 'list') line(`「指定した送り主だけ」にしています（${rulesCfg.senders.length}件）`);
      line(`${state.account || 'ログイン中のアカウント'} の受信箱（新しい順・5通）：`);
      if (!list.length) line('　（受信箱にメールがありません。noteのメールが届くアカウントでログインしているか確かめてください）');
      list.forEach((m) => {
        const addr = m.from && m.from.emailAddress && typeof m.from.emailAddress.address === 'string' ? m.from.emailAddress.address : '';
        const who = m.from && m.from.emailAddress ? String(m.from.emailAddress.name || addr || '').slice(0, 24) : '';
        const subj = typeof m.subject === 'string' ? m.subject.slice(0, 30) : '';
        const shown = host() && host().isMasked() ? '（伏せています）' : `${who}：${subj}`;
        const marks = [];
        if (since && Date.parse(m.receivedDateTime) <= since) marks.push('有効にする前・知らせない');
        if (rulesCfg.senderMode === 'list' && !senderAllowed(rulesCfg, { fromAddr: addr })) marks.push('一覧にない送り主・知らせない');
        const row = el('div', 'mail-peek-row');
        row.append(el('span', '', `・${fmtAt(m.receivedDateTime)}　${shown}${marks.length ? '　［' + marks.join('／') + '］' : ''}`));
        const dom = addr.includes('@') ? addr.slice(addr.lastIndexOf('@') + 1).toLowerCase() : '';
        if (dom && !(rulesCfg.senders || []).some((e) => senderMatches(e, addr))) {
          const add = el('button', 'mail-mini', `＋ ${dom} を送り主に追加`);
          add.type = 'button';
          add.addEventListener('click', () => { addSender(dom); add.disabled = true; add.textContent = `${dom} を追加しました`; });
          row.append(add);
        }
        out.append(row);
      });
    } catch (e) {
      out.textContent = e.message || '受信箱を見られませんでした';
    }
  }
  // さかのぼって知らせる（24時間）：知らせ始める時刻を24時間前に戻して、すぐ確かめる。もう知らせたメールは二度出さない（知らせた id を覚えている）
  async function backfill24h() {
    const back = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
    if (!state.lastAt || Date.parse(state.lastAt) > Date.parse(back)) state.lastAt = back;
    saveState();
    await checkNow(true);
  }
  /* ===================== 過去のスキを RECON へ（2027-01-02） =====================
     受信箱を新しい順に読み直し、スキのメールだけを拾う。調べる → 件数を見る → 入れる の2段。
     通知・点滅・キャラクターは出さない。「知らせたメール」「どこまで確かめたか」「読み取れなかった数」も変えない。
     同じメールは新着の記録と同じ id なので、何度やっても二重にならない（RECON側でも弾く） */
  const PAST_PAGE = 100;
  const PAST_PAGES_MAX = 100; // 1万通まで
  let past = null; // 調べている・調べ終わった結果 { items, missed, missSample, scanned, more, stop, done }
  function pastSay(t, kind) { const e = $('likePastMsg'); if (e) { e.textContent = t; e.className = 'mail-msg' + (kind ? ' ' + kind : ''); } }
  async function graphGetRetry(url, job) {
    for (let i = 0; ; i++) {
      const res = await fetch(url, { headers: { Authorization: 'Bearer ' + access.value } });
      if ((res.status === 429 || res.status === 503) && i < 3 && !job.stop) { // 混んでいるとき：言われた秒数（最大30秒）待つ
        const s = Number(res.headers.get('Retry-After'));
        await new Promise((r) => setTimeout(r, Math.min(s > 0 ? s : 5, 30) * 1000));
        continue;
      }
      if (res.status === 401) { access = null; throw new MailError('Outlookのログインが切れました。「ログインし直す」を押してください', 'login'); }
      if (!res.ok) throw new MailError(`受信箱を読めませんでした（${res.status}）`, 'http');
      return res.json();
    }
  }
  async function scanPastLikes() {
    const btn = $('likePastScan');
    if (past && !past.done) { past.stop = true; btn.disabled = true; return; } // 調べている間は「中止」
    const rules = rulesCfg.rules.filter((r) => r.on && r.record && !ruleError(r));
    $('likePastAdd').hidden = true;
    $('likePastResult').textContent = '';
    if (!rules.length) { pastSay('「RECONに記録する」が付いたルールがありません（定型文変換を編集 → スキや高評価のルール → 詳しい設定）', 'is-error'); return; }
    const job = past = { items: [], missed: 0, missSample: '', scanned: 0, more: false, stop: false, done: false };
    btn.textContent = '中止';
    $('likePastRange').disabled = true;
    try {
      const days = Number($('likePastRange').value) || 0;
      const filter = days ? '&$filter=' + encodeURIComponent(`receivedDateTime ge ${new Date(Date.now() - days * 86400000).toISOString()}`) : '';
      let url = `${GRAPH}/v1.0/me/mailFolders/inbox/messages?$select=id,subject,from,receivedDateTime,bodyPreview${filter}&$orderby=receivedDateTime desc&$top=${PAST_PAGE}`;
      const ids = new Set();
      for (let p = 0; url && !job.stop; p++) {
        if (p >= PAST_PAGES_MAX || job.items.length >= INBOX_MAX) { job.more = true; break; }
        pastSay(`調べています…（${job.scanned}通を確認・スキと高評価 ${job.items.length}件）`);
        if (!(await ensureToken())) throw new MailError('Outlookにログインしていません（「ログインし直す」を押してください）', 'login');
        const j = await graphGetRetry(url, job);
        for (const raw of Array.isArray(j && j.value) ? j.value : []) {
          if (!raw || typeof raw.id !== 'string' || ids.has(raw.id)) continue;
          ids.add(raw.id);
          job.scanned++;
          const addr = raw.from && raw.from.emailAddress ? raw.from.emailAddress : {};
          const mail = {
            id: raw.id, subject: typeof raw.subject === 'string' ? raw.subject.slice(0, 300) : '', preview: typeof raw.bodyPreview === 'string' ? raw.bodyPreview.slice(0, 600) : '',
            fromName: typeof addr.name === 'string' ? addr.name.slice(0, 100) : '', fromAddr: typeof addr.address === 'string' ? addr.address.slice(0, 200) : '', at: raw.receivedDateTime,
          };
          if (!Number.isFinite(Date.parse(mail.at))) continue;
          const hit = applyRules({ rules }, mail);
          if (!hit) continue;
          const rec = recordOf(hit, mail);
          if (rec) job.items.push({ id: 'mail:' + mail.id.slice(0, 200), at: mail.at, kind: rec.kind, name: rec.name, title: rec.title });
          else { job.missed++; if (!job.missSample) job.missSample = `${fmtAt(mail.at)}　${mail.subject.slice(0, 40)}　／　${mail.preview.replace(/\s+/g, ' ').slice(0, 80)}`; }
        }
        const next = j && j['@odata.nextLink'];
        url = typeof next === 'string' && next.startsWith(GRAPH + '/') ? next : ''; // 続きのURLが Graph 以外なら、トークンを送らない
      }
      job.items = job.items.slice(0, INBOX_MAX);
      job.done = true;
      showPastResult(job);
    } catch (e) {
      job.done = true;
      past = null;
      pastSay((e.code ? e.message : 'Microsoftにつながりません') + '（何も入れていません）', 'is-error');
    } finally {
      btn.disabled = false;
      btn.textContent = '受信箱を調べる';
      $('likePastRange').disabled = false;
    }
  }
  function showPastResult(job) {
    const out = $('likePastResult');
    const masked = host() && host().isMasked();
    const day = (iso) => new Date(iso).toLocaleDateString('ja-JP');
    out.textContent = '';
    const line = (t) => out.append(el('div', '', t));
    const n = job.items.length;
    const nRate = job.items.filter((x) => x.kind === 'rate').length;
    pastSay(`${job.stop ? '途中で止めました。' : ''}${job.scanned}通を調べて、スキを ${n - nRate}件・高評価を ${nRate}件 見つけました`, n ? 'is-ok' : '');
    if (n) {
      line(`期間：${day(job.items[n - 1].at)} 〜 ${day(job.items[0].at)}`);
      line('読み取りの例（新しい順）：');
      job.items.filter((x) => x.kind !== 'rate').slice(0, 3).concat(job.items.filter((x) => x.kind === 'rate').slice(0, 3)).forEach((x) => line(masked ? '・（伏せています）' : `・${x.name} が「${x.title}」に${RECORD_LABEL[x.kind]}`));
    }
    if (job.missed) line(`⚠ 記事名を読み取れなかったスキ・高評価のメール：${job.missed}通（入れません）${masked ? '' : '\n　例：' + job.missSample}`);
    if (job.more) line('⚠ 数が多いため、新しいほうから途中までです。入れたあと、RECONのファンタブに出るか確かめてください');
    const b = $('likePastAdd');
    b.hidden = !n;
    b.textContent = `${n}件をRECONに入れる`;
  }
  function addPastLikes() {
    if (!past || !past.done || !past.items.length) return;
    const box = loadInbox();
    const have = new Set(box.map((x) => x.id));
    const add = past.items.filter((x) => !have.has(x.id)).reverse(); // 古い順に
    if (box.length + add.length > INBOX_MAX) { pastSay('RECONに渡す前の記録がたまっています。先にRECONを開いてから、もう一度押してください', 'is-error'); return; }
    if (!saveInbox(box.concat(add))) { pastSay('この端末の保存の空きが足りず、入れられませんでした（何も変わっていません）', 'is-error'); return; }
    const n = past.items.length;
    past = null;
    $('likePastAdd').hidden = true;
    $('likePastResult').textContent = '';
    pastSay(`${n}件を渡しました。RECONを開くとファンタブに入ります（すでに入っている分は二重になりません）`, 'is-ok');
    offerInbox();
  }
  function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }
  function startTimer() {
    stopTimer();
    if (!state.enabled || document.visibilityState === 'hidden') return;
    timer = setInterval(() => checkNow(false), state.intervalMin * 60 * 1000);
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') { stopTimer(); return; }
    if (!state.enabled) return;
    if (Date.now() - state.lastCheckAt > state.intervalMin * 60 * 1000) checkNow(false);
    startTimer();
  });

  /* ===================== 設定の画面 ===================== */
  function say(msg, kind) {
    const el = $('mailMsg');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('is-ok', 'is-error');
    if (kind) el.classList.add(kind);
  }
  async function renderStatus() {
    const el = $('mailStatus');
    if (!el) return;
    const st = await loginStatus();
    const parts = [st === 'ready' ? `Outlook：ログイン中（${state.account || 'アドレス不明。ログインし直すと出ます'}）` : 'Outlook：ログインしていません'];
    if (state.enabled) parts.push(`${state.intervalMin}分ごとに確かめる`);
    if (state.lastCheckAt) parts.push('最後に確かめた：' + new Date(state.lastCheckAt).toLocaleString('ja-JP', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }));
    if (state.lastError === 'login') parts.push('ログインが切れています');
    el.textContent = parts.join('　/　');
    if (window.SideOpsSyncUi && window.SideOpsSyncUi.refreshHome) window.SideOpsSyncUi.refreshHome(); // ☁の画面の一覧も合わせる
    const lb = $('mailLoginBtn');
    if (lb) lb.textContent = st === 'ready' ? 'ログインし直す' : 'Outlookにログイン';
    const en = $('mailEnabled');
    if (en) en.checked = state.enabled;
    const iv = $('mailInterval');
    if (iv) iv.value = String(state.intervalMin);
  }

  /* ---- 定型文変換の編集 ---- */
  let rulesSaveTimer = null;
  function scheduleRulesSave() {
    clearTimeout(rulesSaveTimer);
    rulesSaveTimer = setTimeout(async () => {
      const ok = await saveRules();
      const m = $('mailRulesMsg');
      if (m) { m.textContent = ok ? '保存しました' : '保存できませんでした'; m.className = 'mail-rules-msg ' + (ok ? 'is-ok' : 'is-error'); }
    }, 400);
  }
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function field(label, value, onChange, opts = {}) {
    const wrap = el('label', 'mail-field' + (opts.wide ? ' is-wide' : ''));
    wrap.append(el('span', 'mail-field-label', label));
    const inp = el('input', 'mail-input');
    inp.type = 'text';
    inp.value = value;
    inp.maxLength = opts.max || 200;
    if (opts.key) inp.dataset.k = opts.key;
    if (opts.placeholder) inp.placeholder = opts.placeholder;
    inp.addEventListener('input', () => onChange(inp.value, inp));
    wrap.append(inp);
    if (opts.hint) wrap.append(el('span', 'mail-field-hint', opts.hint));
    return wrap;
  }
  function ruleError(rule) {
    for (const [k, label] of [['subject', '件名'], ['body', '本文の冒頭']]) {
      if (!rule[k]) continue;
      const c = checkPattern(rule[k]);
      if (!c.ok) return `${label}：${c.msg}`;
    }
    if (!rule.subject) return '件名を入れてください';
    const known = new Set([...(checkPattern(rule.subject).names || []), ...(checkPattern(rule.body).names || [])]);
    let m;
    PLACE_RE.lastIndex = 0;
    while ((m = PLACE_RE.exec(rule.text))) if (!known.has(m[1].trim())) return `知らせる文の {${m[1]}} が、件名（または本文の冒頭）にありません`;
    if (rule.record === 'rate' && !(checkPattern(rule.body).names || []).includes('名前')) return '高評価として記録するには、「本文の冒頭」に {名前} を入れてください';
    if (rule.record === 'like') {
      const b = checkPattern(rule.body).names || [];
      if (!b.includes('名前') || !b.includes('記事')) return 'スキとして記録するには、「本文の冒頭」に {名前} と {記事} を入れてください';
    }
    return '';
  }
  // 一覧の1行に出す「件名 → 知らせる文」（2026-12-11：一覧で見て、直したい1件だけを開く形に作り直した）
  function ruleSummary(rule) {
    const head = rule.name ? `${rule.name}：` : '✉ ';
    const to = rule.action === 'hide' ? '（知らせない）' : head + (rule.text || '（件名そのまま）');
    return { from: rule.subject || '（件名が空です）', to };
  }
  let openRuleId = null; // 開いて直しているルール（1件だけ）
  function renderRules() {
    const list = $('mailRuleList');
    if (!list) return;
    list.textContent = '';
    if (!rulesCfg.rules.some((r) => r.id === openRuleId)) openRuleId = null;
    rulesCfg.rules.forEach((rule, i) => {
      const isOpen = rule.id === openRuleId;
      const card = el('div', 'mail-rule' + (rule.on ? '' : ' is-off') + (isOpen ? ' is-open' : ''));
      card.dataset.id = rule.id;
      // ---- 一覧の1行 ----
      const row = el('div', 'mail-rule-row');
      const on = el('input'); on.type = 'checkbox'; on.checked = rule.on; on.title = 'このルールを使う（外すと休む）';
      on.addEventListener('change', () => { rule.on = on.checked; card.classList.toggle('is-off', !rule.on); scheduleRulesSave(); runTest(); });
      const sum = el('div', 'mail-rule-sum');
      const sm = ruleSummary(rule);
      const fromEl = el('span', 'mail-rule-from', sm.from);
      const toEl = el('span', 'mail-rule-to', sm.to);
      sum.append(fromEl, el('span', 'mail-rule-arrow', '→'), toEl);
      const tags = el('span', 'mail-rule-tags');
      const tagsUpdate = () => {
        tags.textContent = '';
        if (rule.group) tags.append(el('span', 'mail-tag', 'まとめる'));
        if (rule.record) tags.append(el('span', 'mail-tag', `${RECORD_LABEL[rule.record]}を記録`));
        if (rule.flash) tags.append(el('span', 'mail-tag is-flash', '点滅'));
        if (rule.mascot) tags.append(el('span', 'mail-tag is-mascot', 'キャラクター'));
        if (ruleError(rule)) tags.append(el('span', 'mail-tag is-err', '要確認'));
      };
      tagsUpdate();
      sum.append(tags);
      const editBtn = el('button', 'mail-mini mail-edit-btn', isOpen ? '閉じる' : '編集'); editBtn.type = 'button';
      editBtn.addEventListener('click', () => { openRuleId = isOpen ? null : rule.id; renderRules(); });
      sum.addEventListener('click', () => { openRuleId = isOpen ? null : rule.id; renderRules(); });
      row.append(on, el('span', 'mail-rule-no', String(i + 1)), sum, editBtn);
      card.append(row);
      // ---- 開いたときだけ：直す欄 ----
      if (isOpen) {
        const ed = el('div', 'mail-rule-edit');
        const err = el('div', 'mail-rule-err');
        const refresh = () => {
          compiled.clear();
          err.textContent = ruleError(rule);
          const s2 = ruleSummary(rule); fromEl.textContent = s2.from; toEl.textContent = s2.to;
          tagsUpdate();
          runTest();
        };
        ed.append(
          field('このメールが届いたら（件名）', rule.subject, (v) => { rule.subject = v; refresh(); scheduleRulesSave(); }, { wide: true, key: 'subject', placeholder: '例：{名前}さんにスキされました！', hint: '件名をそのまま貼り、人の名前など毎回変わる所を {名前} のように { } で囲みます' }),
          field('こう知らせる', rule.text, (v) => { rule.text = v; refresh(); scheduleRulesSave(); }, { wide: true, key: 'text', max: 120, placeholder: '例：記事にスキがつきました', hint: '{名前} と書くと、その部分を差し込みます。書かなければ出しません（名前を出したくないときは書かない）' }),
        );
        const act = el('label', 'mail-check');
        const ai = el('input'); ai.type = 'checkbox'; ai.checked = rule.action === 'hide';
        ai.addEventListener('change', () => { rule.action = ai.checked ? 'hide' : 'notify'; refresh(); scheduleRulesSave(); });
        act.append(ai, document.createTextNode(' このメールは知らせない（宣伝など）'));
        const grp = el('label', 'mail-check'); const gi = el('input'); gi.type = 'checkbox'; gi.checked = rule.group;
        gi.addEventListener('change', () => { rule.group = gi.checked; refresh(); scheduleRulesSave(); });
        grp.append(gi, document.createTextNode(' 続けて届いたら1行にまとめる（例：スキが5件つきました）'));
        const fl = el('label', 'mail-check'); const fi = el('input'); fi.type = 'checkbox'; fi.checked = rule.flash;
        fi.addEventListener('change', () => {
          rule.flash = fi.checked; refresh(); scheduleRulesSave();
          const H = host();
          if (fi.checked && H && H.flashIntel) H.flashIntel(); // どう光るか、その場で見せる（設定の画面の後ろで光る）
        });
        fl.append(fi, document.createTextNode(' 届いたらINTELパネルを点滅させる（売れた・メッセージなど、見逃したくないもの）'));
        const opts = el('div', 'mail-rule-opts');
        // キャラクターで知らせる（2026-12-29）
        const mc = el('div', 'mail-mascot');
        const ml = el('label', 'mail-check'); const ms = el('select', 'mail-input'); ms.dataset.k = 'mascot';
        ml.append(document.createTextNode('キャラクターで知らせる '), ms);
        const hl = el('label', 'mail-check'); const hi = el('input'); hi.type = 'checkbox'; hi.checked = rule.happy; hi.dataset.k = 'happy';
        hl.append(hi, document.createTextNode(' 喜ぶ（足したキャラクターなら「売れたとき」の動画）'));
        const tb = el('button', 'mail-mini', '試しに出す'); tb.type = 'button';
        const sync2 = () => { hl.hidden = tb.hidden = !rule.mascot; };
        sync2();
        if (window.SideOpsMascot) window.SideOpsMascot.fill(ms, rule.mascot);
        ms.addEventListener('change', () => { rule.mascot = ms.value; sync2(); refresh(); scheduleRulesSave(); });
        hi.addEventListener('change', () => { rule.happy = hi.checked; scheduleRulesSave(); });
        tb.addEventListener('click', () => {
          const t = { rule, caps: {} };
          if (window.SideOpsMascot) window.SideOpsMascot.show({ char: rule.mascot, happy: rule.happy, ...mascotText(t), test: true });
        });
        mc.append(ml, hl, tb);
        opts.append(act, grp, fl, mc);
        ed.append(opts);
        // 詳しい設定（ふだんは閉じておく）
        const more = el('details', 'mail-more');
        more.append(el('summary', '', '詳しい設定（送り主・先頭の名前・本文の冒頭・RECONへの記録）'));
        const grid = el('div', 'mail-rule-grid');
        grid.append(
          field('送り主に含む文字', rule.from, (v) => { rule.from = v.trim(); refresh(); scheduleRulesSave(); }, { key: 'from', max: 100, placeholder: '例：note.com', hint: '空欄ならだれからのメールでも当てます' }),
          field('通知の先頭に付ける名前', rule.name, (v) => { rule.name = v; refresh(); scheduleRulesSave(); }, { key: 'name', max: 20, placeholder: '例：note', hint: '「note：〜」のように出ます' }),
          field('本文の冒頭（任意）', rule.body, (v) => { rule.body = v; refresh(); scheduleRulesSave(); }, { wide: true, key: 'body', placeholder: '例：' + LIKE_BODY, hint: 'スキの記録に使います。件名と同じ書き方です。空白は改行にも当たります。最後に {記事} を置くと、その行の終わりまでを受けます' }),
        );
        const rec = el('label', 'mail-check'); const ri = el('select', 'mail-input'); ri.dataset.k = 'record'; ri.style.width = 'auto';
        [['', '記録しない'], ['like', 'スキとして（本文の冒頭に {名前} と {記事}）'], ['rate', '高評価として（本文の冒頭に {名前}。記事名は次の行から）']].forEach(([v, t]) => { const o = el('option', '', t); o.value = v; ri.append(o); });
        ri.value = rule.record;
        ri.addEventListener('change', () => { rule.record = ri.value; refresh(); scheduleRulesSave(); });
        rec.append(document.createTextNode('RECONに記録する '), ri);
        more.append(grid, rec);
        if (rule.from || rule.body || rule.record) more.open = false;
        ed.append(more);
        // 並べ替え・削除
        const acts = el('div', 'mail-rule-acts');
        const up = el('button', 'mail-mini', '↑ 上へ'); up.type = 'button'; up.title = '上から順に当てます'; up.disabled = i === 0;
        up.addEventListener('click', () => { rulesCfg.rules.splice(i - 1, 0, rulesCfg.rules.splice(i, 1)[0]); renderRules(); scheduleRulesSave(); });
        const down = el('button', 'mail-mini', '↓ 下へ'); down.type = 'button'; down.disabled = i === rulesCfg.rules.length - 1;
        down.addEventListener('click', () => { rulesCfg.rules.splice(i + 1, 0, rulesCfg.rules.splice(i, 1)[0]); renderRules(); scheduleRulesSave(); });
        const del = el('button', 'mail-mini is-danger', 'このルールを削除'); del.type = 'button';
        let armed = 0;
        del.addEventListener('click', () => {
          if (Date.now() - armed > 3000) { armed = Date.now(); del.textContent = 'もう一度押すと削除'; return; }
          rulesCfg.rules.splice(i, 1); openRuleId = null; renderRules(); scheduleRulesSave();
        });
        acts.append(up, down, el('span', 'mail-rule-sp'), del);
        err.textContent = ruleError(rule);
        ed.append(err, acts);
        card.append(ed);
      }
      list.append(card);
    });
    const um = $('mailUnmatched');
    if (um) um.value = rulesCfg.unmatched;
    runTest();
  }
  function runTest() {
    const out = $('mailTestResult');
    if (!out) return;
    document.querySelectorAll('#mailRuleList .mail-rule.is-hit').forEach((e) => e.classList.remove('is-hit'));
    const mail = { id: 'test', subject: ($('mailTestSubject') || {}).value || '', preview: ($('mailTestBody') || {}).value || '', fromName: '', fromAddr: ($('mailTestFrom') || {}).value || '' };
    out.classList.remove('is-hit', 'is-miss');
    if (!mail.subject) { out.textContent = '届いたメールの件名を貼ると、どう知らせるかがここに出ます'; return; }
    // 差出人を入れていないときは、送り主の条件を見ないで試す（件名だけ貼って試せるように。ルールの中身は変えない）
    const noFrom = !mail.fromAddr.trim();
    const cfg = noFrom ? { unmatched: rulesCfg.unmatched, senderMode: 'all', senders: [], rules: rulesCfg.rules.map((r) => ({ ...r, from: '', _orig: r })) } : rulesCfg;
    const blocked = !noFrom && !senderAllowed(rulesCfg, mail);
    const hitRaw = applyRules(cfg, mail);
    const hit = hitRaw && noFrom ? { ...hitRaw, rule: hitRaw.rule._orig } : hitRaw;
    const res = toLogEntry(cfg, mail);
    const entry = res && (res.entry || res);
    const lines = [entry ? `→ ${entry.title}` : '→ 知らせません'];
    lines.push(hit ? `（ルール ${rulesCfg.rules.indexOf(hit.rule) + 1} に当たりました）` : '（どのルールにも当たりません。差出人と件名のまま知らせます。直すには、下の一覧の「＋ ルールを足す」から）');
    if (blocked) lines.splice(0, lines.length, '→ 知らせません', '（「指定した送り主だけ」にしていて、この差出人は一覧にありません。☁ → メールの通知 →「通知するメール」で足せます）');
    if (!blocked && noFrom && rulesCfg.senderMode === 'list') lines.push('※ 差出人を入れていないので、「指定した送り主だけ」の絞り込みは見ずに試しています');
    if (!blocked && hit && hit.rule.flash) lines.push('INTELパネルを点滅させます');
    if (!blocked && hit && hit.rule.mascot) lines.push('キャラクターで知らせます');
    if (noFrom && hit && hit.rule.from) lines.push(`※ 差出人を入れていないので、「送り主に含む文字（${hit.rule.from}）」は見ずに試しています`);
    if (entry && entry.maskTitle && entry.maskTitle !== entry.title) lines.push(`伏せたとき：${entry.maskTitle}`);
    const rec = recordOf(hit, mail);
    if (hit && hit.rule.record) lines.push(rec ? `記録：${rec.name} が「${rec.title}」に${RECORD_LABEL[rec.kind]}` : '記録：本文の冒頭が合わないため、記録しません（「差出人・本文も入れる」に本文の冒頭を貼ると確かめられます）');
    out.textContent = lines.join('\n');
    out.classList.add(hit ? 'is-hit' : 'is-miss');
    if (hit) { const card = document.querySelector(`#mailRuleList .mail-rule[data-id="${CSS.escape(hit.rule.id)}"]`); if (card) card.classList.add('is-hit'); }
  }
  // ---- 通知する送り主の画面 ----
  function addSender(v) {
    const s = normSender(v);
    const msg = $('mailSenderMsg');
    if (!s) { if (msg) { msg.textContent = 'ドメイン（例：note.com）か、メールアドレス（例：taro@example.com）を入れてください'; msg.className = 'mail-msg is-error'; } return false; }
    if (rulesCfg.senders.includes(s)) { if (msg) { msg.textContent = `${s} はもう一覧にあります`; msg.className = 'mail-msg'; } return false; }
    if (rulesCfg.senders.length >= SENDERS_MAX) { if (msg) { msg.textContent = `送り主は${SENDERS_MAX}件までです`; msg.className = 'mail-msg is-error'; } return false; }
    rulesCfg.senders.push(s);
    scheduleRulesSave();
    renderSenders();
    if (msg) { msg.textContent = `${s} を足しました` + (rulesCfg.senderMode === 'list' ? '' : '（「指定した送り主だけ」にすると絞り込みます）'); msg.className = 'mail-msg is-ok'; }
    return true;
  }
  function renderSenders() {
    const box = $('mailSenderList');
    if (!box) return;
    const mode = rulesCfg.senderMode === 'list' ? 'list' : 'all';
    document.querySelectorAll('input[name="mailSenderMode"]').forEach((r) => { r.checked = r.value === mode; });
    $('mailSenderBox').classList.toggle('is-off', mode !== 'list');
    box.textContent = '';
    if (!rulesCfg.senders.length) box.append(el('span', 'mail-field-hint', 'まだありません。下の欄から足してください'));
    rulesCfg.senders.forEach((s) => {
      const chip = el('span', 'mail-chip');
      chip.append(el('span', '', s));
      const x = el('button', 'mail-chip-x', '×'); x.type = 'button'; x.title = `${s} を外す（もう一度押すと外れます）`;
      let armed = 0;
      x.addEventListener('click', () => {
        if (Date.now() - armed > 3000) { armed = Date.now(); chip.classList.add('is-armed'); x.textContent = '外す？'; return; }
        rulesCfg.senders = rulesCfg.senders.filter((e) => e !== s);
        scheduleRulesSave();
        renderSenders();
      });
      chip.append(x);
      box.append(chip);
    });
    const warn = $('mailSenderWarn');
    if (warn) warn.textContent = mode === 'list' && !rulesCfg.senders.length ? '一覧が空なので、どのメールも知らせません' : '';
  }
  function openRules() { renderRules(); $('mailRulesOverlay').classList.add('is-open'); }
  function closeRules() { $('mailRulesOverlay').classList.remove('is-open'); }

  function initUi() {
    const lb = $('mailLoginBtn');
    if (!lb) return;
    lb.addEventListener('click', () => { say('Microsoftのログイン画面へ移ります…'); startLogin(); });
    $('mailLogoutBtn').addEventListener('click', async () => { await signOut(); say('ログアウトしました（メールの通知は止まります）', 'is-ok'); renderStatus(); });
    $('mailCheckBtn').addEventListener('click', () => checkNow(true));
    $('mailPeekBtn').addEventListener('click', peekInbox);
    document.querySelectorAll('input[name="mailSenderMode"]').forEach((r) => r.addEventListener('change', () => {
      if (!r.checked) return;
      rulesCfg.senderMode = r.value === 'list' ? 'list' : 'all';
      scheduleRulesSave();
      renderSenders();
    }));
    const doAdd = () => { if (addSender($('mailSenderInput').value)) $('mailSenderInput').value = ''; };
    $('mailSenderAdd').addEventListener('click', doAdd);
    $('mailSenderInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) doAdd(); });
    renderSenders();
    let backArmed = 0;
    $('mailBackBtn').addEventListener('click', () => {
      const b = $('mailBackBtn');
      if (Date.now() - backArmed > 3000) { backArmed = Date.now(); b.textContent = 'もう一度押すと、24時間分を通知します'; return; }
      b.textContent = 'さかのぼって知らせる（24時間）';
      backfill24h();
    });
    $('likePastScan').addEventListener('click', scanPastLikes);
    $('likePastAdd').addEventListener('click', addPastLikes);
    $('mailEnabled').addEventListener('change', () => {
      state.enabled = $('mailEnabled').checked;
      saveState();
      if (state.enabled) { checkNow(false); startTimer(); } else stopTimer();
      renderStatus();
    });
    $('mailInterval').addEventListener('change', () => { const v = Number($('mailInterval').value); state.intervalMin = INTERVALS.includes(v) ? v : DEFAULT_INTERVAL; saveState(); startTimer(); renderStatus(); });
    $('mailRulesBtn').addEventListener('click', openRules);
    // 設定の画面の「メールの通知 → ☁ の画面で開く」（2026-12-13。メールの通知は☁の画面に移した）
    const os = $('mailOpenSyncBtn');
    // 設定の画面は開いたまま（☁の画面を閉じると設定に戻る。閉じてから開くと、戻る操作の層が積めないため）
    if (os) os.addEventListener('click', () => {
      if (window.SideOpsSyncUi && window.SideOpsSyncUi.openPage) window.SideOpsSyncUi.openPage('mail');
    });
    $('mailRulesClose').addEventListener('click', closeRules);
    $('mailRulesOverlay').addEventListener('click', (e) => { if (e.target === $('mailRulesOverlay')) closeRules(); });
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && $('mailRulesOverlay').classList.contains('is-open')) closeRules(); });
    if (window.SideOpsBackNav && window.SideOpsBackNav.watchOverlay) window.SideOpsBackNav.watchOverlay($('mailRulesOverlay'));
    $('mailRuleAdd').addEventListener('click', () => {
      if (rulesCfg.rules.length >= RULES_MAX) return;
      const nr = sanitizeRule({ name: '', from: '', subject: ($('mailTestSubject') || {}).value || '', text: '' }, rulesCfg.rules.length);
      rulesCfg.rules.push(nr);
      openRuleId = nr.id; // 足したルールは開いておく（試した件名があれば、それを入れておく）
      renderRules(); scheduleRulesSave();
      const c = document.querySelector(`#mailRuleList .mail-rule[data-id="${CSS.escape(nr.id)}"]`);
      if (c) c.scrollIntoView({ block: 'nearest' });
    });
    $('mailUnmatched').addEventListener('change', () => { rulesCfg.unmatched = $('mailUnmatched').value === 'hide' ? 'hide' : 'notify'; scheduleRulesSave(); runTest(); });
    ['mailTestFrom', 'mailTestSubject', 'mailTestBody'].forEach((id) => $(id).addEventListener('input', runTest));
    let resetArmed = 0;
    $('mailRulesReset').addEventListener('click', () => {
      const b = $('mailRulesReset');
      if (Date.now() - resetArmed > 3000) { resetArmed = Date.now(); b.textContent = 'もう一度押すと、最初のルールに戻します（今のルールは消えます）'; return; }
      rulesCfg = defaultRules(); b.textContent = '最初のルールに戻す'; renderRules(); renderSenders(); scheduleRulesSave();
    });
    $('mailRulesExport').addEventListener('click', () => {
      const blob = new Blob([JSON.stringify({ format: 'sideops-mail-rules', version: 1, rules: rulesCfg }, null, 2)], { type: 'application/json' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = 'sideops-mail-rules.json';
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    });
    $('mailRulesImport').addEventListener('click', () => $('mailRulesFile').click());
    $('mailRulesFile').addEventListener('change', async () => {
      const f = $('mailRulesFile').files && $('mailRulesFile').files[0];
      $('mailRulesFile').value = '';
      const m = $('mailRulesMsg');
      if (!f || f.size > 1024 * 1024) { m.textContent = '読み込めませんでした（1MBまでのJSON）'; m.className = 'mail-rules-msg is-error'; return; }
      try {
        const j = JSON.parse(await f.text());
        const r = j && j.format === 'sideops-mail-rules' ? sanitizeRules(j.rules) : null;
        if (!r) throw new Error('形式');
        rulesCfg = r; renderRules(); renderSenders(); scheduleRulesSave();
        m.textContent = `読み込みました（${r.rules.length}件。今までのルールと置き換えました）`; m.className = 'mail-rules-msg is-ok';
      } catch (e) { m.textContent = '読み込めませんでした（このアプリで書き出したルールのJSONを選んでください）'; m.className = 'mail-rules-msg is-error'; }
    });
    renderStatus();
  }

  (async () => {
    await loadRules();
    if (document.readyState === 'loading') await new Promise((r) => document.addEventListener('DOMContentLoaded', r, { once: true }));
    initUi();
    const rr = await redirectResult;
    if (rr && rr.error) say(rr.error, 'is-error');
    if (rr && rr.ok) {
      say('Outlookにログインしました。「新着を確かめる」を入れると通知が始まります', 'is-ok');
      // ログインから戻ったら、☁の画面の「メールの通知」を開いて結果を見せる（2026-12-13。前は設定の画面）
      if (window.SideOpsSyncUi && window.SideOpsSyncUi.openPage) window.SideOpsSyncUi.openPage('mail');
      else { const so = $('settingsOverlay'); if (so) so.classList.add('is-open'); }
    }
    if (state.enabled) { setTimeout(() => checkNow(false), 3000); startTimer(); }
    renderStatus();
  })();

  // 動作確認用
  // ☁の画面（一覧・アカウントのページ）が使う：今の状態と、ログインし直す（2026-12-13）
  async function info() {
    const login = await loginStatus();
    return { login, account: state.account || '', enabled: !!state.enabled, intervalMin: state.intervalMin, lastCheckAt: state.lastCheckAt || 0, expiresAt: refresh && Number.isFinite(refresh.expiresAt) ? refresh.expiresAt : 0 };
  }
  window.SideOpsMail = {
    // キャラクターの画面（js/mascot.js）から：使っているルールの数・消した／カテゴリの名前を変えたときの付け替え
    mascotUse: (id) => rulesCfg.rules.filter((r) => r.mascot === id).length,
    mascotMove: (from, to) => { rulesCfg.rules.forEach((r) => { if (r.mascot === from) r.mascot = to; }); renderRules(); scheduleRulesSave(); },
    info, login: () => { say('Microsoftのログイン画面へ移ります…'); startLogin(); }, checkPattern, matchPattern, applyRules: (mail) => applyRules(rulesCfg, mail), toLogEntry: (mail) => toLogEntry(rulesCfg, mail), defaultRules, checkNow, get rules() { return rulesCfg; } };
})();
