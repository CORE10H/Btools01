/* =====================================================================
   SIDE-OPS：一時メモ（2026-10-10。「ノートへ」は 2026-11-24。文字数・読み込み・書き出し・検索と置換は 2026-12-30）
   ヘッダーの ✎（Stageを開いているときは Stage の ✎）で出し入れする、画面に浮かぶ小さなメモ。
   メモアプリとは別物で、Stageには開かない。書き留めておくだけの「その場のメモ」。

   決まり：
     ・中身はDB（IndexedDB）に保存せず、同期もしない。sessionStorage に置くので、
       再読み込みや、Androidのブラウザが裏でタブを読み込み直したときは残り、
       このタブ（ホーム画面のアプリなら、そのアプリ）を閉じたら消える
     ・隠しても（－・✎）中身は残る。消すのは「消す」を2回押したときと、閉じたときだけ
     ・位置と大きさだけは端末に覚える（localStorage。中身は入れない）
     ・モーダルではないので is-open は使わず、戻る操作（js/back-nav.js）の対象にしない
   歯止め：
     ・動かしても大きさを変えても、画面の外に出ないように収める。画面の大きさが変わったとき
       （回転・ウィンドウの大きさ・スマホのキーボード）も、見えている範囲に収め直す。
       覚えている位置は動かした結果だけで、収め直しでは書き換えない（キーボードを閉じたら元の位置へ）
     ・「消す」は2回押し（1回目で「もう一度で消す」に変わり、3秒で元に戻る）
     ・保存できない環境（sessionStorage が使えない）では、そう知らせる（再読み込みで消える）
   詳細は docs/core/claude_一時メモ_仕様書.md
   ===================================================================== */
(function () {
  'use strict';

  const TEXT_KEY = 'sideops_tempmemo_text';   // sessionStorage：中身
  const SHOWN_KEY = 'sideops_tempmemo_shown'; // sessionStorage：出しているか
  const RECT_KEY = 'sideops_tempmemo_rect';   // localStorage：位置と大きさ（端末ごと）
  const MARGIN = 8;
  const MIN_W = 180;
  const MIN_H = 120;
  const MIN_TEXT_H = 48; // 知らせ・検索の欄を開いても、書く欄はこの高さを残す
  const SAVE_DELAY_MS = 300;
  const ARM_MS = 3000;
  const HINT = '保存しません（閉じると消えます）';

  const panel = document.getElementById('tempMemo');
  if (!panel) return;
  const bar = document.getElementById('tempMemoBar');
  const text = document.getElementById('tempMemoText');
  const grip = document.getElementById('tempMemoGrip');
  const hint = document.getElementById('tempMemoHint');
  const copyBtn = document.getElementById('tempMemoCopyBtn');
  const saveBtn = document.getElementById('tempMemoSaveBtn');
  const clearBtn = document.getElementById('tempMemoClearBtn');
  const hideBtn = document.getElementById('tempMemoHideBtn');
  const toggles = [document.getElementById('tempMemoBtn'), document.getElementById('stageTempMemoBtn')].filter(Boolean);

  function ssGet(k) { try { return sessionStorage.getItem(k); } catch (err) { return null; } }
  function ssSet(k, v) { try { sessionStorage.setItem(k, v); return true; } catch (err) { return false; } }
  function clamp(v, lo, hi) { return Math.max(lo, Math.min(v, hi)); }

  /* ---- 位置と大きさ ---- */
  // 見えている範囲。スマホでキーボードが出ているときは、その上の部分（visualViewport）
  function viewport() {
    const vv = window.visualViewport;
    if (vv && vv.width > 0 && vv.height > 0) return { x: vv.offsetLeft, y: vv.offsetTop, w: vv.width, h: vv.height };
    return { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  }
  function defaultRect() {
    const v = viewport();
    const small = v.w < 480;
    const w = small ? Math.min(300, v.w - MARGIN * 2) : 320;
    const h = small ? 200 : 240;
    const gap = small ? MARGIN : 24;
    return { x: v.x + v.w - w - gap, y: v.y + v.h - h - gap, w, h };
  }
  function loadRect() {
    try {
      const r = JSON.parse(localStorage.getItem(RECT_KEY) || 'null');
      if (r && [r.x, r.y, r.w, r.h].every((n) => typeof n === 'number' && isFinite(n))) return r;
    } catch (err) { /* 読めなければ既定の位置 */ }
    return null;
  }
  function saveRect() {
    try { localStorage.setItem(RECT_KEY, JSON.stringify(rect)); } catch (err) { /* 覚えられなくても動く */ }
  }
  let rect = loadRect();

  // 覚えている位置（rect）を、今の画面の中に収めて置く。置いた結果を返す（rect は書き換えない）
  function place() {
    if (!rect) rect = defaultRect();
    const v = viewport();
    const maxW = Math.max(60, v.w - MARGIN * 2);
    const maxH = Math.max(60, v.h - MARGIN * 2);
    const w = Math.min(Math.max(rect.w, MIN_W), maxW);
    // 上の帯・下の段（開いていれば知らせ・検索の欄も）の分の高さは必ず取る。帯の折り返しは幅で変わるので、幅を当ててから測る。
    // 覚えている大きさは変えないので、欄を閉じれば元の高さに戻る
    panel.style.width = Math.round(w) + 'px';
    let chrome = 2;
    panel.querySelectorAll('.temp-memo-bar, .temp-memo-notice, .temp-memo-find, .temp-memo-foot').forEach((el) => { chrome += el.offsetHeight; });
    const h = Math.min(Math.max(rect.h, MIN_H, chrome + MIN_TEXT_H), maxH);
    const x = clamp(rect.x, v.x + MARGIN, v.x + v.w - w - MARGIN);
    const y = clamp(rect.y, v.y + MARGIN, v.y + v.h - h - MARGIN);
    panel.style.left = Math.round(x) + 'px';
    panel.style.top = Math.round(y) + 'px';
    panel.style.height = Math.round(h) + 'px';
    return { x, y, w, h };
  }
  function isShown() { return panel.classList.contains('is-shown'); }
  let placeTimer = null;
  let hit = null; // 検索で見つけて印を付けている所 { s, e, y, h }（下の「検索と置換」）
  function replaceSoon() {
    if (!isShown()) return;
    cancelAnimationFrame(placeTimer);
    placeTimer = requestAnimationFrame(() => {
      const seen = hit && hitInView();
      place();
      // 幅が変わると折り返しも変わるので、検索の印を描き直す。見えていたなら、見える所に保つ
      if (hit) { drawHit(); if (seen && !hitInView()) scrollToHit(); }
    });
  }
  window.addEventListener('resize', replaceSoon);
  if (window.visualViewport) {
    window.visualViewport.addEventListener('resize', replaceSoon);
    window.visualViewport.addEventListener('scroll', replaceSoon);
  }

  // 動かす（つまみ）・大きさを変える（右下の角）。マウスも指も Pointer Events で同じに扱う
  function startDrag(e, mode) {
    if (e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    const start = place();
    const sx = e.clientX;
    const sy = e.clientY;
    try { target.setPointerCapture(e.pointerId); } catch (err) { /* 取れなくても動かせる */ }
    document.body.classList.add('temp-memo-dragging');
    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      const dx = ev.clientX - sx;
      const dy = ev.clientY - sy;
      rect = mode === 'move'
        ? { x: start.x + dx, y: start.y + dy, w: start.w, h: start.h }
        : { x: start.x, y: start.y, w: start.w + dx, h: start.h + dy };
      rect = place(); // 画面の外に出た分は収めた位置を覚える
    };
    const end = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      target.removeEventListener('pointermove', move);
      target.removeEventListener('pointerup', end);
      target.removeEventListener('pointercancel', end);
      target.removeEventListener('lostpointercapture', end);
      document.body.classList.remove('temp-memo-dragging');
      saveRect();
      replaceSoon();
    };
    target.addEventListener('pointermove', move);
    target.addEventListener('pointerup', end);
    target.addEventListener('pointercancel', end);
    target.addEventListener('lostpointercapture', end);
  }
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return; // ボタンは押せるように
    startDrag(e, 'move');
  });
  grip.addEventListener('pointerdown', (e) => startDrag(e, 'size'));

  /* ---- 出し入れ ---- */
  function setShown(on, opts) {
    panel.classList.toggle('is-shown', on);
    toggles.forEach((b) => {
      b.classList.toggle('is-active', on);
      b.setAttribute('aria-pressed', String(on));
    });
    ssSet(SHOWN_KEY, on ? '1' : '0');
    if (on) {
      place();
      // マウスで使う端末だけ、すぐ書けるようにする（スマホでは勝手にキーボードを出さない）
      if (opts && opts.focus && window.matchMedia('(pointer: fine)').matches) text.focus();
    } else if (panel.contains(document.activeElement)) {
      document.activeElement.blur();
    }
  }
  toggles.forEach((b) => b.addEventListener('click', () => setShown(!isShown(), { focus: true })));
  hideBtn.addEventListener('click', () => setShown(false));

  /* ---- 中身 ---- */
  let hintTimer = null;
  function flash(msg) {
    hint.textContent = msg;
    hint.classList.add('is-flash');
    clearTimeout(hintTimer);
    hintTimer = setTimeout(() => { hint.textContent = HINT; hint.classList.remove('is-flash'); }, 1800);
  }
  hint.textContent = HINT;

  let saveTimer = null;
  let storageOk = true;
  function saveText() {
    clearTimeout(saveTimer);
    saveTimer = null;
    const ok = ssSet(TEXT_KEY, text.value);
    if (!ok && storageOk) flash('この端末では、再読み込みでも消えます');
    storageOk = ok;
  }
  text.addEventListener('input', () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveText, SAVE_DELAY_MS);
    afterEdit();
  });
  // 離れる・隠れるときは待たずに残す（再読み込み・ブラウザが裏でタブを閉じる前に）
  window.addEventListener('pagehide', () => { if (saveTimer) saveText(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && saveTimer) saveText(); });

  copyBtn.addEventListener('click', async () => {
    if (!text.value) { flash('中身がありません'); return; }
    try {
      await navigator.clipboard.writeText(text.value);
      flash('コピーしました');
    } catch (err) {
      // 古い方法でも試す（クリップボードの許可がない環境など）
      text.focus();
      text.select();
      let ok = false;
      try { ok = document.execCommand('copy'); } catch (err2) { ok = false; }
      flash(ok ? 'コピーしました' : 'コピーできませんでした');
    }
  });

  /* ---- FIELDNOTES（メモアプリ）に保存（2026-11-24） ----
     ユーザーの希望：「メモアプリに保存」ボタン。保存したら一時メモは空にする（ユーザーの選択）。
     ・書き込み先はメモアプリと同じ DB（sideops_memo の entries）。レコードの形もメモアプリと同じ
       { id: 'm_…', title: '', body, tags: [], createdAt, updatedAt }（タイトルは空＝一覧では本文の1行目が出る。フォルダは未分類）
     ・同期の「変えたよ」の印は、本体ページの書き込みにも js/sync.js が付ける（IDBObjectStore.put を包んでいる）
     ・DB がまだ無い端末（メモアプリを一度も開いていない）では、メモアプリと同じ形（版1・同じストアと索引）で作る
     ・Stage でメモアプリを開いていれば、増えたことを知らせる（アプリは足りないメモだけを読み足す）
     歯止め：
     ・空なら保存しない／保存中はボタンを押せない（二重に保存しない）
     ・保存できたと確かめてから空にする。失敗したら中身は残す */
  const MEMO_DB = 'sideops_memo';
  const MEMO_STORE = 'entries';
  function openMemoDb() {
    return new Promise((resolve, reject) => {
      let req;
      try { req = indexedDB.open(MEMO_DB); } catch (err) { reject(err); return; }
      req.onupgradeneeded = () => {
        // まだ無い：メモアプリ（apps/memo.html の openDb）と同じ形で作る
        const d = req.result;
        if (!d.objectStoreNames.contains(MEMO_STORE)) {
          const os = d.createObjectStore(MEMO_STORE, { keyPath: 'id' });
          os.createIndex('updatedAt', 'updatedAt', { unique: false });
        }
        if (!d.objectStoreNames.contains('settings')) d.createObjectStore('settings', { keyPath: 'key' });
      };
      req.onsuccess = () => {
        const d = req.result;
        d.onversionchange = () => d.close();
        if (!d.objectStoreNames.contains(MEMO_STORE)) { d.close(); reject(new Error('no store')); return; }
        resolve(d);
      };
      req.onerror = () => reject(req.error);
      req.onblocked = () => reject(new Error('blocked'));
    });
  }
  async function saveToNotes(body) {
    const d = await openMemoDb();
    try {
      const now = Date.now();
      const entry = { id: 'm_' + now + '_' + Math.random().toString(36).slice(2, 8), title: '', body, tags: [], createdAt: now, updatedAt: now };
      await new Promise((resolve, reject) => {
        const tx = d.transaction(MEMO_STORE, 'readwrite');
        tx.objectStore(MEMO_STORE).put(entry);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('abort'));
      });
      return entry;
    } finally {
      d.close();
    }
  }
  function tellNotesApp(id) {
    document.querySelectorAll('iframe').forEach((f) => {
      try { f.contentWindow.postMessage({ type: 'sideops:memo-added', id }, location.origin); } catch (err) { /* 送れなければ、アプリを開き直したときに出る */ }
    });
  }
  const PLACEHOLDER = text.getAttribute('placeholder') || '';
  let placeholderTimer = null;
  let saving = false;
  saveBtn.addEventListener('click', async () => {
    if (saving) return;
    const body = text.value;
    if (!body.trim()) { flash('中身がありません'); return; }
    saving = true;
    saveBtn.disabled = true;
    try {
      const entry = await saveToNotes(body);
      // 保存のあいだに書き足していたら、その分は消さない（保存した中身と同じときだけ空にする）
      if (text.value === body) {
        text.value = '';
        saveText();
        afterClear();
      }
      disarm();
      tellNotesApp(entry.id);
      flash('FIELDNOTES に保存しました');
      // 帯が狭いと知らせが見えないので、空になった欄にも出す
      text.setAttribute('placeholder', 'FIELDNOTES に保存しました（未分類）');
      clearTimeout(placeholderTimer);
      placeholderTimer = setTimeout(() => text.setAttribute('placeholder', PLACEHOLDER), 3000);
    } catch (err) {
      console.warn('一時メモを FIELDNOTES に保存できませんでした', err);
      flash('保存できませんでした（中身は残しています）');
    } finally {
      saving = false;
      saveBtn.disabled = false;
    }
  });

  let armTimer = null;
  function disarm() {
    clearTimeout(armTimer);
    armTimer = null;
    clearBtn.classList.remove('is-armed');
    clearBtn.textContent = '消す';
  }
  clearBtn.addEventListener('click', () => {
    if (!text.value) { disarm(); return; }
    if (!clearBtn.classList.contains('is-armed')) {
      clearBtn.classList.add('is-armed');
      clearBtn.textContent = 'もう一度で消す';
      clearTimeout(armTimer);
      armTimer = setTimeout(disarm, ARM_MS);
      return;
    }
    disarm();
    text.value = '';
    saveText();
    afterClear();
    flash('消しました');
  });

  /* =====================================================================
     文字数・読み込み・書き出し・検索と置換（2026-12-30）
     既存の仕組みの流用：文字数は MANUSCRIPT・LIBRARIUM と同じ数え方（空白・改行を除く）、.novel の読み方は
     共通部品（apps/sideops-novel.js。LIBRARIUM と同じもの）、検索は MANUSCRIPT と同じ「文字そのまま」。
     歯止め：
     ・中身があるときの読み込みは、「後ろに足す」「入れ替える」を選ぶまで何も変えない
     ・読み込み・置換の直後は「元に戻す」が出る。そのあと書き換えたら引っ込める（書いた分を消さないように）
     ・ファイルは5MBまで。.md・.txt・.novel 以外、読めない形・空のファイルは入れない
     ===================================================================== */
  const Novel = window.SideOpsNovel;
  const FILE_MAX_BYTES = 5 * 1024 * 1024;
  const TEXT_MAX = 2000000; // 読み込み・置換のあとの長さの上限
  const UNDO_MAX = 20;
  const $ = (id) => document.getElementById(id);
  const notice = $('tempMemoNotice');
  const countEl = $('tempMemoCount');
  const loadBtn = $('tempMemoLoadBtn');
  const fileInput = $('tempMemoFile');
  const findBox = $('tempMemoFind');
  const findBtn = $('tempMemoFindBtn');
  const findQ = $('tempMemoFindQ');
  const findR = $('tempMemoFindR');
  const findCi = $('tempMemoFindCi');
  const findStat = $('tempMemoFindStat');
  const countChars = (s) => Array.from(String(s || '').replace(/\s/g, '')).length;
  const num = (n) => n.toLocaleString() + '字';

  /* ---- 知らせの段 ---- */
  // actions：[{ label, run, accent }]。押すと段を閉じてから run を呼ぶ
  let noticeTimer = null;
  function hideNotice() {
    clearTimeout(noticeTimer);
    if (notice.hidden) return;
    notice.hidden = true;
    notice.textContent = '';
    replaceSoon();
  }
  function showNotice(msg, actions, opts) {
    clearTimeout(noticeTimer);
    notice.textContent = '';
    notice.classList.toggle('is-warn', !!(opts && opts.warn));
    const m = document.createElement('span');
    m.className = 'temp-memo-notice-msg';
    m.textContent = msg;
    notice.appendChild(m);
    (actions || []).forEach((a) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'temp-memo-btn' + (a.accent ? ' accent' : '');
      b.textContent = a.label;
      b.addEventListener('click', () => { hideNotice(); if (a.run) a.run(); });
      notice.appendChild(b);
    });
    notice.hidden = false;
    replaceSoon();
    if (!actions || !actions.length) noticeTimer = setTimeout(hideNotice, 4000);
  }

  /* ---- 文字数・中身が変わったとき ---- */
  let countTimer = null;
  function refresh() {
    if (hit) clearHit(); // 中身が変わったら、前の場所の印は消す
    clearTimeout(countTimer);
    countTimer = null;
    countEl.textContent = num(countChars(text.value));
    if (!findBox.hidden) showFindStat();
  }
  let undoStack = []; // { before, after }。after が今の中身と同じときだけ戻せる
  function afterEdit() {
    clearHit();
    if (undoStack.length) { undoStack = []; hideNotice(); }
    clearTimeout(countTimer);
    countTimer = setTimeout(refresh, 150); // 長い文章でも、打つたびには数えない
  }
  function afterClear() {
    undoStack = [];
    hideNotice();
    refresh();
  }
  function applyText(after, msg) {
    undoStack.push({ before: text.value, after });
    if (undoStack.length > UNDO_MAX) undoStack.shift();
    text.value = after;
    disarm();
    refresh();
    showNotice(msg, [{ label: '元に戻す', run: undo }, { label: '閉じる' }]);
    saveText();
  }
  function undo() {
    const u = undoStack.pop();
    if (!u || text.value !== u.after) { undoStack = []; return; }
    text.value = u.before;
    saveText();
    refresh();
    showNotice('元に戻しました', undoStack.length ? [{ label: 'もう1つ戻す', run: undo }, { label: '閉じる' }] : null);
  }

  /* ---- 読み込み ---- */
  loadBtn.addEventListener('click', () => fileInput.click());
  async function readTextFile(file) {
    const name = file.name || '';
    if (!/\.(md|txt|novel)$/i.test(name)) throw new Error('読み込めるのは .md・.txt・.novel です');
    if (file.size > FILE_MAX_BYTES) throw new Error('大きすぎます（5MBまで）');
    const raw = Novel.decodeText(new Uint8Array(await file.arrayBuffer()));
    let body = raw.replace(/\r\n?/g, '\n');
    let note = '';
    // 拡張子が .txt でも中身が .novel の形なら .novel として読む（LIBRARIUM と同じ）
    if (/\.novel$/i.test(name) || (/\.txt$/i.test(name) && raw.includes(Novel.NOVEL_SEP))) {
      const p = Novel.parseNovel(raw, name);
      body = p.body;
      if (p.turns) {
        // 会話形式は LIBRARIUM の既定と同じく、AIの発言だけ。1つもなければ全部の発言を入れる
        if (body.trim()) note = '。会話はAIの発言だけ';
        else body = p.turns.map((t) => t.text).filter((t) => t.trim()).join('\n\n');
      }
    }
    if (body.includes('\u0000')) throw new Error('文字のファイルではないようです');
    if (!body.trim()) throw new Error('中身が空です');
    if (body.length > TEXT_MAX) throw new Error('文章が長すぎます');
    return { body, note };
  }
  let loadSeq = 0;
  fileInput.addEventListener('change', async () => {
    const file = fileInput.files && fileInput.files[0];
    if (!file) return;
    const seq = ++loadSeq;
    let r;
    try {
      r = await readTextFile(file);
    } catch (err) {
      if (seq === loadSeq) showNotice(`「${file.name}」：${err.message}`, [{ label: '閉じる' }], { warn: true });
      return;
    } finally {
      if (seq === loadSeq) fileInput.value = ''; // 同じファイルをもう一度選べるように
    }
    if (seq !== loadSeq) return;
    const done = `「${file.name}」を読み込みました（${num(countChars(r.body))}${r.note}）`;
    const top = () => { text.setSelectionRange(0, 0); text.scrollTop = 0; };
    if (!text.value.trim()) { applyText(r.body, done); top(); return; }
    showNotice(`「${file.name}」（${num(countChars(r.body))}）を、今の中身にどう入れますか？`, [
      { label: '後ろに足す', accent: true, run: () => {
        const cur = text.value;
        const head = cur + (cur.endsWith('\n') ? '\n' : '\n\n');
        if (head.length + r.body.length > TEXT_MAX) { showNotice('足すと長すぎるため、読み込みませんでした', null, { warn: true }); return; }
        applyText(head + r.body, done);
        reveal(head.length, head.length);
      } },
      { label: '入れ替える', run: () => { applyText(r.body, done); top(); } },
      { label: 'やめる' },
    ]);
  });

  /* ---- 書き出し ---- */
  function exportAs(ext) {
    const d = new Date();
    const p2 = (n) => String(n).padStart(2, '0');
    const name = `一時メモ_${d.getFullYear()}${p2(d.getMonth() + 1)}${p2(d.getDate())}-${p2(d.getHours())}${p2(d.getMinutes())}${p2(d.getSeconds())}.${ext}`;
    const url = URL.createObjectURL(new Blob([text.value], { type: (ext === 'md' ? 'text/markdown' : 'text/plain') + ';charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 2000);
    showNotice(`「${name}」を書き出しました`);
  }
  $('tempMemoExportBtn').addEventListener('click', () => {
    if (!text.value.trim()) { showNotice('中身がありません'); return; }
    showNotice('どの形で書き出しますか？', [
      { label: '.txt', accent: true, run: () => exportAs('txt') },
      { label: '.md', accent: true, run: () => exportAs('md') },
      { label: 'やめる' },
    ]);
  });

  /* ---- 検索と置換 ---- */
  function findRegex() { return new RegExp(findQ.value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), findCi.checked ? 'giu' : 'gu'); }
  function hits() {
    if (!findQ.value) return [];
    return Array.from(text.value.matchAll(findRegex()), (m) => ({ s: m.index, e: m.index + m[0].length }));
  }
  const selectedHit = (hs) => hs.findIndex((h) => h.s === text.selectionStart && h.e === text.selectionEnd);
  function showFindStat(hs) {
    const list = hs || hits();
    const i = selectedHit(list);
    findStat.textContent = !findQ.value ? '' : !list.length ? 'なし' : i >= 0 ? `${i + 1}/${list.length}` : `${list.length}件`;
    ['tempMemoPrevBtn', 'tempMemoNextBtn', 'tempMemoRepOneBtn', 'tempMemoRepAllBtn'].forEach((id) => { $(id).disabled = !list.length; });
  }
  const hitLayer = $('tempMemoHits');
  function clearHit() { hit = null; hitLayer.textContent = ''; }
  const hitInView = () => hit.y >= text.scrollTop && hit.y + hit.h <= text.scrollTop + text.clientHeight;
  function scrollToHit() { text.scrollTop = Math.max(0, hit.y - text.clientHeight / 3); }
  const syncHits = () => { hitLayer.style.transform = `translateY(${-text.scrollTop}px)`; };
  text.addEventListener('scroll', syncHits);
  text.addEventListener('pointerdown', () => { if (hit) clearHit(); });
  // 選んで、見える所まで送る。入力欄には移らない（スマホで勝手にキーボードを出さない）
  function reveal(s, e) {
    text.setSelectionRange(s, e);
    hit = { s, e, y: 0, h: 0 };
    drawHit();
    scrollToHit();
  }
  // textarea は文字の位置を教えてくれないので、同じ幅・同じ字の写しを作って高さを測る（定番のやり方）
  function drawHit() {
    const { s, e } = hit;
    const cs = getComputedStyle(text);
    const m = document.createElement('div');
    ['fontFamily', 'fontSize', 'fontWeight', 'lineHeight', 'letterSpacing', 'tabSize', 'padding'].forEach((k) => { m.style[k] = cs[k]; });
    Object.assign(m.style, { position: 'absolute', visibility: 'hidden', left: '0', top: '0', boxSizing: 'border-box', width: text.clientWidth + 'px', whiteSpace: 'pre-wrap', overflowWrap: 'break-word' });
    const mark = document.createElement('span');
    mark.textContent = text.value.slice(s, e) || '\u200b';
    m.append(text.value.slice(0, s), mark, text.value.slice(e, e + 200));
    panel.appendChild(m);
    const o = m.getBoundingClientRect();
    const rects = Array.from(mark.getClientRects(), (r) => ({ x: r.left - o.left, y: r.top - o.top, w: r.width, h: r.height }));
    m.remove();
    hitLayer.textContent = '';
    if (!rects.length) return;
    hit.y = rects[0].y;
    hit.h = rects[0].h;
    if (e > s) rects.forEach((r) => {
      const b = document.createElement('i');
      b.style.cssText = `left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px`;
      hitLayer.appendChild(b);
    });
    syncHits();
  }
  function go(dir) {
    const hs = hits();
    if (hs.length) {
      const cur = selectedHit(hs);
      let i;
      if (cur >= 0) i = (cur + dir + hs.length) % hs.length;
      else if (dir > 0) { i = hs.findIndex((h) => h.s >= text.selectionStart); if (i < 0) i = 0; }
      else { i = hs.length - 1; while (i > 0 && hs[i].e > text.selectionStart) i--; if (hs[i].e > text.selectionStart) i = hs.length - 1; }
      reveal(hs[i].s, hs[i].e);
    }
    showFindStat(hs);
  }
  function setFind(on) {
    findBox.hidden = !on;
    findBtn.classList.toggle('is-on', on);
    findBtn.setAttribute('aria-expanded', String(on));
    place();
    if (!on) { clearHit(); return; }
    // 1行の中で選んでいた文字があれば、探す文字に入れる
    const sel = text.value.slice(text.selectionStart, text.selectionEnd);
    if (sel && sel.length <= 200 && !sel.includes('\n')) findQ.value = sel;
    showFindStat();
    findQ.focus();
    findQ.select();
  }
  findBtn.addEventListener('click', () => setFind(findBox.hidden));
  findQ.addEventListener('input', () => { clearHit(); showFindStat(); });
  findCi.addEventListener('change', () => { clearHit(); showFindStat(); });
  $('tempMemoNextBtn').addEventListener('click', () => go(1));
  $('tempMemoPrevBtn').addEventListener('click', () => go(-1));
  findBox.addEventListener('keydown', (e) => {
    if (e.isComposing || e.keyCode === 229) return; // 変換中の Enter・Esc は変換のもの
    if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setFind(false); findBtn.focus(); }
    else if (e.key === 'Enter' && e.target === findQ) { e.preventDefault(); go(e.shiftKey ? -1 : 1); }
  });
  function tooLong(after) {
    if (after.length <= TEXT_MAX) return false;
    showNotice('置き換えると長すぎるため、変えませんでした', null, { warn: true });
    return true;
  }
  // 1か所：まだ選ばれていなければ、まず次の場所を選ぶだけ（どこが変わるか見てから置き換える）
  $('tempMemoRepOneBtn').addEventListener('click', () => {
    const hs = hits();
    const i = selectedHit(hs);
    if (i < 0) { go(1); return; }
    const at = hs[i].s;
    const after = text.value.slice(0, at) + findR.value + text.value.slice(hs[i].e);
    if (tooLong(after)) return;
    applyText(after, findR.value ? '1か所を置き換えました' : '1か所を消しました');
    text.setSelectionRange(at + findR.value.length, at + findR.value.length);
    go(1);
  });
  $('tempMemoRepAllBtn').addEventListener('click', () => {
    const n = hits().length;
    if (!n) return;
    const r = findR.value;
    const after = text.value.replace(findRegex(), () => r); // 関数で渡す（「$&」などを記号として扱わない）
    if (after === text.value) { showNotice('置き換えても中身が変わりません'); return; }
    if (tooLong(after)) return;
    applyText(after, r ? `${n}か所を置き換えました` : `${n}か所を消しました`);
  });

  /* ---- 始め：再読み込みの前の状態に戻す ---- */
  text.value = ssGet(TEXT_KEY) || '';
  refresh();
  if (ssGet(SHOWN_KEY) === '1') setShown(true);
})();
