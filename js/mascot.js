/* =====================================================================
   通知のキャラクター（2026-12-29）
   設計：docs/core/claude_ダッシュボードパネル群_仕様書.md「通知のキャラクター」

   - メールの通知のルールで「キャラクターで知らせる」を選ぶと、通知パネルの中をキャラクターが泳いで出てきて、
     吹き出しで知らせ、泳いで帰る。パネルの中だけに出すので、広げたStageの裏を通り、作業の邪魔をしない
   - 最初から入っている「イルカ」は、このファイルの中の線画（SVG。テーマの色に合わせて変わる）。消せない
   - 追加のキャラクター（2026-12-30〜 kind:'frame'）：9:16の枠がパネルの上に開き、動画（主役）を映して字幕で知らせる。
     動画がない・映せないときは1枚絵（サブ。呼吸・揺れ・まばたき・口パクは js/mascot-fx.js）。
     kind のないものは前の形（絵1〜4枚が泳ぐ）。編集して保存するまで、そのまま泳ぐ
   - 置き場所は sideops_mascot（chars）。画像・動画が大きいので、よく変わる設定とは別のDBにする。同期する
     （画像・動画は1点ずつ別のファイルで送られるので、1体足しても、ほかのキャラクターは送り直さない）

   フールプルーフ：
     1) 出ている間に次の知らせが来たら、終わってから続けて出す（待たせるのは3件まで。超えた分は出さない。通知は一覧に残る）
     2) ルールが指すキャラクターが見つからなければ（消した・まだ同期していない）イルカで代用する
     3) 動きを減らす設定（prefers-reduced-motion）では、泳がせず、絵と吹き出しだけを出す
     4) 画像は中身（先頭の数バイト）で種類を見分ける。止まった絵は長い辺512pxまでに縮めて描き直す。背景が透明でなければ知らせる
     5) 吹き出しの文字は textContent だけ。「金額を伏せる」のときは伏せた文を出す
     6) 通知パネルが出ていない画面（スマホ）では何もしない
     7) 動画は中身で種類を見分け（MP4・WebM）、実際に再生できるか・長さ（10秒）・大きさ（10MB）を確かめてから入れる。音は出さない
     8) 動画を映せなければ、1枚絵 → 動画の1コマ目 → イルカ の順で代用する
     9) カテゴリ（cat。自由な名前）：ルールは「カテゴリからランダム」（'cat:名前'）か「1体に固定」（id）を選ぶ。ランダムは続けて同じものを出さない。
        カテゴリの名前を変えた・空になったときは、使っているルールも付け替える
    10) 全部の合計は100MBまで。超える保存は断る（小さくする編集はできる）
   ===================================================================== */
(() => {
  'use strict';

  const DB_NAME = 'sideops_mascot';
  const DB_VERSION = 1;
  const STORE = 'chars';
  const OFF_KEY = 'sideops_mascot_off'; // localStorage：出さない（この端末だけ）
  const NAME_MAX = 20;
  const CAT_MAX = 12;
  const CHARS_MAX = 100; // 実際に効くのは合計の大きさ（TOTAL_MAX）
  const IN_MAX = 20 * 1024 * 1024;   // 止まった絵の、読み込む元ファイルの上限
  const ANIM_MAX = 5 * 1024 * 1024;  // 動く画像は縮められないので、そのまま持てる大きさまで
  const EDGE_MAX = 512;
  const QUEUE_MAX = 3;
  const ENTER_MS = 1900, SPEAK_MS = 5200, HAPPY_MS = 1200, LEAVE_MS = 1500;
  const VIDEO_MAX = 10 * 1024 * 1024, VIDEO_SEC = 10;
  const TOTAL_MAX = 100 * 1024 * 1024; // 全キャラクターの合計。端末にも同期先にも入るので、ここで止める
  const STAY_MIN = 6000, OPEN_MS = 420, TYPE_MS = 60;
  const fx = () => window.SideOpsMascotFx;
  const ROLES = ['基本', '移動中', '喋る', '喜ぶ'];

  const mb = (n) => (n / 1048576).toFixed(1) + 'MB';
  const $ = (id) => document.getElementById(id);
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const reduced = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const isOff = () => { try { return localStorage.getItem(OFF_KEY) === '1'; } catch (e) { return false; } };

  /* ===================== イルカ（右向きの線画） ===================== */
  const DOLPHIN = `<svg viewBox="0 0 160 104" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
    <g class="msc-tail"><path class="msc-body" d="M31 57 C21 53 10 45 5 34 C1 47 5 58 14 64 C7 71 5 82 9 92 C18 87 28 77 33 66 Z"/></g>
    <path class="msc-body" d="M27 57 C36 44 51 34 68 30 C69 22 66 14 60 7 C74 9 86 17 92 28 C108 30 121 37 128 46 C137 47 146 50 152 55 C148 60 139 62 131 62 C121 72 104 78 88 77 C66 76 46 68 30 65 Z"/>
    <path class="msc-line" d="M151 56 C143 58 135 57 127 53"/>
    <path class="msc-line msc-soft" d="M44 62 C64 69 92 71 118 62"/>
    <g class="msc-fin"><path class="msc-body" d="M99 68 C97 80 88 90 76 95 C76 84 79 74 86 67"/></g>
    <circle class="msc-eye" cx="121" cy="50" r="2.6"/>
  </svg>`;

  /* ===================== 保存（使うたびに開いて閉じる：同期がDBを作り直すのを妨げない） ===================== */
  function openDb() {
    return new Promise((resolve, reject) => {
      const q = indexedDB.open(DB_NAME, DB_VERSION);
      q.onupgradeneeded = () => { if (!q.result.objectStoreNames.contains(STORE)) q.result.createObjectStore(STORE, { keyPath: 'id' }); };
      q.onsuccess = () => resolve(q.result);
      q.onerror = () => reject(q.error);
    });
  }
  async function withStore(mode, fn) {
    const d = await openDb();
    try {
      return await new Promise((resolve, reject) => {
        const t = d.transaction(STORE, mode);
        const r = fn(t.objectStore(STORE));
        t.oncomplete = () => resolve(r ? r.result : undefined);
        t.onerror = t.onabort = () => reject(t.error);
      });
    } finally { d.close(); }
  }
  let dbMade = false; // キャラクターを一度も足していない端末に、空のDBを作らない
  async function dbExists() {
    if (dbMade) return true;
    if (typeof indexedDB.databases !== 'function') return true;
    try { dbMade = (await indexedDB.databases()).some((d) => d.name === DB_NAME); return dbMade; } catch (e) { return true; }
  }
  const cleanCat = (s) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, CAT_MAX).trim() : '');
  const catKey = (cat) => 'cat:' + cat;
  const catsOf = (list) => [...new Set(list.map((c) => c.cat).filter(Boolean))].sort((a, b) => a.localeCompare(b, 'ja'));
  function cleanChar(c) {
    if (!c || typeof c.id !== 'string') return null;
    if (c.kind === 'frame') {
      const b = (x) => (x instanceof Blob ? x : null), pct = (x) => (Number.isFinite(x) ? Math.max(0, Math.min(100, x)) : 50), pic = c.pic || {}, v = Array.isArray(c.video) ? c.video : [];
      const o = { id: c.id, kind: 'frame', name: String(c.name || '名前なし').slice(0, NAME_MAX), cat: cleanCat(c.cat), video: [b(v[0]), b(v[1])], poster: b(c.poster), anim: c.anim === true,
        pic: { base: b(pic.base), eye: b(pic.eye), mouth: b(pic.mouth), mask: b(pic.mask) }, size: Array.isArray(c.size) ? c.size.slice(0, 2).map(Number) : null,
        breath: pct(c.breath), sway: pct(c.sway), createdAt: Number(c.createdAt) || 0, updatedAt: Number(c.updatedAt) || 0 };
      return o.video[0] || o.pic.base ? o : null;
    }
    if (!Array.isArray(c.frames)) return null;
    const frames = ROLES.map((_, i) => (c.frames[i] instanceof Blob ? c.frames[i] : null));
    if (!frames[0]) return null;
    return { id: c.id, name: String(c.name || '名前なし').slice(0, NAME_MAX), cat: cleanCat(c.cat), anim: c.anim === true, frames, createdAt: Number(c.createdAt) || 0, updatedAt: Number(c.updatedAt) || 0 };
  }
  async function listChars() {
    if (!(await dbExists())) return [];
    try { return ((await withStore('readonly', (s) => s.getAll())) || []).map(cleanChar).filter(Boolean).sort((a, b) => a.createdAt - b.createdAt); }
    catch (e) { console.warn('キャラクターを読めませんでした', e); return []; }
  }

  /* ===================== 出す ===================== */
  let busy = false;
  let skip = null; // クリックで「すぐ帰る」
  const queue = [];
  // o：{ char: 'default'｜'random'｜id, text, maskText?, happy?, test?, rec?（保存前のキャラクターを試す） }。出せる（待たせる）なら true
  function show(o) {
    const panel = document.querySelector('.log-panel');
    if (!panel || !panel.offsetParent || !o || (isOff() && !o.test)) return false;
    if (busy) { if (queue.length >= QUEUE_MAX) return false; queue.push(o); return true; }
    busy = true;
    run(panel, o).catch((e) => console.error('キャラクターを出せませんでした', e)).then(() => {
      busy = false;
      const next = queue.shift();
      if (next) show(next);
    });
    return true;
  }
  const wait = (ms) => new Promise((r) => {
    const t = setTimeout(done, ms);
    function done() { clearTimeout(t); if (skip === done) skip = null; r(); }
    skip = done;
  });
  const lastPick = new Map(); // ランダムで前に出したもの（続けて同じものを出さない）
  function draw(key, pool) {
    const p = pool.length > 1 ? pool.filter((c) => (c ? c.id : '') !== lastPick.get(key)) : pool;
    const c = p[Math.floor(Math.random() * p.length)] || null;
    lastPick.set(key, c ? c.id : '');
    return c;
  }
  async function pickChar(id) {
    if (!id || id === 'default') return null;
    const list = await listChars();
    if (id === 'random') return draw(id, [null, ...list]); // null＝イルカ
    if (id.startsWith('cat:')) return draw(id, list.filter((c) => c.cat && catKey(c.cat) === id));
    return list.find((c) => c.id === id) || null; // 見つからなければイルカ
  }
  // 重ねる場所：右の列の全体。通知パネルの上端（--cy）がキャラクターの真ん中になる。パネルは clip-path で切れるので、右の列に置く
  function place(panel, layer) {
    layer.style.setProperty('--cy', panel.offsetTop + 'px');
    panel.parentElement.append(layer);
  }
  /* ---- 9:16の枠（動画が主役・1枚絵がサブ） ---- */
  // 動画を読み込む。映せる状態になった <video> か null（この端末で再生できない・壊れている・4秒待っても来ない）
  function loadVideo(url) {
    return new Promise((resolve) => {
      const v = document.createElement('video');
      v.muted = true; v.loop = true; v.playsInline = true; v.preload = 'auto'; v.disablePictureInPicture = true;
      const t = setTimeout(() => done(false), 4000);
      function done(ok) { clearTimeout(t); v.onloadeddata = v.onerror = null; if (!ok) freeVideo(v); resolve(ok ? v : null); }
      v.onloadeddata = () => done(v.videoWidth > 0); // 音だけ・映像の形式が読めないものは幅が0
      v.onerror = () => done(false);
      v.src = url;
    });
  }
  function freeVideo(v) { try { v.pause(); v.removeAttribute('src'); v.load(); } catch (e) { /* 片付けの失敗は無視 */ } }
  const bitmap = (b) => (b ? createImageBitmap(b).catch(() => null) : null);
  // 出せたら true。何も映せなければ false（呼んだ側がイルカにする）
  async function runFrame(panel, o, ch) {
    const urls = [], url = (b) => { const u = URL.createObjectURL(b); urls.push(u); return u; };
    const still = reduced(), H = window.SideOpsHost;
    let video = null, art = null, layer = null;
    const timers = [], later = (f, ms) => timers.push(setTimeout(f, ms));
    try {
      const pick = [o.happy ? ch.video[1] : null, ch.video[0]].filter(Boolean);
      for (const b of pick) { video = await loadVideo(url(b)); if (video) break; }
      let media = video;
      if (!media && ch.pic.base && !ch.anim && !still && fx()) {
        const [base, eye, mouth, mask] = await Promise.all([ch.pic.base, ch.pic.eye, ch.pic.mouth, ch.pic.mask].map(bitmap));
        if (base) { media = document.createElement('canvas'); art = fx().create(media, { base, eye, mouth, mask, breath: ch.breath, sway: ch.sway }); }
      }
      if (!media && (ch.pic.base || ch.poster)) { media = el('img'); media.alt = ''; media.src = url(ch.pic.base || ch.poster); }
      if (!media) return false;

      layer = el('div', 'mascot-layer is-frame' + (still ? ' is-still' : ''));
      const frame = el('div', 'mascot-frame'), cap = el('div', 'mascot-cap');
      const text = Array.from(String((H && H.isMasked && H.isMasked() && o.maskText) || o.text || 'お知らせです').slice(0, 120));
      media.classList.add('mascot-media');
      frame.append(media, el('div', 'mascot-live', o.happy ? 'GOOD NEWS' : 'NOTICE'), cap);
      frame.title = '押すと閉じます';
      layer.append(frame);
      place(panel, layer);
      const over = Math.max(0, Math.ceil(panel.getBoundingClientRect().bottom - window.innerHeight)); // パネルの下が画面の外に出ているぶんは使わない（字幕が切れるため）
      const room = Math.max(240, layer.clientHeight - over), w = Math.floor(Math.min(panel.offsetWidth - 14, room * 9 / 16)), h = Math.floor(w * 16 / 9); // パネルの幅より少しだけ小さく。低い画面では高さに合わせて縮める
      frame.style.width = w + 'px'; frame.style.height = h + 'px';
      frame.style.top = Math.round(Math.max(0, Math.min(panel.offsetTop - h / 2, room - h))) + 'px'; // 真ん中＝通知パネルの上端。はみ出すときだけ寄せる
      if (o.test) document.body.classList.add('mascot-testing');
      let gone = false;
      frame.addEventListener('click', () => { gone = true; if (skip) skip(); });
      void frame.offsetWidth;
      layer.classList.add('is-in'); frame.classList.add('is-in');
      if (art) { art.start(); if (o.happy) later(() => art.hop(), OPEN_MS); later(() => art.talk(true), OPEN_MS); later(() => art.talk(false), OPEN_MS + 600 + text.length * TYPE_MS); }
      if (video && !still) video.play().catch(() => { /* 止まったままでも1コマ目と字幕は出る */ });
      if (still) cap.textContent = text.join(''); else text.forEach((_, i) => later(() => { cap.textContent = text.slice(0, i + 1).join(''); }, OPEN_MS + i * TYPE_MS));
      const len = video && Number.isFinite(video.duration) ? video.duration * 1000 : 0;
      if (!gone) await wait(OPEN_MS + Math.max(STAY_MIN, Math.min(len, VIDEO_SEC * 1000), 2500 + text.length * TYPE_MS)); // 動画は最後まで・字幕は読める長さ
      frame.classList.remove('is-in'); layer.classList.remove('is-in');
      await new Promise((r) => setTimeout(r, still ? 100 : OPEN_MS));
      return true;
    } finally {
      timers.forEach(clearTimeout);
      skip = null;
      if (art) art.stop();
      if (video) freeVideo(video);
      if (layer) layer.remove();
      document.body.classList.remove('mascot-testing');
      urls.forEach((u) => URL.revokeObjectURL(u));
    }
  }
  async function run(panel, o) {
    let ch = o.rec ? cleanChar(o.rec) : await pickChar(o.char);
    if (ch && ch.kind === 'frame') {
      try { if (await runFrame(panel, o, ch)) return; } catch (e) { console.warn('枠を出せませんでした', e); }
      ch = null; // イルカで代用
    }
    const urls = ch ? ch.frames.map((b) => (b ? URL.createObjectURL(b) : null)) : [];
    const still = reduced();
    const layer = el('div', 'mascot-layer' + (still ? ' is-still' : ''));
    const actor = el('div', 'mascot-actor');
    const pic = el('div', 'mascot-pic');
    const bubble = el('div', 'mascot-bubble');
    const H = window.SideOpsHost;
    bubble.textContent = String((H && H.isMasked && H.isMasked() && o.maskText) || o.text || 'お知らせです').slice(0, 120);
    let img = null, flip = null, gone = false;
    const face = (i) => { if (img) { const u = urls[i] || urls[0]; if (img.src !== u) img.src = u; } };
    if (ch) { img = el('img', 'mascot-img'); img.alt = ''; img.src = urls[0]; pic.append(img); } else pic.innerHTML = DOLPHIN; // 固定の文字列だけ
    actor.append(pic);
    layer.append(actor, bubble);
    if (ch) layer.style.setProperty('--half', '112px'); // 足した絵はイルカより背が高い（最大200px）
    actor.title = bubble.title = '押すと帰ります';
    const dismiss = () => { gone = true; if (skip) skip(); };
    actor.addEventListener('click', dismiss);
    bubble.addEventListener('click', dismiss);
    const swim = (on) => {
      clearInterval(flip); flip = null;
      if (on && img && urls[1] && !still) { let n = 0; flip = setInterval(() => face(++n % 2), 240); }
    };
    if (!still) for (let i = 0; i < 9; i++) { // 泡
      const b = el('i', 'mascot-foam');
      const size = 3 + Math.random() * 7;
      b.style.cssText = `left:${(5 + Math.random() * 90).toFixed(1)}%;width:${size.toFixed(1)}px;height:${size.toFixed(1)}px;animation-duration:${(2.6 + Math.random() * 2.6).toFixed(2)}s;animation-delay:${(Math.random() * 3).toFixed(2)}s`;
      layer.append(b);
    }
    place(panel, layer);
    if (o.test) document.body.classList.add('mascot-testing'); // 試すとき：手前の設定の画面を、出ている間だけ消して見せる（終わったら戻る）
    try {
      const w = layer.clientWidth, h = layer.clientHeight;
      const go = (frames, ms, easing) => { if (!still) actor.animate(frames, { duration: ms, easing, fill: 'forwards' }); };
      const at = (x, y, r) => ({ transform: `translate(${Math.round(x)}px, ${Math.round(y)}px) rotate(${r}deg)` });
      layer.classList.add('is-in');
      swim(true);
      go([at(-w * 0.95, h * 0.42, -24), at(-w * 0.5, h * 0.1, -30), at(-w * 0.12, -h * 0.1, 6), at(0, 0, 0)], ENTER_MS, 'ease-out');
      if (!still) await wait(ENTER_MS);
      swim(false);
      if (!gone) {
        face(2);
        actor.classList.add('is-hover');
        bubble.classList.add('is-in');
        if (o.happy) {
          face(3);
          if (!still) pic.animate([{ transform: 'none' }, { transform: 'translateY(-34px) rotate(-180deg)' }, { transform: 'rotate(-360deg)' }], { duration: HAPPY_MS, easing: 'ease-in-out' });
        }
        await wait(SPEAK_MS);
      }
      bubble.classList.remove('is-in');
      actor.classList.remove('is-hover');
      face(0);
      swim(true);
      go([at(0, 0, 0), at(w * 0.3, h * 0.08, 14), at(w * 1.0, -h * 0.35, -28)], LEAVE_MS, 'ease-in');
      layer.classList.remove('is-in');
      await new Promise((r) => setTimeout(r, still ? 300 : LEAVE_MS)); // 帰りは飛ばさない
    } finally {
      clearInterval(flip);
      skip = null;
      layer.remove();
      document.body.classList.remove('mascot-testing');
      urls.forEach((u) => { if (u) URL.revokeObjectURL(u); });
    }
  }

  /* ===================== 画像の読み込み ===================== */
  // 中身で種類を見分ける。戻り値：{ type, anim } または null
  function sniff(u8) {
    const at = (i, s) => { for (let k = 0; k < s.length; k++) if (u8[i + k] !== s.charCodeAt(k)) return false; return true; };
    const len = u8.length;
    if (len > 24 && u8[0] === 0x89 && at(1, 'PNG')) {
      const dv = new DataView(u8.buffer, u8.byteOffset, len);
      for (let p = 8; p + 8 <= len;) { // acTL が画像の本体（IDAT）より前にあれば動くPNG
        if (at(p + 4, 'acTL')) return { type: 'image/png', anim: true };
        if (at(p + 4, 'IDAT')) break;
        p += 12 + dv.getUint32(p);
      }
      return { type: 'image/png', anim: false };
    }
    if (len > 20 && at(0, 'RIFF') && at(8, 'WEBP')) return { type: 'image/webp', anim: at(12, 'VP8X') && (u8[20] & 2) !== 0 };
    if (len > 10 && at(0, 'GIF8')) {
      let n = 0; // 1コマごとに付く印（21 F9 04 … 00）が2つ以上なら動く
      for (let i = 10; i + 7 < len && n < 2; i++) if (u8[i] === 0x21 && u8[i + 1] === 0xF9 && u8[i + 2] === 4 && u8[i + 7] === 0) n++;
      return { type: 'image/gif', anim: n > 1 };
    }
    if (len > 3 && u8[0] === 0xFF && u8[1] === 0xD8) return { type: 'image/jpeg', anim: false };
    return null;
  }
  function sniffVideo(u8) {
    if (u8.length > 12 && String.fromCharCode(...u8.subarray(4, 8)) === 'ftyp') return 'video/mp4';
    if (u8.length > 4 && u8[0] === 0x1A && u8[1] === 0x45 && u8[2] === 0xDF && u8[3] === 0xA3) return 'video/webm';
    return null;
  }
  const toBlob = (c, type, q) => new Promise((ok) => c.toBlob(ok, type, q));
  // 戻り値：{ blob, poster（1コマ目）, notes[] }。だめなら Error（文面はそのまま画面に出す）
  async function readVideo(file) {
    if (!file || !file.size) throw new Error('ファイルが空です');
    if (file.size > VIDEO_MAX) throw new Error(`動画が大きすぎます（${mb(file.size)}。10MBまで）。短くするか、画質を下げてください`);
    const buf = await file.arrayBuffer();
    const type = sniffVideo(new Uint8Array(buf));
    if (!type) throw new Error('MP4 か WebM の動画を選んでください');
    const blob = new Blob([buf], { type }), u = URL.createObjectURL(blob);
    let v = null;
    try {
      v = await loadVideo(u);
      if (!v) throw new Error('この動画は、このブラウザでは映せません。MP4（H.264）か WebM で書き出してください');
      let sec = v.duration;
      if (!Number.isFinite(sec)) { // 録画した WebM には長さが書かれていないことがある。終わりまで飛ばして測る
        sec = await new Promise((ok) => { const t = setTimeout(() => ok(NaN), 3000); v.ondurationchange = () => { if (Number.isFinite(v.duration)) { clearTimeout(t); ok(v.duration); } }; v.currentTime = 1e7; });
        v.ondurationchange = null;
      }
      if (sec > VIDEO_SEC + 0.5) throw new Error(`動画が長すぎます（${sec.toFixed(1)}秒。10秒まで）`);
      await new Promise((ok) => { const t = setTimeout(ok, 1500); v.onseeked = () => { clearTimeout(t); ok(); }; v.currentTime = 0.05; });
      const c = document.createElement('canvas'), k = Math.max(270 / v.videoWidth, 480 / v.videoHeight); c.width = 270; c.height = 480;
      c.getContext('2d').drawImage(v, (270 - v.videoWidth * k) / 2, (480 - v.videoHeight * k) / 2, v.videoWidth * k, v.videoHeight * k);
      const notes = [];
      if (Math.abs(v.videoWidth / v.videoHeight - 9 / 16) > 0.03) notes.push('縦長（9:16）ではないので、はみ出した所は切れます');
      return { blob, poster: await toBlob(c, 'image/webp', 0.85), notes };
    } finally { if (v) freeVideo(v); URL.revokeObjectURL(u); }
  }
  // 戻り値：{ blob, anim, opaque }。だめなら Error（文面はそのまま画面に出す）
  async function readImage(file) {
    if (!file || !file.size) throw new Error('ファイルが空です');
    if (file.size > IN_MAX) throw new Error('画像が大きすぎます（20MBまで）');
    const buf = await file.arrayBuffer();
    const kind = sniff(new Uint8Array(buf));
    if (!kind) throw new Error('PNG・WebP・GIF・JPG の画像を選んでください');
    const src = new Blob([buf], { type: kind.type });
    if (kind.anim && src.size > ANIM_MAX) throw new Error('動く画像は5MBまでです（縮めて保存できないため）');
    let bmp;
    try { bmp = await createImageBitmap(src); } catch (e) { throw new Error('画像を読み取れませんでした（壊れているかもしれません）'); }
    const k = Math.min(1, EDGE_MAX / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(bmp.width * k));
    c.height = Math.max(1, Math.round(bmp.height * k));
    const g = c.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, 0, 0, c.width, c.height);
    bmp.close();
    // 四隅とふちに透明なところが1つもなければ「背景が透明でない」とみなす
    const px = g.getImageData(0, 0, c.width, c.height).data;
    let opaque = true;
    const clear = (x, y) => px[(y * c.width + x) * 4 + 3] < 128;
    for (let x = 0; x < c.width && opaque; x++) if (clear(x, 0) || clear(x, c.height - 1)) opaque = false;
    for (let y = 0; y < c.height && opaque; y++) if (clear(0, y) || clear(c.width - 1, y)) opaque = false;
    if (kind.anim) return { blob: src, anim: true, opaque };
    const blob = await new Promise((r) => c.toBlob(r, 'image/webp', 0.92)) || await new Promise((r) => c.toBlob(r, 'image/png'));
    if (!blob) throw new Error('画像を保存できる形にできませんでした');
    return { blob, anim: false, opaque };
  }

  /* ===================== ☁ → メールの通知「キャラクター」 ===================== */
  let draft = null; // 追加・編集中（openDraft）
  let thumbs = [];
  function say(text, kind) { const m = $('mascotMsg'); if (m) { m.textContent = text || ''; m.className = 'mail-msg' + (kind ? ' is-' + kind : ''); } }
  function thumb(blob) {
    const i = el('img', 'mascot-thumb'); i.alt = '';
    const u = URL.createObjectURL(blob); thumbs.push(u); i.src = u;
    return i;
  }
  // 使っているルール・締切の知らせを、別のキャラクター（カテゴリ）へ付け替える。戻り値：ルールの数
  function moveUse(from, to) {
    const n = usedBy(from), M = window.SideOpsMail, T = window.SideOpsTaskPanel;
    if (n && M.mascotMove) M.mascotMove(from, to);
    if (T && T.mascotMove) T.mascotMove(from, to);
    return n;
  }
  // 選択肢を作る（メールのルール・締切の知らせで共通）。カテゴリがあれば、カテゴリごとに「ランダム」と「固定」を並べる
  async function fill(sel, value) {
    const list = await listChars(), cats = catsOf(list);
    sel.textContent = '';
    const add = (box, v, t) => { const o = el('option', '', t); o.value = v; box.append(o); };
    add(sel, '', '出さない'); add(sel, 'default', 'イルカ'); add(sel, 'random', 'おまかせ（毎回変わる）');
    const none = list.filter((c) => !c.cat);
    if (!cats.length) none.forEach((c) => add(sel, c.id, c.name));
    else [...cats, ''].forEach((cat) => {
      const m = cat ? list.filter((c) => c.cat === cat) : none;
      if (!m.length) return;
      const g = el('optgroup'); g.label = cat || 'カテゴリなし';
      if (cat) add(g, catKey(cat), `「${cat}」からランダム（${m.length}体）`);
      m.forEach((c) => add(g, c.id, `${c.name}（固定）`));
      sel.append(g);
    });
    if (value && !Array.from(sel.options).some((o) => o.value === value)) add(sel, value, '（この端末にないキャラクター：イルカで代用）');
    sel.value = value;
  }
  const test = (id, happy, rec) => {
    const ok = show({ char: id, rec, text: happy ? '売れました！ 試しに出てきました' : '試しに出てきました！', happy, test: true });
    if (!ok) say(busy ? 'いま出ているので、終わってから試してください' : 'この画面には通知パネルがないので出せません（パソコンの広い画面で出ます）', 'error');
    else say('');
  };
  function usedBy(id) { const M = window.SideOpsMail; return M && M.mascotUse ? M.mascotUse(id) : 0; }
  async function render() {
    const box = $('mascotList');
    if (!box) return;
    const list = await listChars();
    $('mascotOn').checked = !isOff();
    thumbs.forEach((u) => URL.revokeObjectURL(u)); thumbs = [];
    box.textContent = '';
    const row = (pic, name, note, id) => {
      const r = el('div', 'mascot-row');
      const nm = el('div', 'mascot-name');
      nm.append(el('span', '', name), el('span', 'mail-field-hint', note));
      const t = el('button', 'mail-mini', '試す'); t.type = 'button'; t.addEventListener('click', () => test(id, true));
      r.append(pic, nm, t);
      box.append(r);
      return r;
    };
    const d = el('span', 'mascot-thumb'); d.innerHTML = DOLPHIN;
    row(d, 'イルカ', '最初から入っています', 'default');
    const cats = catsOf(list);
    let head = null;
    for (const c of cats.length ? [...cats, ''].flatMap((k) => list.filter((x) => x.cat === k)) : list) {
      if (cats.length && head !== c.cat) { head = c.cat; box.append(catHead(c.cat, list.filter((x) => x.cat === c.cat).length)); }
      const r = row(thumb(c.kind ? c.pic.base || c.poster || c.video[0] : c.frames[0]), c.name, describe(c), c.id);
      const e = el('button', 'mail-mini', '編集'); e.type = 'button';
      e.addEventListener('click', () => { openDraft(c); });
      const x = el('button', 'mail-mini is-danger', '削除'); x.type = 'button';
      let armed = 0;
      x.addEventListener('click', async () => {
        const lone = c.cat && list.filter((x) => x.cat === c.cat).length === 1; // カテゴリの最後の1体
        const used = usedBy(c.id) + (lone ? usedBy(catKey(c.cat)) : 0);
        if (Date.now() - armed > 4000) { armed = Date.now(); x.textContent = 'もう一度押すと削除'; if (used) say(`「${c.name}」は${used}件のルールで使っています。消すとイルカに変わります`, 'error'); return; }
        try { await withStore('readwrite', (s) => s.delete(c.id)); } catch (err) { say('削除できませんでした', 'error'); return; }
        moveUse(c.id, 'default'); if (lone) moveUse(catKey(c.cat), 'default');
        if (draft && draft.id === c.id) { draft = null; renderForm(); }
        say(`「${c.name}」を削除しました`, 'ok');
        render();
      });
      r.append(e, x);
    }
    const total = list.reduce((a, c) => a + bytes(c), 0);
    if (total) box.append(el('div', 'mail-field-hint' + (total > TOTAL_MAX * 0.8 ? ' is-warn' : ''), `合計 ${mb(total)} ／ ${mb(TOTAL_MAX)}まで${total > TOTAL_MAX * 0.8 ? '。残りが少なくなっています。使わないキャラクターを消すと空きます' : '（この端末と、同期先に入ります）'}`));
    $('mascotAdd').hidden = !!draft || list.length >= CHARS_MAX;
    if (draft) renderForm(); // 上で見本のURLを片付けたので、作り直す
  }
  // カテゴリの見出し：ランダムで試す・名前を変える
  function catHead(cat, n) {
    const h = el('div', 'mascot-cat');
    h.append(el('b', 'mascot-h', `${cat || 'カテゴリなし'}（${n}体）`));
    if (!cat) return h;
    const btn = (t, f) => { const b = el('button', 'mail-mini', t); b.type = 'button'; b.addEventListener('click', f); return b; };
    h.append(btn('ランダムで試す', () => test(catKey(cat), true)), btn('名前を変える', () => {
      const i = el('input', 'mail-input'); i.type = 'text'; i.maxLength = CAT_MAX; i.value = cat; i.setAttribute('aria-label', 'カテゴリの名前');
      const go = async () => {
        const to = cleanCat(i.value);
        if (!to) { say('カテゴリの名前を入れてください', 'error'); return; }
        if (to === cat) { render(); return; }
        try {
          const list = await listChars();
          if (list.some((c) => c.cat === to)) { say(`「${to}」はもうあります。別の名前にするか、キャラクターの「編集」で移してください`, 'error'); return; }
          const at = Date.now(), mine = list.filter((c) => c.cat === cat);
          await withStore('readwrite', (s) => { mine.forEach((c) => s.put({ ...c, cat: to, updatedAt: at })); });
        } catch (e) { say('名前を変えられませんでした', 'error'); return; }
        const used = moveUse(catKey(cat), catKey(to));
        if (draft && draft.cat === cat) draft.cat = to;
        if (lastCat === cat) lastCat = to;
        say(`カテゴリの名前を「${to}」に変えました${used ? `（使っている${used}件のルールもそのまま使えます）` : ''}`, 'ok');
        render();
      };
      i.addEventListener('keydown', (e) => { if (e.isComposing) return; if (e.key === 'Enter') { e.preventDefault(); go(); } });
      h.textContent = ''; h.append(i, btn('決定', go), btn('やめる', () => { say(''); render(); }));
      i.focus(); i.select();
    }));
    return h;
  }
  const blobsOf = (c) => (c.kind ? [...c.video, c.poster, ...Object.values(c.pic)] : c.frames).filter(Boolean);
  const bytes = (c) => blobsOf(c).reduce((a, b) => a + b.size, 0);
  function describe(c) {
    if (!c.kind) return '前の形（泳ぐ絵）';
    const n = c.video.filter(Boolean).length, a = [];
    if (n) a.push(`動画${n}本`);
    if (c.pic.base) a.push(c.anim ? '動く画像' : '1枚絵');
    return `${a.join('・')}　${mb(bytes(c))}`;
  }

  /* ---- 追加・編集 ---- */
  // draft：{ id, name, video[2], poster, cv:{ base, eye, mouth, mask }（canvas）, animBlob（動く画像）, size, breath, sway, createdAt, old }
  let lastCat = ''; // 続けて足すとき、前と同じカテゴリから始める
  let live = null; // フォームの中で動いている見本
  async function toCanvas(b, w, h) { const bmp = await createImageBitmap(b), c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d', { willReadFrequently: true }).drawImage(bmp, 0, 0, w, h); bmp.close(); return c; }
  async function openDraft(c) {
    const X = fx(), d = { id: '', name: '', cat: c ? c.cat : lastCat, video: [null, null], poster: null, cv: { base: null, eye: null, mouth: null, mask: null }, animBlob: null, size: null, breath: 50, sway: 50, createdAt: 0, old: false };
    if (c) {
      Object.assign(d, { id: c.id, name: c.name, createdAt: c.createdAt });
      try {
        if (c.kind) {
          Object.assign(d, { video: c.video.slice(), poster: c.poster, size: c.size, breath: c.breath, sway: c.sway, painted: !!c.pic.mask });
          if (c.anim) d.animBlob = c.pic.base;
          else for (const k of ['base', 'eye', 'mouth', 'mask']) if (c.pic[k]) d.cv[k] = await (k === 'mask' ? toCanvas(c.pic[k], X.MW, X.MH) : toCanvas(c.pic[k], X.W, X.H));
        } else {
          d.old = true;
          if (c.anim) d.animBlob = c.frames[0]; else { const b = await createImageBitmap(c.frames[0]); d.cv.base = X.fit(b); d.size = [b.width, b.height]; b.close(); }
        }
      } catch (e) { say('このキャラクターの絵を読めませんでした。入れ直してください', 'error'); }
    }
    draft = d; renderForm();
    say(d.old ? 'これは前の形（泳ぐ絵）です。保存すると、9:16の枠に出る新しい形に変わります' : '');
  }
  async function build(d) { // 保存する形（試すときも同じものを使う）
    const now = Date.now(), pic = { base: null, eye: null, mouth: null, mask: null };
    if (d.animBlob) pic.base = d.animBlob;
    else if (d.cv.base) for (const k of ['base', 'eye', 'mouth', 'mask']) {
      if (!d.cv[k] || (k === 'mask' && !d.painted)) continue;
      pic[k] = await toBlob(d.cv[k], 'image/webp', 1) || await toBlob(d.cv[k], 'image/png'); // 1＝劣化なし（あとで目や口を足すとき、元の絵との差を正しく取るため）
      if (!pic[k]) throw new Error('画像を保存できる形にできませんでした');
    }
    return { id: d.id || 'm' + now.toString(36) + Math.random().toString(36).slice(2, 6), kind: 'frame', name: (d.name.trim() || '名前なし').slice(0, NAME_MAX), cat: cleanCat(d.cat), video: d.video.slice(), poster: d.poster, anim: !!d.animBlob, pic, size: d.size, breath: d.breath, sway: d.sway, createdAt: d.createdAt || now, updatedAt: now };
  }
  const canvasBlob = (c) => { const k = document.createElement('canvas'); k.width = 135; k.height = 240; k.getContext('2d').drawImage(c, 0, 0, 135, 240); return k; };
  function renderForm() {
    const f = $('mascotForm');
    if (!f) return;
    if (live) { live.stop(); live = null; }
    f.textContent = '';
    $('mascotAdd').hidden = !!draft;
    if (!draft) return;
    const d = draft, X = fx();
    const name = el('input', 'mail-input'); name.type = 'text'; name.maxLength = NAME_MAX; name.placeholder = '名前（例：オペレーター）'; name.value = d.name; name.id = 'mascotName';
    name.addEventListener('input', () => { d.name = name.value; });

    const cat = el('input', 'mail-input'); cat.type = 'text'; cat.maxLength = CAT_MAX; cat.placeholder = 'カテゴリ（例：売れた。なくてもよい）'; cat.value = d.cat; cat.id = 'mascotCat'; cat.autocomplete = 'off';
    cat.addEventListener('input', () => { d.cat = cat.value; });
    const dl = el('datalist'); dl.id = 'mascotCats'; cat.setAttribute('list', dl.id);
    listChars().then((l) => catsOf(l).forEach((k) => { const o = el('option'); o.value = k; dl.append(o); }));

    // 1つの入れ口。read(file) は知らせる文 [文, 種類] を返す
    const slot = (key, title, hint, accept, preview, read, clear, lock) => {
      const s = el('label', 'mascot-slot' + (lock ? ' is-lock' : ''));
      const inp = el('input'); inp.type = 'file'; inp.accept = accept; inp.disabled = !!lock; inp.dataset.slot = key;
      const pic = el('span', 'mascot-slot-pic');
      if (preview) pic.append(preview); else pic.textContent = lock ? '—' : '＋';
      s.append(inp, pic, el('b', '', title), el('span', 'mail-field-hint', hint));
      if (preview) {
        const x = el('button', 'mail-chip-x', '外す'); x.type = 'button';
        x.addEventListener('click', (e) => { e.preventDefault(); clear(); renderForm(); say(''); });
        s.append(x);
      }
      inp.addEventListener('change', async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        say('読み込んでいます…');
        try {
          const m = await read(file);
          if (draft !== d) return; // 読んでいる間にやめた
          renderForm(); say(m[0], m[1]);
        } catch (e) { if (draft === d) say(e.message || '読み込めませんでした', 'error'); inp.value = ''; }
      });
      return s;
    };
    const VT = 'video/mp4,video/webm', IT = 'image/png,image/webp,image/gif,image/jpeg';
    const vids = el('div', 'mascot-slots');
    [['ふつうの知らせ', 'これだけでもよい'], ['売れたときなど', 'なければ、ふつうの動画']].forEach(([title, hint], i) => {
      let pv = null;
      if (d.video[i]) { pv = el('video', 'mascot-thumb'); pv.muted = pv.loop = pv.playsInline = true; const u = URL.createObjectURL(d.video[i]); thumbs.push(u); pv.src = u; if (!reduced() && window.IntersectionObserver) new IntersectionObserver((es) => { if (es[es.length - 1].isIntersecting) pv.play().catch(() => {}); else pv.pause(); }).observe(pv); }
      vids.append(slot('v' + i, title, d.video[i] ? mb(d.video[i].size) : hint, VT, pv, async (file) => {
        const r = await readVideo(file);
        d.video[i] = r.blob; if (i === 0) d.poster = r.poster;
        return [r.notes.length ? r.notes.join('。') : '動画を読み込みました', r.notes.length ? 'error' : 'ok'];
      }, () => { d.video[i] = null; if (i === 0) d.poster = null; }));
    });

    const pics = el('div', 'mascot-slots');
    const noBase = !d.cv.base;
    pics.append(slot('base', '絵', '背景が透明なPNG', IT, d.animBlob ? thumb(d.animBlob) : d.cv.base ? canvasBlob(d.cv.base) : null, async (file) => {
      const r = await readImage(file);
      if (r.anim) { d.animBlob = r.blob; d.cv = { base: null, eye: null, mouth: null, mask: null }; d.size = null; return ['動く画像を読み込みました（呼吸・まばたきなどは付きません）', 'ok']; }
      const bmp = await createImageBitmap(file), had = d.cv.eye || d.cv.mouth || d.painted;
      d.animBlob = null; d.painted = false; d.size = [bmp.width, bmp.height]; d.cv = { base: X.fit(bmp), eye: null, mouth: null, mask: null }; bmp.close();
      const opaque = r.opaque ? 'この絵は背景が透明ではないので、背景ごと揺れます。PASTEUPの「背景を抜く」で透明にしたPNGがおすすめです' : '';
      return [opaque || (had ? '絵を入れ替えました。目・口の絵と、なぞった所は外しました' : '絵を読み込みました'), opaque ? 'error' : 'ok'];
    }, () => { d.animBlob = null; d.cv = { base: null, eye: null, mouth: null, mask: null }; d.size = null; }));
    [['eye', '目を閉じた絵', 'まばたき'], ['mouth', '口を開けた絵', '口パク']].forEach(([k, title, hint]) => {
      let pv = null;
      if (d.cv[k]) { const c = document.createElement('canvas'); c.width = X.W; c.height = X.H; const g = c.getContext('2d'); g.drawImage(d.cv.base, 0, 0); g.drawImage(d.cv[k], 0, 0); pv = canvasBlob(c); }
      pics.append(slot(k, title, noBase ? '先に絵を入れる' : hint, IT, pv, async (file) => {
        const r = await readImage(file);
        if (r.anim) throw new Error('動く画像は使えません。止まった絵を選んでください');
        const bmp = await createImageBitmap(file);
        if (d.size && (bmp.width !== d.size[0] || bmp.height !== d.size[1])) throw new Error(`元の絵と大きさが違います（元は ${d.size.join('×')}、これは ${bmp.width}×${bmp.height}）`);
        const p = X.diff(d.cv.base, X.fit(bmp)); bmp.close();
        if (!p.rate) throw new Error('元の絵との違いが見つかりません。同じ絵を選んでいないか見てください');
        d.cv[k] = p.canvas;
        return p.rate > 0.25 ? [`元の絵と違う所が多すぎます（${Math.round(p.rate * 100)}%）。目や口のほかも変わっていないか見てください`, 'error'] : [title + 'を読み込みました', 'ok'];
      }, () => { d.cv[k] = null; }, noBase));
    });

    const kids = [name, cat, dl, el('div', 'mail-field-hint', '同じカテゴリに何体か入れると、ルールで「カテゴリからランダム」を選べます。1体に固定もできます。'),
      el('b', 'mascot-h', '動画（主役）'), vids, el('div', 'mail-field-hint', '縦長（9:16）のMP4・WebM。10秒・10MBまで。音は出ません。最初と最後の姿勢が同じだと、繰り返しがなめらかです。'),
      el('b', 'mascot-h', '1枚絵（サブ）'), pics, el('div', 'mail-field-hint', '動画がないとき・映せないときに、1枚絵を動かして出します。動画だけでもかまいません。')];
    if (d.cv.base && X) kids.push(tuner(d, X));
    const save = el('button', 'btn primary', '保存する'); save.type = 'button'; save.id = 'mascotSave';
    const lacks = () => (d.video[0] || d.cv.base || d.animBlob ? '' : '「ふつうの知らせ」の動画か、1枚絵を入れてください');
    save.addEventListener('click', async () => {
      if (!d.name.trim()) { say('名前を入れてください', 'error'); name.focus(); return; }
      if (lacks()) { say(lacks(), 'error'); return; }
      save.disabled = true;
      let rec, moved = 0;
      try {
        rec = await build(d);
        const list = await listChars(), old = list.find((c) => c.id === rec.id), rest = list.filter((c) => c.id !== rec.id);
        const left = TOTAL_MAX - rest.reduce((a, c) => a + bytes(c), 0), need = bytes(rec);
        if (need > left && !(old && need <= bytes(old))) { // もう超えているとき（2台で足した後など）も、小さくする編集は通す
          save.disabled = false; say(`全部の合計が${mb(TOTAL_MAX)}を超えるので、保存できません（これは${mb(need)}、残りは${mb(Math.max(0, left))}）。使わないものを消すか、動画を小さくしてください`, 'error'); return;
        }
        await withStore('readwrite', (s) => s.put(rec)); dbMade = true; lastCat = rec.cat;
        if (old && old.cat && old.cat !== rec.cat && !rest.some((c) => c.cat === old.cat)) moved = moveUse(catKey(old.cat), rec.cat ? catKey(rec.cat) : rec.id); // 前のカテゴリが空になった
      }
      catch (e) { console.warn(e); save.disabled = false; say('保存できませんでした（容量が足りないかもしれません）', 'error'); return; }
      draft = null; renderForm();
      say(`「${rec.name}」を保存しました。${moved ? `前のカテゴリを使っていた${moved}件のルールも、こちらに合わせました` : '定型文変換のルールで選べます'}`, 'ok');
      render();
    });
    const tries = [['試す', false], ['売れたときで試す', true]].map(([t, happy]) => {
      const b = el('button', 'btn', t); b.type = 'button'; b.dataset.try = happy ? '1' : '0';
      b.addEventListener('click', async () => {
        if (lacks()) { say(lacks(), 'error'); return; }
        try { test('default', happy, await build(d)); } catch (e) { say('試せませんでした', 'error'); }
      });
      return b;
    });
    const cancel = el('button', 'btn', 'やめる'); cancel.type = 'button';
    cancel.addEventListener('click', () => { draft = null; renderForm(); say(''); render(); });
    const acts = el('div', 'mail-buttons'); acts.append(save, ...tries, cancel);
    f.append(...kids, acts);
    if (live) live.start().talk(true);
  }
  // 1枚絵の動きの調整：見本・なぞる所・呼吸と揺れの強さ
  function tuner(d, X) {
    const box = el('div', 'mascot-tune');
    const show = document.createElement('canvas'), pad = document.createElement('canvas');
    show.className = 'mascot-live-view'; pad.className = 'mascot-pad'; pad.width = X.MW * 2; pad.height = X.MH * 2; pad.id = 'mascotPad';
    if (!d.cv.mask) { d.cv.mask = document.createElement('canvas'); d.cv.mask.width = X.MW; d.cv.mask.height = X.MH; }
    const m = d.cv.mask, mg = m.getContext('2d', { willReadFrequently: true }), tint = document.createElement('canvas'); tint.width = X.MW; tint.height = X.MH;
    const paint = () => {
      const g = pad.getContext('2d'), h = tint.getContext('2d');
      h.globalCompositeOperation = 'source-over'; h.clearRect(0, 0, X.MW, X.MH); h.drawImage(m, 0, 0); h.globalCompositeOperation = 'source-in'; h.fillStyle = '#ff4d8d'; h.fillRect(0, 0, X.MW, X.MH);
      g.clearRect(0, 0, pad.width, pad.height); g.drawImage(d.cv.base, 0, 0, pad.width, pad.height); g.globalAlpha = 0.6; g.drawImage(tint, 0, 0, pad.width, pad.height); g.globalAlpha = 1;
    };
    live = X.create(show, { base: d.cv.base, eye: d.cv.eye, mouth: d.cv.mouth, mask: m, breath: d.breath, sway: d.sway });
    const L = live;
    let erase = false, last = null;
    const dab = (e) => {
      const r = pad.getBoundingClientRect(), x = (e.clientX - r.left) / r.width * X.MW, y = (e.clientY - r.top) / r.height * X.MH, [a, b] = last || [x, y], n = Math.ceil(Math.hypot(x - a, y - b) / 3) || 1, R = 10;
      mg.globalCompositeOperation = erase ? 'destination-out' : 'source-over';
      for (let i = 1; i <= n; i++) { const px = a + (x - a) * i / n, py = b + (y - b) * i / n, q = mg.createRadialGradient(px, py, 0, px, py, R); q.addColorStop(0, 'rgba(255,255,255,.4)'); q.addColorStop(1, 'rgba(255,255,255,0)'); mg.fillStyle = q; mg.fillRect(px - R, py - R, R * 2, R * 2); }
      if (!erase) d.painted = true; last = [x, y]; paint(); L.touch();
    };
    pad.addEventListener('pointerdown', (e) => { pad.setPointerCapture(e.pointerId); last = null; dab(e); });
    pad.addEventListener('pointermove', (e) => { if (e.buttons) dab(e); });
    const side = el('div', 'mascot-tune-side');
    const mode = [['なぞる', false], ['消す', true]].map(([t, v]) => { const b = el('button', 'mail-mini', t); b.type = 'button'; b.setAttribute('aria-pressed', String(erase === v)); b.addEventListener('click', () => { erase = v; mode.forEach((x, i) => x.setAttribute('aria-pressed', String((i === 1) === v))); }); return b; });
    const clr = el('button', 'mail-mini', '全部消す'); clr.type = 'button'; clr.addEventListener('click', () => { mg.clearRect(0, 0, X.MW, X.MH); d.painted = false; paint(); L.touch(); });
    const row = el('div', 'mail-buttons'); row.append(...mode, clr);
    side.append(el('div', 'mail-field-hint', '左が見本、右が揺らす所です。髪や服など、揺らしたい所をなぞってください。'), row);
    [['breath', '呼吸'], ['sway', '揺れ']].forEach(([k, t]) => {
      const l = el('label', 'mascot-range', t), i = el('input'); i.type = 'range'; i.min = 0; i.max = 100; i.value = d[k]; i.dataset.k = k;
      i.addEventListener('input', () => { d[k] = Number(i.value); L.set({ [k]: d[k] }); });
      l.append(i); side.append(l);
    });
    paint();
    box.append(show, pad, side);
    return box;
  }
  function init() {
    if (!$('mascotList')) return;
    $('mascotOn').addEventListener('change', (e) => {
      try { if (e.target.checked) localStorage.removeItem(OFF_KEY); else localStorage.setItem(OFF_KEY, '1'); } catch (err) { /* 保存できなくても今回は効かない */ }
      say(e.target.checked ? 'キャラクターを出します' : 'この端末ではキャラクターを出しません', 'ok');
    });
    $('mascotAdd').addEventListener('click', () => { openDraft(null); });
    // 同期で受け取ったあとでも新しい一覧になるよう、画面を開くたびに読み直す
    const page = document.querySelector('.sync-page[data-page="mail"]');
    if (page) new MutationObserver(() => { if (!page.hidden) render(); }).observe(page, { attributes: true, attributeFilter: ['hidden'] });
    render();
  }

  window.SideOpsMascot = { show, list: listChars, fill, TOTAL_MAX, isOff, test, readImage, readVideo, sniff };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
