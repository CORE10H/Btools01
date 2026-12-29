/* =====================================================================
   通知のキャラクターの「1枚絵の動き」（2026-12-30）
   設計：docs/core/claude_ダッシュボードパネル群_仕様書.md「通知のキャラクター」

   透過の絵1枚を、WebGL で少しだけゆがませて動いているように見せる（呼吸・なぞった所の揺れ）。
   目を閉じた絵・口を開けた絵は「元の絵と違う所だけ」（差分）を重ねて、まばたき・口パクにする。
   絵はすべて 540×960（9:16）にそろえてから使う（fit）。WebGL が使えなければ、動かさずに絵だけを出す。
   ===================================================================== */
(() => {
  'use strict';
  const W = 540, H = 960, MW = 135, MH = 240;
  const DIFF = 40;      // 色の差の合計がこれより小さければ「同じ」とみなす
  const make = (w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; };
  const g2 = (c) => c.getContext('2d', { willReadFrequently: true });

  const VERT = 'attribute vec2 p;varying vec2 v;void main(){v=vec2(p.x*.5+.5,.5-p.y*.5);gl_Position=vec4(p,0.,1.);}';
  // u＝元の絵のどこを写すか。足元（下の端）を動かさず、上へいくほど動く。ゆがみは控えめに（強いとゴムのように見える）
  const FRAG = `precision highp float;varying vec2 v;uniform sampler2D a,m;uniform float t,b,s,j;
    void main(){vec2 u=v;u.y+=j;float k=sin(t*1.75)*b;
    u.y=1.-(1.-u.y)/(1.+k*.016);
    u.x=.5+(u.x-.5)/(1.+k*.02*exp(-pow((v.y-.6)/.16,2.)));
    u.x+=sin(t*.8)*b*.008*pow(max(0.,1.-v.y),1.5);
    float w=texture2D(m,u).r*s;u.x+=w*.034*sin(t*2.1-v.y*5.);u.y+=w*.009*cos(t*1.7-v.y*4.);
    gl_FragColor=(u.x<0.||u.x>1.||u.y<0.||u.y>1.)?vec4(0.):texture2D(a,u);}`;

  // 絵を 540×960 の下ぞろえに収める
  function fit(bmp) {
    const c = make(W, H), g = g2(c), k = Math.min(W * 0.94 / bmp.width, H * 0.95 / bmp.height);
    g.imageSmoothingQuality = 'high';
    g.drawImage(bmp, (W - bmp.width * k) / 2, H - bmp.height * k, bmp.width * k, bmp.height * k);
    return c;
  }
  // 元の絵と違う所だけを残す。戻り値：{ canvas, rate（絵のうち何割が違うか） }
  function diff(base, other) {
    const a = g2(base).getImageData(0, 0, W, H).data, out = make(W, H), g = g2(out);
    const d = g2(other).getImageData(0, 0, W, H), b = d.data;
    let n = 0, all = 0;
    for (let i = 0; i < b.length; i += 4) {
      if (a[i + 3] > 20) all++;
      if (Math.abs(a[i] - b[i]) + Math.abs(a[i + 1] - b[i + 1]) + Math.abs(a[i + 2] - b[i + 2]) + Math.abs(a[i + 3] - b[i + 3]) < DIFF) b[i + 3] = 0; else n++;
    }
    g.putImageData(d, 0, 0);
    return { canvas: out, rate: n / Math.max(1, all) };
  }

  /* canvas に動く絵を描く。p：{ base, eye, mouth, mask（canvas か ImageBitmap。base のほかは無くてもよい）, breath, sway（0〜100） }
     戻り値：{ start, stop, set(値の変更), touch(絵・なぞった所が変わった), talk(true/false), hop() } */
  function create(canvas, p) {
    canvas.width = W; canvas.height = H;
    const comp = make(W, H), mc = make(MW, MH);
    let raf = 0, dead = false, dirty = true, state = '', talking = false, hopAt = -1, t0 = 0, blinkAt = 1500;
    const gl = canvas.getContext('webgl', { alpha: true, premultipliedAlpha: true });
    let un = null;
    const compose = (eye, mouth) => {
      const g = g2(comp); g.clearRect(0, 0, W, H);
      if (p.base) g.drawImage(p.base, 0, 0, W, H);
      if (eye && p.eye) g.drawImage(p.eye, 0, 0, W, H);
      if (mouth && p.mouth) g.drawImage(p.mouth, 0, 0, W, H);
    };
    const upload = (i, c) => { gl.activeTexture(gl.TEXTURE0 + i); gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c); };
    function setup() {
      const pr = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) {
        const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s);
        if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
        gl.attachShader(pr, s);
      }
      gl.bindAttribLocation(pr, 0, 'p'); gl.linkProgram(pr);
      if (!gl.getProgramParameter(pr, gl.LINK_STATUS)) return null;
      gl.useProgram(pr);
      gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, 1, 1]), gl.STATIC_DRAW);
      gl.enableVertexAttribArray(0); gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
      for (const i of [0, 1]) {
        gl.activeTexture(gl.TEXTURE0 + i); gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE); gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
        gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      }
      const u = (n) => gl.getUniformLocation(pr, n);
      gl.uniform1i(u('a'), 0); gl.uniform1i(u('m'), 1);
      gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
      gl.viewport(0, 0, W, H); gl.clearColor(0, 0, 0, 0);
      return { t: u('t'), b: u('b'), s: u('s'), j: u('j') };
    }
    if (gl) un = setup();
    function flat() { // WebGL が使えない：絵だけ（取り直せるのは、webgl の文脈を一度も作れなかったときだけ）
      const g = gl ? null : canvas.getContext('2d');
      if (g) { compose(false, false); g.clearRect(0, 0, W, H); g.drawImage(comp, 0, 0); }
    }
    function draw(now) {
      if (!un || gl.isContextLost()) return;
      const t = now - t0;
      if (t > blinkAt + 130) blinkAt = t + 2200 + Math.random() * 2600;
      const eye = !!p.eye && t > blinkAt, mouth = !!p.mouth && talking && Math.floor(t / 110) % 2 === 0, k = eye + '|' + mouth;
      if (k !== state || dirty) { state = k; compose(eye, mouth); upload(0, comp); }
      if (dirty) {
        dirty = false;
        const g = g2(mc); g.globalCompositeOperation = 'source-over'; g.fillStyle = '#000'; g.fillRect(0, 0, MW, MH);
        if (p.mask) g.drawImage(p.mask, 0, 0, MW, MH);
        upload(1, mc);
      }
      const h = hopAt >= 0 ? now - hopAt : -1;
      gl.uniform1f(un.t, now / 1000); gl.uniform1f(un.b, (p.breath == null ? 50 : p.breath) / 50); gl.uniform1f(un.s, (p.sway == null ? 50 : p.sway) / 50);
      gl.uniform1f(un.j, h >= 0 && h < 1600 ? 0.03 * Math.abs(Math.sin(h / 1600 * Math.PI * 3)) : 0);
      gl.clear(gl.COLOR_BUFFER_BIT); gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
    }
    const loop = (now) => {
      if (dead) return;
      if (!canvas.isConnected) { api.stop(); return; }
      raf = requestAnimationFrame(loop);
      if (canvas.offsetParent) draw(now); // 見えていない間は描かない
    };
    const api = {
      start() { t0 = performance.now(); if (!un) { flat(); return api; } if (!raf) raf = requestAnimationFrame(loop); return api; },
      set(v) { Object.assign(p, v); return api; },
      touch() { dirty = true; if (!un) flat(); return api; },
      talk(on) { talking = !!on; return api; },
      hop() { hopAt = performance.now(); return api; },
      stop() { dead = true; cancelAnimationFrame(raf); const x = gl && gl.getExtension('WEBGL_lose_context'); if (x) x.loseContext(); }, // 残すと、何度も出すうちに古い画面から消えていく
      get mouthOpen() { return state.endsWith('true'); },
    };
    return api;
  }
  window.SideOpsMascotFx = { W, H, MW, MH, fit, diff, create };
})();
