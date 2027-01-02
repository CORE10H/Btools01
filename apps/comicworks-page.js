/* =====================================================================
   COMICWORKS：ページを組む・描く（2027-01-02）
   ・コンテ（コマ・セリフ・効果音）と絵から、ページのレイヤーを作る（build）。レイヤーの id はコマの id から決まる：
     <コマ>:p 枠と絵 ／ <コマ>:c:<キャラ> 人物 ／ <コマ>:f 効果線 ／ <コマ>:s0 効果音 ／ <コマ>:b0 吹き出し ／ x_… 手で足したもの
   ・同じ id の「手で直したもの」（built.hand）は、組み直しても置き直さない。消したもの（built.gone）は戻さない。hand['lock:<コマ>']＝コマごと固定
   ・絵のないところには、構図の目安（人形の絵。自作）を画面だけに出す。書き出しには出さない
   使い方：ComicPage.create(C)  C＝SideOpsCanvas.create() の返り値
   ===================================================================== */
(function () {
  'use strict';
  const K = window.ComicCore, WHITE = 'cw_white', SHADOW = 'cw_shadow';

  function create(C) {
    const clamp = C.clamp, TINT = ['#5b8def', '#e0709a', '#4fa98a', '#c98b3a', '#8f74d6', '#7a8794'];
    const INK = '#8a97a6';

    function prep() { // 白い紙と、足元の影（画面の中だけの画像）
      const a = document.createElement('canvas'); a.width = a.height = 8; const g = a.getContext('2d'); g.fillStyle = '#ffffff'; g.fillRect(0, 0, 8, 8); C.imgCache.set(WHITE, { img: a, url: '' });
      const b = document.createElement('canvas'); b.width = 256; b.height = 64; const h = b.getContext('2d'); h.scale(1, 0.25);
      const r = h.createRadialGradient(128, 128, 0, 128, 128, 128); r.addColorStop(0, 'rgba(0,0,0,.5)'); r.addColorStop(0.6, 'rgba(0,0,0,.22)'); r.addColorStop(1, 'rgba(0,0,0,0)'); h.fillStyle = r; h.fillRect(0, 0, 256, 256); C.imgCache.set(SHADOW, { img: b, url: '' });
    }
    function pageSize(w) { const s = C.PAGE_SIZES.find((x) => x[0] === w.opt.size && x[2]) || C.PAGE_SIZES[1]; return { W: s[2], H: s[3] }; }
    const boxOf = (P) => { const xs = P.pts.map((p) => p[0]), ys = P.pts.map((p) => p[1]); return { x0: P.x + Math.min(...xs), x1: P.x + Math.max(...xs), y0: P.y + Math.min(...ys), y1: P.y + Math.max(...ys) }; };

    /* ---------- 構図の目安（人形の絵） ---------- */
    function figure(g, x, top, h, d, color, opt) { // h＝頭の高さ（px）
      const o = opt || {}, sq = o.squash || 1;
      g.save(); g.translate(x, top); g.rotate((o.tilt || 0) * Math.PI / 180); g.scale(1, sq);
      const side = d === 'l' || d === 'r', f = d === 'l' ? -1 : 1, sw = (side ? 0.55 : 1) * h, body = o.dark ? '#3a4450' : color;
      g.lineWidth = Math.max(1.2, h * 0.045); g.lineJoin = g.lineCap = 'round'; g.strokeStyle = body; g.fillStyle = o.dark ? '#4a5663' : color + '2e';
      g.beginPath(); g.moveTo(-sw * 0.28, h * 1.02); g.quadraticCurveTo(-sw, h * 1.15, -sw, h * 1.6); g.lineTo(-sw * 0.62, h * 3.5); g.lineTo(-sw * 0.66, h * 7.1); g.lineTo(-sw * 0.1, h * 7.1); g.lineTo(0, h * 4.3); g.lineTo(sw * 0.1, h * 7.1); g.lineTo(sw * 0.66, h * 7.1); g.lineTo(sw * 0.62, h * 3.5); g.lineTo(sw, h * 1.6); g.quadraticCurveTo(sw, h * 1.15, sw * 0.28, h * 1.02); g.closePath(); g.fill(); g.stroke();
      g.beginPath(); g.moveTo(-sw, h * 1.6); g.lineTo(-sw * (side ? 1.3 : 1.18), h * 3.7); g.moveTo(sw, h * 1.6); g.lineTo(sw * (side ? 1.3 : 1.18), h * 3.7); g.stroke();
      g.fillStyle = o.dark ? '#4a5663' : d === 'b' ? color + '88' : '#ffffff'; g.beginPath(); g.ellipse(0, h * 0.52, h * 0.39, h * 0.5, 0, 0, 7); g.fill(); g.stroke();
      if (!o.dark && d !== 'b') {
        g.fillStyle = body; const e = h * 0.045;
        (side ? [f * 0.2] : [-0.15, 0.15]).forEach((q) => { g.beginPath(); g.ellipse(q * h, h * 0.52, e, e * 1.5, 0, 0, 7); g.fill(); });
        g.lineWidth = Math.max(1, h * 0.03); g.beginPath(); if (side) { g.moveTo(f * h * 0.38, h * 0.5); g.lineTo(f * h * 0.47, h * 0.6); g.lineTo(f * h * 0.37, h * 0.63); } else { g.moveTo(-h * 0.07, h * 0.76); g.lineTo(h * 0.07, h * 0.76); } g.stroke();
      }
      g.restore();
    }
    // 目安の人物の、絵の中での位置（px）
    function figs(k, W, H) {
      const n = Math.min(6, k.chars.length), s = K.SHOT_BY.get(k.shot);
      return K.figures(k.shot, Math.max(n, s && s.demo || 0)).map((f) => { const h = Math.min(f.h * H, W * (n > 1 ? 0.46 : f.h > 1 ? 9 : 0.78)); return { x: f.x * W, y: f.y * H, h, d: f.d, tilt: f.tilt }; });
    }
    function drawGuide(g, k, W, H, o) { // o.only：まだ絵のない人の番号だけ／o.colors：人ごとの色／o.text
      const s = K.SHOT_BY.get(k.shot), F = figs(k, W, H), u = Math.min(W, H); o = o || {};
      g.save(); g.lineJoin = g.lineCap = 'round'; g.strokeStyle = INK; g.lineWidth = Math.max(1.2, u * 0.006);
      if (!o.over) { g.fillStyle = s && s.dark ? '#e3e7ec' : '#fbfcfd'; g.fillRect(0, 0, W, H); }
      const line = (...p) => { g.beginPath(); p.forEach(([x, y], i) => (i ? g.lineTo(x * W, y * H) : g.moveTo(x * W, y * H))); g.stroke(); };
      if (!o.over) {
        if (['wide', 'distant', 'empty', 'through', 'gap', 'shade', 'back'].includes(k.shot)) { g.globalAlpha = 0.5; line([0, 0.66], [1, 0.62]); line([0.05, 0.655], [0.05, 0.3], [0.2, 0.26], [0.2, 0.65]); line([0.83, 0.63], [0.83, 0.34], [0.97, 0.36], [0.97, 0.625]); g.globalAlpha = 1; }
        if (k.shot === 'empty') { g.beginPath(); g.ellipse(W * 0.66, H * 0.22, u * 0.09, u * 0.09, 0, 0, 7); g.stroke(); line([0.3, 0.24], [0.36, 0.2], [0.44, 0.2], [0.49, 0.24], [0.3, 0.24]); }
        if (k.shot === 'object') { g.strokeRect(W / 2 - u * 0.2, H / 2 - u * 0.2, u * 0.4, u * 0.4); g.beginPath(); g.moveTo(W / 2 - u * 0.2, H / 2 - u * 0.2); g.lineTo(W / 2 - u * 0.1, H / 2 - u * 0.29); g.lineTo(W / 2 + u * 0.3, H / 2 - u * 0.29); g.lineTo(W / 2 + u * 0.3, H / 2 + u * 0.11); g.lineTo(W / 2 + u * 0.2, H / 2 + u * 0.2); g.moveTo(W / 2 + u * 0.2, H / 2 - u * 0.2); g.lineTo(W / 2 + u * 0.3, H / 2 - u * 0.29); g.stroke(); }
      }
      if (k.shot === 'eyes') { const c = o.colors && o.colors[0] || TINT[0]; g.strokeStyle = c; g.lineWidth = u * 0.02; [-1, 1].forEach((q) => { const x = W / 2 + q * W * 0.2, y = H * 0.5, r = Math.min(W * 0.13, H * 0.24); g.beginPath(); g.moveTo(x - r, y); g.quadraticCurveTo(x, y - r * 1.1, x + r, y); g.quadraticCurveTo(x, y + r * 0.8, x - r, y); g.stroke(); g.fillStyle = c; g.beginPath(); g.arc(x, y - r * 0.04, r * 0.42, 0, 7); g.fill(); g.beginPath(); g.moveTo(x - r, y - r * 1.2); g.quadraticCurveTo(x, y - r * 1.7, x + r, y - r * 1.2); g.stroke(); }); }
      else if (k.shot === 'hands') { const c = o.colors && o.colors[0] || TINT[0]; g.strokeStyle = c; g.fillStyle = c + '2e'; g.lineWidth = u * 0.014; g.translate(W * 0.5, H * 0.52); const r = u * 0.24; g.beginPath(); g.moveTo(-r * 2.4, r * 1.5); g.lineTo(-r * 0.7, r * 0.5); for (let i = 0; i < 4; i++) { const y = -r * 0.75 + i * r * 0.42; g.lineTo(r * 0.3, y - r * 0.16); g.lineTo(r * (1.5 - Math.abs(i - 1.3) * 0.14), y - r * 0.1); g.lineTo(r * (1.5 - Math.abs(i - 1.3) * 0.14), y + r * 0.18); g.lineTo(r * 0.35, y + r * 0.2); } g.lineTo(-r * 0.3, r * 1.2); g.lineTo(-r * 1.7, r * 2.3); g.closePath(); g.fill(); g.stroke(); }
      else {
        const ord = F.map((f, i) => i).sort((a, b) => F[a].h - F[b].h || b - a);
        ord.forEach((i) => { if (o.only && !o.only.includes(i)) return; const f = F[i]; figure(g, f.x, f.y, f.h, f.d, o.colors && o.colors[i] || TINT[i % TINT.length], { tilt: f.tilt, squash: s && s.squash, dark: s && s.dark }); });
        if (k.shot === 'pov' && !o.over) { g.fillStyle = '#dfe5ec'; g.lineWidth = u * 0.008; [-1, 1].forEach((q) => { g.beginPath(); g.ellipse(W / 2 + q * W * 0.3, H * 1.02, W * 0.08, H * 0.22, q * -0.5, 0, 7); g.fill(); g.stroke(); }); }
        if (k.shot === 'through' && !o.over) { g.lineWidth = u * 0.05; g.strokeStyle = '#c3ccd6'; g.strokeRect(0, 0, W, H); line([0.5, 0], [0.5, 1]); line([0, 0.55], [1, 0.55]); }
      }
      g.restore();
      if (o.text) { // 絵の内容を下に小さく
        const fs = Math.max(13, o.fs || 20); g.save(); g.font = `500 ${fs}px "IBM Plex Sans JP","Yu Gothic",sans-serif`; g.textBaseline = 'alphabetic'; const rows = []; let ln = '';
        for (const ch of [...o.text.replace(/\s+/g, ' ')]) { if (g.measureText(ln + ch).width > W - fs * 1.4) { rows.push(ln); ln = ch; if (rows.length === 2) break; } else ln += ch; } if (rows.length < 2 && ln) rows.push(ln); else if (rows.length === 2) rows[1] = rows[1].slice(0, -1) + '…';
        g.fillStyle = 'rgba(255,255,255,.86)'; g.fillRect(0, H - fs * (rows.length * 1.35 + 0.55), W, H); g.fillStyle = '#4b5866'; rows.forEach((r, i) => g.fillText(r, fs * 0.7, H - fs * (0.5 + (rows.length - 1 - i) * 1.35))); g.restore();
      }
    }
    const guideKeys = new Map();
    function guideImg(w, k, box, missing, text) { // コマの大きさの目安の絵を作り、画像として登録する
      const W = Math.round(box.x1 - box.x0), H = Math.round(box.y1 - box.y0), id = 'guide:' + k.id, sig = [W, H, k.shot, k.chars.map((c) => c.id), missing, text].join('|');
      if (guideKeys.get(id) !== sig) {
        const s = Math.min(1, 700 / Math.max(W, H)), c = document.createElement('canvas'); c.width = Math.max(2, Math.round(W * s)); c.height = Math.max(2, Math.round(H * s));
        const g = c.getContext('2d'); g.scale(c.width / W, c.height / H); drawGuide(g, k, W, H, { only: missing, colors: k.chars.map((x) => TINT[Math.max(0, w.chars.findIndex((y) => y.id === x.id)) % TINT.length]), text, fs: pageSize(w).W * 0.019 });
        C.imgCache.set(id, { img: c, url: '' }); guideKeys.set(id, sig);
      }
      return { blobId: id, name: '目安', w0: W, h0: H, ox: 0, oy: 0, s: 1, r: 0 };
    }
    // 画面用：絵のないコマに目安を入れた写しを返す。conte＝true なら、絵があっても目安にする
    function withGuide(w, p, layers, conte) {
      const ids = new Map(p.panels.map((k) => [k.id + ':p', k]));
      return layers.map((L) => {
        const k = ids.get(L.id); if (!k || L.type !== 'panel') return L;
        const split = k.mode === 'split' && k.chars.length, miss = split && !conte ? k.chars.map((c, i) => (k.parts[c.id] ? -1 : i)).filter((i) => i >= 0) : null;
        if (!conte && L.img) return L;
        if (!conte && split && !miss.length) return L;
        return Object.assign({}, L, { img: guideImg(w, k, boxOf(L), miss, conte ? k.scene : ''), fx: C.normFx({}) });
      });
    }

    /* ---------- 部品 ---------- */
    const BUB = {
      normal: { frame: 'oval', font: 'sans', size: 31, pad: 13, lineW: 3, tail: true },
      shout: { frame: 'shout', font: 'pop', size: 38, pad: 18, lineW: 4, tail: true },
      think: { frame: 'think', font: 'maru', size: 29, pad: 14, lineW: 3, tail: true },
      narration: { frame: 'plate', font: 'serif', size: 27, pad: 12, lineW: 2.5, tail: false },
    };
    function bubble(w, l, id, pw, ph, k1) {
      const st = C.normSt(Object.assign({}, BUB[l.type], { vertical: w.opt.vertical })); C.scaleSt(st, k1);
      const per = Math.round(w.opt.vertical ? clamp((ph * 0.6 - st.pad * 2) / (st.size * 1.05), 4, 9) : clamp((pw * 0.5 - st.pad * 2) / (st.size * 1.05), 5, 13));
      const L = C.normLayer({ id, type: 'text', text: K.brk(l.text, per), st }); if (C.hasTail(L)) L.tail = C.defaultTail(L); return L;
    }
    function aimTail(L, head) { // しっぽを話す人の顔のほうへ
      if (!C.hasTail(L)) return; const b = C.layerBox(L), dx = head.x - L.x, dy = head.y - L.y, d = Math.hypot(dx, dy) || 1, ux = dx / d, uy = dy / d;
      const edge = 1 / Math.sqrt((ux / (b.w / 2)) ** 2 + (uy / (b.h / 2)) ** 2), len = edge + clamp((d - edge) * 0.55, L.st.size * 0.45, L.st.size * 1.5); L.tail = { x: ux * len, y: uy * len, b: 12 };
    }
    // コマの絵の込み具合（輪郭の量）。吹き出しを空いた所へ置くために使う
    function energy(layers, P, bx) {
      const pw = bx.x1 - bx.x0, ph = bx.y1 - bx.y0, k = 110 / Math.max(pw, ph), w = Math.max(8, Math.round(pw * k)), h = Math.max(8, Math.round(ph * k));
      const c = document.createElement('canvas'); c.width = w; c.height = h; const g = c.getContext('2d', { willReadFrequently: true }); g.fillStyle = '#ffffff'; g.fillRect(0, 0, w, h); g.setTransform(k, 0, 0, k, -bx.x0 * k, -bx.y0 * k);
      const o = { clipW: 1e6, clipH: 1e6, panels: new Map([[P.id, P]]) }; layers.forEach((L) => C.drawLayer(g, L === P ? Object.assign({}, P, { bw: 0 }) : L, o));
      const d = g.getImageData(0, 0, w, h).data, y8 = new Float32Array(w * h); for (let i = 0; i < w * h; i++) y8[i] = d[i * 4] * 0.299 + d[i * 4 + 1] * 0.587 + d[i * 4 + 2] * 0.114;
      const I = new Float64Array((w + 1) * (h + 1));
      for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { const i = y * w + x; if (x && y && x < w - 1 && y < h - 1) row += Math.min(255, Math.abs(y8[i + 1] - y8[i - 1]) + Math.abs(y8[i + w] - y8[i - w])); I[(y + 1) * (w + 1) + x + 1] = I[y * (w + 1) + x + 1] + row; } }
      return (r) => { const x0 = clamp(Math.floor((r.x0 - bx.x0) * k), 0, w), x1 = clamp(Math.ceil((r.x1 - bx.x0) * k), 0, w), y0 = clamp(Math.floor((r.y0 - bx.y0) * k), 0, h), y1 = clamp(Math.ceil((r.y1 - bx.y0) * k), 0, h); return (I[y1 * (w + 1) + x1] - I[y0 * (w + 1) + x1] - I[y1 * (w + 1) + x0] + I[y0 * (w + 1) + x0]) / Math.max(1, (x1 - x0) * (y1 - y0)) / 255; };
    }
    function place(Ls, bx, en, heads) { // 右上から読む順に、絵の空いた所へ
      const pw = bx.x1 - bx.x0, ph = bx.y1 - bx.y0, ins = Math.min(pw, ph) * 0.035, done = []; let prev = bx.x1;
      const area = Ls.reduce((a, L) => { const b = C.layerBox(L); return a + b.w * b.h; }, 0), fit = Math.min(1, Math.sqrt(pw * ph * 0.62 / Math.max(1, area)));
      Ls.forEach((L) => {
        let b = C.layerBox(L); const s = Math.min(fit, (pw - ins * 2) / b.w, (ph - ins * 2) / b.h); if (s < 1) { L.scale = Math.max(0.3, s); C.bakeLayer(L); b = C.layerBox(L); }
        const bw = b.w, bh = b.h, step = Math.max(pw, ph) / 36; let best = null;
        const ys = [], xs = []; for (let y = bx.y0 + ins + bh / 2; y <= bx.y1 - ins - bh / 2 + 0.1; y += step) ys.push(y); for (let x = bx.x1 - ins - bw / 2; x >= bx.x0 + ins + bw / 2 - 0.1; x -= step) xs.push(x); if (!ys.length) ys.push((bx.y0 + bx.y1) / 2); if (!xs.length) xs.push((bx.x0 + bx.x1) / 2);
        ys.forEach((cy) => xs.forEach((cx) => {
          const r = { x0: cx - bw / 2, x1: cx + bw / 2, y0: cy - bh / 2, y1: cy + bh / 2 }; let cost = en(r) * 1.2 + 0.4 * (cy - bx.y0) / ph + (cx > prev ? 0.7 : 0.14 * (bx.x1 - cx) / pw);
          done.forEach((q) => { const ox = Math.min(r.x1, q.x1) - Math.max(r.x0, q.x0), oy = Math.min(r.y1, q.y1) - Math.max(r.y0, q.y0); if (ox > 0 && oy > 0) cost += 4 + 8 * ox * oy / (bw * bh); });
          heads.forEach((q) => { const ox = Math.min(r.x1, q.x + q.r) - Math.max(r.x0, q.x - q.r), oy = Math.min(r.y1, q.y + q.r) - Math.max(r.y0, q.y - q.r); if (ox > 0 && oy > 0) cost += q.v * (ox * oy / (q.r * q.r * 4) + 0.15); });
          if (!best || cost < best.cost) best = { cost, cx, cy, r };
        }));
        L.x = best.cx; L.y = best.cy; done.push(best.r); prev = best.cx;
      });
    }

    /* ---------- 組む ---------- */
    // コンテと絵から、ページのレイヤーを作る。prev＝前に組んだもの（手で直したものを残す）。conte＝true はコンテの画面用（目安の絵で置き場所を決める）
    function build(w, p, prev, conte) {
      const { W, H } = pageSize(w), short = Math.min(W, H), k1 = short / 1000, st = C.pageDefaults(W, H), polys = K.layout(p.panels, W, H, st.margin, st.gutter);
      const hand = prev ? prev.hand : {}, gone = prev ? prev.gone : {}, old = new Map((prev ? prev.layers : []).map((L) => [L.id, C.normLayer(L)]).filter((x) => x[1]));
      const under = [], people = [], over = [];
      p.panels.forEach((k, ki) => {
        const P = Object.assign(C.panelFromPoly(polys[ki], st), { id: k.id + ':p' }), bx = boxOf(P), pw = bx.x1 - bx.x0, ph = bx.y1 - bx.y0, oP = old.get(P.id), lock = !!hand['lock:' + k.id] && !!oP;
        const ob = oP ? boxOf(oP) : bx, kx = pw / (ob.x1 - ob.x0), ky = ph / (ob.y1 - ob.y0), ks = Math.min(kx, ky); // 枠の大きさが変わったら、中身も合わせて動かす
        const move = (L) => { L.x = bx.x0 + (L.x - ob.x0) * kx; L.y = bx.y0 + (L.y - ob.y0) * ky; if (Math.abs(ks - 1) > 1e-6) { if (L.type === 'lines') { L.w *= kx; L.h *= ky; } else if (L.type === 'image') L.scale *= ks; else { L.scale *= ks; C.bakeLayer(L); } } return L; };
        const keep = (id) => (hand[id] || lock) && old.get(id);
        const split = k.mode === 'split' && k.chars.length > 0, pic = split ? k.parts.bg : k.img;
        if (pic) { P.img = { blobId: pic.blobId, name: pic.name || '絵', w0: pic.w, h0: pic.h, ox: 0, oy: 0, s: C.coverScale(P, pic.w, pic.h), r: 0 }; }
        if (oP && (hand[P.id] || lock)) { P.fx = oP.fx; if (oP.img && (lock || (P.img && P.img.blobId === oP.img.blobId))) { const q = Math.max(kx, ky); P.img = Object.assign({}, oP.img, { ox: oP.img.ox * kx, oy: oP.img.oy * ky, s: oP.img.s * q }); } }
        under.push(P);
        // 人物（ひとりずつ描いたとき）
        const F = figs(k, pw, ph), mine = [];
        if (split) {
          const shot = K.SHOT_BY.get(k.shot), ord = k.chars.map((c, i) => i).filter((i) => F[i] || (shot && shot.bg)).sort((a, b) => (F[a] ? F[a].h - F[b].h : 0) || b - a);
          ord.forEach((i) => {
            const c = k.chars[i], pt = k.parts[c.id], f = F[i] || { x: pw / 2, y: ph * 0.1, h: ph * 0.2 }, id = `${k.id}:c:${c.id}`, sid = `${k.id}:sh:${c.id}`; if (!pt) return;
            const full = f.y + f.h * 7.3 < ph * 1.02, tall = full ? f.h * 7.3 : ph - f.y + ph * 0.02, o = keep(id); let L;
            if (o) { L = move(o); if (!lock && L.blobId !== pt.blobId) { L.scale *= L.h0 / pt.h; L.blobId = pt.blobId; L.w0 = pt.w; L.h0 = pt.h; } }
            else if (!gone[id]) L = C.normLayer({ id, type: 'image', blobId: pt.blobId, name: pt.name || '人物', w0: pt.w, h0: pt.h, x: bx.x0 + f.x, y: bx.y0 + f.y + tall / 2, scale: tall / pt.h, aa: 1, clip: P.id, fx: w.opt.color === 'mono' ? { g: 100 } : {} });
            if (!L) return;
            const so = keep(sid), sh = so ? move(so) : full && !gone[sid] && !lock ? C.normLayer({ id: sid, type: 'image', blobId: SHADOW, name: '影', w0: 256, h0: 64, x: L.x, y: L.y + L.h0 * L.scale / 2 - f.h * 0.06, scale: Math.max(0.05, L.w0 * L.scale * 1.05 / 256), clip: P.id, opacity: 0.8 }) : null;
            if (sh) mine.push(sh); mine.push(L);
          });
        }
        people.push(...mine);
        // 効果線
        const fid = k.id + ':f', fo = keep(fid);
        if (fo && (lock || fo.mode === k.fx)) people.push(move(fo));
        else if (k.fx !== 'none' && !gone[fid] && !lock) people.push(C.normLayer({ id: fid, type: 'lines', x: P.x, y: P.y, w: pw, h: ph, mode: k.fx, count: k.fx === 'speed' ? 46 : 110, thick: Math.max(0.8, short * (k.fx === 'speed' ? 0.0022 : 0.004)), inner: k.fx === 'speed' ? 62 : 60, jitter: 50, seed: 1 + [...k.id].reduce((a, c) => a + c.charCodeAt(0) * 7, 0), clip: P.id }));
        // 効果音
        k.sfx.forEach((t, si) => {
          const id = `${k.id}:s${si}`, o = keep(id); if (o) { if (!lock) o.text = t; over.push(move(o)); return; } if (gone[id] || lock) return;
          const s2 = C.normSt({ frame: 'none', font: 'pop', size: 58, color: '#111111', strokeW: 7, strokeC: '#ffffff', tail: false }); C.scaleSt(s2, k1);
          const L = C.normLayer({ id, type: 'text', text: t, st: s2, x: bx.x0 + pw * (0.24 + 0.24 * si), y: bx.y1 - ph * (0.17 + 0.13 * (si % 2)), rot: -8 }), b = C.layerBox(L); L.scale = Math.min(1, pw * 0.42 / b.w, ph * 0.28 / b.h); C.bakeLayer(L);
          L.x = Math.max(L.x, bx.x0 + C.layerBox(L).w / 2 + pw * 0.03); over.push(L);
        });
        // 吹き出し
        const fresh = [], bubs = k.lines.map((l, i) => { const id = `${k.id}:b${i}`, o = keep(id); if (o) { if (!lock && o.text.replace(/\s/g, '') !== l.text.replace(/\s/g, '')) o.text = bubble(w, l, id, pw, ph, k1).text; return move(o); } if (gone[id] || lock) return null; const L = bubble(w, l, id, pw, ph, k1); L.who = l.who; fresh.push(L); return L; }).filter(Boolean);
        if (fresh.length) {
          const G = withGuide(w, p, [P], !!conte)[0], real = pic && !split && !conte; // 絵があるときは絵の輪郭だけ、ないときは目安の頭もよける
          const heads = real ? [] : F.slice(0, k.chars.length).map((f) => ({ x: bx.x0 + f.x, y: bx.y0 + f.y + f.h * 0.52, r: f.h * 0.5, v: f.d === 'b' ? 0.8 : 7 })); // 顔は強くよける。手前の後ろ頭には少しかかってもよい
          const en = energy([G].concat(conte ? [] : mine), G, bx), fixed = bubs.filter((L) => !fresh.includes(L)).map((L) => { const b = C.layerBox(L); return { x: L.x, y: L.y, r: Math.max(b.w, b.h) / 2, v: 5 }; });
          place(fresh, bx, en, heads.concat(fixed));
          fresh.forEach((L) => { const ci = k.chars.findIndex((c) => (w.chars.find((x) => x.id === c.id) || {}).name === L.who), f = ci >= 0 && F[ci]; if (f && k.shot !== 'eyes') aimTail(L, { x: bx.x0 + clamp(f.x, 0, pw), y: bx.y0 + clamp(f.y + f.h * 0.7, 0, ph) }); else if (ci < 0 && L.who) { L.st.tail = false; L.tail = null; } delete L.who; });
        }
        over.push(...bubs);
        if (lock) old.forEach((L, id) => { if (id.startsWith(k.id + ':') && !under.concat(people, over).some((x) => x.id === id)) (L.type === 'text' ? over : people).push(move(L)); });
      });
      old.forEach((L, id) => { if (id.startsWith('x_')) over.push(L); });
      let layers = under.concat(people, over);
      if (prev) { // 前後を手で入れ替えた並びは守る
        const at = new Map(prev.layers.map((L, i) => [L.id, i])); if (hand.order) layers = layers.map((L, i) => [L, at.has(L.id) ? at.get(L.id) : 1e4 + i]).sort((a, b) => (a[0].type === 'panel' ? 0 : 1) - (b[0].type === 'panel' ? 0 : 1) || a[1] - b[1]).map((x) => x[0]);
      }
      const ids = new Set(layers.map((L) => L.id)), ok = (o) => Object.fromEntries(Object.entries(o).filter(([id]) => id === 'order' || p.panels.some((k) => id.includes(k.id)) || ids.has(id)));
      return { layers, map: {}, hand: ok(hand), gone: ok(gone), sig: K.pageSig(w, p) };
    }

    /* ---------- 描く・調べる ---------- */
    const pageFx = (w, p) => { const s = Math.min(pageSize(w).W, pageSize(w).H); return C.normFx(p.fx === 'g' ? { g: 100, c: 108 } : p.fx === 'tn' ? { tn: Math.max(3, Math.round(s * 0.0045)), g: 100 } : {}); };
    function draw(ctx, w, p, layers) { const { W, H } = pageSize(w); C.drawScene(ctx, { baseId: WHITE, W, H, layers, baseFx: C.normFx({}), pageFx: pageFx(w, p), baseMarks: [] }); }
    // 書き出し前の点検：[{ pi, ki, t }]
    function check(w, p, pi, has) {
      const out = [], { W, H } = pageSize(w), Ls = p.built ? p.built.layers : [];
      p.panels.forEach((k, ki) => {
        K.slots(w, k, pi, ki).forEach((s) => { if (!s.pic) out.push({ pi, ki, t: s.key ? `「${s.label}」の絵がありません` : '絵がありません' }); else if (has && !has(s.pic.blobId)) out.push({ pi, ki, t: 'この端末に絵がありません（絵は作った端末だけにあります）' }); });
        if (!k.shot) out.push({ pi, ki, t: '構図が決まっていません' });
        const P = Ls.find((L) => L.id === k.id + ':p'); if (!P) return; const bx = boxOf(P), tol = W * 0.012;
        k.lines.forEach((l, i) => { const L = Ls.find((x) => x.id === `${k.id}:b${i}`); if (!L) { out.push({ pi, ki, t: `セリフ「${l.text.slice(0, 14)}」がページにありません` }); return; } const b = C.layerBox(L), s = L.scale; if (L.x - b.w * s / 2 < -1 || L.x + b.w * s / 2 > W + 1 || L.y - b.h * s / 2 < -1 || L.y + b.h * s / 2 > H + 1) out.push({ pi, ki, t: `セリフ「${l.text.slice(0, 14)}」がページからはみ出しています` }); else if (L.x - b.w * s / 2 < bx.x0 - tol || L.x + b.w * s / 2 > bx.x1 + tol || L.y - b.h * s / 2 < bx.y0 - tol || L.y + b.h * s / 2 > bx.y1 + tol) out.push({ pi, ki, t: `セリフ「${l.text.slice(0, 14)}」がコマからはみ出しています`, soft: true }); if (L.st.size < W * 0.014) out.push({ pi, ki, t: `セリフ「${l.text.slice(0, 14)}」の文字が小さすぎます`, soft: true }); });
      });
      return out;
    }
    // さわった場所のレイヤー（上から）
    function hit(layers, x, y, slop) {
      for (let i = layers.length - 1; i >= 0; i--) {
        const L = layers[i]; if (L.hidden || L.blobId === SHADOW || L.type === 'lines') continue;
        const a = -L.rot * Math.PI / 180, dx = x - L.x, dy = y - L.y, lx = (dx * Math.cos(a) - dy * Math.sin(a)) / L.scale, ly = (dx * Math.sin(a) + dy * Math.cos(a)) / L.scale;
        if (L.type === 'panel') { if (C.inPoly(L.pts, lx, ly)) return L; continue; }
        if (L.clip) { const P = layers.find((q) => q.id === L.clip); if (P && !C.inPoly(P.pts, x - P.x, y - P.y)) continue; }
        const b = C.layerBox(L), m = (slop || 0) / L.scale; if (Math.abs(lx) <= b.w / 2 + m && Math.abs(ly) <= b.h / 2 + m) return L;
      }
      return null;
    }
    prep();
    return { WHITE, SHADOW, TINT, prep, pageSize, boxOf, drawGuide, withGuide, build, draw, check, hit, guideKeys };
  }
  window.ComicPage = { create };
})();
