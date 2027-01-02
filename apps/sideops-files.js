/* =====================================================================
   SIDE-OPS：ファイルをまとめる部品（ZIP の読み書き・画像を並べた PDF）（2027-01-02）
   PASTEUP から、計算の中身を変えずに切り出したもの。PASTEUP が使い、COMICWORKS（漫画制作）でも使う。
   端末の中だけで作る（外へ送らない）。

   使い方：
     SideOpsFiles.zipStore([{ name, data: Uint8Array }])      … 圧縮なしの ZIP（Blob）
     await SideOpsFiles.unzipEntries(blob, 数の上限)           … Map（名前 → 中身の場所）。圧縮なし・deflate を読める
     await SideOpsFiles.zipData(中身の場所, 1つの大きさの上限) … Uint8Array
     await SideOpsFiles.makePdf([{ jpg, w, h, ptW, ptH }])    … 1ページに1枚の JPEG を入れた PDF（Blob）。ptW・ptH は紙の大きさ（1/72インチ）
   ===================================================================== */
(function () {
  'use strict';

  /* ---------- ZIP（圧縮なしで書く。読むのは圧縮なし・deflate） ---------- */
  const CRC_T = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(u8) { let c = 0xFFFFFFFF; for (let i = 0; i < u8.length; i++) c = CRC_T[(c ^ u8[i]) & 255] ^ (c >>> 8); return (c ^ 0xFFFFFFFF) >>> 0; }
  function zipStore(files) { // files：[{ name, data: Uint8Array }]
    const enc = new TextEncoder(), d = new Date();
    const time = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const date = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    const parts = [], cen = []; let off = 0;
    for (const f of files) {
      const nm = enc.encode(f.name), data = f.data, crc = crc32(data);
      const lh = new DataView(new ArrayBuffer(30));
      lh.setUint32(0, 0x04034b50, true); lh.setUint16(4, 20, true); lh.setUint16(6, 0x0800, true); lh.setUint16(8, 0, true);
      lh.setUint16(10, time, true); lh.setUint16(12, date, true); lh.setUint32(14, crc, true);
      lh.setUint32(18, data.length, true); lh.setUint32(22, data.length, true); lh.setUint16(26, nm.length, true); lh.setUint16(28, 0, true);
      parts.push(lh.buffer, nm, data);
      const ch = new DataView(new ArrayBuffer(46));
      ch.setUint32(0, 0x02014b50, true); ch.setUint16(4, 20, true); ch.setUint16(6, 20, true); ch.setUint16(8, 0x0800, true); ch.setUint16(10, 0, true);
      ch.setUint16(12, time, true); ch.setUint16(14, date, true); ch.setUint32(16, crc, true);
      ch.setUint32(20, data.length, true); ch.setUint32(24, data.length, true); ch.setUint16(28, nm.length, true);
      ch.setUint32(42, off, true);
      cen.push(ch.buffer, nm);
      off += 30 + nm.length + data.length;
    }
    const cenSize = cen.reduce((a, b) => a + b.byteLength, 0);
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true); end.setUint16(8, files.length, true); end.setUint16(10, files.length, true);
    end.setUint32(12, cenSize, true); end.setUint32(16, off, true);
    return new Blob([...parts, ...cen, end.buffer], { type: 'application/zip' });
  }
  async function unzipEntries(blob, maxEntries) { // 返り値：Map（名前 → zipData に渡すもの）
    const buf = new Uint8Array(await blob.arrayBuffer()), dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let e = -1;
    for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) if (dv.getUint32(i, true) === 0x06054b50) { e = i; break; }
    if (e < 0) throw new Error('ZIP のファイルではないか、壊れています');
    const n = dv.getUint16(e + 10, true), cdOff = dv.getUint32(e + 16, true);
    if (n > (maxEntries || 1000)) throw new Error('入っているファイルが多すぎます');
    const dec = new TextDecoder(), map = new Map();
    let p = cdOff;
    for (let k = 0; k < n; k++) {
      if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new Error('ZIP の中身が壊れています');
      const method = dv.getUint16(p + 10, true), cs = dv.getUint32(p + 20, true), us = dv.getUint32(p + 24, true);
      const nl = dv.getUint16(p + 28, true), xl = dv.getUint16(p + 30, true), cl = dv.getUint16(p + 32, true), lo = dv.getUint32(p + 42, true);
      const name = dec.decode(buf.subarray(p + 46, p + 46 + nl));
      p += 46 + nl + xl + cl;
      if (lo + 30 > buf.length || dv.getUint32(lo, true) !== 0x04034b50) continue;
      const ds = lo + 30 + dv.getUint16(lo + 26, true) + dv.getUint16(lo + 28, true);
      if (ds + cs > buf.length) continue;
      map.set(name, { method, us, comp: buf.subarray(ds, ds + cs) });
    }
    return map;
  }
  async function zipData(ent, maxBytes) {
    const lim = maxBytes || 20 * 1024 * 1024;
    if (ent.us > lim) throw new Error('大きすぎるファイルが入っています');
    if (ent.method === 0) return ent.comp;
    if (ent.method === 8 && typeof DecompressionStream === 'function') {
      const ab = await new Response(new Blob([ent.comp]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
      if (ab.byteLength > lim) throw new Error('大きすぎるファイルが入っています');
      return new Uint8Array(ab);
    }
    throw new Error('この ZIP の圧縮の形式には対応していません');
  }

  /* ---------- 最小限の PDF（1ページに1枚の JPEG。DCTDecode） ---------- */
  async function makePdf(pages) { // pages：[{ jpg: Uint8Array, w, h, ptW, ptH }]
    const enc = new TextEncoder(), parts = [], offs = []; let pos = 0;
    const put = (x) => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); pos += b.length; };
    const obj = (n, body) => { offs[n] = pos; put(`${n} 0 obj\n`); body(); put('\nendobj\n'); };
    put('%PDF-1.4\n'); put(new Uint8Array([0x25, 0xE2, 0xE3, 0xCF, 0xD3, 0x0A]));
    const n = pages.length, kids = pages.map((_, i) => `${3 + i * 3} 0 R`).join(' ');
    obj(1, () => put('<< /Type /Catalog /Pages 2 0 R >>'));
    obj(2, () => put(`<< /Type /Pages /Kids [${kids}] /Count ${n} >>`));
    pages.forEach((pg, i) => {
      const po = 3 + i * 3, co = po + 1, io = po + 2, W = pg.ptW.toFixed(2), H = pg.ptH.toFixed(2);
      obj(po, () => put(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${W} ${H}] /Resources << /XObject << /Im0 ${io} 0 R >> >> /Contents ${co} 0 R >>`));
      const cs = `q ${W} 0 0 ${H} 0 0 cm /Im0 Do Q`;
      obj(co, () => { put(`<< /Length ${cs.length} >>\nstream\n`); put(cs); put('\nendstream'); });
      obj(io, () => { put(`<< /Type /XObject /Subtype /Image /Width ${pg.w} /Height ${pg.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${pg.jpg.length} >>\nstream\n`); put(pg.jpg); put('\nendstream'); });
    });
    const xref = pos, total = 3 + n * 3;
    let x = `xref\n0 ${total}\n0000000000 65535 f \n`;
    for (let k = 1; k < total; k++) x += String(offs[k]).padStart(10, '0') + ' 00000 n \n';
    put(x); put(`trailer\n<< /Size ${total} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
    return new Blob(parts, { type: 'application/pdf' });
  }

  window.SideOpsFiles = { zipStore, unzipEntries, zipData, makePdf };
})();
