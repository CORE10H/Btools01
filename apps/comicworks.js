/* =====================================================================
   COMICWORKS：画面と保存（2027-01-02）
   ・作品（脚本・キャラ・コンテ・組んだページ）＝ sideops_comicworks（同期する）／絵と見本＝ sideops_comicworks_img（この端末だけ。数MBの絵を毎回送らないため）
   ・作品を変えるときは必ず edit() を通す（↶ で戻すための控えと、保存がここに入っている）
   ・AI とのやりとりはコピーと貼り付けだけ。外へは何も送らない
   仕様は docs/apps/claude_アプリ_COMICWORKS_仕様書.md
   ===================================================================== */
(function () {
  'use strict';
  const K = window.ComicCore, C = window.SideOpsCanvas.create({ loadFont: async () => null }), P = window.ComicPage.create(C);
  const $ = (id) => document.getElementById(id), esc = C.esc, clamp = C.clamp;
  const opts = (map, v) => (Array.isArray(map) ? map : Object.entries(map)).map(([k, l]) => `<option value="${esc(k)}"${String(k) === String(v) ? ' selected' : ''}>${esc(l)}</option>`).join('');

  /* ===================== 保存 ===================== */
  let db = null, wdb = null;
  function openDb(name, stores) {
    return new Promise((res, rej) => {
      const r = indexedDB.open(name, 1);
      r.onupgradeneeded = () => stores.forEach((s) => r.result.createObjectStore(s, { keyPath: 'id' }));
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); res(r.result); }; r.onerror = () => rej(r.error); r.onblocked = () => rej(new Error('ほかの画面で使っています'));
    });
  }
  const tx = (d, s, mode, fn) => new Promise((res, rej) => { const t = d.transaction(s, mode), r = fn(t.objectStore(s)); t.oncomplete = () => res(r && r.result); t.onerror = t.onabort = () => rej(t.error || new Error('保存できませんでした')); });
  const getAll = (d, s) => tx(d, s, 'readonly', (o) => o.getAll()), getOne = (d, s, id) => tx(d, s, 'readonly', (o) => o.get(id)), putOne = (d, s, v) => tx(d, s, 'readwrite', (o) => o.put(v)), delOne = (d, s, id) => tx(d, s, 'readwrite', (o) => o.delete(id));

  /* ===================== 知らせ・確認 ===================== */
  let toastT = 0, cfRes = null, nmRes = null;
  function toast(t, bad) { const e = $('toast'); e.textContent = t; e.className = 'toast is-on' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => e.classList.remove('is-on'), bad ? 6500 : 3200); }
  function busy(t) { $('busy').classList.toggle('is-on', !!t); if (t) $('busyMsg').textContent = t; return new Promise((r) => setTimeout(r, t ? 20 : 0)); }
  function ask(msg, yes, danger) { $('cfMsg').textContent = msg; $('cfYes').textContent = yes || 'OK'; $('cfYes').className = 'btn ' + (danger ? 'danger' : 'primary'); $('confirmOverlay').classList.add('is-open'); $('cfNo').focus(); return new Promise((r) => { if (cfRes) cfRes(false); cfRes = r; }); }
  function endAsk(v) { $('confirmOverlay').classList.remove('is-open'); const r = cfRes; cfRes = null; if (r) r(v); }
  $('cfYes').onclick = () => endAsk(true); $('cfNo').onclick = () => endAsk(false);
  const open = (id) => $(id).classList.add('is-open');
  function close(id) { $(id).classList.remove('is-open'); if (id === 'mName' && nmRes) { const r = nmRes; nmRes = null; r(null); } if (id === 'mChar' || id === 'mSet') refresh(); }
  function askName(title, v) { $('nmTitle').textContent = title; $('nmInput').value = v || ''; open('mName'); setTimeout(() => $('nmInput').select(), 30); return new Promise((r) => { nmRes = r; }); }
  $('nmOk').onclick = () => { const v = $('nmInput').value.trim(); if (!v) { toast('名前を入れてください', true); return; } const r = nmRes; nmRes = null; close('mName'); if (r) r(v); };
  $('nmInput').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) $('nmOk').click(); };
  document.querySelectorAll('.modal-overlay').forEach((m) => { let down = null; m.addEventListener('pointerdown', (e) => { down = e.target; }); m.addEventListener('click', (e) => { if ((e.target === m && (down === m || !e.isTrusted)) || e.target.closest('[data-close]')) close(m.id); down = null; }); });
  $('confirmOverlay').addEventListener('click', (e) => { if (e.target === $('confirmOverlay')) endAsk(false); });
  function topLayer() { if ($('confirmOverlay').classList.contains('is-open')) return 'confirm'; const a = ['mName', 'mShot', 'mAi', 'mPlan', 'mMs', 'mChar', 'mSet', 'mOut'].find((id) => $(id).classList.contains('is-open')); return a || ($('edit').classList.contains('is-active') ? 'edit' : ''); }
  function back() { const t = topLayer(); if (!t) return false; if (t === 'confirm') endAsk(false); else if (t === 'edit') goHome(); else close(t); return true; }
  window.SideOpsBackLayers = '.modal-overlay.is-open, .confirm-overlay.is-open, #edit.is-active';
  window.SideOpsBack = back;
  async function copy(text, label) {
    let ok = false; try { await navigator.clipboard.writeText(text); ok = true; } catch (_) { const t = document.createElement('textarea'); t.value = text; t.style.cssText = 'position:fixed;opacity:0'; document.body.appendChild(t); t.select(); try { ok = document.execCommand('copy'); } catch (e) { ok = false; } t.remove(); }
    toast(ok ? `${label}をコピーしました` : 'コピーできませんでした。文字を選んでコピーしてください', !ok);
  }
  function saveFile(blob, name) { const u = URL.createObjectURL(blob), a = document.createElement('a'); a.href = u; a.download = name; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 60000); }
  const fname = (s) => (C.cleanName(s) || 'comic').replace(/[\\/:*?"<>|.\s]+/g, '_').slice(0, 50);

  /* ===================== 作品の状態 ===================== */
  let works = [], w = null, pi = 0, ki = 0, slot = '', sel = '', undo = [], lastTag = '', lastAt = 0, saveT = 0, dirty = false;
  const page = () => w && w.pages[pi], panel = () => page() && page().panels[ki], nameOf = (id) => (w.chars.find((c) => c.id === id) || { name: '？' }).name;
  function edit(fn, tag) { // 作品を変える入口。同じ tag が続く間（文字入力など）は控えを1つにまとめる
    const now = Date.now(); if (!tag || tag !== lastTag || now - lastAt > 2500) { undo.push(JSON.stringify(w)); if (undo.length > 40) undo.shift(); } lastTag = tag || ''; lastAt = now;
    fn(); w.updatedAt = now; later(); $('eUndo').disabled = false;
  }
  function later() { dirty = true; clearTimeout(saveT); saveT = setTimeout(flush, 500); }
  async function flush() {
    clearTimeout(saveT); if (!w || !dirty) return true; dirty = false; const rec = JSON.parse(JSON.stringify(w));
    try { await putOne(db, 'works', rec); return true; } catch (e) { dirty = true; toast('保存できませんでした。端末の空き容量を確かめてください（' + (e && e.message || e) + '）', true); return false; }
  }
  addEventListener('pagehide', flush); document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
  const fixLayers = (x) => { x.pages.forEach((p) => { if (p.built) p.built.layers = p.built.layers.map(C.normLayer).filter(Boolean); }); return x; };
  function fixSel() { pi = clamp(pi, 0, Math.max(0, w.pages.length - 1)); ki = clamp(ki, 0, Math.max(0, (page() ? page().panels.length : 1) - 1)); const k = panel(); if (k && !K.slots(w, k, pi, ki).some((s) => s.key === slot)) slot = K.slots(w, k, pi, ki)[0].key; if (!k) slot = ''; }
  $('eUndo').onclick = () => { const s = undo.pop(); if (!s) return; const st = w.step; w = fixLayers(K.normWork(JSON.parse(s))); w.step = st; w.updatedAt = Date.now(); lastTag = ''; later(); sel = ''; P.guideKeys.clear(); refresh(); toast('ひとつ前に戻しました'); };

  /* ===================== 絵 ===================== */
  const missing = new Set();
  function idsIn(o, out) { out = out || new Set(); if (Array.isArray(o)) o.forEach((x) => idsIn(x, out)); else if (o && typeof o === 'object') Object.keys(o).forEach((k) => { if ((k === 'blobId' || k === 'src') && typeof o[k] === 'string' && /^b_/.test(o[k])) out.add(o[k]); else idsIn(o[k], out); }); return out; }
  async function need(ids) { // 絵をメモリに読む
    for (const id of ids) { if (!id || C.imgCache.has(id) || missing.has(id)) continue; const r = await getOne(wdb, 'blobs', id).catch(() => null); if (!r || !r.blob) { missing.add(id); continue; } try { C.imgCache.set(id, await C.loadImg(r.blob)); } catch (_) { missing.add(id); } }
  }
  function forget(keep) { [...C.imgCache.keys()].forEach((id) => { if (/^b_/.test(id) && !(keep && keep.has(id))) { const c = C.imgCache.get(id); if (c.url) URL.revokeObjectURL(c.url); C.imgCache.delete(id); [...C.aaCache.keys()].forEach((a) => { if (a.startsWith(id + '|')) C.aaCache.delete(a); }); } }); }
  async function needPage(p) { const ids = idsIn([p.panels.map((k) => [k.img, k.parts]), p.built && p.built.layers]); if ([...C.imgCache.keys()].filter((x) => /^b_/.test(x)).length > 50) forget(ids); await need(ids); }
  const urlOf = (id) => { const c = C.imgCache.get(id); return c && c.url || ''; };
  async function addBlob(blob, width, height) { const id = K.uid('b_'); await putOne(wdb, 'blobs', { id, workId: w.id, blob, w: width, h: height, at: Date.now() }); return id; }
  async function importPic(file) { const r = await C.readImageFile(file), id = await addBlob(r.blob, r.w, r.h); C.imgCache.set(id, { img: r.img, url: r.url }); return { blobId: id, w: r.w, h: r.h, name: C.cleanName(r.name || '') }; }
  // 背景を抜いて、人物のまわりの余白を切り落とす（頭の位置でそろえて並べるため）
  async function cutPic(src, cut) {
    await need([src.blobId]); const im = C.imgCache.get(src.blobId); if (!im) throw new Error('元の絵がこの端末にありません');
    const c = document.createElement('canvas'); c.width = src.w; c.height = src.h; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(im.img, 0, 0, src.w, src.h);
    const d = g.getImageData(0, 0, src.w, src.h); SideOpsCutout.cutBackground(d, { key: cut.key, color: cut.color, strength: cut.strength, flood: cut.flood, erode: cut.erode }, Math.max(1, Math.min(src.w, src.h) / 1000));
    let x0 = src.w, y0 = src.h, x1 = -1, y1 = -1, solid = 0; for (let y = 0; y < src.h; y++) for (let x = 0; x < src.w; x++) if (d.data[(y * src.w + x) * 4 + 3] > 24) { solid++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    if (x1 < 0) throw new Error('全部消えてしまいました。背景の色か強さを変えてください');
    g.putImageData(d, 0, 0); const m = 2; x0 = Math.max(0, x0 - m); y0 = Math.max(0, y0 - m); x1 = Math.min(src.w, x1 + m + 1); y1 = Math.min(src.h, y1 + m + 1);
    const o = document.createElement('canvas'); o.width = x1 - x0; o.height = y1 - y0; o.getContext('2d').drawImage(c, -x0, -y0); const b = await C.canvasToBlob(o, 'image/png'), id = await addBlob(b, o.width, o.height); C.imgCache.set(id, await C.loadImg(b));
    return { pic: { blobId: id, w: o.width, h: o.height, name: src.name, src: src.blobId, cut: Object.assign({}, cut), sw: src.w, sh: src.h }, plain: solid > src.w * src.h * 0.97 };
  }
  const setPic = (k, key, pic) => { if (key) { if (pic) k.parts[key] = pic; else delete k.parts[key]; } else k.img = pic; };
  const getPic = (k, key) => (key ? k.parts[key] || null : k.img);
  function swapPic(k, key, pic) { const old = getPic(k, key); if (old && old.blobId !== (pic && pic.blobId)) k.alts = [Object.assign({}, old, { slot: key })].concat(k.alts.filter((a) => a.blobId !== old.blobId)).slice(0, K.MAX.alts); if (pic) k.alts = k.alts.filter((a) => a.blobId !== pic.blobId); setPic(k, key, pic); }
  async function makePic(k, key, file) { // 絵を読み、人物の枠なら背景を抜く
    const src = await importPic(file); if (!key || key === 'bg') return { pic: src };
    const r = await cutPic(src, { key: 'auto', color: K.BGS[(w.chars.find((c) => c.id === key) || { bg: 'green' }).bg][2], strength: 50, erode: 1, flood: true }); return r;
  }
  async function putPic(k, key, file) {
    await busy('絵を入れています…');
    try { const r = await makePic(k, key, file); edit(() => swapPic(k, key, r.pic)); toast(r.plain ? '絵を入れましたが、背景がほとんど抜けていません。下の［背景の抜き方］で直せます' : '絵を入れました', r.plain); } catch (e) { toast('入れられませんでした：' + (e.message || e), true); } finally { busy(''); } refresh();
  }
  async function putMany(files) { // ファイル名（p01_k02 など）でまとめて入れる
    const list = [], skip = []; [...files].slice(0, 300).forEach((f) => {
      const a = K.parseName(f.name), k = a && w.pages[a.pi] && w.pages[a.pi].panels[a.ki]; if (!a) { skip.push(`${f.name}：名前から、どのコマか分かりません`); return; } if (!k) { skip.push(`${f.name}：${a.pi + 1}ページ ${a.ki + 1}コマ目はありません`); return; }
      const s = K.slots(w, k, a.pi, a.ki), t = a.part === 'bg' ? 'bg' : a.part ? (k.chars[+a.part.slice(1) - 1] || {}).id : ''; if (!s.some((x) => x.key === (t || ''))) { skip.push(`${f.name}：このコマは「${k.mode === 'split' ? 'ひとりずつ' : '一緒に'}描く」になっています`); return; } list.push({ f, k, t: t || '' });
    });
    const over = list.filter((x) => getPic(x.k, x.t)).length;
    if (!list.length) { await ask('入れられる絵がありませんでした。\n\n' + skip.slice(0, 8).join('\n') + '\n\nファイル名を p01_k02 のように（1ページ目の2コマ目）してください。', '分かりました'); return; }
    if ((over || skip.length) && !(await ask(`${list.length} 枚を入れます。` + (over ? `\nそのうち ${over} 枚は、今の絵と入れ替わります（前の絵は「前の絵」に残ります）。` : '') + (skip.length ? `\n\n入れられないもの ${skip.length} 枚：\n` + skip.slice(0, 6).join('\n') : ''), '入れる'))) return;
    const done = []; for (let i = 0; i < list.length; i++) { await busy(`絵を入れています…（${i + 1}/${list.length}）`); try { done.push([list[i], await makePic(list[i].k, list[i].t, list[i].f)]); } catch (e) { skip.push(`${list[i].f.name}：${e.message || e}`); } }
    if (done.length) edit(() => done.forEach(([x, r]) => swapPic(x.k, x.t, r.pic))); busy(''); refresh(); toast(`${done.length} 枚入れました` + (skip.length ? `（入れられなかったもの ${skip.length} 枚）` : ''), !done.length);
  }

  /* ===================== 作品の一覧 ===================== */
  let thumbs = [];
  async function loadHome() {
    works = (await getAll(db, 'works')).map((x) => { try { return K.normWork(x); } catch (_) { return null; } }).filter(Boolean).sort((a, b) => b.updatedAt - a.updatedAt);
    thumbs.forEach((u) => URL.revokeObjectURL(u)); thumbs = []; const th = new Map((await getAll(wdb, 'thumbs')).map((t) => [t.id, t.blob]));
    const html = works.map((x) => { const all = K.allPanels(x), ok = all.filter((a) => K.panelReady(x, a.k)).length, b = th.get(x.id); let img = '<span>まだページがありません</span>'; if (b) { const u = URL.createObjectURL(b); thumbs.push(u); img = `<img src="${u}" alt="">`; } else if (all.length) img = '<span>見本はこの端末にありません</span>';
      return `<div class="work" data-id="${esc(x.id)}"><button class="work-open" data-a="open" aria-label="「${esc(x.name)}」を開く">${img}</button><div class="work-info"><b>${esc(x.name)}</b><div class="hint">${x.pages.length}ページ・${all.length}コマ（絵 ${ok}）<br>${new Date(x.updatedAt).toLocaleDateString('ja-JP')}</div><div class="row mt"><button class="btn small" data-a="zip">バックアップ</button><button class="x" data-a="del" aria-label="「${esc(x.name)}」を削除">削除</button></div></div></div>`; }).join('');
    $('homeIn').innerHTML = works.length ? `<div class="row"><span class="hint grow">脚本・キャラ・コンテはほかの端末と同期します。絵はこの端末だけに残るので、大事な作品は［バックアップ］で書き出してください。</span><button class="btn small" id="hSample">見本を開く</button></div><div class="works">${html}</div>`
      : `<div class="empty"><h2>物語から、漫画のページまで</h2><p>脚本を書く → コンテを切る → 絵を用意する → ページに組む、の順に進めます。</p><div class="row"><button class="btn primary big" id="hNew2">新しい漫画</button><button class="btn big" id="hSample">見本を開く</button></div></div>`;
    $('hSample').onclick = async () => { const s = K.sample(); await putOne(db, 'works', s); openWork(s.id); }; if ($('hNew2')) $('hNew2').onclick = newWork;
  }
  async function newWork() { const n = await askName('新しい漫画の題名', ''); if (!n) return; const x = K.normWork({ name: n }); await putOne(db, 'works', x); openWork(x.id); }
  $('hNew').onclick = newWork;
  $('homeIn').addEventListener('click', async (e) => {
    const b = e.target.closest('[data-a]'), r = b && b.closest('.work'); if (!r) return; const x = works.find((y) => y.id === r.dataset.id); if (!x) return;
    if (b.dataset.a === 'open') openWork(x.id); if (b.dataset.a === 'zip') backup(x);
    if (b.dataset.a === 'del') {
      if (!(await ask(`「${x.name}」を削除します。絵も一緒に消え、元に戻せません。\n残しておきたいときは、先に［バックアップ］で書き出してください。`, '削除する', true))) return;
      await delOne(db, 'works', x.id); await delOne(wdb, 'thumbs', x.id); for (const o of await tx(wdb, 'blobs', 'readonly', (s) => s.getAllKeys())) { const q = await getOne(wdb, 'blobs', o); if (q && q.workId === x.id) await delOne(wdb, 'blobs', o); } await loadHome(); toast('削除しました');
    }
  });
  async function openWork(id) {
    const r = await getOne(db, 'works', id); if (!r) { toast('作品が見つかりません', true); loadHome(); return; }
    w = fixLayers(K.normWork(r)); pi = ki = 0; slot = sel = ''; undo = []; dirty = false; missing.clear(); forget(); P.guideKeys.clear(); $('eUndo').disabled = true;
    $('home').classList.remove('is-active'); $('edit').classList.add('is-active'); refresh();
    try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (_) { /* 何もしない */ }
  }
  async function goHome() {
    if (!w) return; const x = w; if (!(await flush())) return;
    try { const p = x.pages[0]; if (p && p.panels.length) { await needPage(p); const b = p.built || P.build(x, p, null, true), Ls = P.withGuide(x, p, b.layers, !p.built), { W, H } = P.pageSize(x), c = document.createElement('canvas'), s = 360 / W; c.width = 360; c.height = Math.round(H * s); const g = c.getContext('2d'); g.scale(s, s); await C.ensureFonts(Ls, 1500); P.draw(g, x, p, Ls); await putOne(wdb, 'thumbs', { id: x.id, blob: await C.canvasToBlob(c, 'image/jpeg', 0.82) }); } } catch (_) { /* 見本は次に作る */ }
    w = null; undo = []; forget(); $('edit').classList.remove('is-active'); $('home').classList.add('is-active'); loadHome();
  }
  $('eBack').onclick = back; $('eName').onclick = async () => { const n = await askName('題名', w.name); if (n) { edit(() => { w.name = n; }); refresh(); } };

  /* ---------- バックアップ（ZIP） ---------- */
  async function backup(x) {
    await busy('バックアップを作っています…');
    try {
      const files = [{ name: 'work.json', data: new TextEncoder().encode(JSON.stringify({ kind: 'comicworks', v: 1, work: x }, null, 1)) }]; let lost = 0, total = 0;
      for (const id of idsIn(x)) { const r = await getOne(wdb, 'blobs', id); if (!r || !r.blob) { lost++; continue; } total += r.blob.size; if (total > 1.5e9) throw new Error('絵が多すぎます（1.5GBまで）'); files.push({ name: `images/${id}.${/jpe?g/.test(r.blob.type) ? 'jpg' : /webp/.test(r.blob.type) ? 'webp' : 'png'}`, data: new Uint8Array(await r.blob.arrayBuffer()) }); }
      const z = SideOpsFiles.zipStore(files); saveFile(z instanceof Blob ? z : new Blob([z], { type: 'application/zip' }), `${fname(x.name)}_backup.zip`); toast(lost ? `書き出しました。この端末にない絵が ${lost} 枚あり、それは入っていません` : 'バックアップを書き出しました', !!lost);
    } catch (e) { toast('書き出せませんでした：' + (e.message || e), true); } finally { busy(''); }
  }
  $('hImport').onclick = () => $('fZip').click();
  $('fZip').onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f) return; await busy('読み込んでいます…');
    try {
      const z = await SideOpsFiles.unzipEntries(f, 3000), j = z.get('work.json'); if (!j) throw new Error('COMICWORKS のバックアップではありません');
      const o = JSON.parse(new TextDecoder().decode(await SideOpsFiles.zipData(j, 60e6))); if (o.kind !== 'comicworks' || !o.work) throw new Error('COMICWORKS のバックアップではありません');
      const nid = K.uid('cw_'), map = new Map();
      for (const [n, ent] of z) { const m = n.match(/^images\/(b_[\w-]+)\.(png|jpg|webp)$/); if (!m) continue; const b = new Blob([await SideOpsFiles.zipData(ent, 40e6)], { type: m[2] === 'jpg' ? 'image/jpeg' : 'image/' + m[2] }), im = await C.loadImg(b).catch(() => null); if (!im) continue; URL.revokeObjectURL(im.url); const id = K.uid('b_'); await putOne(wdb, 'blobs', { id, workId: nid, blob: b, w: im.img.naturalWidth, h: im.img.naturalHeight, at: Date.now() }); map.set(m[1], id); }
      const re = (v) => { if (Array.isArray(v)) return v.map(re); if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, q]) => [k, (k === 'blobId' || k === 'src') && map.has(q) ? map.get(q) : re(q)])); return v; };
      const x = fixLayers(K.normWork(re(o.work))); x.id = nid; if (works.some((y) => y.name === x.name)) x.name += '（読み込み）'; await putOne(db, 'works', x); await loadHome(); toast(`「${x.name}」を読み込みました（絵 ${map.size} 枚）`);
    } catch (err) { toast('読み込めませんでした：' + (err.message || err), true); } finally { busy(''); }
  };

  /* ===================== 画面の骨組み ===================== */
  function refresh() {
    if (!w) return; fixSel(); $('eName').textContent = w.name; $('eUndo').disabled = !undo.length; const all = heads(), none = w.step > 0 && !all.length; $('body').className = 'body' + (w.step === 0 ? ' story' : none ? ' none' : '');
    if (w.step === 0) return story(); if (none) return first(); rail();
    if (w.step === 1) conte(); else if (w.step === 2) mats(); else pages();
  }
  function heads() { // 上の4段階の帯
    const all = K.allPanels(w), ok = all.filter((a) => K.panelReady(w, a.k)).length, built = w.pages.filter((p) => p.built).length, lines = w.script.trim() ? K.readScript(w.script).length : 0;
    $('steps').innerHTML = [['物語', lines ? `${lines}行・キャラ ${w.chars.length}人` : '脚本とキャラ'], ['コンテ', all.length ? `${w.pages.length}ページ・${all.length}コマ` : 'コマを割る'], ['素材', all.length ? `絵 ${ok} / ${all.length}コマ` : '絵を用意する'], ['ページ', all.length ? `${built} / ${w.pages.length}ページ` : '組んで仕上げる']].map((s, i) => `<button data-step="${i}" class="${w.step === i ? 'is-on' : ''}"${w.step === i ? ' aria-current="step"' : ''}><b>${i + 1} ${s[0]}</b><small>${esc(s[1])}</small></button>`).join(''); return all;
  }
  $('steps').onclick = (e) => { const b = e.target.closest('[data-step]'); if (b) go(+b.dataset.step); };
  function go(s) { w.step = s; sel = ''; later(); $('body').scrollTop = 0; $('side').scrollTop = 0; refresh(); }
  function rail() {
    const { W, H } = P.pageSize(w), m = W * 0.06, g = W * 0.02;
    $('rail').innerHTML = w.pages.map((p, i) => `<button class="pg ${i === pi ? 'is-on' : ''}" data-pg="${i}" aria-label="${i + 1}ページ目"><svg viewBox="0 0 ${W} ${H}">${K.layout(p.panels, W, H, m, g).map((q, j) => `<polygon points="${q.map((x) => x.map(Math.round).join(',')).join(' ')}" fill="${K.panelReady(w, p.panels[j]) ? '#8fd6c8' : '#eef1f4'}" stroke="#4b5866" stroke-width="${W * 0.012}"/>`).join('')}</svg>${i + 1}</button>`).join('') + (w.step === 1 ? '<button class="btn small" data-pg="add">＋ページ</button>' : '');
  }
  $('rail').onclick = (e) => { const b = e.target.closest('[data-pg]'); if (!b) return; if (b.dataset.pg === 'add') { if (w.pages.length >= K.MAX.pages) { toast(`${K.MAX.pages} ページまでです`, true); return; } edit(() => w.pages.splice(pi + 1, 0, K.normPage({ g: page() ? page().g : 0, panels: [{ size: 'large', shot: 'wide' }] }))); pi++; } else pi = +b.dataset.pg; ki = 0; sel = ''; refresh(); };

  /* ===================== 1 物語 ===================== */
  const face = (c, i) => { const u = c.ref && urlOf(c.ref.blobId); return `<span class="face" style="background:${P.TINT[i % P.TINT.length]}">${u ? `<img src="${u}" alt="">` : esc([...c.name][0])}</span>`; };
  const setPages = (el) => { edit(() => { w.opt.pages = clamp(Math.round(+el.value) || 0, 0, 40); }); el.value = w.opt.pages || ''; };
  function story() {
    $('main').innerHTML = `<div class="tools"><button class="btn primary" data-a="ai-script">AIに脚本を書いてもらう</button><button class="btn" data-a="ms">MANUSCRIPT から写す</button><button class="btn" data-a="txt">ファイルから</button><span class="grow"></span><span class="hint" id="stCount"></span></div><div class="story-main"><textarea class="field-textarea" id="script" aria-label="脚本" maxlength="${K.MAX.script}" placeholder="■ 商店街・夕方・雨&#10;ハルが雨やどりをしている。&#10;ハル「……やまないな」&#10;&#10;場面の頭に「■」、セリフは「名前「セリフ」」の形で書くと、コマに分けやすくなります。ふつうの文章でも大丈夫です。">${esc(w.script)}</textarea></div>`;
    const cnt = () => { const r = K.readScript(w.script); $('stCount').textContent = `${w.script.length.toLocaleString()}字・場面 ${r.filter((x) => x.type === 'scene').length}・セリフ ${r.filter((x) => x.type === 'line').length}`; }; cnt();
    $('script').oninput = (e) => { edit(() => { w.script = e.target.value; }, 'script'); cnt(); };
    $('side').innerHTML = `<h3>登場するキャラ</h3><p class="hint">見た目をここで決めておくと、どのコマでも同じ言葉で絵を頼めます。</p><div class="mt">${w.chars.map((c, i) => `<button class="ch-row" data-char="${esc(c.id)}">${face(c, i)}<span><b>${esc(c.name)}</b><small>${esc([c.f.hair, c.f.wear].filter(Boolean).join('・') || 'まだ設定がありません')}</small></span></button>`).join('')}</div><div class="row mt"><button class="btn small" data-a="char-add">＋キャラを足す</button></div>
      <span class="lab">仕上げたいページ数（空なら、AIにおまかせ）</span><div class="row nw"><input class="field-input" style="width:84px" id="oPages" type="number" min="1" max="40" placeholder="おまかせ" value="${w.opt.pages || ''}"><select class="field-select" id="oPer">${opts([['3〜4', '1ページ 3〜4コマ'], ['4〜5', '1ページ 4〜5コマ'], ['5〜6', '1ページ 5〜6コマ']], w.opt.per)}</select></div>
      <button class="btn primary big mt" style="width:100%;margin-top:22px" data-a="next">コンテに進む</button>`;
    $('oPages').onchange = (e) => setPages(e.target); $('oPer').onchange = (e) => edit(() => { w.opt.per = e.target.value; });
    need(w.chars.map((c) => c.ref && c.ref.blobId).filter((x) => x && !C.imgCache.has(x))).then(() => { if (w && w.step === 0 && w.chars.some((c) => c.ref && urlOf(c.ref.blobId)) && !$('side').querySelector('.face img')) story(); });
  }
  $('fTxt').onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (f.size > 2e6) { toast('ファイルが大きすぎます（2MBまで）', true); return; } putScript((await f.text()).replace(/^\uFEFF/, ''), f.name); };
  async function putScript(t, from) { t = t.replace(/\r\n?/g, '\n').trim(); if (!t) { toast('文章が入っていません', true); return false; } if (w.script.trim() && !(await ask(`今の脚本を、${from}の内容に入れ替えます。\n（↶ で戻せます）`, '入れ替える'))) return false; if (t.length > K.MAX.script) toast(`長いので、${K.MAX.script.toLocaleString()} 字までを入れました`, true); edit(() => { w.script = t.slice(0, K.MAX.script); }); refresh(); return true; }

  /* ---------- AI とのやりとり（コピーと貼り付け） ---------- */
  const AI = {
    script: { title: 'AIに脚本を書いてもらう', lead: 'あらすじや書きたい場面を入れて、依頼文をコピーします。返ってきた脚本は、取り込んだあと自由に直せます。', note: 'どんな話にしますか', text: (n) => K.askScript(w, n), read: (t) => { const s = t.trim().replace(/^```\w*\n?|```$/g, '').trim(), r = K.readScript(s); if (!r.length) throw new Error('脚本が空です'); const q = r.filter((x) => x.type === 'line').length; return { msg: `場面 ${r.filter((x) => x.type === 'scene').length}・セリフ ${q}`, notes: q ? [] : ['セリフが見つかりません。答えを全部コピーしたか確かめてください'], apply: () => putScript(s, 'AIの答え') }; } },
    plan: { title: 'AIにコンテを切ってもらう（1 見せ方を決める）', lead: 'いきなりコマを割らず、先に「どこをじっくり見せ、どこを飛ばすか」をAIに決めてもらいます。コンテは、そのあと数ページずつ頼みます。', note: 'とくに見せたい所・頼みたいこと（なくてもかまいません）', text: (n) => K.askPlan(w, n), read: (t) => { const r = K.readPlan(w, t); return { msg: `${r.plan.scenes.length}場面・${r.total}ページを読み取りました`, notes: r.notes, apply: () => { edit(() => { w.plan = r.plan; w.chars = r.chars; w.pages.forEach((p) => { p.g = 0; }); }); refresh(); planModal(); open('mPlan'); return true; } }; } },
    conte: { title: 'AIにコンテを切ってもらう', lead: '脚本の全体と、決めた見せ方を一緒に渡します。今回のページだけを、間までていねいに切ってもらいます。', note: 'とくに頼みたいこと（なくてもかまいません）', text: (n) => K.askConte(w, aiG, n), read: (t) => {
      const g = aiG, me = K.planParts(w).find((p) => p.g === g), r = K.readConte(w, t, g), ks = r.pages.flatMap((p) => p.panels), again = K.thin(r.pages, me.to - me.from + 1);
      return { msg: `${r.pages.length}ページ・${ks.length}コマを読み取りました（セリフのないコマ ${ks.filter((k) => !k.lines.length).length}）`, notes: r.notes, again, apply: async () => {
        const rest = w.pages.filter((p) => p.g && p.g !== g), gone = w.pages.filter((p) => !rest.includes(p)).reduce((a, p) => a + p.panels.length, 0);
        if (rest.length + r.pages.length > K.MAX.pages) { toast(`${K.MAX.pages} ページを超えるので、入れられません`, true); return false; }
        if (gone && !(await ask(`今のコンテのうち ${gone} コマを入れ替えます。そこに入れた絵と、手で直したページも外れます。\n（↶ で戻せます）`, '入れ替える'))) return false;
        const i = rest.filter((p) => p.g < g).length; edit(() => { rest.splice(i, 0, ...r.pages); w.pages = rest; w.chars = r.chars; w.step = 1; }); pi = i; ki = 0; sel = ''; refresh();
        if (K.planParts(w).every((p) => p.done)) { close('mPlan'); const lost = K.lostLines(w, w.pages).length; toast('コンテがそろいました。気になるコマを押して直せます' + (lost ? `（脚本から省いたセリフ ${lost} 個）` : '')); } else { planModal(); toast('取り込みました。続きを頼めます'); } return true;
      } };
    } },
    chars: { title: 'キャラの見た目を英語にしてもらう', lead: '日本語の設定を、絵を頼むための英語（タグと英文）に直してもらいます。もう書いてある項目・固定した項目は変わりません。', note: 'とくに頼みたいこと（なくてもかまいません）', text: (n) => K.askChars(w, n), read: (t) => { const r = K.readChars(w, t); return { msg: `${r.chars.length}人分を読み取りました`, notes: r.notes, apply: () => { edit(() => { w.chars = r.chars; }); refresh(); if ($('mChar').classList.contains('is-open')) charModal(); return true; } }; } },
    panels: { title: '足りない英語をAIに頼む', lead: '英語がまだないコマと、絵の内容を直したコマだけを、24コマずつ頼みます。ほかのコマは変わりません。', note: '', text: () => K.askPanels(w), read: (t) => { const r = K.readPanels(w, t); return { msg: `${r.n}コマ分を読み取りました`, notes: r.notes, apply: () => { if (!r.n) { toast('入れるものがありません', true); return false; } edit(() => { w.pages = r.pages; }); refresh(); return true; } }; } },
  };
  let aiKind = '', aiRes = null, aiNotes = {}, aiG = 0;
  const span = (p) => (p.from === p.to ? `${p.from}ページ目` : `${p.from}〜${p.to}ページ`);
  function planModal() { // 場面ごとのページ数・ねらい・間と、何回に分けて頼むか
    const parts = K.planParts(w), next = parts.find((p) => !p.done), old = w.plan.sig && w.plan.sig !== K.scriptSig(w), P0 = w.plan, row = (l, t) => (t ? `<p><b>${l}</b>${esc(t)}</p>` : '');
    $('planForm').innerHTML = `<p>${esc(P0.aim)}</p><p class="hint">全部で ${parts.length ? parts[parts.length - 1].to : 0} ページ。答えが薄くならないように、${parts.length} 回に分けて頼みます。</p>${old ? '<p class="warn">見せ方を決めたあとで、脚本が変わっています。大きく変えたときは、決め直してください。</p>' : ''}
      ${parts.map((p) => `<div class="part ${p === next ? 'next' : ''}"><div class="row"><b class="grow">${span(p)} ${p.done ? '<span class="ok">済み</span>' : ''}</b><button class="btn small ${p === next ? 'primary' : ''}" data-part="${p.g}">${p.done ? '切り直す' : 'コンテを頼む'}</button></div>${p.scenes.map((s) => `<div class="sc"><b>${esc(s.name)}${s.weight === 'ふつう' ? '' : `（${s.weight}）`}</b><label class="row nw"><input class="field-input" type="number" min="1" max="20" style="width:64px" data-pn="${P0.scenes.indexOf(s)}" value="${s.pages}">ページ</label>${row('ねらい', s.aim)}${row('間', s.ma)}${row('終わり方', s.end)}</div>`).join('')}</div>`).join('')}
      ${P0.cut.length || P0.left ? `<details class="mt"><summary>切った所・次の回に回した所</summary><ul class="notes">${P0.cut.concat(P0.left ? ['次の回：' + P0.left] : []).map((t) => `<li>${esc(t)}</li>`).join('')}</ul></details>` : ''}
      <div class="foot"><button class="btn" data-a="ai-plan">見せ方から決め直す</button><button class="btn" data-close>閉じる</button></div>`;
  }
  $('planForm').addEventListener('change', (e) => { const i = e.target.dataset.pn; if (i === undefined) return; const s = w.plan.scenes[+i], v = clamp(Math.round(+e.target.value) || s.pages, 1, 20); if (w.plan.scenes.reduce((a, x) => a + x.pages, 0) - s.pages + v > K.MAX.pages) toast(`合わせて ${K.MAX.pages} ページまでです`, true); else edit(() => { s.pages = v; }); planModal(); });
  $('planForm').addEventListener('click', (e) => { const b = e.target.closest('[data-part]'); if (b) { aiG = +b.dataset.part; openAi('conte'); } });
  function aiOpt() { // 見せ方を決めるときだけ：ページ数と目安
    if (aiKind !== 'plan') { $('aiOpt').innerHTML = ''; return; } const e = K.estPages(w), few = w.opt.pages && w.opt.pages < e[0];
    $('aiOpt').innerHTML = `<label class="lab" for="aiPages">ページ数（空なら、AIにおまかせ）</label><div class="row"><input class="field-input" id="aiPages" type="number" min="1" max="40" placeholder="おまかせ" style="width:110px" value="${w.opt.pages || ''}"><span class="${few ? 'warn' : 'hint'}">${few ? `この脚本を全部見せるには ${e[0]}〜${e[1]} ページくらい要ります。見せる場面を、AIに選んでもらいます` : `この脚本なら ${e[0]}〜${e[1]} ページくらいが目安です`}</span></div>`;
    $('aiPages').onchange = (ev) => { setPages(ev.target); aiOpt(); aiText(); };
  }
  function openAi(kind) {
    if (kind === 'conte' && !aiG) kind = 'plan';
    if ((kind === 'plan' || kind === 'conte') && !w.script.trim()) { toast('先に「1 物語」で脚本を書いてください', true); return; } if (kind === 'chars' && !w.chars.length) { toast('先にキャラを足してください', true); return; }
    aiKind = kind; aiRes = null; const a = AI[kind]; $('aiTitle').textContent = a.title; if (kind === 'conte') { const m = K.planParts(w).find((p) => p.g === aiG); $('aiTitle').textContent = `コンテを頼む（${span(m)}）`; } aiOpt(); $('aiLead').textContent = a.lead; $('aiNoteLab').textContent = a.note; $('aiNote').hidden = $('aiNoteLab').hidden = !a.note; $('aiNote').value = aiNotes[w.id + kind + (kind === 'conte' ? aiG : '')] || ''; $('aiPaste').value = ''; aiRead(); aiText(); open('mAi');
  }
  function aiText() { const t = AI[aiKind].text($('aiNote').value); $('aiText').textContent = t; $('aiLen').textContent = `${t.length.toLocaleString()}字`; return t; }
  function aiRead() { const t = $('aiPaste').value; aiRes = null; $('aiApply').disabled = true; if (!t.trim()) { $('aiMsg').innerHTML = ''; return; } try { aiRes = AI[aiKind].read(t); $('aiApply').disabled = false; $('aiMsg').innerHTML = `<p class="mt ok">${esc(aiRes.msg)}</p>` + (aiRes.notes.length ? `<ul class="notes">${aiRes.notes.slice(0, 40).map((n) => `<li>${esc(n)}</li>`).join('')}</ul>` : '') + (aiRes.again && aiRes.again.length ? `<p class="warn mt">筋をなぞっているだけかもしれません</p><ul class="notes">${aiRes.again.map((n) => `<li>${esc(n)}</li>`).join('')}</ul><div class="row mt"><button class="btn small" id="aiRetake">直しの頼み方をコピー</button><span class="hint">同じAIの会話に続けて貼り、答えをここに貼り直します。このまま取り込んでもかまいません</span></div>` : ''); if ($('aiRetake')) $('aiRetake').onclick = () => copy(K.askRetake(aiRes.again), '直しの頼み方'); } catch (e) { $('aiMsg').innerHTML = `<p class="warn mt">${esc(e.message || e)}</p>`; } }
  $('aiNote').oninput = () => { aiNotes[w.id + aiKind + (aiKind === 'conte' ? aiG : '')] = $('aiNote').value; aiText(); }; $('aiCopy').onclick = () => copy(aiText(), '依頼文'); $('aiPaste').oninput = aiRead;
  $('aiApply').onclick = async () => { if (aiRes && (await aiRes.apply()) !== false) close('mAi'); };

  /* ---------- MANUSCRIPT から写す（読むだけ。ない DB は作らない） ---------- */
  async function msRead() {
    const d = await new Promise((res) => { let r; const t = setTimeout(() => res(null), 5000), fin = (v) => { clearTimeout(t); res(v); }; try { r = indexedDB.open('sideops_manuscript'); } catch (_) { fin(null); return; } r.onupgradeneeded = () => { try { r.transaction.abort(); } catch (_) { /* 作らずにやめる */ } }; r.onsuccess = () => fin(r.result); r.onerror = () => fin(null); r.onblocked = () => fin(null); });
    if (!d) return null; const q = (s) => (d.objectStoreNames.contains(s) ? tx(d, s, 'readonly', (o) => o.getAll()).catch(() => []) : []); try { return { works: await q('works'), ch: await q('chapters'), lore: await q('lore') }; } finally { d.close(); }
  }
  async function openMs() {
    const d = await msRead(), S = (v) => (typeof v === 'string' ? v : ''), list = d ? d.works.filter((x) => x && typeof x.id === 'string').sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0)) : []; open('mMs');
    if (!list.length) { $('msForm').innerHTML = '<p class="hint">この端末の MANUSCRIPT に作品がありません。COMICWORKS は、MANUSCRIPT がなくても使えます。</p>'; return; }
    $('msForm').innerHTML = `<p class="hint">今の内容を一度だけ写します。あとで MANUSCRIPT を直しても、こちらは変わりません。MANUSCRIPT の中身は変えません。</p><label class="lab" for="msW">作品</label><select class="field-select" id="msW">${opts(list.map((x) => [x.id, S(x.title) || '無題']), '')}</select><div id="msB"></div><div class="foot"><button class="btn" data-close>やめる</button><button class="btn primary" id="msGo">写す</button></div>`;
    const info = () => { const x = list.find((y) => y.id === $('msW').value); return { x, ch: d.ch.filter((c) => c.workId === x.id && S(c.final).trim()).sort((a, b) => (a.order || 0) - (b.order || 0)), pe: d.lore.filter((l) => l.workId === x.id && l.kind === 'person' && S(l.name).trim()) }; };
    const show = () => { const { x, ch, pe } = info(); $('msB').innerHTML = `<span class="lab">写すもの</span>${S(x.plot).trim() ? `<label class="row"><input type="checkbox" value="plot"${ch.length ? '' : ' checked'}>設定とプロット（${S(x.plot).length.toLocaleString()}字）</label>` : ''}${ch.map((c, i) => `<label class="row"><input type="checkbox" value="c${i}"${i ? '' : ' checked'}>${i + 1}章 ${esc(S(c.title))}（${S(c.final).length.toLocaleString()}字）</label>`).join('')}${pe.length ? `<label class="row"><input type="checkbox" value="pe" checked>登場人物 ${pe.length}人（${esc(pe.slice(0, 5).map((p) => p.name).join('・'))}）</label>` : ''}`; };
    $('msW').onchange = show; show();
    $('msGo').onclick = async () => {
      const { x, ch, pe } = info(), on = [...$('msB').querySelectorAll('input:checked')].map((i) => i.value), t = []; if (on.includes('plot')) t.push(S(x.plot).trim()); ch.forEach((c, i) => { if (on.includes('c' + i)) t.push(S(c.final).trim()); }); if (!on.length) { toast('写すものを選んでください', true); return; }
      if (t.length && w.script.trim() && !(await ask('今の脚本を、MANUSCRIPT の内容に入れ替えます。\n（↶ で戻せます）', '入れ替える'))) return;
      let n = 0; edit(() => { if (t.length) w.script = t.join('\n\n').slice(0, K.MAX.script); if (on.includes('pe')) pe.forEach((p) => { if (w.chars.length >= K.MAX.chars || w.chars.some((c) => c.name === p.name.trim())) return; const img = S(p.imgPrompt).trim(); w.chars.push(K.normChar({ name: p.name, f: { memo: S(p.body).slice(0, 1400), tLook: img && !K.hasJa(img) ? img : '' } })); n++; }); });
      close('mMs'); refresh(); toast('写しました' + (n ? `（キャラ ${n}人）` : '') + (t.length && !K.readScript(w.script).some((q) => q.type === 'scene') ? '。小説の文のままでも、コンテを頼めます' : ''));
    };
  }

  /* ===================== キャラ ===================== */
  let cid = '', vid = '';
  function openChars(id) { cid = id || cid || (w.chars[0] || {}).id || ''; vid = ''; charModal(); open('mChar'); need(w.chars.map((c) => c.ref && c.ref.blobId).filter(Boolean)).then(() => { if (w) charModal(); }); }
  async function addChar() { if (w.chars.length >= K.MAX.chars) { toast(`${K.MAX.chars} 人までです`, true); return; } const n = await askName('キャラの名前', ''); if (!n) return; if (w.chars.some((c) => c.name === n)) { toast('同じ名前のキャラがいます', true); return; } const c = K.normChar({ name: n, count: '1girl' }); edit(() => w.chars.push(c)); openChars(c.id); }
  function charModal() {
    const c = w.chars.find((x) => x.id === cid) || w.chars[0]; cid = c ? c.id : ''; $('charList').innerHTML = w.chars.map((x, i) => `<button class="pick ${x === c ? 'is-on' : ''}" data-c="${esc(x.id)}">${face(x, i)}<b>${esc(x.name)}</b></button>`).join('') + '<button class="btn small mt" data-c="+">＋足す</button>';
    if (!c) { $('charForm').innerHTML = '<p class="hint">まだキャラがいません。［＋足す］で作るか、コンテを頼むとAIが脚本から足します。</p>'; return; }
    const v = vid && c.vars.find((x) => x.id === vid); if (!v) vid = '';
    const used = K.allPanels(w).filter((a) => a.k.chars.some((x) => x.id === c.id)).length;
    const field = (d) => { const own = !v || v.f[d.k] !== undefined, val = own ? (v ? v.f : c.f)[d.k] : c.f[d.k], lock = c.lock[d.k]; return `<div><span class="lab row" style="justify-content:space-between"><label for="cf_${d.k}">${d.ja}</label>${v ? `<label class="row" style="gap:4px"><input type="checkbox" data-own="${d.k}"${own ? ' checked' : ''}>変える</label>` : `<button class="x" data-lock="${d.k}" aria-pressed="${!!lock}" title="固定すると、AIの答えでも手でも変わりません">${lock ? '固定中' : '固定する'}</button>`}</span><textarea class="field-textarea" id="cf_${d.k}" data-f="${d.k}" maxlength="${K.MAX.field}"${!own || (!v && lock) ? ' disabled' : ''}${own ? '' : ' style="opacity:.5"'}>${esc(val)}</textarea>${d.en && own && K.hasJa(val) ? '<div class="warn">日本語が混ざっています。英語だけにしてください</div>' : ''}</div>`; };
    $('charForm').innerHTML = `<div class="row nw"><input class="field-input" id="cName" value="${esc(c.name)}" maxlength="40" aria-label="名前"><select class="field-select" id="cCount" style="width:110px" aria-label="性別">${opts(K.COUNTS, c.count)}</select></div>
      <div class="row mt"><button class="chip ${vid ? '' : 'active'}" data-v="">ふだん</button>${c.vars.map((x) => `<button class="chip ${x.id === vid ? 'active' : ''}" data-v="${esc(x.id)}">${esc(x.name)}</button>`).join('')}<button class="chip" data-v="+">＋別の姿</button></div>${v ? `<div class="row mt"><span class="hint grow">ふだんと違うところだけ［変える］に印を付けます。</span><button class="btn small" id="vName">名前</button><button class="btn small danger" id="vDel">この姿を消す</button></div>` : ''}
      <div class="two mt">${K.FIELDS.filter((d) => !d.en).map(field).join('')}</div>
      <div class="ai-step mt"><div class="row"><h4 class="grow">絵を頼むときの英語</h4><button class="btn small" data-a="ai-chars">AIに英語にしてもらう</button></div><div class="two">${K.FIELDS.filter((d) => d.en).map(field).join('')}</div></div>
      ${v ? '' : `<div class="ai-step"><div class="row" style="align-items:flex-start">${c.ref ? (urlOf(c.ref.blobId) ? `<img src="${urlOf(c.ref.blobId)}" alt="基準の絵" style="height:110px;border-radius:8px">` : '<span class="hint">基準の絵はこの端末にありません</span>') : ''}<div class="grow"><b>基準の絵</b><p class="hint">いちばん似ている絵を1枚置いておくと、Nano Banana などに一緒に渡せます。</p><div class="row mt"><button class="btn small" data-a="ref">${c.ref ? '替える' : '選ぶ'}</button>${c.ref ? '<button class="btn small" data-a="ref-save">保存する</button><button class="btn small" data-a="ref-del">外す</button>' : ''}</div></div></div>
      <label class="lab" for="cBg">ひとりずつ描くときの背景の色（服や髪と違う色に）</label><select class="field-select" id="cBg">${opts(Object.entries(K.BGS).map(([k, x]) => [k, x[0]]), c.bg)}</select></div>`}
      <div class="foot"><button class="btn danger" id="cDel">このキャラを消す</button><button class="btn primary" data-close>閉じる</button></div>`;
    $('cName').onchange = (e) => { const n = e.target.value.trim(); if (!n || w.chars.some((x) => x !== c && x.name === n)) { toast(n ? '同じ名前のキャラがいます' : '名前を入れてください', true); e.target.value = c.name; return; } const old = c.name; edit(() => { c.name = n; w.pages.forEach((p) => p.panels.forEach((k) => k.lines.forEach((l) => { if (l.who === old) l.who = n; }))); }); charModal(); };
    $('cCount').onchange = (e) => edit(() => { c.count = e.target.value; }); if ($('cBg')) $('cBg').onchange = (e) => edit(() => { c.bg = e.target.value; });
    $('cDel').onclick = async () => { if (!(await ask(`「${c.name}」を消します。` + (used ? `\n${used} コマに出ているので、そのコマからも外れます。` : '') + '\n（↶ で戻せます）', '消す', true))) return; edit(() => { w.chars = w.chars.filter((x) => x !== c); w.pages.forEach((p) => p.panels.forEach((k) => { k.chars = k.chars.filter((x) => x.id !== c.id); delete k.parts[c.id]; if (!k.chars.length) k.mode = 'one'; })); }); cid = ''; charModal(); };
    if (v) { $('vName').onclick = async () => { const n = await askName('姿の名前', v.name); if (n) { edit(() => { v.name = n; }); charModal(); } }; $('vDel').onclick = async () => { if (!(await ask(`姿「${v.name}」を消します。使っているコマは、ふだんの姿に戻ります。`, '消す', true))) return; edit(() => { c.vars = c.vars.filter((x) => x !== v); w.pages.forEach((p) => p.panels.forEach((k) => k.chars.forEach((x) => { if (x.v === v.id) x.v = ''; }))); }); vid = ''; charModal(); }; }
  }
  $('charList').onclick = (e) => { const b = e.target.closest('[data-c]'); if (!b) return; if (b.dataset.c === '+') addChar(); else { cid = b.dataset.c; vid = ''; charModal(); } };
  $('charForm').addEventListener('input', (e) => { const k = e.target.dataset.f; if (!k) return; const c = w.chars.find((x) => x.id === cid), v = c.vars.find((x) => x.id === vid); edit(() => { (v ? v.f : c.f)[k] = e.target.value; }, 'char' + cid + vid + k); });
  $('charForm').addEventListener('change', (e) => { const k = e.target.dataset.own; if (!k) return; const c = w.chars.find((x) => x.id === cid), v = c.vars.find((x) => x.id === vid); edit(() => { if (e.target.checked) v.f[k] = c.f[k]; else delete v.f[k]; }); charModal(); });
  $('charForm').addEventListener('click', async (e) => {
    const c = w.chars.find((x) => x.id === cid), l = e.target.closest('[data-lock]'), v = e.target.closest('[data-v]'); if (!c) return;
    if (l) { edit(() => { if (c.lock[l.dataset.lock]) delete c.lock[l.dataset.lock]; else c.lock[l.dataset.lock] = true; }); charModal(); }
    if (v) { if (v.dataset.v !== '+') { vid = v.dataset.v; charModal(); return; } if (c.vars.length >= K.MAX.vars) { toast(`${K.MAX.vars} 個までです`, true); return; } const n = await askName('別の姿の名前（私服・子どものころ など）', ''); if (!n) return; if (c.vars.some((x) => x.name === n) || n === 'ふだん') { toast('同じ名前の姿があります', true); return; } const o = { id: K.uid('va_'), name: n, f: {} }; edit(() => c.vars.push(o)); vid = o.id; charModal(); }
  });
  $('eChars').onclick = () => openChars();

  /* ===================== 構図を選ぶ ===================== */
  const demo = (key, chars) => { const s = K.SHOT_BY.get(key), n = s && s.bg ? 0 : Math.max(chars || 1, s && s.min || 1); return { id: 'demo', shot: key, chars: Array.from({ length: n }, (x, i) => ({ id: 'd' + i })) }; };
  function thumb(cv, key, n) { cv.width = 200; cv.height = 140; P.drawGuide(cv.getContext('2d'), demo(key, n), 200, 140, {}); }
  let shotCb = null;
  function pickShot(now, n, cb) {
    shotCb = cb; const g = {}; K.SHOTS.forEach((s) => (g[s.g] = g[s.g] || []).push(s));
    $('shotList').innerHTML = Object.keys(g).map((t) => `<span class="lab">${t}</span><div class="shots">${g[t].map((s) => `<button data-shot="${s.key}" class="${s.key === now ? 'is-on' : ''}"><canvas></canvas><b>${esc(s.ja)}</b><small>${esc(s.use)}${s.weak && w.opt.model === 'wai' ? '<br><span class="warn">WAI では出にくい</span>' : ''}</small></button>`).join('')}</div>`).join('');
    $('shotList').querySelectorAll('[data-shot]').forEach((b) => thumb(b.querySelector('canvas'), b.dataset.shot, n)); open('mShot');
  }
  $('shotList').onclick = (e) => { const b = e.target.closest('[data-shot]'); if (!b) return; close('mShot'); if (shotCb) shotCb(b.dataset.shot); };
  const shotBtn = (k) => { const s = K.SHOT_BY.get(k.shot); return `<button class="shot-btn ${s ? '' : 'need'}" data-a="shot">${s ? '<canvas id="shotCv"></canvas>' : ''}<span><b>${s ? esc(s.ja) : 'このコマの構図を選んでください'}</b><small>${s ? esc(s.use) : k.shotRaw ? `AIの答えは「${esc(k.shotRaw)}」でした` : ''}</small></span></button>`; };
  const setShot = (k) => pickShot(k.shot, k.chars.length, (key) => { edit(() => { k.shot = key; k.shotRaw = ''; }); refresh(); });

  /* ===================== 紙を描く（2 と 4 で共通） ===================== */
  let cv = null, scale = 1, layers = [], raf = 0, drawNo = 0;
  function mountStage(tools) { $('main').innerHTML = `<div class="tools">${tools}</div><div class="stage" id="stage"><canvas id="cv"></canvas></div>`; cv = $('cv'); sizeStage(); bindStage(); }
  function sizeStage() {
    if (!cv || !cv.isConnected) return; const { W, H } = P.pageSize(w), st = $('stage'), phone = innerWidth <= 900, pad = phone ? 20 : 28, aw = st.clientWidth - pad, ah = phone ? 1e5 : st.clientHeight - pad, cw = Math.max(200, Math.min(aw, ah * W / H)), dpr = Math.min(2, devicePixelRatio || 1);
    cv.style.width = cw + 'px'; cv.style.height = cw * H / W + 'px'; cv.width = Math.round(Math.min(W, cw * dpr)); cv.height = Math.round(cv.width * H / W); scale = cv.width / W;
  }
  addEventListener('resize', () => { if (w && w.step % 2 === 1 && cv && cv.isConnected) { sizeStage(); paint(); } });
  function paint() { cancelAnimationFrame(raf); raf = requestAnimationFrame(paintNow); }
  function paintNow() {
    if (!w || !cv || !cv.isConnected || !page()) return; const p = page(), g = cv.getContext('2d'), isC = w.step === 1; g.setTransform(1, 0, 0, 1, 0, 0); g.clearRect(0, 0, cv.width, cv.height); g.setTransform(scale, 0, 0, scale, 0, 0);
    P.draw(g, w, isC ? Object.assign({}, p, { fx: '' }) : p, P.withGuide(w, p, layers, isC)); g.setTransform(scale, 0, 0, scale, 0, 0); const u = P.pageSize(w).W;
    const box = (L, col) => { g.save(); g.translate(L.x, L.y); g.rotate(L.rot * Math.PI / 180); g.scale(L.scale, L.scale); const b = C.layerBox(L); g.strokeStyle = col; g.lineWidth = u * 0.005 / L.scale; if (L.type === 'panel') g.stroke(C.panelPath(L)); else g.strokeRect(-b.w / 2, -b.h / 2, b.w, b.h); if (C.hasTail(L) && L.tail) { g.fillStyle = col; g.beginPath(); g.arc(L.tail.x, L.tail.y, u * 0.011 / L.scale, 0, 7); g.fill(); } g.restore(); };
    if (isC) { p.panels.forEach((k, i) => { const L = layers.find((x) => x.id === k.id + ':p'); if (!L) return; const b = P.boxOf(L), r = u * 0.018; g.fillStyle = k.shot ? '#10212b' : '#d97a00'; g.beginPath(); g.arc(b.x0 + r * 1.2, b.y0 + r * 1.2, r, 0, 7); g.fill(); g.fillStyle = '#fff'; g.font = `700 ${r * 1.2}px sans-serif`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(String(i + 1), b.x0 + r * 1.2, b.y0 + r * 1.25); if (i === ki) box(L, '#00a894'); }); }
    else { const L = layers.find((x) => x.id === sel); if (L) box(L, '#00a894'); }
  }
  async function showPage(make) { const no = ++drawNo, p = page(); await needPage(p); if (no !== drawNo || !w || page() !== p) return; layers = make(); await C.ensureFonts(layers, 2500); if (no !== drawNo || !w || page() !== p) return; layers = make(); paint(); }
  function at(e) { const r = cv.getBoundingClientRect(), W = P.pageSize(w).W; return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.width * W }; }
  function bindStage() {
    const pts = new Map(); let drag = null, pinch = null;
    const L0 = () => layers.find((x) => x.id === sel), hand = (L) => { const b = page().built; b.hand[L.id] = 1; };
    const touchMode = () => { cv.style.touchAction = w.step === 3 && sel ? 'none' : 'manipulation'; }; touchMode();
    cv.onpointerdown = (e) => {
      const q = at(e); pts.set(e.pointerId, e); if (w.step === 1) return; const L = L0(), slop = P.pageSize(w).W * (e.pointerType === 'mouse' ? 0.004 : 0.02);
      if (pts.size === 2 && L && L.type !== 'panel') { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: L.scale }; drag = null; return; }
      if (pts.size === 2 && L && L.img) { const [a, b] = [...pts.values()]; pinch = { d: Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), s: L.img.s, img: true }; drag = null; return; }
      const h = P.hit(layers, q.x, q.y, slop); let t = h;
      if (L && C.hasTail(L) && L.tail && Math.hypot(q.x - L.x - L.tail.x * L.scale, q.y - L.y - L.tail.y * L.scale) < P.pageSize(w).W * 0.03) { drag = { L, q, tail: Object.assign({}, L.tail) }; }
      else if (t && (t.type !== 'panel' || t.id === sel)) { if (e.pointerType === 'mouse' || t.id === sel) drag = { L: t, q, x: t.x, y: t.y, ox: t.img && t.img.ox, oy: t.img && t.img.oy }; }
      if (drag && drag.L.id !== sel) { sel = drag.L.id; pageSide(); paint(); touchMode(); } if (drag) { try { cv.setPointerCapture(e.pointerId); } catch (_) { /* なくてもよい */ } }
      cv._down = q;
    };
    cv.onpointermove = (e) => {
      if (!pts.has(e.pointerId)) return; pts.set(e.pointerId, e); const L = L0();
      if (pinch && pts.size === 2 && L) { const [a, b] = [...pts.values()], s = pinch.s * Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) / Math.max(10, pinch.d); edit(() => { if (pinch.img) L.img.s = clamp(s, 0.01, 50); else L.scale = clamp(s, 0.05, 20); hand(L); }, 'pinch' + L.id); pinch.moved = true; paint(); return; }
      if (!drag) return; const q = at(e), dx = q.x - drag.q.x, dy = q.y - drag.q.y; if (!drag.on && Math.hypot(dx, dy) * scale < 4) return; drag.on = true; const D = drag.L;
      edit(() => { if (drag.tail) { D.tail.x = drag.tail.x + dx / D.scale; D.tail.y = drag.tail.y + dy / D.scale; } else if (D.type === 'panel') { if (D.img) { D.img.ox = drag.ox + dx; D.img.oy = drag.oy + dy; } } else { D.x = drag.x + dx; D.y = drag.y + dy; const sh = D.type === 'image' && layers.find((x) => x.id === D.id.replace(':c:', ':sh:') && x !== D); if (sh) { if (drag.sx == null) { drag.sx = sh.x; drag.sy = sh.y; } sh.x = drag.sx + dx; sh.y = drag.sy + dy; hand(sh); } } hand(D); }, 'drag' + D.id + drag.q.x); paint();
    };
    const up = (e) => {
      if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId); if (pinch) { if (pts.size < 2) { if (pinch.moved) pageSide(); pinch = null; } drag = null; return; }
      const d = drag; drag = null; if (d && d.on) { pageSide(); return; } if (e.type === 'pointercancel') return; const q = at(e), h = P.hit(layers, q.x, q.y, e.pointerType === 'mouse' ? 0 : P.pageSize(w).W * 0.012);
      if (w.step === 1) { const P0 = P.hit(layers.filter((L) => L.type === 'panel'), q.x, q.y), i = P0 ? page().panels.findIndex((k) => k.id + ':p' === P0.id) : -1; if (i >= 0) { ki = i; conteSide(); paint(); if (innerWidth <= 900) $('side').scrollIntoView({ behavior: 'smooth', block: 'start' }); } return; }
      if ((h ? h.id : '') !== sel) { sel = h ? h.id : ''; if (h) { const i = page().panels.findIndex((k) => h.id.startsWith(k.id + ':')); if (i >= 0) ki = i; } pageSide(); paint(); touchMode(); }
    };
    cv.onpointerup = up; cv.onpointercancel = up;
    cv.onwheel = (e) => { if (w.step !== 3) return; const L = L0(); if (!L) return; const q = at(e), h = P.hit(layers, q.x, q.y); if (!h || h.id !== sel) return; e.preventDefault(); const f = Math.exp(-e.deltaY * 0.0012); edit(() => { if (L.type === 'panel') { if (L.img) { L.img.ox *= f; L.img.oy *= f; L.img.s = clamp(L.img.s * f, 0.01, 50); } } else L.scale = clamp(L.scale * f, 0.05, 20); hand(L); }, 'wheel' + L.id); paint(); };
  }

  /* ===================== 2 コンテ ===================== */
  function first() {
    $('main').innerHTML = `<div class="first"><h2>${w.script.trim() ? '脚本から、コンテを切ります' : '先に脚本を書くと、コンテを切れます'}</h2><p>先に「どこをじっくり見せるか」を決めてから、数ページずつコマを割ります。</p>${w.script.trim() ? '<button class="btn primary big" data-a="ai-conte">AIにコンテを切ってもらう</button><button class="btn" data-a="draft">自分で切る（セリフごとに割った下敷きから）</button>' : '<button class="btn primary big" data-a="to-story">物語を書く</button><button class="btn" data-a="blank">脚本なしで、白いページから始める</button>'}</div>`;
  }
  function conte() { const nx = K.planParts(w).find((p) => !p.done); mountStage(`<button class="btn${nx ? ' primary' : ''}" data-a="ai-conte">${nx ? `続きを頼む（${span(nx)}）` : 'AIに切り直してもらう'}</button><span class="grow"></span><span class="hint">コマを押すと直せます</span>`); conteDraw(); conteSide(); }
  const conteDraw = () => showPage(() => P.build(w, page(), null, true).layers);
  function conteSide() {
    const k = panel(), p = page(), who = [['', 'ナレーション・声だけ']].concat(w.chars.map((c) => [c.name, c.name]));
    if (!k) { $('side').innerHTML = `<h3>${pi + 1}ページ目</h3><p class="hint">コマがありません。</p><div class="row mt"><button class="btn primary" data-a="k-add">コマを足す</button><button class="btn danger" data-a="p-del">このページを消す</button></div>`; return; }
    const shown = new Set(k.chars.map((c) => c.id));
    $('side').innerHTML = `<h3>${pi + 1}ページ ${ki + 1}コマ目</h3>${shotBtn(k)}
      <span class="lab">コマの大きさ</span><div class="row">${Object.entries(K.SIZES).map(([v, l]) => `<button class="chip ${k.size === v ? 'active' : ''}" data-size="${v}">${l}</button>`).join('')}</div>
      <span class="lab">映る人（先に選んだ人が主役）</span><div class="row">${w.chars.map((c) => `<button class="chip ${shown.has(c.id) ? 'active' : ''}" data-who="${esc(c.id)}">${esc(c.name)}</button>`).join('') || '<span class="hint">キャラがいません</span>'}</div>
      ${k.chars.map((c, i) => { const d = w.chars.find((x) => x.id === c.id); return d && d.vars.length ? `<div class="row nw mt"><span>${esc(d.name)}</span><select class="field-select" data-va="${i}">${opts([['', 'ふだんの姿']].concat(d.vars.map((v) => [v.id, v.name])), c.v)}</select></div>` : ''; }).join('')}
      <label class="lab" for="kScene">絵の内容</label><textarea class="field-textarea" id="kScene" maxlength="600">${esc(k.scene)}</textarea>
      <span class="lab">セリフ（読む順）</span>${k.lines.map((l, i) => `<div class="ln"><div class="row nw"><select class="field-select" data-lw="${i}" aria-label="話す人">${opts(who.some((x) => x[0] === l.who) ? who : who.concat([[l.who, l.who]]), l.who)}</select><select class="field-select" data-lt="${i}" aria-label="セリフの種類">${opts(K.LINE_TYPES, l.type)}</select><button class="x" data-lup="${i}" aria-label="前へ"${i ? '' : ' disabled'}>↑</button><button class="x" data-ldel="${i}" aria-label="このセリフを消す">×</button></div><textarea class="field-textarea" data-lx="${i}" maxlength="${K.MAX.text}" aria-label="セリフ">${esc(l.text)}</textarea></div>`).join('')}<button class="btn small mt" data-a="l-add"${k.lines.length >= K.MAX.lines ? ' disabled' : ''}>＋セリフ</button>
      <div class="two"><div><label class="lab" for="kSfx">効果音（、で区切る）</label><input class="field-input" id="kSfx" value="${esc(k.sfx.join('、'))}"></div><div><label class="lab" for="kFx">効果線</label><select class="field-select" id="kFx">${opts(K.FXS, k.fx)}</select></div></div>
      <details><summary>コマ・ページの並び</summary><div class="row"><button class="btn small" data-a="k-up"${ki || pi ? '' : ' disabled'}>${ki ? '前のコマと入れ替え' : '前のページへ送る'}</button><button class="btn small" data-a="k-down"${ki < p.panels.length - 1 || pi < w.pages.length - 1 ? '' : ' disabled'}>${ki < p.panels.length - 1 ? '次のコマと入れ替え' : '次のページへ送る'}</button><button class="btn small" data-a="k-add"${p.panels.length >= K.MAX.panels ? ' disabled' : ''}>このあとにコマを足す</button><button class="btn small danger" data-a="k-del">このコマを消す</button></div><div class="row mt"><button class="btn small" data-a="p-up"${pi ? '' : ' disabled'}>ページを前へ</button><button class="btn small" data-a="p-down"${pi < w.pages.length - 1 ? '' : ' disabled'}>ページを後ろへ</button><button class="btn small danger" data-a="p-del">ページを消す</button></div></details>`;
    if ($('shotCv')) thumb($('shotCv'), k.shot, k.chars.length);
    const re = (fn, tag) => { edit(fn, tag); conteDraw(); };
    $('kScene').oninput = (e) => re(() => { k.scene = e.target.value; }, 'scene' + k.id); $('kFx').onchange = (e) => re(() => { k.fx = e.target.value; });
    $('kSfx').oninput = (e) => re(() => { k.sfx = e.target.value.split(/[、,]/).map((s) => s.trim().slice(0, 30)).filter(Boolean).slice(0, K.MAX.sfx); }, 'sfx' + k.id);
    $('side').querySelectorAll('[data-lx]').forEach((t) => { t.oninput = () => re(() => { k.lines[+t.dataset.lx].text = t.value; }, 'line' + k.id + t.dataset.lx); });
    $('side').querySelectorAll('[data-lw]').forEach((t) => { t.onchange = () => re(() => { k.lines[+t.dataset.lw].who = t.value; }); }); $('side').querySelectorAll('[data-lt]').forEach((t) => { t.onchange = () => re(() => { k.lines[+t.dataset.lt].type = t.value; }); });
    $('side').querySelectorAll('[data-va]').forEach((t) => { t.onchange = () => re(() => { k.chars[+t.dataset.va].v = t.value; }); });
  }
  const conteClick = (e) => {
    const k = panel(), b = e.target.closest('button'); if (!b || !k) return false; const d = b.dataset;
    if (d.size) edit(() => { k.size = d.size; }); else if (d.who) { if (!k.chars.some((c) => c.id === d.who) && k.chars.length >= 6) { toast('1コマに6人までです', true); return true; } edit(() => { const i = k.chars.findIndex((c) => c.id === d.who); if (i >= 0) { k.chars.splice(i, 1); if (!k.chars.length) k.mode = 'one'; } else k.chars.push({ id: d.who, v: '', act: '', en: '' }); }); }
    else if (d.lup) edit(() => { const i = +d.lup, [l] = k.lines.splice(i, 1); k.lines.splice(i - 1, 0, l); }); else if (d.ldel) edit(() => k.lines.splice(+d.ldel, 1)); else return false;
    const y = $('side').scrollTop; refresh(); $('side').scrollTop = y; return true;
  };

  /* ===================== 3 素材 ===================== */
  function ratioOf(k) { const { W, H } = P.pageSize(w), q = K.layout(page().panels, W, H, W * 0.06, W * 0.02)[page().panels.indexOf(k)]; return q ? (q[1][0] - q[0][0]) / (q[2][1] - q[1][1]) : 1; }
  function mats() {
    const p = page(), lack = K.allPanels(w).filter((a) => K.lackEn(a.k)).length;
    $('main').innerHTML = `<div class="tools"><label class="row">絵を頼む相手<select class="field-select" id="oModel" style="width:auto">${opts(K.MODELS, w.opt.model)}</select></label><button class="btn" data-a="imgs">絵をまとめて入れる</button>${lack ? `<button class="btn" data-a="ai-panels">足りない英語をAIに頼む（${lack}コマ）</button>` : ''}<span class="grow"></span><button class="btn small" data-a="all-prompts">全部のプロンプトを保存</button></div><div class="cards" id="cards">${p.panels.map((k, i) => { const r = K.panelReady(w, k); return `<button class="card ${i === ki ? 'is-on' : ''}" data-card="${i}"><span class="top"><b>${i + 1}コマ目</b><span class="${r ? 'ok' : 'ng'}">${r ? '絵あり' : k.mode === 'split' ? `${K.slots(w, k, pi, i).filter((s) => s.pic).length}/${k.chars.length + 1}枚` : '絵なし'}</span></span><span class="pic"><canvas></canvas></span><span class="cap">${esc(k.scene || '（絵の内容なし）')}</span></button>`; }).join('')}</div>`;
    $('oModel').onchange = (e) => { edit(() => { w.opt.model = e.target.value; }); refresh(); };
    const no = ++drawNo; needPage(p).then(async () => { if (no !== drawNo || !w || page() !== p) return; const Ls = P.build(w, p, null, false).layers.filter((L) => L.type !== 'text'), { W } = P.pageSize(w), G = P.withGuide(w, p, Ls, false); document.querySelectorAll('#cards canvas').forEach((c, i) => { const k = p.panels[i], L = k && G.find((x) => x.id === k.id + ':p'); if (!L) return; const b = P.boxOf(L), s = Math.min(320 / (b.x1 - b.x0), 300 / (b.y1 - b.y0)); c.width = (b.x1 - b.x0) * s; c.height = (b.y1 - b.y0) * s; const g = c.getContext('2d'); g.setTransform(s, 0, 0, s, -b.x0 * s, -b.y0 * s); P.draw(g, w, p, G.filter((x) => x.id.startsWith(k.id + ':'))); }); matSide(); });
    matSide();
  }
  function matSide() {
    const k = panel(); if (!k || w.step !== 2) return; const list = K.slots(w, k, pi, ki), s = list.find((x) => x.key === slot) || list[0]; slot = s.key; const q = K.prompt(w, k, slot, ratioOf(k)), pic = s.pic, isC = slot && slot !== 'bg', alts = k.alts.filter((a) => (a.slot || '') === slot), wai = w.opt.model === 'wai', u = pic && urlOf(pic.blobId);
    $('side').innerHTML = `<h3>${pi + 1}ページ ${ki + 1}コマ目の絵</h3><p class="hint">${esc(k.scene)}</p>
      ${k.chars.length > 1 || k.mode === 'split' ? `<div class="row mt"><button class="chip ${k.mode === 'one' ? 'active' : ''}" data-mode="one">一緒に描く</button><button class="chip ${k.mode === 'split' ? 'active' : ''}" data-mode="split">ひとりずつ描く</button></div><p class="hint" style="margin-top:5px">${k.mode === 'split' ? '背景を抜いて、コンテの位置に並べます。抱き合う・手をつなぐコマは、一緒に描くほうがきれいです。' : 'ふたりの見た目が混ざるときは［ひとりずつ描く］にします。'}</p>` : ''}
      ${list.length > 1 ? `<div class="row mt">${list.map((x) => `<button class="chip ${x.key === slot ? 'active' : ''}" data-slot="${esc(x.key)}">${x.pic ? '✓ ' : ''}${esc(x.label)}</button>`).join('')}</div>` : ''}
      <span class="lab">${wai ? 'タグ' : '英文'}（押すと外れます。もう一度押すと戻ります）</span><div class="leg"><span><i style="color:var(--cyan)"></i>キャラの設定</span><span><i style="color:var(--amber)"></i>構図</span><span><i style="color:var(--magenta)"></i>このコマだけ</span><span><i style="color:var(--text-faint)"></i>全部のコマ</span></div>
      <div class="tags" id="tags">${q.parts.map((t, i) => (t.kind === 'brk' ? '<span class="tag brk">— ここから次の人 —</span>' : `<button class="tag ${t.kind}${t.off ? ' off' : ''}" data-tag="${i}" aria-pressed="${!t.off}">${esc(t.t)}</button>`)).join('')}</div>
      <div class="row nw"><input class="field-input" id="tagAdd" placeholder="${wai ? 'タグを足す（英語、カンマ区切り）' : '英文を足す'}"><button class="btn small" data-a="tag-add">足す</button></div>${q.warns.map((t) => `<p class="warn mt">${esc(t)}</p>`).join('')}
      <div class="row mt"><button class="btn primary" data-a="pos">${wai ? 'プロンプトをコピー' : '英文をコピー'}</button>${wai ? '<button class="btn" data-a="neg">ネガティブをコピー</button>' : ''}</div><p class="hint mt">大きさの目安 ${esc(q.size)}　ファイル名 <button class="x" data-a="fname" style="padding:0;text-decoration:underline">${esc(s.file)}</button></p>
      <div class="drop" id="drop">${pic ? (u ? `<img class="prev ${isC ? 'chk' : ''}" src="${u}" alt="入っている絵">` : '<p class="warn">この絵は、この端末にありません（絵は作った端末だけに残ります）</p>') : '<p class="hint" style="margin-bottom:9px">絵を選ぶか、ここに落とすか、Ctrl+V で貼り付けます</p>'}<div class="row" style="justify-content:center"><button class="btn ${pic ? '' : 'primary'}" data-a="img">${pic ? '替える' : '絵を選ぶ'}</button>${pic ? '<button class="btn" data-a="img-off">外す</button>' : ''}</div></div>
      ${isC && pic && pic.cut ? `<details open><summary>背景の抜き方</summary><label class="lab" for="cKey">背景の色</label><select class="field-select" id="cKey">${opts([['auto', '自動で見分ける'], ['pick', '色を選ぶ'], ['white', '白'], ['black', '黒']], pic.cut.key)}</select>${pic.cut.key === 'pick' ? `<input type="color" id="cColor" value="${esc(pic.cut.color)}" aria-label="背景の色">` : ''}<label class="lab" for="cStr">抜く強さ</label><input type="range" id="cStr" min="0" max="100" value="${pic.cut.strength}"><label class="lab" for="cEr">ふちを削る</label><input type="range" id="cEr" min="0" max="3" step="1" value="${pic.cut.erode}"><label class="row mt"><input type="checkbox" id="cFl"${pic.cut.flood ? ' checked' : ''}>外側だけ抜く（服の中の同じ色を残す）</label></details>` : ''}
      ${alts.length ? `<span class="lab">前の絵（押すと入れ替え）</span><div class="alts">${alts.map((a) => `<button data-alt="${esc(a.blobId)}">${urlOf(a.blobId) ? `<img src="${urlOf(a.blobId)}" alt="前の絵">` : '<span class="hint">絵</span>'}</button>`).join('')}</div>` : ''}`;
    const lack = alts.filter((a) => !C.imgCache.has(a.blobId) && !missing.has(a.blobId)); if (lack.length) need(lack.map((a) => a.blobId)).then(matSide);
    const dz = $('drop'); dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('drag'); }; dz.ondragleave = () => dz.classList.remove('drag'); dz.ondrop = (e) => { e.preventDefault(); e.stopPropagation(); dz.classList.remove('drag'); const f = e.dataTransfer.files; if (f.length > 1) putMany(f); else if (f[0]) putPic(k, slot, f[0]); };
    if ($('cKey')) { const key = slot, go2 = async () => { const o = { key: $('cKey').value, color: $('cColor') ? $('cColor').value : pic.cut.color, strength: +$('cStr').value, erode: +$('cEr').value, flood: $('cFl').checked }; await busy('背景を抜いています…'); try { const r0 = await getOne(wdb, 'blobs', pic.src); if (!r0) throw new Error('元の絵がこの端末にありません'); const r = await cutPic({ blobId: pic.src, w: r0.w, h: r0.h, name: pic.name }, o); edit(() => setPic(k, key, r.pic)); } catch (e) { toast(e.message || String(e), true); } finally { busy(''); } refresh(); }; ['cKey', 'cColor', 'cStr', 'cEr', 'cFl'].forEach((i) => { if ($(i)) $(i).onchange = go2; }); }
  }
  const matClick = (e) => {
    const k = panel(), b = e.target.closest('button'); if (!b || !k) return false; const d = b.dataset;
    if (d.mode) { edit(() => { k.mode = d.mode; if (d.mode === 'split' && k.img && !k.parts.bg) k.alts = [Object.assign({}, k.img, { slot: '' })].concat(k.alts.filter((a) => a.blobId !== k.img.blobId)).slice(0, K.MAX.alts); }); slot = K.slots(w, k, pi, ki)[0].key; refresh(); return true; }
    if (d.slot !== undefined) { slot = d.slot; matSide(); return true; }
    if (d.alt) { const a = k.alts.find((x) => x.blobId === d.alt); if (a) { edit(() => swapPic(k, slot, K.normPic(a))); refresh(); } return true; }
    if (d.tag) { const t = K.prompt(w, k, slot, ratioOf(k)).parts[+d.tag]; if (!t) return true; if (t.kind === 'fix') { toast('キャラの見た目は、どのコマも同じになるよう、キャラの画面で直します'); openChars(slot && slot !== 'bg' ? slot : (k.chars[0] || {}).id); return true; } edit(() => { k.off = k.off.includes(t.key) ? k.off.filter((x) => x !== t.key) : k.off.concat(t.key); }); matSide(); return true; }
    return false;
  };
  function addTag() { const k = panel(), v = $('tagAdd').value.trim(), wai = w.opt.model === 'wai'; if (!v) return; if (K.hasJa(v)) { toast('英語で書いてください', true); return; } edit(() => { const c = slot && slot !== 'bg' && k.chars.find((x) => x.id === slot), join = (a, b) => (a ? a + (wai ? ', ' : ' ') : '') + b; if (c) { if (wai) c.act = join(c.act, v); else c.en = join(c.en, v); } else if (wai) k.tags = join(k.tags, v); else k.en = join(k.en, v); K.split(v).forEach((t) => { k.off = k.off.filter((x) => x !== t.toLowerCase()); }); k.enFor = k.scene; }); matSide(); }
  document.addEventListener('paste', (e) => { if (!w || w.step !== 2 || topLayer() !== 'edit' || /TEXTAREA|INPUT/.test(document.activeElement.tagName)) return; const f = [...(e.clipboardData ? e.clipboardData.files : [])].find((x) => /^image\//.test(x.type)); if (f && panel()) { e.preventDefault(); putPic(panel(), slot, f); } });
  document.addEventListener('dragover', (e) => e.preventDefault()); document.addEventListener('drop', (e) => { e.preventDefault(); if (!w || w.step !== 2) return; const f = e.dataTransfer.files, c = e.target.closest && e.target.closest('[data-card]'); if (c && f.length === 1) { ki = +c.dataset.card; fixSel(); putPic(panel(), slot, f[0]); } else if (f.length) putMany(f); });
  $('fImg').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (!f) return; if (fileFor === 'ref') setRef(f); else if (panel()) putPic(panel(), slot, f); }; $('fImgs').onchange = (e) => { const f = [...e.target.files]; e.target.value = ''; if (f.length) putMany(f); };
  let fileFor = ''; async function setRef(f) { const c = w.chars.find((x) => x.id === cid); if (!c) return; await busy('絵を入れています…'); try { const p = await importPic(f); edit(() => { c.ref = p; }); } catch (e) { toast('入れられませんでした：' + (e.message || e), true); } busy(''); charModal(); }
  function savePrompts() { const out = []; w.pages.forEach((p, a) => p.panels.forEach((k, b) => { const was = pi; pi = a; const r = ratioOf(k); pi = was; K.slots(w, k, a, b).forEach((s) => { const q = K.prompt(w, k, s.key, r); out.push(`■ ${s.file}　${a + 1}ページ ${b + 1}コマ目${s.key ? '・' + s.label : ''}　大きさの目安 ${q.size}\n${q.text}${q.neg ? `\n［ネガティブ］\n${q.neg}` : ''}`); }); })); saveFile(new Blob(['\uFEFF' + out.join('\n\n')], { type: 'text/plain' }), `${fname(w.name)}_プロンプト_${K.MODELS[w.opt.model].replace(/\s/g, '')}.txt`); toast(`${out.length} 枚分のプロンプトを保存しました`); }

  /* ===================== 4 ページ ===================== */
  function autoBuild(p, force) { // コンテか絵が変わったページを組み直す。手で直したものは残る
    if (!force && p.built && p.built.sig === K.pageSig(w, p)) return false; p.built = P.build(w, p, p.built, false); return true;
  }
  function pages() {
    mountStage(`<button class="btn primary" data-a="auto">自動で組む</button><button class="btn" data-a="bub-add">＋吹き出し</button><label class="row">ページの色<select class="field-select" id="pFx" style="width:auto">${opts([['', '絵のまま'], ['g', '白黒'], ['tn', '白黒＋網点']], page().fx)}</select></label><span class="grow"></span><span class="hint">押して選ぶ・引いて動かす</span>`);
    $('pFx').onchange = (e) => { edit(() => { page().fx = e.target.value; }); paint(); };
    showPage(() => { const p = page(), was = p.built && p.built.sig; autoBuild(p); if (was !== p.built.sig) later(); return p.built.layers; }).then(() => { if (w && w.step === 3) { pageSide(); rail(); heads(); } }); pageSide();
  }
  async function autoAll() { // 手で直したもの・固定したコマは残して組み直す
    const p = page(), n = p.built ? Object.keys(p.built.hand).filter((x) => x !== 'order').length + Object.keys(p.built.gone).length : 0; await needPage(p); edit(() => autoBuild(p, true)); sel = ''; refresh(); toast(n ? '組み直しました。手で直したところは、そのまま残しています' : '組み直しました');
  }
  function pageSide() {
    const p = page(), b = p.built; if (!b) { $('side').innerHTML = ''; return; } const L = b.layers.find((x) => x.id === sel), k = L && p.panels.find((x) => L.id.startsWith(x.id + ':'));
    const range = (id, l, min, max, step, v) => `<label class="lab" for="${id}">${l}</label><input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${v}">`;
    const order = '<div class="row mt"><button class="btn small" data-a="z-up">手前へ</button><button class="btn small" data-a="z-down">奥へ</button></div>', resetB = L && (b.hand[L.id] && !sel.startsWith('x_')) ? '<button class="btn small" data-a="auto-one">自動の位置に戻す</button>' : '', del = '<button class="btn small danger" data-a="lay-del">消す</button>';
    if (!L) {
      const c = P.check(w, p, pi, (id) => !missing.has(id)), gone = Object.keys(b.gone).length; $('side').innerHTML = `<h3>${pi + 1}ページ目</h3>${c.length ? `<p>確かめるところ ${c.length} 件</p><ul class="notes" style="max-height:none">${c.map((x) => `<li><button data-chk="${x.ki}">${x.ki + 1}コマ目：${esc(x.t)}</button></li>`).join('')}</ul>` : '<p class="ok">このページはそろっています</p>'}<p class="hint mt">吹き出し・人物・絵を押すと、ここで直せます。手で直したところは、組み直しても変わりません。</p>${gone ? `<button class="btn small mt" data-a="ungone">消したもの ${gone} 個を戻す</button>` : ''}`; return;
    }
    if (L.type === 'text') {
      const bub = L.id.includes(':b') || L.id.startsWith('x_'); $('side').innerHTML = `<h3>${bub ? '吹き出し' : '効果音'}</h3><textarea class="field-textarea" id="tText" aria-label="文字">${esc(L.text)}</textarea><p class="hint" style="margin-top:5px">改行した場所で行が変わります${L.id.startsWith('x_') ? '' : '。文字を直すと、コンテも一緒に変わります'}</p>${range('tSize', '文字の大きさ', 10, 160, 1, Math.round(L.st.size * L.scale))}<div class="two"><div><label class="lab" for="tFrame">形</label><select class="field-select" id="tFrame">${opts(C.FRAMES.map((f) => [f.key, f.label]), L.st.frame)}</select></div><div><label class="lab" for="tFont">書体</label><select class="field-select" id="tFont">${opts(C.FONTS.map((f) => [f.key, f.label]), L.st.font)}</select></div></div><div class="row mt"><label class="row"><input type="checkbox" id="tV"${L.st.vertical ? ' checked' : ''}>縦書き</label><label class="row"><input type="checkbox" id="tTail"${L.st.tail ? ' checked' : ''}>しっぽ（先の丸を引いて動かす）</label></div>${range('tRot', '傾き', -45, 45, 1, L.rot)}${order}<div class="row mt">${resetB}${del}</div>`;
    } else if (L.type === 'image') {
      $('side').innerHTML = `<h3>${esc(k ? nameOf(L.id.split(':c:')[1]) : '人物')}</h3>${range('iScale', '大きさ', -2, 2, 0.01, Math.log(L.scale * L.h0 / P.pageSize(w).H * 2))}${range('iRot', '傾き', -45, 45, 1, L.rot)}<div class="row mt"><button class="btn small ${L.flipX ? 'is-on' : ''}" data-a="flip">左右を反転</button>${L.id.includes(':c:') ? `<button class="btn small" data-a="shade">${b.layers.some((x) => x.id === L.id.replace(':c:', ':sh:')) ? '足元の影を消す' : '足元に影を付ける'}</button>` : ''}</div>${order}<div class="row mt">${resetB}${del}</div>`;
    } else if (L.type === 'panel' && k) {
      const pic = L.img, base = pic ? C.coverScale(L, pic.w0, pic.h0) : 1, lock = !!b.hand['lock:' + k.id]; $('side').innerHTML = `<h3>${p.panels.indexOf(k) + 1}コマ目</h3><p class="hint">${esc(k.scene)}</p>${pic ? `${range('pZoom', '絵の大きさ', 0.5, 4, 0.01, pic.s / base)}<p class="hint">絵は、引いて動かせます。</p><label class="lab" for="pcFx">絵の色</label><select class="field-select" id="pcFx">${opts([['', '絵のまま'], ['g', '白黒'], ['tn', '白黒＋網点']], L.fx.tn > 0 ? 'tn' : L.fx.g > 0 ? 'g' : '')}</select>` : '<p class="warn mt">まだ絵がありません。画面の人形は目安で、書き出しには出ません。</p>'}<label class="lab" for="kFx2">効果線</label><select class="field-select" id="kFx2"${lock ? ' disabled' : ''}>${opts(K.FXS, k.fx)}</select><div class="row mt"><button class="btn small" data-a="to-mat">${pic ? '絵を替える' : '絵を用意する'}</button><button class="btn small" data-a="to-conte">コンテで直す</button></div><div class="row mt"><button class="btn small ${lock ? 'is-on' : ''}" data-a="lock" aria-pressed="${lock}">${lock ? '固定中（押すと外れる）' : 'このコマを固定'}</button><button class="btn small" data-a="auto-panel"${lock ? ' disabled' : ''}>このコマを自動に戻す</button></div><p class="hint" style="margin-top:5px">固定すると、コンテや絵を変えても、このコマの中身は変わりません。</p>`;
    }
    const on = (id, fn, ev) => { const x = $(id); if (x) x[ev || 'oninput'] = () => { edit(() => { fn(x); b.hand[L.id] = 1; }, id + L.id); paint(); }; };
    on('tText', (x) => { L.text = x.value.slice(0, 600); const m = L.id.match(/:([bs])(\d+)$/); if (m && k) { const t = x.value.replace(/\n/g, '').trim(); if (t) { if (m[1] === 'b' && k.lines[+m[2]]) k.lines[+m[2]].text = t.slice(0, K.MAX.text); if (m[1] === 's' && k.sfx[+m[2]] !== undefined) k.sfx[+m[2]] = t.slice(0, 30); b.sig = K.pageSig(w, p); } } });
    on('tSize', (x) => { C.scaleSt(L.st, +x.value / (L.st.size * L.scale)); C.scaleTails(L, 1); }); on('tFrame', (x) => { L.st.frame = x.value; if (C.hasTail(L) && !L.tail) L.tail = C.defaultTail(L); }, 'onchange'); on('tFont', (x) => { L.st.font = x.value; C.ensureFonts([L], 4000).then(paint); }, 'onchange'); on('tV', (x) => { L.st.vertical = x.checked; L.text = K.brk(L.text, x.checked ? 7 : 10); $('tText').value = L.text; }, 'onchange'); on('tTail', (x) => { L.st.tail = x.checked; if (x.checked && !L.tail) L.tail = C.defaultTail(L); }, 'onchange'); on('tRot', (x) => { L.rot = +x.value; });
    on('iScale', (x) => { L.scale = clamp(Math.exp(+x.value) / 2 * P.pageSize(w).H / L.h0, 0.01, 50); }); on('iRot', (x) => { L.rot = +x.value; });
    on('pZoom', (x) => { const s = +x.value * C.coverScale(L, L.img.w0, L.img.h0), f = s / L.img.s; L.img.s = s; L.img.ox *= f; L.img.oy *= f; }); on('pcFx', (x) => { L.fx = C.normFx(x.value === 'g' ? { g: 100, c: 108 } : x.value === 'tn' ? { g: 100, tn: Math.max(3, Math.round(P.pageSize(w).W * 0.0045)) } : {}); }, 'onchange');
    if ($('kFx2')) $('kFx2').onchange = (e) => { edit(() => { k.fx = e.target.value; delete b.gone[k.id + ':f']; autoBuild(p, true); }); refresh(); };
  }
  function pageAct(a) {
    const p = page(), b = p.built, L = b && b.layers.find((x) => x.id === sel), k = L && p.panels.find((x) => L.id.startsWith(x.id + ':')); const re = (fn) => { edit(fn); refresh(); };
    if (a === 'auto') autoAll(); else if (a === 'ungone') re(() => { b.gone = {}; autoBuild(p, true); });
    else if (a === 'bub-add') { if (!b) return; const { W, H } = P.pageSize(w), st = C.normSt({ frame: 'oval', font: 'sans', size: 31, pad: 13, lineW: 3, tail: true, vertical: w.opt.vertical }); C.scaleSt(st, W / 1000); const N = C.normLayer({ id: K.uid('x_'), type: 'text', text: 'セリフ', st, x: W / 2, y: H / 2 }); N.tail = C.defaultTail(N); edit(() => b.layers.push(N)); sel = N.id; layers = b.layers; pageSide(); paint(); $('tText').focus(); $('tText').select(); }
    else if (!L) return; else if (a === 'lay-del') { const id = L.id; edit(() => { b.layers = b.layers.filter((x) => x.id !== id && x.id !== id.replace(':c:', ':sh:')); delete b.hand[id]; if (!id.startsWith('x_')) b.gone[id] = 1; }); sel = ''; refresh(); toast('消しました（↶ で戻せます）'); }
    else if (a === 'auto-one') re(() => { delete b.hand[L.id]; delete b.hand[L.id.replace(':c:', ':sh:')]; autoBuild(p, true); }); else if (a === 'auto-panel') re(() => { [b.hand, b.gone].forEach((o) => Object.keys(o).forEach((id) => { if (id.startsWith(k.id + ':')) delete o[id]; })); autoBuild(p, true); });
    else if (a === 'lock') { edit(() => { if (b.hand['lock:' + k.id]) delete b.hand['lock:' + k.id]; else b.hand['lock:' + k.id] = 1; }); refresh(); } else if (a === 'flip') { edit(() => { L.flipX = !L.flipX; b.hand[L.id] = 1; }); pageSide(); paint(); }
    else if (a === 'shade') re(() => { const id = L.id.replace(':c:', ':sh:'), i = b.layers.findIndex((x) => x.id === id); if (i >= 0) { b.layers.splice(i, 1); delete b.hand[id]; b.gone[id] = 1; } else { delete b.gone[id]; b.hand[id] = 1; b.layers.splice(b.layers.indexOf(L), 0, C.normLayer({ id, type: 'image', blobId: P.SHADOW, name: '影', w0: 256, h0: 64, x: L.x, y: L.y + L.h0 * L.scale / 2 * 0.97, scale: L.w0 * L.scale * 1.05 / 256, clip: L.clip, opacity: 0.8 })); } });
    else if (a === 'z-up' || a === 'z-down') { const i = b.layers.indexOf(L), n = i + (a === 'z-up' ? 1 : -1); if (!b.layers[n] || b.layers[n].type === 'panel') { toast(a === 'z-up' ? 'いちばん手前です' : 'いちばん奥です'); return; } edit(() => { b.layers.splice(i, 1); b.layers.splice(n, 0, L); b.hand.order = 1; }); layers = b.layers; paint(); }
    else if (a === 'to-mat') { ki = p.panels.indexOf(k); go(2); } else if (a === 'to-conte') { ki = p.panels.indexOf(k); go(1); }
  }

  /* ===================== ボタンの受け口 ===================== */
  async function act(a) {
    const p = page(), k = panel(), re = (fn) => { edit(fn); refresh(); };
    if (a === 'ai-conte') { if (w.plan && w.script.trim()) { planModal(); open('mPlan'); } else openAi('plan'); } else if (/^ai-/.test(a)) openAi(a.slice(3)); else if (a === 'ms') openMs(); else if (a === 'txt') $('fTxt').click(); else if (a === 'char-add') addChar(); else if (a === 'next') go(1); else if (a === 'to-story') go(0);
    else if (a === 'draft') { const d = K.draftPages(w); if (!d.length) { toast('脚本から読み取れるものがありません', true); return; } edit(() => { w.pages = d; }); pi = ki = 0; refresh(); toast('セリフごとにコマを割りました。大きさや構図を直してください'); }
    else if (a === 'blank') { re(() => { w.pages = [K.normPage({ panels: [{ size: 'large', shot: 'wide' }, { shot: 'bust' }, { shot: 'bust' }] })]; }); }
    else if (a === 'shot') setShot(k); else if (a === 'l-add') { edit(() => k.lines.push({ who: k.chars[0] ? nameOf(k.chars[0].id) : '', type: k.chars[0] ? 'normal' : 'narration', text: '' })); refresh(); const t = $('side').querySelectorAll('[data-lx]'); if (t.length) t[t.length - 1].focus(); }
    else if (a === 'k-add') { re(() => p.panels.splice(p.panels.length ? ki + 1 : 0, 0, K.normPanel({ shot: 'bust' }))); if (p.panels.length > 1) ki++; refresh(); } else if (a === 'k-del') { re(() => p.panels.splice(ki, 1)); toast('コマを消しました（↶ で戻せます）'); }
    else if (a === 'k-up' || a === 'k-down') { const up = a === 'k-up', n = ki + (up ? -1 : 1), q = w.pages[pi + (up ? -1 : 1)]; if (n >= 0 && n < p.panels.length) { edit(() => { p.panels.splice(ki, 1); p.panels.splice(n, 0, k); }); ki = n; } else if (q) { if (q.panels.length >= K.MAX.panels) { toast(`1ページに ${K.MAX.panels} コマまでです`, true); return; } edit(() => { p.panels.splice(ki, 1); if (up) q.panels.push(k); else q.panels.unshift(k); }); pi += up ? -1 : 1; ki = up ? q.panels.length - 1 : 0; } refresh(); }
    else if (a === 'p-up' || a === 'p-down') { const n = pi + (a === 'p-up' ? -1 : 1); edit(() => { w.pages.splice(pi, 1); w.pages.splice(n, 0, p); }); pi = n; refresh(); } else if (a === 'p-del') { if (!(await ask(`${pi + 1}ページ目（${p.panels.length}コマ）を消します。\n（↶ で戻せます）`, '消す', true))) return; re(() => w.pages.splice(pi, 1)); }
    else if (a === 'img') { fileFor = ''; $('fImg').click(); } else if (a === 'imgs') $('fImgs').click(); else if (a === 'img-off') { re(() => swapPic(k, slot, null)); toast('外しました。「前の絵」から戻せます'); } else if (a === 'tag-add') addTag(); else if (a === 'all-prompts') savePrompts();
    else if (a === 'pos' || a === 'neg') { const q = K.prompt(w, k, slot, ratioOf(k)); copy(a === 'pos' ? q.text : q.neg, a === 'pos' ? 'プロンプト' : 'ネガティブ'); } else if (a === 'fname') copy(K.slots(w, k, pi, ki).find((s) => s.key === slot).file, 'ファイル名');
    else if (a === 'ref') { fileFor = 'ref'; $('fImg').click(); } else if (a === 'ref-del') { edit(() => { w.chars.find((c) => c.id === cid).ref = null; }); charModal(); } else if (a === 'ref-save') { const c = w.chars.find((x) => x.id === cid), r = await getOne(wdb, 'blobs', c.ref.blobId); if (r) saveFile(r.blob, `${fname(c.name)}_基準.${/jpe?g/.test(r.blob.type) ? 'jpg' : 'png'}`); else toast('この端末に絵がありません', true); }
    else pageAct(a);
  }
  $('edit').addEventListener('click', (e) => {
    if (!w) return; if (w.step === 1 && e.target.closest('#side') && conteClick(e)) return; if (w.step === 2 && e.target.closest('#side') && matClick(e)) return;
    const c = e.target.closest('[data-char]'), d = e.target.closest('[data-card]'), q = e.target.closest('[data-chk]'), b = e.target.closest('[data-a]');
    if (c) openChars(c.dataset.char); else if (d) { ki = +d.dataset.card; fixSel(); document.querySelectorAll('#cards .card').forEach((x, i) => x.classList.toggle('is-on', i === ki)); matSide(); if (innerWidth <= 900) $('side').scrollIntoView({ behavior: 'smooth', block: 'start' }); } else if (q) { ki = +q.dataset.chk; sel = page().panels[ki].id + ':p'; pageSide(); paint(); } else if (b) act(b.dataset.a);
  });
  $('mChar').addEventListener('click', (e) => { const b = e.target.closest('[data-a]'); if (b) act(b.dataset.a); });
  document.addEventListener('keydown', (e) => {
    if (e.isComposing) return; const typing = /TEXTAREA|INPUT|SELECT/.test((document.activeElement || {}).tagName || ''), t = topLayer();
    if (e.key === 'Escape') { if (t && t !== 'edit') { e.preventDefault(); back(); } else if (sel) { sel = ''; pageSide(); paint(); } return; } if (!w || t !== 'edit') return;
    if (e.key === 'Enter' && document.activeElement.id === 'tagAdd') addTag(); if (typing) return;
    if ((e.ctrlKey || e.metaKey) && e.key === 'z') { e.preventDefault(); $('eUndo').click(); return; } const L = w.step === 3 && page() && page().built && page().built.layers.find((x) => x.id === sel); if (!L) return;
    if (e.key === 'Delete' && L.type !== 'panel') pageAct('lay-del'); const m = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key]; if (m) { e.preventDefault(); const s = e.shiftKey ? 20 : 4; edit(() => { const o = L.type === 'panel' ? L.img : L; if (!o) return; if (L.type === 'panel') { o.ox += m[0] * s; o.oy += m[1] * s; } else { o.x += m[0] * s; o.y += m[1] * s; } page().built.hand[L.id] = 1; }, 'key' + L.id); paint(); }
  });

  /* ===================== 設定 ===================== */
  $('eSet').onclick = () => {
    const o = w.opt; $('setForm').innerHTML = `<div class="two"><div><label class="lab" for="sSize">ページの大きさ</label><select class="field-select" id="sSize">${opts(C.PAGE_SIZES.filter((x) => x[2]).map((x) => [x[0], x[1]]), o.size)}</select></div><div><label class="lab" for="sColor">仕上がり</label><select class="field-select" id="sColor">${opts([['mono', '白黒の漫画'], ['color', 'カラー']], o.color)}</select></div></div><label class="row mt"><input type="checkbox" id="sV"${o.vertical ? ' checked' : ''}>セリフを縦書きにする</label>
      <span class="lab" style="margin-top:20px"><b>WAI-Illustrious 用（全部のコマに付くタグ）</b></span><label class="lab" for="sQ">品質</label><textarea class="field-textarea" id="sQ">${esc(o.quality)}</textarea><label class="lab" for="sSt">画風</label><textarea class="field-textarea" id="sSt" placeholder="例：thick outlines, high contrast">${esc(o.style)}</textarea><label class="lab" for="sN">ネガティブ</label><textarea class="field-textarea" id="sN">${esc(o.neg)}</textarea><label class="row mt"><input type="checkbox" id="sB"${o.brk ? ' checked' : ''}>2人以上のコマで、人ごとに BREAK で区切る（使えないサービスでは外します）</label>
      <label class="lab" for="sE" style="margin-top:20px"><b>Grok・Nano Banana 用（全部のコマに付く英文）</b></label><textarea class="field-textarea" id="sE" placeholder="例：Delicate shoujo manga linework with soft highlights.">${esc(o.styleEn)}</textarea><div class="ai-step mt"><div class="row"><span class="hint grow" id="sTidyMsg">使っていない絵（入れ替えた前の絵のうち、もうどこにも出てこないもの）を、この端末から消せます。</span><button class="btn small" id="sTidy">片づける</button><button class="btn small" id="sZip">バックアップ</button></div></div><div class="foot"><button class="btn primary" data-close>閉じる</button></div>`;
    const t = (id, k, f) => { const x = $(id); x.onchange = () => edit(() => { o[k] = f ? f(x) : x.value; }, 'set' + k); }; t('sSize', 'size'); t('sColor', 'color'); t('sV', 'vertical', (x) => x.checked); t('sB', 'brk', (x) => x.checked); ['sQ:quality', 'sSt:style', 'sN:neg', 'sE:styleEn'].forEach((q) => { const [i, k] = q.split(':'); $(i).oninput = () => edit(() => { o[k] = $(i).value; }, 'set' + k); });
    $('sZip').onclick = async () => { if (await flush()) backup(w); };
    $('sTidy').onclick = async () => { const use = idsIn(w), keys = await tx(wdb, 'blobs', 'readonly', (s) => s.getAllKeys()), del = []; let size = 0; for (const id of keys) { if (use.has(id)) continue; const r = await getOne(wdb, 'blobs', id); if (r && r.workId === w.id) { del.push(id); size += r.blob.size; } } if (!del.length) { toast('片づける絵はありません'); return; } if (!(await ask(`使っていない絵 ${del.length} 枚（${C.fmtBytes(size)}）を消します。\n元に戻せません。↶ で前の状態に戻すこともできなくなります。`, '消す', true))) return; for (const id of del) await delOne(wdb, 'blobs', id); undo = []; $('eUndo').disabled = true; toast(`${del.length} 枚を片づけました`); };
    open('mSet');
  };

  /* ===================== 書き出す ===================== */
  $('eOut').onclick = async () => {
    if (!K.allPanels(w).length) { toast('先にコンテを切ってください', true); return; } const o = w.out, ids = await tx(wdb, 'blobs', 'readonly', (s) => s.getAllKeys()), have = new Set(ids); ids.forEach((x) => missing.delete(x));
    await busy('ページを確かめています…'); try { for (const p of w.pages) { if (!p.built || p.built.sig !== K.pageSig(w, p)) { await needPage(p); if (autoBuild(p)) later(); } } } finally { busy(''); }
    const c = w.pages.flatMap((p, i) => P.check(w, p, i, (id) => have.has(id))), W = P.pageSize(w).W;
    $('outForm').innerHTML = `${c.length ? `<p class="warn">書き出す前に確かめたいところが ${c.length} 件あります</p><ul class="notes">${c.slice(0, 80).map((x) => `<li><button data-go="${x.pi}:${x.ki}">${x.pi + 1}ページ ${x.ki + 1}コマ目：${esc(x.t)}</button></li>`).join('')}</ul>` : '<p class="ok">全部のページがそろっています</p>'}
      <label class="lab" for="oFmt">形</label><select class="field-select" id="oFmt">${opts([['zip', '画像（1ページ1枚・ZIP）'], ['pdf', 'PDF'], ['long', '縦につないだ画像']], o.fmt)}</select><div class="two"><div><label class="lab" for="oImg">画像の種類</label><select class="field-select" id="oImg">${opts([['jpeg', 'JPEG（軽い）'], ['png', 'PNG（劣化なし）']], o.img)}</select></div><div><label class="lab" for="oW">横幅</label><select class="field-select" id="oW">${opts([[0, `そのまま（${W}px）`]].concat([1600, 1280, 1080, 800].filter((x) => x < W).map((x) => [x, x + 'px'])), o.width)}</select></div></div><div class="row mt"><label class="row"><input type="checkbox" id="oNb"${o.nb ? ' checked' : ''}>ページ番号を入れる</label><label class="row">はじめの番号<input class="field-input" id="oSt" type="number" min="0" max="9999" value="${o.start}" style="width:84px"></label></div><div class="foot"><button class="btn" data-close>やめる</button><button class="btn primary" id="oGo">${c.length ? 'このまま書き出す' : '書き出す'}</button></div>`;
    const take = () => edit(() => { Object.assign(w.out, { fmt: $('oFmt').value, img: $('oImg').value, width: +$('oW').value, nb: $('oNb').checked, start: clamp(Math.round(+$('oSt').value) || 0, 0, 9999) }); }, 'out'); $('outForm').querySelectorAll('select,input').forEach((x) => { x.onchange = take; });
    $('outForm').querySelectorAll('[data-go]').forEach((x) => { x.onclick = () => { const [a, b] = x.dataset.go.split(':').map(Number); close('mOut'); pi = a; ki = b; go(3); sel = page().panels[b].id + ':p'; }; }); $('oGo').onclick = exportAll; open('mOut');
  };
  async function renderPage(p, i, width) { await needPage(p); const Ls = p.built.layers; await C.ensureFonts(Ls, 6000); const { W, H } = P.pageSize(w), s = (width || W) / W, c = document.createElement('canvas'); c.width = Math.round(W * s); c.height = Math.round(H * s); const g = c.getContext('2d'); g.scale(s, s); P.draw(g, w, p, Ls); if (w.out.nb) C.drawNombre(g, c.width, c.height, w.out.start + i, i, { pos: 'out', size: 2, color: '#000000' }); return c; }
  async function exportAll() {
    const o = w.out, name = fname(w.name), n = w.pages.length, mime = o.fmt === 'pdf' || o.img === 'jpeg' ? 'image/jpeg' : 'image/png', ext = mime === 'image/png' ? 'png' : 'jpg', u8 = async (c) => new Uint8Array(await (await C.canvasToBlob(c, mime, 0.93)).arrayBuffer()), { W, H } = P.pageSize(w), asBlob = (z, t) => (z instanceof Blob ? z : new Blob([z], { type: t }));
    try {
      const out = [], num = (i) => String(i + 1).padStart(3, '0');
      if (o.fmt === 'long') { // 端末のキャンバスの上限があるので、長いときは何枚かに分ける
        const cw = o.width || Math.min(W, 1600), ph = Math.round(H * cw / W), per = Math.max(1, Math.floor(Math.min(14000, 16e6 / cw) / ph)); for (let a = 0; a < n; a += per) { const m = Math.min(per, n - a), c = document.createElement('canvas'); c.width = cw; c.height = ph * m; const g = c.getContext('2d'); for (let j = 0; j < m; j++) { await busy(`書き出しています…（${a + j + 1}/${n}ページ）`); const q = await renderPage(w.pages[a + j], a + j, cw); g.drawImage(q, 0, ph * j); q.width = 1; } out.push({ name: `${name}_${num(out.length)}.${ext}`, data: await u8(c) }); c.width = 1; }
        if (out.length === 1) saveFile(new Blob([out[0].data], { type: mime }), `${name}.${ext}`); else saveFile(asBlob(SideOpsFiles.zipStore(out), 'application/zip'), `${name}_縦.zip`);
      } else {
        for (let i = 0; i < n; i++) { await busy(`書き出しています…（${i + 1}/${n}ページ）`); const c = await renderPage(w.pages[i], i, o.width), d = await u8(c); out.push(o.fmt === 'pdf' ? { jpg: d, w: c.width, h: c.height, ptW: 595.28, ptH: 595.28 * H / W } : { name: `${name}_${num(i)}.${ext}`, data: d }); c.width = 1; }
        if (o.fmt === 'pdf') saveFile(asBlob(await SideOpsFiles.makePdf(out), 'application/pdf'), `${name}.pdf`); else saveFile(asBlob(SideOpsFiles.zipStore(out), 'application/zip'), `${name}.zip`);
      }
      close('mOut'); toast(`${n} ページを書き出しました`);
    } catch (e) { toast('書き出せませんでした：' + (e.message || e), true); } finally { busy(''); }
  }

  /* ===================== はじまり ===================== */
  (async () => {
    try { db = await openDb('sideops_comicworks', ['works']); wdb = await openDb('sideops_comicworks_img', ['blobs', 'thumbs']); await loadHome(); $('hNew').disabled = $('hImport').disabled = false; } catch (e) { $('homeIn').innerHTML = `<p class="warn">保存場所を開けませんでした（${esc(e && e.message || e)}）。ほかのタブの SIDE-OPS を閉じて、読み込み直してください。</p>`; }
  })();
})();
