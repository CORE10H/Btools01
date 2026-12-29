/* =====================================================================
   通知のキャラクター（2026-12-29）
   設計：docs/core/claude_ダッシュボードパネル群_仕様書.md「通知のキャラクター」

   - メールの通知のルールで「キャラクターで知らせる」を選ぶと、通知パネルの中をキャラクターが泳いで出てきて、
     吹き出しで知らせ、泳いで帰る。パネルの中だけに出すので、広げたStageの裏を通り、作業の邪魔をしない
   - 最初から入っている「イルカ」は、このファイルの中の線画（SVG。テーマの色に合わせて変わる）。消せない
   - 追加のキャラクター：止まった絵1〜4枚（基本・移動中・喋る・喜ぶ。足りない分は基本で代用）か、動く画像1つ（GIF・WebP・APNG）。
     置き場所は sideops_mascot（chars）。画像が大きいので、よく変わる設定とは別のDBにする。同期する

   フールプルーフ：
     1) 出ている間に次の知らせが来たら、終わってから続けて出す（待たせるのは3件まで。超えた分は出さない。通知は一覧に残る）
     2) ルールが指すキャラクターが見つからなければ（消した・まだ同期していない）イルカで代用する
     3) 動きを減らす設定（prefers-reduced-motion）では、泳がせず、絵と吹き出しだけを出す
     4) 画像は中身（先頭の数バイト）で種類を見分ける。止まった絵は長い辺512pxまでに縮めて描き直す。背景が透明でなければ知らせる
     5) 吹き出しの文字は textContent だけ。「金額を伏せる」のときは伏せた文を出す
     6) 通知パネルが出ていない画面（スマホ）では何もしない
   ===================================================================== */
(() => {
  'use strict';

  const DB_NAME = 'sideops_mascot';
  const DB_VERSION = 1;
  const STORE = 'chars';
  const OFF_KEY = 'sideops_mascot_off'; // localStorage：出さない（この端末だけ）
  const NAME_MAX = 20;
  const CHARS_MAX = 20;
  const IN_MAX = 20 * 1024 * 1024;   // 止まった絵の、読み込む元ファイルの上限
  const ANIM_MAX = 5 * 1024 * 1024;  // 動く画像は縮められないので、そのまま持てる大きさまで
  const EDGE_MAX = 512;
  const QUEUE_MAX = 3;
  const ENTER_MS = 1900, SPEAK_MS = 5200, HAPPY_MS = 1200, LEAVE_MS = 1500;
  const ROLES = ['基本', '移動中', '喋る', '喜ぶ'];
  const ROLE_HINTS = ['必須', '基本と交互に出す', '知らせている間', '売れたときなど'];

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
  function cleanChar(c) {
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.frames)) return null;
    const frames = ROLES.map((_, i) => (c.frames[i] instanceof Blob ? c.frames[i] : null));
    if (!frames[0]) return null;
    return { id: c.id, name: String(c.name || '名前なし').slice(0, NAME_MAX), anim: c.anim === true, frames, createdAt: Number(c.createdAt) || 0, updatedAt: Number(c.updatedAt) || 0 };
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
  // o：{ char: 'default'｜'random'｜id, text, maskText?, happy?, test? }。出せる（待たせる）なら true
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
  async function pickChar(id) {
    if (!id || id === 'default') return null;
    const list = await listChars();
    if (id === 'random') { const i = Math.floor(Math.random() * (list.length + 1)); return i ? list[i - 1] : null; }
    return list.find((c) => c.id === id) || null; // 見つからなければイルカ
  }
  async function run(panel, o) {
    const ch = await pickChar(o.char);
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
    panel.append(layer);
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
  let draft = null; // 追加・編集中：{ id, name, anim, frames, opaque, createdAt }
  let thumbs = [];
  function say(text, kind) { const m = $('mascotMsg'); if (m) { m.textContent = text || ''; m.className = 'mail-msg' + (kind ? ' is-' + kind : ''); } }
  function thumb(blob) {
    const i = el('img', 'mascot-thumb'); i.alt = '';
    const u = URL.createObjectURL(blob); thumbs.push(u); i.src = u;
    return i;
  }
  const test = (id, happy) => {
    const ok = show({ char: id, text: '試しに出てきました！', happy, test: true });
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
    for (const c of list) {
      const n = c.frames.filter(Boolean).length;
      const r = row(thumb(c.frames[0]), c.name, c.anim ? '動く画像' : `絵${n}枚`, c.id);
      const e = el('button', 'mail-mini', '編集'); e.type = 'button';
      e.addEventListener('click', () => { draft = { ...c, frames: c.frames.slice(), opaque: [] }; renderForm(); });
      const x = el('button', 'mail-mini is-danger', '削除'); x.type = 'button';
      let armed = 0;
      x.addEventListener('click', async () => {
        const used = usedBy(c.id);
        if (Date.now() - armed > 4000) { armed = Date.now(); x.textContent = 'もう一度押すと削除'; if (used) say(`「${c.name}」は${used}件のルールで使っています。消すとイルカに変わります`, 'error'); return; }
        try { await withStore('readwrite', (s) => s.delete(c.id)); } catch (err) { say('削除できませんでした', 'error'); return; }
        if (used && window.SideOpsMail) window.SideOpsMail.mascotGone(c.id);
        if (draft && draft.id === c.id) { draft = null; renderForm(); }
        say(`「${c.name}」を削除しました`, 'ok');
        render();
      });
      r.append(e, x);
    }
    $('mascotAdd').hidden = !!draft || list.length >= CHARS_MAX;
  }
  function renderForm() {
    const f = $('mascotForm');
    if (!f) return;
    f.textContent = '';
    $('mascotAdd').hidden = !!draft;
    if (!draft) return;
    const name = el('input', 'mail-input'); name.type = 'text'; name.maxLength = NAME_MAX; name.placeholder = '名前（例：伝書鳩）'; name.value = draft.name; name.id = 'mascotName';
    name.addEventListener('input', () => { draft.name = name.value; });
    const slots = el('div', 'mascot-slots');
    ROLES.forEach((role, i) => {
      const lock = i > 0 && draft.anim;
      const s = el('label', 'mascot-slot' + (lock ? ' is-lock' : ''));
      const inp = el('input'); inp.type = 'file'; inp.accept = 'image/png,image/webp,image/gif,image/jpeg'; inp.disabled = lock; inp.dataset.slot = String(i);
      const pic = el('span', 'mascot-slot-pic');
      if (draft.frames[i] && !lock) pic.append(thumb(draft.frames[i])); else pic.textContent = lock ? '—' : '＋';
      s.append(inp, pic, el('b', '', role), el('span', 'mail-field-hint', lock ? '動く画像では使いません' : ROLE_HINTS[i]));
      if (i > 0 && draft.frames[i] && !lock) {
        const x = el('button', 'mail-chip-x', '外す'); x.type = 'button';
        x.addEventListener('click', (e) => { e.preventDefault(); draft.frames[i] = null; draft.opaque[i] = false; renderForm(); });
        s.append(x);
      }
      inp.addEventListener('change', async () => {
        const file = inp.files && inp.files[0];
        if (!file) return;
        const mine = draft;
        say('画像を読んでいます…');
        try {
          const r = await readImage(file);
          if (draft !== mine) return; // 読んでいる間にやめた
          if (r.anim && i > 0) throw new Error('動く画像は「基本」に入れてください（1つだけ使います）');
          draft.frames[i] = r.blob;
          draft.opaque[i] = r.opaque;
          if (i === 0) draft.anim = r.anim;
          renderForm();
          say(r.opaque ? 'この画像は背景が透明ではないので、四角い背景ごと出ます。PASTEUPの「背景を抜く」で透明にしたPNGがおすすめです' : '読み込みました', r.opaque ? 'error' : 'ok');
        } catch (e) { say(e.message || '画像を読み込めませんでした', 'error'); inp.value = ''; }
      });
      slots.append(s);
    });
    const save = el('button', 'btn primary', '保存する'); save.type = 'button'; save.id = 'mascotSave';
    save.addEventListener('click', async () => {
      const nm = draft.name.trim();
      if (!nm) { say('名前を入れてください', 'error'); name.focus(); return; }
      if (!draft.frames[0]) { say('「基本」の絵を選んでください', 'error'); return; }
      const now = Date.now();
      const rec = { id: draft.id || 'm' + now.toString(36) + Math.random().toString(36).slice(2, 6), name: nm.slice(0, NAME_MAX), anim: !!draft.anim, frames: draft.anim ? [draft.frames[0], null, null, null] : draft.frames, createdAt: draft.createdAt || now, updatedAt: now };
      save.disabled = true;
      try { await withStore('readwrite', (s) => s.put(rec)); dbMade = true; }
      catch (e) { save.disabled = false; say('保存できませんでした（容量が足りないかもしれません）', 'error'); return; }
      draft = null;
      renderForm();
      say(`「${rec.name}」を保存しました。定型文変換のルールで選べます`, 'ok');
      render();
    });
    const cancel = el('button', 'btn', 'やめる'); cancel.type = 'button';
    cancel.addEventListener('click', () => { draft = null; renderForm(); say(''); render(); });
    const acts = el('div', 'mail-buttons'); acts.append(save, cancel);
    f.append(name, slots, el('div', 'mail-field-hint', '背景が透明なPNGかWebP・右向きの絵がおすすめです。動かし方はこちらで付けるので、止まった絵で大丈夫です。動くGIF・WebPは「基本」に1つだけ入れます（5MBまで）。'), acts);
  }
  function init() {
    if (!$('mascotList')) return;
    $('mascotOn').addEventListener('change', (e) => {
      try { if (e.target.checked) localStorage.removeItem(OFF_KEY); else localStorage.setItem(OFF_KEY, '1'); } catch (err) { /* 保存できなくても今回は効かない */ }
      say(e.target.checked ? 'キャラクターを出します' : 'この端末ではキャラクターを出しません', 'ok');
    });
    $('mascotAdd').addEventListener('click', () => { draft = { id: '', name: '', anim: false, frames: [null, null, null, null], opaque: [], createdAt: 0 }; renderForm(); say(''); });
    // 同期で受け取ったあとでも新しい一覧になるよう、画面を開くたびに読み直す
    const page = document.querySelector('.sync-page[data-page="mail"]');
    if (page) new MutationObserver(() => { if (!page.hidden) render(); }).observe(page, { attributes: true, attributeFilter: ['hidden'] });
    render();
  }

  window.SideOpsMascot = { show, list: listChars, isOff, test, readImage, sniff };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init); else init();
})();
