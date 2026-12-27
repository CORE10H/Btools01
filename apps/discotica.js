/* =====================================================================
   DISCOTICA（2026-12-27 作り直し）
   2層の画面：① アーティスト（縦のリール）→ ② アルバム（横のリール）と曲の一覧。
   音源は預からず、リンクだけを持つ。Suno の曲は公式の埋め込みプレーヤーを画面の下の帯に出して鳴らす。
   仕様は docs/apps/claude_アプリ_Discotica_仕様書.md
   ===================================================================== */
(function () {
  'use strict';

  /* ===================== IndexedDB =====================
     artists / albums / tracks の3ストア。画像は Blob のまま持つ。
     2026-12-27 に足した項目（DB の版はそのまま。無くても動く）：
       artists … figImg（立ち絵）figW figH、wallImg（壁紙）、nameBr（名前を改行する文字の位置の並び）
       albums  … memo（概要・メモ）
       tracks  … lyricist（作詞）composer（作曲）coverImg coverThumb（曲の画像） */
  const DB_NAME = 'sideops_discotica';
  const DB_VERSION = 1;
  const STORE_ARTISTS = 'artists';
  const STORE_ALBUMS = 'albums';
  const STORE_TRACKS = 'tracks';
  const ALL_STORES = [STORE_ARTISTS, STORE_ALBUMS, STORE_TRACKS];
  let db = null;

  function openDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const d = ev.target.result;
        if (!d.objectStoreNames.contains(STORE_ARTISTS)) d.createObjectStore(STORE_ARTISTS, { keyPath: 'id' }).createIndex('createdAt', 'createdAt', { unique: false });
        if (!d.objectStoreNames.contains(STORE_ALBUMS)) d.createObjectStore(STORE_ALBUMS, { keyPath: 'id' }).createIndex('artistId', 'artistId', { unique: false });
        if (!d.objectStoreNames.contains(STORE_TRACKS)) d.createObjectStore(STORE_TRACKS, { keyPath: 'id' }).createIndex('albumId', 'albumId', { unique: false });
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  const reqToPromise = (req) => new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  const dbGetAll = (name) => reqToPromise(db.transaction(name).objectStore(name).getAll());
  const dbGetAllByIndex = (name, index, key) => reqToPromise(db.transaction(name).objectStore(name).index(index).getAll(key));
  // 書き込みは1つのトランザクションで行い、書き終わる（確定する）まで待つ。途中で失敗したら何も変わらない
  function dbWrite(fn) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(ALL_STORES, 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('中断されました'));
      try { fn((s) => tx.objectStore(s)); } catch (err) { try { tx.abort(); } catch (e) { /* すでに終了 */ } reject(err); }
    });
  }
  const dbPut = (name, obj) => dbWrite((s) => { s(name).put(obj); });
  const newId = (prefix) => prefix + '_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8);

  /* ===================== 小さな部品 ===================== */
  const $ = (id) => document.getElementById(id);
  const st = $('st');
  const SLOTS = 8;                       // リールの面の数（1面45度）
  const mod = (n, m) => ((n % m) + m) % m;
  const esc = (v) => String(v == null ? '' : v).replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';');
  const isPhone = () => st.classList.contains('ph');
  const byAge = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id));
  const byOrder = (a, b) => (a.order ?? 0) - (b.order ?? 0) || byAge(a, b);
  const icon = (p) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${p}"/></svg>`;
  const I = {
    play: icon('M8 5v14l11-7z'), stop: icon('M6 6h12v12H6z'), down: icon('M6 9l6 6 6-6'), left: icon('M15 6l-6 6 6 6'),
    right: icon('M9 6l6 6-6 6'), x: icon('M6 6l12 12M18 6L6 18'), out: icon('M14 5h5v5M19 5l-8 8M17 14v5H5V7h5'),
  };
  const EQ = '<span class="eq"><b></b><b></b><b></b><b></b></span>';

  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toast.t);
    toast.t = setTimeout(() => t.classList.remove('show'), 2600);
  }

  // 確認の画面（削除・入力を捨てる）。閉じる操作はすべて「しない」扱い
  let confirmRun = null;
  function ask(msg, okLabel, run) {
    confirmRun = run;
    $('confirmMsg').textContent = msg;
    $('confirmDeleteBtn').textContent = okLabel;
    $('confirmOverlay').classList.add('is-open');
    $('confirmCancelBtn').focus();
  }
  function closeConfirm() { confirmRun = null; $('confirmOverlay').classList.remove('is-open'); }
  $('confirmCancelBtn').onclick = closeConfirm;
  $('confirmOverlay').onclick = (e) => { if (e.target === $('confirmOverlay')) closeConfirm(); };
  $('confirmDeleteBtn').onclick = async () => {
    const run = confirmRun;
    closeConfirm();
    if (!run) return;
    try { await run(); } catch (err) { console.error(err); toast('できませんでした（何も変えていません）'); }
  };

  /* ===================== 画像 ===================== */
  // Blob → 表示用の URL。同じ Blob には同じ URL を返す。使い終わった組は、次の描画が済んでからまとめて解放する
  function urlPool() {
    let map = new Map();
    return {
      of(blob) {
        if (!(blob instanceof Blob)) return null;
        if (!map.has(blob)) map.set(blob, URL.createObjectURL(blob));
        return map.get(blob);
      },
      swap() { const old = map; map = new Map(); setTimeout(() => old.forEach((u) => URL.revokeObjectURL(u)), 1500); },
    };
  }
  const artistUrls = urlPool(), albumUrls = urlPool(), formUrls = urlPool();

  function draw(w, h, fn) {
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    fn(c.getContext('2d', { willReadFrequently: true }));
    return c;
  }
  async function loadImg(url) { const im = new Image(); im.src = url; await im.decode(); return im; }
  const toBlob = (c, type, q) => new Promise((ok, ng) => c.toBlob((b) => (b ? ok(b) : ng(new Error('画像にできませんでした'))), type, q));
  // 大きすぎる画像は、登録するときに縮める（同期の量と、表示の遅さを抑える）。小さければ元のまま
  async function shrinkImage(blob, maxEdge) {
    const im = await loadImg(formUrls.of(blob));
    const k = maxEdge / Math.max(im.naturalWidth, im.naturalHeight);
    if (k >= 1) return blob;
    const c = draw(Math.max(1, Math.round(im.naturalWidth * k)), Math.max(1, Math.round(im.naturalHeight * k)), (g) => { g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, g.canvas.width, g.canvas.height); });
    const out = await toBlob(c, 'image/webp', 0.9); // WebP で書けないブラウザでは PNG になる
    return out.size < blob.size ? out : blob;
  }

  // 色を拾う：小さく縮めて色相を12に分け、鮮やかな色ほど重く数える。返すのは [色相, 彩度] を多い順に2つまで（白黒の画像なら空）
  function pickHues(im) {
    const n = 24;
    const d = draw(n, n, (g) => g.drawImage(im, 0, 0, n, n)).getContext('2d').getImageData(0, 0, n, n).data;
    const bins = Array.from({ length: 12 }, () => [0, 0, 0]);
    for (let i = 0; i < d.length; i += 4) {
      const r = d[i] / 255, g = d[i + 1] / 255, b = d[i + 2] / 255;
      const M = Math.max(r, g, b), m = Math.min(r, g, b), D = M - m, l = (M + m) / 2;
      if (D < 0.08 || l < 0.06 || l > 0.95 || d[i + 3] < 128) continue;
      const h = ((M === r ? (g - b) / D : M === g ? (b - r) / D + 2 : (r - g) / D + 4) * 60 + 360) % 360;
      const q = bins[Math.floor(h / 30) % 12];
      q[0] += D; q[1] += h * D; q[2] += D / (1 - Math.abs(2 * l - 1)) * D;
    }
    return bins.filter((q) => q[0] > 1).sort((a, b) => b[0] - a[0]).slice(0, 2)
      .map((q) => [Math.round(q[1] / q[0]), Math.round(Math.min(100, q[2] / q[0] * 100))]);
  }
  // 拾った色 → 壁紙の代わりの地の色（文字が読める暗さにそろえる）と、縁や文字に使う明るい色
  function colorsOf(hues) {
    if (!hues.length) return { bg: 'linear-gradient(135deg,#16181a,#33373a)', ac: 'hsl(0 0% 82%)' };
    const c = ([h, s], l) => `hsl(${h} ${Math.min(55, s)}% ${l}%)`;
    const a = hues[0], b = hues[1] || a;
    return { bg: `linear-gradient(135deg,${c(a, 13)},${c(a, 24)} 55%,${c(b, 27)})`, ac: `hsl(${a[0]} ${Math.max(60, Math.min(80, a[1]))}% 72%)` };
  }
  // 画像がないときの色：ID から決めるので、いつ見ても・どの端末でも同じ
  function idHue(id) { let h = 7; for (const ch of String(id)) h = (h * 31 + ch.charCodeAt(0)) % 360; return h; }
  const plainTile = (id) => { const h = idHue(id); return `linear-gradient(140deg,hsl(${h} 28% 17%),hsl(${(h + 30) % 360} 34% 30%))`; };

  function setAc(v) { st.style.setProperty('--ac', v || 'hsl(170 60% 72%)'); }

  // 要素の背景に、画像（見え方つき）か、画像がないときの色を敷く
  function paint(el, url, thumb, aspect, id) {
    if (!url) { el.style.background = plainTile(id); return; }
    const f = window.SideOpsFrame ? window.SideOpsFrame.bgStyle(thumb, aspect) : { size: 'cover', position: 'center' };
    el.style.background = '';
    el.style.backgroundImage = `url("${url}")`;
    el.style.backgroundSize = f.size;
    el.style.backgroundPosition = f.position;
  }
  function paintTrack(el, t, al) {
    if (t && t.coverImg) paint(el, albumUrls.of(t.coverImg), t.coverThumb, 1, t.id);
    else paint(el, albumUrls.of(al.coverImg), al.coverThumb, 1, al.id);
  }

  /* ===================== 状態 ===================== */
  let artists = [];              // 登録順
  let albumCount = new Map();    // アーティストID → アルバムの数
  let artist = null;             // ②で開いているアーティスト
  let albums = [];               // そのアーティストのアルバム
  let tracksOf = new Map();      // アルバムID → 曲（並び順）
  let level = 1;
  let look = new Map();          // アーティスト・アルバムのID → { bg, ac }（画像から拾った色。画像を読めたら入る）
  const R = {
    v: { host: $('reel'), pos: 0, cards: [], busy: 0, timer: 0, drag: false },
    h: { host: $('ring'), pos: 0, cards: [], busy: 0, timer: 0, drag: false },
  };
  const itemsOf = (k) => (k === 'v' ? artists : albums);
  // 一周の長さ：8枚に足りなければダミーで8にする。8枚以上なら、末尾に「追加」を1枚足す
  const lapOf = (k) => Math.max(SLOTS, itemsOf(k).length + 1);
  const itemAt = (k, p) => itemsOf(k)[mod(p, lapOf(k))] || null;
  const curArtist = () => itemAt('v', R.v.pos);
  const curAlbum = () => itemAt('h', R.h.pos);

  /* ===================== リール（縦・横の共通部品） =====================
     8面の円筒の外周にカードを平らに貼り、円筒ごと回す。面は8枚を使い回し、見えない裏側の面で中身を入れ替えるので、
     件数に上限はない */
  const TILT = 18;               // 縦のリールの傾き（カードは水平のまま）
  function buildReel(k) {
    const r = R[k];
    r.host.innerHTML = '<div class="lean"><div class="trk"></div></div>';
    r.trk = r.host.querySelector('.trk');
    r.cards = Array.from({ length: SLOTS }, () => {
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'cd';
      c.append(document.createElement('span'));
      c.onclick = () => {
        if (Date.now() < r.busy || r.drag) return;
        const d = c.off;
        if (d) { turn(k, d); return; }
        const it = itemAt(k, r.pos);
        if (it) { if (k === 'v') openArtist(it); return; }
        if (k === 'v') formArtist(null); else if (!memoDirty()) formAlbum(null);
      };
      r.trk.append(c);
      return c;
    });
    still(k);
  }
  // 動きを付けずに、いまの位置へそろえる
  function still(k) {
    const r = R[k];
    if (!r.trk) return;
    r.host.classList.add('no-anim');
    lay(k); spin(k, true);
    void r.host.offsetWidth;
    r.host.classList.remove('no-anim');
  }
  function lay(k) {
    const r = R[k], v = k === 'v', W = st.clientWidth, H = st.clientHeight, ph = isPhone();
    if (!r.trk || !W) return;
    const w = v ? (ph ? Math.min(W * 0.9, H * 0.7) : Math.min(W * 0.55, H * 0.89)) : 128;
    const h = v ? w * 9 / 16 : 128;
    const rad = v ? h * 1.36 : (ph ? 178 : 205);
    // 縦：左に余白を取り、あふれる分は立ち絵の後ろ（右）へ回す
    if (v) r.trk.parentNode.style.left = (ph ? W / 2 : Math.max(W * 0.28, w / 2 + Math.max(32, W * 0.04))) + 'px';
    r.trk.parentNode.style.transform = `${v ? '' : 'translateY(2px) '}translateZ(${-rad}px) rotateZ(${v ? TILT : 0}deg)`;
    r.cards.forEach((c, i) => Object.assign(c.style, {
      width: w + 'px', height: h + 'px', left: -w / 2 + 'px', top: -h / 2 + 'px',
      transform: v ? `rotateX(${-45 * i}deg) translateZ(${rad}px) rotateZ(${-TILT}deg)` : `rotateY(${45 * i}deg) translateZ(${rad}px)`,
    }));
  }
  function spin(k, force) {
    const r = R[k], v = k === 'v', lap = lapOf(k), n = itemsOf(k).length;
    r.trk.style.transform = v ? `rotateX(${45 * r.pos}deg)` : `rotateX(-8deg) rotateY(${-45 * r.pos}deg)`;
    r.cards.forEach((c, i) => {
      let d = mod(i - r.pos, SLOTS);
      if (d > SLOTS / 2) d -= SLOTS;
      c.off = d;
      const a = Math.abs(d), it = itemAt(k, r.pos + d), key = it ? it.id : '';
      if (force || c.key !== key) {
        c.key = key;
        c.classList.toggle('dm', !it);
        c.style.background = '';
        if (it) paint(c, (v ? artistUrls : albumUrls).of(it.coverImg), it.coverThumb, v ? 16 / 9 : 1, it.id);
      }
      c.firstChild.textContent = it ? (v ? it.name : it.title)
        : (d === 0 || (n >= SLOTS && mod(r.pos + d, lap) === n)) ? (v ? '＋ アーティストを追加' : '＋ アルバムを追加') : 'NOW MASTERING';
      c.style.opacity = [1, 0.8, 0.35, 0, 0][a];
      c.style.pointerEvents = a > 2 ? 'none' : '';
      c.tabIndex = a ? -1 : 0;
      c.classList.toggle('c', !a);
    });
  }
  function turn(k, d) {
    if (k === 'h' && memoDirty()) return;
    const r = R[k];
    r.pos += d;
    r.busy = Date.now() + 400;
    // 縁の色は、回し始めた時点で次のものに変える
    const next = itemAt(k, r.pos);
    if (next) setAc(acOf(next));
    spin(k);
    (k === 'v' ? $('L1') : $('head')).classList.remove('on');
    if (k === 'h') $('rows').classList.add('out');
    clearTimeout(r.timer);
    r.timer = setTimeout(k === 'v' ? settleArtist : settleAlbum, 330); // 止まる少し前から出し始める
  }
  const acOf = (it) => (look.get(it.id) || {}).ac || (it.coverImg ? null : `hsl(${idHue(it.id)} 55% 74%)`);

  // 画像の色を拾う。中央に近いものから順に、1つずつ
  let lookRun = 0;
  async function readLooks(k) {
    const run = ++lookRun, list = itemsOf(k), pool = k === 'v' ? artistUrls : albumUrls, at = mod(R[k].pos, lapOf(k));
    const order = list.map((it, i) => [it, Math.min(Math.abs(i - at), list.length - Math.abs(i - at))]).sort((a, b) => a[1] - b[1]);
    for (const [it] of order) {
      if (look.has(it.id) || !it.coverImg) continue;
      let v = { bg: plainTile(it.id), ac: `hsl(${idHue(it.id)} 55% 74%)` };
      try { v = colorsOf(pickHues(await loadImg(pool.of(it.coverImg)))); } catch (e) { /* 読めない画像は、画像がないときの色で */ }
      if (run !== lookRun) return;
      look.set(it.id, v);
      if (itemAt(k, R[k].pos) === it) { setAc(v.ac); if (k === 'v' && $('L1').classList.contains('on')) paintWall(it); }
    }
  }
  // 中央とその両隣の、大きな絵（壁紙・立ち絵）を先に読んでおく（止まってから読み始めると遅れて見える）
  const warm = new Map();
  function warmUp() {
    const want = new Set();
    for (let d = -2; d <= 2; d++) { const a = itemAt('v', R.v.pos + d); if (a) [a.wallImg, a.figImg].forEach((b) => { const u = artistUrls.of(b); if (u) want.add(u); }); }
    warm.forEach((im, u) => { if (!want.has(u)) warm.delete(u); });
    want.forEach((u) => { if (!warm.has(u)) { const im = new Image(); im.src = u; im.decode().catch(() => {}); warm.set(u, im); } });
  }

  /* ===================== ① アーティスト ===================== */
  function paintWall(a) {
    const w = $('L1').querySelector('.wall'), u = artistUrls.of(a.wallImg);
    w.classList.toggle('col', !u);
    w.style.background = u ? `center/cover url("${u}")` : (look.get(a.id) || {}).bg || plainTile(a.id);
  }
  const validBr = (a) => (Array.isArray(a.nameBr) ? a.nameBr : []).filter((i) => Number.isInteger(i) && i > 0 && i < Array.from(a.name).length);
  // 名前を枠に合わせる：1行で大きく入るならそのまま。小さくなりすぎるなら2行、3行と増やす（決めた改行があればそれに従う）
  function fitName() {
    const e = $('iNm'), a = curArtist();
    if (!a || !e.clientWidth) return;
    const br = validBr(a), max = isPhone() ? 38 : Math.max(30, Math.min(68, st.clientWidth * 0.062)), min = 18;
    e.innerHTML = Array.from(a.name).map((c, i) => (br.includes(i) ? '<br>' : '') + esc(c) + (/[・./&＆-]/.test(c) ? '<wbr>' : '')).join('');
    e.style.overflowWrap = 'normal';
    e.style.whiteSpace = br.length ? 'nowrap' : '';
    const fits = (z, lines) => { e.style.fontSize = z + 'px'; return e.scrollWidth <= e.clientWidth + 1 && Math.round(e.offsetHeight / (z * 1.14)) <= lines; };
    for (const [lines, lim] of br.length ? [[br.length + 1, 0]] : [[1, 0.72], [2, 0.6], [3, 0]]) {
      for (let z = max; z >= Math.max(min, max * lim); z -= 1) if (fits(z, lines)) return;
    }
    e.style.whiteSpace = ''; e.style.overflowWrap = 'anywhere'; e.style.fontSize = min + 'px';
  }
  function fitInfo() {
    const a = curArtist(), info = $('info'), bio = $('iBio');
    if (!a || !info.clientWidth) return;
    fitName();
    const open = info.classList.contains('open');
    if (!open) $('bioBtn').hidden = !(a.bio && (isPhone() || bio.scrollHeight > bio.clientHeight + 2));
    $('bioBtn').textContent = open ? '閉じる' : isPhone() ? '概要' : '続きを読む';
    $('bioBtn').setAttribute('aria-expanded', open);
    // 立ち絵の頭が概要に重ならない高さにする（低くなりすぎないよう下限あり）
    if (!open) { const H = st.clientHeight; st.style.setProperty('--fh', Math.round(Math.max(H * 0.5, Math.min(H * 0.8, H * 1.03 - info.offsetTop - info.offsetHeight - 6))) + 'px'); }
  }
  function settleArtist() {
    const a = curArtist(), info = $('info');
    $('aEd').disabled = !a;
    if (!a) { $('L1').classList.remove('on'); setAc(null); return; }
    paintWall(a);
    info.classList.remove('open');
    $('iCnt').textContent = `アルバム ${albumCount.get(a.id) || 0}枚`;
    $('iBio').textContent = a.bio || '';
    const fig = $('fig'), u = artistUrls.of(a.figImg);
    if (u && a.figW > 0 && a.figH > 0) {
      fig.setAttribute('viewBox', `0 0 ${Number(a.figW)} ${Number(a.figH)}`);
      fig.innerHTML = `<image href="${u}" width="${Number(a.figW)}" height="${Number(a.figH)}"/>`;
    } else fig.innerHTML = '';
    fitInfo();
    setAc(acOf(a));
    $('L1').classList.add('on');
    warmUp();
  }
  async function loadArtists(focusId) {
    const [as, als] = await Promise.all([dbGetAll(STORE_ARTISTS), dbGetAll(STORE_ALBUMS)]);
    artists = as.sort(byAge);
    albumCount = new Map();
    als.forEach((al) => albumCount.set(al.artistId, (albumCount.get(al.artistId) || 0) + 1));
    const keep = focusId ? artists.findIndex((a) => a.id === focusId) : -1;
    if (keep >= 0) R.v.pos = keep; else R.v.pos = mod(R.v.pos, lapOf('v'));
    artistUrls.swap();
    warm.clear();
    still('v');
    settleArtist();
    readLooks('v');
  }

  /* ===================== ② アルバムと曲 ===================== */
  async function loadAlbums(focusId) {
    const list = (await dbGetAllByIndex(STORE_ALBUMS, 'artistId', artist.id)).sort(byAge);
    const tr = await Promise.all(list.map((al) => dbGetAllByIndex(STORE_TRACKS, 'albumId', al.id)));
    albums = list;
    tracksOf = new Map(list.map((al, i) => [al.id, tr[i].sort(byOrder)]));
    albumCount.set(artist.id, list.length);
    const at = focusId ? list.findIndex((al) => al.id === focusId) : -1;
    if (at >= 0) R.h.pos = at; else R.h.pos = mod(R.h.pos, lapOf('h'));
    albumUrls.swap();
    still('h');
    settleAlbum();
    readLooks('h');
  }
  let opening = false;
  async function openArtist(a) {
    if (opening) return;
    opening = true;
    try {
      artist = a;
      R.h.pos = 0;
      $('hname').textContent = a.name;
      $('L2').classList.add('is-open');
      $('L1').hidden = true;
      level = 2;
      $('list').scrollTop = 0;
      await loadAlbums();
    } catch (err) { console.error(err); toast('読み込めませんでした'); leave(true); } finally { opening = false; }
  }
  // ①へ戻る。書きかけのメモがあれば先に聞く。再生は止める
  function leave(force) {
    if (!force && memoEdit && memoEdit.ta.value !== (memoEdit.al.memo || '')) { ask('アルバムの概要・メモが書きかけです。保存せずに戻りますか？', '捨てて戻る', () => leave(true)); return; }
    memoEdit = null;
    stopPlay();
    clearTimeout(R.h.timer);
    lookRun++;
    level = 1;
    $('L2').classList.remove('is-open');
    $('L1').hidden = false;
    artist = null; albums = []; shownAlbum = '';
    still('v');
    settleArtist();
    readLooks('v');
  }
  $('back').onclick = () => leave();
  $('L2').addEventListener('click', (e) => { if (e.target === $('L2')) leave(); }); // スマホの戻るボタン（テーマブリッジが送るクリック）

  /* ---- 概要・メモ（その場で書ける） ---- */
  let memoEdit = null;
  function memoDirty() {
    if (memoEdit && memoEdit.ta.value !== (memoEdit.al.memo || '')) { toast('概要・メモが書きかけです。保存かキャンセルをしてください'); return true; }
    return false;
  }
  function mk(cls, text, fn) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = cls; b.textContent = text; b.onclick = fn;
    return b;
  }
  function renderMemo(al, mode) {
    const m = $('memo');
    m.innerHTML = '<div class="bx"></div>';
    const x = m.firstChild;
    memoEdit = null;
    if (mode === 'edit') {
      const ta = document.createElement('textarea'), ac = document.createElement('div');
      ta.value = al.memo || '';
      ta.setAttribute('aria-label', 'アルバムの概要・メモ');
      ac.className = 'ac';
      const ok = mk('btn pri', '保存', async () => {
        ok.disabled = true;
        const next = { ...al, memo: ta.value.trim() };
        try { await dbPut(STORE_ALBUMS, next); al.memo = next.memo; toast('保存しました'); renderMemo(al); }
        catch (err) { console.error(err); ok.disabled = false; toast('保存に失敗しました'); }
      });
      ac.append(mk('btn', 'キャンセル', () => renderMemo(al)), ok);
      x.append(ta, ac);
      memoEdit = { al, ta };
      ta.focus();
      return;
    }
    if (!al.memo) { x.append(mk('em', '＋ アルバムの概要・メモを書く', () => renderMemo(al, 'edit'))); return; }
    const t = document.createElement('div');
    t.className = 'tt' + (mode === 'open' ? '' : ' cut');
    t.textContent = al.memo;
    x.append(t);
    if (mode === 'open') x.append(mk('lk', '閉じる', () => renderMemo(al)));
    else if (t.scrollHeight > t.clientHeight + 2) x.append(mk('lk', '続きを読む', () => renderMemo(al, 'open')));
    m.append(mk('btn', '編集', () => renderMemo(al, 'edit')));
  }

  /* ---- 曲の一覧 ---- */
  // 歌いだし：[Verse] などの行と空行を飛ばした最初の行。歌詞がなければ概要
  const leadOf = (lyrics, desc) => String(lyrics || '').split('\n').map((s) => s.trim()).find((s) => s && !/^[[(（［].*[\])）］]$/.test(s)) || String(desc || '').trim();
  const credit = (t) => [t.lyricist && '作詞 ' + t.lyricist, t.composer && '作曲 ' + t.composer].filter(Boolean).join(' ／ ');
  let shownAlbum = '';           // いま一覧に出しているアルバム（同じものを描き直すときは、見ていた位置を保つ）
  function settleAlbum() {
    if (level !== 2) return;
    const top = $('list').scrollTop, al = curAlbum(), rows = $('rows'), strip = $('strip'), amb = $('amb'), wall = $('head').querySelector('.wall');
    $('lEd').disabled = !al;
    strip.querySelector('b').textContent = al ? al.title : 'NOW MASTERING';
    strip.querySelector('.jk').style.background = '';
    amb.style.background = '';
    memoEdit = null;
    rows.innerHTML = '';
    if (al) {
      paintTrack(strip.querySelector('.jk'), null, al);
      const u = albumUrls.of(al.coverImg);
      wall.style.background = amb.style.background = u ? `center/cover url("${u}")` : plainTile(al.id);
      setAc(acOf(al));
      $('head').classList.add('on');
      const mm = document.createElement('div');
      mm.id = 'memo';
      rows.append(mm);
      renderMemo(al);
      tracksOf.get(al.id).forEach((t, i) => rows.append(trackRow(t, i, al)));
      rows.append(mk('addrow', '＋ 楽曲を追加', () => { if (!memoDirty()) formTrack(null); }));
    } else {
      setAc(null);
      const d = document.createElement('div');
      d.className = 'none';
      d.append(albums.length ? 'ここから新しいアルバムを足せます' : 'まだアルバムがありません', document.createElement('br'), mk('btn', '＋ アルバムを追加', () => formAlbum(null)));
      rows.append(d);
    }
    const same = !!al && shownAlbum === al.id;
    shownAlbum = al ? al.id : '';
    $('list').scrollTop = same ? top : Math.min(top, 160);
    rows.classList.remove('out');
    rows.classList.toggle('in', !same);
    mark();
    shrink();
  }
  function trackRow(t, i, al) {
    const w = document.createElement('div');
    w.className = 'rw' + (t.audioUrl ? '' : ' nourl');
    w.dataset.id = t.id;
    w.style.setProperty('--i', i);
    const c = credit(t), l = leadOf(t.lyrics, t.description);
    w.innerHTML = `<div class="ln"><button type="button" class="pl"><span class="no">${String(i + 1).padStart(2, '0')}</span><span class="jk"><i></i></span>
      <span class="tx"><span class="t1">${esc(t.title)}</span>${c ? `<span class="t2">${esc(c)}</span>` : ''}${l ? `<span class="t3">${esc(l)}</span>` : ''}</span></button>
      <button type="button" class="mo" aria-expanded="false" aria-label="歌詞と概要を開く">${I.down}</button></div><div class="fx" hidden></div>`;
    paintTrack(w.querySelector('.jk'), t, al);
    const fx = w.querySelector('.fx'), more = w.querySelector('.mo');
    fx.innerHTML = (t.lyrics ? '<b>歌詞</b>' + esc(t.lyrics) : '') + (t.description ? '<b>概要</b>' + esc(t.description) : '') + (t.lyrics || t.description ? '' : '歌詞・概要の登録はありません');
    fx.append(mk('btn', 'この曲を編集', () => { if (!memoDirty()) formTrack(t); }));
    more.onclick = () => { fx.hidden = !fx.hidden; more.setAttribute('aria-expanded', !fx.hidden); };
    w.querySelector('.pl').onclick = () => {
      if (play && play.id === t.id) { stopPlay(); return; }
      if (!t.audioUrl) { toast('音源のリンクがまだありません。右の∨を開いて「この曲を編集」から登録できます'); return; }
      startPlay(t, al);
    };
    return w;
  }
  // スクロールすると、横のリールが細い帯に縮む
  function shrink() {
    const h = Math.max(56, 216 - $('list').scrollTop), p = (216 - h) / 160, S = (id, o) => Object.assign($(id).style, o);
    S('head', { height: h + 'px' });
    S('ring', { opacity: Math.max(0, 1 - p * 1.6), visibility: p > 0.65 ? 'hidden' : '' });
    S('hname', { opacity: Math.max(0, 1 - p * 2) });
    S('htools', { opacity: Math.max(0, 1 - p * 2), visibility: p > 0.4 ? 'hidden' : '' });
    S('strip', { opacity: Math.max(0, p * 2 - 1), pointerEvents: p > 0.9 ? 'auto' : 'none', visibility: p > 0.5 ? 'visible' : 'hidden' });
  }
  $('list').onscroll = shrink;

  /* ===================== 再生 =====================
     Suno：公式の埋め込みプレーヤー（https://suno.com/embed/<曲のID>）を枠に入れる。枠の中のことは外から分からないので、
     曲の終わりを知って次へ進む・外から一時停止することはできない（止めるときは枠ごと消す）。
     音声ファイルの直リンク：ブラウザのプレーヤーで鳴らし、終わったら次の曲へ進む */
  const RE_SUNO = /^https:\/\/(?:www\.|app\.)?suno\.(?:com|ai)\/(?:song|embed)\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})(?:[/?#].*)?$/i;
  function linkKind(raw) {
    const u = String(raw || '').trim(), m = u.match(RE_SUNO);
    if (!u) return { kind: 'none' };
    if (m) return { kind: 'suno', id: m[1].toLowerCase(), page: 'https://suno.com/song/' + m[1].toLowerCase() };
    if (!/^https?:\/\/[^\s/]+/i.test(u) || /\s/.test(u)) return { kind: 'bad' };
    if (/^https?:\/\/(?:[\w-]+\.)*suno\.(?:com|ai)(?:[/?#]|$)/i.test(u)) return { kind: 'link', page: u, short: /suno\.(?:com|ai)\/s\//i.test(u) };
    return { kind: 'file', page: u, sure: /\.(mp3|m4a|aac|wav|ogg|opus|flac)([?#]|$)/i.test(u) };
  }
  let play = null; // { id, albumId }
  const playList = () => (play && tracksOf.get(play.albumId) || []);
  function startPlay(t, al) {
    const L = linkKind(t.audioUrl), box = $('ply');
    if (L.kind === 'none' || L.kind === 'bad') { toast('音源のリンクを確かめてください'); return; }
    stopSound();
    play = { id: t.id, albumId: al.id };
    box.className = L.kind;
    if (L.kind === 'suno') {
      const f = document.createElement('iframe');
      f.src = `https://suno.com/embed/${L.id}?autoplay=1`;
      f.allow = 'autoplay; encrypted-media';
      f.title = 'Suno のプレーヤー';
      box.append(f);
    } else {
      const nm = document.createElement('div');
      nm.className = 'nm'; nm.textContent = t.title;
      box.append(nm);
      if (L.kind === 'file') {
        const a = document.createElement('audio');
        const failed = () => { if (play && play.id === t.id && a.isConnected) { stopPlay(); toast('再生できませんでした。リンクを確かめてください'); } };
        a.controls = true; a.src = L.page;
        a.onended = () => { if (!step(1)) stopPlay(); };
        a.onerror = failed;
        box.append(a);
        // 自動で鳴らせないだけ（NotAllowed）なら、プレーヤーの▶を押してもらう
        a.play().catch((e) => { if (e && e.name === 'NotAllowedError') toast('プレーヤーの▶を押すと鳴ります'); });
      } else {
        const p = document.createElement('p');
        p.textContent = 'このリンクはここでは再生できません。右のボタンで曲のページを開き、そのアドレス（suno.com/song/…）を登録し直すと、ここで鳴らせます。';
        box.append(p);
        $('bar').classList.remove('min');
      }
    }
    mark();
  }
  function stopSound() {
    const a = $('ply').querySelector('audio');
    if (a) { a.onerror = a.onended = null; a.pause(); a.removeAttribute('src'); a.load(); }
    $('ply').innerHTML = '';
  }
  function stopPlay() { stopSound(); play = null; mark(); }
  // リンクのない曲は飛ばす。進めたら true
  function neighbor(d) {
    const list = playList();
    for (let i = list.findIndex((t) => t.id === play.id) + d; i >= 0 && i < list.length; i += d) if (!['none', 'bad'].includes(linkKind(list[i].audioUrl).kind)) return list[i];
    return null;
  }
  function step(d) {
    const t = play && neighbor(d), al = play && albums.find((x) => x.id === play.albumId);
    if (!t || !al) return false;
    startPlay(t, al);
    return true;
  }
  function mark() {
    $('bar').hidden = !play;
    document.querySelectorAll('.rw').forEach((w) => {
      const now = !!play && w.dataset.id === play.id;
      w.classList.toggle('now', now);
      w.querySelector('.jk i').innerHTML = now ? EQ + I.stop : I.play;
      w.querySelector('.pl').setAttribute('aria-label', (now ? '止める：' : '再生：') + w.querySelector('.t1').textContent);
    });
    if (!play) return;
    const t = playList().find((x) => x.id === play.id);
    $('mT').textContent = t ? t.title : '';
    $('bP').disabled = !neighbor(-1);
    $('bN').disabled = !neighbor(1);
  }
  // 編集・削除のあと：鳴っている曲が消えた・リンクが変わったら止める（題名などの変更では止めない）
  function recheckPlay(before) {
    if (!play) return;
    const t = playList().find((x) => x.id === play.id);
    if (!t || (before && before.id === play.id && (before.audioUrl || '') !== (t.audioUrl || ''))) stopPlay(); else mark();
  }
  [['bP', 'left'], ['bN', 'right'], ['bO', 'out'], ['bM', 'down'], ['bX', 'x'], ['back', 'left']].forEach(([id, i]) => { $(id).innerHTML = I[i]; $(id).title = $(id).getAttribute('aria-label'); });
  $('bP').onclick = () => step(-1);
  $('bN').onclick = () => step(1);
  $('bX').onclick = stopPlay;
  $('bM').onclick = $('mini').onclick = () => $('bar').classList.toggle('min');
  $('bO').onclick = () => { const t = play && playList().find((x) => x.id === play.id), L = t && linkKind(t.audioUrl); if (L && L.page) window.open(L.page, '_blank', 'noopener'); };

  /* ===================== 登録・編集の画面 ===================== */
  let F = null; // 開いている画面の状態
  const val = (id) => $('f_' + id).value.trim();
  function form(title, fields, o) {
    F = { o, imgs: {}, dirty: false, saving: false };
    const me = F, fm = $('fm');
    formUrls.swap();
    fm.innerHTML = '<header><b></b><button type="button" class="btn modal-close" aria-label="閉じる">✕</button></header><div class="bd"></div><footer></footer>';
    fm.querySelector('b').textContent = title;
    const bd = fm.querySelector('.bd');
    fields.forEach((d) => {
      const e = document.createElement('div');
      e.className = 'fl' + (d.wide ? ' w' : '');
      if (d.pic) picField(e, d, me);
      else {
        e.innerHTML = `<label for="f_${d.id}"></label>${d.area ? `<textarea id="f_${d.id}"></textarea>` : `<input type="text" id="f_${d.id}" maxlength="${d.max || 200}"${d.url ? ' inputmode="url" autocapitalize="off" spellcheck="false"' : ''}>`}<div class="hp"></div>`;
        const i = e.querySelector('input,textarea');
        i.value = d.val || '';
        i.placeholder = d.ph || '';
        i.oninput = () => { me.dirty = true; if (d.on) d.on(i.value, e.querySelector('.hp')); };
        if (d.area) i.style.minHeight = (d.h || 96) + 'px';
      }
      const lb = e.querySelector('label:not(.btn),.lb');
      lb.textContent = d.label;
      if (d.req) { const q = document.createElement('em'); q.textContent = '必須'; lb.append(q); }
      const hp = e.querySelector('.hp');
      hp.id = 'h_' + d.id;
      hp.textContent = d.help || '';
      bd.append(e);
      if (d.on) d.on(d.val || '', hp);
    });
    fields.forEach((d) => { if (d.pic) d.set(d.val || null, d.thumb || null); });
    const ft = fm.querySelector('footer'), sp = document.createElement('span');
    sp.style.flex = 1;
    if (o.del) ft.append(mk('btn dl', '削除', o.del));
    ft.append(sp, mk('btn', 'キャンセル', () => closeForm()));
    if (o.more) ft.append(mk('btn', '保存して続けて追加', () => save(true)));
    ft.append(mk('btn pri', '保存', () => save(false)));
    fm.querySelector('.modal-close').onclick = () => closeForm();
    $('mo').classList.add('is-open');
    const first = fm.querySelector('input[type=text]');
    if (first && !isPhone()) first.focus();
  }
  // 入力の途中で閉じようとしたら聞く
  function closeForm(force) {
    if (!force && F && F.dirty) { ask('入力の途中です。保存せずに閉じますか？', '捨てて閉じる', () => closeForm(true)); return; }
    F = null;
    $('mo').classList.remove('is-open');
    $('fm').innerHTML = '';
  }
  async function save(more) {
    const me = F;
    if (!me || me.saving) return; // 二度押し
    if (me.cutting) { toast('立ち絵を処理しています。少し待ってください'); return; }
    me.saving = true;
    let next;
    try {
      const ng = await me.o.save();
      if (ng) { toast(ng); return; }
      next = more && me.o.more;
      if (F === me) closeForm(true);
      toast('保存しました');
      if (next) next();
    } catch (err) {
      console.error(err);
      toast(err && err.name === 'QuotaExceededError' ? '保存する場所が足りません' : '保存に失敗しました');
    } finally { me.saving = false; }
  }
  $('fm').onsubmit = (e) => e.preventDefault(); // Enter では保存しない
  // 背景のクリックで閉じる。枠の中から外へなぞって離したときは閉じない（スマホの戻るボタンは、押し始めのないクリックを送る）
  let downIn = false;
  $('mo').addEventListener('pointerdown', (e) => { downIn = e.target !== $('mo'); });
  $('mo').addEventListener('click', (e) => { const skip = downIn; downIn = false; if (e.target === $('mo') && !skip) closeForm(); });

  /* ---- 画像の欄 ---- d：{ id, label, ratio, max:長い辺の上限, frame:見え方を決めるか, cut:背景を消せるか } */
  function picField(e, d, me) {
    e.innerHTML = `<span class="lb"></span><div class="pic"><div class="bx${d.cut ? ' ck' : ''}" style="width:${Math.round(96 * d.ratio)}px"></div><div class="sd"><label class="btn">画像を選ぶ<input type="file" accept="image/*" id="p_${d.id}"></label></div></div><div class="hp"></div>`;
    const bx = e.querySelector('.bx'), sd = e.querySelector('.sd');
    const adj = mk('btn', '見え方を調整', async () => {
      const cur = me.imgs[d.id];
      const t = await window.SideOpsFrame.edit({ src: cur.blob, aspect: d.ratio, initial: cur.thumb, label: d.label });
      if (t && F === me && me.imgs[d.id] === cur) { me.dirty = true; d.set(cur.blob, t); }
    });
    const off = mk('btn', '外す', () => { me.dirty = true; dropCut(); d.set(null, null); });
    const dropCut = () => { const c = e.querySelector('.cut'); if (c) c.remove(); me.cutRun = (me.cutRun || 0) + 1; me.cutting = me.bad = false; };
    if (d.frame && window.SideOpsFrame) sd.append(adj);
    sd.append(off);
    d.set = (blob, thumb) => {
      me.imgs[d.id] = blob ? { blob, thumb: thumb || null } : null;
      bx.textContent = blob ? '' : '未設定';
      const f = d.frame && window.SideOpsFrame ? window.SideOpsFrame.bgStyle(thumb, d.ratio) : { size: d.cut ? 'contain' : 'cover', position: 'center' };
      Object.assign(bx.style, { backgroundImage: blob ? `url("${formUrls.of(blob)}")` : '', backgroundSize: f.size, backgroundPosition: f.position });
      adj.hidden = off.hidden = !blob;
      if (me.o.pic) me.o.pic();
    };
    e.querySelector('input').onchange = async (ev) => {
      const file = ev.target.files[0];
      ev.target.value = '';
      if (!file) return;
      if (!file.type.startsWith('image/')) { toast('画像ファイルを選んでください'); return; }
      me.dirty = true;
      try {
        if (d.cut) { dropCut(); await cutPanel(e, file, d, me); return; }
        const small = await shrinkImage(file, d.max);
        if (F !== me) return;
        d.set(small, null);
        if (d.frame && window.SideOpsFrame) adj.click(); // 続けて見え方を決めてもらう（キャンセルなら中央で切り抜き）
      } catch (err) { console.error(err); me.cutting = false; toast('画像を読めませんでした'); }
    };
  }

  /* ---- 立ち絵の背景を消す（計算は apps/sideops-cutout.js） ---- */
  // 透明な余白を切り落とす（足元に余白があると浮いて見えるため）。全部透明なら null
  function trim(c) {
    const w = c.width, h = c.height, d = c.getContext('2d').getImageData(0, 0, w, h).data;
    let x0 = w, y0 = h, x1 = -1, y1 = -1;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (d[(y * w + x) * 4 + 3] > 24) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return x1 < 0 ? null : draw(x1 - x0 + 1, y1 - y0 + 1, (g) => g.drawImage(c, -x0, -y0));
  }
  async function cutPanel(host, file, d, me) {
    const C = window.SideOpsCutout, im = await loadImg(formUrls.of(file));
    const k = Math.min(1, 1400 / Math.max(im.naturalWidth, im.naturalHeight));
    const W = Math.max(1, Math.round(im.naturalWidth * k)), H = Math.max(1, Math.round(im.naturalHeight * k));
    const base = draw(W, H, (g) => { g.imageSmoothingQuality = 'high'; g.drawImage(im, 0, 0, W, H); });
    const src = base.getContext('2d').getImageData(0, 0, W, H), key = C.detectKey(src.data, W, H);
    if (F !== me) return;
    const el = document.createElement('div');
    el.className = 'cut';
    el.innerHTML = '<label><input type="checkbox" data-on> 背景を消す</label><div data-op><label>消す色 <select data-k><option value="auto">自動</option><option value="white">白</option><option value="black">黒</option></select></label><label>強さ <input type="range" min="0" max="100" value="50" data-s></label><label><input type="checkbox" data-f checked> 外側とつながった所だけ消す</label></div><div data-m aria-live="polite"></div>';
    host.append(el);
    const q = (x) => el.querySelector('[' + x + ']');
    q('data-on').checked = key.mode !== 'alpha' && key.uniform >= 0.6;
    let timer;
    const run = async () => {
      const id = me.cutRun = (me.cutRun || 0) + 1, on = q('data-on').checked;
      let c = base, msg;
      q('data-op').hidden = !on;
      if (on) {
        const px = new ImageData(new Uint8ClampedArray(src.data), W, H);
        const used = C.cutBackground(px, { key: q('data-k').value, strength: Number(q('data-s').value), flood: q('data-f').checked, erode: 1 }, 1);
        c = draw(W, H, (g) => g.putImageData(px, 0, 0));
        msg = used.mode === 'alpha' ? 'もう背景が透明な画像です。' : used.uniform < 0.6 ? 'まわりの色がそろっていないので、きれいに消えないかもしれません。' : '背景を消しました。チェックを外すと元に戻ります。';
      } else msg = key.mode === 'alpha' ? 'もう背景が透明な画像です。このまま使えます。' : key.uniform < 0.6 ? '写真のような背景です。色では消しにくいので、LIGHTBOX の AI で切り抜いた PNG を使うのがおすすめです。' : '背景はそのままです。';
      const t = trim(c);
      if (!t) { me.bad = true; me.cutting = false; q('data-m').textContent = '全部消えてしまいました。強さを下げてください。'; return; }
      me.bad = false;
      const blob = await toBlob(t, 'image/webp', 0.92);
      if (id !== me.cutRun || F !== me) return;
      q('data-m').textContent = msg;
      me.figW = t.width; me.figH = t.height;
      me.cutting = false;
      d.set(blob, null);
    };
    const failed = (err) => { console.error(err); me.cutting = false; toast('立ち絵を処理できませんでした'); };
    el.oninput = () => { me.dirty = true; me.cutting = true; clearTimeout(timer); timer = setTimeout(() => { if (el.isConnected) run().catch(failed); }, 120); };
    me.cutting = true;
    await run();
  }
  const imgPart = (name, v) => ({ [name + 'Img']: v ? v.blob : null, [name + 'Thumb']: v && v.thumb ? v.thumb : null });

  /* ---- アーティスト ---- */
  function formArtist(a) {
    let br = a ? validBr(a) : [], brName = a ? a.name : '';
    form(a ? 'アーティストを編集' : 'アーティストを追加', [
      { id: 'name', label: 'アーティスト名', req: 1, max: 60, val: a && a.name, wide: 1, on: (v, h) => {
        if (v.trim() !== brName) { br = []; brName = v.trim(); } // 名前を変えたら、決めた改行は外す
        const render = () => {
          h.textContent = '';
          const t = document.createElement('div'), b = document.createElement('div');
          t.textContent = br.length ? 'この位置で改行します：' : '画面では自動で折り返します。決めたいときは、改行したい文字を押してください。';
          b.id = 'brk';
          Array.from(brName).forEach((c, i) => {
            if (br.includes(i)) { const k = document.createElement('span'); k.className = 'bk'; b.append(k); }
            const x = mk(br.includes(i) ? 'on' : '', c === ' ' ? '␣' : c, () => { br = br.includes(i) ? br.filter((y) => y !== i) : [...br, i].sort((p, q) => p - q); F.dirty = true; render(); });
            x.disabled = !i;
            x.setAttribute('aria-label', `「${c}」の前で改行`);
            x.setAttribute('aria-pressed', br.includes(i));
            b.append(x);
          });
          h.append(t, b);
        };
        render();
      } },
      { id: 'card', pic: 1, frame: 1, max: 1600, ratio: 16 / 9, label: 'カードの画像（16:9）', val: a && a.coverImg, thumb: a && a.coverThumb, help: 'リールに並ぶ画像です。' },
      { id: 'fig', pic: 1, cut: 1, ratio: 0.65, label: '立ち絵（なくてもよい）', val: a && a.figImg, help: '無地に近い背景なら、選んだあとに消せます。なければ何も出しません。' },
      { id: 'wall', pic: 1, max: 1920, ratio: 16 / 9, wide: 1, label: '壁紙（なくてもよい）', val: a && a.wallImg },
      { id: 'bio', label: '概要', area: 1, val: a && a.bio, wide: 1 },
    ], {
      pic: () => {
        const me = F, h = $('h_wall');
        if (!h || !('wall' in me.imgs)) return;
        if (me.imgs.wall) { h.textContent = 'リールが止まったときに、ぼかして背景に出します。'; return; }
        if (!me.imgs.card) { h.textContent = '未設定のときは、カードの画像から拾った色を背景にします。'; return; }
        const card = me.imgs.card;
        loadImg(formUrls.of(card.blob)).then((im) => {
          if (F !== me || me.imgs.wall || me.imgs.card !== card) return;
          h.innerHTML = '<span style="display:inline-block;width:84px;height:24px;vertical-align:middle;margin-right:8px;border:1px solid #3a525d"></span>未設定なので、カードから拾ったこの色を背景にします。';
          h.firstChild.style.background = colorsOf(pickHues(im)).bg;
        }).catch(() => {});
      },
      save: async () => {
        const name = val('name'), me = F;
        if (!name) return 'アーティスト名を入れてください';
        if (me.bad) return '立ち絵が全部消えています。強さを下げてください';
        const fig = me.imgs.fig, rec = {
          ...(a || { id: newId('ar'), createdAt: Date.now() }), name, bio: val('bio'), nameBr: br,
          ...imgPart('cover', me.imgs.card), wallImg: me.imgs.wall ? me.imgs.wall.blob : null,
          figImg: fig ? fig.blob : null, figW: fig ? me.figW || a.figW : 0, figH: fig ? me.figH || a.figH : 0,
        };
        await dbPut(STORE_ARTISTS, rec);
        look.delete(rec.id);
        await loadArtists(rec.id);
        return '';
      },
      del: a && (async () => {
        const als = await dbGetAllByIndex(STORE_ALBUMS, 'artistId', a.id);
        const trs = (await Promise.all(als.map((al) => dbGetAllByIndex(STORE_TRACKS, 'albumId', al.id)))).flat();
        ask(`アーティスト「${a.name}」を削除します。${als.length ? `アルバム${als.length}枚・楽曲${trs.length}曲もすべて削除され、` : ''}元に戻せません。よろしいですか？`, '削除する', async () => {
          await dbWrite((s) => { trs.forEach((t) => s(STORE_TRACKS).delete(t.id)); als.forEach((al) => s(STORE_ALBUMS).delete(al.id)); s(STORE_ARTISTS).delete(a.id); });
          closeForm(true);
          toast('アーティストを削除しました');
          await loadArtists();
        });
      }),
    });
  }

  /* ---- アルバム ---- */
  function formAlbum(al) {
    const owner = artist;
    form(al ? 'アルバムを編集' : 'アルバムを追加', [
      { id: 'title', label: 'アルバム名', req: 1, max: 100, val: al && al.title, wide: 1 },
      { id: 'cover', pic: 1, frame: 1, max: 1200, ratio: 1, label: 'ジャケット画像（1:1）', val: al && al.coverImg, thumb: al && al.coverThumb, help: '曲に画像がないときは、この画像を曲の一覧にも出します。' },
      { id: 'memo', label: '概要・メモ', area: 1, h: 140, val: al && al.memo, help: 'リールと曲の一覧の間に出ます。' },
    ], {
      save: async () => {
        const title = val('title');
        if (!title) return 'アルバム名を入れてください';
        const rec = { ...(al || { id: newId('al'), artistId: owner.id, createdAt: Date.now() }), title, memo: val('memo'), ...imgPart('cover', F.imgs.cover) };
        await dbPut(STORE_ALBUMS, rec);
        look.delete(rec.id);
        await loadAlbums(rec.id);
        return '';
      },
      del: al && (() => {
        const trs = tracksOf.get(al.id) || [];
        ask(`アルバム「${al.title}」を削除します。${trs.length ? `収録曲${trs.length}曲もすべて削除され、` : ''}元に戻せません。よろしいですか？`, '削除する', async () => {
          await dbWrite((s) => { trs.forEach((t) => s(STORE_TRACKS).delete(t.id)); s(STORE_ALBUMS).delete(al.id); });
          closeForm(true);
          toast('アルバムを削除しました');
          await loadAlbums();
          recheckPlay();
        });
      }),
    });
  }

  /* ---- 楽曲 ---- */
  function linkHelp(v) {
    const L = linkKind(v);
    if (L.kind === 'none') return ['', 'あとから編集で追加できます。空のままでも登録できます。'];
    if (L.kind === 'suno') return ['ok', '✓ Suno の曲として再生します'];
    if (L.kind === 'link') return ['ng', L.short ? 'Suno の短縮リンクです。ここでは再生できないので、一度ブラウザで開いて、そのアドレス（https://suno.com/song/…）を貼り直してください。' : 'Suno の曲のページではないようです。曲のページのアドレス（https://suno.com/song/…）を貼ってください。'];
    if (L.kind === 'file') return L.sure ? ['ok', '✓ 音声ファイルとして再生します'] : ['', '音声ファイルのリンクとして再生を試します。Suno 以外の曲のページは再生できません。'];
    return ['ng', 'リンクは https:// から始めてください'];
  }
  function formTrack(t) {
    const al = curAlbum();
    if (!al) return;
    const list = tracksOf.get(al.id) || [], last = list[list.length - 1];
    form(t ? '楽曲を編集' : `楽曲を追加（${list.length + 1}曲目）`, [
      { id: 'url', label: 'Suno のリンク', max: 2000, url: 1, val: t && t.audioUrl, wide: 1, ph: 'https://suno.com/song/…', on: (v, h) => { const k = linkHelp(v); h.className = 'hp ' + k[0]; h.textContent = k[1]; } },
      { id: 'title', label: '曲名', req: 1, max: 100, val: t && t.title, wide: 1 },
      { id: 'w', label: '作詞', max: 100, val: t ? t.lyricist : last && last.lyricist, help: !t && last && (last.lyricist || last.composer) ? '前の曲と同じ名前を入れてあります。' : '' },
      { id: 'c', label: '作曲', max: 100, val: t ? t.composer : last && last.composer },
      { id: 'lyrics', label: '歌詞', area: 1, h: 130, val: t && t.lyrics, wide: 1, on: (v, h) => { const l = leadOf(v, ''); h.textContent = l ? '一覧に出る歌いだし：' + l : '[Verse] などの行は飛ばして、最初の一行を一覧に出します。'; } },
      { id: 'desc', label: '概要', area: 1, h: 130, val: t && t.description, help: '歌詞がないときは、一覧にこの文を出します。' },
      { id: 'cover', pic: 1, frame: 1, max: 800, ratio: 1, label: '曲の画像（なくてもよい）', val: t && t.coverImg, thumb: t && t.coverThumb, help: 'なければアルバムのジャケットを出します。' },
    ], {
      more: !t && (() => formTrack(null)),
      save: async () => {
        const title = val('title'), url = val('url');
        if (linkKind(url).kind === 'bad') return 'リンクは https:// から始めてください';
        if (!title) return '曲名を入れてください';
        const order = list.reduce((m, x) => Math.max(m, x.order ?? 0), -1) + 1; // 途中を消していても、必ず最後に付く
        const rec = {
          ...(t || { id: newId('tr'), albumId: al.id, audioType: 'url', order, createdAt: Date.now() }),
          title, audioUrl: url || null, lyricist: val('w'), composer: val('c'), lyrics: val('lyrics'), description: val('desc'), ...imgPart('cover', F.imgs.cover),
        };
        await dbPut(STORE_TRACKS, rec);
        await loadAlbums(al.id);
        recheckPlay(t);
        return '';
      },
      del: t && (() => ask(`楽曲「${t.title}」を削除します。元に戻せません。よろしいですか？`, '削除する', async () => {
        await dbWrite((s) => { s(STORE_TRACKS).delete(t.id); });
        closeForm(true);
        toast('楽曲を削除しました');
        await loadAlbums(al.id);
        recheckPlay();
      })),
    });
  }
  $('aAdd').onclick = () => formArtist(null);
  $('aEd').onclick = () => { const a = curArtist(); if (a) formArtist(a); };
  $('lAdd').onclick = () => { if (!memoDirty()) formAlbum(null); };
  $('lEd').onclick = () => { const al = curAlbum(); if (al && !memoDirty()) formAlbum(al); };
  $('bioBtn').onclick = () => { $('info').classList.toggle('open'); fitInfo(); };
  document.querySelectorAll('[data-go]').forEach((b) => { b.innerHTML = Number(b.dataset.go) < 0 ? I.left : I.right; b.onclick = () => turn('h', Number(b.dataset.go)); });

  /* ===================== 回す操作（ホイール・払う・矢印キー） ===================== */
  [['v', $('L1'), 'clientY', 'clientX'], ['h', $('head'), 'clientX', 'clientY']].forEach(([k, area, ax, other]) => {
    const r = R[k], bio = (e) => e.target.closest && e.target.closest('#info.open #iBio');
    let lock = 0, from = null;
    area.addEventListener('wheel', (e) => {
      if (bio(e)) return;
      e.preventDefault();
      const n = Date.now(), d = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
      if (n - lock < 220 || !d) return; // トラックパッドの連続した入力で回りすぎないように
      lock = n;
      turn(k, d > 0 ? 1 : -1);
    }, { passive: false });
    area.addEventListener('pointerdown', (e) => { from = e.isPrimary && !bio(e) ? { a: e[ax], b: e[other], id: e.pointerId } : null; r.drag = false; });
    window.addEventListener('pointerup', (e) => {
      if (!from || e.pointerId !== from.id) return;
      const d = e[ax] - from.a, o = e[other] - from.b;
      from = null;
      if (Math.abs(d) < 35 || Math.abs(d) < Math.abs(o)) return; // 斜めの誤操作は無視
      r.drag = true; // 指を離した位置のカードを、押したことにしない
      setTimeout(() => { r.drag = false; }, 50);
      turn(k, d < 0 ? 1 : -1);
    });
    window.addEventListener('pointercancel', () => { from = null; });
  });
  const anyOverlay = () => document.querySelector('.modal-overlay.is-open, .confirm-overlay.is-open, .sideops-frame-overlay.is-open');
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('dupOverlay').classList.contains('is-open')) closeDup(true);
      else if ($('confirmOverlay').classList.contains('is-open')) closeConfirm();
      else if (F) closeForm();
      else if (level === 2) leave();
      return;
    }
    if (anyOverlay() || /^(INPUT|TEXTAREA|SELECT|AUDIO)$/.test(e.target.tagName || '')) return;
    const d = level === 1 ? { ArrowUp: -1, ArrowLeft: -1, ArrowDown: 1, ArrowRight: 1 }[e.key] : { ArrowLeft: -1, ArrowRight: 1 }[e.key];
    if (d) { e.preventDefault(); turn(level === 1 ? 'v' : 'h', d); }
  });

  /* ===================== 画面の大きさ ===================== */
  function resize() {
    if (!st.clientWidth) return;
    st.classList.toggle('ph', st.clientWidth < 640);
    if (level === 1) { still('v'); fitInfo(); } else still('h');
  }
  new ResizeObserver(resize).observe(st);
  // 書体は使う文字の分だけ後から届く。届くたびに、名前の大きさを合わせ直す
  if (document.fonts && document.fonts.addEventListener) document.fonts.addEventListener('loadingdone', () => { if (level === 1) fitInfo(); });

  /* ===================== 同じアーティストをまとめる（2026-10-08） =====================
     PCとスマホで同じアーティストを別々に登録してから同期すると、IDが違うので両方残り、2人ずつになる
     （同期は「IDが違えば別のもの」として合流する）。開いたときに見つけたら、まとめるかを聞く。
     同じとみなすもの（大文字小文字・全角半角・空白の違いは無視）：
       ・アーティスト：名前が同じ
       ・アルバム：同じアーティスト（まとめた後）で、題名が同じ
       ・楽曲：同じアルバム（まとめた後）で、題名と音源のURLが同じ
     残すのは、作った日時がいちばん古いもの（同じならIDの小さいもの）。どの端末でまとめても同じものが残る。
     消す方にしかない情報は残す方へ移す：アルバム・楽曲は付け替える、画像は残す方になければ引き継ぐ、
     概要・歌詞・説明は、違えば両方をつなげて残す。全部を1つのトランザクションで書く（途中で失敗したら何も変えない） */
  const DUP_LATER_KEY = 'sideops_discotica_dup_later';
  const normName = (s) => String(s || '').normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  function mergeText(a, b) {
    a = String(a || '').trim(); b = String(b || '').trim();
    if (!b || a.includes(b)) return a;
    if (!a || b.includes(a)) return b;
    return a + '\n\n' + b;
  }
  // 残す方に画像がなければ、消す方の画像を引き継ぐ（いっしょに持つ値も）
  function takeImg(keep, x, img, ...withIt) {
    if (keep[img] || !x[img]) return;
    keep[img] = x[img];
    withIt.forEach((k) => { if (x[k]) keep[k] = x[k]; });
  }
  function groupBy(list, keyFn) {
    const m = new Map();
    list.forEach((x) => { const k = keyFn(x); if (!m.has(k)) m.set(k, []); m.get(k).push(x); });
    return [...m.values()].filter((g) => g.length > 1).map((g) => g.sort(byAge));
  }
  async function planDedupe() {
    const [arts, albs, trks] = await Promise.all([dbGetAll(STORE_ARTISTS), dbGetAll(STORE_ALBUMS), dbGetAll(STORE_TRACKS)]);
    const put = { [STORE_ARTISTS]: new Map(), [STORE_ALBUMS]: new Map(), [STORE_TRACKS]: new Map() };
    const del = { [STORE_ARTISTS]: [], [STORE_ALBUMS]: [], [STORE_TRACKS]: [] };
    const names = [];
    // ① アーティスト
    const artistMap = new Map();
    groupBy(arts.filter((a) => normName(a.name)), (a) => normName(a.name)).forEach((g) => {
      const keep = { ...g[0] };
      g.slice(1).forEach((x) => {
        keep.bio = mergeText(keep.bio, x.bio);
        takeImg(keep, x, 'coverImg', 'coverThumb');
        takeImg(keep, x, 'figImg', 'figW', 'figH');
        takeImg(keep, x, 'wallImg');
        artistMap.set(x.id, keep.id);
        del[STORE_ARTISTS].push(x.id);
      });
      put[STORE_ARTISTS].set(keep.id, keep);
      names.push(`${keep.name}（${g.length}人）`);
    });
    // ② アルバム：まとめたアーティストへ付け替えてから、同じ題名をまとめる
    const albums = albs.map((al) => {
      if (!artistMap.has(al.artistId)) return al;
      const moved = { ...al, artistId: artistMap.get(al.artistId) };
      put[STORE_ALBUMS].set(moved.id, moved);
      return moved;
    });
    const albumMap = new Map();
    groupBy(albums.filter((al) => normName(al.title)), (al) => al.artistId + '|' + normName(al.title)).forEach((g) => {
      const keep = { ...g[0] };
      g.slice(1).forEach((x) => {
        const memo = mergeText(keep.memo, x.memo);
        if (memo) keep.memo = memo;
        takeImg(keep, x, 'coverImg', 'coverThumb');
        albumMap.set(x.id, keep.id);
        del[STORE_ALBUMS].push(x.id);
        put[STORE_ALBUMS].delete(x.id);
      });
      put[STORE_ALBUMS].set(keep.id, keep);
    });
    // ③ 楽曲：まとめたアルバムへ付け替え、同じ題名・同じ音源をまとめてから、移した曲を残すアルバムの後ろへ並べる
    const movedIds = new Set();
    const tracks = trks.map((t) => {
      if (!albumMap.has(t.albumId)) return t;
      movedIds.add(t.id);
      return { ...t, albumId: albumMap.get(t.albumId) };
    });
    const byId = new Map(tracks.map((t) => [t.id, t]));
    const gone = new Set();
    groupBy(tracks.filter((t) => normName(t.title)), (t) => t.albumId + '|' + normName(t.title) + '|' + String(t.audioUrl || '').trim()).forEach((g) => {
      const keep = { ...g[0] };
      g.slice(1).forEach((x) => {
        keep.lyrics = mergeText(keep.lyrics, x.lyrics);
        keep.description = mergeText(keep.description, x.description);
        ['lyricist', 'composer'].forEach((k) => { if (!keep[k] && x[k]) keep[k] = x[k]; });
        takeImg(keep, x, 'coverImg', 'coverThumb');
        del[STORE_TRACKS].push(x.id);
        gone.add(x.id);
      });
      byId.set(keep.id, keep);
      put[STORE_TRACKS].set(keep.id, keep);
    });
    const nextOrder = new Map();
    byId.forEach((t) => { if (!movedIds.has(t.id) && !gone.has(t.id)) nextOrder.set(t.albumId, Math.max(nextOrder.get(t.albumId) ?? -1, t.order ?? 0)); });
    Array.from(byId.values()).filter((t) => movedIds.has(t.id) && !gone.has(t.id))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0) || byAge(a, b))
      .forEach((t) => {
        const order = (nextOrder.get(t.albumId) ?? -1) + 1;
        nextOrder.set(t.albumId, order);
        put[STORE_TRACKS].set(t.id, { ...(put[STORE_TRACKS].get(t.id) || t), order });
      });
    const count = del[STORE_ARTISTS].length + del[STORE_ALBUMS].length + del[STORE_TRACKS].length;
    return { put, del, names, count, albums: del[STORE_ALBUMS].length, tracks: del[STORE_TRACKS].length };
  }
  const applyDedupe = (plan) => dbWrite((s) => ALL_STORES.forEach((n) => { plan.put[n].forEach((v) => s(n).put(v)); plan.del[n].forEach((id) => s(n).delete(id)); }));
  const dupOverlay = document.getElementById('dupOverlay');
  let dupPlan = null;
  async function maybeAskDedupe() {
    let plan;
    try { plan = await planDedupe(); } catch (err) { console.error('重複の確認に失敗しました', err); return; }
    if (!plan.count) return;
    // 「あとで」を押した同じ組み合わせは、この画面を開いている間は聞き直さない
    const sig = plan.names.join('|') + '|' + plan.count;
    try { if (sessionStorage.getItem(DUP_LATER_KEY) === sig) return; } catch (e) { /* 使えなければ毎回聞く */ }
    dupPlan = { plan, sig };
    const extra = [plan.albums ? `アルバム${plan.albums}枚` : '', plan.tracks ? `楽曲${plan.tracks}曲` : ''].filter(Boolean).join('・');
    document.getElementById('dupMsg').textContent =
      (plan.names.length ? `同じ名前のアーティストがいます：${plan.names.slice(0, 6).join('、')}${plan.names.length > 6 ? ' ほか' : ''}。` : '')
      + (extra ? `同じアルバム・楽曲もあります（${extra}）。` : '')
      + '\n別々の端末で登録したものが、同期で合流したためです。1つにまとめますか？\n（アルバム・楽曲は残す方へ移します。概要・歌詞が違うときは両方を残します）';
    dupOverlay.classList.add('is-open');
  }
  function closeDup(later) {
    dupOverlay.classList.remove('is-open');
    if (later && dupPlan) { try { sessionStorage.setItem(DUP_LATER_KEY, dupPlan.sig); } catch (e) { /* 何もしない */ } }
    dupPlan = null;
  }
  document.getElementById('dupLaterBtn').addEventListener('click', () => closeDup(true));
  dupOverlay.addEventListener('click', (e) => { if (e.target === dupOverlay) closeDup(true); });
  document.getElementById('dupMergeBtn').addEventListener('click', async () => {
    if (!dupPlan) return;
    const { plan } = dupPlan;
    closeDup(false);
    try {
      await applyDedupe(plan);
      toast('まとめました');
    } catch (err) {
      console.error(err);
      toast('まとめられませんでした（何も変えていません）');
    }
    await loadArtists();
  });

  /* ===================== はじまり ===================== */
  resize();
  buildReel('v');
  buildReel('h');
  openDb().then(async (d) => {
    db = d;
    await loadArtists();
    maybeAskDedupe();
  }).catch((err) => {
    console.error('IndexedDBの初期化に失敗しました', err);
    $('L1').innerHTML = '<div class="none">保存機能を利用できません。<br>プライベートブラウズなど、IndexedDB が使えない状態では登録できません。<br>（ファイルを直接開かず、http:// で開いてください）</div>';
  });
})();
