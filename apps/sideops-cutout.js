/* =====================================================================
   SIDE-OPS：背景を色で消す（透過）の部品（2026-12-27）
   PASTEUP の「背景を透過する」（元は STAMPWORKS）の計算を、中身を変えずに切り出したもの。PASTEUP と DISCOTICA の立ち絵が使う（2027-01-02 から PASTEUP もこれを使う）。
   STAMPWORKS は同じ計算を自分で持っている。どちらかを直したら、もう片方も直すか確かめる。
   端末の中だけで計算する（外へ送らない）。無地に近い背景の絵に向く。写真のような背景には向かない。

   使い方：
     SideOpsCutout.detectKey(data, w, h)            … 外周から背景の色を推定する。{ mode:'alpha'|'chroma'|'neutral', uniform:0〜1, … }
                                                      mode が 'alpha' ＝もう透明な画像。uniform が小さい ＝まわりの色がそろっていない
     SideOpsCutout.cutBackground(imgData, opt, s)   … imgData を書き換えて背景を消す。opt は下の説明
   ===================================================================== */
(function () {
  'use strict';

  function ycc(r, g, b) {
    return {
      cb: -0.168736 * r - 0.331264 * g + 0.5 * b,
      cr: 0.5 * r - 0.418688 * g - 0.081312 * b
    };
  }
  // 外周から背景色を推定する
  function detectKey(d, w, h) {
    const step = Math.max(1, Math.floor(Math.min(w, h) / 300));
    const band = Math.max(2, Math.round(Math.min(w, h) * 0.004));
    const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256);
    const smp = [];
    let total = 0, clear = 0;
    const take = (x, y) => {
      const i = (y * w + x) * 4;
      total++;
      if (d[i + 3] < 16) { clear++; return; }
      hr[d[i]]++; hg[d[i + 1]]++; hb[d[i + 2]]++;
      smp.push(d[i], d[i + 1], d[i + 2]);
    };
    for (let x = 0; x < w; x += step) for (let k = 0; k < band; k++) { take(x, k); take(x, h - 1 - k); }
    for (let y = 0; y < h; y += step) for (let k = 0; k < band; k++) { take(k, y); take(w - 1 - k, y); }
    if (!total || clear / total > 0.5) return { mode: 'alpha', uniform: 1 };
    const n = smp.length / 3;
    const med = hist => { let acc = 0; for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc * 2 >= n) return v; } return 255; };
    const r = med(hr), g = med(hg), b = med(hb);
    let near = 0;
    for (let i = 0; i < smp.length; i += 3) {
      const dr = smp[i] - r, dg = smp[i + 1] - g, db = smp[i + 2] - b;
      if (dr * dr + dg * dg + db * db < 2025) near++;
    }
    const { cb, cr } = ycc(r, g, b);
    const sat = Math.sqrt(cb * cb + cr * cr);
    return { mode: sat >= 40 ? 'chroma' : 'neutral', rgb: [r, g, b], cb, cr, sat, uniform: near / n };
  }
  // 指定した色を背景色にする（PASTEUP で足した。detectKey と同じ形を返す）
  function keyFromRgb(r, g, b) {
    const { cb, cr } = ycc(r, g, b);
    const sat = Math.sqrt(cb * cb + cr * cr);
    return { mode: sat >= 40 ? 'chroma' : 'neutral', rgb: [r, g, b], cb, cr, sat, uniform: 1 };
  }
  // 背景らしさから不透明度を決める
  function keyAlpha(d, w, h, key, s) {
    const N = w * h;
    const A = new Uint8ClampedArray(N);
    if (key.mode === 'alpha') {
      for (let p = 0, i = 3; p < N; p++, i += 4) A[p] = d[i];
      return A;
    }
    if (key.mode === 'chroma') {
      const ux = key.cb / key.sat, uy = key.cr / key.sat;
      const hi = key.sat * (0.72 - 0.44 * s), lo = hi * 0.42, span = hi - lo;
      for (let p = 0, i = 0; p < N; p++, i += 4) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const cb = -0.168736 * r - 0.331264 * g + 0.5 * b;
        const cr = 0.5 * r - 0.418688 * g - 0.081312 * b;
        const pr = cb * ux + cr * uy;
        const pp = cb * uy - cr * ux;
        const m = pr - (pp < 0 ? -pp : pp);
        let a = m <= lo ? 255 : m >= hi ? 0 : 255 * (hi - m) / span;
        const sa = d[i + 3];
        if (sa < 255) a = a * sa / 255;
        A[p] = a;
      }
      return A;
    }
    const kr = key.rgb[0], kg = key.rgb[1], kb = key.rgb[2];
    const t0 = 10 + 46 * s, t1 = t0 * 1.9, t0s = t0 * t0, t1s = t1 * t1, span = t1 - t0;
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      const dr = d[i] - kr, dg = d[i + 1] - kg, db = d[i + 2] - kb;
      const ds = dr * dr + dg * dg + db * db;
      let a = ds <= t0s ? 0 : ds >= t1s ? 255 : 255 * (Math.sqrt(ds) - t0) / span;
      const sa = d[i + 3];
      if (sa < 255) a = a * sa / 255;
      A[p] = a;
    }
    return A;
  }
  // 外周とつながった背景だけを消す
  function floodRestrict(A, w, h) {
    const N = w * h;
    const seen = new Uint8Array(N);
    const stack = new Int32Array(N);
    let sp = 0;
    const seed = p => { if (!seen[p] && A[p] < 255) { seen[p] = 1; stack[sp++] = p; } };
    for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
    for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
    while (sp) {
      const p = stack[--sp];
      const x = p % w;
      if (x > 0) seed(p - 1);
      if (x < w - 1) seed(p + 1);
      if (p >= w) seed(p - w);
      if (p < N - w) seed(p + w);
    }
    for (let p = 0; p < N; p++) if (!seen[p] && A[p] < 255) A[p] = 255;
  }
  function dilateMask(m, w, h, r) {
    const tmp = new Uint8Array(w * h), out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      let cnt = 0;
      for (let x = 0; x < Math.min(r, w); x++) cnt += m[row + x];
      for (let x = 0; x < w; x++) {
        if (x + r < w) cnt += m[row + x + r];
        if (x - r - 1 >= 0) cnt -= m[row + x - r - 1];
        tmp[row + x] = cnt > 0 ? 1 : 0;
      }
    }
    for (let x = 0; x < w; x++) {
      let cnt = 0;
      for (let y = 0; y < Math.min(r, h); y++) cnt += tmp[y * w + x];
      for (let y = 0; y < h; y++) {
        if (y + r < h) cnt += tmp[(y + r) * w + x];
        if (y - r - 1 >= 0) cnt -= tmp[(y - r - 1) * w + x];
        out[y * w + x] = cnt > 0 ? 1 : 0;
      }
    }
    return out;
  }
  // 輪郭まわりの背景色かぶりを抜く
  function despill(d, A, w, h, key, r) {
    const N = w * h;
    const m = new Uint8Array(N);
    for (let p = 0; p < N; p++) m[p] = A[p] < 128 ? 1 : 0;
    const near = dilateMask(m, w, h, r);
    const ux = key.cb / key.sat, uy = key.cr / key.sat;
    for (let p = 0, i = 0; p < N; p++, i += 4) {
      const a = A[p];
      if (a === 0 || (a === 255 && !near[p])) continue;
      const R = d[i], G = d[i + 1], B = d[i + 2];
      const Y = 0.299 * R + 0.587 * G + 0.114 * B;
      let cb = -0.168736 * R - 0.331264 * G + 0.5 * B;
      let cr = 0.5 * R - 0.418688 * G - 0.081312 * B;
      const pr = cb * ux + cr * uy;
      if (pr <= 0) continue;
      cb -= pr * ux;
      cr -= pr * uy;
      d[i] = Y + 1.402 * cr;
      d[i + 1] = Y - 0.344136 * cb - 0.714136 * cr;
      d[i + 2] = Y + 1.772 * cb;
    }
  }
  function erodeAlpha(A, w, h, r) {
    if (r <= 0) return A;
    const tmp = new Uint8ClampedArray(w * h), out = new Uint8ClampedArray(w * h);
    for (let y = 0; y < h; y++) {
      const row = y * w;
      for (let x = 0; x < w; x++) {
        let mn = 255;
        const x0 = x - r < 0 ? 0 : x - r, x1 = x + r >= w ? w - 1 : x + r;
        for (let k = x0; k <= x1; k++) { const v = A[row + k]; if (v < mn) mn = v; }
        tmp[row + x] = mn;
      }
    }
    for (let y = 0; y < h; y++) {
      const y0 = y - r < 0 ? 0 : y - r, y1 = y + r >= h ? h - 1 : y + r;
      for (let x = 0; x < w; x++) {
        let mn = 255;
        for (let k = y0; k <= y1; k++) { const v = tmp[k * w + x]; if (v < mn) mn = v; }
        out[y * w + x] = mn;
      }
    }
    return out;
  }
  // 上の部品をつなぐ（PASTEUP）。opt：{ key:'auto'|'white'|'black'|'pick', color, strength 0〜100, flood, erode }
  // 返り値：使った背景色の情報。'alpha'（もう透明な画像で、自動のとき）は何もしない
  function cutBackground(imgData, opt, erodeScale) {
    const d = imgData.data, w = imgData.width, h = imgData.height;
    let key;
    if (opt.key === 'white') key = keyFromRgb(255, 255, 255);
    else if (opt.key === 'black') key = keyFromRgb(0, 0, 0);
    else if (opt.key === 'pick') { const n = parseInt(opt.color.slice(1), 16); key = keyFromRgb((n >> 16) & 255, (n >> 8) & 255, n & 255); }
    else key = detectKey(d, w, h);
    if (key.mode === 'alpha') return key;
    let A = keyAlpha(d, w, h, key, opt.strength / 100);
    if (opt.flood) floodRestrict(A, w, h);
    if (key.mode === 'chroma') despill(d, A, w, h, key, Math.max(2, Math.round(Math.min(w, h) / 600)));
    const er = Math.round(opt.erode * (erodeScale || 1));
    if (er > 0) A = erodeAlpha(A, w, h, er);
    for (let p = 0, i = 3; p < A.length; p++, i += 4) d[i] = A[p];
    return key;
  }

  window.SideOpsCutout = { detectKey, cutBackground };
})();
