/* =====================================================================
   RECON — 販売データの取込・突合（SIDE-OPS 先天的アプリ）
   ---------------------------------------------------------------------
   段階1：noteの「記事の販売履歴」CSVの取込（確認画面・検算・取消）、
          取引一覧、月別集計、ブランド管理、伏せ字モード。
   段階3a：作品別売上（ランキング・表記違いのまとめ）、JSONバックアップ。
   段階3b：顧客管理（購入履歴・名寄せ・ゲストへのnote IDの割り当て）。
   段階2：INTEL連携（要約の送信）と、純利益用のコスト・手数料の入力（☰）。
   データの正本はこのアプリのDB（sideops_recon）。INTELパネルへは
   段階2で「集計済みの要約」だけを送る（個人名は送らない）。
   仕様：docs/apps/claude_アプリ_RECON_仕様書.md
===================================================================== */
(function () {
  'use strict';

  /* ===================== 定数 ===================== */
  const DB_NAME = 'sideops_recon';
  const DB_VERSION = 3; // 3：高評価の記録（rates）・noteの記事一覧の記録（reactions）を追加（2027-01-02）。2：スキの記録（likes）を追加（2026-11-29）
  const S_TX = 'transactions';
  const S_IMPORTS = 'imports';
  const S_READERS = 'readers';   // 顧客（段階3b）
  const S_WORKS = 'works';       // 作品のまとめ（段階3a）
  const S_ALIASES = 'aliases';   // 表記・取引→作品・顧客の対応表
  const S_PROFILES = 'profiles';
  const S_SETTINGS = 'settings';
  const S_RATES = 'rates';       // 高評価の記録（メールの通知から。形は likes と同じ。2027-01-02）
  const S_REACT = 'reactions';   // noteの記事一覧を貼り付けた記録（recon-reactions.js。2027-01-02）
  const S_LIKES = 'likes';       // スキの記録（メールの通知から。2026-11-29）

  const MAX_FILE_BYTES = 10 * 1024 * 1024;
  const ALLOWED_EXT = /\.(csv|tsv|txt)$/i;
  const PAGE_SIZE = 100;
  const SAMPLE_SIZE = 20;
  const HEADER_SEARCH_ROWS = 10;
  const MAX_ISSUES_SHOWN = 50;
  const BRAND_NAME_MAX = 40;
  const WORK_NAME_MAX = 200;
  const BACKUP_FORMAT = 'sideops-recon-backup';
  const BACKUP_VERSION = 1;
  const BACKUP_MAX_BYTES = 100 * 1024 * 1024;
  const BACKUP_WARN_DAYS = 7;
  // INTEL連携（段階2・2026-11-26）：SIDE-OPS本体のINTELパネルへ「集計済みの要約」だけを送る。個人名・作品名は送らない
  const INTEL_LABEL_MAX = 20;
  const INTEL_FEED_MONTHS = 24;
  const COST_NAME_MAX = 40;
  const COST_AMOUNT_MAX = 100000000; // 1億円。桁の打ち間違い（0の付けすぎ）を止める
  const COST_ITEMS_MAX = 2000;
  const FEE_RATE_MAX = 90;

  const PLATFORM_NOTE = 'note';
  const NOTE_PROFILE_ID = 'note';
  // noteの「記事の販売履歴」CSVの列。見出しは比較前にNFKC正規化・空白除去して照合する
  const NOTE_COLUMNS = {
    paidAt: '決済/返金日時',
    buyer: '購入者名',
    kind: '決済種別',
    payMethod: '決済方法',
    contentType: 'コンテンツ種別',
    content: 'コンテンツ名',
    price: '販売額',
    taxRate: '消費税率',
    priceExTax: '税抜販売額',
    tax: '消費税額',
    points: 'ポイント利用',
    txId: '取引ID',
    issuer: '発行事業者',
    issuerRegNo: '適格事業者登録番号',
  };
  const NOTE_REQUIRED = ['paidAt', 'buyer', 'kind', 'content', 'price', 'txId'];

  // 「ゲスト」などの共通表記。同じ表記でも別人の可能性が高いため、名寄せの自動照合に使わない（識別不能扱い）
  const GENERIC_BUYER_NAMES = window.SOBuyers.GENERIC.filter(Boolean); // 決め方の本体は sideops-buyers.js（BACKROOM と同じ部品を使う）
  // 顧客管理の対象外：アカウントを持たない購入で、誰かを追う手段がない（ユーザー判断 2026-10-02）。売上の集計には含める。
  // 「ゲスト」（名前を設定していないアカウント）は、noteの画面でアカウントページのURLからIDを調べれば特定できるので対象にする
  const NOTE_ID_MAX = 64;

  const KIND_LABEL = { sale: '売上', refund: '返金', ignore: '集計しない' };
  const KIND_CHOICES = [
    { value: 'sale', label: '売上として加算' },
    { value: 'refund', label: '返金として減算' },
    { value: 'ignore', label: '集計しない' },
  ];
  const BRAND_PALETTE = ['#38d9c0', '#ff6b9a', '#ffb547', '#7aa7ff', '#b98cff', '#8ee06b'];
  const RE_HEX6 = /^#[0-9a-fA-F]{6}$/;
  const RE_DATETIME = /^(\d{4})[/\-.年](\d{1,2})[/\-.月](\d{1,2})日?(?:[ T]+(\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/;
  // 区切りなしの数字だけの日時（noteの実際のCSVは「20251113205937」＝年月日時分秒の14桁）。12桁（秒なし）・8桁（日付のみ）も受け付ける
  const RE_DATETIME_COMPACT = /^(\d{4})(\d{2})(\d{2})(?:(\d{2})(\d{2})(\d{2})?)?$/;

  /* ===================== 状態 ===================== */
  let db = null;
  let txAll = [];       // 全取引（新しい順）
  let imports = [];     // 取込の履歴（新しい順）
  let brands = [];      // [{ id, name, color, createdAt }]
  let profiles = new Map();
  let ui = { mask: false };
  let preview = null;   // 取込の確認画面の状態（null＝閉じている）
  let committing = false;
  let txShown = PAGE_SIZE;
  let brandModalFromPreview = false;
  let queryTimer = null;
  let worksById = new Map();    // 作品のまとめ：workId → { id, brand, name, createdAt, updatedAt }
  let workAliases = new Map();  // 作品名の表記 → 作品：aliases の id → { id, type: 'work', brand, key, workId, createdAt }
  let suggestIgnore = [];       // 「別の作品」とした候補の組（グループIDを並べた文字列）
  let backupInfo = { lastExportAt: 0 };
  let rates = [];        // 高評価の記録（likes と同じ形）
  let likes = [];        // スキの記録：[{ id, at, date, ym, name, nameKey, title, titleKey, createdAt }]
  let membership = { snapshots: [] }; // メンバーシップの一覧の取込：snapshots [{ date, importedAt, fileName, members: [{ no, noteId, name, plan, public }] }]（古い順）
  let memberPreview = null;           // メンバー一覧の取込の確認中
  let costs = { feeRate: null, items: [] }; // コスト・手数料（INTELの純利益用）。items：[{ id, ym, name, amount, createdAt }]
  let workSel = new Set();      // 作品別売上で「まとめる」ために選んだ行（グループID）
  let txWorkFilter = null;      // 取引履歴の作品での絞り込み { gid, name }
  let mergeGids = [];           // 「作品をまとめる」の対象
  let workEditGid = null;       // 「作品のまとめ」で開いている作品
  let readersById = new Map();  // 顧客（まとめた・note IDを登録した人）：readerId → { id, name, noteId, createdAt, updatedAt }
  let buyerAliases = new Map(); // 購入者名 → 顧客：aliases の id → { id, type: 'buyer', key（NFKC正規化した名前）, readerId, createdAt }
  let releaseAliases = new Map(); // 売上の作品名 → 公開の記録（DONE MORE）：aliases の id → { id, type: 'release', brand, contentKey, contentName, relId, createdAt }。relId が '' なら「どれとも結びつけない」
  let releases = [];              // 公開の記録（読むだけ。持ち主は DONE MORE）
  let buyerTxAliases = new Map(); // ゲストの取引 → 顧客（note IDで特定）：aliases の id → { id, type: 'buyerTx', txRecordId, readerId, createdAt }
  let custSuggestIgnore = [];   // 「別の人」とした候補の組
  let custSel = new Set();      // 顧客管理で「まとめる」ために選んだ行
  let custMergeGids = [];       // 「顧客をまとめる」の対象
  let custEditGid = null;       // 顧客の詳細で開いている顧客

  /* ===================== DOM ===================== */
  const $ = (id) => document.getElementById(id);
  const tabs = Array.from(document.querySelectorAll('.tab'));
  const views = Array.from(document.querySelectorAll('.view'));
  const maskBtn = $('maskBtn');
  const menuBtn = $('menuBtn');
  const menuPanel = $('menuPanel');
  const dropZone = $('dropZone');
  const fileInput = $('fileInput');
  const previewEl = $('preview');
  const historyList = $('historyList');
  const toastEl = $('toast');

  /* ===================== 汎用ユーティリティ ===================== */
  function pad2(n) { return String(n).padStart(2, '0'); }
  function nfkc(s) { return String(s == null ? '' : s).normalize('NFKC'); }
  function normKey(s) { return nfkc(s).replace(/\s+/g, ' ').trim(); }
  function normHeader(s) { return nfkc(s).replace(/\uFEFF/g, '').replace(/\s+/g, ''); }
  const GENERIC_SET = new Set(GENERIC_BUYER_NAMES.map((s) => normKey(s).toLowerCase()));

  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function yen(n) {
    const v = Math.round(Number(n) || 0);
    const s = '¥' + Math.abs(v).toLocaleString('ja-JP');
    return v < 0 ? '−' + s : s;
  }
  function fmtDateTimeIso(iso) { return iso ? iso.slice(0, 16).replace('T', ' ').replace(/-/g, '/') : ''; }
  function fmtTs(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}/${pad2(d.getMonth() + 1)}/${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  }
  function fmtYm(ym) { const p = String(ym || '').split('-'); return p.length === 2 ? `${p[0]}年${Number(p[1])}月` : String(ym || ''); }
  function fmtPeriod(from, to) {
    if (!from) return '—';
    const f = from.replace(/-/g, '/');
    if (!to || from === to) return f;
    const t = from.slice(0, 4) === to.slice(0, 4) ? to.slice(5).replace(/-/g, '/') : to.replace(/-/g, '/');
    return `${f} 〜 ${t}`;
  }
  function stamp(ts) {
    const d = new Date(ts);
    return `${d.getFullYear()}${pad2(d.getMonth() + 1)}${pad2(d.getDate())}${pad2(d.getHours())}${pad2(d.getMinutes())}${pad2(d.getSeconds())}`;
  }
  function randId(n) {
    const a = new Uint8Array(n);
    crypto.getRandomValues(a);
    return Array.from(a, (b) => (b % 36).toString(36)).join('');
  }
  function shortHash(s) {
    // 伏せ字用の短い識別子（FNV-1a）。同じ人は常に同じ記号になるので、伏せたままでも見分けられる
    let h = 0x811c9dc5;
    for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
    return h.toString(36).toUpperCase().padStart(4, '0').slice(-4);
  }
  function short(s, n) {
    const t = String(s == null ? '' : s).replace(/\s+/g, ' ').trim();
    const lim = n || 24;
    return t.length > lim ? t.slice(0, lim) + '…' : t;
  }

  let toastTimer = null;
  function showToast(msg, isError) {
    toastEl.textContent = msg;
    toastEl.classList.toggle('is-error', !!isError);
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), isError ? 4200 : 2400);
  }

  /* ===================== 値の読み取り（正規化） ===================== */
  // 日時：CSVの日本時間の文字列から、年・月・日を直接切り出す（UTC変換を挟まない＝月の区切りがずれない）
  function parseDateTime(value) {
    const t = nfkc(value).trim();
    const m = RE_DATETIME.exec(t) || RE_DATETIME_COMPACT.exec(t);
    if (!m) return null;
    const Y = +m[1], M = +m[2], D = +m[3];
    const h = m[4] ? +m[4] : 0, mi = m[5] ? +m[5] : 0, s = m[6] ? +m[6] : 0;
    if (Y < 2000 || Y > 2100 || M < 1 || M > 12 || D < 1 || D > 31 || h > 23 || mi > 59 || s > 59) return null;
    const probe = new Date(Date.UTC(Y, M - 1, D));
    if (probe.getUTCFullYear() !== Y || probe.getUTCMonth() !== M - 1 || probe.getUTCDate() !== D) return null; // 2/30など
    const date = `${Y}-${pad2(M)}-${pad2(D)}`;
    return { date, ym: date.slice(0, 7), iso: `${date}T${pad2(h)}:${pad2(mi)}:${pad2(s)}+09:00` };
  }

  // 金額：「¥」「,」「円」、全角数字、マイナス記号の揺れ、会計の▲△・括弧表記を吸収して数値化
  function parseAmount(value) {
    let t = nfkc(value).trim();
    if (!t) return { ok: false, empty: true };
    let neg = false;
    if (/^[▲△]/.test(t)) { neg = true; t = t.slice(1).trim(); }
    if (/^\(.*\)$/.test(t)) { neg = !neg; t = t.slice(1, -1).trim(); }
    t = t.replace(/[\u2212\u2013]/g, '-').replace(/[¥$,\s]/g, '').replace(/円$/, '');
    if (t.startsWith('-')) { neg = !neg; t = t.slice(1); }
    if (!/^\d+(?:\.\d+)?$/.test(t)) return { ok: false };
    let n = Number(t);
    if (!Number.isFinite(n)) return { ok: false };
    if (neg) n = -n;
    if (Object.is(n, -0)) n = 0;
    return { ok: true, value: n };
  }
  function parseOptionalAmount(value) {
    const r = parseAmount(value);
    return r.ok ? r.value : null;
  }

  // 購入者の状態：unmatched（名寄せ待ち）／unidentifiable（共通表記・空欄）
  // ※ anonymous（販路がそもそも購入者を出さない）は段階4の汎用取込で使う
  function buyerStatusOf(name) {
    const k = normKey(name).toLowerCase();
    if (!k || GENERIC_SET.has(k)) return 'unidentifiable';
    return 'unmatched';
  }

  // 1取引が差引に与える額。返金は符号に関係なく絶対値を引く（CSVの符号の付け方に左右されない）
  function contribution(rule, priceRaw) {
    if (rule === 'sale') return priceRaw;
    if (rule === 'refund') return -Math.abs(priceRaw);
    return 0;
  }

  function makeTxId(platform, brand, txId, kindKey) {
    return JSON.stringify([platform, brand, txId, kindKey]);
  }

  /* ===================== 文字コード・ハッシュ ===================== */
  function decodeBuffer(buf, forced) {
    const u8 = new Uint8Array(buf);
    const dec = (label, fatal) => new TextDecoder(label, { fatal: !!fatal }).decode(u8);
    if (forced) return { text: dec(forced), encoding: forced };
    if (u8.length >= 2 && u8[0] === 0xFF && u8[1] === 0xFE) return { text: dec('utf-16le'), encoding: 'utf-16le' };
    try {
      return { text: dec('utf-8', true), encoding: 'utf-8' };
    } catch (e) {
      return { text: dec('shift_jis'), encoding: 'shift_jis' };
    }
  }
  async function sha256Hex(buf) {
    if (!(window.crypto && crypto.subtle)) return null;
    const h = await crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(h), (b) => b.toString(16).padStart(2, '0')).join('');
  }

  /* ===================== IndexedDB ===================== */
  function openDb() {
    return new Promise((resolve, reject) => {
      if (!('indexedDB' in window)) { reject(new Error('IndexedDB非対応')); return; }
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const d = ev.target.result;
        if (!d.objectStoreNames.contains(S_TX)) {
          const s = d.createObjectStore(S_TX, { keyPath: 'id' });
          s.createIndex('importId', 'importId', { unique: false });
          s.createIndex('ptx', 'ptx', { unique: false });
          s.createIndex('ym', 'ym', { unique: false });
        }
        if (!d.objectStoreNames.contains(S_IMPORTS)) {
          const s = d.createObjectStore(S_IMPORTS, { keyPath: 'id' });
          s.createIndex('fileHash', 'fileHash', { unique: false });
        }
        [S_READERS, S_WORKS, S_ALIASES, S_PROFILES].forEach((name) => {
          if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath: 'id' });
        });
        if (!d.objectStoreNames.contains(S_SETTINGS)) d.createObjectStore(S_SETTINGS, { keyPath: 'key' });
        [S_LIKES, S_RATES, S_REACT].forEach((name) => { if (!d.objectStoreNames.contains(name)) d.createObjectStore(name, { keyPath: 'id' }); });
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => {
          d.close();
          db = null;
          showToast('RECONのデータ構造が別のタブで更新されました。再読み込みしてください', true);
        };
        resolve(d);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => showToast('別のタブのRECONを閉じてから、再読み込みしてください', true);
    });
  }
  function reqP(req) {
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function txDone(tx) {
    return new Promise((resolve, reject) => {
      tx.oncomplete = () => resolve();
      tx.onabort = () => reject(tx.error || new Error('保存処理が中断されました'));
    });
  }
  function requireDb() {
    if (!db) throw new Error('DBが開いていません。再読み込みしてください');
    return db;
  }
  function getAll(store) { return reqP(requireDb().transaction(store, 'readonly').objectStore(store).getAll()); }
  function getAllKeys(store) { return reqP(requireDb().transaction(store, 'readonly').objectStore(store).getAllKeys()); }
  function putOne(store, value) {
    const tx = requireDb().transaction(store, 'readwrite');
    tx.objectStore(store).put(value);
    return txDone(tx);
  }

  function sanitizeBrands(v) {
    if (!Array.isArray(v)) return [];
    return v.filter((b) => b && typeof b.id === 'string' && typeof b.name === 'string').map((b) => ({
      id: b.id,
      name: b.name.slice(0, BRAND_NAME_MAX),
      color: RE_HEX6.test(b.color) ? b.color : BRAND_PALETTE[0],
      intelLabel: typeof b.intelLabel === 'string' ? b.intelLabel.slice(0, INTEL_LABEL_MAX) : '', // INTELパネルでの表示名（空なら「ブランド1」など）
      createdAt: Number(b.createdAt) || 0,
    })).sort((a, b) => a.createdAt - b.createdAt);
  }

  async function loadReleases() { try { releases = (await window.SORelease.read()).works.filter((w) => w.status === 'done').sort((a, b) => -window.SORelease.byDate(a, b)); } catch (e) { console.error('公開の記録を読めませんでした', e); releases = []; } }
  async function loadAll() {
    const [txs, imps, settingsRows, profs, wks, als, rds, lks, rts, rcs] = await Promise.all([
      getAll(S_TX), getAll(S_IMPORTS), getAll(S_SETTINGS), getAll(S_PROFILES), getAll(S_WORKS), getAll(S_ALIASES), getAll(S_READERS), getAll(S_LIKES), getAll(S_RATES), getAll(S_REACT),
    ]);
    const recs = (v) => v.filter((x) => x && typeof x.id === 'string' && typeof x.name === 'string' && typeof x.title === 'string').sort((a, b) => (a.at < b.at ? 1 : -1));
    likes = recs(lks);
    rates = recs(rts);
    worksById = new Map(wks.filter((w) => w && typeof w.id === 'string' && typeof w.name === 'string').map((w) => [w.id, w]));
    workAliases = new Map(als.filter((a) => a && a.type === 'work' && typeof a.id === 'string').map((a) => [a.id, a]));
    readersById = new Map(rds.filter((r) => r && typeof r.id === 'string' && typeof r.name === 'string').map((r) => [r.id, r]));
    buyerAliases = new Map(als.filter((a) => a && a.type === 'buyer' && typeof a.id === 'string').map((a) => [a.id, a]));
    buyerTxAliases = new Map(als.filter((a) => a && a.type === 'buyerTx' && typeof a.id === 'string').map((a) => [a.id, a]));
    releaseAliases = new Map(als.filter((a) => a && a.type === 'release' && typeof a.id === 'string').map((a) => [a.id, a]));
    await loadReleases();
    txAll = txs.sort((a, b) => (a.paidAt < b.paidAt ? 1 : a.paidAt > b.paidAt ? -1 : (a.id < b.id ? 1 : -1)));
    imports = imps.sort((a, b) => b.importedAt - a.importedAt);
    const sMap = new Map(settingsRows.map((r) => [r.key, r.value]));
    brands = sanitizeBrands(sMap.get('brands'));
    reactions.load(rcs, sMap.get('reactSeries'));
    top.load(sMap.get('topSeen'));
    const savedUi = sMap.get('ui');
    ui = { mask: !!(savedUi && savedUi.mask) };
    const ign = sMap.get('workSuggestIgnore');
    suggestIgnore = Array.isArray(ign) ? ign.filter((s) => typeof s === 'string') : [];
    const cign = sMap.get('custSuggestIgnore');
    custSuggestIgnore = Array.isArray(cign) ? cign.filter((s) => typeof s === 'string') : [];
    const bi = sMap.get('backup');
    backupInfo = { lastExportAt: Number(bi && bi.lastExportAt) || 0 };
    costs = sanitizeCosts(sMap.get('costs'));
    membership = sanitizeMembership(sMap.get('membership'));
    profiles = new Map(profs.map((p) => [p.id, p]));
  }

  /* ===================== ファン：スキの記録・メンバーシップ（2026-11-29） ===================== */
  // スキの記録は、SIDE-OPS本体のメールの通知（js/mail-notify.js）が本文の冒頭から取り出して受け渡し箱に貯めたもの。
  // RECON を開くと本体に「渡して」と頼み、受け取って保存したら「受け取った」と返す（本体は箱から消す）
  const LIKE_NAME_MAX = 40;
  const LIKE_TITLE_MAX = 200;
  const MEMBER_MAX = 5000;
  const SNAPSHOT_MAX = 200;
  let likeStatus = null; // 本体のメールの通知の状況（この端末の分。保存しない）
  function setLikeStatus(s) {
    if (!s || typeof s !== 'object') return;
    const n = (v, max) => (Number.isFinite(v) && v > 0 ? Math.min(Math.floor(v), max) : 0);
    likeStatus = { enabled: s.enabled === true, loginLost: s.loginLost === true, lastCheckAt: n(s.lastCheckAt, 8e15), missed: n(s.missed, 9999), missDays: n(s.missDays, 365) || 30 };
    renderFans();
  }
  // スキの受け取りの状況：最後に受け取った日時・読み取れなかった数・止まっているときの知らせ
  function likeStatusEls() {
    const fmt = (t) => new Date(t).toLocaleString('ja-JP', { year: 'numeric', month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    const out = [];
    const line = el('p', 'field-hint', `最後に受け取ったスキ：${likes.length ? fmt(likes[0].at) : 'まだありません'}`);
    line.id = 'likeStatus';
    out.push(line);
    if (!likeStatus) return out;
    if (likeStatus.lastCheckAt) line.textContent += `　／　最後にメールを確かめた：${fmt(likeStatus.lastCheckAt)}（この端末）`;
    const warn = (t) => out.push(el('p', 'field-hint fans-warn', t));
    if (!likeStatus.enabled) warn('⚠ この端末では、メールの通知の「新着を確かめる」が入っていません。スキは記録されません（☁ → メールの通知）。');
    else if (likeStatus.loginLost) warn('⚠ Outlookのログインが切れていて、スキの受け取りが止まっています（☁ → メールの通知 →「ログインし直す」）。');
    if (likeStatus.missed) warn(`⚠ 記事名を読み取れなかったスキ・高評価のメール：${likeStatus.missed}通（直近${likeStatus.missDays}日・この端末）。noteのメールの文面が変わったのかもしれません。☁ → メールの通知 → 定型文変換の「試してみる」に件名と本文を貼ると確かめられます。`);
    return out;
  }
  function validLike(x) {
    if (!x || typeof x !== 'object' || typeof x.id !== 'string' || !/^mail:.{1,210}$/.test(x.id)) return null;
    const t = Date.parse(x.at);
    const name = typeof x.name === 'string' ? x.name.trim().slice(0, LIKE_NAME_MAX) : '';
    const title = typeof x.title === 'string' ? x.title.trim().slice(0, LIKE_TITLE_MAX) : '';
    if (!Number.isFinite(t) || !name || !title) return null;
    const date = localYmd(new Date(t));
    return { id: x.id, at: new Date(t).toISOString(), date, ym: date.slice(0, 7), name, nameKey: normKey(name), title, titleKey: normKey(title), createdAt: Date.now() };
  }
  // kind：'likes'＝スキ／'rates'＝高評価（形は同じで、しまう場所だけが違う）
  // 本体は返事を受け取るたびに残りを送り直すので、前の保存が終わる前に同じ記録がまた届く。必ず1つずつ順に処理する（重ねて数えない。2027-01-02）
  let receiving = Promise.resolve();
  function receiveLikes(items, kind) { receiving = receiving.then(() => receiveNow(items, kind)).catch((e) => console.error(e)); return receiving; }
  async function receiveNow(items, kind) {
    if (!db || !Array.isArray(items)) return;
    const isRate = kind === 'rates';
    const cur = isRate ? rates : likes;
    const have = new Set(cur.map((x) => x.id));
    // メールをフォルダへ移して戻すと id が変わるので、時刻・人・記事が同じものも「もう持っている」とみなす
    const sameKey = (x) => `${x.at}\n${x.nameKey}\n${x.titleKey}`;
    const haveSame = new Set(cur.map(sameKey));
    const ack = [];
    const fresh = [];
    items.slice(0, 1000).forEach((raw) => {
      if (raw && typeof raw.id === 'string' && have.has(raw.id)) { ack.push(raw.id); return; } // もう持っている：受け取った扱い
      const v = validLike(raw);
      if (!v) { if (raw && typeof raw.id === 'string') ack.push(raw.id); return; } // 形の合わないものは捨てる（箱に残し続けない）
      if (haveSame.has(sameKey(v))) { ack.push(v.id); return; }
      haveSame.add(sameKey(v));
      fresh.push(v);
    });
    if (fresh.length) {
      try {
        const store = isRate ? S_RATES : S_LIKES;
        const tx = requireDb().transaction(store, 'readwrite');
        const done = txDone(tx);
        fresh.forEach((v) => tx.objectStore(store).put(v));
        await done;
        fresh.forEach((v) => ack.push(v.id));
        const now = isRate ? rates : likes, ids = new Set(now.map((x) => x.id)); // 保存の間に読み込み直していることもあるので、足す直前にもう一度見る
        const next = now.concat(fresh.filter((x) => !ids.has(x.id))).sort((a, b) => (a.at < b.at ? 1 : -1));
        if (isRate) rates = next; else likes = next;
        renderFans();
        if (isRate) reactions.render();
        top.render();
      } catch (e) {
        console.error('スキ・高評価の記録を保存できませんでした', e);
        return; // 返事をしない＝本体の箱に残る（次に開いたときにもう一度）
      }
    }
    if (ack.length && window.parent !== window) {
      const targetOrigin = location.origin && location.origin !== 'null' ? location.origin : '*';
      window.parent.postMessage({ type: 'sideops:inbox-ack', version: 1, kind: isRate ? 'rates' : 'likes', ids: ack }, targetOrigin);
    }
  }
  window.addEventListener('message', (e) => {
    if (window.parent === window || e.source !== window.parent) return;
    const m = e.data;
    if (m && m.type === 'sideops:inbox' && m.version === 1 && m.kind === 'likes') { setLikeStatus(m.status); receiveLikes(m.items, 'likes'); }
    if (m && m.type === 'sideops:inbox' && m.version === 1 && m.kind === 'rates') receiveLikes(m.items, 'rates');
  });
  function requestLikes() {
    if (window.parent === window) return;
    const targetOrigin = location.origin && location.origin !== 'null' ? location.origin : '*';
    window.parent.postMessage({ type: 'sideops:inbox-request', version: 1, kind: 'likes' }, targetOrigin);
  }

  // ---- メンバーシップの一覧（noteの「メンバー一覧」CSV） ----
  // 取り込むのは 会員No・noteID・名前・プラン・公開メンバー だけ（email・SNSの列は読まない＝持たない）
  const MEMBER_COLS = { no: '会員No', noteId: 'noteID', name: '名前', plan: 'プラン', public: '公開メンバー' };
  function sanitizeMembership(v) {
    const snaps = v && Array.isArray(v.snapshots) ? v.snapshots : [];
    return {
      snapshots: snaps.filter((s) => s && /^\d{4}-\d{2}-\d{2}$/.test(s.date) && Array.isArray(s.members)).slice(-SNAPSHOT_MAX).map((s) => ({
        date: s.date, importedAt: Number(s.importedAt) || 0, fileName: typeof s.fileName === 'string' ? s.fileName.slice(0, 200) : '',
        members: s.members.filter((m) => m && typeof m.noteId === 'string' && m.noteId).slice(0, MEMBER_MAX).map((m) => ({
          no: Number.isInteger(m.no) ? m.no : null, noteId: m.noteId.slice(0, NOTE_ID_MAX), name: typeof m.name === 'string' ? m.name.slice(0, 100) : '',
          plan: typeof m.plan === 'string' ? m.plan.slice(0, 60) : '', public: m.public === true,
        })),
      })).sort((a, b) => (a.date < b.date ? -1 : 1)),
    };
  }
  // 見出しが会員No・noteIDならメンバー一覧として読む。違えば null（販売履歴として読む）
  function parseMemberCsv(buf, fileName) {
    const decoded = decodeBuffer(buf, null);
    const parsed = Papa.parse(decoded.text, { skipEmptyLines: 'greedy', delimitersToGuess: [',', '\t', ';'] });
    const rows = parsed.data || [];
    if (!rows.length) return null;
    const head = rows[0].map((h) => normHeader(h));
    const idx = {};
    Object.keys(MEMBER_COLS).forEach((k) => { idx[k] = head.indexOf(normHeader(MEMBER_COLS[k])); });
    if (idx.no < 0 || idx.noteId < 0) return null;
    const members = [];
    const issues = [];
    const seen = new Set();
    rows.slice(1).forEach((r, i) => {
      const noteId = String(r[idx.noteId] || '').trim().replace(/^@/, '');
      if (!noteId) { issues.push(`${i + 2}行目：noteIDが空です`); return; }
      if (!/^[A-Za-z0-9_\-.]{1,64}$/.test(noteId)) { issues.push(`${i + 2}行目：noteIDの形が違います`); return; }
      if (seen.has(noteId)) { issues.push(`${i + 2}行目：同じnoteIDが2回あります（${noteId}）`); return; }
      seen.add(noteId);
      const no = parseInt(nfkc(r[idx.no] || '').trim(), 10);
      members.push({
        no: Number.isInteger(no) ? no : null, noteId,
        name: idx.name >= 0 ? cleanName(r[idx.name]).slice(0, 100) : '',
        plan: idx.plan >= 0 ? cleanName(r[idx.plan]).slice(0, 60) : '',
        public: idx.public >= 0 ? /^(true|1|はい|公開)$/i.test(String(r[idx.public] || '').trim()) : false,
      });
    });
    const m = String(fileName || '').match(/(20\d{2})(\d{2})(\d{2})/);
    const guess = m && !isNaN(Date.parse(`${m[1]}-${m[2]}-${m[3]}`)) ? `${m[1]}-${m[2]}-${m[3]}` : localYmd(new Date());
    return { fileName: String(fileName || '').slice(0, 200), members: members.slice(0, MEMBER_MAX), issues, date: guess };
  }
  function memberDiff(prev, cur) {
    const p = new Map((prev ? prev.members : []).map((m) => [m.noteId, m]));
    const c = new Map(cur.members.map((m) => [m.noteId, m]));
    return {
      joined: cur.members.filter((m) => !p.has(m.noteId)),
      left: (prev ? prev.members : []).filter((m) => !c.has(m.noteId)),
      changed: cur.members.filter((m) => p.has(m.noteId) && p.get(m.noteId).plan !== m.plan),
    };
  }
  function prevSnapshotBefore(date) {
    const list = membership.snapshots.filter((s) => s.date < date);
    return list.length ? list[list.length - 1] : null;
  }
  function planCounts(members) {
    const m = new Map();
    members.forEach((x) => m.set(x.plan || '（プランなし）', (m.get(x.plan || '（プランなし）') || 0) + 1));
    return Array.from(m).sort((a, b) => b[1] - a[1]);
  }
  function shownMember(m) { return ui.mask ? '会員 ' + shortHash(m.noteId) : `${m.name || '（名前なし）'}（@${m.noteId}）`; }
  function renderMemberPreview() {
    const pv = memberPreview;
    if (!pv) return;
    $('mpFile').textContent = pv.fileName;
    const dateInp = $('mpDate');
    if (document.activeElement !== dateInp) dateInp.value = pv.date;
    const prev = prevSnapshotBefore(pv.date);
    const diff = memberDiff(prev, pv);
    const same = membership.snapshots.find((s) => s.date === pv.date);
    const box = $('mpSummary');
    box.textContent = '';
    const add = (k, v) => box.append(el('dt', '', k), el('dd', 'num', v));
    add('メンバー', `${pv.members.length}人`);
    planCounts(pv.members).forEach(([plan, n]) => add('　' + plan, `${n}人`));
    add('比べる相手', prev ? `${prev.date}（${prev.members.length}人）` : 'なし（初めての取込）');
    if (prev) { add('新しく参加', `${diff.joined.length}人`); add('いなくなった', `${diff.left.length}人`); add('プランを変えた', `${diff.changed.length}人`); }
    $('mpNote').textContent = (same ? `※ ${pv.date} の一覧はもう取り込んであります。取り込むと置き換えます。` : '')
      + (pv.issues.length ? ` 読めなかった行：${pv.issues.slice(0, 5).join('／')}${pv.issues.length > 5 ? ' ほか' : ''}` : '')
      + ' 取り込むのは会員No・noteID・名前・プラン・公開かどうかだけです（メールアドレスやSNSの列は保存しません）。';
    $('mpCommit').disabled = !pv.members.length || !/^\d{4}-\d{2}-\d{2}$/.test(pv.date);
  }
  async function commitMembers() {
    const pv = memberPreview;
    if (!pv || !pv.members.length) return;
    const snap = { date: pv.date, importedAt: Date.now(), fileName: pv.fileName, members: pv.members };
    const next = { snapshots: membership.snapshots.filter((s) => s.date !== pv.date).concat([snap]).sort((a, b) => (a.date < b.date ? -1 : 1)).slice(-SNAPSHOT_MAX) };
    try { await putOne(S_SETTINGS, { key: 'membership', value: next }); } catch (e) { console.error(e); showToast('取り込めませんでした。何も保存されていません。', true); return; }
    membership = next;
    memberPreview = null;
    closeModal('memberOverlay');
    renderAll();
    showToast(`メンバー一覧（${snap.date}・${snap.members.length}人）を取り込みました`);
    switchTab('fans');
  }

  // ---- 反応のタブ（recon-reactions.js） ----
  const reactions = window.ReconReactions.create({
    $, el, yen, normKey,
    today: () => localYmd(new Date()),
    brands: () => brands, rates: () => ratesOnce(),
    shownName: (n) => shownBuyer(n, 'unmatched'),
    toast: showToast, confirm: (m, ok) => confirmDialog(m, ok), open: (id) => openModal(id), close: (id) => closeModal(id),
    put: (rec) => putOne(S_REACT, rec),
    del: (id) => { const tx = requireDb().transaction(S_REACT, 'readwrite'); tx.objectStore(S_REACT).delete(id); return txDone(tx); },
    putSeries: (v) => putOne(S_SETTINGS, { key: 'reactSeries', value: v }),
    changed: () => renderBackupAlert(),
    openOwner: (app, item) => openOwner(app, item),
  });
  // ---- TOP のタブと、取引履歴のグラフ（recon-top.js） ----
  function openGuests() { switchTab('customers'); const b = $('pendingBlock'); if (b.tagName === 'DETAILS') b.open = true; else { const d = b.closest('details'); if (d) d.open = true; } b.scrollIntoView({ block: 'start' }); }
  const counted = (list) => list.filter((t) => t.kind !== 'ignore');
  const top = window.ReconTop.create({
    $, el, yen, shiftYm, fmtYm, ymd: localYmd,
    today: () => localYmd(new Date()),
    txs: () => txAll, brands: () => brands, imports: () => imports, likes: () => likes, rates: () => ratesOnce(),
    reactions: () => reactions, backup: () => backupStatus(),
    pending: () => buildCustomerGroups(txAll).pending.length,
    works: (list) => Array.from(buildWorkGroups(list).values()),
    customers: (list) => Array.from(buildCustomerGroups(counted(list)).groups.values()),
    shownName: (n) => shownName(n),
    go: (to) => { if (to === 'guests') openGuests(); else if (to === 'backup') exportBackup(); else switchTab(to); },
    openTx: (ym, brand) => openTxMonth(ym, brand),
    openWorkTx: (g, fp) => openTxForWork(g, fp),
    openWorks: (ym, brand) => { $('wBrand').value = brand; $('wPeriod').value = 'm:' + ym; switchTab('works'); },
    monthTable: (box) => renderMonthTable(box), renderTx: () => renderTx(),
    putSeen: (v) => putOne(S_SETTINGS, { key: 'topSeen', value: v }), toast: showToast,
  });
  // ---- ファンの画面 ----
  let fansWho = 'all'; // よくスキをくれる人：'all'＝全員／'buyer'＝購入あり／'none'＝購入なし（開き直すと全員に戻る）
  function renderFans() {
    const box = $('fansInner');
    if (!box) return;
    box.textContent = '';
    const item = (label, value, cls) => { const s = el('span', cls || '', label); s.append(el('b', 'num', value)); return s; };
    const buyers = new Set();
    txAll.forEach((t) => { if (t.kind === 'sale' && t.buyerStatus !== 'unidentifiable') buyers.add(t.buyerKey); });
    // 顧客にまとめた人・特定したゲストは、顧客の名前でも見る
    buildCustomerGroups(txAll).groups.forEach((g) => { if (g.sales && g.name) buyers.add(normKey(g.name)); });
    const readerIds = new Set(Array.from(readersById.values()).map((r) => r.noteId).filter(Boolean));

    // メンバーシップ
    const sec1 = el('section', 'fans-sec');
    sec1.append(el('h3', 'fans-h', 'メンバーシップ'));
    const snaps = membership.snapshots;
    if (!snaps.length) {
      sec1.append(el('p', 'field-hint', 'noteの「メンバー一覧」CSVを「データ取込」タブで読み込むと、取り込むたびの差から入退会の推移を出します（販売履歴のCSVと同じ場所に入れれば、見出しで見分けます）。'));
    } else {
      const last = snaps[snaps.length - 1];
      const prev = snaps.length > 1 ? snaps[snaps.length - 2] : null;
      const diff = memberDiff(prev, last);
      const sum = el('div', 'tx-summary works-summary');
      sum.append(item(`${last.date} 時点`, `${last.members.length}人`, 'is-net'));
      planCounts(last.members).forEach(([plan, n]) => sum.append(item(plan, `${n}人`)));
      if (prev) sum.append(item('前回から', `+${diff.joined.length} / −${diff.left.length}`));
      sec1.append(sum);
      const wrap = el('div', 'table-wrap');
      const table = el('table', 'mtable');
      const hr = el('tr');
      ['取り込んだ日', '人数', '参加', '退会', 'プラン変更'].forEach((h) => hr.append(el('th', '', h)));
      const thead = el('thead'); thead.append(hr);
      const tbody = el('tbody');
      snaps.slice().reverse().forEach((s, i, arr) => {
        const p = arr[i + 1] || null;
        const d = memberDiff(p, s);
        const tr = el('tr');
        tr.append(el('td', '', s.date), el('td', 'num is-total', `${s.members.length}人`), el('td', 'num', p ? `+${d.joined.length}` : '—'), el('td', 'num' + (d.left.length ? ' is-neg' : ''), p ? `−${d.left.length}` : '—'), el('td', 'num', p ? String(d.changed.length) : '—'));
        tbody.append(tr);
      });
      table.append(thead, tbody);
      wrap.append(table);
      sec1.append(wrap);
      if (prev && (diff.joined.length || diff.left.length)) {
        const ul = el('ul', 'fans-list');
        diff.joined.forEach((m) => ul.append(el('li', 'is-join', `参加：${shownMember(m)}・${m.plan}${readerIds.has(m.noteId) ? '・購入あり' : ''}`)));
        diff.left.forEach((m) => ul.append(el('li', 'is-left', `退会：${shownMember(m)}・${m.plan}`)));
        sec1.append(el('div', 'field-hint', `前回（${prev.date}）からの入れ替わり`), ul);
      }
      sec1.append(el('p', 'field-hint', '退会は「前回の一覧にいて、今回の一覧にいない人」です。取り込む間隔があくと、その間に入って抜けた人は分かりません。'));
    }
    box.append(sec1);

    // スキ
    const sec2 = el('section', 'fans-sec');
    sec2.append(el('h3', 'fans-h', 'スキ'), ...likeStatusEls());
    if (!likes.length) {
      sec2.append(el('p', 'field-hint', 'SIDE-OPS本体の「メールの通知」でnoteのスキのメールを受け取ると、だれがどの記事にスキしたかがここに貯まります（☁ → メールの通知 → 定型文変換で「スキとしてRECONに記録」が付いたルール）。前に届いた分は、☁ → メールの通知 →「過去のスキ・高評価をRECONに入れる」で入れられます。'));
      box.append(sec2, ratesSection(buyers));
      return;
    }
    const cur = localYmd(new Date()).slice(0, 7);
    const prevYm = shiftYm(cur, -1);
    const sum = el('div', 'tx-summary works-summary');
    sum.append(item('今月', `${likes.filter((x) => x.ym === cur).length}件`, 'is-net'), item('先月', `${likes.filter((x) => x.ym === prevYm).length}件`), item('記録の全件', `${likes.length}件`), item('人数', `${new Set(likes.map((x) => x.nameKey)).size}人`));
    sec2.append(sum);
    const rank = (keyOf, labelOf, keep) => {
      const m = new Map();
      likes.forEach((x) => { const k = keyOf(x); const g = m.get(k) || { label: labelOf(x), n: 0, last: x.date }; g.n++; if (x.date > g.last) g.last = x.date; m.set(k, g); });
      return Array.from(m.entries()).filter(([k]) => !keep || keep(k)).sort((a, b) => b[1].n - a[1].n || (a[1].last < b[1].last ? 1 : -1)).slice(0, 20);
    };
    const grid = el('div', 'fans-grid');
    const people = el('div', 'fans-col');
    people.append(el('div', 'fans-sub', 'よくスキをくれる人（上位20）'));
    const likers = new Set(likes.map((x) => x.nameKey));
    const nBuyer = Array.from(likers).filter((k) => buyers.has(k)).length;
    const seg = el('div', 'fans-who');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', 'よくスキをくれる人の絞り込み');
    [['all', '全員', likers.size], ['buyer', '購入あり', nBuyer], ['none', '購入なし', likers.size - nBuyer]].forEach(([v, label, n]) => {
      const b = el('button', 'fans-who-btn', `${label} ${n}人`);
      b.type = 'button';
      b.dataset.who = v;
      b.setAttribute('aria-pressed', String(fansWho === v));
      b.addEventListener('click', () => { fansWho = v; renderFans(); const nb = box.querySelector(`.fans-who-btn[data-who="${v}"]`); if (nb) nb.focus({ preventScroll: true }); });
      seg.append(b);
    });
    people.append(seg);
    const pl = el('ol', 'fans-rank');
    const top = rank((x) => x.nameKey, (x) => x.name, fansWho === 'all' ? null : (k) => buyers.has(k) === (fansWho === 'buyer'));
    if (!top.length) people.append(el('p', 'field-hint', fansWho === 'buyer' ? '購入が確認できた人からのスキは、まだありません。' : '当てはまる人はいません。'));
    top.forEach(([k, g]) => {
      const li = el('li');
      li.append(el('span', 'fans-name', shownBuyer(g.label, 'unmatched')), el('span', 'num', `${g.n}回`));
      if (buyers.has(k)) li.append(el('span', 'fans-tag', '購入あり'));
      pl.append(li);
    });
    people.append(pl);
    const arts = el('div', 'fans-col');
    arts.append(el('div', 'fans-sub', 'スキの多い記事（上位20）'));
    const al = el('ol', 'fans-rank');
    rank((x) => x.titleKey, (x) => x.title).forEach(([, g]) => {
      const li = el('li');
      li.append(el('span', 'fans-name', g.label), el('span', 'num', `${g.n}件`));
      al.append(li);
    });
    arts.append(al);
    grid.append(people, arts);
    sec2.append(grid, el('p', 'field-hint', '「購入あり」は、販売履歴か顧客に同じ名前の購入者がいる人です（同じ表示名の別人は見分けられません）。「購入なし」は購入が確認できていない人で、別の名前で買った人や、まだ特定していないゲストも入ります。'));
    box.append(sec2, ratesSection(buyers));
  }
  // 高評価：有料記事を読んだ人が付けるもの。数が少ないので、順位ではなく新しい順に出す
  // 同じ人が同じ記事に付け直すと、メールがもう1通来る。高評価は1人1記事1つなので、新しいほうだけを数える（名前で見分けられない「ゲスト」などはまとめない）
  function ratesOnce() {
    const seen = new Set();
    return rates.filter((x) => { if (SB.isGeneric(x.name)) return true; const k = `${x.nameKey}\n${x.titleKey}`; if (seen.has(k)) return false; seen.add(k); return true; });
  }
  function ratesSection(buyers) {
    const rates = ratesOnce();
    const sec = el('section', 'fans-sec');
    sec.id = 'ratesSec';
    sec.append(el('h3', 'fans-h', `高評価（${rates.length}件）`));
    if (!rates.length) { sec.append(el('p', 'field-hint', 'noteの「記事が高評価されました！」のメールから、だれがどの記事に付けたかを記録します。前に届いた分は、☁ → メールの通知 →「過去のスキ・高評価をRECONに入れる」で入れられます。')); return sec; }
    const grid = el('div', 'fans-grid');
    const col = (title, rows) => { const d = el('div', 'fans-col'), ol = el('ol', 'fans-rank'); rows.forEach((r) => { const li = el('li'); li.append(...r); ol.append(li); }); d.append(el('div', 'fans-sub', title), ol); return d; };
    const count = (keyOf) => { const m = new Map(); rates.forEach((x) => { const k = keyOf(x), g = m.get(k) || { x, n: 0 }; g.n++; m.set(k, g); }); return Array.from(m.values()).sort((a, b) => b.n - a.n).slice(0, 20); };
    const tag = (x) => (buyers.has(x.nameKey) ? [el('span', 'fans-tag', '購入あり')] : []);
    const title = (x) => { const s = el('span', 'fans-name', x.title); s.title = x.title; return s; };
    grid.append(
      col('高評価をくれた人（上位20）', count((x) => x.nameKey).map((g) => [el('span', 'fans-name', shownBuyer(g.x.name, 'unmatched')), el('span', 'num', `${g.n}回`), ...tag(g.x)])),
      col('高評価の多い記事（上位20）', count((x) => x.titleKey).map((g) => [title(g.x), el('span', 'num', `${g.n}件`)])));
    const late = el('details', 'rx-hist');
    late.append(el('summary', '', '新しい順に見る（50件まで）'), col('', rates.slice(0, 50).map((x) => [el('span', 'num', x.date), title(x), el('span', '', shownBuyer(x.name, 'unmatched'))])));
    sec.append(grid, late);
    return sec;
  }

  /* ===================== コスト・手数料（INTELの純利益用） ===================== */
  const RE_YM = /^\d{4}-(0[1-9]|1[0-2])$/;
  function sanitizeFeeRate(v) {
    const n = Number(v);
    return v !== null && v !== '' && Number.isFinite(n) && n >= 0 && n <= FEE_RATE_MAX ? Math.round(n * 10) / 10 : null;
  }
  function sanitizeCosts(v) {
    const src = v && typeof v === 'object' ? v : {};
    const items = (Array.isArray(src.items) ? src.items : []).filter((x) => x && typeof x.id === 'string' && RE_YM.test(x.ym)
      && typeof x.name === 'string' && Number.isInteger(x.amount) && x.amount >= 0 && x.amount <= COST_AMOUNT_MAX)
      .slice(0, COST_ITEMS_MAX)
      .map((x) => ({ id: x.id, ym: x.ym, name: x.name.slice(0, COST_NAME_MAX), amount: x.amount, createdAt: Number(x.createdAt) || 0 }));
    return { feeRate: sanitizeFeeRate(src.feeRate), items };
  }
  async function saveCosts() { await putOne(S_SETTINGS, { key: 'costs', value: costs }); }
  function costOfMonth(ym) { return costs.items.reduce((s, x) => s + (x.ym === ym ? x.amount : 0), 0); }
  function feeOf(net) { return costs.feeRate == null || net <= 0 ? 0 : Math.round(net * costs.feeRate / 100); }
  function localYmd(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`; }
  function shiftYm(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}`;
  }
  function netOfMonth(ym) { return txAll.reduce((s, t) => s + (t.ym === ym && t.kind !== 'ignore' ? (t.amount || 0) : 0), 0); }

  /* ===================== INTEL連携（本体へ要約を送る） ===================== */
  // 送るのは月別×ブランドの差引合計・今月と前月の日別合計・ブランドの表示名（別名）と色・最終取込日・コストの月合計・手数料率だけ。
  // 本体は Stage に開いているのが RECON のときだけ受け付けて保存する（js/main.js「INTEL」）
  function intelLabelOf(b, i) { return (b.intelLabel || '').trim() || `名義${i + 1}`; }
  function buildIntelFeed() {
    const today = localYmd(new Date());
    const curYm = today.slice(0, 7);
    const prevYm = shiftYm(curYm, -1);
    const oldest = shiftYm(curYm, -(INTEL_FEED_MONTHS - 1));
    const months = new Map();
    const daily = { [curYm]: new Array(31).fill(0), [prevYm]: new Array(31).fill(0) };
    const monthOf = (ym) => {
      if (!months.has(ym)) months.set(ym, { ym, total: 0, byBrand: {}, cost: 0 });
      return months.get(ym);
    };
    txAll.forEach((t) => {
      if (t.kind === 'ignore' || !RE_YM.test(t.ym) || t.ym < oldest || t.ym > curYm) return;
      const a = t.amount || 0;
      const m = monthOf(t.ym);
      m.total += a;
      m.byBrand[t.brand] = (m.byBrand[t.brand] || 0) + a;
      const day = Number(String(t.date).slice(8, 10));
      if (daily[t.ym] && day >= 1 && day <= 31) daily[t.ym][day - 1] += a;
    });
    costs.items.forEach((x) => { if (x.ym >= oldest && x.ym <= curYm) monthOf(x.ym).cost += x.amount; });
    const lastImport = new Map();
    imports.forEach((imp) => {
      const d = localYmd(new Date(imp.importedAt));
      if (!lastImport.has(imp.brand) || lastImport.get(imp.brand) < d) lastImport.set(imp.brand, d);
    });
    return {
      today, curYm, prevYm, hasData: txAll.length > 0, feeRate: costs.feeRate,
      months: Array.from(months.values()).sort((a, b) => (a.ym < b.ym ? 1 : -1)),
      daily,
      brands: brands.map((b, i) => ({ id: b.id, label: intelLabelOf(b, i), color: b.color, lastImport: lastImport.get(b.id) || '' })),
      // バックアップ忘れ（LOGパネル用。2026-11-26）：base＝日数を数え始める時刻（手作業のデータがなければ0＝知らせない）
      backup: (() => { const since = manualDataSince(); return { base: since ? (backupInfo.lastExportAt || since) : 0, last: backupInfo.lastExportAt || 0, alertDays: BACKUP_WARN_DAYS }; })(),
    };
  }
  let intelFeedTimer = null;
  function scheduleIntelFeed() {
    if (window.parent === window) return; // SIDE-OPSの外で開いているときは送らない
    clearTimeout(intelFeedTimer);
    intelFeedTimer = setTimeout(() => {
      try {
        const targetOrigin = location.origin && location.origin !== 'null' ? location.origin : '*';
        window.parent.postMessage({ type: 'sideops:panel-feed', version: 1, panel: 'intel', feed: 'sales', data: buildIntelFeed() }, targetOrigin);
      } catch (e) { console.error('INTELへの送信に失敗しました', e); }
    }, 200);
  }

  // LOGパネルへの知らせ（2026-11-26）。文面は本体が決まった型で組み立てる。送るのは種類・件数・INTEL用の表示名だけ（購入者名・作品名は送らない）
  function postLogEvent(kind, extra) {
    if (window.parent === window) return;
    try {
      const targetOrigin = location.origin && location.origin !== 'null' ? location.origin : '*';
      window.parent.postMessage({ type: 'sideops:log-event', version: 1, kind, ...extra }, targetOrigin);
    } catch (e) { console.error('LOGへの送信に失敗しました', e); }
  }

  function costMonthChoices() {
    const cur = localYmd(new Date()).slice(0, 7);
    const set = new Set();
    for (let i = 0; i < INTEL_FEED_MONTHS; i++) set.add(shiftYm(cur, -i));
    costs.items.forEach((x) => set.add(x.ym));
    return Array.from(set).sort().reverse();
  }
  function renderCostModal() {
    const sel = $('costMonth');
    const keep = sel.value || localYmd(new Date()).slice(0, 7);
    sel.textContent = '';
    costMonthChoices().forEach((ym) => {
      const o = el('option', '', fmtYm(ym) + (costOfMonth(ym) ? `（${yen(costOfMonth(ym))}）` : ''));
      o.value = ym;
      sel.append(o);
    });
    sel.value = keep;
    if (!sel.value) sel.selectedIndex = 0;
    const ym = sel.value;
    const fr = $('costFeeRate');
    if (document.activeElement !== fr) fr.value = costs.feeRate == null ? '' : String(costs.feeRate);

    const net = netOfMonth(ym);
    const fee = feeOf(net);
    const cost = costOfMonth(ym);
    const sum = $('costSummary');
    sum.textContent = '';
    const add = (k, v, cls) => { sum.append(el('dt', '', k), el('dd', 'num' + (cls ? ' ' + cls : ''), v)); };
    add('売上（差引・税込）', yen(net));
    add('手数料（概算）', costs.feeRate == null ? '未設定' : `−${yen(fee)}（${costs.feeRate}%）`);
    add('コスト', cost ? '−' + yen(cost) : yen(0));
    add('純利益', yen(net - fee - cost), net - fee - cost < 0 ? 'is-neg' : 'is-net');

    const box = $('costRows');
    box.textContent = '';
    const rows = costs.items.filter((x) => x.ym === ym).sort((a, b) => a.createdAt - b.createdAt);
    if (!rows.length) box.append(el('div', 'hist-empty', 'この月のコストはまだありません。'));
    rows.forEach((x) => {
      const row = el('div', 'cost-row');
      row.append(el('span', 'cost-name', x.name), el('span', 'cost-amount num', yen(x.amount)));
      const del = el('button', 'btn danger', '削除');
      del.type = 'button';
      del.addEventListener('click', async () => {
        const ok = await confirmDialog(`${fmtYm(ym)}のコスト「${x.name}」（${yen(x.amount)}）を削除しますか？`, '削除する');
        if (!ok) return;
        costs.items = costs.items.filter((c) => c.id !== x.id);
        await persistCosts();
      });
      row.append(del);
      box.append(row);
    });
    const prevYm = shiftYm(ym, -1);
    const prevCount = costs.items.filter((x) => x.ym === prevYm).length;
    $('costCopyPrev').disabled = !prevCount;
    $('costCopyPrev').textContent = prevCount ? `${fmtYm(prevYm)}の項目をコピー（${prevCount}件）` : `${fmtYm(prevYm)}の項目はありません`;
  }
  async function persistCosts() {
    try { await saveCosts(); } catch (e) { console.error('コストの保存に失敗しました', e); showToast('コストを保存できませんでした', true); }
    renderCostModal();
    renderBackupAlert();
    scheduleIntelFeed();
  }
  function parseCostAmount(v) {
    const s = nfkc(v).replace(/[,，円\s]/g, '');
    if (!/^\d+$/.test(s)) return null;
    const n = Number(s);
    return Number.isSafeInteger(n) && n <= COST_AMOUNT_MAX ? n : null;
  }
  async function addCost() {
    const ym = $('costMonth').value;
    const name = cleanName($('costName').value).slice(0, COST_NAME_MAX);
    const amount = parseCostAmount($('costAmount').value);
    const err = $('costError');
    if (!RE_YM.test(ym)) { err.textContent = '月を選んでください'; return; }
    if (!name) { err.textContent = '項目の名前を入れてください（例：素材サイト、広告）'; return; }
    if (amount === null) { err.textContent = `金額は0〜${yen(COST_AMOUNT_MAX)}の整数で入れてください`; return; }
    if (costs.items.length >= COST_ITEMS_MAX) { err.textContent = `コストは${COST_ITEMS_MAX}件までです`; return; }
    err.textContent = '';
    costs.items.push({ id: 'c_' + Date.now().toString(36) + randId(4), ym, name, amount, createdAt: Date.now() });
    $('costName').value = '';
    $('costAmount').value = '';
    await persistCosts();
    showToast(`${fmtYm(ym)}に「${name}」${yen(amount)}を追加しました`);
  }
  async function copyPrevCosts() {
    const ym = $('costMonth').value;
    const prevYm = shiftYm(ym, -1);
    const have = new Set(costs.items.filter((x) => x.ym === ym).map((x) => normKey(x.name)));
    const add = costs.items.filter((x) => x.ym === prevYm && !have.has(normKey(x.name)));
    if (!add.length) { showToast('コピーする項目はありません（同じ名前の項目はすでにあります）'); return; }
    if (costs.items.length + add.length > COST_ITEMS_MAX) { showToast(`コストは${COST_ITEMS_MAX}件までです`, true); return; }
    const now = Date.now();
    add.forEach((x, i) => costs.items.push({ id: 'c_' + (now + i).toString(36) + randId(4), ym, name: x.name, amount: x.amount, createdAt: now + i }));
    await persistCosts();
    showToast(`${add.length}件をコピーしました（同じ名前の項目は飛ばしています）`);
  }
  async function changeFeeRate() {
    const raw = nfkc($('costFeeRate').value).replace(/[%％\s]/g, '');
    const err = $('costError');
    if (raw === '') { costs.feeRate = null; err.textContent = ''; await persistCosts(); return; }
    const v = sanitizeFeeRate(raw);
    if (v === null) { err.textContent = `手数料は0〜${FEE_RATE_MAX}%で入れてください（空欄なら引きません）`; $('costFeeRate').value = costs.feeRate == null ? '' : String(costs.feeRate); return; }
    err.textContent = '';
    costs.feeRate = v;
    await persistCosts();
  }

  async function ensureNoteProfile() {
    const cur = await reqP(requireDb().transaction(S_PROFILES, 'readonly').objectStore(S_PROFILES).get(NOTE_PROFILE_ID));
    if (cur) return;
    const now = Date.now();
    await putOne(S_PROFILES, {
      id: NOTE_PROFILE_ID, platform: PLATFORM_NOTE, name: 'note 記事の販売履歴', builtin: true,
      kindRules: {}, createdAt: now, updatedAt: now,
    });
  }
  function noteKindRules() {
    const p = profiles.get(NOTE_PROFILE_ID);
    const rules = (p && p.kindRules) || {};
    const out = {};
    Object.keys(rules).forEach((k) => { if (KIND_LABEL[rules[k]]) out[k] = rules[k]; });
    return out;
  }

  /* ===================== ブランド ===================== */
  function brandById(id) { return brands.find((b) => b.id === id) || null; }
  function brandInUse(id) { return imports.some((i) => i.brand === id); }
  function brandChip(id) {
    const b = brandById(id);
    const chip = el('span', 'brand-chip');
    const dot = el('i', 'dot');
    if (b && RE_HEX6.test(b.color)) dot.style.background = b.color;
    chip.append(dot, el('span', '', b ? b.name : '（不明なブランド）'));
    return chip;
  }
  function validateBrandName(name, exceptId) {
    const n = String(name || '').trim();
    if (!n) return { ok: false, msg: 'ブランド名を入力してください' };
    if (n.length > BRAND_NAME_MAX) return { ok: false, msg: `ブランド名は${BRAND_NAME_MAX}文字までです` };
    const key = normKey(n).toLowerCase();
    if (brands.some((b) => b.id !== exceptId && normKey(b.name).toLowerCase() === key)) return { ok: false, msg: '同じ名前のブランドがすでにあります' };
    return { ok: true, name: n };
  }
  async function saveBrands() { await putOne(S_SETTINGS, { key: 'brands', value: brands }); }
  async function saveUi() { await putOne(S_SETTINGS, { key: 'ui', value: ui }); }

  /* ===================== 伏せ字 ===================== */
  function shownBuyer(name, status) {
    const s = String(name || '').trim();
    if (!s) return '（名前なし）';
    if (status === 'unidentifiable') return s; // 「ゲスト」等の共通表記は個人を指さない
    if (!ui.mask) return s;
    return '購入者 ' + shortHash(normKey(s));
  }
  function shownIssuer(name) {
    const s = String(name || '').trim();
    if (!s) return '（空欄）';
    return ui.mask ? '●●●（伏せ字）' : s;
  }

  /* ===================== CSVの解析（確認画面の材料づくり） ===================== */
  function locateNoteHeader(data) {
    const limit = Math.min(data.length, HEADER_SEARCH_ROWS);
    let bestMissing = NOTE_REQUIRED.slice();
    for (let i = 0; i < limit; i++) {
      const row = data[i] || [];
      const normed = row.map(normHeader);
      const map = {};
      Object.keys(NOTE_COLUMNS).forEach((field) => {
        const idx = normed.indexOf(normHeader(NOTE_COLUMNS[field]));
        if (idx !== -1) map[field] = idx;
      });
      const missing = NOTE_REQUIRED.filter((f) => map[f] === undefined);
      if (missing.length === 0) {
        const known = new Set(Object.values(NOTE_COLUMNS).map(normHeader));
        const unknown = row.map((h) => String(h == null ? '' : h).replace(/\uFEFF/g, '').trim())
          .filter((h) => h && !known.has(normHeader(h)));
        const headers = row.map((h) => String(h == null ? '' : h).replace(/\uFEFF/g, '').trim());
        return { index: i, map, headers, unknown, missing: [] };
      }
      if (missing.length < bestMissing.length) bestMissing = missing;
    }
    return { index: -1, missing: bestMissing };
  }

  function buildPreview(fileMeta, buf, hash, forcedEncoding, carry) {
    const decoded = decodeBuffer(buf, forcedEncoding);
    const pv = {
      file: fileMeta, buf, hash, encoding: decoded.encoding,
      fatal: [], info: [], headers: [], rows: [], kinds: [], issuers: [],
      period: { from: '', to: '' },
      brandId: carry ? carry.brandId : '',
      kindChoices: {}, excludeErrors: false, crossConfirmed: false,
      // 管理画面との照合：月（YYYY-MM）→ 入力された金額の文字列。文字コードを切り替えても引き継ぐ
      reconInputs: carry && carry.reconInputs ? Object.assign({}, carry.reconInputs) : {}, reconConfirmed: false,
      keyIndex: carry ? carry.keyIndex : null,
      sameFile: null, totals: null, blockers: [],
    };

    const parsed = Papa.parse(decoded.text, { skipEmptyLines: 'greedy', delimitersToGuess: [',', '\t', ';'] });
    const data = parsed.data || [];
    if (!data.length) { pv.fatal.push('ファイルにデータがありません。'); return pv; }

    const head = locateNoteHeader(data);
    if (head.index === -1) {
      const miss = head.missing.map((f) => `「${NOTE_COLUMNS[f]}」`).join('');
      pv.fatal.push(`noteの「記事の販売履歴」CSVの形式と一致しません。\n見つからない列：${miss}\n文字化けしている場合は、文字コードを切り替えてみてください。`);
      return pv;
    }
    pv.headers = head.headers;
    if (head.index > 0) pv.info.push(`見出しは${head.index + 1}行目にありました（それより上の行は読み飛ばしました）。`);
    if (head.unknown.length) pv.info.push(`見慣れない列があります：${head.unknown.map((h) => `「${h}」`).join('')}（取込には使いません。列が増えただけなら問題ありません）`);

    // Papa Parseが検出した引用符の崩れ（行番号つき）
    const quoteErrRows = new Set();
    (parsed.errors || []).forEach((e) => { if (typeof e.row === 'number' && e.type === 'Quotes') quoteErrRows.add(e.row); });

    const maxRequiredIdx = Math.max.apply(null, NOTE_REQUIRED.map((f) => head.map[f]));
    const seenInFile = new Map(); // `${txId}\u0000${kindKey}` → 最初の行番号
    const kindAgg = new Map();
    const issuerSet = new Map();

    for (let i = head.index + 1; i < data.length; i++) {
      const cells = data[i] || [];
      const no = i - head.index; // データの何件目か（見出しを除く）
      const get = (f) => (head.map[f] === undefined ? '' : (cells[head.map[f]] == null ? '' : String(cells[head.map[f]])));
      const errs = [];
      if (quoteErrRows.has(i)) errs.push('引用符（"）の対応が崩れています');
      if (cells.length <= maxRequiredIdx) errs.push('列が足りません（区切りが崩れている可能性）');

      const txId = normKey(get('txId'));
      const dt = parseDateTime(get('paidAt'));
      const price = parseAmount(get('price'));
      const kindText = get('kind').trim();
      const kindKey = normKey(kindText);
      const content = get('content').trim();

      if (!txId) errs.push('取引IDが空です');
      else if (/^\d(?:\.\d+)?E\+?\d+$/i.test(txId)) errs.push('取引IDが「1.2E+11」のような指数表記に崩れています（Excelで開いて上書き保存すると起きます。noteから書き出し直したCSVを使ってください）');
      if (!dt) {
        const rawDt = nfkc(get('paidAt')).trim();
        if (/^\d(?:\.\d+)?E\+?\d+$/i.test(rawDt)) errs.push(`日時が「${short(rawDt, 16)}」のような指数表記に崩れています（Excelで開いて上書き保存すると起きます。noteから書き出し直したCSVを使ってください）`);
        else errs.push(`日時を読み取れません（${short(get('paidAt'), 20) || '空欄'}）`);
      }
      if (!price.ok) errs.push(`販売額を読み取れません（${short(get('price'), 16) || '空欄'}）`);
      else if (!Number.isInteger(price.value)) errs.push('販売額が整数ではありません');
      if (!content) errs.push('コンテンツ名が空です');

      if (!errs.length) {
        const dupKey = txId + '\u0000' + kindKey;
        if (seenInFile.has(dupKey)) errs.push(`ファイル内で同じ取引ID・種別の行が重複しています（${seenInFile.get(dupKey)}件目と同じ）`);
        else seenInFile.set(dupKey, no);
      }

      const raw = {};
      head.headers.forEach((h, idx) => { if (h && h !== '__proto__') raw[h] = cells[idx] == null ? '' : String(cells[idx]); });

      const buyerName = get('buyer').trim();
      const issuer = get('issuer').trim();
      const row = {
        no, errs, raw, txId, kindKey, kindText,
        date: dt ? dt.date : '', ym: dt ? dt.ym : '', iso: dt ? dt.iso : '',
        priceRaw: price.ok ? price.value : 0,
        buyerName, buyerKey: normKey(buyerName), buyerStatus: buyerStatusOf(buyerName),
        content, contentKey: normKey(content), contentType: get('contentType').trim(),
        payMethod: get('payMethod').trim(), taxRate: get('taxRate').trim(),
        priceExTax: parseOptionalAmount(get('priceExTax')), tax: parseOptionalAmount(get('tax')),
        points: parseOptionalAmount(get('points')),
        issuer, issuerRegNo: get('issuerRegNo').trim(),
        status: errs.length ? 'error' : 'new', cross: [], sameTxOtherKind: false,
      };
      pv.rows.push(row);

      if (!errs.length) {
        const k = kindAgg.get(kindKey) || { key: kindKey, text: kindText, count: 0, sum: 0 };
        k.count++; k.sum += row.priceRaw;
        kindAgg.set(kindKey, k);
        if (!pv.period.from || row.date < pv.period.from) pv.period.from = row.date;
        if (!pv.period.to || row.date > pv.period.to) pv.period.to = row.date;
        if (issuer) issuerSet.set(normKey(issuer), issuer);
      }
    }

    if (!pv.rows.length) pv.fatal.push('見出しの下にデータ行がありません。');
    pv.kinds = Array.from(kindAgg.values()).sort((a, b) => b.count - a.count);
    pv.issuers = Array.from(issuerSet.values());
    if (pv.issuers.length > 1) pv.info.push(`1つのファイルに複数の発行事業者が含まれています（${pv.issuers.length}種類）。複数のブランドのデータが混ざっていないか確認してください。`);

    // 決済種別の扱い：保存済みの設定 → 直前の選択（文字コード切替時の引き継ぎ）の順で埋める
    const rules = noteKindRules();
    pv.kinds.forEach((k) => {
      if (rules[k.key]) pv.kindChoices[k.key] = rules[k.key];
      else if (carry && carry.kindChoices && carry.kindChoices[k.key]) pv.kindChoices[k.key] = carry.kindChoices[k.key];
    });
    return pv;
  }

  async function refreshKeyIndex(pv) {
    let keys = [];
    try { keys = await getAllKeys(S_TX); } catch (e) { console.error('取込済みキーの読み込みに失敗しました', e); }
    const idSet = new Set(keys);
    const brandsByTxId = new Map(); // note の取引ID → そのIDを持つブランドの集合
    keys.forEach((k) => {
      let arr;
      try { arr = JSON.parse(k); } catch (e) { return; }
      if (!Array.isArray(arr) || arr[0] !== PLATFORM_NOTE) return;
      if (!brandsByTxId.has(arr[2])) brandsByTxId.set(arr[2], new Set());
      brandsByTxId.get(arr[2]).add(arr[1]);
    });
    pv.keyIndex = { idSet, brandsByTxId };
  }

  function classifyPreview(pv) {
    const idx = pv.keyIndex || { idSet: new Set(), brandsByTxId: new Map() };
    pv.sameFile = pv.hash ? (imports.find((i) => i.fileHash === pv.hash) || null) : null;
    pv.rows.forEach((r) => {
      r.cross = [];
      r.sameTxOtherKind = false;
      if (r.errs.length) { r.status = 'error'; return; }
      if (!pv.brandId) { r.status = 'new'; return; } // ブランド未選択の間は仮に新規扱い（確定はできない）
      if (idx.idSet.has(makeTxId(PLATFORM_NOTE, pv.brandId, r.txId, r.kindKey))) { r.status = 'dup'; return; }
      r.status = 'new';
      const bs = idx.brandsByTxId.get(r.txId);
      if (bs) {
        bs.forEach((b) => { if (b !== pv.brandId) r.cross.push(b); });
        if (bs.has(pv.brandId)) r.sameTxOtherKind = true;
      }
    });
    computePreviewTotals(pv);
  }

  function computePreviewTotals(pv) {
    const t = {
      sale: 0, refund: 0, net: 0, newNet: 0,
      newCount: 0, dupCount: 0, errCount: 0, ignoreCount: 0,
      crossCount: 0, sameTxCount: 0, pendingKinds: 0,
      added: { sale: 0, refund: 0, net: 0 },
    };
    const monthMap = new Map(); // 管理画面との照合用：月ごとのファイル全体の合計（取込済みでスキップする行も含む）
    pv.rows.forEach((r) => {
      if (r.status === 'error') { t.errCount++; return; }
      const mo = monthMap.get(r.ym) || { ym: r.ym, sale: 0, refund: 0, net: 0 };
      monthMap.set(r.ym, mo);
      if (r.status === 'dup') t.dupCount++;
      if (r.status === 'new') {
        t.newCount++;
        if (r.cross.length) t.crossCount++;
        if (r.sameTxOtherKind) t.sameTxCount++;
      }
      const rule = pv.kindChoices[r.kindKey];
      if (!rule) return;
      if (rule === 'ignore') { t.ignoreCount++; return; }
      const c = contribution(rule, r.priceRaw);
      if (rule === 'sale') { t.sale += c; mo.sale += c; } else { t.refund += Math.abs(r.priceRaw); mo.refund += Math.abs(r.priceRaw); }
      t.net += c;
      mo.net += c;
      if (r.status === 'new') {
        t.newNet += c;
        if (rule === 'sale') t.added.sale += c; else t.added.refund += Math.abs(r.priceRaw);
        t.added.net += c;
      }
    });
    t.pendingKinds = pv.kinds.filter((k) => !pv.kindChoices[k.key]).length;
    // 管理画面との照合：入力された金額が、その月の差引か売上のどちらかと一致すれば「一致」
    // state：empty（未入力）／invalid（数字でない）／waiting（決済種別の扱いが未設定で、まだ比べられない）／net・sale（一致）／mismatch
    t.recon = Array.from(monthMap.values()).sort((a, b) => (a.ym < b.ym ? -1 : 1)).map((m) => {
      const raw = String(pv.reconInputs[m.ym] || '').trim();
      let state = 'empty';
      let entered = null;
      if (raw) {
        const a = parseAmount(raw);
        if (!a.ok || !Number.isInteger(a.value)) state = 'invalid';
        else {
          entered = a.value;
          if (t.pendingKinds) state = 'waiting';
          else state = a.value === m.net ? 'net' : a.value === m.sale ? 'sale' : 'mismatch';
        }
      }
      return Object.assign({}, m, { raw, entered, state });
    });
    pv.totals = t;

    const b = [];
    if (pv.fatal.length || pv.sameFile) {
      b.push('このファイルは取り込めません');
    } else {
      if (!pv.brandId) b.push('ブランドを選んでください');
      if (t.pendingKinds) b.push(`決済種別の扱いを選んでください（残り${t.pendingKinds}種類）`);
      if (t.errCount && !pv.excludeErrors) b.push(`読み取れない行が${t.errCount}件あります。除外してよければチェックを入れてください`);
      if (t.crossCount && !pv.crossConfirmed) b.push('別のブランドで取込済みの取引IDがあります。確認してチェックを入れてください');
      if (t.recon.some((x) => x.state === 'invalid')) b.push('管理画面の金額を読み取れない欄があります（数字で入力するか、空欄にしてください）');
      if (t.recon.some((x) => x.state === 'mismatch') && !pv.reconConfirmed) b.push('管理画面の金額と一致しない月があります。理由を確かめて、取り込む場合はチェックを入れてください');
      if (pv.brandId && t.newCount === 0) b.push('新しく追加される取引がありません（すべて取込済みです）');
    }
    pv.blockers = b;
  }

  /* ===================== 取込：ファイル受付 ===================== */
  async function handleFile(file) {
    if (!file) return;
    if (!db) { showToast('保存機能が使えないため、取り込めません', true); return; }
    if (!ALLOWED_EXT.test(file.name)) { showToast('CSVファイル（.csv／.tsv／.txt）を選んでください', true); return; }
    if (file.size === 0) { showToast('ファイルが空です', true); return; }
    if (file.size > MAX_FILE_BYTES) { showToast('ファイルが大きすぎます（上限10MB）', true); return; }
    let buf;
    try { buf = await file.arrayBuffer(); } catch (e) { showToast('ファイルを読み込めませんでした', true); return; }
    // メンバーシップの「メンバー一覧」CSVなら、そちらの取込へ（見出しの 会員No・noteID で見分ける。2026-11-29）
    let mp = null;
    try { mp = parseMemberCsv(buf, file.name); } catch (e) { mp = null; }
    if (mp) {
      if (!mp.members.length) { showToast('メンバー一覧に読める行がありません', true); return; }
      memberPreview = mp;
      renderMemberPreview();
      openModal('memberOverlay');
      return;
    }
    let hash = null;
    try { hash = await sha256Hex(buf); } catch (e) { hash = null; }
    const pv = buildPreview({ name: file.name, size: file.size }, buf, hash, null, null);
    await refreshKeyIndex(pv);
    classifyPreview(pv);
    preview = pv;
    renderPreview();
    previewEl.scrollIntoView({ block: 'start', behavior: 'auto' });
  }

  async function changeEncoding(enc) {
    if (!preview) return;
    const old = preview;
    const pv = buildPreview(old.file, old.buf, old.hash, enc, { brandId: old.brandId, kindChoices: old.kindChoices, keyIndex: old.keyIndex, reconInputs: old.reconInputs });
    classifyPreview(pv);
    preview = pv;
    renderPreview();
  }

  function closePreview() {
    preview = null;
    previewEl.classList.remove('is-active');
  }

  /* ===================== 取込：確定（1トランザクションで全件） ===================== */
  async function commitPreview() {
    const pv = preview;
    if (!pv || committing) return;
    computePreviewTotals(pv);
    if (pv.blockers.length) { renderPreview(); return; }
    const newRows = pv.rows.filter((r) => r.status === 'new');
    if (!newRows.length) return;

    committing = true;
    $('pvCommit').disabled = true;
    const now = Date.now();
    const importId = 'imp_' + stamp(now) + '_' + randId(4);
    const records = newRows.map((r) => {
      const rule = pv.kindChoices[r.kindKey];
      return {
        id: makeTxId(PLATFORM_NOTE, pv.brandId, r.txId, r.kindKey),
        platform: PLATFORM_NOTE, brand: pv.brandId, ptx: PLATFORM_NOTE + '|' + r.txId,
        txId: r.txId, kindKey: r.kindKey, kindText: r.kindText, kind: rule,
        paidAt: r.iso, date: r.date, ym: r.ym,
        buyerName: r.buyerName, buyerKey: r.buyerKey, buyerStatus: r.buyerStatus, readerId: null,
        contentName: r.content, contentKey: r.contentKey, contentType: r.contentType, workId: null,
        payMethod: r.payMethod, currency: 'JPY', quantity: 1,
        priceRaw: r.priceRaw, amount: contribution(rule, r.priceRaw),
        priceExTax: r.priceExTax, tax: r.tax, taxRate: r.taxRate, points: r.points,
        issuer: r.issuer, issuerRegNo: r.issuerRegNo,
        importId, rowNo: r.no, raw: r.raw, createdAt: now,
      };
    });
    const t = pv.totals;
    const importRec = {
      id: importId, platform: PLATFORM_NOTE, profileId: NOTE_PROFILE_ID, brand: pv.brandId,
      fileName: pv.file.name, fileSize: pv.file.size, fileHash: pv.hash, encoding: pv.encoding,
      periodFrom: pv.period.from, periodTo: pv.period.to,
      counts: { rows: pv.rows.length, added: records.length, duplicate: t.dupCount, excluded: t.errCount },
      totals: { sale: t.added.sale, refund: t.added.refund, net: t.added.net },
      // 管理画面との照合の記録（入力した月だけ）。result：'net'／'sale'（一致した相手）・'mismatch'（承知の上で取込）
      reconcile: t.recon.filter((x) => x.state === 'net' || x.state === 'sale' || x.state === 'mismatch')
        .map((x) => ({ ym: x.ym, entered: x.entered, csvSale: x.sale, csvNet: x.net, result: x.state })),
      importedAt: now,
    };
    const cur = profiles.get(NOTE_PROFILE_ID) || { id: NOTE_PROFILE_ID, platform: PLATFORM_NOTE, name: 'note 記事の販売履歴', builtin: true, createdAt: now };
    const profile = Object.assign({}, cur, { kindRules: Object.assign({}, noteKindRules(), pv.kindChoices), updatedAt: now });

    try {
      const tx = requireDb().transaction([S_TX, S_IMPORTS, S_PROFILES], 'readwrite');
      const done = txDone(tx);
      try {
        const sTx = tx.objectStore(S_TX);
        // add（putではない）：同じ主キーが既にあれば失敗し、取込全体が中止される＝二重登録が起きない
        records.forEach((rec) => sTx.add(rec));
        tx.objectStore(S_IMPORTS).add(importRec);
        tx.objectStore(S_PROFILES).put(profile);
      } catch (syncErr) {
        // 途中で例外が出たら、それまでに積んだ書き込みも含めて全部取り消す（一部だけ保存されるのを防ぐ）
        console.error(syncErr);
        try { tx.abort(); } catch (e) { /* すでに終了している */ }
      }
      await done;
    } catch (err) {
      console.error('取込に失敗しました', err);
      const dupHint = err && err.name === 'ConstraintError' ? '別のタブなどで同じ取引が先に取り込まれた可能性があります。ファイルを選び直してください。' : '';
      showToast('取り込めませんでした。何も保存されていません。' + dupHint, true);
      committing = false;
      await refreshKeyIndex(pv).catch(() => {});
      classifyPreview(pv);
      renderPreview();
      return;
    }
    committing = false;
    const bi = brands.findIndex((b) => b.id === importRec.brand);
    postLogEvent('recon-import', { count: records.length, label: bi >= 0 ? intelLabelOf(brands[bi], bi) : '' });
    closePreview();
    await reloadAndRender();
    showToast(`${records.length}件を取り込みました`);
  }

  /* ===================== 取込の取り消し ===================== */
  async function undoImport(imp) {
    const count = txAll.filter((t) => t.importId === imp.id).length;
    const ok = await confirmDialog(
      `この取込を取り消しますか？\n${imp.fileName}\n追加した取引${count}件（差引 ${yen(imp.totals && imp.totals.net)}）を削除します。元に戻せません。\n※元のCSVがあれば、いつでも取り込み直せます。`,
      '取り消す'
    );
    if (!ok) return;
    try {
      const tx = requireDb().transaction([S_TX, S_IMPORTS], 'readwrite');
      const done = txDone(tx);
      const sTx = tx.objectStore(S_TX);
      const req = sTx.index('importId').getAllKeys(IDBKeyRange.only(imp.id));
      req.onsuccess = () => { req.result.forEach((k) => sTx.delete(k)); };
      tx.objectStore(S_IMPORTS).delete(imp.id);
      await done;
    } catch (err) {
      console.error('取り消しに失敗しました', err);
      showToast('取り消せませんでした。データは変わっていません。', true);
      return;
    }
    const bi = brands.findIndex((b) => b.id === imp.brand);
    postLogEvent('recon-undo', { count, label: bi >= 0 ? intelLabelOf(brands[bi], bi) : '' });
    await reloadAndRender();
    if (preview) {
      await refreshKeyIndex(preview);
      classifyPreview(preview);
      renderPreview();
    }
    showToast('取り消しました');
  }

  async function reloadAndRender() {
    try { await loadAll(); } catch (e) { console.error('データの読み込みに失敗しました', e); }
    renderAll();
  }

  /* ===================== 描画：取込の確認画面 ===================== */
  function renderPreview() {
    const pv = preview;
    if (!pv) { previewEl.classList.remove('is-active'); return; }
    previewEl.classList.add('is-active');
    const t = pv.totals || {};

    // 取り込めない理由
    const fatalMsgs = pv.fatal.slice();
    if (pv.sameFile) fatalMsgs.push(`このファイルは ${fmtTs(pv.sameFile.importedAt)} に取込済みです（${pv.sameFile.fileName}）。\n取り込み直す場合は、先に下の履歴から取り消してください。`);
    $('pvFatalBlock').classList.toggle('is-hidden', !fatalMsgs.length);
    $('pvFatalText').textContent = fatalMsgs.join('\n\n');

    // ファイル
    $('pvFileName').textContent = pv.file.name;
    $('pvEncoding').value = pv.encoding;
    const valid = pv.rows.filter((r) => r.status !== 'error').length;
    $('pvRows').textContent = pv.rows.length ? `${pv.rows.length}件（読み取れた行 ${valid}件）` : '0件';
    $('pvPeriod').textContent = fmtPeriod(pv.period.from, pv.period.to);
    $('pvFileNote').textContent = pv.encoding === 'shift_jis' ? '文字コードはShift_JISと判定しました。文字化けしていたら切り替えてください。' : '';

    const parseOk = !pv.fatal.length;
    ['pvBrandBlock', 'pvKindsBlock', 'pvSampleBlock'].forEach((id) => $(id).classList.toggle('is-hidden', !parseOk));

    // ブランド
    const sel = $('pvBrand');
    sel.textContent = '';
    const ph = el('option', '', brands.length ? 'ブランドを選んでください' : '先に「ブランドを追加」で登録してください');
    ph.value = '';
    sel.append(ph);
    brands.forEach((b) => { const o = el('option', '', b.name); o.value = b.id; sel.append(o); });
    sel.value = brandById(pv.brandId) ? pv.brandId : '';
    const iss = $('pvIssuer');
    if (pv.issuers.length === 1) iss.textContent = `CSV内の発行事業者：${shownIssuer(pv.issuers[0])}（ブランド選択の確認用）`;
    else if (pv.issuers.length > 1) iss.textContent = `CSV内の発行事業者：${pv.issuers.map(shownIssuer).join('／')}`;
    else iss.textContent = '';

    // 決済種別
    const kindsBox = $('pvKinds');
    kindsBox.textContent = '';
    const saved = noteKindRules();
    pv.kinds.forEach((k) => {
      const row = el('div', 'kind-row' + (pv.kindChoices[k.key] ? '' : ' is-pending'));
      const name = el('div', 'kind-name', k.text || '（空欄）');
      if (!saved[k.key]) name.append(el('span', 'tag is-new', '初めての値'));
      const s = el('select');
      s.setAttribute('aria-label', `「${k.text || '空欄'}」の扱い`);
      const o0 = el('option', '', '扱いを選ぶ');
      o0.value = '';
      s.append(o0);
      KIND_CHOICES.forEach((c) => { const o = el('option', '', c.label); o.value = c.value; s.append(o); });
      s.value = pv.kindChoices[k.key] || '';
      s.addEventListener('change', () => {
        if (s.value) pv.kindChoices[k.key] = s.value; else delete pv.kindChoices[k.key];
        computePreviewTotals(pv);
        renderPreview();
      });
      row.append(name, el('div', 'kind-count num', `${k.count}件`), el('div', 'kind-sum num', yen(k.sum)), s);
      kindsBox.append(row);
    });
    if (!pv.kinds.length) kindsBox.append(el('div', 'field-hint', '読み取れた行がありません。'));

    // 読み取れない行
    const errRows = pv.rows.filter((r) => r.status === 'error');
    $('pvErrorsBlock').classList.toggle('is-hidden', !(parseOk && errRows.length));
    const errList = $('pvErrorsList');
    errList.textContent = '';
    errRows.slice(0, MAX_ISSUES_SHOWN).forEach((r) => errList.append(el('li', '', `${r.no}件目：${r.errs.join('／')}`)));
    if (errRows.length > MAX_ISSUES_SHOWN) errList.append(el('li', '', `ほか${errRows.length - MAX_ISSUES_SHOWN}件`));
    $('pvExcludeErrors').checked = pv.excludeErrors;
    $('pvExcludeLabel').textContent = `この${errRows.length}件を除外して取り込む（合計行・区切りの崩れた行など）`;

    // 別ブランドで取込済み
    const crossRows = pv.rows.filter((r) => r.status === 'new' && r.cross.length);
    $('pvCrossBlock').classList.toggle('is-hidden', !(parseOk && crossRows.length));
    if (crossRows.length) {
      const others = new Set();
      crossRows.forEach((r) => r.cross.forEach((b) => others.add(b)));
      const names = Array.from(others).map((id) => (brandById(id) ? brandById(id).name : '不明なブランド')).join('、');
      $('pvCrossText').textContent = `${crossRows.length}件の取引IDが、別のブランド（${names}）で取込済みです。ブランドの選び間違いではないか確認してください。`;
      const list = $('pvCrossList');
      list.textContent = '';
      crossRows.slice(0, 10).forEach((r) => list.append(el('li', '', `取引ID ${r.txId}（${r.date.replace(/-/g, '/')}）`)));
      if (crossRows.length > 10) list.append(el('li', '', `ほか${crossRows.length - 10}件`));
    }
    $('pvCrossConfirm').checked = pv.crossConfirmed;

    // お知らせ
    const infos = pv.info.slice();
    if (t.sameTxCount) infos.push(`${t.sameTxCount}件は、取込済みの取引と取引IDが同じで種別が違う行です（返金など）。別の取引として追加します。`);
    if (!pv.brandId && parseOk) infos.push('ブランドを選ぶと、取込済みの行を判定します。');
    $('pvInfoBlock').classList.toggle('is-hidden', !infos.length);
    const infoList = $('pvInfoList');
    infoList.textContent = '';
    infos.forEach((m) => infoList.append(el('li', '', m)));

    // 追加される取引の見本
    const sample = $('pvSample');
    sample.textContent = '';
    const newRows = pv.rows.filter((r) => r.status === 'new');
    $('pvSampleTitle').textContent = newRows.length > SAMPLE_SIZE ? `新しく追加される取引（先頭${SAMPLE_SIZE}件／全${newRows.length}件）` : `新しく追加される取引（${newRows.length}件）`;
    newRows.slice(0, SAMPLE_SIZE).forEach((r) => {
      const rule = pv.kindChoices[r.kindKey];
      sample.append(txRowEl({
        paidAt: r.iso, brand: pv.brandId, buyerName: r.buyerName, buyerStatus: r.buyerStatus,
        contentName: r.content, kind: rule || '', kindText: r.kindText, priceRaw: r.priceRaw,
        amount: rule ? contribution(rule, r.priceRaw) : r.priceRaw,
      }));
    });
    if (!newRows.length && parseOk) sample.append(el('div', 'field-hint', '新しく追加される取引はありません。'));

    // 検算
    const show = parseOk && t;
    $('lgSale').textContent = show ? yen(t.sale) : '—';
    $('lgRefund').textContent = show ? (t.refund ? '−' + yen(t.refund) : yen(0)) : '—';
    $('lgNet').textContent = show ? yen(t.net) : '—';
    $('lgNew').textContent = show ? `${t.newCount}件` : '—';
    $('lgDup').textContent = show ? `${t.dupCount}件` : '—';
    $('lgErr').textContent = show ? `${t.errCount}件` : '—';
    $('lgIgnore').textContent = show ? `${t.ignoreCount}件` : '—';
    $('lgNewNet').textContent = show ? yen(t.newNet) : '—';
    renderReconcile(pv);
    renderCommitState(pv);
  }

  // 確定できない理由とボタン（照合欄の入力のたびに、画面全体を作り直さずにここだけ更新する）
  function renderCommitState(pv) {
    const t = pv.totals || {};
    const note = $('commitNote');
    note.textContent = '';
    pv.blockers.forEach((m) => note.append(el('li', '', m)));
    const btn = $('pvCommit');
    btn.disabled = !!pv.blockers.length || committing;
    btn.textContent = !pv.blockers.length && t.newCount ? `${t.newCount}件を取り込む` : '取り込む';
  }

  /* ===================== 描画：管理画面との照合（検算欄） ===================== */
  // 入力欄は、ファイルか月の並びが変わったときだけ作り直す（入力中にフォーカスと文字が消えないように）
  function renderReconcile(pv) {
    const t = pv.totals || {};
    const rc = (!pv.fatal.length && !pv.sameFile && t.recon) || [];
    $('lgReconBlock').classList.toggle('is-hidden', !rc.length);
    const box = $('lgRecon');
    const key = rc.map((x) => x.ym).join(',');
    if (box.reconOwner !== pv || box.dataset.key !== key) {
      box.reconOwner = pv;
      box.dataset.key = key;
      box.reconRefs = {};
      box.textContent = '';
      rc.forEach((x) => {
        const row = el('div', 'recon-row');
        const label = el('label', 'recon-ym', fmtYm(x.ym));
        const input = el('input', 'field-input num recon-input');
        input.type = 'text';
        input.inputMode = 'numeric';
        input.autocomplete = 'off';
        input.maxLength = 20;
        input.placeholder = '例 12,345';
        input.id = 'lgReconIn_' + x.ym;
        label.htmlFor = input.id;
        input.setAttribute('aria-label', `${fmtYm(x.ym)}の管理画面の金額`);
        input.value = pv.reconInputs[x.ym] || '';
        input.addEventListener('input', () => {
          pv.reconInputs[x.ym] = input.value;
          pv.reconConfirmed = false; // 金額を変えたら、不一致の確認はやり直し
          computePreviewTotals(pv);
          renderReconcile(pv);
          renderCommitState(pv);
        });
        const result = el('div', 'recon-result');
        row.append(label, input, result);
        box.append(row);
        box.reconRefs[x.ym] = result;
      });
    }
    rc.forEach((x) => {
      const res = box.reconRefs[x.ym];
      if (!res) return;
      let text;
      let cls = '';
      if (x.state === 'invalid') { text = '金額を読み取れません'; cls = 'is-bad'; }
      else if (x.state === 'waiting' || (x.state === 'empty' && t.pendingKinds)) text = '決済種別の扱いを選ぶと照合します';
      else if (x.state === 'net') { text = `一致（差引 ${yen(x.net)}）`; cls = 'is-ok'; }
      else if (x.state === 'sale') { text = `一致（売上 ${yen(x.sale)}）`; cls = 'is-ok'; }
      else if (x.state === 'mismatch') {
        const diff = x.entered - x.net;
        text = `不一致：CSVの差引 ${yen(x.net)}・売上 ${yen(x.sale)}（差引との差 ${diff > 0 ? '+' : ''}${yen(diff)}）`;
        cls = 'is-bad';
      } else text = `CSV：差引 ${yen(x.net)}・売上 ${yen(x.sale)}`;
      res.textContent = text;
      res.className = 'recon-result' + (cls ? ' ' + cls : '');
    });
    const anyMismatch = rc.some((x) => x.state === 'mismatch');
    $('lgReconConfirmRow').classList.toggle('is-hidden', !anyMismatch);
    $('lgReconConfirm').checked = pv.reconConfirmed;
    $('lgReconHint').textContent = anyMismatch && t.errCount
      ? `読み取れずに除外した行（${t.errCount}件）が差の原因かもしれません。`
      : '';
  }

  /* ===================== 描画：取引の1行（一覧・見本で共用） ===================== */
  function txRowEl(t) {
    const kindCls = t.kind ? 'k-' + t.kind : 'k-pending';
    const row = el('div', 'tx-row ' + kindCls);
    const sub = el('div', 'tx-sub');
    const date = el('div', 'tx-date num', fmtDateTimeIso(t.paidAt));
    const brand = el('div', 'tx-brand');
    brand.append(brandChip(t.brand));
    const buyer = el('div', 'tx-buyer', shownBuyer(t.buyerName, t.buyerStatus));
    if (t.buyerStatus === 'unidentifiable') buyer.append(el('span', 'tag', '共通表記'));
    sub.append(date, brand, buyer);
    const content = el('div', 'tx-content', t.contentName || '（作品名なし）');
    content.title = t.contentName || '';
    const kind = el('div', 'tx-kind', t.kind ? KIND_LABEL[t.kind] : `未設定（${t.kindText || '空欄'}）`);
    const amount = el('div', 'tx-amount num', yen(t.kind === 'ignore' ? t.priceRaw : t.amount));
    row.append(sub, content, kind, amount);
    return row;
  }

  /* ===================== 描画：取込の履歴 ===================== */
  function renderHistory() {
    historyList.textContent = '';
    if (!imports.length) {
      historyList.append(el('div', 'hist-empty', 'まだ取り込んだファイルはありません。'));
      return;
    }
    imports.forEach((imp) => {
      const row = el('div', 'hist-row');
      const main = el('div', 'hist-main');
      const file = el('div', 'hist-file', imp.fileName);
      file.title = imp.fileName;
      const meta = el('div', 'hist-meta');
      meta.append(brandChip(imp.brand), el('span', 'num', `期間 ${fmtPeriod(imp.periodFrom, imp.periodTo)}`), el('span', 'num', `取込 ${fmtTs(imp.importedAt)}`));
      const rec = Array.isArray(imp.reconcile) ? imp.reconcile : [];
      if (rec.length) {
        const bad = rec.filter((x) => x.result === 'mismatch');
        const tag = bad.length
          ? el('span', 'tag is-new', `管理画面と不一致 ${bad.map((x) => fmtYm(x.ym)).join('・')}`)
          : el('span', 'tag is-ok', '管理画面と一致');
        tag.title = rec.map((x) => `${fmtYm(x.ym)}：入力 ${yen(x.entered)}／CSVの差引 ${yen(x.csvNet)}・売上 ${yen(x.csvSale)}`).join('\n');
        meta.append(tag);
      }
      main.append(file, meta);
      const net = el('div', 'hist-net num', yen(imp.totals && imp.totals.net));
      net.append(el('small', '', `${(imp.counts && imp.counts.added) || 0}件を追加`));
      const undo = el('button', 'btn danger', '取り消す');
      undo.type = 'button';
      undo.addEventListener('click', () => undoImport(imp));
      row.append(main, net, undo);
      historyList.append(row);
    });
  }

  /* ===================== 描画：取引一覧 ===================== */
  function fillSelect(sel, firstLabel, items, keep) {
    const prev = keep ? sel.value : '';
    sel.textContent = '';
    const o0 = el('option', '', firstLabel);
    o0.value = '';
    sel.append(o0);
    items.forEach((it) => { const o = el('option', '', it.label); o.value = it.value; sel.append(o); });
    sel.value = items.some((it) => it.value === prev) ? prev : '';
  }
  function monthsInData() {
    return Array.from(new Set(txAll.map((t) => t.ym))).filter(Boolean).sort().reverse();
  }
  function renderTxFilters() {
    fillSelect($('fBrand'), 'すべてのブランド', brands.map((b) => ({ value: b.id, label: b.name })), true);
    fillSelect($('fMonth'), 'すべての月', monthsInData().map((ym) => ({ value: ym, label: fmtYm(ym) })), true);
  }
  function filteredTx() {
    const fb = $('fBrand').value;
    const fm = $('fMonth').value;
    const fk = $('fKind').value;
    const q = normKey($('fQuery').value).toLowerCase();
    return txAll.filter((t) => {
      if (txWorkFilter && workGroupOf(t) !== txWorkFilter.gid) return false;
      if (fb && t.brand !== fb) return false;
      if (fm && t.ym !== fm) return false;
      if (fk && t.kind !== fk) return false;
      if (q) {
        const hay = [t.contentKey, t.buyerKey, t.txId].map((v) => String(v || '').toLowerCase());
        if (!hay.some((v) => v.includes(q))) return false;
      }
      return true;
    });
  }
  function renderTx() {
    const list = $('txList');
    const sum = $('txSummary');
    list.textContent = '';
    sum.textContent = '';
    // 作品での絞り込み（作品別売上から来たとき）。まとめの解除・取消でその作品が消えていたら外す
    if (txWorkFilter && !txAll.some((t) => workGroupOf(t) === txWorkFilter.gid)) txWorkFilter = null;
    $('txWorkFilter').classList.toggle('is-hidden', !txWorkFilter);
    $('txWorkFilterText').textContent = txWorkFilter ? `作品で絞り込み中：${txWorkFilter.name}` : '';
    if (!txAll.length) {
      const es = el('div', 'empty-state');
      es.append(el('div', 'big', 'まだ取引がありません'), el('div', 'small', '「データ取込」タブから、noteの販売履歴CSVを読み込んでください。'));
      list.append(es);
      $('txMore').style.display = 'none';
      return;
    }
    const rows = filteredTx();
    // 絞り込みに合わせた合計とグラフ（recon-top.js）
    const kindName = { sale: '売上だけ', refund: '返金だけ', ignore: '集計しない' }[$('fKind').value], b = brandById($('fBrand').value);
    const caption = [b ? b.name : '全ブランド', $('fMonth').value ? fmtYm($('fMonth').value) : '全期間', kindName, $('fQuery').value.trim() ? `「${$('fQuery').value.trim()}」` : ''].filter(Boolean).join('・');
    sum.append(top.txHero(rows, $('fMonth').value, caption, (ym) => { $('fMonth').value = ym; txShown = PAGE_SIZE; renderTx(); $('view-tx').scrollTop = 0; $('fMonth').focus({ preventScroll: true }); }));
    if (!rows.length) {
      list.append(el('div', 'hist-empty', '条件に合う取引はありません。'));
      $('txMore').style.display = 'none';
      return;
    }
    const frag = document.createDocumentFragment();
    rows.slice(0, txShown).forEach((t) => frag.append(txRowEl(t)));
    list.append(frag);
    const rest = rows.length - txShown;
    const more = $('txMore');
    more.style.display = rest > 0 ? 'block' : 'none';
    more.textContent = `さらに表示（残り${rest}件）`;
  }

  /* ===================== 描画：月別 ===================== */
  // 月 × ブランドの表（もとの「月別売上」タブ。2027-01-02 に TOP の中へ）
  function renderMonthTable(box) {
    const byYm = new Map(); // ym → Map(brandId → {net, sales})
    const brandIds = new Set();
    txAll.forEach((t) => {
      if (t.kind === 'ignore') return;
      if (!byYm.has(t.ym)) byYm.set(t.ym, new Map());
      const m = byYm.get(t.ym);
      const c = m.get(t.brand) || { net: 0, sales: 0 };
      c.net += t.amount || 0;
      if (t.kind === 'sale') c.sales++;
      m.set(t.brand, c);
      brandIds.add(t.brand);
    });
    const cols = brands.filter((b) => brandIds.has(b.id)).map((b) => b.id);
    brandIds.forEach((id) => { if (!cols.includes(id)) cols.push(id); });
    const yms = Array.from(byYm.keys()).sort().reverse();

    const wrap = el('div', 'table-wrap');
    const table = el('table', 'mtable');
    const thead = el('thead');
    const hr = el('tr');
    hr.append(el('th', '', '月'));
    cols.forEach((id) => { const th = el('th'); th.append(brandChip(id)); hr.append(th); });
    hr.append(el('th', '', '合計'));
    thead.append(hr);
    const tbody = el('tbody');
    const grand = new Map();
    let grandNet = 0, grandSales = 0;
    yms.forEach((ym) => {
      const tr = el('tr');
      const th = el('td');
      const link = el('button', 'ym-link', fmtYm(ym));
      link.type = 'button';
      link.title = 'この月の取引一覧を開く';
      link.addEventListener('click', () => {
        openTxMonth(ym, '');
      });
      th.append(link);
      tr.append(th);
      let rowNet = 0, rowSales = 0;
      cols.forEach((id) => {
        const c = byYm.get(ym).get(id);
        const td = el('td', 'num' + (c && c.net < 0 ? ' is-neg' : ''), c ? yen(c.net) : '—');
        if (c) td.append(el('span', 'cnt', `${c.sales}件`));
        tr.append(td);
        if (c) {
          rowNet += c.net; rowSales += c.sales;
          const g = grand.get(id) || { net: 0, sales: 0 };
          g.net += c.net; g.sales += c.sales;
          grand.set(id, g);
        }
      });
      const tot = el('td', 'num is-total', yen(rowNet));
      tot.append(el('span', 'cnt', `${rowSales}件`));
      tr.append(tot);
      grandNet += rowNet; grandSales += rowSales;
      tbody.append(tr);
    });
    const tfoot = el('tfoot');
    const fr = el('tr');
    fr.append(el('td', '', '全期間'));
    cols.forEach((id) => {
      const g = grand.get(id) || { net: 0, sales: 0 };
      const td = el('td', 'num', yen(g.net));
      td.append(el('span', 'cnt', `${g.sales}件`));
      fr.append(td);
    });
    const gt = el('td', 'num is-total', yen(grandNet));
    gt.append(el('span', 'cnt', `${grandSales}件`));
    fr.append(gt);
    tfoot.append(fr);
    table.append(thead, tbody, tfoot);
    wrap.append(table);
    box.append(wrap);
    box.append(el('p', 'field-hint monthly-note', '金額は差引（売上−返金）で、税込の販売額です（noteの手数料を引く前）。件数は売上の件数です。月の名前を押すと、その月の取引一覧を開きます。'));
  }

  /* ===================== 作品別売上（作品のまとめ・ランキング） ===================== */
  // 作品の単位：ブランド＋作品名（NFKC正規化）の完全一致。表記違いは人が「まとめる」で同じ作品にする（自動ではまとめない）。
  // まとめは aliases（表記→作品）と works（作品の表示名）に持ち、取引のデータは書き換えない（解除すれば元どおり）
  function openTxMonth(ym, brand) {
    $('fMonth').value = ym;
    $('fBrand').value = brand;
    $('fKind').value = '';
    $('fQuery').value = '';
    txWorkFilter = null;
    txShown = PAGE_SIZE;
    switchTab('tx');
    $('view-tx').scrollTop = 0;
  }

  function workAliasId(brand, key) { return JSON.stringify(['work', brand, key]); }
  function workGroupOf(t) {
    const a = workAliases.get(workAliasId(t.brand, t.contentKey));
    if (a && worksById.has(a.workId)) return 'w:' + a.workId;
    return 'k:' + JSON.stringify([t.brand, t.contentKey]);
  }
  // 候補の判定用：空白・記号・句読点を除いて小文字にそろえた作品名（【】や「」の中の文字は残す）
  // 人が入力した表示名：空白の連続と前後の空白だけ整える（全角記号などは入力どおりに残す）
  function cleanName(s) { return String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); }
  function looseTitleKey(s) { return nfkc(s).toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ''); }

  function buildWorkGroups(txs) {
    const groups = new Map();
    txs.forEach((t) => {
      if (t.kind === 'ignore') return;
      const gid = workGroupOf(t);
      let g = groups.get(gid);
      if (!g) {
        g = { gid, brand: t.brand, workId: gid.startsWith('w:') ? gid.slice(2) : null, titles: new Map(), net: 0, sales: 0, first: t.date, last: t.date };
        groups.set(gid, g);
      }
      // txAll は新しい順なので、最初に出てきた表記がその作品名の最新の表記
      const ti = g.titles.get(t.contentKey) || { key: t.contentKey, name: t.contentName, sales: 0, net: 0 };
      if (t.kind === 'sale') ti.sales++;
      ti.net += t.amount || 0;
      g.titles.set(t.contentKey, ti);
      g.net += t.amount || 0;
      if (t.kind === 'sale') g.sales++;
      if (t.date < g.first) g.first = t.date;
      if (t.date > g.last) g.last = t.date;
    });
    groups.forEach((g) => {
      const w = g.workId ? worksById.get(g.workId) : null;
      g.name = w ? w.name : g.titles.values().next().value.name;
    });
    return groups;
  }

  function workPeriodMatch(t, p) {
    if (!p) return true;
    if (p.startsWith('y:')) return String(t.ym).slice(0, 4) === p.slice(2);
    if (p.startsWith('m:')) return t.ym === p.slice(2);
    return true;
  }
  function renderWorkFilters() {
    fillSelect($('wBrand'), 'すべてのブランド', brands.map((b) => ({ value: b.id, label: b.name })), true);
    const sel = $('wPeriod');
    const prev = sel.value;
    sel.textContent = '';
    const o0 = el('option', '', '全期間');
    o0.value = '';
    sel.append(o0);
    const yms = monthsInData();
    const years = Array.from(new Set(yms.map((ym) => ym.slice(0, 4))));
    const group = (label, items) => {
      if (!items.length) return;
      const g = el('optgroup');
      g.label = label;
      items.forEach((it) => { const o = el('option', '', it.label); o.value = it.value; g.append(o); });
      sel.append(g);
    };
    group('年', years.map((y) => ({ value: 'y:' + y, label: `${y}年` })));
    group('月', yms.map((ym) => ({ value: 'm:' + ym, label: fmtYm(ym) })));
    sel.value = Array.from(sel.options).some((o) => o.value === prev) ? prev : '';
  }

  function renderWorks() {
    const list = $('worksList');
    const sum = $('worksSummary');
    list.textContent = '';
    sum.textContent = '';
    $('worksNote').textContent = '';
    const all = buildWorkGroups(txAll);
    // 選択中の行のうち、もう存在しないもの（解除・取消で消えた）は外す
    workSel.forEach((gid) => { if (!all.has(gid)) workSel.delete(gid); });
    renderWorkSuggest(all);
    renderMergeBar(all);
    if (!txAll.length) {
      const es = el('div', 'empty-state');
      es.append(el('div', 'big', 'まだ集計するデータがありません'), el('div', 'small', '「データ取込」タブから、noteの販売履歴CSVを読み込んでください。'));
      list.append(es);
      return;
    }
    const fb = $('wBrand').value;
    const fp = $('wPeriod').value;
    const sortBy = $('wSort').value === 'count' ? 'count' : 'net';
    const top = $('wTop').value;
    let groups = Array.from(buildWorkGroups(txAll.filter((t) => (!fb || t.brand === fb) && workPeriodMatch(t, fp))).values());
    const loose = releases.length ? groups.filter((g) => { if (isPlanWork(g)) return false; const r = relOfGroup(all.get(g.gid) || g); return !r.hit.length && !r.none; }) : [];
    if (relOnly && !loose.length) relOnly = false;
    if (relOnly) groups = loose;
    const metric = (g) => (sortBy === 'count' ? g.sales : g.net);
    const second = (g) => (sortBy === 'count' ? g.net : g.sales);
    groups.sort((a, b) => metric(b) - metric(a) || second(b) - second(a) || a.name.localeCompare(b.name, 'ja'));
    // 同じ値は同じ順位（1, 2, 2, 4…）
    groups.forEach((g, i) => { g.rank = i > 0 && metric(g) === metric(groups[i - 1]) ? groups[i - 1].rank : i + 1; });

    const totalNet = groups.reduce((s, g) => s + g.net, 0);
    const totalSales = groups.reduce((s, g) => s + g.sales, 0);
    const item = (label, value, cls) => { const s = el('span', cls || '', label); s.append(el('b', 'num', value)); return s; };
    sum.append(item('作品数', `${groups.length}作品`), item('差引', yen(totalNet), 'is-net'), item('売上件数', `${totalSales}件`));
    if (loose.length) { const b = el('button', 'chip-btn', `公開の記録と結びついていない ${loose.length}件`); b.type = 'button'; b.setAttribute('aria-pressed', String(relOnly)); b.title = '押すと、結びついていない作品だけを出します'; b.addEventListener('click', () => { relOnly = !relOnly; renderWorks(); }); sum.append(b); }
    if (!groups.length) { list.append(el('div', 'hist-empty', '条件に合う取引はありません。')); return; }

    // TOP n の境目で同じ順位が続く場合は、その順位までは全部出す
    let end = top === 'all' ? groups.length : Math.min(Number(top) || 10, groups.length);
    while (end < groups.length && groups[end].rank === groups[end - 1].rank) end++;
    const shown = groups.slice(0, end);
    const maxVal = Math.max(1, ...shown.map((g) => Math.max(0, metric(g))));
    const frag = document.createDocumentFragment();
    shown.forEach((g) => frag.append(workRowEl(g, Math.max(0, metric(g)) / maxVal, fp, all)));
    list.append(frag);
    const notes = [];
    if (groups.length > end) notes.push(`ほか${groups.length - end}作品（「すべて」で全部を表示します）。`);
    notes.push('金額は差引（売上−返金）・税込の販売額（noteの手数料を引く前）、件数は売上の件数です。作品名を押すと、その作品の取引履歴を開きます。表記違いの作品名は、左のチェックで選んで「まとめる」と1つの作品として集計できます（取引のデータは書き換えず、いつでも解除できます）。');
    $('worksNote').textContent = notes.join('');
  }

  function workRowEl(g, ratio, fp, all) {
    const row = el('div', 'work-row' + (g.rank <= 3 ? ' is-top' : '') + (workSel.has(g.gid) ? ' is-selected' : ''));
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = workSel.has(g.gid);
    cb.setAttribute('aria-label', `「${g.name}」を選ぶ（まとめる用）`);
    cb.addEventListener('change', () => {
      if (cb.checked) workSel.add(g.gid); else workSel.delete(g.gid);
      row.classList.toggle('is-selected', cb.checked);
      renderMergeBar(buildWorkGroups(txAll));
    });
    const rank = el('div', 'work-rank num', String(g.rank));
    const main = el('div', 'work-main');
    const title = el('button', 'work-title', g.name);
    title.type = 'button';
    title.title = `${g.name}\nこの作品の取引履歴を開く`;
    title.addEventListener('click', () => openTxForWork(g, fp));
    const meta = el('div', 'work-meta');
    meta.append(brandChip(g.brand), el('span', 'num', `最終 ${String(g.last).replace(/-/g, '/')}`));
    if (g.workId) {
      const n = allTitlesOfWork(g.workId, all).length;
      const tag = el('button', 'tag is-ok', `${n}表記をまとめ済み`);
      tag.type = 'button';
      tag.title = 'まとめている作品名の確認・名前の変更・解除';
      tag.addEventListener('click', () => openWorkEdit(g.gid));
      meta.append(tag);
    }
    const rt = relTag(g);
    if (rt) meta.append(rt);
    main.append(title, meta);
    const bar = el('div', 'work-bar');
    const fill = el('i');
    fill.style.width = `${Math.round(ratio * 1000) / 10}%`;
    bar.append(fill);
    const amount = el('div', 'work-amount num' + (g.net < 0 ? ' is-neg' : ''), yen(g.net));
    amount.append(el('small', '', `${g.sales}件`));
    row.append(cb, rank, main, bar, amount);
    return row;
  }

  /* ---- 売上 → 公開の記録（2026-12-30） ----
     「この売上はどの公開の記録か」の持ち主は RECON。公開の記録そのもの（題名・日付・値段）の持ち主は DONE MORE で、ここでは見るだけ。
     何もしなければ題名で自動に結びつく（決め方は sideops-release.js の linksOf）。ここで選ぶと、そちらを優先する */
  const relNames = (g) => Array.from(g.titles.values()).map((t) => t.name);
  const relKeyOf = (g, ti) => SB.releaseId(g.brand, ti.key);
  // 会費の支払いは作品ではないので、結びつけの対象にしない
  const isPlanWork = (g) => { const p = new Set(membership.snapshots.flatMap((x) => x.members.map((m) => m.plan))); return relNames(g).every((n) => p.has(n)); };
  function relOfGroup(g) {
    const map = new Map(); g.titles.forEach((ti) => { const a = releaseAliases.get(relKeyOf(g, ti)); if (a) map.set(ti.name, a.relId); });
    const ids = new Set(map.values()), hand = map.size > 0, hit = releases.filter((w) => SR.linksOf(w, relNames(g), map).length);
    return { hit, hand, none: hand && ids.size === 1 && ids.has('') };
  }
  function relTag(g) {
    if (!releases.length || isPlanWork(g)) return null;
    const r = relOfGroup(g), b = el('button', 'tag' + (r.hit.length ? ' is-ok' : ''), r.hit.length ? `公開の記録：${r.hit.map(SR.fullTitle).join('、')}` : r.none ? '公開の記録と結びつけない' : '公開の記録と結びつける');
    b.type = 'button'; b.dataset.rel = '1'; b.title = 'どの公開の記録の売上かを決めます'; b.addEventListener('click', () => openRel(g.gid)); return b;
  }
  let relGid = null, relPick = null, relOnly = false;
  function openRel(gid) {
    const g = buildWorkGroups(txAll).get(gid); if (!g) return;
    const r = relOfGroup(g); relGid = gid; relPick = r.none ? '' : r.hand && r.hit[0] ? r.hit[0].id : null; // null：自動
    $('relName').textContent = g.name; $('relQuery').value = ''; $('relError').textContent = ''; renderRelOpts(); openModal('relOverlay'); $('relOpts').scrollTop = 0;
  }
  function renderRelOpts() {
    const g = buildWorkGroups(txAll).get(relGid); if (!g) return;
    const box = $('relOpts'), q = SR.squash($('relQuery').value), auto = releases.filter((w) => SR.linksOf(w, relNames(g), null).length); box.textContent = '';
    const add = (v, text, sub) => { const l = el('label', 'rel-opt'), i = el('input'), t = el('span', '', text); i.type = 'radio'; i.name = 'relPick'; i.checked = relPick === v; i.addEventListener('change', () => { relPick = v; paint(); }); if (sub) t.append(el('small', '', sub)); l.append(i, t); box.append(l); };
    add(null, '自動（題名が同じもの）', auto.length ? `いまは：${auto.map(SR.fullTitle).join('、')}` : 'いまは、同じ題名の記録がありません'); add('', 'どれとも結びつけない');
    const list = releases.filter((w) => (q ? SR.squash(SR.fullTitle(w)).includes(q) : true)).sort((a, b) => (b.id === relPick) - (a.id === relPick)); list.slice(0, 60).forEach((w) => add(w.id, SR.fullTitle(w), `${SR.placeOf(w)}・${w.date || w.ym}・${SR.priceText(w)}`));
    if (list.length > 60) box.append(el('div', 'hist-empty', `ほか${list.length - 60}件（題名でさがしてください）`));
    const paint = () => { const o = $('relOwner'); o.textContent = ''; if (relPick) o.append(SR.tag('DONE MORE', () => openOwner('donemore', { kind: 'release', id: relPick }))); }; paint();
  }
  // よそのアプリが持ち主のデータへ移る（本体の Stage で開いてもらう）
  function openOwner(app, item) {
    if (window.parent === window) { showToast('SIDE-OPS の中で開くと、その画面へ移れます'); return; }
    window.parent.postMessage({ type: 'sideops:open-item', version: 1, app, item }, location.origin && location.origin !== 'null' ? location.origin : '*');
  }
  async function saveRel() {
    const g = buildWorkGroups(txAll).get(relGid); if (!g) { closeModal('relOverlay'); return; }
    if (relPick && !releases.some((w) => w.id === relPick)) { $('relError').textContent = 'その公開の記録は見つかりません'; return; }
    try {
      const tx = requireDb().transaction([S_ALIASES], 'readwrite'), done = txDone(tx), st = tx.objectStore(S_ALIASES), now = Date.now();
      g.titles.forEach((ti) => { const id = relKeyOf(g, ti); if (relPick === null) st.delete(id); else st.put({ id, type: 'release', brand: g.brand, contentKey: ti.key, contentName: ti.name, relId: relPick, createdAt: now }); });
      await done;
    } catch (e) { console.error(e); $('relError').textContent = '保存できませんでした。データは変わっていません。'; return; }
    closeModal('relOverlay'); await reloadAndRender(); showToast(relPick === null ? '題名での自動の結びつきに戻しました' : relPick ? '公開の記録と結びつけました' : 'どれとも結びつけないようにしました');
  }

  function openTxForWork(g, fp) {
    txWorkFilter = { gid: g.gid, name: g.name };
    $('fBrand').value = '';
    $('fKind').value = '';
    $('fQuery').value = '';
    $('fMonth').value = fp && fp.startsWith('m:') ? fp.slice(2) : '';
    txShown = PAGE_SIZE;
    switchTab('tx');
  }

  // まとめた作品の表記の一覧（取引にまだ残っている表記と、取引のない表記の両方）
  function allTitlesOfWork(workId, all) {
    const g = (all || buildWorkGroups(txAll)).get('w:' + workId);
    const out = g ? Array.from(g.titles.values()) : [];
    workAliases.forEach((a) => {
      if (a.workId === workId && !out.some((t) => t.key === a.key)) out.push({ key: a.key, name: a.key, sales: 0, net: 0, noTx: true });
    });
    return out;
  }

  /* ---- 表記違いの候補 ---- */
  function workSuggestions(all) {
    const buckets = new Map();
    all.forEach((g) => {
      g.titles.forEach((ti) => {
        const lk = looseTitleKey(ti.name);
        if (!lk) return;
        const bk = g.brand + '\u0000' + lk;
        if (!buckets.has(bk)) buckets.set(bk, new Map());
        buckets.get(bk).set(g.gid, g);
      });
    });
    const out = [];
    buckets.forEach((m) => {
      if (m.size < 2) return;
      const gids = Array.from(m.keys()).sort();
      const sig = gids.join('|');
      if (!suggestIgnore.includes(sig)) out.push({ sig, gids, groups: gids.map((id) => m.get(id)) });
    });
    return out;
  }
  function renderWorkSuggest(all) {
    const sugs = workSuggestions(all);
    $('workSuggest').classList.toggle('is-hidden', !sugs.length);
    const box = $('workSuggestList');
    box.textContent = '';
    sugs.forEach((s) => {
      const item = el('div', 'sug-item');
      const ul = el('ul', 'sug-titles');
      s.groups.forEach((g) => {
        const li = el('li', '', g.name);
        li.append(el('small', 'num', `${g.sales}件・${yen(g.net)}`));
        ul.append(li);
      });
      const acts = el('div', 'sug-actions');
      const no = el('button', 'btn', '別の作品');
      no.type = 'button';
      no.addEventListener('click', async () => {
        suggestIgnore = suggestIgnore.concat([s.sig]);
        try { await putOne(S_SETTINGS, { key: 'workSuggestIgnore', value: suggestIgnore }); } catch (e) { console.error(e); showToast('保存できませんでした', true); }
        renderWorks();
      });
      const yes = el('button', 'btn primary', 'まとめる');
      yes.type = 'button';
      yes.addEventListener('click', () => openWorkMerge(s.gids));
      acts.append(no, yes);
      item.append(ul, acts);
      box.append(item);
    });
  }

  /* ---- まとめる ---- */
  function mergeProblem(gids, all) {
    const gs = gids.map((id) => all.get(id)).filter(Boolean);
    if (gs.length < 2) return 'まとめる作品を2つ以上選んでください';
    if (gs.some((g) => g.brand !== gs[0].brand)) return '別のブランドの作品はまとめられません（作品は1つのブランドに属します）';
    return '';
  }
  function renderMergeBar(all) {
    const bar = $('workMergeBar');
    bar.classList.toggle('is-hidden', !workSel.size);
    if (!workSel.size) return;
    const problem = mergeProblem(Array.from(workSel), all);
    $('workMergeText').textContent = `${workSel.size}作品を選択中`;
    $('workMergeNote').textContent = workSel.size >= 2 ? problem : '';
    $('workMergeBtn').disabled = !!problem;
  }
  function openWorkMerge(gids) {
    const all = buildWorkGroups(txAll);
    const problem = mergeProblem(gids, all);
    if (problem) { showToast(problem, true); return; }
    mergeMode = 'work';
    mergeGids = gids.slice();
    const gs = gids.map((id) => all.get(id));
    $('workMergeTitle').textContent = '作品をまとめる';
    $('workMergeLead').textContent = `${gs.length}つの作品名を、1つの作品として集計します。取引のデータは書き換えません（あとから解除できます）。表示する作品名を選ぶか、入力してください。`;
    $('workMergeNameLabel').textContent = '表示する作品名';
    fillMergeNames(gs.map((g) => ({ name: g.name, sales: g.sales })), '件');
    openModal('workMergeOverlay');
  }
  // 「まとめる」画面の名前の選択肢（作品・顧客で共用）。件数の多いものを既定の表示名にする
  function fillMergeNames(items, unit) {
    const box = $('workMergeNames');
    box.textContent = '';
    const names = items.slice().sort((a, b) => b.sales - a.sales);
    names.forEach((n, i) => {
      const lab = el('label');
      const r = el('input');
      r.type = 'radio';
      r.name = 'workMergePick';
      r.checked = i === 0;
      r.addEventListener('change', () => { if (r.checked) $('workMergeName').value = n.name; });
      lab.append(r, el('span', '', n.name), el('small', 'num', `${n.sales}${unit}`));
      box.append(lab);
    });
    $('workMergeName').value = names[0].name;
    $('workMergeError').textContent = '';
  }
  async function doWorkMerge() {
    const all = buildWorkGroups(txAll);
    const problem = mergeProblem(mergeGids, all);
    if (problem) { $('workMergeError').textContent = problem; return; }
    const name = cleanName($('workMergeName').value);
    if (!name) { $('workMergeError').textContent = '作品名を入力してください'; return; }
    if (name.length > WORK_NAME_MAX) { $('workMergeError').textContent = `作品名は${WORK_NAME_MAX}文字までです`; return; }
    const gs = mergeGids.map((id) => all.get(id));
    const brand = gs[0].brand;
    // すでにまとめた作品が含まれていれば、その作品を残して他を吸収する（2つ以上なら先頭を残す）
    const existing = gs.filter((g) => g.workId).map((g) => g.workId);
    const now = Date.now();
    const targetId = existing[0] || ('w_' + stamp(now) + '_' + randId(4));
    const prev = worksById.get(targetId);
    const keys = new Set();
    gs.forEach((g) => g.titles.forEach((ti, k) => keys.add(k)));
    workAliases.forEach((a) => { if (existing.includes(a.workId)) keys.add(a.key); }); // 取引のない表記も引き継ぐ
    try {
      const tx = requireDb().transaction([S_WORKS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      try {
        const sW = tx.objectStore(S_WORKS);
        const sA = tx.objectStore(S_ALIASES);
        sW.put({ id: targetId, brand, name, createdAt: prev ? prev.createdAt : now, updatedAt: now });
        existing.slice(1).forEach((id) => sW.delete(id));
        keys.forEach((k) => sA.put({ id: workAliasId(brand, k), type: 'work', brand, key: k, workId: targetId, createdAt: now }));
      } catch (syncErr) {
        console.error(syncErr);
        try { tx.abort(); } catch (e) { /* すでに終了している */ }
      }
      await done;
    } catch (err) {
      console.error('作品をまとめられませんでした', err);
      $('workMergeError').textContent = 'まとめられませんでした。データは変わっていません。';
      return;
    }
    closeModal('workMergeOverlay');
    mergeGids.forEach((id) => workSel.delete(id));
    await reloadAndRender();
    showToast(`「${name}」としてまとめました`);
  }

  /* ---- まとめの名前変更・解除 ---- */
  function openWorkEdit(gid) {
    const workId = gid.startsWith('w:') ? gid.slice(2) : null;
    const w = workId ? worksById.get(workId) : null;
    if (!w) return;
    workEditGid = gid;
    $('workEditName').value = w.name;
    $('workEditError').textContent = '';
    const ul = $('workEditTitles');
    ul.textContent = '';
    allTitlesOfWork(workId).forEach((t) => ul.append(el('li', '', t.noTx ? `${t.name}（取引なし）` : `${t.name}（${t.sales}件・${yen(t.net)}）`)));
    openModal('workEditOverlay');
  }
  async function saveWorkName() {
    const w = workEditGid ? worksById.get(workEditGid.slice(2)) : null;
    if (!w) { closeModal('workEditOverlay'); return; }
    const name = cleanName($('workEditName').value);
    if (!name) { $('workEditError').textContent = '作品名を入力してください'; return; }
    if (name.length > WORK_NAME_MAX) { $('workEditError').textContent = `作品名は${WORK_NAME_MAX}文字までです`; return; }
    try { await putOne(S_WORKS, Object.assign({}, w, { name, updatedAt: Date.now() })); } catch (e) {
      console.error(e);
      $('workEditError').textContent = '保存できませんでした';
      return;
    }
    closeModal('workEditOverlay');
    await reloadAndRender();
    showToast('作品名を変更しました');
  }
  async function unmergeWork() {
    const w = workEditGid ? worksById.get(workEditGid.slice(2)) : null;
    if (!w) { closeModal('workEditOverlay'); return; }
    const n = allTitlesOfWork(w.id).length;
    const ok = await confirmDialog(`「${w.name}」のまとめを解除しますか？\n${n}つの作品名が、それぞれ別の作品として集計されるようになります。取引のデータは変わりません。`, '解除する');
    if (!ok) return;
    try {
      const tx = requireDb().transaction([S_WORKS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      tx.objectStore(S_WORKS).delete(w.id);
      workAliases.forEach((a) => { if (a.workId === w.id) tx.objectStore(S_ALIASES).delete(a.id); });
      await done;
    } catch (e) {
      console.error(e);
      showToast('解除できませんでした。データは変わっていません。', true);
      return;
    }
    closeModal('workEditOverlay');
    if (txWorkFilter && txWorkFilter.gid === workEditGid) txWorkFilter = null;
    await reloadAndRender();
    showToast('まとめを解除しました');
  }

  /* ===================== 顧客管理（購入履歴・名寄せ・ゲストのnote ID） ===================== */
  // 顧客の単位：購入者名（NFKC正規化）の完全一致で、ブランドをまたいで1人。表記違いは人が「まとめる」（自動ではまとめない）。
  // 「ゲスト」等の共通表記は名前では人を特定できないので、取引ごとにnote IDを入れて顧客に割り当てる（入れるまでは「特定待ち」）。
  // 「ゲストユーザー」は追えないので対象外（売上の集計には含める）。まとめ・割り当ては readers と aliases に持ち、取引は書き換えない
  const READER_NAME_MAX = 100;
  let custShown = PAGE_SIZE;
  let mergeMode = 'work'; // 「まとめる」画面を作品と顧客で共用する
  // だれの支払いかの決め方は sideops-buyers.js（BACKROOM と同じ部品。片方だけ直して食い違わないように。2026-12-30）
  const SB = window.SOBuyers, SR = window.SORelease;
  const buyerAliasId = SB.buyerId, buyerTxAliasId = SB.buyerTxId, buyerCategory = SB.category;
  const customerGidOf = (t) => SB.gidOf(t, (id) => buyerTxAliases.get(id) || buyerAliases.get(id), (id) => readersById.has(id));
  // note ID：アカウントページのURL（https://note.com/xxxx や note.com/xxxx/n/…）を貼っても、IDだけを取り出す
  function parseNoteId(input) {
    let s = nfkc(input).trim();
    if (!s) return { ok: true, id: '' };
    const m = /^(?:https?:\/\/)?(?:www\.)?note\.com\/@?([A-Za-z0-9_]+)(?:[/?#].*)?$/i.exec(s);
    s = m ? m[1] : s.replace(/^@/, '');
    if (!/^[A-Za-z0-9_]+$/.test(s) || s.length > NOTE_ID_MAX) return { ok: false, msg: 'note IDは英数字と「_」です（アカウントページのURLを貼っても構いません）' };
    return { ok: true, id: s };
  }
  function readerByNoteId(id) {
    const k = String(id || '').toLowerCase();
    if (!k) return null;
    for (const r of readersById.values()) if (r.noteId && String(r.noteId).toLowerCase() === k) return r;
    return null;
  }
  function shownName(name) { return shownBuyer(name, 'unmatched'); }
  function shownNoteId(id) { return id ? (ui.mask ? '@●●●' : '@' + id) : ''; }

  function buildCustomerGroups(txs) {
    const groups = new Map();
    const pending = [];
    let excluded = 0;
    txs.forEach((t) => {
      const gid = customerGidOf(t);
      if (!gid) {
        if (buyerCategory(t) === 'excluded') excluded++; else pending.push(t);
        return;
      }
      let g = groups.get(gid);
      if (!g) {
        g = { gid, readerId: gid.startsWith('r:') ? gid.slice(2) : null, names: new Map(), txs: [], brands: new Set(), net: 0, sales: 0, first: t.date, last: t.date };
        groups.set(gid, g);
      }
      g.txs.push(t);
      g.brands.add(t.brand);
      if (buyerCategory(t) === 'person') {
        // txAll は新しい順なので、最初に出てきた表記がその名前の最新の表記
        const nm = g.names.get(t.buyerKey) || { key: t.buyerKey, name: t.buyerName, sales: 0 };
        if (t.kind === 'sale') nm.sales++;
        g.names.set(t.buyerKey, nm);
      }
      g.net += t.amount || 0;
      if (t.kind === 'sale') g.sales++;
      if (t.date < g.first) g.first = t.date;
      if (t.date > g.last) g.last = t.date;
    });
    groups.forEach((g) => {
      const r = g.readerId ? readersById.get(g.readerId) : null;
      g.reader = r;
      g.noteId = r && r.noteId ? r.noteId : '';
      g.name = r ? r.name : (g.names.size ? g.names.values().next().value.name : g.noteId);
    });
    return { groups, pending, excluded };
  }

  function renderCustFilters() {
    fillSelect($('cBrand'), 'すべてのブランド', brands.map((b) => ({ value: b.id, label: b.name })), true);
  }

  function renderCustomers() {
    const list = $('custList');
    list.textContent = '';
    $('custSummary').textContent = '';
    $('custNote').textContent = '';
    $('custMore').style.display = 'none';
    const allRes = buildCustomerGroups(txAll);
    custSel.forEach((gid) => { if (!allRes.groups.has(gid)) custSel.delete(gid); });
    renderCustSuggest(allRes.groups);
    renderCustMergeBar(allRes.groups);
    renderPendingGuests(allRes.pending);
    if (!txAll.length) {
      const es = el('div', 'empty-state');
      es.append(el('div', 'big', 'まだ顧客のデータがありません'), el('div', 'small', '「データ取込」タブから、noteの販売履歴CSVを読み込んでください。'));
      list.append(es);
      return;
    }
    const fb = $('cBrand').value;
    const sortBy = $('cSort').value;
    const q = normKey($('cQuery').value).toLowerCase();
    const res = buildCustomerGroups(txAll.filter((t) => !fb || t.brand === fb));
    let gs = Array.from(res.groups.values());
    if (q) gs = gs.filter((g) => [g.name, g.noteId, ...Array.from(g.names.keys())].some((v) => String(v || '').toLowerCase().includes(q)));
    const byName = (a, b) => String(a.name).localeCompare(String(b.name), 'ja');
    const sorters = {
      net: (a, b) => b.net - a.net || b.sales - a.sales || byName(a, b),
      count: (a, b) => b.sales - a.sales || b.net - a.net || byName(a, b),
      last: (a, b) => (a.last < b.last ? 1 : a.last > b.last ? -1 : byName(a, b)),
      name: byName,
    };
    gs.sort(sorters[sortBy] || sorters.net);
    const item = (label, value, cls) => { const s = el('span', cls || '', label); s.append(el('b', 'num', value)); return s; };
    $('custSummary').append(
      item('顧客', `${gs.length}人`),
      item('累計', yen(gs.reduce((s, g) => s + g.net, 0)), 'is-net'),
      item('購入', `${gs.reduce((s, g) => s + g.sales, 0)}件`)
    );
    if (!gs.length) list.append(el('div', 'hist-empty', q ? '条件に合う顧客はいません。' : '顧客として集計できる取引はありません。'));
    const frag = document.createDocumentFragment();
    gs.slice(0, custShown).forEach((g) => frag.append(custRowEl(g)));
    list.append(frag);
    const rest = gs.length - custShown;
    $('custMore').style.display = rest > 0 ? 'block' : 'none';
    $('custMore').textContent = `さらに表示（残り${rest}人）`;
    const notes = ['金額は差引（売上−返金）・税込の販売額、回数は購入（売上）の件数です。名前を押すと購入履歴を開きます。同じ人の表記違いは、左のチェックで選んで「まとめる」と1人として集計できます（取引のデータは書き換えず、いつでも解除できます）。'];
    if (res.excluded) notes.push(`「ゲストユーザー」の取引${res.excluded}件は、アカウントのない購入で誰かを追えないため、顧客管理の対象外です（売上の集計には含みます）。`);
    $('custNote').textContent = notes.join('');
  }

  function custRowEl(g) {
    const row = el('div', 'cust-row' + (custSel.has(g.gid) ? ' is-selected' : ''));
    const cb = el('input');
    cb.type = 'checkbox';
    cb.checked = custSel.has(g.gid);
    cb.setAttribute('aria-label', `「${shownName(g.name)}」を選ぶ（まとめる用）`);
    cb.addEventListener('change', () => {
      if (cb.checked) custSel.add(g.gid); else custSel.delete(g.gid);
      row.classList.toggle('is-selected', cb.checked);
      renderCustMergeBar(buildCustomerGroups(txAll).groups);
    });
    const main = el('div', 'work-main');
    const title = el('button', 'work-title', shownName(g.name));
    title.type = 'button';
    title.title = '購入履歴を開く';
    title.addEventListener('click', () => openCustEdit(g.gid));
    const meta = el('div', 'work-meta');
    Array.from(g.brands).forEach((b) => meta.append(brandChip(b)));
    if (g.noteId) meta.append(el('span', 'tag is-ok', shownNoteId(g.noteId)));
    if (g.names.size > 1) meta.append(el('span', 'tag', `${g.names.size}表記をまとめ済み`));
    main.append(title, meta);
    const cnt = el('div', 'cust-count num', `${g.sales}回`);
    const amount = el('div', 'work-amount num' + (g.net < 0 ? ' is-neg' : ''), yen(g.net));
    amount.append(el('small', '', `最終 ${String(g.last).replace(/-/g, '/')}`));
    row.append(cb, main, cnt, amount);
    return row;
  }

  /* ---- 特定待ちのゲスト（note IDの割り当て） ---- */
  function renderPendingGuests(pending) {
    const block = $('pendingBlock');
    block.classList.toggle('is-hidden', !pending.length);
    $('pendingCount').textContent = `${pending.length}件`;
    const box = $('pendingList');
    box.textContent = '';
    pending.slice(0, 200).forEach((t) => {
      const row = el('div', 'pend-row');
      const info = el('div', 'pend-info');
      const top = el('div', 'pend-top');
      top.append(el('span', 'num', fmtDateTimeIso(t.paidAt)), brandChip(t.brand), el('span', 'pend-buyer', t.buyerName || '（名前なし）'));
      const work = el('div', 'pend-work', t.contentName || '（作品名なし）');
      work.title = t.contentName || '';
      info.append(top, work);
      const amount = el('div', 'work-amount num', yen(t.amount));
      const form = el('div', 'pend-form');
      const input = el('input', 'field-input');
      input.type = 'text';
      input.maxLength = 200;
      input.placeholder = 'note ID またはURL';
      input.setAttribute('aria-label', `${fmtDateTimeIso(t.paidAt)}の取引の購入者のnote ID`);
      // 会費の支払いなら、その頃のメンバー一覧から候補を出す（選ぶと note ID が入る。2026-12-30 に BACKROOM から移した）
      const cand = guestCandidates(t);
      if (cand.length) {
        const sel = el('select', 'field-select'); sel.setAttribute('aria-label', '候補から選ぶ');
        sel.append(new Option(`候補から選ぶ（${cand.length}人）`, '')); cand.forEach((m) => sel.append(new Option(ui.mask ? shownNoteId(m.noteId) : `${m.name}（@${m.noteId}）`, m.noteId)));
        sel.addEventListener('change', () => { input.value = sel.value; }); form.append(sel);
      }
      const btn = el('button', 'btn', '割り当て');
      btn.type = 'button';
      const err = el('div', 'form-error');
      btn.addEventListener('click', () => assignGuest(t, input, err));
      input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) assignGuest(t, input, err); });
      form.append(input, btn);
      row.append(info, amount, form, err);
      box.append(row);
    });
    if (pending.length > 200) box.append(el('div', 'hist-empty', `ほか${pending.length - 200}件（新しい順に200件まで表示）`));
  }
  // ゲストの支払いの候補：前後35日でいちばん近いメンバー一覧から、同じ頃の支払いがまだ見つかっていない人。
  // 同じ名目で払ったと分かっている人のプランに絞る（だれも分かっていなければ、会費かどうか決められないので出さない）
  function guestCandidates(t) {
    const day = (s) => Date.parse(s + 'T00:00:00Z') / 86400000, near = membership.snapshots.map((s) => ({ s, d: day(s.date) - day(t.date) })).filter((x) => Math.abs(x.d) <= 35).sort((a, b) => (a.d < 0) - (b.d < 0) || Math.abs(a.d) - Math.abs(b.d))[0];
    if (!near) return [];
    const paid = new Map(); // note ID・名前 → 同じ名目の支払いの日
    txAll.forEach((x) => { if (x.kind !== 'sale' || x.contentKey !== t.contentKey) return; const gid = customerGidOf(x); if (!gid) return; const r = gid.startsWith('r:') ? readersById.get(gid.slice(2)) : null; [r && r.noteId && '@' + String(r.noteId).toLowerCase(), 'n:' + normKey(r ? r.name : x.buyerName)].forEach((k) => { if (k) paid.set(k, (paid.get(k) || []).concat(x.date)); }); });
    const daysOf = (m) => (paid.get('@' + String(m.noteId || '').toLowerCase()) || []).concat(SB.isGeneric(m.name) ? [] : paid.get('n:' + normKey(m.name)) || []);
    const plans = new Set(membership.snapshots.flatMap((s) => s.members.filter((m) => daysOf(m).length).map((m) => m.plan)));
    return near.s.members.filter((m) => m.noteId && plans.has(m.plan) && !daysOf(m).some((d) => Math.abs(day(d) - day(t.date)) <= 20));
  }
  async function assignGuest(t, input, errEl) {
    const p = parseNoteId(input.value);
    if (!p.ok) { errEl.textContent = p.msg; return; }
    if (!p.id) { errEl.textContent = 'note IDを入力してください'; return; }
    errEl.textContent = '';
    const now = Date.now();
    let r = readerByNoteId(p.id);
    const isNew = !r;
    if (!r) r = { id: 'r_' + stamp(now) + '_' + randId(4), name: p.id, noteId: p.id, createdAt: now, updatedAt: now };
    try {
      const tx = requireDb().transaction([S_READERS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      if (isNew) tx.objectStore(S_READERS).put(r);
      tx.objectStore(S_ALIASES).put({ id: buyerTxAliasId(t.id), type: 'buyerTx', txRecordId: t.id, readerId: r.id, createdAt: now });
      await done;
    } catch (e) {
      console.error('割り当てに失敗しました', e);
      errEl.textContent = '保存できませんでした。データは変わっていません。';
      return;
    }
    await reloadAndRender();
    showToast(isNew ? `新しい顧客（${shownNoteId(p.id)}）として登録しました` : `${shownName(r.name)}（${shownNoteId(r.noteId)}）に割り当てました`);
  }

  /* ---- 表記違いの候補（顧客） ---- */
  function custSuggestions(groups) {
    const buckets = new Map();
    groups.forEach((g) => {
      g.names.forEach((nm) => {
        const lk = looseTitleKey(nm.name);
        if (!lk) return;
        if (!buckets.has(lk)) buckets.set(lk, new Map());
        buckets.get(lk).set(g.gid, g);
      });
    });
    const out = [];
    buckets.forEach((m) => {
      if (m.size < 2) return;
      const gids = Array.from(m.keys()).sort();
      const sig = gids.join('|');
      if (!custSuggestIgnore.includes(sig)) out.push({ sig, gids, groups: gids.map((id) => m.get(id)) });
    });
    return out;
  }
  function renderCustSuggest(groups) {
    const sugs = custSuggestions(groups);
    $('custSuggest').classList.toggle('is-hidden', !sugs.length);
    const box = $('custSuggestList');
    box.textContent = '';
    sugs.forEach((s) => {
      const item = el('div', 'sug-item');
      const ul = el('ul', 'sug-titles');
      s.groups.forEach((g) => {
        const li = el('li', '', shownName(g.name));
        li.append(el('small', 'num', `${g.sales}回・${yen(g.net)}`));
        ul.append(li);
      });
      const acts = el('div', 'sug-actions');
      const no = el('button', 'btn', '別の人');
      no.type = 'button';
      no.addEventListener('click', async () => {
        custSuggestIgnore = custSuggestIgnore.concat([s.sig]);
        try { await putOne(S_SETTINGS, { key: 'custSuggestIgnore', value: custSuggestIgnore }); } catch (e) { console.error(e); showToast('保存できませんでした', true); }
        renderCustomers();
      });
      const yes = el('button', 'btn primary', 'まとめる');
      yes.type = 'button';
      yes.addEventListener('click', () => openCustMerge(s.gids));
      acts.append(no, yes);
      item.append(ul, acts);
      box.append(item);
    });
  }

  /* ---- 顧客をまとめる ---- */
  function custMergeProblem(gids, groups) {
    const gs = gids.map((id) => groups.get(id)).filter(Boolean);
    if (gs.length < 2) return 'まとめる顧客を2人以上選んでください';
    const ids = new Set(gs.map((g) => String(g.noteId || '').toLowerCase()).filter(Boolean));
    if (ids.size > 1) return 'note IDが違う顧客はまとめられません（別の人です）';
    return '';
  }
  function renderCustMergeBar(groups) {
    const bar = $('custMergeBar');
    bar.classList.toggle('is-hidden', !custSel.size);
    if (!custSel.size) return;
    const problem = ui.mask ? '伏せ字を解除すると、まとめられます' : custMergeProblem(Array.from(custSel), groups);
    $('custMergeText').textContent = `${custSel.size}人を選択中`;
    $('custMergeNote').textContent = custSel.size >= 2 || ui.mask ? problem : '';
    $('custMergeBtn').disabled = !!problem;
  }
  function openCustMerge(gids) {
    if (ui.mask) { showToast('伏せ字を解除すると、まとめられます', true); return; }
    const groups = buildCustomerGroups(txAll).groups;
    const problem = custMergeProblem(gids, groups);
    if (problem) { showToast(problem, true); return; }
    mergeMode = 'cust';
    custMergeGids = gids.slice();
    const gs = gids.map((id) => groups.get(id));
    $('workMergeTitle').textContent = '顧客をまとめる';
    $('workMergeLead').textContent = `${gs.length}人を、同じ1人の顧客として集計します。取引のデータは書き換えません（あとから解除できます）。表示する名前を選ぶか、入力してください。`;
    $('workMergeNameLabel').textContent = '表示する名前';
    fillMergeNames(gs.map((g) => ({ name: g.name, sales: g.sales })), '回');
    openModal('workMergeOverlay');
  }
  async function doCustMerge() {
    const groups = buildCustomerGroups(txAll).groups;
    const problem = ui.mask ? '伏せ字を解除すると、まとめられます' : custMergeProblem(custMergeGids, groups);
    if (problem) { $('workMergeError').textContent = problem; return; }
    const name = cleanName($('workMergeName').value);
    if (!name) { $('workMergeError').textContent = '名前を入力してください'; return; }
    if (name.length > READER_NAME_MAX) { $('workMergeError').textContent = `名前は${READER_NAME_MAX}文字までです`; return; }
    const gs = custMergeGids.map((id) => groups.get(id));
    const existing = gs.filter((g) => g.readerId).map((g) => g.readerId);
    const noteId = (gs.find((g) => g.noteId) || {}).noteId || null;
    const now = Date.now();
    const targetId = existing[0] || ('r_' + stamp(now) + '_' + randId(4));
    const prev = readersById.get(targetId);
    const absorbed = existing.slice(1);
    const keys = new Set();
    gs.forEach((g) => g.names.forEach((nm, k) => keys.add(k)));
    buyerAliases.forEach((a) => { if (existing.includes(a.readerId)) keys.add(a.key); }); // 取引のない表記も引き継ぐ
    try {
      const tx = requireDb().transaction([S_READERS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      try {
        const sR = tx.objectStore(S_READERS);
        const sA = tx.objectStore(S_ALIASES);
        sR.put({ id: targetId, name, noteId, createdAt: prev ? prev.createdAt : now, updatedAt: now });
        absorbed.forEach((id) => sR.delete(id));
        keys.forEach((k) => sA.put({ id: buyerAliasId(k), type: 'buyer', key: k, readerId: targetId, createdAt: now }));
        buyerTxAliases.forEach((a) => { if (absorbed.includes(a.readerId)) sA.put(Object.assign({}, a, { readerId: targetId })); });
      } catch (syncErr) {
        console.error(syncErr);
        try { tx.abort(); } catch (e) { /* すでに終了している */ }
      }
      await done;
    } catch (err) {
      console.error('顧客をまとめられませんでした', err);
      $('workMergeError').textContent = 'まとめられませんでした。データは変わっていません。';
      return;
    }
    closeModal('workMergeOverlay');
    custMergeGids.forEach((id) => custSel.delete(id));
    await reloadAndRender();
    showToast(`「${shownName(name)}」としてまとめました`);
  }

  /* ---- 顧客の詳細（購入履歴・名前・note ID・解除） ---- */
  function openCustEdit(gid) {
    const g = buildCustomerGroups(txAll).groups.get(gid);
    if (!g) return;
    custEditGid = gid;
    const locked = ui.mask;
    $('custName').value = locked ? shownName(g.name) : g.name;
    $('custNoteId').value = locked ? shownNoteId(g.noteId) : g.noteId;
    $('custName').disabled = locked;
    $('custNoteId').disabled = locked;
    $('custSave').disabled = locked;
    $('custReset').disabled = locked || !g.readerId;
    $('custReset').style.display = g.readerId ? '' : 'none';
    $('custError').textContent = locked ? '伏せ字を解除すると、名前やnote IDを編集できます' : '';
    const names = Array.from(g.names.values()).map((n) => shownName(n.name));
    $('custStats').textContent = `${g.sales}回の購入・累計 ${yen(g.net)}・初回 ${String(g.first).replace(/-/g, '/')}・最終 ${String(g.last).replace(/-/g, '/')}` +
      (names.length > 1 ? `\nまとめている表記：${names.join('／')}` : '');
    const box = $('custHistory');
    box.textContent = '';
    g.txs.forEach((t) => {
      const row = el('div', 'ch-row' + (t.kind === 'refund' ? ' is-neg' : ''));
      row.append(el('span', 'ch-date num', fmtDateTimeIso(t.paidAt).slice(0, 10)), brandChip(t.brand));
      const work = el('span', 'ch-work', t.contentName || '（作品名なし）');
      work.title = t.contentName || '';
      row.append(work, el('span', 'ch-amount num', yen(t.amount)));
      const ax = buyerTxAliases.get(buyerTxAliasId(t.id));
      if (ax && ax.readerId === g.readerId) {
        const un = el('button', 'btn', '割り当てを外す');
        un.type = 'button';
        un.title = 'このゲストの取引を「特定待ち」に戻す';
        un.disabled = locked;
        un.addEventListener('click', () => unassignGuest(t));
        row.append(un);
      } else row.append(el('span'));
      box.append(row);
    });
    openModal('custOverlay');
  }
  async function saveCust() {
    if (ui.mask) return;
    const g = buildCustomerGroups(txAll).groups.get(custEditGid);
    if (!g) { closeModal('custOverlay'); return; }
    const name = cleanName($('custName').value);
    if (!name) { $('custError').textContent = '名前を入力してください'; return; }
    if (name.length > READER_NAME_MAX) { $('custError').textContent = `名前は${READER_NAME_MAX}文字までです`; return; }
    const p = parseNoteId($('custNoteId').value);
    if (!p.ok) { $('custError').textContent = p.msg; return; }
    const other = p.id ? readerByNoteId(p.id) : null;
    if (other && other.id !== g.readerId) {
      $('custError').textContent = `このnote IDは別の顧客「${other.name}」に登録済みです。同じ人なら、2人を選んで「まとめる」でまとめてください`;
      return;
    }
    if (!g.readerId && name === g.name && !p.id) { closeModal('custOverlay'); return; } // 何も変わっていない
    const now = Date.now();
    try {
      const tx = requireDb().transaction([S_READERS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      if (g.reader) {
        tx.objectStore(S_READERS).put(Object.assign({}, g.reader, { name, noteId: p.id || null, updatedAt: now }));
      } else {
        // 名前だけの顧客に名前の変更・note IDを付けるときは、顧客のレコードを作って名前の表記を紐付ける
        const id = 'r_' + stamp(now) + '_' + randId(4);
        tx.objectStore(S_READERS).put({ id, name, noteId: p.id || null, createdAt: now, updatedAt: now });
        g.names.forEach((nm, k) => tx.objectStore(S_ALIASES).put({ id: buyerAliasId(k), type: 'buyer', key: k, readerId: id, createdAt: now }));
      }
      await done;
    } catch (e) {
      console.error(e);
      $('custError').textContent = '保存できませんでした。データは変わっていません。';
      return;
    }
    closeModal('custOverlay');
    await reloadAndRender();
    showToast('顧客の情報を保存しました');
  }
  async function unassignGuest(t) {
    try {
      const tx = requireDb().transaction(S_ALIASES, 'readwrite');
      const done = txDone(tx);
      tx.objectStore(S_ALIASES).delete(buyerTxAliasId(t.id));
      await done;
    } catch (e) {
      console.error(e);
      showToast('外せませんでした。データは変わっていません。', true);
      return;
    }
    await reloadAndRender();
    const g = buildCustomerGroups(txAll).groups.get(custEditGid);
    if (g) openCustEdit(custEditGid); else closeModal('custOverlay');
    showToast('割り当てを外しました（特定待ちに戻りました）');
  }
  async function resetCust() {
    const g = buildCustomerGroups(txAll).groups.get(custEditGid);
    if (!g || !g.readerId || ui.mask) return;
    let assigned = 0;
    buyerTxAliases.forEach((a) => { if (a.readerId === g.readerId) assigned++; });
    const ok = await confirmDialog(
      `「${g.name}」のまとめとnote IDを解除しますか？\n名前でまとめた表記はそれぞれ別の顧客に戻り、note IDで割り当てたゲストの取引${assigned}件は「特定待ち」に戻ります。取引のデータは変わりません。`,
      '解除する'
    );
    if (!ok) return;
    try {
      const tx = requireDb().transaction([S_READERS, S_ALIASES], 'readwrite');
      const done = txDone(tx);
      tx.objectStore(S_READERS).delete(g.readerId);
      buyerAliases.forEach((a) => { if (a.readerId === g.readerId) tx.objectStore(S_ALIASES).delete(a.id); });
      buyerTxAliases.forEach((a) => { if (a.readerId === g.readerId) tx.objectStore(S_ALIASES).delete(a.id); });
      await done;
    } catch (e) {
      console.error(e);
      showToast('解除できませんでした。データは変わっていません。', true);
      return;
    }
    closeModal('custOverlay');
    await reloadAndRender();
    showToast('まとめとnote IDを解除しました');
  }

  /* ===================== バックアップ（書き出し・復元） ===================== */
  // 取込のデータは元のCSVから作り直せるが、作品のまとめなどの手作業はCSVから作り直せない。
  // そのため、手作業のデータがあるときだけ「最後の書き出しから7日」で☰に印を付ける
  const BACKUP_STORES = [S_TX, S_IMPORTS, S_READERS, S_WORKS, S_ALIASES, S_PROFILES, S_SETTINGS];
  // 2026-11-29〜：スキの記録も書き出す。これより前のバックアップには無いので、復元のときは「あれば置き換え、無ければ今のまま」
  const BACKUP_OPTIONAL = [S_LIKES, S_RATES, S_REACT];
  function manualDataSince() {
    let t = 0;
    const see = (x) => { const c = Number(x.createdAt) || 0; if (c && (!t || c < t)) t = c; };
    [workAliases, buyerAliases, buyerTxAliases, releaseAliases, readersById].forEach((m) => m.forEach(see));
    reactions.since().forEach((c) => see({ createdAt: c })); // 貼り付けた一覧も、後から同じ日のものは作り直せない
    costs.items.forEach(see); // コストも手入力（CSVから作り直せない。2026-11-26）
    return t;
  }
  function backupStatus() {
    const since = manualDataSince();
    if (!since) return { needed: false };
    const ref = backupInfo.lastExportAt || since;
    const days = Math.floor((Date.now() - ref) / 86400000);
    return { needed: true, never: !backupInfo.lastExportAt, days, warn: days >= BACKUP_WARN_DAYS };
  }
  function renderBackupAlert() {
    scheduleIntelFeed(); // 書き出した・手作業のデータが増えたことを本体のLOGへ（まとめて送る）
    const st = backupStatus();
    const item = $('menuBackupExport');
    let label = 'バックアップを書き出す';
    if (st.needed) label += st.never ? '（まだ書き出していません）' : `（前回から${st.days}日）`;
    item.textContent = label;
    item.classList.toggle('is-alert', !!st.warn);
    menuBtn.classList.toggle('has-alert', !!st.warn);
    menuBtn.title = st.warn ? 'バックアップを書き出してください（作品のまとめは元のCSVから作り直せません）' : '';
  }
  async function exportBackup() {
    let obj;
    try {
      const stores = {};
      const all = BACKUP_STORES.concat(BACKUP_OPTIONAL);
      const tx = requireDb().transaction(all, 'readonly');
      await Promise.all(all.map(async (s) => { stores[s] = await reqP(tx.objectStore(s).getAll()); }));
      obj = { format: BACKUP_FORMAT, version: BACKUP_VERSION, dbVersion: DB_VERSION, exportedAt: new Date().toISOString(), stores };
    } catch (e) {
      console.error('バックアップの作成に失敗しました', e);
      showToast('バックアップを作れませんでした', true);
      return;
    }
    const now = Date.now();
    const s = stamp(now);
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([JSON.stringify(obj)], { type: 'application/json' }));
    a.download = `recon-backup-${s.slice(0, 8)}-${s.slice(8, 12)}.json`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 10000);
    backupInfo = { lastExportAt: now };
    try { await putOne(S_SETTINGS, { key: 'backup', value: backupInfo }); } catch (e) { console.error(e); }
    renderBackupAlert();
    showToast('バックアップを書き出しました。購入者名を含むので、公開の場所には置かないでください');
  }
  function validateBackup(obj) {
    if (!obj || typeof obj !== 'object' || obj.format !== BACKUP_FORMAT) return { ok: false, msg: 'RECONのバックアップファイルではありません' };
    if (obj.version !== BACKUP_VERSION) return { ok: false, msg: '対応していない形式のバックアップです（新しいRECONで書き出した可能性があります）' };
    if (!obj.stores || typeof obj.stores !== 'object') return { ok: false, msg: 'バックアップの中身が壊れています' };
    for (const s of BACKUP_STORES) {
      const arr = obj.stores[s];
      const keyField = s === S_SETTINGS ? 'key' : 'id';
      if (!Array.isArray(arr)) return { ok: false, msg: `バックアップの中身が壊れています（${s}がありません）` };
      if (arr.some((r) => !r || typeof r !== 'object' || typeof r[keyField] !== 'string' || !r[keyField])) return { ok: false, msg: `バックアップの中身が壊れています（${s}）` };
    }
    for (const s of BACKUP_OPTIONAL) {
      const arr = obj.stores[s];
      if (arr === undefined) continue;
      if (!Array.isArray(arr) || arr.some((r) => !r || typeof r !== 'object' || typeof r.id !== 'string' || !r.id)) return { ok: false, msg: `バックアップの中身が壊れています（${s}）` };
    }
    if (obj.stores[S_TX].some((t) => typeof t.amount !== 'number' || typeof t.ym !== 'string' || typeof t.brand !== 'string')) {
      return { ok: false, msg: 'バックアップの中身が壊れています（取引）' };
    }
    return { ok: true };
  }
  async function importBackup(file) {
    if (!file) return;
    if (!/\.json$/i.test(file.name)) { showToast('バックアップ（.json）を選んでください', true); return; }
    if (file.size > BACKUP_MAX_BYTES) { showToast('ファイルが大きすぎます', true); return; }
    let obj;
    try { obj = JSON.parse(await file.text()); } catch (e) { showToast('バックアップを読み取れません（JSONではありません）', true); return; }
    const v = validateBackup(obj);
    if (!v.ok) { showToast(v.msg, true); return; }
    const cnt = (st) => (Array.isArray(st[S_WORKS]) ? st[S_WORKS].length : 0);
    const cur = `取引${txAll.length}件・取込の履歴${imports.length}件・作品のまとめ${worksById.size}件`;
    const nxt = `取引${obj.stores[S_TX].length}件・取込の履歴${obj.stores[S_IMPORTS].length}件・作品のまとめ${cnt(obj.stores)}件`;
    const when = Date.parse(obj.exportedAt);
    const ok = await confirmDialog(
      `バックアップから復元しますか？\n書き出した日時：${Number.isFinite(when) ? fmtTs(when) : '不明'}\n\n今のデータ（${cur}）をすべて消して、バックアップの内容（${nxt}）に置き換えます。元に戻せません。\n※心配なら、先に今のデータを書き出しておいてください。`,
      '置き換える'
    );
    if (!ok) return;
    closePreview();
    try {
      const targets = BACKUP_STORES.concat(BACKUP_OPTIONAL.filter((s) => Array.isArray(obj.stores[s])));
      const tx = requireDb().transaction(targets, 'readwrite');
      const done = txDone(tx);
      try {
        targets.forEach((s) => {
          const st = tx.objectStore(s);
          st.clear();
          obj.stores[s].forEach((r) => st.put(r));
        });
      } catch (syncErr) {
        console.error(syncErr);
        try { tx.abort(); } catch (e) { /* すでに終了している */ }
      }
      await done;
    } catch (err) {
      console.error('復元に失敗しました', err);
      showToast('復元できませんでした。データは変わっていません。', true);
      return;
    }
    workSel = new Set();
    txWorkFilter = null;
    await reloadAndRender();
    showToast('バックアップから復元しました');
  }

  function renderAll() {
    maskBtn.setAttribute('aria-pressed', ui.mask ? 'true' : 'false');
    menuBtn.classList.toggle('is-masked', ui.mask);
    $('menuMask').textContent = ui.mask ? '伏せ字をやめる' : '伏せ字にする';
    renderHistory();
    renderTxFilters();
    renderTx();
    top.render();
    renderWorkFilters();
    renderWorks();
    renderCustFilters();
    renderCustomers();
    renderFans();
    reactions.render();
    renderBackupAlert();
    if (preview) renderPreview();
    scheduleIntelFeed();
  }

  /* ===================== ブランドの管理 ===================== */
  function renderBrandModal() {
    const box = $('brandRows');
    box.textContent = '';
    $('brandError').textContent = '';
    if (!brands.length) box.append(el('div', 'hist-empty', 'まだブランドがありません。下の欄から追加してください。'));
    brands.forEach((b) => {
      const row = el('div', 'brand-row');
      const color = el('input');
      color.type = 'color';
      color.value = b.color;
      color.setAttribute('aria-label', `${b.name}の色`);
      color.addEventListener('change', async () => {
        if (!RE_HEX6.test(color.value)) return;
        b.color = color.value;
        await persistBrands();
      });
      const name = el('input', 'field-input');
      name.type = 'text';
      name.maxLength = BRAND_NAME_MAX;
      name.value = b.name;
      name.setAttribute('aria-label', 'ブランド名');
      name.addEventListener('change', async () => {
        const v = validateBrandName(name.value, b.id);
        if (!v.ok) { $('brandError').textContent = v.msg; name.value = b.name; return; }
        $('brandError').textContent = '';
        b.name = v.name;
        await persistBrands();
      });
      const label = el('input', 'field-input brand-intel');
      label.type = 'text';
      label.maxLength = INTEL_LABEL_MAX;
      label.value = b.intelLabel || '';
      label.placeholder = `INTELでの短い表示名（空欄なら「${intelLabelOf({}, brands.indexOf(b))}」）`;
      label.setAttribute('aria-label', 'INTELパネルでの表示名');
      label.addEventListener('change', async () => {
        b.intelLabel = cleanName(label.value).slice(0, INTEL_LABEL_MAX);
        label.value = b.intelLabel;
        await persistBrands();
      });
      const names = el('div', 'brand-names');
      names.append(name, label);
      const del = el('button', 'btn danger', '削除');
      del.type = 'button';
      const inUse = brandInUse(b.id);
      del.disabled = inUse;
      del.title = inUse ? '取引があるため削除できません' : 'このブランドを削除';
      del.addEventListener('click', async () => {
        if (brandInUse(b.id)) return;
        const ok = await confirmDialog(`ブランド「${b.name}」を削除しますか？`, '削除する');
        if (!ok) return;
        brands = brands.filter((x) => x.id !== b.id);
        if (preview && preview.brandId === b.id) { preview.brandId = ''; classifyPreview(preview); }
        await persistBrands();
        renderBrandModal();
      });
      row.append(color, names, del);
      box.append(row);
    });
    $('newBrandColor').value = BRAND_PALETTE[brands.length % BRAND_PALETTE.length];
  }
  async function persistBrands() {
    try {
      await saveBrands();
    } catch (e) {
      console.error('ブランドの保存に失敗しました', e);
      showToast('ブランドを保存できませんでした', true);
    }
    renderAll();
  }
  async function addBrand() {
    const v = validateBrandName($('newBrandName').value, null);
    if (!v.ok) { $('brandError').textContent = v.msg; return; }
    const color = RE_HEX6.test($('newBrandColor').value) ? $('newBrandColor').value : BRAND_PALETTE[0];
    const b = { id: 'b_' + Date.now().toString(36) + randId(4), name: v.name, color, createdAt: Date.now() };
    brands.push(b);
    $('newBrandName').value = '';
    if (brandModalFromPreview && preview && !preview.brandId) {
      preview.brandId = b.id;
      classifyPreview(preview);
    }
    await persistBrands();
    renderBrandModal();
    showToast(`ブランド「${b.name}」を追加しました`);
  }

  /* ===================== 保存領域の状態 ===================== */
  async function renderStorageModal() {
    const box = $('storageStats');
    box.textContent = '';
    const add = (k, v) => { box.append(el('dt', '', k), el('dd', 'num', v)); };
    let persisted = null;
    try { if (navigator.storage && navigator.storage.persisted) persisted = await navigator.storage.persisted(); } catch (e) { persisted = null; }
    add('消されにくい保存', persisted === null ? '確認できません' : (persisted ? '有効' : '未設定（容量不足時にブラウザが消す可能性あり）'));
    try {
      if (navigator.storage && navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        const mb = (n) => (n / 1024 / 1024).toFixed(1) + 'MB';
        add('このサイトの使用量', `${mb(est.usage || 0)}（上限の目安 ${mb(est.quota || 0)}）`);
      }
    } catch (e) { /* 確認できない環境は表示しない */ }
    add('取引', `${txAll.length}件`);
    add('取込の履歴', `${imports.length}件`);
    add('ブランド', `${brands.length}件`);
    $('persistBtn').disabled = persisted === true || !(navigator.storage && navigator.storage.persist);
  }
  async function requestPersist(verbose) {
    if (!(navigator.storage && navigator.storage.persist)) return;
    try {
      const ok = await navigator.storage.persist();
      if (verbose) showToast(ok ? '消されにくい保存を有効にしました' : 'ブラウザに許可されませんでした（ブックマーク等で許可されやすくなります）', !ok);
    } catch (e) { /* 失敗しても動作に影響なし */ }
  }

  /* ===================== モーダル・メニュー・確認 ===================== */
  function openModal(id) { $(id).classList.add('is-open'); }
  function closeModal(id) { $(id).classList.remove('is-open'); }
  function closeMenu() { menuPanel.classList.remove('is-open'); menuBtn.setAttribute('aria-expanded', 'false'); }

  let confirmResolver = null;
  function confirmDialog(msg, okLabel) {
    if (confirmResolver) confirmResolver(false);
    $('confirmMsg').textContent = msg;
    $('confirmOk').textContent = okLabel || '実行する';
    openModal('confirmOverlay');
    $('confirmCancel').focus();
    return new Promise((resolve) => { confirmResolver = resolve; });
  }
  function settleConfirm(v) {
    closeModal('confirmOverlay');
    const r = confirmResolver;
    confirmResolver = null;
    if (r) r(v);
  }

  function switchTab(name) {
    tabs.forEach((b) => b.setAttribute('aria-selected', b.dataset.tab === name ? 'true' : 'false'));
    views.forEach((v) => v.classList.toggle('is-active', v.id === 'view-' + name));
    top.hideTip();
    if (name === 'top') top.render();
    if (name === 'tx') renderTx();
    if (name === 'works') renderWorks();
    if (name === 'customers') renderCustomers();
    if (name === 'fans') renderFans();
    if (name === 'react') reactions.render();
  }

  /* ===================== イベント ===================== */
  tabs.forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

  async function toggleMask() {
    ui.mask = !ui.mask;
    renderAll();
    try { await saveUi(); } catch (e) { console.error(e); }
  }
  maskBtn.addEventListener('click', toggleMask);

  menuBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    const open = !menuPanel.classList.contains('is-open');
    menuPanel.classList.toggle('is-open', open);
    menuBtn.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  menuPanel.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-action]');
    if (!btn) return;
    closeMenu();
    if (btn.dataset.action === 'brands') { brandModalFromPreview = false; renderBrandModal(); openModal('brandsOverlay'); }
    if (btn.dataset.action === 'costs') { renderCostModal(); openModal('costOverlay'); }
    if (btn.dataset.action === 'storage') { renderStorageModal(); openModal('storageOverlay'); }
    if (btn.dataset.action === 'backupExport') exportBackup();
    if (btn.dataset.action === 'backupImport') $('backupFile').click();
    if (btn.dataset.action === 'mask') toggleMask();
  });
  $('mpDate').addEventListener('input', () => { if (memberPreview) { memberPreview.date = $('mpDate').value; renderMemberPreview(); } });
  $('mpCommit').addEventListener('click', commitMembers);
  $('mpCancel').addEventListener('click', () => { memberPreview = null; closeModal('memberOverlay'); });
  $('costMonth').addEventListener('change', renderCostModal);
  $('costFeeRate').addEventListener('change', changeFeeRate);
  $('costAdd').addEventListener('click', addCost);
  $('costAmount').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) addCost(); });
  $('costCopyPrev').addEventListener('click', copyPrevCosts);
  $('backupFile').addEventListener('change', () => {
    const f = $('backupFile').files && $('backupFile').files[0];
    $('backupFile').value = '';
    importBackup(f);
  });
  document.addEventListener('click', (e) => {
    if (menuPanel.classList.contains('is-open') && !e.target.closest('.menu-wrap')) closeMenu();
  });

  document.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => closeModal(b.dataset.close)));
  const MODAL_IDS = ['brandsOverlay', 'memberOverlay', 'costOverlay', 'storageOverlay', 'workMergeOverlay', 'workEditOverlay', 'custOverlay', 'relOverlay'];
  MODAL_IDS.forEach((id) => {
    $(id).addEventListener('click', (e) => { if (e.target === $(id)) closeModal(id); });
  });
  $('confirmOverlay').addEventListener('click', (e) => { if (e.target === $('confirmOverlay')) settleConfirm(false); });
  $('confirmCancel').addEventListener('click', () => settleConfirm(false));
  $('confirmOk').addEventListener('click', () => settleConfirm(true));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if ($('confirmOverlay').classList.contains('is-open')) { settleConfirm(false); return; }
    const open = MODAL_IDS.find((id) => $(id).classList.contains('is-open'));
    if (open) { closeModal(open); return; }
    closeMenu();
  });

  $('newBrandAdd').addEventListener('click', addBrand);
  $('newBrandName').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) addBrand(); });
  $('persistBtn').addEventListener('click', async () => { await requestPersist(true); renderStorageModal(); });

  // ファイル選択
  dropZone.addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', () => {
    const f = fileInput.files && fileInput.files[0];
    fileInput.value = ''; // 同じファイルを選び直しても反応するように
    handleFile(f);
  });
  dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('is-over'); });
  dropZone.addEventListener('dragleave', () => dropZone.classList.remove('is-over'));
  dropZone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropZone.classList.remove('is-over');
    const files = e.dataTransfer && e.dataTransfer.files;
    if (files && files.length > 1) showToast('1回に取り込めるのは1ファイルです。先頭のファイルだけ読み込みます', true);
    handleFile(files && files[0]);
  });
  // ドロップ枠の外に落としたファイルで、アプリの画面がファイル表示に置き換わるのを防ぐ
  window.addEventListener('dragover', (e) => e.preventDefault());
  window.addEventListener('drop', (e) => e.preventDefault());

  // 確認画面の操作
  $('pvEncoding').addEventListener('change', (e) => changeEncoding(e.target.value));
  $('pvBrand').addEventListener('change', (e) => {
    if (!preview) return;
    preview.brandId = e.target.value;
    preview.crossConfirmed = false; // ブランドを変えたら、確認のチェックはやり直し
    classifyPreview(preview);
    renderPreview();
  });
  $('pvAddBrand').addEventListener('click', () => {
    brandModalFromPreview = true;
    renderBrandModal();
    openModal('brandsOverlay');
    $('newBrandName').focus();
  });
  $('pvExcludeErrors').addEventListener('change', (e) => {
    if (!preview) return;
    preview.excludeErrors = e.target.checked;
    computePreviewTotals(preview);
    renderPreview();
  });
  $('pvCrossConfirm').addEventListener('change', (e) => {
    if (!preview) return;
    preview.crossConfirmed = e.target.checked;
    computePreviewTotals(preview);
    renderPreview();
  });
  $('lgReconConfirm').addEventListener('change', (e) => {
    if (!preview) return;
    preview.reconConfirmed = e.target.checked;
    computePreviewTotals(preview);
    renderCommitState(preview);
  });
  $('pvCancel').addEventListener('click', closePreview);
  $('pvCommit').addEventListener('click', commitPreview);

  // 取引一覧の絞り込み
  ['fBrand', 'fMonth', 'fKind'].forEach((id) => $(id).addEventListener('change', () => { txShown = PAGE_SIZE; renderTx(); }));
  $('fQuery').addEventListener('input', () => {
    clearTimeout(queryTimer);
    queryTimer = setTimeout(() => { txShown = PAGE_SIZE; renderTx(); }, 200);
  });
  $('txMore').addEventListener('click', () => { txShown += PAGE_SIZE; renderTx(); });
  $('txWorkFilterClear').addEventListener('click', () => { txWorkFilter = null; txShown = PAGE_SIZE; renderTx(); });

  // 作品別売上
  ['wBrand', 'wPeriod', 'wSort', 'wTop'].forEach((id) => $(id).addEventListener('change', renderWorks));
  $('workSelClear').addEventListener('click', () => { workSel = new Set(); renderWorks(); });
  $('workMergeBtn').addEventListener('click', () => openWorkMerge(Array.from(workSel)));
  const doMerge = () => (mergeMode === 'cust' ? doCustMerge() : doWorkMerge());
  $('workMergeOk').addEventListener('click', doMerge);
  $('workMergeName').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) doMerge(); });
  $('workEditSave').addEventListener('click', saveWorkName);
  $('relSave').addEventListener('click', saveRel);
  $('relQuery').addEventListener('input', renderRelOpts);
  $('workEditName').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) saveWorkName(); });
  $('workEditUnmerge').addEventListener('click', unmergeWork);

  // 顧客管理
  ['cBrand', 'cSort'].forEach((id) => $(id).addEventListener('change', () => { custShown = PAGE_SIZE; renderCustomers(); }));
  let custQueryTimer = null;
  $('cQuery').addEventListener('input', () => {
    clearTimeout(custQueryTimer);
    custQueryTimer = setTimeout(() => { custShown = PAGE_SIZE; renderCustomers(); }, 200);
  });
  $('custMore').addEventListener('click', () => { custShown += PAGE_SIZE; renderCustomers(); });
  $('custSelClear').addEventListener('click', () => { custSel = new Set(); renderCustomers(); });
  $('custMergeBtn').addEventListener('click', () => openCustMerge(Array.from(custSel)));
  $('custSave').addEventListener('click', saveCust);
  $('custReset').addEventListener('click', resetCust);

  /* ===================== 初期化 ===================== */
  function fatalInit(msg) {
    views.forEach((v) => {
      v.textContent = '';
      const es = el('div', 'empty-state');
      es.append(el('div', 'big', '保存機能を利用できません'), el('div', 'small', msg));
      v.append(es);
    });
  }

  async function init() {
    if (typeof Papa === 'undefined') {
      fatalInit('CSVを読み取る部品（vendor/papaparse.min.js）を読み込めませんでした。ページを再読み込みしてください。');
      return;
    }
    try {
      db = await openDb();
    } catch (err) {
      console.error('RECON用DBの初期化に失敗しました', err);
      fatalInit('このブラウザ／モードではIndexedDBが使えないため、取り込んだデータを保存できません。プライベートブラウジングや、ファイルを直接開いていないか（file://）確認してください。');
      return;
    }
    try {
      await ensureNoteProfile();
      await loadAll();
    } catch (err) {
      console.error('RECONのデータ読み込みに失敗しました', err);
    }
    renderAll();
    if (!txAll.length) switchTab('import'); // はじめて使うときは、取込から
    requestPersist(false);
    requestLikes();
    window.SORelease.onChange(async () => { await loadReleases(); if ($('view-works').classList.contains('is-active')) renderWorks(); }); // DONE MORE などで公開の記録が変わった
    if (window.parent !== window) window.parent.postMessage({ type: 'sideops:panel-ready', version: 1 }, location.origin && location.origin !== 'null' ? location.origin : '*');
  }
  // よそのアプリの札（「RECON ›」）から：作品の一覧・特定待ちのゲストを出す
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (window.parent === window || e.source !== window.parent || !m || m.type !== 'sideops:panel-open' || m.version !== 1 || !m.item || !db) return;
    if ($('confirmOverlay').classList.contains('is-open') || MODAL_IDS.some((id) => $(id).classList.contains('is-open')) || preview) { showToast('開いている画面を閉じてから、もう一度押してください', true); return; }
    if (m.item.kind === 'react') { switchTab('react'); reactions.openPaste(); } // DONE MORE の週1回のタスクから
    if (m.item.kind === 'works') switchTab('works');
    if (m.item.kind === 'guests') openGuests();
  });

  init();
})();
