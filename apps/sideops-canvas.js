/* =====================================================================
   SIDE-OPS：画像に重ねて描く部品（2027-01-02）
   PASTEUP（画像編集）から、計算の中身を変えずに切り出したもの。PASTEUP が使い、COMICWORKS（漫画制作）でも使う。
   画面（HTML）・保存（IndexedDB）には触らない。直したら、使っているアプリの両方で見え方を確かめる。

   入っているもの：
     ・文字（横書き・縦書き・ルビ・縦中横・一部の色）と枠（吹き出し18種・台紙・しっぽ）
     ・重ねた画像（縁取り・色・影・ふちをなめらかに・フィルター・網点）・消しゴムとペンの跡
     ・モザイクと効果（ぼかし・すりガラス・湯気・光の帯）・効果線（集中線・スピード線・ベタフラ）
     ・漫画のコマ（コマ割りを作る・分ける・中の画像・コマで切り抜く）
     ・書体の読み込み・画像ファイルの読み込み・見本の画像・署名・ページ番号

   使い方：
     const C = SideOpsCanvas.create({ loadFont: async (id) => ({ blob }) }); // 取り込んだ書体のファイルを返す関数（なくてもよい）
     C.imgCache.set(画像のid, { img, url });                 // 描く前に、使う画像を入れておく
     await C.ensureFonts(layers);                            // 書体を待つ
     C.drawScene(ctx, { baseId, W, H, layers, baseFx, pageFx, baseMarks }); // ctx は「下の画像のピクセル」の座標にしておく
   レイヤーの形は docs/apps/claude_アプリ_PASTEUP_仕様書.md の「データ」。保存したものは必ず normLayer を通してから描く。
   レイヤーの項目・書体や枠のキーの意味は変えない（保存した作品と、同期しているテンプレートがずれる）
   ===================================================================== */
(function () {
'use strict';
function create(opt) {
  opt = opt || {};
  // 誤作動防止の上限
  const MAX_FILE = 30 * 1024 * 1024;     // 1ファイル30MBまで
  const MAX_PIXELS = 4096 * 4096;        // これより大きい画像は縮めて取り込む（スマホのキャンバスの上限対策）
  const MAX_SIDE = 8192;
  const MAX_TEXT = 2000;
  const MAX_NAME = 60;

  const FONTS = [
    { key: 'sans', label: 'ゴシック', css: '"Hiragino Kaku Gothic ProN","Yu Gothic","Meiryo","Noto Sans JP","Noto Sans CJK JP",sans-serif', web: null },
    { key: 'serif', label: '明朝', css: '"Noto Serif JP","Hiragino Mincho ProN","Yu Mincho",serif', web: 'Noto Serif JP' },
    { key: 'maru', label: '丸ゴシック', css: '"M PLUS Rounded 1c","Hiragino Maru Gothic ProN",sans-serif', web: 'M PLUS Rounded 1c' },
    { key: 'pop', label: '極太', css: '"Dela Gothic One","Hiragino Kaku Gothic ProN",sans-serif', web: 'Dela Gothic One' },
    { key: 'hand', label: '手書き風', css: '"Yomogi",cursive', web: 'Yomogi' },
    { key: 'brush', label: '筆', css: '"Yuji Syuku",serif', web: 'Yuji Syuku' },
  ];
  const FONT_BY = new Map(FONTS.map((f) => [f.key, f]));
  const FRAMES = [
    { key: 'none', label: 'なし（文字だけ）' },
    { key: 'round', label: '吹き出し（角丸）' },
    { key: 'oval', label: '吹き出し（だ円）' },
    { key: 'think', label: '考え事（もくもく）' },
    { key: 'shout', label: '叫び（トゲトゲ）' },
    { key: 'burst', label: '爆発（ギザギザ）' },
    { key: 'wave', label: 'ふるえ（弱気・寒い）' },
    { key: 'flash', label: 'ウニフラ（心の声）' },
    { key: 'plateRound', label: '台紙（角丸）' },
    { key: 'plate', label: '四角（台紙・ナレーション）' },
  ];
  const FRAME_KEYS = new Set(FRAMES.map((f) => f.key));
  const NO_TAIL = new Set(['none', 'flash']); // しっぽを付けない形
  const LINE_STYLES = [
    { key: 'solid', label: '実線' },
    { key: 'rough', label: '手書き風（ゆれる線）' },
    { key: 'dash', label: '点線（ひそひそ声）' },
  ];
  const LINE_KEYS = new Set(LINE_STYLES.map((f) => f.key));

  // 文字の見た目の既定値（大きさなどは px。baseRef＝短い辺 1000px の画像のときの値）
  const ST_DEFAULT = {
    font: 'sans', size: 48, color: '#111111', bold: true, lh: 1.3, ls: 0, align: 'center', vertical: false,
    strokeW: 0, strokeC: '#ffffff', shadow: false,
    frame: 'round', fill: '#ffffff', fillA: 1, line: '#111111', lineW: 4, pad: 26, tail: true, lineStyle: 'solid',
  };
  // ひな形（短い辺 1000px の画像を基準にした値。使うときに画像の大きさに合わせる）
  const BUILTIN = [
    { name: '吹き出し（角丸）', st: {} },
    { name: '吹き出し（だ円）', st: { frame: 'oval', pad: 18 } },
    { name: '縦書きの吹き出し', st: { frame: 'oval', vertical: true, pad: 16, font: 'serif' } },
    { name: '考え事（もくもく）', st: { frame: 'think', pad: 18, font: 'maru' } },
    { name: '叫び（トゲトゲ）', st: { frame: 'shout', font: 'pop', bold: false, size: 56, pad: 22, lineW: 5 } },
    { name: '手書きの吹き出し', st: { frame: 'oval', lineStyle: 'rough', font: 'hand', bold: false, pad: 18, lineW: 3.5 } },
    { name: '手書きの四角', st: { frame: 'plate', lineStyle: 'rough', font: 'hand', bold: false, pad: 22, lineW: 3.5 } },
    { name: '手書きのもくもく', st: { frame: 'think', lineStyle: 'rough', font: 'hand', bold: false, pad: 16, lineW: 3 } },
    { name: '爆発（ギザギザ）', st: { frame: 'burst', font: 'pop', bold: false, size: 54, pad: 20, lineW: 5 } },
    { name: 'ふるえ（弱気）', st: { frame: 'wave', font: 'maru', pad: 18, lineW: 3 } },
    { name: 'ひそひそ（点線）', st: { frame: 'oval', lineStyle: 'dash', size: 40, pad: 18, lineW: 3 } },
    { name: 'ウニフラ（心の声）', st: { frame: 'flash', tail: false, pad: 22, size: 42, lineW: 3 } },
    { name: 'ナレーション（四角・縦）', st: { frame: 'plate', tail: false, vertical: true, font: 'serif', bold: false, size: 40, pad: 18, lineW: 3 } },
    { name: '台紙（白・角丸）', st: { frame: 'plateRound', tail: false, lineW: 0, fillA: 0.88, pad: 22 } },
    { name: '台紙（黒・白文字）', st: { frame: 'plate', tail: false, lineW: 0, fill: '#000000', fillA: 0.65, color: '#ffffff', pad: 20, size: 40 } },
    { name: '付せん（手書き風）', st: { frame: 'plate', tail: false, lineW: 0, fill: '#fff3a0', color: '#333333', font: 'hand', bold: false, shadow: true, pad: 28, size: 42, align: 'left' } },
    { name: '字幕（白・黒い縁）', st: { frame: 'none', color: '#ffffff', strokeW: 6, strokeC: '#000000', size: 44 } },
    { name: '見出し（極太・影）', st: { frame: 'none', font: 'pop', bold: false, color: '#ffd400', strokeW: 6, strokeC: '#111111', shadow: true, size: 72 } },
  ];

  /* ===================== 小道具 ===================== */
  function esc(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }
  function genId() { return 'id_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 9); }
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  function num(v, def, a, b) { const n = Number(v); return isFinite(n) ? clamp(n, a, b) : def; }
  function isColor(s) { return typeof s === 'string' && /^#[0-9a-fA-F]{6}$/.test(s); }
  function cleanName(s) { return String(s || '').replace(/[\r\n\t]+/g, ' ').trim().slice(0, MAX_NAME); }
  function baseName(fileName) { return cleanName(String(fileName || '').replace(/\.[^.]+$/, '')) || '無題'; }
  function fmtBytes(n) {
    if (!isFinite(n)) return '?';
    if (n < 1024) return n + ' B';
    if (n < 1024 * 1024) return (n / 1024).toFixed(0) + ' KB';
    if (n < 1024 * 1024 * 1024) return (n / 1024 / 1024).toFixed(1) + ' MB';
    return (n / 1024 / 1024 / 1024).toFixed(2) + ' GB';
  }
  // 文字列から決まった乱数（トゲトゲの形を、開くたびに変えないため）
  function seeded(str) {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 16777619); }
    return function () {
      h += 0x6D2B79F5; let t = h;
      t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }
  // 名前で探すとき・名前を比べるとき（全角半角・ひらがな/カタカナ・空白をそろえる）
  function kanaKey(s) {
    return String(s || '').normalize('NFKC').replace(/\s+/g, '').replace(/[ぁ-ゖ]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0x60)).toLowerCase();
  }

  /* ===================== 画像の読み込み ===================== */
  const imgCache = new Map(); // blobId -> { img, url } | { missing: true }。描く前に、使う側が入れておく
  function loadImg(blob) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(blob);
      const im = new Image();
      im.onload = () => resolve({ img: im, url });
      im.onerror = () => { URL.revokeObjectURL(url); reject(new Error('decode')); };
      im.src = url;
    });
  }
  function canvasToBlob(cv, type, q) {
    return new Promise((resolve, reject) => cv.toBlob((b) => (b ? resolve(b) : reject(new Error('toBlob'))), type, q));
  }
  // 画像のファイルを確かめて読む（大きすぎる画像は縮める）。返り値：{ blob, type, w, h, name, img, url, note }。保存はしない
  async function readImageFile(file) {
    if (!file || !/^image\//.test(file.type || '') && !/\.(png|jpe?g|webp|gif|bmp|avif)$/i.test(file.name || '')) {
      throw new Error('画像のファイルではありません');
    }
    if (/svg/i.test(file.type || '') || /\.svg$/i.test(file.name || '')) throw new Error('SVG は使えません（PNG にしてから）');
    if (file.size > MAX_FILE) throw new Error(`ファイルが大きすぎます（${fmtBytes(file.size)}。30MBまで）`);
    let loaded;
    try { loaded = await loadImg(file); } catch (_) {
      throw new Error('この画像は読めませんでした（HEIC などは JPEG・PNG にしてから）');
    }
    let { img, url } = loaded;
    let w = img.naturalWidth, h = img.naturalHeight, blob = file, type = file.type || 'image/png', note = '';
    if (!w || !h) { URL.revokeObjectURL(url); throw new Error('画像の大きさがわかりませんでした'); }
    if (w * h > MAX_PIXELS || Math.max(w, h) > MAX_SIDE) {
      const s = Math.min(Math.sqrt(MAX_PIXELS / (w * h)), MAX_SIDE / Math.max(w, h));
      const nw = Math.max(1, Math.floor(w * s)), nh = Math.max(1, Math.floor(h * s));
      const cv = document.createElement('canvas'); cv.width = nw; cv.height = nh;
      const g = cv.getContext('2d'); g.imageSmoothingQuality = 'high';
      g.drawImage(img, 0, 0, nw, nh);
      const jpeg = /jpe?g/i.test(type);
      blob = await canvasToBlob(cv, jpeg ? 'image/jpeg' : 'image/png', 0.95);
      type = blob.type;
      URL.revokeObjectURL(url);
      ({ img, url } = await loadImg(blob));
      note = `大きい画像なので ${w}×${h} → ${nw}×${nh} に縮めて取り込みました`;
      w = nw; h = nh;
    } else if (/gif/i.test(type)) {
      note = 'GIF は最初の1枚だけを使います';
    }
    return { blob, type, w, h, name: cleanName(file.name) || '画像', img, url, note };
  }

  /* ===================== 文字の見た目（正規化） ===================== */
  function normSt(src) {
    const s = Object.assign({}, ST_DEFAULT, src || {});
    return {
      font: isFontKey(s.font) ? s.font : 'sans',
      size: num(s.size, 48, 4, 1500),
      color: isColor(s.color) ? s.color : '#111111',
      bold: !!s.bold,
      lh: num(s.lh, 1.3, 0.8, 2.5),
      ls: num(s.ls, 0, -0.2, 1),
      align: ['left', 'center', 'right'].includes(s.align) ? s.align : 'center',
      vertical: !!s.vertical,
      strokeW: num(s.strokeW, 0, 0, 200),
      strokeC: isColor(s.strokeC) ? s.strokeC : '#ffffff',
      shadow: !!s.shadow,
      frame: FRAME_KEYS.has(s.frame) ? s.frame : 'none',
      fill: isColor(s.fill) ? s.fill : '#ffffff',
      fillA: num(s.fillA, 1, 0, 1),
      line: isColor(s.line) ? s.line : '#111111',
      lineW: num(s.lineW, 4, 0, 200),
      pad: num(s.pad, 26, 0, 1000),
      tail: !!s.tail,
      lineStyle: LINE_KEYS.has(s.lineStyle) ? s.lineStyle : 'solid',
    };
  }
  // 書体のキー：用意した書体（sans など）・取り込んだファイル（u:id）・Google Fonts の名前（g:名前）
  // キーの意味は変えない（テンプレートに入って同期される）
  const RE_UFONT = /^u:id_[a-z0-9_]{1,40}$/;
  const RE_GFONT = /^g:[A-Za-z0-9][A-Za-z0-9 ]{0,59}$/;
  function isFontKey(k) { return typeof k === 'string' && (FONT_BY.has(k) || RE_UFONT.test(k) || RE_GFONT.test(k)); }
  // 画像のフィルター（明るさ％・コントラスト％・彩度％・色相°・モノクロ％・セピア％・ぼかし px）
  const FX_DEFS = [
    { k: 'b', label: '明るさ', min: 0, max: 200, def: 100 },
    { k: 'c', label: 'コントラスト', min: 0, max: 200, def: 100 },
    { k: 's', label: '彩度', min: 0, max: 300, def: 100 },
    { k: 'h', label: '色相', min: -180, max: 180, def: 0 },
    { k: 'g', label: 'モノクロ', min: 0, max: 100, def: 0 },
    { k: 'p', label: 'セピア', min: 0, max: 100, def: 0 },
    { k: 'bl', label: 'ぼかし', min: 0, max: 60, def: 0 },
    { k: 'tn', label: '網点', min: 0, max: 40, def: 0 }, // スクリーントーン：点の間隔（px）。0＝なし。白黒の点になる
  ];
  const FX_PRESETS = [
    { name: 'なし（元のまま）', fx: {} },
    { name: 'モノクロ', fx: { g: 100, c: 110 } },
    { name: 'セピア', fx: { p: 85, c: 95, b: 105 } },
    { name: 'あざやか', fx: { s: 160, c: 112 } },
    { name: 'やわらか', fx: { b: 110, c: 88, s: 90, bl: 1 } },
    { name: 'ひんやり', fx: { h: -18, s: 85, b: 104 } },
    { name: 'あたたか', fx: { p: 25, s: 120, b: 104 } },
    { name: 'レトロ', fx: { p: 45, c: 115, s: 75 } },
    { name: '暗く（夜）', fx: { b: 60, c: 115, s: 70, h: -10 } },
    { name: 'トーン（網点）', fx: { c: 105, tn: 6 } },
  ];
  function normFx(src) {
    const o = {};
    if (!src || typeof src !== 'object') return o;
    FX_DEFS.forEach((d) => {
      const v = Number(src[d.k]);
      if (isFinite(v) && v !== d.def) o[d.k] = clamp(v, d.min, d.max);
    });
    return o;
  }
  // canvas の filter の文字列。k＝いまの拡大率（ぼかしの px を合わせる）
  function fxString(fx, k) {
    if (!fx) return 'none';
    const a = [];
    if (fx.b !== undefined) a.push(`brightness(${fx.b}%)`);
    if (fx.c !== undefined) a.push(`contrast(${fx.c}%)`);
    if (fx.s !== undefined) a.push(`saturate(${fx.s}%)`);
    if (fx.h !== undefined) a.push(`hue-rotate(${fx.h}deg)`);
    if (fx.g !== undefined) a.push(`grayscale(${fx.g}%)`);
    if (fx.p !== undefined) a.push(`sepia(${fx.p}%)`);
    if (fx.bl !== undefined && fx.bl > 0) a.push(`blur(${(fx.bl * (k || 1)).toFixed(2)}px)`);
    return a.length ? a.join(' ') : 'none';
  }
  // 消しゴム・ペンの跡（なぞった線）。元の画像は書き換えず、線だけを持つ（↶ や「戻す」で元に戻せる）
  //   { m:'e'（消す＝透明に）|'r'（戻す）|'p'（色で塗る）, w：太さ（その相手の座標）, c：色（塗るとき）, p:[x0,y0,x1,y1,…] }
  const MAX_MARKS = 1500, MAX_MARK_PTS = 5000, MAX_MARK_TOTAL = 400000; // 線の本数・1本の点の数・相手ごとの数字の合計
  function normMarks(a) {
    if (!Array.isArray(a)) return [];
    const out = [];
    let total = 0;
    for (const s of a.slice(0, MAX_MARKS)) {
      if (!s || !Array.isArray(s.p)) continue;
      const m = s.m === 'r' ? 'r' : s.m === 'p' ? 'p' : 'e';
      const p = [];
      for (let i = 0; i + 1 < s.p.length && p.length < MAX_MARK_PTS * 2; i += 2) {
        const x = Number(s.p[i]), y = Number(s.p[i + 1]);
        if (isFinite(x) && isFinite(y) && Math.abs(x) < 1e6 && Math.abs(y) < 1e6) p.push(x, y);
      }
      if (!p.length) continue;
      total += p.length;
      if (total > MAX_MARK_TOTAL) break;
      const o = { m, w: num(s.w, 10, 0.3, 1e4), p };
      if (m === 'p') o.c = isColor(s.c) ? s.c : '#ffffff';
      out.push(o);
    }
    return out;
  }
  function markCount(marks) { return (marks || []).reduce((a, s) => a + s.p.length, 0); }
  function scaleMarks(marks, k) {
    (marks || []).forEach((s) => { s.w = clamp(s.w * k, 0.3, 1e4); for (let i = 0; i < s.p.length; i++) s.p[i] = Math.round(s.p[i] * k * 10) / 10; });
  }
  // canvas の filter が使えるか（使えない端末ではフィルター・ぼかしを別のやり方に）
  const MOSAIC_MODES = ['pixel', 'blur', 'fill', 'frost', 'steam', 'light'];
  const MAX_PANEL_PTS = 16;
  function normManga(m) {
    if (!m || typeof m !== 'object') return null;
    return { margin: num(m.margin, 60, 0, 4000), gutter: num(m.gutter, 20, 0, 2000), bw: num(m.bw, 6, 0, 500), bc: isColor(m.bc) ? m.bc : '#000000' };
  }
  const MAX_STROKES = 400, MAX_STROKE_PTS = 4000;
  function normStrokes(a) {
    if (!Array.isArray(a)) return [];
    const out = [];
    for (const st of a.slice(0, MAX_STROKES)) {
      if (!st || !Array.isArray(st.p)) continue;
      const p = st.p.slice(0, MAX_STROKE_PTS * 2).map(Number);
      if (p.length < 2 || p.length % 2 || !p.every(Number.isFinite)) continue;
      out.push({ w: num(st.w, 10, 0.3, 1e5), p });
    }
    return out;
  }
  const FILTER_OK = (() => {
    try { const g = document.createElement('canvas').getContext('2d'); if (typeof g.filter !== 'string') return false; g.filter = 'blur(2px)'; return g.filter === 'blur(2px)'; }
    catch (_) { return false; }
  })();
  // 大きさに関わる値を k 倍（画像の大きさに合わせる・ハンドルで拡大したとき）
  function scaleSt(st, k) {
    st.size = clamp(st.size * k, 4, 1500);
    st.strokeW = clamp(st.strokeW * k, 0, 200);
    st.lineW = clamp(st.lineW * k, 0, 200);
    st.pad = clamp(st.pad * k, 0, 1000);
  }
  // 貼った画像の飾り：tint＝1色に塗る色、ow・oc＝縁取りの太さ・色、sh＝影（shc 色・shd ずれ・shb ぼかし・sha 濃さ%）。
  // 太さなどはレイヤーの中身の座標（画像のピクセル）。何も付けていなければ null
  const LINE_MODES = ['focus', 'speed', 'beta'];
  function normDeco(d) {
    if (!d || typeof d !== 'object') return null;
    const o = {
      tint: isColor(d.tint) ? d.tint.toLowerCase() : null, ow: num(d.ow, 0, 0, 2000), oc: isColor(d.oc) ? d.oc.toLowerCase() : '#ffffff',
      sh: !!d.sh, shc: isColor(d.shc) ? d.shc.toLowerCase() : '#000000', shd: num(d.shd, 0, 0, 2000), shb: num(d.shb, 0, 0, 500), sha: num(d.sha, 60, 0, 100),
    };
    return o.tint || o.ow > 0 || o.sh ? o : null;
  }
  function normLayer(l) {
    if (!l || typeof l !== 'object') return null;
    const base = {
      id: typeof l.id === 'string' ? l.id : genId(),
      x: num(l.x, 0, -1e6, 1e6), y: num(l.y, 0, -1e6, 1e6),
      scale: num(l.scale, 1, 0.005, 200), rot: num(l.rot, 0, -180, 180),
      opacity: num(l.opacity, 1, 0, 1), hidden: !!l.hidden, locked: !!l.locked,
    };
    if (l.type === 'image') {
      if (typeof l.blobId !== 'string') return null;
      return Object.assign(base, { type: 'image', blobId: l.blobId, name: cleanName(l.name) || '画像', w0: num(l.w0, 100, 1, 1e5), h0: num(l.h0, 100, 1, 1e5), flipX: !!l.flipX, flipY: !!l.flipY, aa: Math.round(num(l.aa, 0, 0, 3)), fx: normFx(l.fx), marks: normMarks(l.marks), deco: normDeco(l.deco), clip: typeof l.clip === 'string' ? l.clip : null });
    }
    if (l.type === 'panel') { // 漫画のコマ：pts は中心からの角の位置。img は中に入れた画像（位置・大きさはコマの座標）
      const pts = (Array.isArray(l.pts) ? l.pts : []).slice(0, MAX_PANEL_PTS)
        .filter((p) => Array.isArray(p) && Number.isFinite(+p[0]) && Number.isFinite(+p[1])).map((p) => [num(p[0], 0, -1e6, 1e6), num(p[1], 0, -1e6, 1e6)]);
      if (pts.length < 3) return null;
      const m = l.img && typeof l.img === 'object' && typeof l.img.blobId === 'string' ? l.img : null;
      const img = m ? { blobId: m.blobId, name: cleanName(m.name) || '画像', w0: num(m.w0, 100, 1, 1e5), h0: num(m.h0, 100, 1, 1e5),
        ox: num(m.ox, 0, -1e6, 1e6), oy: num(m.oy, 0, -1e6, 1e6), s: num(m.s, 1, 0.001, 1000), r: num(m.r, 0, -180, 180) } : null;
      return Object.assign(base, { type: 'panel', pts, bw: num(l.bw, 6, 0, 500), bc: isColor(l.bc) ? l.bc : '#000000',
        fill: l.fill === 'none' ? 'none' : isColor(l.fill) ? l.fill : '#ffffff', img, fx: normFx(l.fx), // fx：中の画像にかけるフィルター
        note: typeof l.note === 'string' ? l.note.slice(0, 300) : '' }); // note：ネームから作ったときの絵の内容（画像がないとき編集の画面だけに出す）
    }
    if (l.type === 'lines') { // 効果線（集中線・スピード線・ベタフラッシュ）。幅 w・高さ h の範囲の中だけに描く。太さはページのピクセル
      return Object.assign(base, {
        type: 'lines', scale: 1, w: num(l.w, 400, 4, 1e5), h: num(l.h, 300, 4, 1e5),
        mode: LINE_MODES.includes(l.mode) ? l.mode : 'focus',
        count: Math.round(num(l.count, 140, 4, 600)), thick: num(l.thick, 6, 0.3, 200), inner: num(l.inner, 45, 0, 95),
        jitter: num(l.jitter, 50, 0, 100), cx: num(l.cx, 0, -50, 50), cy: num(l.cy, 0, -50, 50),
        color: isColor(l.color) ? l.color : '#000000', color2: isColor(l.color2) ? l.color2 : '#ffffff', seed: Math.round(num(l.seed, 1, 1, 1e9)),
        clip: typeof l.clip === 'string' ? l.clip : null,
      });
    }
    if (l.type === 'mosaic') { // モザイク・ぼかし・塗りつぶし（下にあるものすべてにかかる）
      return Object.assign(base, {
        type: 'mosaic', scale: 1,
        w: num(l.w, 100, 4, 1e5), h: num(l.h, 100, 4, 1e5),
        shape: ['ellipse', 'brush'].includes(l.shape) ? l.shape : 'rect',
        // なぞった形：strokes は「なぞったときの座標」（中心が原点）。今の幅・高さ（w・h）と、そのときの幅・高さ（bw・bh）の比で伸び縮みする
        strokes: normStrokes(l.strokes), bw: num(l.bw, num(l.w, 100, 4, 1e5), 0.5, 1e6), bh: num(l.bh, num(l.h, 100, 4, 1e5), 0.5, 1e6),
        mode: MOSAIC_MODES.includes(l.mode) ? l.mode : 'pixel',
        block: num(l.block, 12, 2, 400), blur: num(l.blur, 12, 1, 200),
        color: isColor(l.color) ? l.color : '#000000',
        // すりガラス：白さ・ざらつき（%）／湯気：濃さ（%）と形の種／光の帯：芯の太さ（%）と光の色
        haze: num(l.haze, 35, 0, 90), grain: num(l.grain, 40, 0, 100),
        dens: num(l.dens, 70, 10, 100), seed: Math.round(num(l.seed, 1, 1, 1e9)),
        core: num(l.core, 40, 5, 100), glow: isColor(l.glow) ? l.glow : '#cfe6ff',
      });
    }
    if (l.type === 'text') {
      const nt = (t) => (t && typeof t === 'object' ? { x: num(t.x, 0, -1e6, 1e6), y: num(t.y, 0, -1e6, 1e6), b: num(t.b, 0, -100, 100) } : null);
      // tail：しっぽの先（b＝曲がり -100〜100。2026-12-02）、tail2：2つ目のしっぽ（2人で同時に話す。なければ null）
      return Object.assign(base, { type: 'text', text: String(l.text || '').slice(0, MAX_TEXT), st: normSt(l.st), tail: nt(l.tail), tail2: nt(l.tail2), marks: normMarks(l.marks) });
    }
    return null;
  }

  /* =====================================================================
     文字の組み方（横書き・縦書き）
  ===================================================================== */
  const mcv = document.createElement('canvas');
  const mctx = mcv.getContext('2d');
  const userFonts = []; // 取り込んだ書体（setUserFonts で渡す。使う側が同じ配列を持つので、入れ替えず中身を替える） { id, kind:'file'|'google', name, size }
  function cssQuote(s) { return '"' + String(s).replace(/["\\]/g, '') + '"'; }
  function fontInfo(key) {
    const b = FONT_BY.get(key);
    if (b) return { label: b.label, css: b.css, known: true };
    if (RE_UFONT.test(key || '')) {
      const id = key.slice(2), u = userFonts.find((f) => f.kind === 'file' && f.id === id);
      return { label: u ? u.name : '（この端末にない書体）', css: `${cssQuote('PUF_' + id)},${FONTS[0].css}`, known: !!u };
    }
    if (RE_GFONT.test(key || '')) {
      const name = key.slice(2);
      return { label: name + '（Google）', css: `${cssQuote(name)},${FONTS[0].css}`, known: true };
    }
    return { label: FONTS[0].label, css: FONTS[0].css, known: true };
  }
  function fontCss(st, size) {
    return `${st.bold ? 800 : 400} ${size || st.size}px ${fontInfo(st.font).css}`;
  }
  // 縦書きで横に寝かせる字・右上に寄せる字・少し寄せる小さい字
  const V_ROT = new Set([...'ー－―—‐-~～〜…‥「」『』（）()【】〔〕［］[]｛｝{}〈〉《》<>＜＞＝=：:；;→←↑↓']);
  const V_PUNCT = new Set([...'、。，．,.']);
  const V_SMALL = new Set([...'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ']);
  /* 文字の書き方（2026-12-02）：
     ・文字の一部の色：<#ff0000>赤い字</>（<#f00> も可。</> で元の色に戻す）
     ・ルビ：｜漢字《かんじ》（｜は半角の | でも可）。漢字だけなら 漢字《かんじ》 でもよい（なろう・カクヨムと同じ書き方）
     ・縦中横：縦書きのとき、半角の数字2〜3桁と !? !! ?? ?!（全角も）を1マスに横に並べる（自動）
     1行は「マス」の並び：{ t:文字, c:色|null, ruby:{ text, n:何マスにかかるか }（最初のマスだけ）, g:ルビの組, tcy:縦中横 } */
  const RICH_RE = /<#([0-9a-fA-F]{6}|[0-9a-fA-F]{3})>|<\/>|[｜|]([^｜|《》\n]{1,20})《([^《》\n]{1,30})》|([\u4E00-\u9FFF々〆ヵヶ]{1,20})《([^《》\n]{1,30})》/g;
  function stripRich(t) {
    return String(t || '').replace(/<#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})>|<\/>/g, '').replace(/[｜|]([^｜|《》\n]{1,20})《[^《》\n]{1,30}》/g, '$1').replace(/([\u4E00-\u9FFF々〆ヵヶ]{1,20})《[^《》\n]{1,30}》/g, '$1');
  }
  function parseRich(text, vertical) {
    const lines = [[]]; let color = null, g = 0, m, last = 0;
    const push = (str, gid) => { for (const ch of str) { if (ch === '\n') { lines.push([]); continue; } lines[lines.length - 1].push({ t: ch, c: color, g: gid || 0 }); } };
    RICH_RE.lastIndex = 0;
    while ((m = RICH_RE.exec(text))) {
      push(text.slice(last, m.index)); last = RICH_RE.lastIndex;
      if (m[1]) color = '#' + (m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1]).toLowerCase();
      else if (m[0] === '</>') color = null;
      else {
        const base = m[2] || m[4], rb = m[3] || m[5], line = lines[lines.length - 1], at = line.length;
        g++; push(base, g);
        if (line.length > at) line[at].ruby = { text: rb, n: line.length - at };
      }
    }
    push(text.slice(last));
    return vertical ? lines.map(tcyMerge) : lines;
  }
  const TCY_MARK = { '!': '!', '?': '?', '！': '!', '？': '?' };
  function tcyMerge(cells) { // 縦中横：数字2〜3桁・!? の組を1マスに（ルビのかかったマス・色の違うマスはまとめない）
    const out = [];
    for (let i = 0; i < cells.length;) {
      const c = cells[i], kind = /^[0-9]$/.test(c.t) ? 'd' : TCY_MARK[c.t] ? 'm' : '';
      if (!kind || c.g) { out.push(c); i++; continue; }
      let j = i;
      while (j < cells.length && !cells[j].g && cells[j].c === c.c && (kind === 'd' ? /^[0-9]$/.test(cells[j].t) : !!TCY_MARK[cells[j].t])) j++;
      const n = j - i;
      if ((kind === 'd' && n >= 2 && n <= 3) || (kind === 'm' && n === 2)) { out.push({ t: cells.slice(i, j).map((x) => TCY_MARK[x.t] || x.t).join(''), c: c.c, g: 0, tcy: true }); i = j; }
      else { for (let k = i; k < j; k++) out.push(cells[k]); i = j; }
    }
    return out;
  }
  function layoutText(L) {
    const st = L.st, size = st.size;
    const text = L.text || '';
    const lines = parseRich(text, st.vertical);
    mctx.font = fontCss(st);
    const lsPx = st.ls * size;
    const empty = !stripRich(text).trim();
    const rp = lines.some((cs) => cs.some((c) => c.ruby)) ? size * 0.5 : 0; // ルビの分の場所
    if (!st.vertical) {
      const lineH = size * st.lh + rp;
      const widths = lines.map((cs) => (cs.length ? cs.reduce((a, c) => a + mctx.measureText(c.t).width, 0) + lsPx * (cs.length - 1) : 0));
      let tw = Math.max(0, ...widths), th = size + rp + (lines.length - 1) * lineH;
      if (empty) tw = Math.max(tw, size * 3);
      return { lines, widths, tw: Math.max(tw, size * 0.5), th, lineH, lsPx, empty, rp };
    }
    const colW = size * st.lh + rp, step = size + lsPx;
    const lens = lines.map((cs) => (cs.length ? cs.length * size + (cs.length - 1) * lsPx : 0));
    let th = Math.max(0, ...lens), tw = size + rp + (lines.length - 1) * colW;
    if (empty) th = Math.max(th, size * 3);
    return { lines, lens, tw, th: Math.max(th, size * 0.5), colW, step, lsPx, empty, rp };
  }

  // 枠の大きさ（当たり判定・選択の枠にも使う）
  function ellPer(rx, ry) { return Math.PI * (3 * (rx + ry) - Math.sqrt((3 * rx + ry) * (rx + 3 * ry))); }
  function shapeInfo(L) {
    const lay = layoutText(L), st = L.st;
    const fw = lay.tw + 2 * st.pad, fh = lay.th + 2 * st.pad;
    const info = { lay, fw, fh, rx: fw / 2, ry: fh / 2, bw: fw, bh: fh, m: Math.min(fw, fh) };
    const ell = (k) => { info.rx = fw / 2 * k; info.ry = fh / 2 * k; info.per = ellPer(info.rx, info.ry); };
    switch (st.frame) {
      case 'none':
        info.bw = lay.tw + 2 * st.strokeW + 8; info.bh = lay.th + 2 * st.strokeW + 8; break;
      case 'oval':
        ell(1.3); info.bw = info.rx * 2; info.bh = info.ry * 2; break;
      case 'wave':
        ell(1.3); info.n = clamp(Math.round(info.per / (Math.min(info.rx, info.ry) * 0.32)), 10, 48);
        info.bw = info.rx * 2.1; info.bh = info.ry * 2.1; break;
      case 'think':
        ell(1.3); info.n = clamp(Math.round(info.per / (Math.min(info.rx, info.ry) * 0.9)), 7, 22);
        info.br = info.per / info.n * 0.42;
        info.bw = (info.rx + info.br) * 2; info.bh = (info.ry + info.br) * 2; break;
      case 'shout':
        ell(1.25); info.n = clamp(Math.round(info.per / (Math.min(info.rx, info.ry) * 0.45)), 12, 30);
        if (info.n % 2) info.n++;
        info.bw = info.rx * 2 * 1.5; info.bh = info.ry * 2 * 1.5; break;
      case 'burst':
        ell(1.22); info.n = clamp(Math.round(info.per / (Math.min(info.rx, info.ry) * 0.7)), 9, 18) * 2;
        info.bw = info.rx * 2 * 1.9; info.bh = info.ry * 2 * 1.9; break;
      case 'flash':
        ell(1.2); info.n = clamp(Math.round(info.per / (Math.min(info.rx, info.ry) * 0.07)), 40, 180);
        info.bw = info.rx * 2 * 1.75; info.bh = info.ry * 2 * 1.75; break;
      default: break; // round・plate・plateRound は fw×fh
    }
    return info;
  }
  function layerBox(L) { // ローカル座標（中心0・拡大前）での幅と高さ
    if (L.type === 'image') return { w: L.w0, h: L.h0 };
    if (L.type === 'panel') { const b = ptsBox(L.pts); return { w: Math.max(1, b.x1 - b.x0), h: Math.max(1, b.y1 - b.y0) }; }
    if (L.type === 'mosaic' || L.type === 'lines') return { w: L.w, h: L.h };
    const i = shapeInfo(L); return { w: i.bw, h: i.bh };
  }
  function hasTail(L) { return L.type === 'text' && L.st.tail && !NO_TAIL.has(L.st.frame); }
  function scaleTails(L, k) { ['tail', 'tail2'].forEach((key) => { if (L[key]) L[key] = { x: L[key].x * k, y: L[key].y * k, b: L[key].b || 0 }; }); }
  function tailsOf(L) { return hasTail(L) ? [L.tail, L.tail2].filter(Boolean) : []; }
  function defaultTail2(L) { const t = L.tail || defaultTail(L); return { x: -t.x, y: t.y, b: -(t.b || 0) }; }
  // しっぽの中心線：根元 S（枠の内側）から先 T へ、曲がり b で横にふくらむ2次ベジェ
  function tailCurve(S, T, b) {
    const dx = T.x - S.x, dy = T.y - S.y, len = Math.hypot(dx, dy) || 1;
    const C = { x: (S.x + T.x) / 2 - dy / len * b / 100 * len * 0.6, y: (S.y + T.y) / 2 + dx / len * b / 100 * len * 0.6 };
    const at = (t) => ({ x: (1 - t) * (1 - t) * S.x + 2 * (1 - t) * t * C.x + t * t * T.x, y: (1 - t) * (1 - t) * S.y + 2 * (1 - t) * t * C.y + t * t * T.y });
    const tan = (t) => { const x = 2 * (1 - t) * (C.x - S.x) + 2 * t * (T.x - C.x), y = 2 * (1 - t) * (C.y - S.y) + 2 * t * (T.y - C.y), l = Math.hypot(x, y) || 1; return { x: x / l, y: y / l }; };
    return { at, tan };
  }
  function defaultTail(L) {
    const i = shapeInfo(L);
    return { x: -i.bw * 0.22, y: i.bh / 2 + i.m * 0.6 };
  }

  // ---- 形を点の並び（多角形）で作る。手書き風は、この点をゆらして描く ----
  function ellipsePts(cx, cy, rx, ry, n, rfn) {
    const out = [];
    for (let i = 0; i < n; i++) {
      const a = Math.PI * 2 * i / n, f = rfn ? rfn(a) : 1;
      out.push([cx + Math.cos(a) * rx * f, cy + Math.sin(a) * ry * f]);
    }
    return out;
  }
  function roundRectPts(w, h, r) {
    r = Math.max(0, Math.min(r, w / 2, h / 2));
    const out = [], seg = 10;
    const corner = (cx, cy, a0) => { for (let i = 0; i <= seg; i++) { const a = a0 + Math.PI / 2 * i / seg; out.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r]); } };
    corner(w / 2 - r, -h / 2 + r, -Math.PI / 2);
    corner(w / 2 - r, h / 2 - r, 0);
    corner(-w / 2 + r, h / 2 - r, Math.PI / 2);
    corner(-w / 2 + r, -h / 2 + r, Math.PI);
    return out;
  }
  // 辺を細かく分ける（手書き風のゆれを辺の途中にも付けるため）
  function densify(pts, step) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length];
      const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / step));
      for (let k = 0; k < n; k++) out.push([a[0] + (b[0] - a[0]) * k / n, a[1] + (b[1] - a[1]) * k / n]);
    }
    return out;
  }
  // なめらかにゆらす（いくつかの正弦波を重ねる。乱数はレイヤーのIDから決めるので、開き直しても同じ形）
  function wobble(pts, amp, rnd) {
    const ph = [0, 0, 0, 0].map(() => rnd() * Math.PI * 2);
    const f1 = 0.55 + rnd() * 0.4, f2 = 1.6 + rnd() * 0.9, lam = Math.max(1, amp * 9);
    let s = 0;
    return pts.map((p, i) => {
      if (i) s += Math.hypot(p[0] - pts[i - 1][0], p[1] - pts[i - 1][1]);
      const t = s / lam;
      return [p[0] + amp * (0.7 * Math.sin(t * f1 + ph[0]) + 0.3 * Math.sin(t * f2 + ph[1])),
        p[1] + amp * (0.7 * Math.sin(t * f1 + ph[2]) + 0.3 * Math.sin(t * f2 + ph[3]))];
    });
  }
  function polyPath(pts) {
    const p = new Path2D();
    pts.forEach((q, i) => (i ? p.lineTo(q[0], q[1]) : p.moveTo(q[0], q[1])));
    p.closePath();
    return p;
  }
  // 枠としっぽの多角形（ローカル座標）。ウニフラは別に描くので、ここでは作らない
  function framePolys(L, info) {
    const st = L.st, P = [];
    const { fw, fh, rx, ry, m } = info;
    switch (st.frame) {
      case 'plate': P.push([[-fw / 2, -fh / 2], [fw / 2, -fh / 2], [fw / 2, fh / 2], [-fw / 2, fh / 2]]); break;
      case 'plateRound': P.push(roundRectPts(fw, fh, m * 0.18)); break;
      case 'round': P.push(roundRectPts(fw, fh, m * 0.42)); break;
      case 'oval': P.push(ellipsePts(0, 0, rx, ry, 96)); break;
      case 'wave': P.push(ellipsePts(0, 0, rx, ry, info.n * 10, (a) => 1 + 0.045 * Math.sin(a * info.n))); break;
      case 'think':
        P.push(ellipsePts(0, 0, rx, ry, 72));
        for (let i = 0; i < info.n; i++) {
          const a = Math.PI * 2 * i / info.n + 0.2;
          P.push(ellipsePts(Math.cos(a) * rx * 0.97, Math.sin(a) * ry * 0.97, info.br, info.br, 28));
        }
        break;
      case 'shout': {
        const rnd = seeded(L.id), q = [];
        for (let i = 0; i < info.n; i++) {
          const a = Math.PI * 2 * i / info.n;
          const f = i % 2 === 0 ? 1.3 + rnd() * 0.2 : 0.98 + rnd() * 0.06;
          q.push([Math.cos(a) * rx * f, Math.sin(a) * ry * f]);
        }
        P.push(q); break;
      }
      case 'burst': { // 爆発：とがりの長さと向きをばらばらに
        const rnd = seeded(L.id + ':b'), q = [];
        for (let i = 0; i < info.n; i++) {
          const a = Math.PI * 2 * (i + (rnd() - 0.5) * 0.5) / info.n;
          const f = i % 2 === 0 ? 1.3 + rnd() * 0.6 : 0.92 + rnd() * 0.12;
          q.push([Math.cos(a) * rx * f, Math.sin(a) * ry * f]);
        }
        P.push(q); break;
      }
      default: return P;
    }
    // しっぽ（2つまで。曲がり b があれば曲線に）
    tailsOf(L).forEach((T) => {
      const len = Math.hypot(T.x, T.y), b = T.b || 0;
      if (len > 1) {
        const ux = T.x / len, uy = T.y / len;
        let e; // 中心から枠のふちまでの距離（しっぽの向き）
        if (['plate', 'plateRound', 'round'].includes(st.frame)) {
          e = Math.min(Math.abs(ux) > 1e-6 ? (fw / 2) / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? (fh / 2) / Math.abs(uy) : Infinity);
        } else e = 1 / Math.sqrt((ux / rx) ** 2 + (uy / ry) ** 2);
        if (len > e * 1.02) {
          if (st.frame === 'think') {
            const r0 = m * 0.5, cv = tailCurve({ x: ux * e, y: uy * e }, T, b);
            [[0.3, 0.32], [0.62, 0.22], [0.92, 0.14]].forEach(([t, rr]) => {
              const q = cv.at(t);
              P.push(ellipsePts(q.x, q.y, Math.max(1, r0 * rr), Math.max(1, r0 * rr), 24));
            });
          } else if (!b) {
            const hw = m * 0.14, bd = e * 0.7;
            P.push([[ux * bd - uy * hw, uy * bd + ux * hw], [T.x, T.y], [ux * bd + uy * hw, uy * bd - ux * hw]]);
          } else { // 曲がったしっぽ：中心線に沿って、根元の幅から先へ細くなる帯
            const hw = m * 0.14, bd = e * 0.7, cv = tailCurve({ x: ux * bd, y: uy * bd }, T, b), N = 18, left = [], right = [];
            for (let i = 0; i <= N; i++) {
              const t = i / N, q = cv.at(t), d = cv.tan(t), w = hw * (1 - t);
              left.push([q.x - d.y * w, q.y + d.x * w]); right.push([q.x + d.y * w, q.y - d.x * w]);
            }
            P.push(left.concat(right.reverse().slice(1)));
          }
        }
      }
    });
    return P;
  }
  // 手書き風：辺を細かくして、ゆらす。pass を変えると別のゆれ（二度描きの線）
  function framePaths(L, info, pass) {
    const polys = framePolys(L, info);
    if (L.st.lineStyle !== 'rough') return polys.map(polyPath);
    const step = Math.max(2, info.m * 0.035), amp = Math.max(1.2, info.m * 0.018 + L.st.lineW * 0.25);
    return polys.map((p, i) => polyPath(wobble(densify(p, step), amp, seeded(L.id + ':' + (pass || 0) + ':' + i))));
  }

  /* =====================================================================
     描く（編集の画面・書き出し・ひな形の見本で共通）
     ctx はいま「下の画像の座標」になっている前提
  ===================================================================== */
  const scratch = document.createElement('canvas');
  function transformScale(ctx) { const m = ctx.getTransform(); return Math.hypot(m.a, m.b) || 1; }
  function hexA(hex, a) {
    const n = parseInt(hex.slice(1), 16);
    return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`;
  }
  function getScratch(ctx) {
    const cv = ctx.canvas;
    if (scratch.width !== cv.width || scratch.height !== cv.height) { scratch.width = cv.width; scratch.height = cv.height; }
    const g = scratch.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.clearRect(0, 0, scratch.width, scratch.height);
    g.setTransform(ctx.getTransform());
    return g;
  }
  // ウニフラ：まわりに線のとげ（線の色）、まん中は塗り。線の太さで、とげの太さが変わる
  function drawFlash(g, L, info) {
    const st = L.st, { rx, ry, n } = info;
    const rnd = seeded(L.id + ':f');
    if (st.lineW > 0) {
      const da = Math.PI / n * clamp(0.18 + st.lineW / (info.m * 0.08), 0.18, 0.9);
      const p = new Path2D();
      for (let i = 0; i < n; i++) {
        const a = Math.PI * 2 * i / n + (rnd() - 0.5) * 0.02, f = 1.15 + rnd() * 0.6;
        p.moveTo(Math.cos(a - da) * rx * 0.97, Math.sin(a - da) * ry * 0.97);
        p.lineTo(Math.cos(a) * rx * f, Math.sin(a) * ry * f);
        p.lineTo(Math.cos(a + da) * rx * 0.97, Math.sin(a + da) * ry * 0.97);
        p.closePath();
      }
      g.fillStyle = st.line; g.fill(p);
    }
    const c = new Path2D(); c.ellipse(0, 0, rx, ry, 0, 0, Math.PI * 2);
    if (st.fillA > 0) {
      // 塗りが薄くても、とげの根元が中に透けないように一度くり抜く
      g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; g.fill(c);
      g.globalCompositeOperation = 'source-over';
      g.fillStyle = hexA(st.fill, st.fillA); g.fill(c);
    }
  }
  function drawFrame(ctx, L, info) {
    const st = L.st;
    if (st.frame === 'none') return;
    // 枠と しっぽ を1つの形にまとめるため、別のキャンバスで「太い線 → 内側を抜く → 塗り」の順に描いてから重ねる
    const g = getScratch(ctx);
    if (st.frame === 'flash') drawFlash(g, L, info);
    else {
      const paths = framePaths(L, info, 0);
      if (!paths.length) return;
      if (st.lineW > 0) {
        g.strokeStyle = st.line; g.lineWidth = st.lineW * 2; g.lineJoin = 'round'; g.lineCap = 'round';
        if (st.lineStyle === 'dash') g.setLineDash([st.lineW * 2.6, st.lineW * 2.4]);
        paths.forEach((p) => g.stroke(p));
        g.setLineDash([]);
        if (st.lineStyle === 'rough') { // 二度描きの線（少しずれた細めの線を重ねる）
          g.lineWidth = st.lineW * 1.3;
          framePaths(L, info, 1).forEach((p) => g.stroke(p));
        }
        g.globalCompositeOperation = 'destination-out';
        g.fillStyle = '#000';
        paths.forEach((p) => g.fill(p));
        g.globalCompositeOperation = 'source-over';
      }
      if (st.fillA > 0) {
        g.fillStyle = hexA(st.fill, st.fillA);
        paths.forEach((p) => g.fill(p));
      }
    }
    const k = transformScale(ctx);
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (st.shadow) {
      ctx.shadowColor = 'rgba(0,0,0,.45)'; ctx.shadowBlur = st.size * 0.35 * k; ctx.shadowOffsetX = st.size * 0.08 * k; ctx.shadowOffsetY = st.size * 0.12 * k;
    }
    ctx.drawImage(scratch, 0, 0);
    ctx.restore();
  }
  function drawTextBody(ctx, L, info) {
    const st = L.st, lay = info.lay, size = st.size;
    if (lay.empty) return;
    ctx.font = fontCss(st);
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.miterLimit = 2;
    const k = transformScale(ctx);
    const passes = [];
    if (st.strokeW > 0) passes.push('stroke');
    passes.push('fill');
    passes.forEach((pass, pi) => {
      ctx.save();
      if (st.shadow && st.frame === 'none' && pi === 0) {
        ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = size * 0.18 * k; ctx.shadowOffsetX = size * 0.05 * k; ctx.shadowOffsetY = size * 0.08 * k;
      }
      if (pass === 'stroke') { ctx.strokeStyle = st.strokeC; ctx.lineWidth = st.strokeW * 2; } else ctx.fillStyle = st.color;
      const font = fontCss(st), rs = size * 0.45, rfont = fontCss(st, rs);
      const draw = (s, x, y, c) => { if (pass === 'stroke') ctx.strokeText(s, x, y); else { ctx.fillStyle = c || st.color; ctx.fillText(s, x, y); } };
      // ルビ：base の範囲（横書きは x0〜x0+span、縦書きは y0〜y0+span）にそろえて、小さい字を並べる
      const drawRuby = (rb, a0, span, cross, vertical, c) => {
        const chars = [...rb]; if (!chars.length) return;
        ctx.save(); ctx.font = rfont; ctx.textAlign = 'center';
        const w = chars.length * rs, gap = w < span ? span / chars.length : rs, start = w < span ? a0 : a0 + span / 2 - w / 2;
        chars.forEach((ch, k) => { const p = start + (k + 0.5) * gap; if (vertical) draw(ch, cross, p, c); else draw(ch, p, cross, c); });
        ctx.restore(); ctx.font = font;
      };
      if (!st.vertical) {
        lay.lines.forEach((cells, i) => {
          if (!cells.length) return;
          const y = -lay.th / 2 + lay.rp + i * lay.lineH + size / 2;
          const lw = lay.widths[i];
          let x = st.align === 'left' ? -lay.tw / 2 : st.align === 'right' ? lay.tw / 2 - lw : -lw / 2;
          ctx.textAlign = 'left';
          const xs = cells.map((c) => { const x0 = x; x += ctx.measureText(c.t).width + lay.lsPx; return x0; });
          cells.forEach((c, j) => {
            draw(c.t, xs[j], y, c.c);
            if (c.ruby) { const e = Math.min(cells.length, j + c.ruby.n) - 1, span = xs[e] + ctx.measureText(cells[e].t).width - xs[j]; drawRuby(c.ruby.text, xs[j], span, y - size / 2 - rs * 0.6, false, c.c); }
          });
        });
      } else {
        ctx.textAlign = 'center';
        lay.lines.forEach((cells, i) => {
          if (!cells.length) return;
          const x = lay.tw / 2 - lay.rp - size / 2 - i * lay.colW;
          const len = lay.lens[i];
          const y0 = st.align === 'left' ? -lay.th / 2 : st.align === 'right' ? lay.th / 2 - len : -len / 2;
          cells.forEach((cl, j) => {
            const c = cl.t, cy = y0 + j * lay.step + size / 2;
            if (cl.tcy) { // 縦中横：1マスの幅に収まるよう横を縮める
              const w = ctx.measureText(c).width, k = w > size * 0.98 ? size * 0.98 / w : 1;
              ctx.save(); ctx.translate(x, cy); ctx.scale(k, 1); draw(c, 0, 0, cl.c); ctx.restore();
            } else if (V_ROT.has(c)) {
              ctx.save(); ctx.translate(x, cy); ctx.rotate(Math.PI / 2); draw(c, 0, 0, cl.c); ctx.restore();
            } else if (V_PUNCT.has(c)) {
              draw(c, x + size * 0.6, cy - size * 0.55, cl.c);
            } else if (V_SMALL.has(c)) {
              draw(c, x + size * 0.1, cy - size * 0.1, cl.c);
            } else draw(c, x, cy, cl.c);
            if (cl.ruby) { const n = Math.min(cells.length - j, cl.ruby.n); drawRuby(cl.ruby.text, y0 + j * lay.step, n * size + (n - 1) * lay.lsPx, x + size / 2 + rs * 0.6, true, cl.c); }
          });
        });
      }
      ctx.restore();
    });
  }
  function drawMissing(ctx, w, h) {
    ctx.fillStyle = 'rgba(120,130,140,.5)'; ctx.fillRect(-w / 2, -h / 2, w, h);
    ctx.strokeStyle = 'rgba(255,47,110,.9)'; ctx.lineWidth = Math.max(2, Math.min(w, h) * 0.02);
    ctx.beginPath(); ctx.moveTo(-w / 2, -h / 2); ctx.lineTo(w / 2, h / 2); ctx.moveTo(w / 2, -h / 2); ctx.lineTo(-w / 2, h / 2); ctx.stroke();
  }
  // コマで切り抜く：そのコマの形で clip する（コマが消えていたら、切り抜かない）。返り値：使ったコマ
  function clipToPanel(ctx, L, opts) {
    if (!L.clip || !opts || !opts.panels) return null;
    const P = opts.panels.get(L.clip); if (!P || P.hidden) return null;
    const m = ctx.getTransform();
    ctx.translate(P.x, P.y); ctx.rotate(P.rot * Math.PI / 180); ctx.scale(P.scale, P.scale);
    ctx.clip(panelPath(P));
    ctx.setTransform(m);
    return { P, m };
  }
  function drawLayer(ctx, L, opts) {
    if (L.hidden) return;
    ctx.save();
    const cp = clipToPanel(ctx, L, opts);
    // モザイクは画像の外まで広げない（外の部分は書き出されないので、編集の画面の背景をぼかさないように）
    if (L.type === 'mosaic' && opts && opts.clipW) { ctx.beginPath(); ctx.rect(0, 0, opts.clipW, opts.clipH); ctx.clip(); }
    ctx.translate(L.x, L.y);
    ctx.rotate(L.rot * Math.PI / 180);
    ctx.scale(L.scale * (L.type === 'image' && L.flipX ? -1 : 1), L.scale * (L.type === 'image' && L.flipY ? -1 : 1));
    ctx.globalAlpha = L.opacity;
    if (L.type === 'image') {
      const c = imgCache.get(L.blobId);
      const content = (g) => { if (c && c.img) drawImageFx(g, aaImage(c, L.blobId, L.aa), -L.w0 / 2, -L.h0 / 2, L.w0, L.h0, L.fx, L.scale); else drawMissing(g, L.w0, L.h0); };
      if (L.deco && c && c.img) drawDecorated(ctx, L, content);
      else if (L.marks && L.marks.length) drawMarked(ctx, L.marks, { x: -L.w0 / 2, y: -L.h0 / 2, w: L.w0, h: L.h0 }, content);
      else content(ctx);
    } else if (L.type === 'lines') {
      drawLines(ctx, L);
    } else if (L.type === 'mosaic') {
      drawMosaic(ctx, L);
    } else if (L.type === 'panel') {
      drawPanel(ctx, L);
    } else {
      const info = shapeInfo(L);
      const content = (g) => { drawFrame(g, L, info); drawTextBody(g, L, info); };
      if (L.marks && L.marks.length) drawMarked(ctx, L.marks, markBox(L), content);
      else content(ctx);
    }
    if (cp && cp.P.bw > 0) { // 切り抜いた絵がコマの枠線の内側を隠すので、枠線を上に描き直す
      const P = cp.P;
      ctx.setTransform(cp.m); ctx.globalAlpha = 1;
      ctx.translate(P.x, P.y); ctx.rotate(P.rot * Math.PI / 180); ctx.scale(P.scale, P.scale);
      ctx.lineWidth = P.bw; ctx.lineJoin = 'miter'; ctx.miterLimit = 8; ctx.strokeStyle = P.bc; ctx.stroke(panelPath(P));
    }
    ctx.restore();
  }
  /* ---- 貼った画像の縁取り・色・影 ----
     中身（フィルター・消しゴムの跡ごと）を別のキャンバスに描き、1色に塗る → 縁取り（形からの距離で作る）→ 影。
     作った絵はレイヤーごとにとっておき、中身や設定が変わったときだけ作り直す（動かすたびに作らない） */
  const decoCache = new Map(); // レイヤーの id → { sig, c, k, pad }
  function decoSig(L) { return [L.blobId, L.aa || 0, JSON.stringify(L.fx || {}), JSON.stringify(L.deco), L.flipX ? 1 : 0, L.flipY ? 1 : 0, L.w0, L.h0, L.marks ? L.marks.length + ':' + markCount(L.marks) : 0].join('|'); }
  function drawDecorated(ctx, L, content) {
    const sig = decoSig(L);
    let e = decoCache.get(L.id);
    if (!e || e.sig !== sig) {
      try { e = buildDeco(L, content); } catch (_) { e = { c: null }; }
      e.sig = sig; decoCache.set(L.id, e);
      if (decoCache.size > 60) decoCache.delete(decoCache.keys().next().value);
    }
    if (!e.c) { content(ctx); return; }
    ctx.drawImage(e.c, -L.w0 / 2 - e.pad, -L.h0 / 2 - e.pad, e.c.width / e.k, e.c.height / e.k);
  }
  function buildDeco(L, content) {
    const d = L.deco;
    const pad = Math.ceil(d.ow + (d.sh ? d.shd + d.shb * 2.5 : 0) + 2);
    const W0 = L.w0 + pad * 2, H0 = L.h0 + pad * 2;
    const k = Math.min(1, Math.sqrt(2.5e6 / (W0 * H0))); // 大きな画像は縮めて作る（縁取りの計算が重いので）
    const W = Math.max(1, Math.round(W0 * k)), H = Math.max(1, Math.round(H0 * k));
    const A = document.createElement('canvas'); A.width = W; A.height = H;
    const ga = A.getContext('2d', { willReadFrequently: true });
    ga.setTransform(k, 0, 0, k, (pad + L.w0 / 2) * k, (pad + L.h0 / 2) * k);
    if (L.marks && L.marks.length) drawMarked(ga, L.marks, { x: -L.w0 / 2, y: -L.h0 / 2, w: L.w0, h: L.h0 }, content);
    else content(ga);
    ga.setTransform(1, 0, 0, 1, 0, 0);
    if (d.tint) { ga.globalCompositeOperation = 'source-in'; ga.fillStyle = d.tint; ga.fillRect(0, 0, W, H); ga.globalCompositeOperation = 'source-over'; }
    const B = document.createElement('canvas'); B.width = W; B.height = H;
    const gb = B.getContext('2d');
    if (d.ow > 0) gb.drawImage(outlineCanvas(A, d.ow * k, d.oc), 0, 0);
    gb.drawImage(A, 0, 0);
    if (!d.sh) return { c: B, k, pad };
    const S = document.createElement('canvas'); S.width = W; S.height = H;
    const gs = S.getContext('2d');
    gs.drawImage(B, 0, 0); gs.globalCompositeOperation = 'source-in'; gs.fillStyle = d.shc; gs.fillRect(0, 0, W, H);
    const F = document.createElement('canvas'); F.width = W; F.height = H;
    const gf = F.getContext('2d');
    const off = Math.SQRT1_2 * d.shd * k; // 影は右下 45°（反転していても見た目は右下に）
    gf.globalAlpha = d.sha / 100;
    if (d.shb > 0 && FILTER_OK) gf.filter = `blur(${(d.shb * k).toFixed(2)}px)`;
    gf.drawImage(S, L.flipX ? -off : off, L.flipY ? -off : off);
    gf.filter = 'none'; gf.globalAlpha = 1;
    gf.drawImage(B, 0, 0);
    return { c: F, k, pad };
  }
  // 縁取り：中身の形（不透明度 128 以上）からの距離が r 以内を色で塗る。距離は Felzenszwalb の距離変換（正確なユークリッド距離）
  function outlineCanvas(A, r, color) {
    const W = A.width, H = A.height, src = A.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, W, H).data, N = W * H;
    const fd = new Float64Array(N);
    for (let p = 0; p < N; p++) fd[p] = src[p * 4 + 3] >= 128 ? 0 : 1e20;
    edt2d(fd, W, H);
    const n = parseInt(color.slice(1), 16), cr = (n >> 16) & 255, cg = (n >> 8) & 255, cb = n & 255;
    const out = new ImageData(W, H), o = out.data;
    for (let p = 0; p < N; p++) {
      const a = r + 0.5 - Math.sqrt(fd[p]); if (a <= 0) continue;
      const i = p * 4; o[i] = cr; o[i + 1] = cg; o[i + 2] = cb; o[i + 3] = a >= 1 ? 255 : Math.round(a * 255);
    }
    const C = document.createElement('canvas'); C.width = W; C.height = H; C.getContext('2d').putImageData(out, 0, 0);
    return C;
  }
  function edt1d(f, n, d, v, z) {
    let k = 0; v[0] = 0; z[0] = -Infinity; z[1] = Infinity;
    for (let q = 1; q < n; q++) {
      let s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]);
      while (s <= z[k]) { k--; s = ((f[q] + q * q) - (f[v[k]] + v[k] * v[k])) / (2 * q - 2 * v[k]); }
      k++; v[k] = q; z[k] = s; z[k + 1] = Infinity;
    }
    k = 0;
    for (let q = 0; q < n; q++) { while (z[k + 1] < q) k++; const t = q - v[k]; d[q] = t * t + f[v[k]]; }
  }
  function edt2d(f, W, H) {
    const n = Math.max(W, H), tf = new Float64Array(n), td = new Float64Array(n), v = new Int32Array(n), z = new Float64Array(n + 1);
    for (let x = 0; x < W; x++) { for (let y = 0; y < H; y++) tf[y] = f[y * W + x]; edt1d(tf, H, td, v, z); for (let y = 0; y < H; y++) f[y * W + x] = td[y]; }
    for (let y = 0; y < H; y++) { const o = y * W; for (let x = 0; x < W; x++) tf[x] = f[o + x]; edt1d(tf, W, td, v, z); for (let x = 0; x < W; x++) f[o + x] = td[x]; }
  }

  /* ---- 効果線（集中線・スピード線・ベタフラッシュ）。線の並びは種（seed）で決まり、開くたびに変わらない ---- */
  function drawLines(ctx, L) {
    const hw = L.w / 2, hh = L.h / 2, rnd = seeded('lines:' + L.seed), J = L.jitter / 100;
    ctx.save();
    ctx.beginPath(); ctx.rect(-hw, -hh, L.w, L.h); ctx.clip();
    ctx.fillStyle = L.color;
    if (L.mode === 'speed') {
      // 横に流れる、両はしがとがった線（向きは回転で変える）。真ん中に「抜け」の帯
      const band = hh * L.inner / 100;
      for (let i = 0; i < L.count; i++) {
        let y = (rnd() * 2 - 1) * hh;
        if (Math.abs(y) < band) y = (y < 0 ? -1 : 1) * (band + rnd() * Math.max(0, hh - band));
        const len = L.w * (0.3 + 0.7 * (1 - J * rnd()));
        const x0 = -hw - L.w * 0.15 + rnd() * Math.max(1, L.w * 1.3 - len);
        const t = Math.max(0.15, L.thick * (1 - J * 0.7 * rnd()) / 2), xm = x0 + len * (0.5 + 0.4 * rnd());
        ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(xm, y - t); ctx.lineTo(x0 + len, y); ctx.lineTo(xm, y + t); ctx.closePath(); ctx.fill();
      }
    } else {
      const cx = L.cx / 100 * L.w, cy = L.cy / 100 * L.h;
      const R = Math.hypot(hw + Math.abs(cx), hh + Math.abs(cy)) * 1.05; // 範囲の角まで届く長さ
      const rx = hw * L.inner / 100, ry = hh * L.inner / 100;   // 抜け（だ円）
      const n = L.count;
      if (L.mode === 'beta') {
        // ベタフラ：まわりを線の色で塗り、中心から針のようにとがった「中の色」の形を抜く
        ctx.fillRect(-hw, -hh, L.w, L.h);
        ctx.fillStyle = L.color2;
        ctx.beginPath();
        for (let i = 0; i < n; i++) {
          const a0 = (i + (rnd() - 0.5) * J * 0.8) / n * Math.PI * 2, am = a0 + Math.PI / n;
          const vr = 0.85 + 0.15 * rnd(), tr = 1.15 + (R / Math.max(1, Math.min(rx, ry) || 1) - 1.15) * 0.55 * (1 - J * rnd()) * 0.6;
          const vx = cx + Math.cos(a0) * rx * vr, vy = cy + Math.sin(a0) * ry * vr;
          const tx = cx + Math.cos(am) * Math.max(rx * tr, rx + 4), ty = cy + Math.sin(am) * Math.max(ry * tr, ry + 4);
          if (i === 0) ctx.moveTo(vx, vy); else ctx.lineTo(vx, vy);
          ctx.lineTo(tx, ty);
        }
        ctx.closePath(); ctx.fill();
      } else {
        // 集中線：外から抜けのふちへ、とがっていくくさび
        for (let i = 0; i < n; i++) {
          const a = (i + (rnd() - 0.5) * J) / n * Math.PI * 2, ca = Math.cos(a), sa = Math.sin(a);
          const ir = 1 + J * (rnd() - 0.3) * 0.9; // 抜けのふちのばらつき
          const ix = cx + ca * rx * ir, iy = cy + sa * ry * ir;
          const ox = cx + ca * R, oy = cy + sa * R;
          const t = L.thick * (0.5 + rnd() * (0.5 + J)) / 2;
          ctx.beginPath(); ctx.moveTo(ix, iy); ctx.lineTo(ox - sa * t, oy + ca * t); ctx.lineTo(ox + sa * t, oy - ca * t); ctx.closePath(); ctx.fill();
        }
      }
    }
    ctx.restore();
  }

  // 消しゴム・ペンが届く範囲（レイヤーの座標）。文字は影・縁取り・しっぽの先まで
  function markBox(L) {
    if (L.type === 'image') return { x: -L.w0 / 2, y: -L.h0 / 2, w: L.w0, h: L.h0 };
    const i = shapeInfo(L), st = L.st;
    const mg = st.size * 0.8 + st.strokeW + st.lineW * 2;
    let x0 = -i.bw / 2 - mg, x1 = i.bw / 2 + mg, y0 = -i.bh / 2 - mg, y1 = i.bh / 2 + mg;
    tailsOf(L).forEach((T) => { const r = Math.hypot(T.x, T.y) * Math.abs(T.b || 0) / 100 * 0.35; x0 = Math.min(x0, T.x - mg - r); x1 = Math.max(x1, T.x + mg + r); y0 = Math.min(y0, T.y - mg - r); y1 = Math.max(y1, T.y + mg + r); });
    return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
  }
  // 作業用のキャンバス（大きくなったときだけ作り直す）
  const pool = new Map();
  function poolCanvas(key, w, h) {
    let c = pool.get(key);
    if (!c) { c = document.createElement('canvas'); pool.set(key, c); }
    if (c.width < w || c.height < h) { c.width = Math.max(c.width, w); c.height = Math.max(c.height, h); }
    const g = c.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.clearRect(0, 0, w, h);
    return { c, g };
  }
  function markPath(s) {
    const p = new Path2D();
    p.moveTo(s.p[0], s.p[1]);
    if (s.p.length === 2) p.lineTo(s.p[0] + 0.01, s.p[1]); // 1点だけ（ちょんと押した）でも丸く描く
    for (let i = 2; i < s.p.length; i += 2) p.lineTo(s.p[i], s.p[i + 1]);
    return p;
  }
  // 中身を別のキャンバスに描いてから、線を順番に当てる（消す＝透明に・戻す＝元の中身を線の形で描き直す・塗る＝色）。
  // できたものを、いまの不透明度で重ねる。box＝中身のある範囲（ctx の座標）。キャンバスの外は作らない
  function drawMarked(ctx, marks, box, content) {
    const m = ctx.getTransform(), cv = ctx.canvas;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    [[box.x, box.y], [box.x + box.w, box.y], [box.x + box.w, box.y + box.h], [box.x, box.y + box.h]].forEach(([x, y]) => {
      const q = m.transformPoint(new DOMPoint(x, y));
      x0 = Math.min(x0, q.x); y0 = Math.min(y0, q.y); x1 = Math.max(x1, q.x); y1 = Math.max(y1, q.y);
    });
    const sx = Math.max(0, Math.floor(x0) - 2), sy = Math.max(0, Math.floor(y0) - 2);
    const sw = Math.min(cv.width, Math.ceil(x1) + 2) - sx, sh = Math.min(cv.height, Math.ceil(y1) + 2) - sy;
    if (sw < 1 || sh < 1) return;
    const off = new DOMMatrix([m.a, m.b, m.c, m.d, m.e - sx, m.f - sy]);
    const A = poolCanvas('mk_main', sw, sh);
    A.g.setTransform(off);
    content(A.g);
    let O = null;
    if (marks.some((s) => s.m === 'r')) { O = poolCanvas('mk_orig', sw, sh); O.g.setTransform(off); content(O.g); }
    const g = A.g;
    g.lineCap = 'round'; g.lineJoin = 'round';
    for (const s of marks) {
      const path = markPath(s);
      g.setTransform(off);
      if (s.m === 'e') {
        g.globalCompositeOperation = 'destination-out';
        g.strokeStyle = '#000'; g.lineWidth = s.w; g.stroke(path);
        g.globalCompositeOperation = 'source-over';
      } else if (s.m === 'p') {
        g.save();
        g.beginPath(); g.rect(box.x, box.y, box.w, box.h); g.clip();
        g.strokeStyle = s.c; g.lineWidth = s.w; g.stroke(path);
        g.restore();
      } else if (O) {
        const T = poolCanvas('mk_tmp', sw, sh);
        T.g.setTransform(off);
        T.g.lineCap = 'round'; T.g.lineJoin = 'round';
        T.g.strokeStyle = '#000'; T.g.lineWidth = s.w; T.g.stroke(path);
        T.g.setTransform(1, 0, 0, 1, 0, 0);
        T.g.globalCompositeOperation = 'source-in';
        T.g.drawImage(O.c, 0, 0);
        T.g.globalCompositeOperation = 'source-over';
        g.setTransform(1, 0, 0, 1, 0, 0);
        g.drawImage(T.c, 0, 0, sw, sh, 0, 0, sw, sh);
      }
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(A.c, 0, 0, sw, sh, sx, sy, sw, sh);
    ctx.restore();
  }
  function hasFx(fx) { return !!fx && Object.keys(fx).length > 0; }
  // フィルター付きで画像を描く（filter が使えない端末では、そのまま描く）
  /* ---- 網点（スクリーントーン）：灰色の濃さを、45°に並んだ丸い点の大きさに置き換える（白は白・黒は黒のまま）。
     しきい値の模様と半分ずつ混ぜて、コントラストを最大にして2値にする（画素ごとの計算をしないので速い） ---- */
  const toneTiles = new Map();
  function toneTile(P) { // 1辺 P px で繰り返す、しきい値の模様（点の真ん中ほど暗い＝先に黒くなる）
    let t = toneTiles.get(P); if (t) return t;
    t = document.createElement('canvas'); t.width = t.height = P;
    const g = t.getContext('2d'), id = g.createImageData(P, P), d = id.data;
    for (let j = 0; j < P; j++) for (let i = 0; i < P; i++) {
      const x = i + 0.5, y = j + 0.5, u = (x + y) / P, v = (x - y) / P;
      const T = 0.5 + 0.47 * (Math.cos(2 * Math.PI * u) + Math.cos(2 * Math.PI * v)) / 2;
      const p = (j * P + i) * 4, c = Math.round((1 - T) * 255);
      d[p] = d[p + 1] = d[p + 2] = c; d[p + 3] = 255;
    }
    g.putImageData(id, 0, 0);
    toneTiles.set(P, t);
    return t;
  }
  // src を網点にした新しいキャンバス（透明な所はそのまま）。cell＝点の間隔（src のピクセル）
  function toneCanvas(src, cell) {
    const w = src.width, h = src.height;
    if (!FILTER_OK || w < 1 || h < 1) return src;
    const P = Math.max(2, Math.round(Math.max(1.5, cell) * Math.SQRT2));
    const a = document.createElement('canvas'); a.width = w; a.height = h;
    const ga = a.getContext('2d');
    ga.fillStyle = '#ffffff'; ga.fillRect(0, 0, w, h);
    ga.filter = 'grayscale(1)'; ga.drawImage(src, 0, 0); ga.filter = 'none';
    ga.globalAlpha = 0.5; ga.fillStyle = ga.createPattern(toneTile(P), 'repeat'); ga.fillRect(0, 0, w, h); ga.globalAlpha = 1;
    const b = document.createElement('canvas'); b.width = w; b.height = h;
    const gb = b.getContext('2d');
    // 白（灰色 1.0）・黒（0）は必ず白・黒に残るよう、しきい値は 0.03〜0.97・コントラストは最大
    gb.filter = 'contrast(20000%)'; gb.drawImage(a, 0, 0); gb.filter = 'none';
    gb.globalCompositeOperation = 'destination-in'; gb.drawImage(src, 0, 0); gb.globalCompositeOperation = 'source-over';
    return b;
  }
  // 網点にした画像はとっておく（同じ画像・同じフィルターなら作り直さない）
  const toneCache = new WeakMap();
  function tonedImage(img, fx, cellImg) {
    const sig = JSON.stringify(fx) + '|' + cellImg.toFixed(2);
    let m = toneCache.get(img); if (!m) { m = new Map(); toneCache.set(img, m); }
    let c = m.get(sig);
    if (!c) {
      const W = img.naturalWidth || img.width, H = img.naturalHeight || img.height;
      const s0 = document.createElement('canvas'); s0.width = W; s0.height = H;
      const g = s0.getContext('2d'); g.filter = fxString(Object.assign({}, fx, { tn: undefined }), 1); g.drawImage(img, 0, 0); g.filter = 'none';
      c = toneCanvas(s0, cellImg);
      if (m.size >= 4) m.delete(m.keys().next().value);
      m.set(sig, c);
    }
    return c;
  }
  /* =====================================================================
     ふちをなめらかに（アンチエイリアス）：重ねた画像ごとの設定 aa（0＝そのまま・1 弱・2 中・3 強）
     透明との境目だけを、なだらかな半透明にする。元の画像は変えず、作ったものを覚えておく（画像と強さごと）。
     1. 透明な画素に、となりの見えている画素の色を広げておく（ふちが黒ずまないように）
     2. 透明度だけを、箱型のぼかし2回でならす（半径＝強さのピクセル。画像の端は外へのばして扱う＝端は薄くしない）
     3. もともと不透明だった画素の色はそのまま
     透明な部分がない画像は何もしない
  ===================================================================== */
  const aaCache = new Map(); // `${blobId}|${強さ}` → キャンバス（変えることがないときは元の画像）
  function aaImage(c, blobId, level) {
    if (!level || !c || !c.img) return c && c.img;
    const key = blobId + '|' + level;
    if (!aaCache.has(key)) {
      let out = null;
      try { out = buildAa(c.img, level); } catch (_) { out = null; }
      aaCache.set(key, out || c.img);
      if (aaCache.size > 40) aaCache.delete(aaCache.keys().next().value);
    }
    return aaCache.get(key);
  }
  function boxBlurAlpha(src, dst, w, h, r, horizontal) {
    const n = horizontal ? w : h, lines = horizontal ? h : w, div = r * 2 + 1;
    for (let l = 0; l < lines; l++) {
      const at = horizontal ? (i) => l * w + i : (i) => i * w + l;
      let sum = 0;
      for (let i = -r; i <= r; i++) sum += src[at(Math.min(n - 1, Math.max(0, i)))];
      for (let i = 0; i < n; i++) {
        dst[at(i)] = (sum + r) / div;
        sum += src[at(Math.min(n - 1, i + r + 1))] - src[at(Math.max(0, i - r))];
      }
    }
  }
  function buildAa(img, level) {
    const w = img.naturalWidth || img.width, h = img.naturalHeight || img.height;
    if (!w || !h) return null;
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const data = g.getImageData(0, 0, w, h), d = data.data, N = w * h;
    const A = new Uint8ClampedArray(N);
    let hasClear = false;
    for (let p = 0, i = 3; p < N; p++, i += 4) { A[p] = d[i]; if (d[i] < 255) hasClear = true; }
    if (!hasClear) return null;
    const r = Math.max(1, Math.round(level));
    // 1. 色を広げる（見えている画素から外へ、r×2+1 回だけ）
    const known = new Uint8Array(N);
    for (let p = 0; p < N; p++) known[p] = A[p] > 0 ? 1 : 0;
    let front = [];
    for (let p = 0; p < N; p++) {
      if (known[p]) continue;
      const x = p % w;
      if ((x > 0 && known[p - 1]) || (x < w - 1 && known[p + 1]) || (p >= w && known[p - w]) || (p < N - w && known[p + w])) front.push(p);
    }
    for (let it = 0; it < r * 2 + 1 && front.length; it++) {
      const next = [];
      const fill = [];
      for (const p of front) {
        if (known[p]) continue;
        const x = p % w;
        let cr = 0, cg = 0, cb = 0, n = 0;
        const take = (q) => { if (known[q]) { const j = q * 4; cr += d[j]; cg += d[j + 1]; cb += d[j + 2]; n++; } };
        if (x > 0) take(p - 1); if (x < w - 1) take(p + 1); if (p >= w) take(p - w); if (p < N - w) take(p + w);
        if (n) fill.push(p, cr / n, cg / n, cb / n);
      }
      for (let k = 0; k < fill.length; k += 4) {
        const p = fill[k], j = p * 4;
        d[j] = fill[k + 1]; d[j + 1] = fill[k + 2]; d[j + 2] = fill[k + 3];
        known[p] = 1;
      }
      for (let k = 0; k < fill.length; k += 4) {
        const p = fill[k], x = p % w;
        if (x > 0 && !known[p - 1]) next.push(p - 1);
        if (x < w - 1 && !known[p + 1]) next.push(p + 1);
        if (p >= w && !known[p - w]) next.push(p - w);
        if (p < N - w && !known[p + w]) next.push(p + w);
      }
      front = next;
    }
    // 2. 透明度だけをならす（箱型のぼかしを縦横に2回）
    const T = new Uint8ClampedArray(N), B = new Uint8ClampedArray(N);
    boxBlurAlpha(A, T, w, h, r, true); boxBlurAlpha(T, B, w, h, r, false);
    boxBlurAlpha(B, T, w, h, r, true); boxBlurAlpha(T, B, w, h, r, false);
    for (let p = 0, i = 3; p < N; p++, i += 4) d[i] = B[p];
    g.putImageData(data, 0, 0);
    return cv;
  }

  // pk＝ページの1pxに対する、この絵の拡大率（網点の間隔をページのピクセルでそろえるため。重ねた画像は scale、コマの中の画像は s×コマの scale）
  function drawImageFx(ctx, img, x, y, w, h, fx, pk) {
    if (!hasFx(fx) || !FILTER_OK) { ctx.drawImage(img, x, y, w, h); return; }
    if (fx.tn > 0) { // 網点：点の間隔は描く先の座標（画像のピクセル）。元の画像の大きさに直して作る
      const W = img.naturalWidth || img.width;
      ctx.drawImage(tonedImage(img, fx, fx.tn / Math.max(0.001, pk || 1) * W / Math.max(1, w)), x, y, w, h);
      return;
    }
    const prev = ctx.filter;
    // ぼかしの px は画像の座標。いまの拡大率で合わせる（filter は画面のピクセルでかかるため）
    ctx.filter = fxString(fx, transformScale(ctx));
    ctx.drawImage(img, x, y, w, h);
    ctx.filter = prev;
  }
  // モザイク・ぼかし・塗りつぶし：いまキャンバスに描けている「下のもの」を、その形の中だけ加工して描き直す
  const mosaicTmp = document.createElement('canvas');
  const mosaicSmall = document.createElement('canvas');
  const steamTmp = document.createElement('canvas');
  // なぞった形：線に沿って丸を押していった形（丸を全部足し合わせる）。線が変わるまで作り直さない
  const brushRawCache = new WeakMap();
  function brushRawPath(L) {
    const key = L.strokes.length + ':' + (L.strokes.length ? L.strokes[L.strokes.length - 1].p.length : 0);
    const hit = brushRawCache.get(L.strokes);
    if (hit && hit.key === key) return hit.path;
    const path = new Path2D();
    const dot = (x, y, r) => { path.moveTo(x + r, y); path.arc(x, y, r, 0, Math.PI * 2); };
    for (const st of L.strokes) {
      const r = st.w / 2, step = Math.max(0.3, r * 0.5), p = st.p;
      dot(p[0], p[1], r);
      for (let i = 2; i < p.length; i += 2) {
        const x0 = p[i - 2], y0 = p[i - 1], x1 = p[i], y1 = p[i + 1];
        const n = Math.max(1, Math.ceil(Math.hypot(x1 - x0, y1 - y0) / step));
        for (let j = 1; j <= n; j++) dot(x0 + (x1 - x0) * j / n, y0 + (y1 - y0) * j / n, r);
      }
    }
    brushRawCache.set(L.strokes, { key, path });
    return path;
  }
  function mosaicShape(L) {
    const shape = new Path2D();
    if (L.shape === 'brush') shape.addPath(brushRawPath(L), new DOMMatrix().scaleSelf(L.w / L.bw, L.h / L.bh));
    else if (L.shape === 'ellipse') shape.ellipse(0, 0, L.w / 2, L.h / 2, 0, 0, Math.PI * 2);
    else shape.rect(-L.w / 2, -L.h / 2, L.w, L.h);
    return shape;
  }
  function drawMosaic(ctx, L) {
    const shape = mosaicShape(L);
    if (L.mode === 'fill') { ctx.fillStyle = L.color; ctx.fill(shape); return; }
    // 光の帯・湯気は、なぞった形のときはその形の中だけ
    if (L.mode === 'light' || L.mode === 'steam') {
      if (L.shape === 'brush') { ctx.save(); ctx.clip(shape); }
    }
    if (L.mode === 'light') { drawLightBand(ctx, L); if (L.shape === 'brush') ctx.restore(); return; }
    const m = ctx.getTransform(), cv = ctx.canvas, k = transformScale(ctx);
    // 湯気は下を少しぼかす（濃いほど強く）。ぼかしの量は画像の座標
    const steamBlur = Math.max(1, Math.min(L.w, L.h) * 0.06 * L.dens / 100);
    const pad = (L.mode === 'blur' || L.mode === 'frost') ? Math.ceil(L.blur * k * 2) : L.mode === 'steam' ? Math.ceil(steamBlur * k * 2) : 0;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    [[-1, -1], [1, -1], [1, 1], [-1, 1]].forEach(([a, b]) => {
      const p = m.transformPoint(new DOMPoint(a * L.w / 2, b * L.h / 2));
      x0 = Math.min(x0, p.x); y0 = Math.min(y0, p.y); x1 = Math.max(x1, p.x); y1 = Math.max(y1, p.y);
    });
    const sx = Math.max(0, Math.floor(x0) - pad), sy = Math.max(0, Math.floor(y0) - pad);
    const ex = Math.min(cv.width, Math.ceil(x1) + pad), ey = Math.min(cv.height, Math.ceil(y1) + pad);
    const sw = ex - sx, sh = ey - sy;
    if (sw < 1 || sh < 1) { if (L.mode === 'steam' && L.shape === 'brush') ctx.restore(); return; }
    mosaicTmp.width = sw; mosaicTmp.height = sh;
    const tg = mosaicTmp.getContext('2d');
    tg.clearRect(0, 0, sw, sh);
    tg.drawImage(cv, sx, sy, sw, sh, 0, 0, sw, sh);
    ctx.save();
    ctx.clip(shape);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    const smallDraw = (bs, smooth) => {
      const cw = Math.max(1, Math.ceil(sw / bs)), ch = Math.max(1, Math.ceil(sh / bs));
      mosaicSmall.width = cw; mosaicSmall.height = ch;
      const sg = mosaicSmall.getContext('2d');
      sg.imageSmoothingEnabled = true; sg.imageSmoothingQuality = 'high';
      sg.clearRect(0, 0, cw, ch);
      sg.drawImage(mosaicTmp, 0, 0, sw, sh, 0, 0, cw, ch);
      ctx.imageSmoothingEnabled = smooth;
      if (smooth) ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(mosaicSmall, 0, 0, cw, ch, sx, sy, cw * bs, ch * bs);
    };
    if (L.mode === 'pixel') smallDraw(Math.max(1, L.block * k), false);
    else if (L.mode === 'steam') {
      // 下のぼかしを、ふちほど薄くして重ねる（範囲の境目が見えないように）
      steamTmp.width = sw; steamTmp.height = sh;
      const st = steamTmp.getContext('2d');
      st.clearRect(0, 0, sw, sh);
      if (FILTER_OK) st.filter = `blur(${(steamBlur * k).toFixed(2)}px)`;
      st.drawImage(mosaicTmp, 0, 0);
      st.filter = 'none';
      st.globalCompositeOperation = 'destination-in';
      st.setTransform(m.a, m.b, m.c, m.d, m.e - sx, m.f - sy);
      st.scale(L.w / 2, L.h / 2);
      const fm = st.createRadialGradient(0, 0, 0, 0, 0, 1);
      fm.addColorStop(0, 'rgba(0,0,0,1)'); fm.addColorStop(0.55, 'rgba(0,0,0,0.85)'); fm.addColorStop(1, 'rgba(0,0,0,0)');
      st.fillStyle = fm; st.fillRect(-1, -1, 2, 2);
      st.setTransform(1, 0, 0, 1, 0, 0); st.globalCompositeOperation = 'source-over';
      ctx.drawImage(steamTmp, sx, sy);
      ctx.setTransform(m);
      drawSteam(ctx, L, k);
    }
    else if (L.mode === 'frost') {
      // すりガラス：ぼかして、白くくもらせ、細かいざらつきを重ねる
      if (FILTER_OK) { ctx.filter = `blur(${(L.blur * k).toFixed(2)}px)`; ctx.drawImage(mosaicTmp, sx, sy); ctx.filter = 'none'; }
      else smallDraw(Math.max(1, L.blur * k * 0.8), true);
      ctx.setTransform(m);
      if (L.haze > 0) { ctx.fillStyle = `rgba(255,255,255,${(L.haze / 100).toFixed(3)})`; ctx.fill(shape); }
      if (L.grain > 0) {
        const pat = ctx.createPattern(noiseTile(), 'repeat');
        if (pat) {
          // 粒の大きさは画像の座標で決める（書き出しの解像度が変わっても同じ見え方に）
          const g = Math.max(0.6, L.blur * 0.08);
          if (pat.setTransform) pat.setTransform(new DOMMatrix().scaleSelf(g, g));
          const a0 = ctx.globalAlpha;
          ctx.globalAlpha = a0 * Math.min(1, L.grain / 100 * 0.9);
          ctx.globalCompositeOperation = 'overlay';
          ctx.fillStyle = pat; ctx.fill(shape);
          ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = a0;
        }
      }
    }
    else if (FILTER_OK) { ctx.filter = `blur(${(L.blur * k).toFixed(2)}px)`; ctx.drawImage(mosaicTmp, sx, sy); ctx.filter = 'none'; }
    else smallDraw(Math.max(1, L.blur * k * 0.8), true); // filter が使えない端末：縮めて広げる（ぼけて見える）
    ctx.restore();
    if (L.mode === 'steam' && L.shape === 'brush') ctx.restore();
  }
  /* ---------- 漫画のコマ ---------- */
  function ptsBox(pts) {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    pts.forEach(([x, y]) => { x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y); });
    return { x0, y0, x1, y1 };
  }
  function panelPath(L) { const p = new Path2D(); L.pts.forEach(([x, y], i) => (i ? p.lineTo(x, y) : p.moveTo(x, y))); p.closePath(); return p; }
  function drawPanel(ctx, L) {
    const path = panelPath(L);
    if (L.fill !== 'none') { ctx.fillStyle = L.fill; ctx.fill(path); }
    if (L.img) {
      ctx.save(); ctx.clip(path);
      const c = imgCache.get(L.img.blobId), m = L.img;
      ctx.translate(m.ox, m.oy); ctx.rotate(m.r * Math.PI / 180); ctx.scale(m.s, m.s);
      if (c && c.img) { ctx.imageSmoothingQuality = 'high'; drawImageFx(ctx, c.img, -m.w0 / 2, -m.h0 / 2, m.w0, m.h0, L.fx, m.s * L.scale); }
      else drawMissing(ctx, m.w0, m.h0);
      ctx.restore();
    }
    if (L.bw > 0) { ctx.lineWidth = L.bw; ctx.lineJoin = 'miter'; ctx.miterLimit = 8; ctx.strokeStyle = L.bc; ctx.stroke(path); }
  }
  // 点が多角形の中か（偶奇の規則）
  function inPoly(pts, x, y) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const [xi, yi] = pts[i], [xj, yj] = pts[j];
      if ((yi > y) !== (yj > y) && x < (xj - xi) * (y - yi) / (yj - yi || 1e-9) + xi) inside = !inside;
    }
    return inside;
  }

  // 決まった並びの乱数（同じ種なら毎回同じ形になる。書き出しと編集の画面で見え方をそろえる）
  function seededRand(seed) {
    let t = (seed >>> 0) || 1;
    return () => { t = (t + 0x6D2B79F5) >>> 0; let r = Math.imul(t ^ (t >>> 15), 1 | t); r ^= r + Math.imul(r ^ (r >>> 7), 61 | r); return ((r ^ (r >>> 14)) >>> 0) / 4294967296; };
  }
  let noiseCanvas = null;
  function noiseTile() { // すりガラスのざらつき（灰色の点。overlay で重ねると明るい点・暗い点になる）
    if (noiseCanvas) return noiseCanvas;
    const n = 96, c = document.createElement('canvas'); c.width = n; c.height = n;
    const g = c.getContext('2d'), id = g.createImageData(n, n), rnd = seededRand(20261124);
    for (let i = 0; i < n * n; i++) { const v = 128 + Math.round((rnd() - 0.5) * 2 * 110); id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = v; id.data[i * 4 + 3] = 255; }
    g.putImageData(id, 0, 0);
    return (noiseCanvas = c);
  }
  // 光の帯：真ん中は真っ白（下は見えない）、外へ向かって光の色でふわっと消える。
  // 下と「スクリーン」で重ねるので、ふちは下の絵が明るく光って見える。四角＝帯（回転で斜めに）、だ円＝丸い光
  function drawLightBand(ctx, L) {
    const c = L.core / 200, e = 0.5 - c, col = L.glow;
    ctx.save();
    ctx.globalCompositeOperation = 'screen';
    if (L.shape === 'ellipse') {
      ctx.scale(L.w / 2, L.h / 2);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      const r = c * 2; // 芯の半径（0〜1）
      g.addColorStop(0, '#ffffff'); g.addColorStop(r, '#ffffff');
      g.addColorStop(r + (1 - r) * 0.25, hexA(col, 0.75)); g.addColorStop(r + (1 - r) * 0.6, hexA(col, 0.28));
      g.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
    } else {
      const g = ctx.createLinearGradient(0, -L.h / 2, 0, L.h / 2);
      g.addColorStop(0, hexA(col, 0));
      g.addColorStop(e * 0.4, hexA(col, 0.28)); g.addColorStop(e * 0.75, hexA(col, 0.75));
      g.addColorStop(e, '#ffffff'); g.addColorStop(1 - e, '#ffffff');
      g.addColorStop(1 - e * 0.75, hexA(col, 0.75)); g.addColorStop(1 - e * 0.4, hexA(col, 0.28));
      g.addColorStop(1, hexA(col, 0));
      ctx.fillStyle = g; ctx.fillRect(-L.w / 2, -L.h / 2, L.w, L.h);
    }
    ctx.restore();
  }
  // 湯気：白いもやを、縦長のかたまりをいくつも重ねて作る。かたまりは範囲の内側で消えるので、ふちがくっきりしない
  function drawSteam(ctx, L, k) {
    const rnd = seededRand(L.seed), a0 = L.dens / 100, hw = L.w / 2, hh = L.h / 2;
    ctx.save();
    // 全体の薄いもや（真ん中ほど濃い）
    ctx.save(); ctx.scale(hw, hh);
    const v = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
    v.addColorStop(0, `rgba(255,255,255,${(a0 * 0.85).toFixed(3)})`); v.addColorStop(0.55, `rgba(255,255,255,${(a0 * 0.55).toFixed(3)})`); v.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = v; ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
    ctx.restore();
    const n = Math.round(10 + L.dens * 0.3), short = Math.min(L.w, L.h);
    for (let i = 0; i < n; i++) {
      let rx = short * (0.1 + rnd() * 0.14), ry = rx * (1.2 + rnd() * 0.8);
      rx = Math.min(rx, hw * 0.9); ry = Math.min(ry, hh * 0.9);
      const ax = Math.max(0, hw - rx), ay = Math.max(0, hh - ry);
      // 置く場所：だ円なら円の中、四角なら四角の中（かたまりがはみ出さない範囲）
      let ux = rnd() * 2 - 1, uy = rnd() * 2 - 1;
      if (L.shape === 'ellipse') { const d = Math.hypot(ux, uy); if (d > 1) { ux /= d; uy /= d; } ux *= 0.75; uy *= 0.75; }
      const alpha = a0 * (0.25 + rnd() * 0.45);
      ctx.save(); ctx.translate(ux * ax, uy * ay); ctx.rotate((rnd() - 0.5) * 0.6); ctx.scale(rx, ry);
      const g = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      g.addColorStop(0, `rgba(255,255,255,${alpha.toFixed(3)})`); g.addColorStop(0.5, `rgba(255,255,255,${(alpha * 0.55).toFixed(3)})`); g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, 1, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }
    // 立ちのぼる筋（ゆらゆらした白い線をぼかして重ねる）
    const wisps = Math.round(3 + L.dens / 20);
    ctx.lineCap = 'round';
    for (let i = 0; i < wisps; i++) {
      const lw = short * (0.04 + rnd() * 0.05);
      const x0 = (rnd() * 2 - 1) * hw * 0.55, amp = hw * (0.08 + rnd() * 0.12) * (rnd() < 0.5 ? -1 : 1);
      const yb = hh * (0.55 + rnd() * 0.25), yt = -hh * (0.55 + rnd() * 0.3), dy = yt - yb;
      ctx.strokeStyle = `rgba(255,255,255,${(a0 * (0.35 + rnd() * 0.3)).toFixed(3)})`;
      ctx.lineWidth = lw;
      if (FILTER_OK) ctx.filter = `blur(${(lw * 0.7 * (k || 1)).toFixed(2)}px)`;
      ctx.beginPath(); ctx.moveTo(x0, yb);
      ctx.bezierCurveTo(x0 + amp, yb + dy * 0.33, x0 - amp, yb + dy * 0.66, x0 + amp * 0.5, yt);
      ctx.stroke();
      ctx.filter = 'none';
    }
    ctx.restore();
  }
  // 仕上がり全体のフィルター（pageFx）：いったん別のキャンバスに全部描いてから、フィルターをかけて写す
  const pageTmp = document.createElement('canvas');
  function drawScene(ctx, p, opts) {
    if (!hasFx(p.pageFx) || !FILTER_OK) { drawSceneRaw(ctx, p, opts); return; }
    const cv = ctx.canvas, k = transformScale(ctx);
    if (pageTmp.width !== cv.width || pageTmp.height !== cv.height) { pageTmp.width = cv.width; pageTmp.height = cv.height; }
    const g = pageTmp.getContext('2d');
    g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height);
    g.setTransform(ctx.getTransform());
    drawSceneRaw(g, p, opts);
    g.setTransform(1, 0, 0, 1, 0, 0);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0);
    if (p.pageFx.tn > 0) { // 仕上がり全体を網点に：フィルターをかけてから網点（点の間隔はページのピクセル → 画面のピクセルに）
      const t2 = document.createElement('canvas'); t2.width = cv.width; t2.height = cv.height;
      const g2 = t2.getContext('2d'); g2.filter = fxString(p.pageFx, k); g2.drawImage(pageTmp, 0, 0); g2.filter = 'none';
      ctx.drawImage(toneCanvas(t2, p.pageFx.tn * k), 0, 0);
    } else {
      ctx.filter = fxString(p.pageFx, k);
      ctx.drawImage(pageTmp, 0, 0);
    }
    ctx.restore();
  }
  function drawSceneRaw(ctx, p, opts) {
    const c = imgCache.get(p.baseId);
    const base = (g) => {
      if (c && c.img) drawImageFx(g, opts && opts.baseImg || c.img, 0, 0, p.W, p.H, p.baseFx);
      else { g.save(); g.translate(p.W / 2, p.H / 2); drawMissing(g, p.W, p.H); g.restore(); }
    };
    if (p.baseMarks && p.baseMarks.length) drawMarked(ctx, p.baseMarks, { x: 0, y: 0, w: p.W, h: p.H }, base);
    else base(ctx);
    const lo = { clipW: p.W, clipH: p.H, panels: new Map(p.layers.filter((L) => L.type === 'panel').map((P) => [P.id, P])) };
    p.layers.forEach((L) => drawLayer(ctx, L, lo));
    if (opts && opts.editor) p.layers.forEach((P) => { if (P.type === 'panel' && P.note && !P.img && !P.hidden) drawPanelNote(ctx, P, p); });
  }
  // ネームの絵の内容を、絵のないコマの真ん中に薄く出す（編集の画面だけ。書き出し・見本には描かない）
  function drawPanelNote(ctx, P, p) {
    const b = ptsBox(P.pts), w = (b.x1 - b.x0) * P.scale * 0.84, size = Math.max(8, Math.min(p.W, p.H) * 0.022);
    ctx.save();
    ctx.font = `400 ${size}px ${FONTS[0].css}`; ctx.fillStyle = 'rgba(0,0,0,.38)'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const rows = []; let line = '';
    for (const ch of [...P.note]) { if (ctx.measureText(line + ch).width > w && line) { rows.push(line); line = ch; } else line += ch; if (rows.length >= 6) break; }
    if (line && rows.length < 6) rows.push(line);
    const cx = P.x + (b.x0 + b.x1) / 2 * P.scale, cy = P.y + (b.y0 + b.y1) / 2 * P.scale, lh = size * 1.4;
    rows.forEach((r, i) => ctx.fillText(r, cx, cy + (i - (rows.length - 1) / 2) * lh));
    ctx.restore();
  }

  /* ===================== 書体の読み込み ===================== */
  const fontState = new Map(); // キー → Promise（読み込み中・済み）
  function loadGoogleCss(name) {
    return new Promise((resolve, reject) => {
      const href = 'https://fonts.googleapis.com/css2?family=' + encodeURIComponent(name).replace(/%20/g, '+') + '&display=swap';
      const link = document.createElement('link');
      link.rel = 'stylesheet'; link.href = href;
      link.onload = () => resolve();
      link.onerror = () => { link.remove(); reject(new Error('Google Fonts にその名前の書体が見つかりませんでした')); };
      document.head.append(link);
    });
  }
  // 書体を使えるようにする（取り込んだファイルは FontFace で登録、Google は CSS を読み込む）
  function ensureFontKey(key) {
    if (fontState.has(key)) return fontState.get(key);
    let p;
    if (RE_UFONT.test(key)) {
      const id = key.slice(2);
      p = (async () => {
        const rec = opt.loadFont ? await opt.loadFont(id) : null;
        if (!rec || !rec.blob) throw new Error('missing');
        const face = new FontFace('PUF_' + id, await rec.blob.arrayBuffer());
        await face.load();
        document.fonts.add(face);
      })();
    } else if (RE_GFONT.test(key)) {
      p = loadGoogleCss(key.slice(2));
    } else p = Promise.resolve();
    p = p.catch((err) => { fontState.delete(key); throw err; });
    fontState.set(key, p);
    return p;
  }
  function fontLoads(layers) {
    if (!document.fonts || !document.fonts.load) return [];
    const list = [];
    layers.forEach((L) => {
      if (L.type !== 'text') return;
      const key = L.st.font, b = FONT_BY.get(key);
      const w = L.st.bold ? 800 : 400, txt = L.text || 'あ';
      if (b) { if (b.web) list.push(document.fonts.load(`${w} 40px "${b.web}"`, txt).catch(() => null)); return; }
      const fam = RE_UFONT.test(key) ? 'PUF_' + key.slice(2) : key.slice(2);
      list.push(ensureFontKey(key).then(() => document.fonts.load(`${w} 40px ${cssQuote(fam)}`, txt)).catch(() => null));
    });
    return list;
  }
  function ensureFonts(layers, timeoutMs) {
    const loads = fontLoads(layers);
    if (!loads.length) return Promise.resolve();
    return Promise.race([Promise.all(loads), new Promise((r) => setTimeout(r, timeoutMs || 4000))]);
  }
  function setUserFonts(list) { userFonts.splice(0, userFonts.length, ...list); }

  /* ===================== レイヤーの大きさ・見本 ===================== */
  function normRot(r) { r = ((r + 180) % 360 + 360) % 360 - 180; return Math.round(r * 10) / 10; }
  // 文字は、ハンドルで大きくした分を文字の大きさに移す（スタイルの保存で大きさがずれないように）。
  // モザイクは2本指で大きくした分を幅・高さに移す
  function bakeLayer(L) {
    if (!L || L.scale === 1 || L.type === 'image') return;
    const k = L.scale;
    L.scale = 1;
    if (L.type === 'mosaic') { L.w = clamp(L.w * k, 4, 1e5); L.h = clamp(L.h * k, 4, 1e5); return; }
    if (L.type === 'lines') { L.w = clamp(L.w * k, 4, 1e5); L.h = clamp(L.h * k, 4, 1e5); L.thick = clamp(L.thick * k, 0.3, 200); return; }
    if (L.type === 'panel') {
      L.pts = L.pts.map(([x, y]) => [x * k, y * k]); L.bw = clamp(L.bw * k, 0, 500);
      if (L.img) { L.img.ox *= k; L.img.oy *= k; L.img.s = clamp(L.img.s * k, 0.001, 1000); }
      return;
    }
    scaleSt(L.st, k);
    if (L.tail) scaleTails(L, k);
    scaleMarks(L.marks, k);
  }
  function rescaleLayers(layers, ow, oh, nw, nh) {
    const sx = nw / ow, sy = nh / oh, k = Math.min(sx, sy);
    layers.forEach((L) => {
      L.x *= sx; L.y *= sy;
      if (L.type === 'image') L.scale = clamp(L.scale * k, 0.005, 200);
      else if (L.type === 'panel') {
        L.pts = L.pts.map(([x, y]) => [x * sx, y * sy]); L.bw = clamp(L.bw * k, 0, 500);
        if (L.img) { L.img.ox *= sx; L.img.oy *= sy; L.img.s = clamp(L.img.s * k, 0.001, 1000); }
      }
      else if (L.type === 'mosaic') { L.w = clamp(L.w * k, 4, 1e5); L.h = clamp(L.h * k, 4, 1e5); L.block = clamp(L.block * k, 2, 400); L.blur = clamp(L.blur * k, 1, 200); }
      else if (L.type === 'lines') { L.w = clamp(L.w * k, 4, 1e5); L.h = clamp(L.h * k, 4, 1e5); L.thick = clamp(L.thick * k, 0.3, 200); }
      else { scaleSt(L.st, k); if (L.tail) scaleTails(L, k); scaleMarks(L.marks, k); }
    });
  }
  // 一覧に出す見本（長い辺 360px の JPEG）
  async function makeThumb(p) {
    const s = Math.min(1, 360 / Math.max(p.W, p.H));
    const w = Math.max(1, Math.round(p.W * s)), h = Math.max(1, Math.round(p.H * s));
    const t = document.createElement('canvas'); t.width = w; t.height = h;
    const g = t.getContext('2d');
    g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h);
    g.setTransform(s, 0, 0, s, 0, 0);
    drawScene(g, p);
    return canvasToBlob(t, 'image/jpeg', 0.8);
  }

  /* ===================== モザイク・効果：別の画像へ当てる・隠し漏れの注意 =====================
     範囲を画像の大きさに対する割合で持つ（LIGHTBOX の効果セットと同じ形 v:1） */
  const FX_KEYS = ['rot', 'shape', 'mode', 'color', 'haze', 'grain', 'dens', 'seed', 'core', 'glow', 'opacity', 'bw', 'bh', 'strokes'];
  function toFxItem(L, W, H) {
    const short = Math.min(W, H), it = { x: L.x / W, y: L.y / H, w: L.w / W, h: L.h / H, block: L.block / short, blur: L.blur / short };
    FX_KEYS.forEach((k) => { it[k] = L[k]; });
    return JSON.parse(JSON.stringify(it));
  }
  function fromFxItem(it, W, H) {
    if (!it || typeof it !== 'object') return null;
    const short = Math.min(W, H), n = (v) => (Number.isFinite(+v) ? +v : NaN);
    const l = { type: 'mosaic', x: n(it.x) * W, y: n(it.y) * H, w: n(it.w) * W, h: n(it.h) * H, block: n(it.block) * short, blur: n(it.blur) * short };
    FX_KEYS.forEach((k) => { if (it[k] !== undefined) l[k] = it[k]; });
    return normLayer(l);
  }
  // 隠し漏れの注意（書き出す前に見せる）
  function fxWarnings(L, short) {
    const w = [];
    if (L.hidden) w.push('［見］で隠しているので、書き出しには入りません');
    if (L.opacity < 0.999 && L.mode !== 'light') w.push(`不透明度が ${Math.round(L.opacity * 100)}% なので透けます`);
    if (L.mode === 'pixel' && L.block < short / 80) w.push('モザイクが細かいので、元が分かることがあります');
    if ((L.mode === 'blur' || L.mode === 'frost') && L.blur < short / 100) w.push('ぼかしが弱いので、元が分かることがあります');
    if (L.mode === 'steam' && L.dens < 70) w.push('湯気が薄いので、下が透けて見えます');
    if (L.mode === 'light' && L.core < 15) w.push('光の芯が細いので、ふちから下が見えます');
    return w;
  }

  /* ===================== 書き出す画像に描き足すもの（署名・ページ番号） ===================== */
  const SIGN_POS = ['br', 'bl', 'bc', 'tr', 'tl'];
  function normSign(v) {
    return {
      text: String(v.text || '').replace(/[\r\n\t]+/g, ' ').slice(0, 60), font: isFontKey(v.font) ? v.font : 'sans',
      pos: SIGN_POS.includes(v.pos) ? v.pos : 'br', size: num(v.size, 2.4, 1, 8), color: isColor(v.color) ? v.color : '#ffffff',
      edge: v.edge === 'none' || isColor(v.edge) ? v.edge : '#000000', opacity: num(v.opacity, 85, 20, 100), on: v.on !== false,
    };
  }
  // 書き出した画像（w×h、変換なし）の隅に署名を描く。sg＝normSign を通した設定
  function drawSignature(g, w, h, sg) {
    const text = sg.text.trim(); if (!text) return;
    const short = Math.min(w, h), size = Math.max(6, short * sg.size / 100), m = short * 0.025;
    g.save();
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.font = `bold ${size.toFixed(1)}px ${fontInfo(sg.font).css}`;
    g.textBaseline = sg.pos[0] === 't' ? 'top' : 'alphabetic';
    g.textAlign = sg.pos[1] === 'r' ? 'right' : sg.pos[1] === 'l' ? 'left' : 'center';
    const x = sg.pos[1] === 'r' ? w - m : sg.pos[1] === 'l' ? m : w / 2;
    const y = sg.pos[0] === 't' ? m : h - m - size * 0.15;
    g.globalAlpha = sg.opacity / 100;
    if (sg.edge !== 'none') { g.lineJoin = 'round'; g.lineWidth = Math.max(1, size * 0.16); g.strokeStyle = sg.edge; g.strokeText(text, x, y); }
    g.fillStyle = sg.color; g.fillText(text, x, y);
    g.restore();
  }
  // ページ番号を描く（i＝0から。外側＝右綴じの外：奇数ページ（1・3…番目）は左下、偶数は右下）
  function drawNombre(g, w, h, n, idx, nb) {
    const short = Math.min(w, h), size = Math.max(6, short * nb.size / 100), m = short * 0.03;
    let pos = nb.pos; if (pos === 'out') pos = idx % 2 === 0 ? 'bl' : 'br';
    g.save(); g.setTransform(1, 0, 0, 1, 0, 0);
    g.font = `${size.toFixed(1)}px ${FONTS[0].css}`; g.textBaseline = 'alphabetic';
    g.textAlign = pos === 'br' ? 'right' : pos === 'bl' ? 'left' : 'center';
    const x = pos === 'br' ? w - m : pos === 'bl' ? m : w / 2, y = h - m;
    g.lineJoin = 'round'; g.lineWidth = Math.max(1, size * 0.18); g.strokeStyle = nb.color === '#ffffff' ? '#000000' : '#ffffff';
    g.strokeText(String(n), x, y); g.fillStyle = nb.color; g.fillText(String(n), x, y);
    g.restore();
  }

  /* ===================== 漫画のコマ割り（COMICWORKS 用。PASTEUP は使わない） ===================== */
  const PAGE_SIZES = [
    ['web', 'Web（縦長）1200×1700', 1200, 1700],
    ['webL', 'Web（縦長・大きめ）1600×2263', 1600, 2263],
    ['phone', 'Web（スマホ全画面）1080×1920', 1080, 1920],
    ['b5', 'B5（印刷 350dpi）2508×3541', 2508, 3541],
    ['a5', 'A5（印刷 350dpi）2039×2894', 2039, 2894],
    ['b6', 'B6（印刷 350dpi）1772×2508', 1772, 2508],
    ['a4', 'A4（印刷 350dpi）2894×4093', 2894, 4093],
    ['custom', '数字で決める', 0, 0],
  ];
  // コマ割り：行ごとの列の数（h は行の高さの比、slant は下の境目の傾き＝高さに対する割合）
  const PAGE_LAYOUTS = [
    ['r3', '3段', [{ c: 1 }, { c: 1 }, { c: 1 }]],
    ['r2', '2段', [{ c: 1 }, { c: 1 }]],
    ['r4', '4コマ（縦）', [{ c: 1 }, { c: 1 }, { c: 1 }, { c: 1 }]],
    ['g22', '2×2', [{ c: 2 }, { c: 2 }]],
    ['g32', '3段×2', [{ c: 2 }, { c: 2 }, { c: 2 }]],
    ['m212', '3段（2・1・2）', [{ c: 2 }, { c: 1, h: 1.3 }, { c: 2 }]],
    ['m12', '大ゴマ＋2', [{ c: 1, h: 1.6 }, { c: 2 }]],
    ['slant', '斜めの境目', [{ c: 1, slant: 0.05 }, { c: 2, h: 1.2, slant: -0.05 }, { c: 1 }]],
    ['one', '1コマ', [{ c: 1 }]],
    ['none', 'コマなし（あとで足す）', []],
  ];
  // コマ割りの多角形（ページの座標）を作る
  function makeLayout(key, W, H, m, g) {
    const rows = (PAGE_LAYOUTS.find((l) => l[0] === key) || PAGE_LAYOUTS[0])[2];
    if (!rows.length) return [];
    const x0 = m, x1 = W - m, y0 = m, y1 = H - m, cw = x1 - x0, ch = y1 - y0;
    const total = rows.reduce((a, r) => a + (r.h || 1), 0), usable = ch - g * (rows.length - 1);
    let y = y0;
    const lines = [() => y0]; // 行の上の線（x → y）
    rows.forEach((r, i) => {
      y += usable * (r.h || 1) / total;
      if (i < rows.length - 1) {
        const by = y + g / 2, sl = (r.slant || 0) * ch;
        lines.push((x) => by + sl * (1 - 2 * (x - x0) / cw)); // 左が下がり右が上がる（slant が正のとき）
        y += g;
      } else lines.push(() => y1);
    });
    const polys = [];
    rows.forEach((r, i) => {
      const top = (x) => lines[i](x) + (i ? g / 2 : 0), bot = (x) => lines[i + 1](x) - (i < rows.length - 1 ? g / 2 : 0);
      const colW = (cw - g * (r.c - 1)) / r.c;
      for (let j = 0; j < r.c; j++) {
        const xl = x0 + j * (colW + g), xr = xl + colW;
        polys.push([[xl, top(xl)], [xr, top(xr)], [xr, bot(xr)], [xl, bot(xl)]]);
      }
    });
    return polys;
  }
  function panelFromPoly(poly, st) {
    const b = ptsBox(poly), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    return normLayer({ type: 'panel', x: cx, y: cy, pts: poly.map(([x, y]) => [x - cx, y - cy]), bw: st.bw, bc: st.bc, fill: '#ffffff' });
  }
  function pageDefaults(W, H) {
    const s = Math.min(W, H);
    return { margin: Math.round(s * 0.06), gutter: Math.round(s * 0.02), bw: Math.max(2, Math.round(s * 0.004)), bc: '#000000' };
  }
  // コマいっぱいに入る画像の倍率
  function coverScale(L, w0, h0) { const b = ptsBox(L.pts); return Math.max((b.x1 - b.x0) / w0, (b.y1 - b.y0) / h0); }
  // 多角形を直線で切る（Sutherland–Hodgman。keep(x,y) が 0 以上の側を残す）
  function clipHalf(pts, f) {
    const out = [];
    for (let i = 0; i < pts.length; i++) {
      const a = pts[i], b = pts[(i + 1) % pts.length], fa = f(a), fb = f(b);
      if (fa >= 0) out.push(a);
      if ((fa >= 0) !== (fb >= 0)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]); }
    }
    return out;
  }
  // コマを2つに切る（dir：'v'＝左右、'h'＝上下。gutter＝間隔。コマの座標）。小さすぎるときは null
  function splitPoly(pts, dir, gutter) {
    const g = gutter / 2, b = ptsBox(pts), k = dir === 'v' ? 0 : 1, c = k ? (b.y0 + b.y1) / 2 : (b.x0 + b.x1) / 2;
    const A = clipHalf(pts, (p) => c - g - p[k]), B = clipHalf(pts, (p) => p[k] - (c + g));
    return A.length < 3 || B.length < 3 || (k ? b.y1 - b.y0 : b.x1 - b.x0) <= g * 2 + 2 ? null : [A, B];
  }
  // 辺（の座標）のどれかが吸い付き先に近ければ、ずらす量を返す
  function snapEdges(vals, cands, th) {
    let best = null;
    vals.forEach((v) => cands.forEach((c) => { const d = c - v; if (Math.abs(d) < th && (best === null || Math.abs(d) < Math.abs(best))) best = d; }));
    return best;
  }
  // 角を動かしたあと、角を囲む四角の真ん中をコマの中心にする（画面の位置は変えない）
  function recenterPanel(L) {
    const b = ptsBox(L.pts), cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    if (Math.abs(cx) < 1e-6 && Math.abs(cy) < 1e-6) return;
    L.pts = L.pts.map(([x, y]) => [x - cx, y - cy]);
    if (L.img) { L.img.ox -= cx; L.img.oy -= cy; }
    const a = L.rot * Math.PI / 180, k = L.scale;
    L.x += (cx * Math.cos(a) - cy * Math.sin(a)) * k; L.y += (cx * Math.sin(a) + cy * Math.cos(a)) * k;
  }

  return {
    MAX_FILE, MAX_PIXELS, MAX_SIDE, MAX_TEXT, FONTS, FRAMES, FRAME_KEYS, NO_TAIL, LINE_STYLES, LINE_KEYS, BUILTIN, esc, genId,
    clamp, num, isColor, cleanName, baseName, fmtBytes, kanaKey, imgCache, loadImg, canvasToBlob, readImageFile, normSt,
    RE_GFONT, isFontKey, FX_DEFS, FX_PRESETS, normFx, MAX_MARKS, MAX_MARK_PTS, MAX_MARK_TOTAL, normMarks, markCount, MAX_STROKES,
    MAX_STROKE_PTS, FILTER_OK, scaleSt, LINE_MODES, normDeco, normLayer, userFonts, cssQuote, fontInfo, stripRich, layerBox,
    hasTail, scaleTails, defaultTail2, defaultTail, drawLayer, hasFx, aaCache, aaImage, drawScene, fontState, ensureFontKey,
    ensureFonts, setUserFonts, normRot, bakeLayer, rescaleLayers, makeThumb, toFxItem, fromFxItem, fxWarnings, normSign,
    drawSignature, drawNombre, layoutText, inPoly, PAGE_SIZES, PAGE_LAYOUTS, makeLayout, panelFromPoly, pageDefaults, coverScale,
    splitPoly, snapEdges, recenterPanel, normManga, panelPath, MAX_PANEL_PTS, decoCache,
  };
}

window.SideOpsCanvas = { create };
})();
