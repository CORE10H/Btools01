  function updateClock() {
    const now = new Date();
    const y = now.getFullYear();
    const m = String(now.getMonth()+1).padStart(2,'0');
    const d = String(now.getDate()).padStart(2,'0');
    const hh = String(now.getHours()).padStart(2,'0');
    const mm = String(now.getMinutes()).padStart(2,'0');
    const ss = String(now.getSeconds()).padStart(2,'0');
    const weekdays = ['日','月','火','水','木','金','土'];
    const wd = weekdays[now.getDay()];
    document.getElementById('clockText').textContent = `${hh}:${mm}:${ss}`;
    const dateSubEl = document.getElementById('dateSub');
    if (dateSubEl) dateSubEl.textContent = `${y}年${m}月${d}日（${wd}）`;
  }
  updateClock();
  setInterval(updateClock, 1000);

  /* =====================================================================
     スマホ版レイアウト判定（2026-09-24 再構築）
     CSS側の @media (max-width: 479px), (max-height: 500px) と「完全に同じ
     条件」を matchMedia で判定する。window.innerWidth での自前比較は
     スクロールバー幅等でCSSとズレる瞬間があり得るため使わない
     （CSSとJSの判定不一致防止）。
     max-height 条件は横向きスマホ用。横にすると幅が900px超になり幅の条件
     から外れるが、高さが足りず全パネルが潰れるため高さでも同じ扱いにする。
     値を変える場合は style.css 末尾のスマホ版ブロックも必ず同時に変えること。
     ===================================================================== */
  const MOBILE_LAYOUT_QUERY = '(max-width: 479px), (max-height: 500px)';
  const mobileLayoutMql = window.matchMedia(MOBILE_LAYOUT_QUERY);
  function isMobileLayout() { return mobileLayoutMql.matches; }

  /* =====================================================================
     設定の永続化（sideops_settings）

     壁紙・透過率・選択中のテーマ・カスタムテーマの色・スポイトテーマの
     色をまとめてIndexedDBに保存し、リロード後も復元する（シーバさん
     指示：「設定メニュー内のものは全部まとめて『設定』としてひとまとめに
     永続化」。2026-09-22新設）。

     同じストア内を2レコードに分けて保持する（key: 'main' / key:
     'wallpaperUploads'）。壁紙アップロード画像（最大3枚×5MBのデータURL）
     は透過率等とまとめて1レコードにすると、透過率を1回変えるだけでも
     無関係な十数MBの画像データを毎回読み書きすることになってしまうため、
     軽量データと重いデータを分離した（シーバさん指摘により当初の
     1レコード案から変更）。既存のlauncher/log DBと同じ
     open→transaction のパターンに準拠。

     key: 'main'（軽量データ）に保存する項目：
       - panelAlpha: 透過率（数値）
       - wallpaperValue: 現在の壁紙のCSS値（'none' または url("...")）
       - themeKey: 選択中のテーマキー（'dark'/'light'/'vivid'/
         'contrast'/'custom'/'eyedropper'）
       - customThemeTokens: カスタムテーマの15色（保存済みならthemes.custom
         として復元）
       - eyedropperThemeTokens: スポイトで生成された15色（保存済みなら
         themes.eyedropperとして復元。壁紙が変わっても自動再生成は
         しない仕様＝保存時点の色をそのまま保持）

     key: 'wallpaperUploads'（重いデータ、専用レコード）：
       - uploads: アップロード壁紙の配列（最大3件、古い順に自動削除。
         1件5MBまで。他のインポート機能と同じ基準）
         [{ id, name, dataUrl, addedAt }]

     フールプルーフ：
       - 読み込み失敗時は例外を投げず、全項目デフォルト値のまま起動を
         続行する（設定復元の失敗でアプリ全体が止まらないように）
       - アップロード壁紙の件数・サイズ上限はここで一元管理する
     ===================================================================== */
  const SETTINGS_DB_NAME = 'sideops_settings';
  const SETTINGS_DB_VERSION = 1;
  const SETTINGS_STORE = 'settings';
  const SETTINGS_RECORD_KEY = 'main';               // 軽量データ（透過率・壁紙の選択値・テーマ・色）
  const SETTINGS_WALLPAPER_UPLOADS_KEY = 'wallpaperUploads'; // 壁紙アップロード画像（重い）専用の別レコード
  const WALLPAPER_UPLOAD_MAX_COUNT = 3;
  const WALLPAPER_UPLOAD_MAX_BYTES = 5 * 1024 * 1024; // 5MB。他のインポート機能と同じ基準

  let settingsDb = null;

  function openSettingsDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(SETTINGS_DB_NAME, SETTINGS_DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const _db = ev.target.result;
        if (!_db.objectStoreNames.contains(SETTINGS_STORE)) {
          _db.createObjectStore(SETTINGS_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function loadSettingsRecordByKey(key) {
    return new Promise((resolve, reject) => {
      const tx = settingsDb.transaction(SETTINGS_STORE, 'readonly');
      const req = tx.objectStore(SETTINGS_STORE).get(key);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }
  function loadSettingsRecord() {
    return loadSettingsRecordByKey(SETTINGS_RECORD_KEY);
  }

  // 部分更新：既存レコードにpatchの内容だけマージして保存する
  // （呼び出し側は変更したい項目だけ渡せばよく、他項目を誤って
  // 消してしまうリスクを避ける）。
  //
  // 【設計メモ・2026-09-22】壁紙アップロード画像（最大3枚×5MBの
  // データURL）は、この軽量レコード（key: 'main'）とは別レコード
  // （key: SETTINGS_WALLPAPER_UPLOADS_KEY）に分離して保存する。
  // IndexedDBのputはレコード単位の丸ごと上書きであり、1レコードに
  // まとめると透過率のような小さな値を1つ変えるだけでも毎回、
  // 無関係な十数MBの画像データを読み込んで書き戻すことになって
  // しまうため（シーバさん指摘により発覚・分離）。
  async function saveSettingsPatch(patch) {
    if (!settingsDb) return; // DB初期化前の呼び出しは無視（安全側）
    try {
      const current = (await loadSettingsRecord()) || { key: SETTINGS_RECORD_KEY };
      const merged = Object.assign({}, current, patch, { key: SETTINGS_RECORD_KEY });
      await new Promise((resolve, reject) => {
        const tx = settingsDb.transaction(SETTINGS_STORE, 'readwrite');
        const req = tx.objectStore(SETTINGS_STORE).put(merged);
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.error('設定の保存に失敗しました', err);
    }
  }

  // 壁紙アップロード一覧だけを専用レコードとして丸ごと保存する
  // （呼び出し側は配列全体を渡す。件数が最大3件までに絞られているため
  // 全体保存でも実用上問題ない）。
  async function saveWallpaperUploads(uploads) {
    if (!settingsDb) return;
    try {
      await new Promise((resolve, reject) => {
        const tx = settingsDb.transaction(SETTINGS_STORE, 'readwrite');
        const req = tx.objectStore(SETTINGS_STORE).put({ key: SETTINGS_WALLPAPER_UPLOADS_KEY, uploads });
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.error('壁紙アップロードの保存に失敗しました', err);
    }
  }

  /* ===================== HEADER ICONS: FULLSCREEN / CLOUD (stub) / SETTINGS ===================== */
  const fullscreenBtn = document.getElementById('fullscreenBtn');
  function updateFullscreenBtnState() {
    const isFs = !!document.fullscreenElement;
    fullscreenBtn.classList.toggle('is-active', isFs);
    fullscreenBtn.title = isFs
      ? '全画面表示を解除（このボタン、またはEscキー）'
      : '全画面表示（このボタン推奨。F11で入った場合、解除はEscキーのみ対応）';
  }
  /* ---- 全画面表示と「戻る」（2026-10-06） ----
     Androidのブラウザでは、全画面表示の間に「戻る」を押すと、ブラウザがそれを全画面の解除に使ってしまい、
     ページには戻る操作が届かない（ブラウザの決まりで、ページの側では止められない）。そこで、
     タッチ操作の端末で、⛶ボタン以外の理由で全画面が解けたときは
       (1) それを戻る操作とみなして、いちばん上に開いているもの（モーダル・Stage）を1つ閉じる
       (2) 「画面をタップすると全画面に戻ります」を出し、次のタップで全画面に戻す
           （タップなしでは全画面にできない、これもブラウザの決まり。そのタップは全画面に戻すだけに使う）
     全画面をやめるのは⛶ボタン（または案内の「全画面をやめる」）だけ。
     歯止め：
       ・解ける前後に画面が隠れた（別のアプリへ切り替えた・画像を選ぶ画面が開いた等）ときは、戻る操作とみなさない
       ・画像などを選ぶ画面を開いてから60秒の間は、戻る操作とみなさない（選ぶ画面で全画面が解ける端末があるため）
       ・PC（マウス）で Esc などで解いたときは、やめたものとして扱う（戻す案内も出さない）
       ・ホーム画面に追加したSIDE-OPS（manifest.webmanifest の display: fullscreen）は、もともと全画面で、
         戻る操作も普通に届く。⛶ボタンは要らないので隠す
     詳細は docs/core/claude_ヘッダーと設定モーダル_仕様書.md「全画面表示」 */
  const FS_BACK_SETTLE_MS = 350;
  const FS_PICKER_GRACE_MS = 60000;
  const FS_HIDDEN_WINDOW_MS = 1000;
  let fsWanted = false;  // ⛶ボタンで全画面にした（⛶ボタンでやめるまで true）
  let fsPickerAt = 0;    // 画像などを選ぶ画面を開いた時刻
  let fsHiddenAt = 0;    // 画面が隠れた時刻
  const isTouchUi = () => window.matchMedia('(pointer: coarse)').matches;
  // ホーム画面から開いたか：manifest.webmanifest の start_url に付けた「?app=1」で見分け、そのウィンドウの
  // sessionStorage に覚えておく（OneDriveのログインで一度ページを離れても分かるように）。URLからは消しておく。
  // display-mode だけで見分けないのは、ブラウザで全画面のまま再読み込みしたときにも fullscreen と出ることがあり、
  // ⛶ボタンを誤って隠してしまうため（2026-10-07）
  const LAUNCHED_AS_APP_KEY = 'sideops_launched_as_app';
  let launchedAsApp = false;
  try {
    const u = new URL(location.href);
    if (u.searchParams.get('app') === '1') {
      sessionStorage.setItem(LAUNCHED_AS_APP_KEY, '1');
      u.searchParams.delete('app');
      history.replaceState(history.state, '', u.pathname + u.search + u.hash);
    }
    launchedAsApp = sessionStorage.getItem(LAUNCHED_AS_APP_KEY) === '1';
  } catch (err) { /* 使えない環境では、ブラウザで開いたものとして扱う */ }
  // 全画面のアプリとして開いたときだけ⛶を隠す（ブラウザが全画面に対応せず standalone で開いたときは、⛶で全画面にできる）
  if (launchedAsApp && window.matchMedia('(display-mode: fullscreen)').matches && !document.fullscreenElement) {
    fullscreenBtn.style.display = 'none';
  }

  let fsRestoreEl = null;
  function showFullscreenRestore() {
    if (!fsRestoreEl) {
      fsRestoreEl = document.createElement('div');
      fsRestoreEl.className = 'fs-restore';
      // ブラウザのままでは「戻る」で全画面が解けるのは止められない。ホーム画面に追加したSIDE-OPSなら解けないことを添える
      fsRestoreEl.innerHTML = '<div class="fs-restore-pill"><div class="fs-restore-text"><span>画面をタップすると全画面に戻ります</span>'
        + '<small>ホーム画面に追加したSIDE-OPSなら、戻るで全画面は解けません</small></div>'
        + '<button type="button" class="fs-restore-off">全画面をやめる</button></div>';
      fsRestoreEl.addEventListener('click', (e) => {
        hideFullscreenRestore();
        if (e.target.closest('.fs-restore-off')) { fsWanted = false; return; }
        document.documentElement.requestFullscreen().catch(() => { fsWanted = false; });
      });
      document.body.appendChild(fsRestoreEl);
    }
    fsRestoreEl.classList.add('is-open');
  }
  function hideFullscreenRestore() {
    if (fsRestoreEl) fsRestoreEl.classList.remove('is-open');
  }

  fullscreenBtn.addEventListener('click', () => {
    hideFullscreenRestore();
    if (document.fullscreenElement) {
      fsWanted = false;
      document.exitFullscreen();
    } else {
      fsWanted = true;
      document.documentElement.requestFullscreen().catch(() => { fsWanted = false; });
    }
  });
  document.addEventListener('fullscreenchange', () => {
    updateFullscreenBtnState();
    if (document.fullscreenElement) { hideFullscreenRestore(); return; }
    if (!fsWanted) return;
    if (!isTouchUi()) { fsWanted = false; return; } // PC：Escなどで自分でやめた
    const exitedAt = Date.now();
    setTimeout(() => {
      if (document.fullscreenElement || !fsWanted) return;
      const hidden = document.visibilityState !== 'visible' || fsHiddenAt >= exitedAt - FS_HIDDEN_WINDOW_MS;
      const picking = Date.now() - fsPickerAt < FS_PICKER_GRACE_MS;
      if (!hidden && !picking && window.SideOpsBackNav) window.SideOpsBackNav.backOne();
      showFullscreenRestore();
    }, FS_BACK_SETTLE_MS);
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') fsHiddenAt = Date.now();
  });
  // 画像などを選ぶ画面：本体の input[type=file] と、Stageの中のアプリからの知らせ（'sideops:picker'）
  document.addEventListener('click', (e) => {
    if (e.target && e.target.matches && e.target.matches('input[type="file"]')) fsPickerAt = Date.now();
  }, true);
  window.addEventListener('message', (e) => {
    if (!stageFrame || e.source !== stageFrame.contentWindow) return;
    if (e.data && e.data.type === 'sideops:picker') fsPickerAt = Date.now();
  });
  updateFullscreenBtnState();

  // ☁ 同期：js/sync.js が読み込み後にボタンを有効にする（読み込めなければ無効のまま）。
  // 設計は docs/planning/claude_クラウド同期_仕様書.md

  const settingsOverlay = document.getElementById('settingsOverlay');
  const settingsBtn = document.getElementById('settingsBtn');
  const settingsCloseBtn = document.getElementById('settingsCloseBtn');
  function openSettings() { settingsOverlay.classList.add('is-open'); }
  function closeSettings() { settingsOverlay.classList.remove('is-open'); }
  settingsBtn.addEventListener('click', openSettings);
  settingsCloseBtn.addEventListener('click', closeSettings);
  settingsOverlay.addEventListener('click', (e) => {
    if (e.target === settingsOverlay) closeSettings();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && settingsOverlay.classList.contains('is-open')) closeSettings();
  });

  /* ===================== PANEL TRANSPARENCY CONTROL ===================== */
  // Applies to panel backgrounds only (現況 / タスク / 通知 / ガント).
  // Cover flow banners and the main Stage are intentionally excluded.
  let panelAlpha = 100;
  const alphaValueEl = document.getElementById('alphaValue');

  function applyAlpha() {
    document.documentElement.style.setProperty('--panel-alpha', (panelAlpha / 100).toFixed(2));
    alphaValueEl.textContent = `${panelAlpha}%`;
  }

  document.getElementById('alphaUp').addEventListener('click', () => {
    panelAlpha = Math.min(100, panelAlpha + 10);
    applyAlpha();
    saveSettingsPatch({ panelAlpha });
  });
  document.getElementById('alphaDown').addEventListener('click', () => {
    panelAlpha = Math.max(0, panelAlpha - 10);
    applyAlpha();
    saveSettingsPatch({ panelAlpha });
  });

  /* ===================== WALLPAPER SYSTEM (presets + custom upload) ===================== */
  // Sets --wallpaper (a background-image value) on :root. 'none' means no
  // image at all — just the existing grid-line pattern. Presets are
  // self-contained inline SVG gradients so nothing external needs to load.
  function svgWallpaper(svgBody) {
    return `url("data:image/svg+xml,${encodeURIComponent(svgBody)}")`;
  }

  const wallpaperPresets = [
    { id: 'none', label: 'なし', swatchClass: 'wp-none', value: 'none' },
    {
      id: 'nebula',
      label: 'ネビュラ',
      swatchStyle: 'background:radial-gradient(circle at 30% 30%, #1a3a4a, #05070a 70%)',
      value: svgWallpaper(`<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><defs><radialGradient id='g' cx='30%' cy='30%' r='70%'><stop offset='0%' stop-color='#123a44'/><stop offset='45%' stop-color='#0a1a24'/><stop offset='100%' stop-color='#05070a'/></radialGradient></defs><rect width='800' height='600' fill='url(#g)'/></svg>`)
    },
    {
      id: 'aurora',
      label: 'オーロラ',
      swatchStyle: 'background:linear-gradient(160deg, #0a2a2a, #0a0a2a 60%, #05070a)',
      value: svgWallpaper(`<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0%' stop-color='#0d3a3a'/><stop offset='55%' stop-color='#0a0a2e'/><stop offset='100%' stop-color='#05070a'/></linearGradient></defs><rect width='800' height='600' fill='url(#g)'/></svg>`)
    },
    {
      id: 'magenta-haze',
      label: 'マゼンタ靄',
      swatchStyle: 'background:radial-gradient(circle at 70% 70%, #3a0f24, #05070a 70%)',
      value: svgWallpaper(`<svg xmlns='http://www.w3.org/2000/svg' width='800' height='600'><defs><radialGradient id='g' cx='70%' cy='70%' r='75%'><stop offset='0%' stop-color='#3a1030'/><stop offset='50%' stop-color='#160a1a'/><stop offset='100%' stop-color='#05070a'/></radialGradient></defs><rect width='800' height='600' fill='url(#g)'/></svg>`)
    },
  ];

  const wallpaperSwatchesEl = document.getElementById('wallpaperSwatches');

  let currentWallpaperUrl = null; // the actual image URL behind --wallpaper, or null for 'none'
  const eyedropperBtn = document.getElementById('eyedropperBtn');

  // アップロード壁紙のメモリ上キャッシュ（DBの内容をそのまま反映）。
  // [{ id, name, dataUrl, addedAt }]。追加順（古い→新しい）で保持し、
  // WALLPAPER_UPLOAD_MAX_COUNT を超えたら先頭（最古）から削除する。
  let wallpaperUploads = [];

  function extractImageUrl(cssValue) {
    // cssValue is either 'none' or url("...")
    const m = /^url\("(.+)"\)$/.exec(cssValue);
    return m ? m[1] : null;
  }

  function applyWallpaper(value) {
    document.documentElement.style.setProperty('--wallpaper', value);
    currentWallpaperUrl = extractImageUrl(value);
    if (eyedropperBtn) eyedropperBtn.disabled = !currentWallpaperUrl;
  }

  function setActiveWallpaperSwatch(activeEl) {
    wallpaperSwatchesEl.querySelectorAll('.wallpaper-swatch').forEach(el => el.classList.remove('active'));
    if (activeEl) activeEl.classList.add('active');
  }

  function makeUploadWallpaperBtn(upload) {
    // uploadは { id, name, dataUrl, addedAt }。クリック時の値をこの
    // オブジェクト自身から読むクロージャにしておくことで、後から
    // 配列の並びが変わっても個々のボタンの動作は独立して壊れない。
    const thisWallpaperValue = `url("${upload.dataUrl}")`;
    const btn = document.createElement('button');
    btn.className = 'wallpaper-swatch';
    btn.title = upload.name;
    btn.style.backgroundImage = `url("${upload.dataUrl}")`;
    btn.addEventListener('click', () => {
      applyWallpaper(thisWallpaperValue);
      setActiveWallpaperSwatch(btn);
      saveSettingsPatch({ wallpaperValue: thisWallpaperValue });
    });
    return btn;
  }

  function buildWallpaperSwatches() {
    wallpaperSwatchesEl.innerHTML = '';
    wallpaperPresets.forEach(preset => {
      const btn = document.createElement('button');
      btn.className = 'wallpaper-swatch' + (preset.swatchClass ? ' ' + preset.swatchClass : '');
      btn.title = preset.label;
      if (preset.swatchStyle) btn.style.cssText = preset.swatchStyle;
      if (preset.id === 'none') btn.classList.add('active');
      btn.addEventListener('click', () => {
        applyWallpaper(preset.value);
        setActiveWallpaperSwatch(btn);
        saveSettingsPatch({ wallpaperValue: preset.value });
      });
      wallpaperSwatchesEl.appendChild(btn);
    });
    // 保存済みのアップロード壁紙があれば、プリセットの後ろに追加表示する
    wallpaperUploads.forEach(upload => {
      wallpaperSwatchesEl.appendChild(makeUploadWallpaperBtn(upload));
    });
  }
  buildWallpaperSwatches();

  // Custom upload: read the file as a data URL and add it as one more
  // selectable swatch (using the image itself as its thumbnail), so the
  // user can switch back to it later without re-uploading.
  const wallpaperFileInput = document.getElementById('wallpaperFileInput');
  document.getElementById('wallpaperUploadBtn').addEventListener('click', () => {
    wallpaperFileInput.click();
  });
  wallpaperFileInput.addEventListener('change', (e) => {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    // フールプルーフ：1枚あたりのサイズ上限（他のインポート機能と同じ基準）
    if (file.size > WALLPAPER_UPLOAD_MAX_BYTES) {
      showLauncherToast(`画像サイズが大きすぎます（上限${WALLPAPER_UPLOAD_MAX_BYTES / 1024 / 1024}MB）`);
      wallpaperFileInput.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = (ev) => {
      const upload = {
        id: 'wp_' + Date.now() + '_' + Math.random().toString(36).slice(2, 8),
        name: file.name,
        dataUrl: String(ev.target.result),
        addedAt: Date.now(),
      };
      wallpaperUploads.push(upload);
      // フールプルーフ：永続化する枚数の上限（3枚）。超えたら古いものから
      // 削除する（アップロード自体を拒否せず、操作を止めない方針）。
      while (wallpaperUploads.length > WALLPAPER_UPLOAD_MAX_COUNT) {
        wallpaperUploads.shift();
      }
      buildWallpaperSwatches();
      const thisWallpaperValue = `url("${upload.dataUrl}")`;
      applyWallpaper(thisWallpaperValue);
      // 追加したボタンは再構築後のDOMから探し直す（buildWallpaperSwatches
      // が毎回作り直すため、先に作った参照はもう使えない）
      const btns = wallpaperSwatchesEl.querySelectorAll('.wallpaper-swatch');
      setActiveWallpaperSwatch(btns[btns.length - 1]);
      saveWallpaperUploads(wallpaperUploads);      // 重いデータは専用レコードへ
      saveSettingsPatch({ wallpaperValue: thisWallpaperValue }); // 軽い方はmainレコードへ
    };
    reader.readAsDataURL(file);
    wallpaperFileInput.value = '';
  });

  /* ===================== THEME PRESET SYSTEM ===================== */
  // Each theme is a full set of design tokens. Swapping themes rewrites
  // these CSS custom properties on :root in one pass. This structure is
  // meant to make future user-defined/custom themes straightforward:
  // a user-authored theme is just another entry in this same shape.
  const themes = {
    dark: {
      label: 'ダーク（既定）',
      swatchBg: '#05070a', swatchAccent: '#00f0d0',
      tokens: {
        '--bg': '#05070a', '--bg-alt': '#070b10',
        '--panel-rgb': '14, 22, 32', '--panel-hi': '#121d29',
        '--line': '#1e3038', '--line-soft': '#14212a',
        '--cyan': '#00f0d0', '--cyan-dim': '#0a4a44',
        '--magenta': '#ff2f6e', '--magenta-dim': '#4a0f24',
        '--amber': '#ffb020',
        '--text': '#f5f9fa', '--text-dim': '#b8c4cc', '--text-faint': '#5c6b73',
        '--label-color': '#b8c4cc',
        '--panel-line': '#3d5c68', // 派生色だが、既定テーマは従来の見た目を厳密に維持するため明示
      }
    },
    light: {
      label: 'ライト',
      swatchBg: '#eef1f4', swatchAccent: '#0091a8',
      tokens: {
        '--bg': '#eef1f4', '--bg-alt': '#e2e7eb',
        '--panel-rgb': '255, 255, 255', '--panel-hi': '#ffffff',
        '--line': '#c7d0d6', '--line-soft': '#dbe2e7',
        '--cyan': '#0091a8', '--cyan-dim': '#bfe8ee',
        '--magenta': '#d81b60', '--magenta-dim': '#f6d0de',
        '--amber': '#b3720a',
        '--text': '#1a2226', '--text-dim': '#4a5a63', '--text-faint': '#8a99a1',
        '--label-color': '#4a5a63',
      }
    },
    vivid: {
      label: 'ビビッド',
      swatchBg: '#12071f', swatchAccent: '#ff3ec8',
      tokens: {
        '--bg': '#12071f', '--bg-alt': '#1a0a2b',
        '--panel-rgb': '30, 14, 46', '--panel-hi': '#26123a',
        '--line': '#4a2670', '--line-soft': '#301a4a',
        '--cyan': '#00e5ff', '--cyan-dim': '#0a5566',
        '--magenta': '#ff3ec8', '--magenta-dim': '#5c1046',
        '--amber': '#ffd400',
        '--text': '#fdf6ff', '--text-dim': '#d8c2ea', '--text-faint': '#8f6fae',
        '--label-color': '#d8c2ea',
      }
    },
    contrast: {
      label: '高コントラスト',
      swatchBg: '#000000', swatchAccent: '#ffff00',
      tokens: {
        '--bg': '#000000', '--bg-alt': '#0a0a0a',
        '--panel-rgb': '10, 10, 10', '--panel-hi': '#161616',
        '--line': '#444444', '--line-soft': '#2a2a2a',
        '--cyan': '#ffff00', '--cyan-dim': '#4a4a00',
        '--magenta': '#ff0040', '--magenta-dim': '#4a0018',
        '--amber': '#ff8800',
        '--text': '#ffffff', '--text-dim': '#e0e0e0', '--text-faint': '#a0a0a0',
        '--label-color': '#e0e0e0',
      }
    },
  };

  let currentTheme = 'dark';
  const root = document.documentElement;

  /* ===================== テーマトークンの補完（派生色の自動計算） =====================
     テーマの色は2種類に分けて扱う。
       ・基本色：人が決める色（プリセット定義／カスタム編集画面／スポイト生成）
       ・派生色：基本色から自動計算する色（薄い強調色・暗幕・影・STAGE用の色など）
     派生色を毎回ここで計算し直すことで、
       - カスタム／スポイトなど「基本色しか持たない」テーマでも全項目が揃う
       - 古い保存データ（新項目を持たない）でも前のテーマの色が残らない
     という2点を保証する（フールプルーフ）。 */
  const BASE_TOKEN_NAMES = [
    '--bg', '--bg-alt', '--panel-rgb', '--panel-hi', '--line', '--line-soft',
    '--cyan', '--cyan-dim', '--magenta', '--magenta-dim', '--amber',
    '--text', '--text-dim', '--text-faint', '--label-color', '--stage-bg',
  ];
  const RGB_SOURCE_TOKENS = [
    '--bg', '--bg-alt', '--panel-hi', '--line', '--line-soft',
    '--cyan', '--cyan-dim', '--magenta', '--magenta-dim', '--amber',
    '--text', '--text-dim', '--text-faint', '--stage-bg', '--stage-bg-alt',
  ];
  const FALLBACK_BASE = {
    '--bg': '#05070a', '--bg-alt': '#070b10', '--panel-rgb': '14, 22, 32', '--panel-hi': '#121d29',
    '--line': '#1e3038', '--line-soft': '#14212a', '--cyan': '#00f0d0', '--cyan-dim': '#0a4a44',
    '--magenta': '#ff2f6e', '--magenta-dim': '#4a0f24', '--amber': '#ffb020',
    '--text': '#f5f9fa', '--text-dim': '#b8c4cc', '--text-faint': '#5c6b73', '--label-color': '#b8c4cc',
  };

  function isHexColor(v) { return typeof v === 'string' && /^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(v.trim()); }
  function hexToRgbArr(hex) {
    let h = hex.trim().slice(1);
    if (h.length === 3) h = h.split('').map(c => c + c).join('');
    const n = parseInt(h, 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function rgbArrToHex(a) { return '#' + a.map(v => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join(''); }
  function mixHex(a, b, t) { // a→b を t(0〜1) の割合で混ぜる
    const x = hexToRgbArr(a), y = hexToRgbArr(b);
    return rgbArrToHex(x.map((v, i) => v + (y[i] - v) * t));
  }
  function isLightHex(hex) {
    const [r, g, b] = hexToRgbArr(hex);
    return (0.299 * r + 0.587 * g + 0.114 * b) > 150;
  }

  // 基本色だけを取り出す（カスタム編集の初期値用。STAGE背景が無い古いデータは背景色で補う）
  function pickBaseTokens(src) {
    const out = {};
    BASE_TOKEN_NAMES.forEach((name) => { if (src && src[name]) out[name] = src[name]; });
    if (!isHexColor(out['--stage-bg'])) out['--stage-bg'] = isHexColor(out['--bg']) ? out['--bg'] : FALLBACK_BASE['--bg'];
    return out;
  }

  function completeThemeTokens(src) {
    const t = Object.assign({}, src);
    // 基本色の欠け・不正値は既定値で補う（壊れた保存データでも画面が崩れないように）
    Object.entries(FALLBACK_BASE).forEach(([k, v]) => {
      if (k === '--panel-rgb') { if (!/^\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}\s*$/.test(t[k] || '')) t[k] = v; }
      else if (!isHexColor(t[k])) t[k] = v;
    });
    if (!isHexColor(t['--stage-bg'])) t['--stage-bg'] = t['--bg'];

    // パネル面（従来 --panel は本体のCSSに固定値で書かれていてテーマに追従していなかった）
    t['--panel'] = `rgb(${t['--panel-rgb']})`;
    if (!isHexColor(t['--panel-line'])) t['--panel-line'] = mixHex(t['--line'], t['--text-faint'], 0.5);
    // STAGE用の一段上の下地：STAGE背景が本体背景と同じなら既存のサブ背景をそのまま使う
    t['--stage-bg-alt'] = (t['--stage-bg'].toLowerCase() === t['--bg'].toLowerCase())
      ? t['--bg-alt']
      : mixHex(t['--stage-bg'], t['--text'], 0.04);
    t['--amber-dim'] = mixHex(t['--amber'], t['--bg'], 0.72);

    // 「R, G, B」形式（rgba() の中で透明度だけ変えて使うため。既存の --panel-rgb と同じ方式）
    RGB_SOURCE_TOKENS.forEach((name) => { t[name + '-rgb'] = hexToRgbArr(t[name]).join(', '); });

    // 暗幕・影：ダーク系は黒、ライト系は背景色ベース（白っぽい暗幕）にする
    const bgLight = isLightHex(t['--bg']);
    const stageLight = isLightHex(t['--stage-bg']);
    t['--scrim-rgb'] = bgLight ? t['--bg-rgb'] : '0, 0, 0';
    t['--shadow-rgb'] = bgLight ? '60, 75, 85' : '0, 0, 0';
    t['--stage-scrim-rgb'] = stageLight ? t['--stage-bg-rgb'] : '0, 0, 0';
    t['--stage-shadow-rgb'] = stageLight ? '60, 75, 85' : '0, 0, 0';
    // 強調色の上に乗せる文字色（選択範囲など）
    t['--on-accent'] = isLightHex(t['--cyan']) ? '#000000' : '#ffffff';
    // 壁紙の上に直接乗る文字（ヘッダのロゴ・日付・時計）の縁取り色：文字色と反対の明るさ
    t['--text-halo-rgb'] = isLightHex(t['--text']) ? '0, 0, 0' : '255, 255, 255';
    return t;
  }

  function applyTokenSet(baseTokens) {
    const full = completeThemeTokens(baseTokens);
    Object.entries(full).forEach(([prop, val]) => root.style.setProperty(prop, val));
  }

  function applyTheme(key) {
    const theme = themes[key];
    if (!theme) return;
    applyTokenSet(theme.tokens);
    currentTheme = key;
    document.querySelectorAll('.theme-swatch').forEach(sw => {
      sw.classList.toggle('active', sw.dataset.theme === key);
    });
    if (eyedropperBtn) eyedropperBtn.classList.toggle('active', key === 'eyedropper');
  }

  function buildThemeSwatches() {
    const wrap = document.getElementById('themeSwatches');
    wrap.innerHTML = ''; // 2回目以降の呼び出し（設定復元でeyedropper/customが
                          // 追加された後の再構築）でボタンが重複しないように
    Object.entries(themes).forEach(([key, theme]) => {
      // eyedropperは専用の入口ボタン（💧アイコン、theme-eyedropper-btn）
      // を別に持っているため、通常のスウォッチ一覧には並べない。
      // ここで除外しないと「スポイト」という名のスウォッチが一覧に
      // 紛れ込んで重複表示になる（シーバさん指摘・2026-09-22修正）。
      if (key === 'eyedropper') return;
      const btn = document.createElement('button');
      btn.className = 'theme-swatch' + (key === currentTheme ? ' active' : '');
      btn.dataset.theme = key;
      btn.title = theme.label;
      btn.style.setProperty('--_sw-bg', theme.swatchBg);
      btn.style.setProperty('--_sw-accent', theme.swatchAccent);
      btn.innerHTML = '<span class="ts-bg"></span><span class="ts-accent"></span>';
      btn.addEventListener('click', () => {
        applyTheme(key);
        saveSettingsPatch({ themeKey: key });
      });
      wrap.appendChild(btn);
    });
  }
  buildThemeSwatches();

  /* =====================================================================
     カスタムテーマ編集モーダル（15色それぞれを個別調整）

     シーバさん指示：
       - プリセット4種とスポイトの間に入口アイコンを新設
       - モーダルを開いた時の初期値は「現在選ばれているテーマの15色」
         （前回保存したカスタム値があればそれを優先）
       - 調整中はリアルタイムに画面全体へ反映
       - 保存すると、このアイコン＝themes.customとして以後再現できる
       - 保存以外の閉じ方（✕・Esc・背景クリック）はキャンセル扱いで、
         元々選ばれていたテーマの色に戻す
     ===================================================================== */
  const CUSTOM_THEME_TOKEN_LABELS = [
    ['--bg', '背景（基本）'],
    ['--bg-alt', '背景（サブ）'],
    ['--panel-rgb', 'パネル背景'],
    ['--panel-hi', 'パネル（明るめ）'],
    ['--line', '枠線'],
    ['--line-soft', '枠線（薄め）'],
    ['--cyan', 'アクセント1（シアン系）'],
    ['--cyan-dim', 'アクセント1（暗め）'],
    ['--magenta', 'アクセント2（マゼンタ系）'],
    ['--magenta-dim', 'アクセント2（暗め）'],
    ['--amber', 'アンバー'],
    ['--text', '文字（基本）'],
    ['--text-dim', '文字（やや薄め）'],
    ['--text-faint', '文字（薄め）'],
    ['--label-color', 'ラベル文字'],
    ['--stage-bg', 'STAGE（アプリ）背景'],
  ];

  // --panel-rgb だけは他の14トークンと違い "R, G, B"（カンマ区切り数値）
  // 形式で、<input type="color"> が扱えるHEX形式ではない。この2関数で
  // 相互変換する（他14トークンは元々HEXなのでそのまま素通しでよい）。
  function rgbStringToHex(rgbStr) {
    const parts = String(rgbStr).split(',').map(s => parseInt(s.trim(), 10));
    if (parts.length !== 3 || parts.some(n => Number.isNaN(n))) return '#000000';
    return '#' + parts.map(n => Math.min(255, Math.max(0, n)).toString(16).padStart(2, '0')).join('');
  }
  function hexToRgbString(hex) {
    const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
    if (!m) return '0, 0, 0';
    return [1, 2, 3].map(i => parseInt(m[i], 16)).join(', ');
  }
  function tokenToInputHex(tokenName, value) {
    return tokenName === '--panel-rgb' ? rgbStringToHex(value) : value;
  }
  function inputHexToTokenValue(tokenName, hex) {
    return tokenName === '--panel-rgb' ? hexToRgbString(hex) : hex;
  }

  const customThemeOverlay = document.getElementById('customThemeOverlay');
  const customThemeBtn = document.getElementById('customThemeBtn');
  const customThemeCloseBtn = document.getElementById('customThemeCloseBtn');
  const customThemeGrid = document.getElementById('customThemeGrid');
  const customThemeResetBtn = document.getElementById('customThemeResetBtn');
  const customThemeImportBtn = document.getElementById('customThemeImportBtn');
  const customThemeSaveBtn = document.getElementById('customThemeSaveBtn');

  let customThemeDraft = null;    // 編集中の15色（{ '--bg': '#...', ... }）
  let customThemeBaseline = null; // モーダルを開いた時点の値（「現在のテーマの色に戻す」用）
  let themeBeforeCustomEdit = null; // モーダルを開く直前に選ばれていたテーマキー（キャンセル時に戻す用）

  // 編集用バッファの色を画面へ即座に反映する。プリセットのactive表示は
  // 崩さない（applyThemeを使うとcurrentThemeが'custom'扱いになり、
  // まだ保存していないのにプリセット側のactive表示が消えてしまうため、
  // ここではCSS変数の直接書き換えのみ行う）。
  function applyCustomThemeDraftLive() {
    applyTokenSet(customThemeDraft);
  }

  function buildCustomThemeGrid() {
    customThemeGrid.innerHTML = '';
    CUSTOM_THEME_TOKEN_LABELS.forEach(([tokenName, label]) => {
      const row = document.createElement('div');
      row.className = 'custom-theme-row';

      const labelEl = document.createElement('label');
      labelEl.textContent = label;
      labelEl.title = tokenName;

      const colorInput = document.createElement('input');
      colorInput.type = 'color';
      colorInput.value = tokenToInputHex(tokenName, customThemeDraft[tokenName]);

      const hexInput = document.createElement('input');
      hexInput.type = 'text';
      hexInput.className = 'cts-hex';
      hexInput.maxLength = 7;
      hexInput.value = tokenToInputHex(tokenName, customThemeDraft[tokenName]);

      function commit(hex) {
        customThemeDraft[tokenName] = inputHexToTokenValue(tokenName, hex);
        applyCustomThemeDraftLive();
      }

      colorInput.addEventListener('input', () => {
        hexInput.value = colorInput.value;
        commit(colorInput.value);
      });
      hexInput.addEventListener('input', () => {
        const v = hexInput.value.trim();
        // 不正な途中入力（"#f"など）ではまだ反映しない。有効なHEXに
        // なった時だけ確定させる（フールプルーフ：壊れた色をCSSに
        // 渡さない）。
        if (/^#[0-9a-fA-F]{6}$/.test(v)) {
          colorInput.value = v;
          commit(v);
        }
      });

      row.appendChild(labelEl);
      row.appendChild(colorInput);
      row.appendChild(hexInput);
      customThemeGrid.appendChild(row);
    });
  }

  function openCustomThemeModal() {
    // カスタムテーマ編集モーダルは設定モーダルの中のボタンから開くため、
    // 両方が同時に重なって表示されないよう、設定モーダル側は閉じる。
    closeSettings();
    // 初期値：前回保存済みのカスタムテーマがあればそれ、なければ
    // 現在選ばれているテーマの15色をコピー（シーバさん合意済み仕様）。
    const source = themes.custom ? themes.custom.tokens : themes[currentTheme].tokens;
    customThemeDraft = pickBaseTokens(source);
    customThemeBaseline = pickBaseTokens(source);
    themeBeforeCustomEdit = currentTheme;
    buildCustomThemeGrid();
    customThemeOverlay.classList.add('is-open');
  }

  function closeCustomThemeModalCancelled() {
    // 保存以外の閉じ方は全てキャンセル扱い：元々選ばれていたテーマの
    // 色に戻す（シーバさん合意済み仕様）。
    customThemeOverlay.classList.remove('is-open');
    if (themeBeforeCustomEdit) applyTheme(themeBeforeCustomEdit);
    customThemeDraft = null;
    customThemeBaseline = null;
    themeBeforeCustomEdit = null;
  }

  customThemeBtn.addEventListener('click', openCustomThemeModal);
  customThemeCloseBtn.addEventListener('click', closeCustomThemeModalCancelled);
  customThemeOverlay.addEventListener('click', (e) => {
    if (e.target === customThemeOverlay) closeCustomThemeModalCancelled();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && customThemeOverlay.classList.contains('is-open')) {
      closeCustomThemeModalCancelled();
    }
  });

  // 「今の配色を取り込む」：この画面を開く直前に使っていたテーマ（プリセット・スポイト等）の
  // 基本色を下書きに読み込む。保存はしない（保存ボタンを押すまで確定しない）。
  function draftDiffersFrom(ref) {
    return BASE_TOKEN_NAMES.some((k) => String(customThemeDraft[k] || '').toLowerCase() !== String(ref[k] || '').toLowerCase());
  }
  customThemeImportBtn.addEventListener('click', () => {
    const srcTheme = themes[themeBeforeCustomEdit];
    if (!srcTheme) return;
    const imported = pickBaseTokens(srcTheme.tokens);
    if (!draftDiffersFrom(imported)) {
      alert('すでに今の配色と同じ色になっています。');
      return;
    }
    // フールプルーフ：編集途中の色がある場合は、上書きしてよいか確認する
    if (draftDiffersFrom(customThemeBaseline) &&
        !confirm('編集中の色を、今の配色（' + srcTheme.label + '）で上書きします。よろしいですか？')) {
      return;
    }
    customThemeDraft = imported;
    buildCustomThemeGrid();
    applyCustomThemeDraftLive();
  });

  customThemeResetBtn.addEventListener('click', () => {
    // 「現在のテーマの色に戻す」：保存はせず、モーダルを開いた時点の
    // 値（baseline）に編集用バッファを戻すだけ。
    customThemeDraft = Object.assign({}, customThemeBaseline);
    buildCustomThemeGrid();
    applyCustomThemeDraftLive();
  });

  customThemeSaveBtn.addEventListener('click', () => {
    const tokens = Object.assign({}, customThemeDraft);
    themes.custom = {
      label: 'カスタム',
      swatchBg: tokens['--bg'] || '#05070a',
      swatchAccent: tokens['--cyan'] || '#00f0d0',
      tokens,
    };
    buildThemeSwatches(); // themes.customをプリセット一覧にも反映
    applyTheme('custom');
    saveSettingsPatch({ themeKey: 'custom', customThemeTokens: tokens });
    customThemeOverlay.classList.remove('is-open');
    customThemeDraft = null;
    customThemeBaseline = null;
    themeBeforeCustomEdit = null;
  });


  /* ===================== EYEDROPPER THEME (generated from wallpaper) ===================== */
  // Samples the current wallpaper image on a hidden canvas, picks a dark
  // dominant color for backgrounds and a couple of vivid colors for
  // accents, then nudges everything for readable contrast before writing
  // it into `themes.eyedropper` and applying it like any other theme.

  function rgbToHsl(r, g, b) {
    r /= 255; g /= 255; b /= 255;
    const max = Math.max(r, g, b), min = Math.min(r, g, b);
    let h, s, l = (max + min) / 2;
    if (max === min) { h = s = 0; }
    else {
      const d = max - min;
      s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
      switch (max) {
        case r: h = (g - b) / d + (g < b ? 6 : 0); break;
        case g: h = (b - r) / d + 2; break;
        default: h = (r - g) / d + 4;
      }
      h /= 6;
    }
    return [h * 360, s * 100, l * 100];
  }

  function hslToHex(h, s, l) {
    h /= 360; s /= 100; l /= 100;
    let r, g, b;
    if (s === 0) { r = g = b = l; }
    else {
      const hue2rgb = (p, q, t) => {
        if (t < 0) t += 1;
        if (t > 1) t -= 1;
        if (t < 1/6) return p + (q - p) * 6 * t;
        if (t < 1/2) return q;
        if (t < 2/3) return p + (q - p) * (2/3 - t) * 6;
        return p;
      };
      const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
      const p = 2 * l - q;
      r = hue2rgb(p, q, h + 1/3);
      g = hue2rgb(p, q, h);
      b = hue2rgb(p, q, h - 1/3);
    }
    const toHex = v => Math.round(v * 255).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function rgbToHex(r, g, b) {
    const toHex = v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0');
    return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
  }

  function buildEyedropperTheme(imageUrl) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        try {
          const canvas = document.createElement('canvas');
          const size = 64; // downsample — we only need a color summary, not detail
          canvas.width = size;
          canvas.height = size;
          const ctx = canvas.getContext('2d');
          ctx.drawImage(img, 0, 0, size, size);
          const data = ctx.getImageData(0, 0, size, size).data;

          let rSum = 0, gSum = 0, bSum = 0, count = 0;
          let bestVivid = null, bestVividScore = -1;
          let bestVivid2 = null, bestVivid2Score = -1;

          for (let i = 0; i < data.length; i += 4) {
            const r = data[i], g = data[i+1], b = data[i+2];
            rSum += r; gSum += g; bSum += b; count++;
            const [h, s, l] = rgbToHsl(r, g, b);
            // score = how useful this pixel is as an accent: saturated, not too dark/bright
            const score = s * (1 - Math.abs(l - 55) / 55);
            if (score > bestVividScore) {
              bestVivid2Score = bestVividScore; bestVivid2 = bestVivid;
              bestVividScore = score; bestVivid = { r, g, b, h, s, l };
            } else if (score > bestVivid2Score && (!bestVivid || Math.abs(h - bestVivid.h) > 40)) {
              bestVivid2Score = score; bestVivid2 = { r, g, b, h, s, l };
            }
          }

          const avgR = rSum / count, avgG = gSum / count, avgB = bSum / count;
          const [, , avgL] = rgbToHsl(avgR, avgG, avgB);

          // Background: dominant hue, forced dark for readability regardless
          // of how bright the source image is.
          const [bgH, bgS] = rgbToHsl(avgR, avgG, avgB);
          const bg = hslToHex(bgH, Math.min(bgS, 35), 5);
          const bgAlt = hslToHex(bgH, Math.min(bgS, 35), 7);
          const panelHi = hslToHex(bgH, Math.min(bgS, 30), 11);
          const line = hslToHex(bgH, Math.min(bgS, 25), 20);
          const lineSoft = hslToHex(bgH, Math.min(bgS, 25), 13);

          // Accents: the two most vivid, distinct hues found, pulled to a
          // consistent brightness/saturation so they stay legible.
          const accent1 = bestVivid ? hslToHex(bestVivid.h, Math.max(bestVivid.s, 60), 55) : '#00f0d0';
          const accent2 = bestVivid2 ? hslToHex(bestVivid2.h, Math.max(bestVivid2.s, 60), 55) : '#ff2f6e';
          const accent1Dim = bestVivid ? hslToHex(bestVivid.h, Math.max(bestVivid.s, 50), 18) : '#0a4a44';
          const accent2Dim = bestVivid2 ? hslToHex(bestVivid2.h, Math.max(bestVivid2.s, 50), 18) : '#4a0f24';
          const amber = hslToHex((bestVivid ? bestVivid.h : 40) + 25, 70, 55);

          const panelRgbMatch = /^#(\w\w)(\w\w)(\w\w)$/.exec(bg);
          const panelRgb = panelRgbMatch
            ? `${parseInt(panelRgbMatch[1],16)}, ${parseInt(panelRgbMatch[2],16)}, ${parseInt(panelRgbMatch[3],16)}`
            : '14, 22, 32';

          themes.eyedropper = {
            label: 'スポイト（壁紙から生成）',
            swatchBg: bg, swatchAccent: accent1,
            tokens: {
              '--bg': bg, '--bg-alt': bgAlt,
              '--panel-rgb': panelRgb, '--panel-hi': panelHi,
              '--line': line, '--line-soft': lineSoft,
              '--cyan': accent1, '--cyan-dim': accent1Dim,
              '--magenta': accent2, '--magenta-dim': accent2Dim,
              '--amber': amber,
              '--text': '#f5f9fa', '--text-dim': '#c4ccd1', '--text-faint': '#7c8890',
              '--label-color': '#c4ccd1',
            }
          };
          resolve();
        } catch (err) {
          reject(err);
        }
      };
      img.onerror = reject;
      img.src = imageUrl;
    });
  }

  if (eyedropperBtn) {
    eyedropperBtn.addEventListener('click', async () => {
      if (!currentWallpaperUrl || eyedropperBtn.disabled) return;
      eyedropperBtn.disabled = true;
      try {
        await buildEyedropperTheme(currentWallpaperUrl);
        applyTheme('eyedropper');
        // シーバさん指示：スポイトで生成した色も保存し、リロード後も
        // 自動再適用する（壁紙が変わっても自動再生成はせず、保存時点の
        // 色をそのまま保持する仕様）。
        saveSettingsPatch({
          themeKey: 'eyedropper',
          eyedropperThemeTokens: themes.eyedropper.tokens,
        });
      } catch (err) {
        console.error('スポイトテーマの生成に失敗しました', err);
      } finally {
        eyedropperBtn.disabled = !currentWallpaperUrl;
      }
    });
  }

  // タスクパネル（DONE MORE の玄関）は js/task-panel.js（2026-12-29）

  /* ===================== VERTICAL COVER FLOW LOGIC =====================
     旧方式（固定配列のハードコード）はここに保険として残す。
     新方式が安定稼働したら、この丸ごとのコメントブロックごと削除してよい。

  const projects = [
    { cat: 'ツール', name: '画像生成プロンプト見本', src: 'apps/prompt-gallery.html', img: 'apps/img/prompt-gallery.jpg' },
    { cat: 'ツール ・ 統合予定', name: 'manuscript', src: 'apps/manuscript.html', img: 'apps/img/manuscript.jpg' },
    { cat: 'ツール ・ 統合予定', name: 'scaffold', src: 'apps/scaffold.html' },
    { cat: 'ツール', name: 'メモ', src: 'apps/memo.html', img: 'apps/img/memo.jpg' },
    { cat: '(仮) 音楽', name: 'Discotica', src: 'apps/discotica.html', img: 'apps/img/discotica.jpg' },
    { cat: '(仮)', name: '未定', src: 'apps/blank.html' },
    { cat: '', name: '＋ 追加', empty: true },
  ];

  const track = document.getElementById('cfTrack');
  let centerIndex = 0;

  function buildCoverflow() {
    track.innerHTML = '';
    projects.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'cf-item' + (p.empty ? ' empty' : '');
      el.dataset.index = i;
      if (p.empty) {
        el.textContent = '＋';
      } else {
        el.innerHTML = `<div class="p-cat">${p.cat}</div><div class="p-name">${p.name}</div>`;
        if (p.img) {
          el.style.backgroundImage = `linear-gradient(180deg, rgba(5,7,10,0) 40%, rgba(5,7,10,.9) 100%), url('${p.img}')`;
          el.style.backgroundSize = 'cover';
          el.style.backgroundPosition = 'center';
        }
      }
      el.addEventListener('click', (ev) => {
        if (i === centerIndex) {
          openStage(ev, projects[i]);
          return;
        }
        centerIndex = i;
        render();
      });
      track.appendChild(el);
    });
    render();
  }
  ===================== 旧方式ここまで ===================== */

  /* =====================================================================
     カバーフロー・ランチャー（新方式）

     3つの独立レイヤーでデータを持つ（詳細は制作資料 参照）：
       ① cards ストア … カバーフローの表示（カテゴリ・アプリの名称・
          カバー画像・並び順・どのapp（appId）を開くか）
       ② apps  ストア … アプリ本体の実体（type: 'builtin' は既存のapps/
          配下htmlへのパス参照。type: 'imported' は将来対応、本文＝文字列で保持）
       ③ 各アプリ専用のIndexedDB（sideops_memo等）… 今回は無関係・無改修

     誤作動防止の要：カード削除は①のみを消す。②（アプリ本体）や③（アプリの
     データ）は絶対に連動して消さない。②の削除は将来の「アプリ管理」画面
     （今回のスコープ外）でのみ行う設計とする。

     初期状態：マイグレーションは行わない（ユーザーの希望により、既存の
     6アプリも含めすべて「＋新規作成」から手動で登録し直す運用）。
  ===================================================================== */
  const LAUNCHER_DB_NAME = 'sideops_launcher';
  const LAUNCHER_DB_VERSION = 1;
  const CARDS_STORE = 'cards';
  const APPS_STORE = 'apps';
  let launcherDb = null;

  function openLauncherDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(LAUNCHER_DB_NAME, LAUNCHER_DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const _db = ev.target.result;
        if (!_db.objectStoreNames.contains(CARDS_STORE)) {
          const store = _db.createObjectStore(CARDS_STORE, { keyPath: 'id' });
          store.createIndex('order', 'order', { unique: false });
        }
        if (!_db.objectStoreNames.contains(APPS_STORE)) {
          _db.createObjectStore(APPS_STORE, { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function launcherStore(name, mode) {
    const tx = launcherDb.transaction(name, mode);
    return tx.objectStore(name);
  }
  function launcherGetAll(name) {
    return new Promise((resolve, reject) => {
      const req = launcherStore(name, 'readonly').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }
  function launcherGet(name, id) {
    return new Promise((resolve, reject) => {
      const req = launcherStore(name, 'readonly').get(id);
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => reject(req.error);
    });
  }
  function launcherPut(name, value) {
    return new Promise((resolve, reject) => {
      const req = launcherStore(name, 'readwrite').put(value);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  function launcherDelete(name, id) {
    return new Promise((resolve, reject) => {
      const req = launcherStore(name, 'readwrite').delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  // builtin（apps/配下に元から存在する、先天的なhtml）の選択肢一覧。
  // 「＋新規作成」モーダルの種類選択プルダウンに、このリストがそのまま表示される。
  // coverImg：選択時にカバー画像欄へ自動読み込みするデフォルト画像のパス
  // （未設定の場合は自動読み込みされず、従来通りユーザーが任意で選択する）。
  const BUILTIN_APP_CHOICES = [
    { name: 'PROMPTGALLERY', src: 'apps/prompt-gallery.html', coverImg: 'apps/img/prompt-gallery.jpg' },
    { name: 'PROMPTGALLERY RED', src: 'apps/prompt-gallery-red.html', coverImg: 'apps/img/prompt-gallery-red.jpg' },
    { name: 'MANUSCRIPT', src: 'apps/manuscript.html', coverImg: 'apps/img/manuscript.jpg' },
    { name: 'SCAFFOLD', src: 'apps/scaffold.html', coverImg: 'apps/img/scaffold.jpg' },
    { name: 'FIELDNOTES', src: 'apps/memo.html', coverImg: 'apps/img/memo.jpg' },
    { name: 'Discotica', src: 'apps/discotica.html', coverImg: 'apps/img/discotica.jpg' },
    { name: 'DONE MORE', src: 'apps/done-more.html', coverImg: 'apps/img/done-more.jpg' },
    { name: 'SCRIBIT', src: 'apps/scribit.html', coverImg: 'apps/img/scribit.jpg' },
    { name: 'MINDFRAME', src: 'apps/mindframe.html', coverImg: 'apps/img/mindframe.jpg' },
    // RECON：販売データの取込・分析
    { name: 'RECON', src: 'apps/recon.html', coverImg: 'apps/img/recon.jpg' },
    // LIBRARIUM：AIのべりすとの .novel から本文を取り込んで並べる本棚（2026-10-07）
    { name: 'LIBRARIUM', src: 'apps/librarium.html', coverImg: 'apps/img/librarium.jpg' },
    // STAMPWORKS：LINEスタンプの企画・プロンプト・透過と切り分け・書き出し（2026-10-10）
    { name: 'STAMPWORKS', src: 'apps/stampworks.html', coverImg: 'apps/img/stampworks.jpg' },
    // TAGFORGE：画像生成プロンプトのワードをカテゴリから選んで組み立て、コピーする（2026-11-20）
    { name: 'TAGFORGE', src: 'apps/tagforge.html', coverImg: 'apps/img/tagforge.jpg' },
    // PASTEUP：用意した画像に、画像（透過PNGも）と文字（吹き出し・台紙）を重ねて書き出す（2026-11-20）
    { name: 'PASTEUP', src: 'apps/pasteup.html', coverImg: 'apps/img/pasteup.jpg' },
    // COMICWORKS：物語→コンテ→素材→ページの4段階で漫画を作る（2027-01-02）
    { name: 'COMICWORKS', src: 'apps/comicworks.html', coverImg: 'apps/img/comicworks.jpg' },
    // REELWORKS：動画・画像・テキスト・BGMを並べて1本の動画に書き出す動画エディタ（2026-11-29）
    { name: 'REELWORKS', src: 'apps/reelworks.html', coverImg: 'apps/img/reelworks.jpg' },
    // BACKROOM：会員の継続の確認・招待と、会員だけが読む記事の管理（2026-12-29）
    { name: 'BACKROOM', src: 'apps/backroom.html', coverImg: 'apps/img/backroom.jpg' },
    { name: '未定（blank）', src: 'apps/blank.html' },
  ];

  // インポート（後天的アプリ）関連の定数
  const IMPORT_MAX_BYTES = 5 * 1024 * 1024; // 5MB。フールプルーフ：巨大htmlの誤選択による動作重量化を防止
  const IMPORT_ALLOWED_EXT = /\.(html|htm)$/i;
  // プルダウンの特別値。builtinのインデックス（0,1,2...）と衝突しない専用文字列にしてある
  const IMPORT_OPTION_VALUE = '__import__';

  let cards = [];   // メモリ上キャッシュ（cardsストアの内容）
  let apps = [];    // メモリ上キャッシュ（appsストアの内容）
  let cardImageUrls = new Map(); // cardId -> ObjectURL（描画のたびに作り直す）

  function revokeCardImageUrls() {
    cardImageUrls.forEach(u => URL.revokeObjectURL(u));
    cardImageUrls.clear();
  }

  function findAppForCard(card) {
    return apps.find(a => a.id === card.appId) || null;
  }

  const track = document.getElementById('cfTrack');
  let centerIndex = 0;

  async function loadLauncherData() {
    cards = await launcherGetAll(CARDS_STORE);
    cards.sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
    apps = await launcherGetAll(APPS_STORE);
  }

  function buildCoverflow() {
    revokeCardImageUrls();
    track.innerHTML = '';

    // 表示上のアイテム = 実カード群 ＋ 末尾の「＋新規作成」固定カード
    const displayItems = cards.map(c => ({ kind: 'card', card: c }));
    displayItems.push({ kind: 'add' });

    displayItems.forEach((item, i) => {
      const el = document.createElement('div');
      el.dataset.index = i;

      if (item.kind === 'add') {
        el.className = 'cf-item empty';
        el.textContent = '＋';
        el.addEventListener('click', (ev) => {
          if (i === centerIndex) {
            openLauncherAddModal();
            return;
          }
          centerIndex = i;
          render();
        });
      } else {
        const card = item.card;
        const app = findAppForCard(card);
        const displayName = card.overlayText && card.overlayText.trim()
          ? card.overlayText.trim()
          : (app ? app.name : '（本体未設定）');

        el.className = 'cf-item';
        el.innerHTML = `
          <div class="p-cat">${escapeHtmlLauncher(card.cat || '')}</div>
          <div class="p-name">${escapeHtmlLauncher(displayName)}</div>
          <button class="cf-item-delete-btn" type="button" title="カバーフローから削除">🗑</button>
        `;

        if (card.coverImage instanceof Blob) {
          const url = URL.createObjectURL(card.coverImage);
          cardImageUrls.set(card.id, url);
          el.style.backgroundImage = `linear-gradient(180deg, rgba(5,7,10,0) 40%, rgba(5,7,10,.9) 100%), url('${url}')`;
          // 見え方（2026-10-07）：手前のグラデーションは枠いっぱい、奥の画像は保存した見え方で
          const fb = window.SideOpsFrame ? window.SideOpsFrame.bgStyle(card.coverThumb, 16 / 9) : { size: 'cover', position: 'center' };
          el.style.backgroundSize = `cover, ${fb.size}`;
          el.style.backgroundPosition = `center, ${fb.position}`;
        }

        el.querySelector('.cf-item-delete-btn').addEventListener('click', (ev) => {
          ev.stopPropagation();
          openLauncherDeleteConfirm(card.id);
        });

        el.addEventListener('click', (ev) => {
          if (ev.target.closest('.cf-item-delete-btn')) return;
          if (i === centerIndex) {
            if (!app) {
              showLauncherToast('このカードに紐づくアプリ本体が見つかりません');
              return;
            }
            openStage(ev, { name: displayName, src: app.src, htmlContent: app.htmlContent, type: app.type, empty: false }, card.id);
            return;
          }
          centerIndex = i;
          render();
        });
      }

      track.appendChild(el);
    });

    if (centerIndex > displayItems.length - 1) centerIndex = displayItems.length - 1;
    render();
  }

  function escapeHtmlLauncher(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
    }[c]));
  }

  function showLauncherToast(msg) {
    const el = document.getElementById('launcherToast');
    if (!el) return;
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(showLauncherToast._t);
    showLauncherToast._t = setTimeout(() => el.classList.remove('show'), 2000);
  }

  /* ---- ＋新規作成モーダル ---- */
  const launcherAddOverlay = document.getElementById('launcherAddOverlay');
  const launcherAppPicker = document.getElementById('launcherAppPicker');
  const launcherImportZone = document.getElementById('launcherImportZone');
  const launcherImportDrop = document.getElementById('launcherImportDrop');
  const launcherImportDropText = document.getElementById('launcherImportDropText');
  const launcherImportInput = document.getElementById('launcherImportInput');
  const launcherImportNameInput = document.getElementById('launcherImportNameInput');
  const launcherCatInput = document.getElementById('launcherCatInput');
  const launcherCoverDrop = document.getElementById('launcherCoverDrop');
  const launcherCoverInput = document.getElementById('launcherCoverInput');
  const launcherOverlayInput = document.getElementById('launcherOverlayInput');
  const launcherAddCloseBtn = document.getElementById('launcherAddCloseBtn');
  const launcherAddCancelBtn = document.getElementById('launcherAddCancelBtn');
  const launcherAddSaveBtn = document.getElementById('launcherAddSaveBtn');

  let selectedBuiltinIndex = null;   // プルダウンでbuiltinを選んだ場合のインデックス
  let isImportMode = false;          // プルダウンで「インポート」を選んだかどうか
  let pendingCoverFile = null;
  let pendingCoverThumb = null;     // カバーの見え方（2026-10-07。apps/sideops-frame.js）。手動で選んだ画像だけ
  let coverIsUserSelected = false;   // ユーザーが手動でカバー画像を選択したか
                                      // （true の間は、builtin選び直しによる自動画像で上書きしない）
  let overlayIsUserEdited = false;   // ユーザーが「アプリの名称」欄を手動編集したか
                                      // （true の間は、builtin選び直しによる自動入力で上書きしない。
                                      //   coverIsUserSelectedと同じ考え方。2026-09-22追加）
  let pendingImportFile = null;      // 選択されたhtmlファイル（File）
  let pendingImportContent = null;   // 読み込み済みのhtml文字列

  // ・種類プルダウン（先天的アプリ一覧＋末尾に「ローカルhtmlをインポート」）を生成
  function renderAppPicker() {
    launcherAppPicker.innerHTML = '<option value="" disabled>選択してください</option>';
    BUILTIN_APP_CHOICES.forEach((choice, idx) => {
      const opt = document.createElement('option');
      opt.value = String(idx);
      opt.textContent = choice.name;
      launcherAppPicker.appendChild(opt);
    });
    const importOpt = document.createElement('option');
    importOpt.value = IMPORT_OPTION_VALUE;
    importOpt.textContent = 'ローカルhtmlをインポート（後天的アプリ）';
    launcherAppPicker.appendChild(importOpt);
    launcherAppPicker.value = '';
  }

  launcherAppPicker.addEventListener('change', () => {
    const v = launcherAppPicker.value;
    if (v === IMPORT_OPTION_VALUE) {
      selectedBuiltinIndex = null;
      isImportMode = true;
      launcherImportZone.classList.add('is-visible');
      launcherImportNameInput.style.display = '';
      // 直前に選んだ先天的アプリの画像が自動で入っていたら外す（手動で選んだ画像は残す）
      if (!coverIsUserSelected) loadBuiltinCoverImage(null);
    } else {
      selectedBuiltinIndex = Number(v);
      isImportMode = false;
      launcherImportZone.classList.remove('is-visible');
      launcherImportNameInput.style.display = 'none';
      // 先天的アプリを選んだ際、デフォルトのカバー画像があれば自動読み込みする。
      // ただしユーザーが既に手動で画像を選択済みの場合は上書きしない
      // （手動選択を優先。ユーザー合意済み仕様）。
      if (!coverIsUserSelected) {
        loadBuiltinCoverImage(BUILTIN_APP_CHOICES[selectedBuiltinIndex]);
      }
      // 「アプリの名称」欄も同様に、未入力（またはユーザーが未編集）の
      // 場合のみ先天的アプリの名前で自動的に埋める。カテゴリ表示は
      // 対応する初期値がBUILTIN_APP_CHOICESに存在しないため対象外
      // （シーバさん指示・2026-09-22）。
      if (!overlayIsUserEdited) {
        launcherOverlayInput.value = BUILTIN_APP_CHOICES[selectedBuiltinIndex].name;
      }
    }
  });

  // 「アプリの名称」欄にユーザー自身が何か入力したら、以降はbuiltin
  // 選び直しによる自動入力で上書きしない（coverIsUserSelectedと同じ
  // 考え方。JSによる自動代入はinputイベントを発火させないため、
  // ここでの検知は「ユーザーが実際にキーボード等で触れた場合」のみに
  // 正しく限定される）。
  launcherOverlayInput.addEventListener('input', () => {
    overlayIsUserEdited = true;
  });

  // builtinのデフォルトカバー画像（apps/img/配下）をfetchしてBlob化し、
  // 通常の「手動アップロードされた画像」と同じ扱いでプレビュー表示する。
  // coverImg未設定のbuiltin（blank）やインポートを選んだら、自動で入れた画像を外して空に戻す
  // （外さないと、直前に選んだアプリの画像がそのまま残り、別のアプリのカードに保存されてしまう）。
  // 読み込みは非同期なので、選び直しが速いと古い画像が後から届いて上書きすることがある。
  // 呼ぶたびに番号を進め、最後に呼んだ分の結果だけを使う。
  let coverLoadSeq = 0;
  function clearCoverDrop() {
    pendingCoverFile = null;
    pendingCoverThumb = null;
    launcherCoverDrop.classList.remove('has-image');
    launcherCoverDrop.innerHTML = '<span>クリックして画像を選択</span>';
    bindCoverDropClick();
    refreshCoverFrameUi();
  }
  async function loadBuiltinCoverImage(choice) {
    const seq = ++coverLoadSeq;
    if (!choice || !choice.coverImg) { clearCoverDrop(); return; }
    try {
      const res = await fetch(choice.coverImg);
      if (!res.ok) throw new Error('fetch failed: ' + res.status);
      const blob = await res.blob();
      // 届くまでの間に選び直された・手動で画像が選ばれた・モーダルが開き直された場合は捨てる
      if (seq !== coverLoadSeq || coverIsUserSelected) return;
      pendingCoverThumb = null;
      pendingCoverFile = blob;
      const url = URL.createObjectURL(blob);
      launcherCoverDrop.classList.add('has-image');
      launcherCoverDrop.innerHTML = `<img src="${url}" alt="preview">`;
      bindCoverDropClick();
      refreshCoverFrameUi();
    } catch (err) {
      // 自動読み込みに失敗しても致命的ではない（ユーザーが手動で選べば良いため）、
      // トーストは出さず静かに諦める。ただし直前のアプリの画像が残らないよう空に戻す
      console.error('デフォルトカバー画像の読み込みに失敗しました', err);
      if (seq === coverLoadSeq && !coverIsUserSelected) clearCoverDrop();
    }
  }

  function bindImportDropClick() {
    launcherImportDrop.onclick = () => launcherImportInput.click();
  }
  launcherImportInput.addEventListener('change', handleImportFileSelect);

  function handleImportFileSelect(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;

    // フールプルーフ①：拡張子チェック（.html / .htm のみ許可）
    if (!IMPORT_ALLOWED_EXT.test(file.name)) {
      showLauncherToast('.html または .htm ファイルを選択してください');
      launcherImportInput.value = '';
      return;
    }
    // フールプルーフ②：サイズ上限（5MB）。巨大ファイルの誤選択による動作重量化を防止
    if (file.size > IMPORT_MAX_BYTES) {
      showLauncherToast('ファイルサイズが大きすぎます（上限5MB）');
      launcherImportInput.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = () => {
      pendingImportFile = file;
      pendingImportContent = String(reader.result || '');
      launcherImportDrop.classList.add('has-file');
      launcherImportDropText.textContent = `選択中：${file.name}（${(file.size / 1024).toFixed(1)}KB）`;
      if (!launcherImportNameInput.value.trim()) {
        // 未入力の場合のみファイル名から自動補完（拡張子は除く）
        launcherImportNameInput.value = file.name.replace(IMPORT_ALLOWED_EXT, '');
      }
    };
    reader.onerror = () => {
      showLauncherToast('ファイルの読み込みに失敗しました');
      pendingImportFile = null;
      pendingImportContent = null;
    };
    reader.readAsText(file);
  }

  function bindCoverDropClick() {
    launcherCoverDrop.onclick = () => {
      const inp = document.createElement('input');
      inp.type = 'file'; inp.accept = 'image/*'; inp.style.display = 'none';
      inp.addEventListener('change', handleCoverSelect);
      document.body.appendChild(inp);
      inp.click();
      inp.addEventListener('change', () => setTimeout(() => inp.remove(), 0), { once: true });
    };
  }

  // カバーの見え方（2026-10-07。apps/sideops-frame.js）：プレビューに反映し、「見え方を調整」を出し入れする
  const launcherCoverFrameBtn = document.getElementById('launcherCoverFrameBtn');
  function refreshCoverFrameUi() {
    launcherCoverFrameBtn.hidden = !(pendingCoverFile && window.SideOpsFrame);
    const img = launcherCoverDrop.querySelector('img');
    if (img && window.SideOpsFrame) window.SideOpsFrame.applyImg(img, pendingCoverThumb, 16 / 9);
  }
  // afterSet＝画像を選んだ直後に開いたとき（キャンセルなら中央で切り抜きのまま）
  async function adjustLauncherCover(afterSet) {
    const file = pendingCoverFile;
    if (!file || !window.SideOpsFrame) return;
    const t = await window.SideOpsFrame.edit({
      src: file, aspect: 16 / 9, initial: pendingCoverThumb,
      label: afterSet ? 'カバー画像・下の「見え方を調整」から変えられます' : 'カバー画像',
    });
    if (!t || pendingCoverFile !== file) return; // キャンセル、または調整中に画像が変わった
    pendingCoverThumb = t;
    refreshCoverFrameUi();
  }
  launcherCoverFrameBtn.addEventListener('click', () => adjustLauncherCover(false));

  function handleCoverSelect(e) {
    const file = e.target.files && e.target.files[0];
    if (!file) return;
    // フールプルーフ：画像ファイル以外は受け付けない
    if (!file.type.startsWith('image/')) {
      showLauncherToast('画像ファイルを選択してください');
      return;
    }
    pendingCoverThumb = null;
    pendingCoverFile = file;
    coverIsUserSelected = true; // 以降、builtin選び直しによる自動上書きを止める
    const url = URL.createObjectURL(file);
    launcherCoverDrop.classList.add('has-image');
    launcherCoverDrop.innerHTML = `<img src="${url}" alt="preview">`;
    bindCoverDropClick();
    refreshCoverFrameUi();
    adjustLauncherCover(true); // 続けて見え方を決めてもらう（キャンセルなら中央で切り抜き）
  }

  function resetLauncherAddModal() {
    selectedBuiltinIndex = null;
    isImportMode = false;
    pendingCoverFile = null;
    coverIsUserSelected = false;
    overlayIsUserEdited = false;
    pendingImportFile = null;
    pendingImportContent = null;
    launcherCatInput.value = '';
    launcherOverlayInput.value = '';
    launcherImportNameInput.value = '';
    launcherImportNameInput.style.display = 'none';
    launcherImportZone.classList.remove('is-visible');
    launcherImportDrop.classList.remove('has-file');
    launcherImportDropText.textContent = 'クリックしてhtmlファイルを選択（.html / .htm、5MBまで）';
    launcherImportInput.value = '';
    coverLoadSeq++; // 前回開いたときの読み込みが後から届いても使わない
    clearCoverDrop();
    bindImportDropClick();
    renderAppPicker();
  }

  function openLauncherAddModal() {
    resetLauncherAddModal();
    launcherAddOverlay.classList.add('is-open');
  }
  function closeLauncherAddModal() {
    launcherAddOverlay.classList.remove('is-open');
  }
  launcherAddCloseBtn.addEventListener('click', closeLauncherAddModal);
  launcherAddCancelBtn.addEventListener('click', closeLauncherAddModal);
  launcherAddOverlay.addEventListener('click', (e) => { if (e.target === launcherAddOverlay) closeLauncherAddModal(); });

  launcherAddSaveBtn.addEventListener('click', async () => {
    // フールプルーフ：種類未選択のまま保存させない
    if (!isImportMode && selectedBuiltinIndex === null) {
      showLauncherToast('種類を選択してください');
      return;
    }
    // フールプルーフ：インポートモードでファイル未選択のまま保存させない
    if (isImportMode && !pendingImportContent) {
      showLauncherToast('インポートするhtmlファイルを選択してください');
      return;
    }

    const now = Date.now();

    try {
      // ② アプリ本体（apps ストア＝地図・目次の1件）を新規登録
      const appId = 'a_' + now + '_' + Math.random().toString(36).slice(2, 8);
      let appEntry;
      if (isImportMode) {
        const importedName = launcherImportNameInput.value.trim() || pendingImportFile.name.replace(IMPORT_ALLOWED_EXT, '');
        appEntry = {
          id: appId,
          name: importedName,
          type: 'imported',
          htmlContent: pendingImportContent,
          createdAt: now,
          updatedAt: now,
        };
      } else {
        const choice = BUILTIN_APP_CHOICES[selectedBuiltinIndex];
        appEntry = {
          id: appId,
          name: choice.name,
          type: 'builtin',
          src: choice.src,
          createdAt: now,
          updatedAt: now,
        };
      }
      await launcherPut(APPS_STORE, appEntry);

      // ① カードを新規登録
      const cardId = 'c_' + now + '_' + Math.random().toString(36).slice(2, 8);
      const maxOrder = cards.reduce((max, c) => Math.max(max, c.order ?? 0), -1);
      const cardEntry = {
        id: cardId,
        appId: appId,
        cat: launcherCatInput.value.trim(),
        overlayText: launcherOverlayInput.value.trim(),
        coverImage: pendingCoverFile || null,
        ...(pendingCoverFile && pendingCoverThumb ? { coverThumb: pendingCoverThumb } : {}),
        order: maxOrder + 1,
        createdAt: now,
        updatedAt: now,
      };
      await launcherPut(CARDS_STORE, cardEntry);

      await loadLauncherData();
      closeLauncherAddModal();
      showLauncherToast('カードを作成しました');
      buildCoverflow();
    } catch (err) {
      console.error('カード作成に失敗しました', err);
      showLauncherToast('作成に失敗しました');
    }
  });

  /* ---- カード削除確認（①のみ削除。②アプリ本体・③データは残す） ---- */
  const launcherDeleteOverlay = document.getElementById('launcherDeleteOverlay');
  const launcherDeleteCancelBtn = document.getElementById('launcherDeleteCancelBtn');
  const launcherDeleteConfirmBtn = document.getElementById('launcherDeleteConfirmBtn');
  let pendingDeleteCardId = null;

  function openLauncherDeleteConfirm(cardId) {
    pendingDeleteCardId = cardId;
    launcherDeleteOverlay.classList.add('is-open');
  }
  function closeLauncherDeleteConfirm() {
    pendingDeleteCardId = null;
    launcherDeleteOverlay.classList.remove('is-open');
  }
  launcherDeleteCancelBtn.addEventListener('click', closeLauncherDeleteConfirm);
  launcherDeleteOverlay.addEventListener('click', (e) => { if (e.target === launcherDeleteOverlay) closeLauncherDeleteConfirm(); });

  launcherDeleteConfirmBtn.addEventListener('click', async () => {
    if (!pendingDeleteCardId) return;
    try {
      // 誤作動防止：ここで削除するのは cards ストアのレコードのみ。
      // apps ストア（アプリ本体）・各アプリ専用DB（データ）には一切触れない。
      await launcherDelete(CARDS_STORE, pendingDeleteCardId);
      await loadLauncherData();
      showLauncherToast('カードを削除しました');
      closeLauncherDeleteConfirm();
      buildCoverflow();
    } catch (err) {
      console.error('カード削除に失敗しました', err);
      showLauncherToast('削除に失敗しました');
      closeLauncherDeleteConfirm();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (launcherDeleteOverlay.classList.contains('is-open')) closeLauncherDeleteConfirm();
    else if (launcherAddOverlay.classList.contains('is-open')) closeLauncherAddModal();
  });

  /* ---- カバーフローの並び順（2026-11-05）----
     設定の「カバーフロー」→［並び順を変える］で、設定の上に重ねて開く（設定を閉じてから開くと、閉じた分の履歴の
     後片付けの間は戻る操作の層を積めず、スマホの戻るボタンでSIDE-OPSから離れてしまうため）。
     手元の写し（カードIDの並び）を ⤒▲▼ で動かし、［決定］で保存する。
     歯止め：
       ・保存は1つの書き込み（トランザクション）。保存の直前にDBのカードを読み直し、並び順（order）と更新日時だけを
         変えて書き戻す（開いている間に同期がカバー画像などを変えていても、古い中身で上書きしない）。並びが変わらないカードは書かない
       ・開いている間に消えたカードは飛ばし、増えたカードは後ろに並べる
       ・並べ替えた後は、背景のクリックでは閉じない（✕・キャンセル・Esc・戻るボタンでは、保存せずに閉じる）
       ・Esc は自分だけを閉じる（下の設定の Esc まで届くと、1回で2つ閉じてしまう） */
  const launcherOrderOverlay = document.getElementById('launcherOrderOverlay');
  const launcherOrderList = document.getElementById('launcherOrderList');
  const launcherOrderNote = document.getElementById('launcherOrderNote');
  let orderIds = null;       // 並べ替え中の写し（カードIDの並び）。閉じている間は null
  let orderStartIds = [];    // 開いたときの並び
  let orderMovedId = null;   // 最後に動かしたカード（目立たせる）
  let orderThumbUrls = [];
  let orderSaving = false;

  const orderChanged = () => !!orderIds && orderIds.join('|') !== orderStartIds.join('|');
  function revokeOrderThumbs() { orderThumbUrls.forEach((u) => URL.revokeObjectURL(u)); orderThumbUrls = []; }
  function renderLauncherOrder(focusMove) {
    revokeOrderThumbs();
    launcherOrderList.innerHTML = orderIds.length ? '' : '<div class="app-manage-empty">カードはまだありません。</div>';
    orderIds.forEach((id, i) => {
      const card = cards.find((c) => c.id === id);
      if (!card) return;
      const app = findAppForCard(card);
      const name = card.overlayText && card.overlayText.trim() ? card.overlayText.trim() : (app ? app.name : '（本体未設定）');
      const first = i === 0, last = i === orderIds.length - 1;
      const row = document.createElement('div');
      row.className = 'launcher-order-row' + (id === orderMovedId ? ' is-moved' : '');
      row.dataset.id = id;
      row.innerHTML = `<span class="launcher-order-num">${i + 1}</span><span class="launcher-order-thumb"></span>
        <span class="launcher-order-name"><b>${escapeHtmlLauncher(name)}</b>${card.cat ? `<small>${escapeHtmlLauncher(card.cat)}</small>` : ''}</span>
        <button class="launcher-order-btn" type="button" data-move="top" title="いちばん上へ" aria-label="いちばん上へ"${first ? ' disabled' : ''}>⤒</button>
        <button class="launcher-order-btn" type="button" data-move="up" title="1つ上へ" aria-label="1つ上へ"${first ? ' disabled' : ''}>▲</button>
        <button class="launcher-order-btn" type="button" data-move="down" title="1つ下へ" aria-label="1つ下へ"${last ? ' disabled' : ''}>▼</button>`;
      if (card.coverImage instanceof Blob) {
        const url = URL.createObjectURL(card.coverImage);
        orderThumbUrls.push(url);
        const th = row.querySelector('.launcher-order-thumb');
        const fb = window.SideOpsFrame ? window.SideOpsFrame.bgStyle(card.coverThumb, 16 / 9) : { size: 'cover', position: 'center' };
        th.style.backgroundImage = `url('${url}')`;
        th.style.backgroundSize = fb.size;
        th.style.backgroundPosition = fb.position;
      }
      launcherOrderList.appendChild(row);
    });
    launcherOrderNote.textContent = orderChanged() ? 'まだ保存していません' : '';
    const moved = orderMovedId ? [...launcherOrderList.children].find((r) => r.dataset.id === orderMovedId) : null;
    if (moved) {
      moved.scrollIntoView({ block: 'nearest' });
      // 続けて同じボタンを押せるように（キーボードでの操作。押せなくなった向きなら何もしない）
      const again = focusMove && moved.querySelector(`[data-move="${focusMove}"]`);
      if (again && !again.disabled) again.focus({ preventScroll: true });
    }
  }
  function openLauncherOrder() {
    orderStartIds = cards.map((c) => c.id);
    orderIds = orderStartIds.slice();
    orderMovedId = null;
    renderLauncherOrder();
    launcherOrderOverlay.classList.add('is-open');
  }
  function closeLauncherOrder() {
    launcherOrderOverlay.classList.remove('is-open');
    orderIds = null;
    orderMovedId = null;
    revokeOrderThumbs();
    launcherOrderList.innerHTML = '';
  }
  launcherOrderList.addEventListener('click', (e) => {
    const btn = e.target.closest('.launcher-order-btn');
    if (!btn || btn.disabled || !orderIds) return;
    const id = btn.closest('.launcher-order-row').dataset.id;
    const i = orderIds.indexOf(id);
    const to = btn.dataset.move === 'top' ? 0 : btn.dataset.move === 'up' ? i - 1 : i + 1;
    if (i < 0 || to < 0 || to >= orderIds.length || to === i) return;
    orderIds.splice(i, 1);
    orderIds.splice(to, 0, id);
    orderMovedId = id;
    renderLauncherOrder(btn.dataset.move);
  });
  document.getElementById('launcherOrderSaveBtn').addEventListener('click', async () => {
    if (!orderIds || orderSaving) return;
    if (!orderChanged()) { closeLauncherOrder(); return; }
    orderSaving = true;
    const want = orderIds.slice();
    const centerId = cards[centerIndex] ? cards[centerIndex].id : null;
    try {
      await new Promise((resolve, reject) => {
        const tx = launcherDb.transaction(CARDS_STORE, 'readwrite');
        const os = tx.objectStore(CARDS_STORE);
        const req = os.getAll();
        req.onsuccess = () => {
          const now = Date.now();
          const all = req.result || [];
          const byId = new Map(all.map((c) => [c.id, c]));
          const added = all.filter((c) => !want.includes(c.id)).sort((a, b) => (a.order ?? 0) - (b.order ?? 0)).map((c) => c.id);
          want.filter((id) => byId.has(id)).concat(added).forEach((id, i) => {
            const c = byId.get(id);
            if (c.order !== i) os.put(Object.assign({}, c, { order: i, updatedAt: now }));
          });
        };
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
        tx.onabort = () => reject(tx.error || new Error('書き込みが中止されました'));
      });
      await loadLauncherData();
      closeLauncherOrder();
      const ci = centerId ? cards.findIndex((c) => c.id === centerId) : -1;
      if (ci >= 0) centerIndex = ci; // 見ていたカードを中央のままにする
      buildCoverflow();
      showLauncherToast('並び順を変えました');
    } catch (err) {
      console.error('カバーフローの並び順を保存できませんでした', err);
      showLauncherToast('保存できませんでした（並び順は変わっていません）');
    } finally {
      orderSaving = false;
    }
  });
  document.getElementById('launcherOrderCancelBtn').addEventListener('click', closeLauncherOrder);
  document.getElementById('launcherOrderCloseBtn').addEventListener('click', closeLauncherOrder);
  launcherOrderOverlay.addEventListener('click', (e) => { if (e.target === launcherOrderOverlay && !orderChanged()) closeLauncherOrder(); });
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || !launcherOrderOverlay.classList.contains('is-open')) return;
    e.stopPropagation(); // 下の設定の Esc（document で受けている）まで届かせない
    e.preventDefault();
    closeLauncherOrder();
  }, true);
  document.getElementById('openLauncherOrderBtn').addEventListener('click', () => {
    if (!launcherDb) { showLauncherToast('カードを読み込めていません'); return; }
    openLauncherOrder();
  });

  /* =====================================================================
     アプリ管理（段階③）：インポートした後天的アプリ（type: 'imported'）の
     本体削除機能。先天的アプリ（builtin）は一覧に出さず、削除もできない
     （builtinは apps/ 配下の実ファイル参照であり、SIDE-OPS本体機能として
     常に必要なため）。

     誤作動防止の要：
     ・削除対象は imported のみに限定（一覧生成時に type === 'imported' で
       フィルタ。誤ってbuiltinを削除できないようそもそもUIに出さない）
     ・アプリ本体を削除すると、紐づく cards レコードも連鎖削除される
       （ユーザー合意済みの仕様。旧来の「カード削除は①のみ」とは逆方向の
       操作であるため、削除確認ダイアログで参照カード件数と挙動を必ず明示）
     ・各アプリ専用のIndexedDB（sideops_memo等）は一切削除しない（データは
       温存。入口を失うだけで、同じhtmlを再インポートすれば理論上は再アクセス
       できるが、importedアプリは実体（htmlContent）そのものを保持しているため
       再インポートは実質「同じ内容の別アプリを作る」ことになる点に注意）
  ===================================================================== */
  const appManageOverlay = document.getElementById('appManageOverlay');
  const appManageList = document.getElementById('appManageList');
  const openAppManageBtn = document.getElementById('openAppManageBtn');
  const appManageCloseBtn = document.getElementById('appManageCloseBtn');
  const appManageCloseBtn2 = document.getElementById('appManageCloseBtn2');
  const appDeleteConfirmOverlay = document.getElementById('appDeleteConfirmOverlay');
  const appDeleteConfirmMsg = document.getElementById('appDeleteConfirmMsg');
  const appDeleteCancelBtn = document.getElementById('appDeleteCancelBtn');
  const appDeleteConfirmBtn = document.getElementById('appDeleteConfirmBtn');
  let pendingDeleteAppId = null;

  function countCardsForApp(appId) {
    return cards.filter(c => c.appId === appId).length;
  }

  function renderAppManageList() {
    const importedApps = apps.filter(a => a.type === 'imported');
    if (importedApps.length === 0) {
      appManageList.innerHTML = '<div class="app-manage-empty">インポートしたアプリはまだありません。</div>';
      return;
    }
    appManageList.innerHTML = '';
    importedApps.forEach(app => {
      const refCount = countCardsForApp(app.id);
      const row = document.createElement('div');
      row.className = 'app-manage-row';
      const dateStr = app.createdAt ? new Date(app.createdAt).toLocaleDateString('ja-JP') : '--';
      row.innerHTML = `
        <div class="app-manage-info">
          <div class="app-manage-name">${escapeHtmlLauncher(app.name)}</div>
          <div class="app-manage-meta${refCount > 0 ? ' has-refs' : ''}">
            登録日: ${dateStr}　参照カード: ${refCount}件${refCount > 0 ? '（削除するとカードも消えます）' : ''}
          </div>
        </div>
        <button class="app-manage-delete-btn" type="button" data-app-id="${app.id}">削除</button>
      `;
      row.querySelector('.app-manage-delete-btn').addEventListener('click', () => {
        openAppDeleteConfirm(app.id);
      });
      appManageList.appendChild(row);
    });
  }

  function openAppManage() {
    renderAppManageList();
    appManageOverlay.classList.add('is-open');
  }
  function closeAppManage() {
    appManageOverlay.classList.remove('is-open');
  }
  openAppManageBtn.addEventListener('click', () => {
    closeSettings();
    openAppManage();
  });
  appManageCloseBtn.addEventListener('click', closeAppManage);
  appManageCloseBtn2.addEventListener('click', closeAppManage);
  appManageOverlay.addEventListener('click', (e) => { if (e.target === appManageOverlay) closeAppManage(); });

  function openAppDeleteConfirm(appId) {
    const app = apps.find(a => a.id === appId);
    if (!app) return;
    pendingDeleteAppId = appId;
    const refCount = countCardsForApp(appId);
    if (refCount > 0) {
      // フールプルーフ：参照カードがある場合は、連鎖削除の影響を明示した強い警告文にする
      appDeleteConfirmMsg.innerHTML =
        `「${escapeHtmlLauncher(app.name)}」を削除します。<br><br>` +
        `<strong style="color:var(--magenta);">このアプリはカバーフローに${refCount}件のカードとして登録されています。` +
        `アプリ本体を削除すると、それらのカードも同時に削除されます。</strong><br><br>` +
        `※アプリが保存していたデータ自体（メモの内容など）は削除されません。この操作は取り消せません。よろしいですか？`;
    } else {
      appDeleteConfirmMsg.innerHTML =
        `「${escapeHtmlLauncher(app.name)}」を削除します。<br><br>` +
        `このアプリを参照しているカードはありません。この操作は取り消せません。よろしいですか？`;
    }
    appDeleteConfirmOverlay.classList.add('is-open');
  }
  function closeAppDeleteConfirm() {
    pendingDeleteAppId = null;
    appDeleteConfirmOverlay.classList.remove('is-open');
  }
  appDeleteCancelBtn.addEventListener('click', closeAppDeleteConfirm);
  appDeleteConfirmOverlay.addEventListener('click', (e) => { if (e.target === appDeleteConfirmOverlay) closeAppDeleteConfirm(); });

  appDeleteConfirmBtn.addEventListener('click', async () => {
    if (!pendingDeleteAppId) return;
    const appId = pendingDeleteAppId;
    try {
      // 連鎖削除：このappIdを参照している cards レコードを全て先に削除
      const affectedCards = cards.filter(c => c.appId === appId);
      for (const c of affectedCards) {
        await launcherDelete(CARDS_STORE, c.id);
      }
      // ② アプリ本体を削除（③各アプリ専用DBのデータには一切触れない）
      await launcherDelete(APPS_STORE, appId);

      await loadLauncherData();
      closeAppDeleteConfirm();
      showLauncherToast(affectedCards.length > 0
        ? `アプリと紐づくカード${affectedCards.length}件を削除しました`
        : 'アプリを削除しました');
      renderAppManageList();
      buildCoverflow();
    } catch (err) {
      console.error('アプリ本体の削除に失敗しました', err);
      showLauncherToast('削除に失敗しました');
      closeAppDeleteConfirm();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (appDeleteConfirmOverlay.classList.contains('is-open')) closeAppDeleteConfirm();
    else if (appManageOverlay.classList.contains('is-open')) closeAppManage();
  });

  function shortestOffset(i, center, len) {
    let raw = i - center;
    if (raw > len / 2) raw -= len;
    if (raw < -len / 2) raw += len;
    return raw;
  }

  /* ===================== STAGE EXPAND/COLLAPSE ===================== */
  // The stage is a reserved black surface, empty by default. Clicking the
  // already-centered cover flow banner expands its content into the stage,
  // scaling in from the banner's actual click position (ev.clientX/Y are
  // real pointer coordinates and remain correct even though the banner
  // itself sits inside a 3D-tilted, rotated container).
  const stageEl = document.getElementById('stageEl');
  const stageContent = document.getElementById('stageContent');
  const stageBody = document.getElementById('stageBody');
  const stagePlaceholder = document.getElementById('stagePlaceholder');
  const stageSizeVerticalBtn = document.getElementById('stageSizeVerticalBtn');
  const stageSizeFullBtn = document.getElementById('stageSizeFullBtn');
  let stageFrame = null; // 現在表示中のiframe（開いていなければnull）
  let currentStageCardId = null; // 開いているStageがどのカードのものか（サイズモード保存用）

  // 表示モードは3状態のうちどれか1つ（ラジオボタン的な排他選択）：
  //   'normal'   … 元のGrid枠と同じ左右位置・上下位置
  //   'vertical' … 上端〜下端いっぱい。左右幅は通常時のStage枠のまま
  //                （カバーフロー・右カラムは隠さない）。left/widthは
  //                ウィンドウサイズで変わるためJSで動的計算する
  //                （6.3節の教訓：固定ピクセル値を使わない）
  //   'full'     … 四方いっぱい（完全フルスクリーン）
  function computeNormalStageRect() {
    // 通常時のStage位置を、実在する隣接パネル（header / .left-col / .right-col /
    // .timeline-panel）の getBoundingClientRect() から動的に算出する。CSS側でその
    // 値を直接再現するのが難しいため（rotateYが掛かった祖先を挟むレイアウトの
    // ため）、JS側で隣接パネルの実際の画面上の端を基準点として使う
    // （6.3節の教訓：固定ピクセル値を使わず、実測のrectを基準にする）。
    const header = document.querySelector('header.top');
    const leftCol = document.querySelector('.left-col');
    const rightCol = document.querySelector('.right-col');
    const timelineEl = document.querySelector('.timeline-panel');
    const headerRect = header.getBoundingClientRect();
    const leftRect = leftCol.getBoundingClientRect();
    const rightRect = rightCol.getBoundingClientRect();
    const timelineRect = timelineEl.getBoundingClientRect();
    return {
      left: leftRect.right + 14, // .shell の gap 分
      right: window.innerWidth - rightRect.left + 14,
      top: headerRect.bottom + 14,
      bottom: window.innerHeight - timelineRect.top + 14,
    };
  }

  function applyStageSizeMode(mode) {
    // スマホ幅では、カードに保存された表示モードに関わらず常に四方いっぱい。
    // ただし保存値（sizeMode）とボタンの選択状態は元のまま残すので、
    // PC幅に戻った瞬間に本来のモードへ自然に復帰する。
    // （隠れた4パネルの位置から通常/縦モードの座標を計算させないための歯止め）
    const effectiveMode = isMobileLayout() ? 'full' : mode;
    stageEl.classList.remove('stage-mode-full');
    if (effectiveMode === 'full') {
      stageEl.classList.add('stage-mode-full');
      stageEl.style.top = '';
      stageEl.style.bottom = '';
      stageEl.style.left = '';
      stageEl.style.right = '';
      stageEl.style.width = '';
    } else if (effectiveMode === 'vertical') {
      const normalRect = computeNormalStageRect();
      stageEl.style.top = '0px';
      stageEl.style.bottom = '0px';
      stageEl.style.left = normalRect.left + 'px';
      stageEl.style.right = normalRect.right + 'px';
      stageEl.style.width = '';
    } else {
      // normal
      const normalRect = computeNormalStageRect();
      stageEl.style.top = normalRect.top + 'px';
      stageEl.style.bottom = normalRect.bottom + 'px';
      stageEl.style.left = normalRect.left + 'px';
      stageEl.style.right = normalRect.right + 'px';
      stageEl.style.width = '';
    }
    stageSizeVerticalBtn.classList.toggle('is-active', mode === 'vertical');
    stageSizeFullBtn.classList.toggle('is-active', mode === 'full');
  }

  async function setStageSizeMode(mode) {
    applyStageSizeMode(mode);
    // カードごとに永続化。「＋新規作成」等、カードに紐づかないStage表示は対象外
    if (!currentStageCardId) return;
    const card = cards.find(c => c.id === currentStageCardId);
    if (!card) return;
    card.sizeMode = mode;
    try {
      await launcherPut(CARDS_STORE, card);
    } catch (err) {
      console.error('表示モードの保存に失敗しました', err);
    }
  }

  stageSizeVerticalBtn.addEventListener('click', () => {
    const next = stageSizeVerticalBtn.classList.contains('is-active') ? 'normal' : 'vertical';
    setStageSizeMode(next);
  });
  stageSizeFullBtn.addEventListener('click', () => {
    const next = stageSizeFullBtn.classList.contains('is-active') ? 'normal' : 'full';
    setStageSizeMode(next);
  });
  // ウィンドウサイズが変わっても vertical/normal モードの左右位置が追従するように
  window.addEventListener('resize', () => {
    if (!stageEl.classList.contains('is-open')) return;
    const activeMode = stageSizeFullBtn.classList.contains('is-active') ? 'full'
      : (stageSizeVerticalBtn.classList.contains('is-active') ? 'vertical' : 'normal');
    applyStageSizeMode(activeMode);
  });

  /* ===================== 戻る操作で閉じる（History API） =====================
     スマホの戻るボタン／戻るジェスチャー、PCのブラウザの「戻る」（マウスの戻るボタン・Alt+←）で、
     いちばん上に開いているものを1つずつ閉じる：本体のモーダル → Stageの中のアプリのモーダル → Stage。
     仕組みと歯止めは js/back-nav.js（SideOpsBackNav）にまとめてある（2026-10-06。それまでは
     ここで Stage だけを扱っていた）。ここでは次の3つをつなぐ：
       ・Stage：開いたときに1層（開いたまま別のアプリへ切り替えても積み増さない）
       ・Stageの中のアプリのモーダル：アプリ側（apps/sideops-theme-bridge.js）が開いている数を
         知らせてくるので、増えたら層を積み、減ったら消費する。戻る操作では、アプリに
         「いちばん上を1つ閉じて」と頼む（'sideops:back'）
       ・本体のモーダル：is-open の付け外しを見て層を積む・消費する（SideOpsBackNav.watchOverlay）
     iframe内のアプリは履歴に触らない前提（触ると本体の履歴と混ざる）。
     詳細は docs/core/claude_メインステージ_仕様書.md「戻る操作」 */
  const BackNav = window.SideOpsBackNav || null; // 読み込めなかったときは、従来どおり✕で閉じるだけ
  let stageBackLayer = null;   // Stageの層（積んでいなければnull）
  let appBackLayers = [];      // 今のStageのアプリのモーダルの層（下から順）

  function pushStageHistory() {
    if (!BackNav || stageBackLayer) return; // 開いたまま別のアプリへ切り替えた場合：積み増さない
    // force：同期を待ってから開いた場合など、操作から時間が経っていても積む（2026-10-06より前と同じ動き）
    stageBackLayer = BackNav.push('stage', () => {
      stageBackLayer = null;
      appBackLayers = [];
      closeStageView();
    }, { force: true });
  }

  // ✕で閉じたとき：Stageの層と、その上のアプリのモーダルの層をまとめて消費する
  function consumeStageHistory() {
    if (!BackNav) return;
    const layers = [stageBackLayer].concat(appBackLayers);
    stageBackLayer = null;
    appBackLayers = [];
    BackNav.release(layers);
  }

  // アプリを切り替えたとき：前のアプリのモーダルの層だけを消費する（Stageの層は残す）
  function releaseAppBackLayers() {
    if (!BackNav || !appBackLayers.length) return;
    const layers = appBackLayers;
    appBackLayers = [];
    BackNav.release(layers);
  }

  window.addEventListener('message', (e) => {
    if (!BackNav || !stageFrame || e.source !== stageFrame.contentWindow) return;
    const data = e.data;
    if (!data || data.type !== 'sideops:back-layers') return;
    const count = Math.max(0, Math.min(20, Math.floor(Number(data.count)) || 0));
    if (count < appBackLayers.length) BackNav.release(appBackLayers.splice(count));
    while (stageBackLayer && appBackLayers.length < count) {
      const layer = BackNav.push('app', () => {
        const i = appBackLayers.indexOf(layer);
        if (i >= 0) appBackLayers.splice(i, 1);
        try { if (stageFrame) stageFrame.contentWindow.postMessage({ type: 'sideops:back' }, '*'); } catch (err) { /* 送れなければ何もしない */ }
      });
      if (!layer) break; // 積めなかった（操作の外など）：戻る操作ではStageごと閉じることになる
      appBackLayers.push(layer);
    }
  });

  // 本体のモーダル（同期の進み具合・確認のダイアログは、答えを待つものなので戻る操作の対象にしない）
  if (BackNav) {
    ['settingsOverlay', 'customThemeOverlay', 'appManageOverlay', 'appDeleteConfirmOverlay',
      'launcherAddOverlay', 'launcherDeleteOverlay', 'launcherDupOverlay', 'launcherOrderOverlay', 'syncOverlay', 'syncDiff']
      .forEach((id) => BackNav.watchOverlay(document.getElementById(id)));
  }

  function openStage(ev, project, cardId) {
    // ✕で閉じた直後、履歴の後片付け（数十ms程度）が終わるまでは開かない。
    // 後片付けの「戻る」が新しく開いたStageを閉じてしまう食い違いを防ぐ
    if (BackNav && BackNav.busy()) return;
    // 開いた直後の同期（js/sync.js）が終わるまでは、アプリを開くのを待たせる
    // （古いデータのまま編集を始めないように）。待たせたときは、同期の後にこの関数を呼び直す
    if (typeof window.SideOpsSyncGate === 'function' && window.SideOpsSyncGate(() => openStage(ev, project, cardId))) return;
    releaseAppBackLayers(); // 開いたまま別のアプリへ切り替えるとき、前のアプリのモーダルの層を片付ける
    currentStageCardId = cardId || null;
    const card = cardId ? cards.find(c => c.id === cardId) : null;
    const mode = (card && card.sizeMode) || 'normal';
    applyStageSizeMode(mode);

    const stageRect = stageEl.getBoundingClientRect();
    const originX = ((ev.clientX - stageRect.left) / stageRect.width) * 100 + '%';
    const originY = ((ev.clientY - stageRect.top) / stageRect.height) * 100 + '%';
    stageContent.style.setProperty('--origin-x', originX);
    stageContent.style.setProperty('--origin-y', originY);

    if (project && !project.empty && (project.src || project.htmlContent)) {
      document.getElementById('stageTag').textContent = project.name;
      // 「＋追加」以外のアプリカードは、Stage内にiframeでダミー/実アプリを読み込む。
      // 既存のiframeがあれば一旦除去してから作り直す（同じアプリの再クリックも含め、
      // 毎回リロードして状態をリセットする挙動にしている）。
      retireStageFrame(stageFrame);
      stagePlaceholder.style.display = 'none';
      stageFrame = document.createElement('iframe');
      stageFrame.className = 'stage-frame';
      if (project.type === 'imported') {
        // インポートされたhtmlは実ファイルパスを持たないため、srcdocで直接描画する
        stageFrame.srcdoc = project.htmlContent;
      } else {
        stageFrame.src = project.src;
      }
      stageFrame.title = project.name;
      // INTELへ要約を送ってよいアプリかどうかの判定用（先天的アプリの src だけを覚える。インポートしたアプリは null）
      stageFeedSrc = project.type === 'builtin' && typeof project.src === 'string' ? project.src : null;
      attachThemeBridge(stageFrame); // 本体テーマをアプリへ届ける（読み込み完了時に送信）
      stageBody.appendChild(stageFrame);
    } else {
      // 「＋追加」カード：現状はまだアプリ枠の追加UI未実装のため、プレースホルダー表示のまま。
      document.getElementById('stageTag').textContent = '--';
      retireStageFrame(stageFrame); stageFrame = null; stageFeedSrc = null;
      stagePlaceholder.style.display = '';
    }
    stageEl.classList.add('is-open');
    pushStageHistory(); // 戻る操作で閉じられるよう履歴を1件積む（開いたままの切り替えでは積み増さない）
  }

  // 閉じたiframeは、アプリが未保存の入力を書き込み終えるまで待ってから破棄する。
  // 即座にremove()すると、アプリ側の非同期保存（IndexedDB）が途中で打ち切られ、
  // 入力直後に閉じた内容が消える。バックグラウンドで動かし続けないよう猶予は短く固定。
  const STAGE_FRAME_RETIRE_MS = 1500;
  function retireStageFrame(frame) {
    if (!frame) return;
    frame.style.display = 'none';
    try {
      const targetOrigin = (location.origin && location.origin !== 'null') ? location.origin : '*';
      frame.contentWindow.postMessage({ type: 'sideops:stage-closing' }, targetOrigin);
    } catch (err) { /* 読み込み前などで送れない場合は猶予だけ置く */ }
    setTimeout(() => frame.remove(), STAGE_FRAME_RETIRE_MS);
  }

  // Stageの見た目を閉じる共通部分（戻る操作・✕の両方から使う）
  function closeStageView() {
    stageEl.classList.remove('is-open');
    // iframeは閉じたら破棄する（バックグラウンドで動かし続けない）。保存の猶予は retireStageFrame を参照
    if (stageFrame) { retireStageFrame(stageFrame); stageFrame = null; }
    stageFeedSrc = null;
    stagePlaceholder.style.display = '';
    currentStageCardId = null;
    document.getElementById('stageTag').textContent = '--'; // Stageが閉じている間は「何も開かれていない」表示に戻す
  }

  // 画面上の操作（✕）で閉じる：見た目を閉じたうえで、戻る操作用に積んだ履歴1件を消費する
  function closeStage() {
    closeStageView();
    consumeStageHistory();
  }

  document.getElementById('stageCloseBtn').addEventListener('click', () => closeStage());

  /* ===================== THEME BRIDGE（本体 → Stage内アプリ） =====================
     本体のテーマ色（15色のCSS変数）を、Stageに開いているアプリへ postMessage で届ける。
     アプリ側は apps/sideops-theme-bridge.js を読み込んでいれば受け取って反映する
     （読み込んでいないアプリには何も起きない＝既存アプリを壊さない opt-in 方式）。
     - 送信タイミング：
         ① iframe の読み込み完了時
         ② アプリ側からの要求（'sideops:theme-request'）受信時
         ③ :root の style 属性が変わった時（プリセット／カスタム編集中のライブ反映／
            スポイト、どの経路でテーマが変わっても拾えるよう MutationObserver で監視）
     - 同じ内容を連続送信しないよう、直前に送った内容と比較してから送る。
     - 送るのは許可リストの15色のみ（壁紙などの巨大な値は送らない）。 */
  const THEME_BRIDGE_TOKENS = Object.keys(completeThemeTokens(themes.dark.tokens));
  let themeBridgeLastSent = null;
  let themeBridgeRafId = null;

  function collectThemeTokens() {
    const cs = getComputedStyle(root);
    const tokens = {};
    THEME_BRIDGE_TOKENS.forEach((name) => {
      const v = cs.getPropertyValue(name).trim();
      if (v) tokens[name] = v;
    });
    return tokens;
  }

  function sendThemeToStage(force) {
    if (!stageFrame || !stageFrame.contentWindow) return;
    const tokens = collectThemeTokens();
    const json = JSON.stringify(tokens);
    if (!force && json === themeBridgeLastSent) return;
    // file:// で開いている場合 origin は 'null' になり指定できないため '*' にフォールバック
    // （送る内容は色コードのみで機密性はない）
    const targetOrigin = (location.origin && location.origin !== 'null') ? location.origin : '*';
    try {
      stageFrame.contentWindow.postMessage({ type: 'sideops:theme', version: 1, tokens }, targetOrigin);
      themeBridgeLastSent = json;
    } catch (err) {
      console.warn('テーマのアプリ連携送信に失敗しました', err);
    }
  }

  function attachThemeBridge(frame) {
    themeBridgeLastSent = null; // 新しいiframeには必ず1回送る
    frame.addEventListener('load', () => {
      if (frame === stageFrame) sendThemeToStage(true);
    });
  }

  window.addEventListener('message', (e) => {
    // 今Stageに開いているアプリ以外からの要求は無視
    if (!stageFrame || e.source !== stageFrame.contentWindow) return;
    const data = e.data;
    if (data && data.type === 'sideops:theme-request') sendThemeToStage(true);
  });

  // テーマ変更の監視。1フレームにまとめてから送る（カラーピッカー操作中の連続変更対策）
  new MutationObserver(() => {
    if (!stageFrame) return;
    if (themeBridgeRafId) return;
    themeBridgeRafId = requestAnimationFrame(() => {
      themeBridgeRafId = null;
      sendThemeToStage(false);
    });
  }).observe(root, { attributes: true, attributeFilter: ['style'] });

  function render() {
    const items = track.querySelectorAll('.cf-item');
    const mobile = isMobileLayout();
    // カード幅＝トラック幅（.cf-item は width:100%）。16:9 で高さを出す。
    // clientWidth は transform の影響を受けないレイアウト上の幅
    const cardH = track.clientWidth * 9 / 16;
    const len = cards.length + 1; // ＋新規作成カードの1件を含めた総数
    items.forEach((el, i) => {
      const offset = shortestOffset(i, centerIndex, len);
      const isCenter = offset === 0;
      const absOff = Math.abs(offset);
      // スマホ幅：奥行き(translateZ)・傾き(rotateX)だけ0にし、縮小率・不透明度・
      // アニメーションはPC版と同じ計算のまま（「カバーフローらしさ」は残す）。
      // 間隔はカード高さに比例させる。PC版の固定60pxのままだと、画面幅いっぱいに
      // 拡大されたカードでは前後の候補が中央カードの裏にほぼ隠れてしまうため。
      // 0.62倍 ＝ 60%縮小の隣カードが、中央カードの外に約7割はみ出して見える値
      const ySpacing = mobile ? Math.round(cardH * 0.62) : 60;
      const y = offset * ySpacing;
      const rotX = mobile || offset === 0 ? 0 : (offset > 0 ? 38 : -38);
      const z = mobile ? 0 : (isCenter ? 30 : -110 - (absOff - 1) * 30);
      // side banners scaled to 60% of center size
      const scale = isCenter ? 1 : Math.max(0.6, 0.6 - (absOff - 1) * 0.05);
      const opacity = absOff > 2 ? 0 : 1;

      el.style.transform = `translate(-50%, -50%) translateY(${y}px) translateZ(${z}px) rotateX(${rotX}deg) scale(${scale})`;
      el.style.zIndex = 100 - absOff;
      el.style.opacity = opacity;
      el.classList.toggle('is-center', isCenter);
    });

    // Stageタグの表示は「今Stageに実際に開かれているもの」にのみ紐づく
    // （openStage/closeStageが更新する）。以前はここでランチャー中央の
    // カード名に毎回上書きしていたが、ランチャーを回すだけでStageの表示
    // タイトルが変わってしまい、フォントの高さの違いでヘッダーがガタつく
    // 副作用もあった（シーバさん指摘・2026-09-22修正）。ランチャーは
    // あくまでプレビューであり、Stageの表示内容を決めるのはStageを
    // 開いた瞬間（openStage）だけであるべき。
  }

  document.getElementById('cfPrev').addEventListener('click', () => {
    const len = cards.length + 1;
    centerIndex = (centerIndex - 1 + len) % len;
    render();
  });
  document.getElementById('cfNext').addEventListener('click', () => {
    const len = cards.length + 1;
    centerIndex = (centerIndex + 1) % len;
    render();
  });

  // wheel listener bound to the outer (non-3D) .left-col wrapper, since the
  // tilted descendant's own bounding box doesn't line up with its visual
  // position for pointer/wheel targeting. We only react when the pointer is
  // over the cover flow area itself (not the task list below it).
  function handleCoverflowWheel(e) {
    e.preventDefault();
    const len = cards.length + 1;
    if (e.deltaY > 0) {
      centerIndex = (centerIndex + 1) % len;
    } else {
      centerIndex = (centerIndex - 1 + len) % len;
    }
    render();
  }

  document.querySelector('.left-col').addEventListener('wheel', (e) => {
    if (!e.target.closest('.cf-wrap')) return;
    handleCoverflowWheel(e);
  }, { passive: false });

  // Reliable open trigger: a fixed, non-tilted hit-target overlaying the
  // centered banner's on-screen position. It also forwards wheel events to
  // the same cover-flow scroll handler, since it sits outside .left-col and
  // would otherwise swallow wheel input over the banner.
  const openHitEl = document.getElementById('cfOpenHit');
  openHitEl.addEventListener('click', (ev) => {
    // 誤作動防止：中央カードのゴミ箱ボタンの実際の画面上の矩形と
    // クリック座標が重なっている場合は、削除ボタン側の処理に譲る
    // （cfOpenHitは中央カード全体を覆う設計のため、素通りさせないと
    //  ゴミ箱ボタンが物理的にクリックできなくなる）。
    const centerEl = track.querySelector('.cf-item.is-center .cf-item-delete-btn');
    if (centerEl) {
      const r = centerEl.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
        centerEl.click();
        return;
      }
    }

    const centerCard = cards[centerIndex];
    if (!centerCard) {
      // ＋新規作成カードが中央にある状態
      openLauncherAddModal();
      return;
    }
    const app = findAppForCard(centerCard);
    if (!app) {
      showLauncherToast('このカードに紐づくアプリ本体が見つかりません');
      return;
    }
    const displayName = centerCard.overlayText && centerCard.overlayText.trim()
      ? centerCard.overlayText.trim()
      : app.name;
    openStage(ev, { name: displayName, src: app.src, htmlContent: app.htmlContent, type: app.type, empty: false }, centerCard.id);
  });
  openHitEl.addEventListener('wheel', handleCoverflowWheel, { passive: false });

  // 【重要】削除ボタンの :hover は実際には発火しない（6.5節と同根の問題）。
  // #cfOpenHit（position: fixed、独立したスタッキングコンテキスト）が
  // 座標上は常に手前にあるため、ブラウザはマウスが実際に乗っているのは
  // #cfOpenHit側だと判定し、.cf-item-delete-btn の :hover は発火しない。
  // そのため、クリック時の座標判定（上のclickハンドラ）と同じロジックを
  // mousemove でも行い、JS側で強制的に .is-hover-forced クラスを
  // 付け外しすることでホバー時の見た目を再現する。
  let lastHoveredDeleteBtn = null;
  openHitEl.addEventListener('mousemove', (ev) => {
    const centerEl = track.querySelector('.cf-item.is-center .cf-item-delete-btn');
    let hovering = null;
    if (centerEl) {
      const r = centerEl.getBoundingClientRect();
      if (ev.clientX >= r.left && ev.clientX <= r.right && ev.clientY >= r.top && ev.clientY <= r.bottom) {
        hovering = centerEl;
      }
    }
    if (hovering !== lastHoveredDeleteBtn) {
      if (lastHoveredDeleteBtn) lastHoveredDeleteBtn.classList.remove('is-hover-forced');
      if (hovering) hovering.classList.add('is-hover-forced');
      openHitEl.style.cursor = hovering ? 'pointer' : '';
      lastHoveredDeleteBtn = hovering;
    }
  });
  openHitEl.addEventListener('mouseleave', () => {
    if (lastHoveredDeleteBtn) {
      lastHoveredDeleteBtn.classList.remove('is-hover-forced');
      lastHoveredDeleteBtn = null;
      openHitEl.style.cursor = '';
    }
  });

  // Position the hit-target dynamically from the NON-tilted .coverflow-v
  // ancestor's on-screen center — this point stays aligned with the
  // centered banner's visual position at any window size, because the
  // rotateY tilt's transform-origin sits at that same center. Measured
  // against pixel-level screenshots, this tracks the banner correctly
  // where a hardcoded pixel offset does not (it breaks on window resize).
  const coverflowVEl = document.querySelector('.coverflow-v');
  function positionOpenHit() {
    const r = coverflowVEl.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    const w = r.width;
    const h = w * 9 / 16; // matches the banner's aspect-ratio: 16/9
    openHitEl.style.left = (cx - w / 2) + 'px';
    openHitEl.style.top = (cy - h / 2) + 'px';
    openHitEl.style.width = w + 'px';
    openHitEl.style.height = h + 'px';
  }
  positionOpenHit();
  window.addEventListener('resize', positionOpenHit);

  /* ---------------------------------------------------------------------
     スマホ：カバーフローの縦スワイプ（2026-09-24 再構築）
     前回の失敗（透明な当たり判定の層 #cfOpenHit にタッチを付けたが、実際に
     見えているカードとは別レイヤーだったため反応しなかった）を踏まえ、
     document 全体で受けて「指が最初に触れた要素がカバーフロー内か」
     （e.target.closest('.cf-wrap')）だけで判定する。どの層に付けるかに
     左右されない。
     誤作動防止：
       ・スマホ幅のときだけ有効（PCはホイール・▲▼で操作）
       ・Stageやモーダルが上に重なっていれば、触れた要素がそちらになるので
         自動的に対象外になる
       ・40px以上動いたら1回だけ送る（1スワイプ＝1枚。連続送りしない）
       ・横方向の動きの方が大きければ無視（斜めの誤操作対策）
       ・2本指以上（ピンチ等）は対象外
       ・スワイプ直後に指を離した位置のカードが「タップ」扱いされて
         アプリが開いてしまうのを防ぐため、送った直後の短時間はクリックを捨てる
     --------------------------------------------------------------------- */
  const SWIPE_THRESHOLD_PX = 40;
  const SWIPE_CLICK_GUARD_MS = 400;
  let swipeState = null;
  let suppressCardClickUntil = 0;

  function stepCoverflow(dir) {
    const len = cards.length + 1;
    centerIndex = (centerIndex + dir + len) % len;
    render();
  }

  document.addEventListener('touchstart', (e) => {
    swipeState = null;
    if (!isMobileLayout()) return;
    if (e.touches.length !== 1) return;
    if (!e.target.closest || !e.target.closest('.cf-wrap')) return;
    const t = e.touches[0];
    swipeState = { x: t.clientX, y: t.clientY, fired: false };
  }, { passive: true });

  document.addEventListener('touchmove', (e) => {
    if (!swipeState) return;
    if (e.touches.length !== 1) { swipeState = null; return; }
    if (swipeState.fired) return;
    const t = e.touches[0];
    const dx = t.clientX - swipeState.x;
    const dy = t.clientY - swipeState.y;
    if (Math.abs(dy) < SWIPE_THRESHOLD_PX || Math.abs(dy) <= Math.abs(dx)) return;
    // 指を上へ払う＝下にある次のカードが中央へ（リストを押し上げる感覚）
    stepCoverflow(dy < 0 ? 1 : -1);
    swipeState.fired = true;
    suppressCardClickUntil = Date.now() + SWIPE_CLICK_GUARD_MS;
  }, { passive: true });

  const clearSwipe = () => { swipeState = null; };
  document.addEventListener('touchend', clearSwipe, { passive: true });
  document.addEventListener('touchcancel', clearSwipe, { passive: true });

  // キャプチャ段階で先に拾い、各カードのclick処理（アプリを開く）に届く前に捨てる
  track.addEventListener('click', (e) => {
    if (Date.now() < suppressCardClickUntil) {
      e.stopPropagation();
      e.preventDefault();
    }
  }, true);

  // PC⇔スマホの境界をまたいだとき（画面回転・ウィンドウ幅変更）に描画し直す。
  // Stageが開いていれば、resize側の既存処理が applyStageSizeMode を呼び直し、
  // その中で isMobileLayout() を見て正しいモードに切り替わる。
  const onMobileLayoutChange = () => {
    render();
    positionOpenHit();
  };
  if (mobileLayoutMql.addEventListener) {
    mobileLayoutMql.addEventListener('change', onMobileLayoutChange);
  } else if (mobileLayoutMql.addListener) {
    mobileLayoutMql.addListener(onMobileLayoutChange); // 古いSafari向け
  }
  // スマホ幅のままトラック幅が変わった場合も、カード高さ連動の間隔を追従させる
  window.addEventListener('resize', () => { if (isMobileLayout()) render(); });

  /* ===================== 同じカードをまとめる（2026-10-08） =====================
     PCとスマホで同じアプリのカードを別々に作ってから同期すると、IDが違うので両方残り、2枚ずつになる
     （同期は「IDが違えば別のもの」として合流する）。開いたときに見つけたら、まとめるかを聞く。
     同じとみなすもの：
       ・アプリ本体：先天的アプリは src が同じ、取り込んだアプリは名前と中身が同じ（ショートカット等は対象外）
       ・カード：同じアプリ（まとめた後）で、カテゴリとアプリの名称が同じ
     残すのは、作った日時がいちばん古いもの（同じならIDの小さいもの）。どの端末でまとめても同じものが残るので、
     2台が別々にまとめても食い違わない。消したものは同期で、ほかの端末からも消える。
     残すカードにカバー画像がなく、消す方にあれば、カバー画像（と見え方）を引き継ぐ。
     全部を1つのトランザクションで書く（途中で失敗したら何も変えない） */
  const LAUNCHER_DUP_LATER_KEY = 'sideops_launcher_dup_later';
  const launcherByAge = (a, b) => (a.createdAt || 0) - (b.createdAt || 0) || String(a.id).localeCompare(String(b.id));
  function planLauncherDedupe() {
    const appMap = new Map(); // 消すアプリのid → 残すアプリのid
    const appGroups = new Map();
    apps.forEach((a) => {
      const key = a.type === 'builtin' && a.src ? 'b|' + a.src
        : (a.type === 'imported' && typeof a.htmlContent === 'string' ? 'i|' + (a.name || '') + '|' + a.htmlContent : null);
      if (!key) return;
      if (!appGroups.has(key)) appGroups.set(key, []);
      appGroups.get(key).push(a);
    });
    const appDeletes = [];
    appGroups.forEach((list) => {
      if (list.length < 2) return;
      list.sort(launcherByAge);
      list.slice(1).forEach((a) => { appMap.set(a.id, list[0].id); appDeletes.push(a.id); });
    });
    const appOf = (c) => appMap.get(c.appId) || c.appId;
    const cardGroups = new Map();
    cards.forEach((c) => {
      const key = [appOf(c), (c.cat || '').trim(), (c.overlayText || '').trim()].join('\u0000');
      if (!cardGroups.has(key)) cardGroups.set(key, []);
      cardGroups.get(key).push(c);
    });
    const now = Date.now();
    const cardDeletes = new Set();
    const cardPuts = new Map();
    const names = [];
    cardGroups.forEach((list) => {
      if (list.length < 2) return;
      list.sort(launcherByAge);
      const keep = { ...list[0], appId: appOf(list[0]) };
      if (!(keep.coverImage instanceof Blob)) {
        const withCover = list.find((c) => c.coverImage instanceof Blob);
        if (withCover) {
          keep.coverImage = withCover.coverImage;
          if (withCover.coverThumb) keep.coverThumb = withCover.coverThumb; else delete keep.coverThumb;
        }
      }
      keep.updatedAt = now;
      cardPuts.set(keep.id, keep);
      list.slice(1).forEach((c) => cardDeletes.add(c.id));
      const app = apps.find((a) => a.id === keep.appId);
      names.push(`${(keep.overlayText || '').trim() || (app ? app.name : 'カード')}（${list.length}枚）`);
    });
    // まとめないカードでも、消すアプリを指しているものは、残すアプリへ付け替える
    cards.forEach((c) => {
      if (cardDeletes.has(c.id) || cardPuts.has(c.id) || !appMap.has(c.appId)) return;
      cardPuts.set(c.id, { ...c, appId: appOf(c), updatedAt: now });
    });
    return { appDeletes, cardDeletes: [...cardDeletes], cardPuts: [...cardPuts.values()], names, count: appDeletes.length + cardDeletes.size };
  }
  function applyLauncherDedupe(plan) {
    return new Promise((resolve, reject) => {
      const tx = launcherDb.transaction([CARDS_STORE, APPS_STORE], 'readwrite');
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error('中断されました'));
      try {
        plan.cardPuts.forEach((c) => tx.objectStore(CARDS_STORE).put(c));
        plan.cardDeletes.forEach((id) => tx.objectStore(CARDS_STORE).delete(id));
        plan.appDeletes.forEach((id) => tx.objectStore(APPS_STORE).delete(id));
      } catch (err) { try { tx.abort(); } catch (e) { /* すでに終了 */ } }
    });
  }
  const launcherDupOverlay = document.getElementById('launcherDupOverlay');
  let launcherDupPlan = null;
  // 開いた直後の同期（js/sync.js）の画面が出ている間は待つ（同期で受け取った後のデータで数え直す）
  function launcherSyncScreenOpen() {
    return !!document.querySelector('#syncProgress.is-open, #syncDialog.is-open, #syncOverlay.is-open');
  }
  function maybeAskLauncherDedupe(tries = 0) {
    if (!launcherDb) return;
    if (launcherSyncScreenOpen() || (stageEl && stageEl.classList.contains('is-open'))) {
      if (tries < 40) setTimeout(() => maybeAskLauncherDedupe(tries + 1), 3000);
      return;
    }
    const plan = planLauncherDedupe();
    if (!plan.names.length && !plan.appDeletes.length) return;
    const sig = plan.names.join('|') + '|' + plan.appDeletes.length;
    try { if (sessionStorage.getItem(LAUNCHER_DUP_LATER_KEY) === sig) return; } catch (e) { /* 使えなければ毎回聞く */ }
    launcherDupPlan = { plan, sig };
    document.getElementById('launcherDupMsg').textContent = plan.names.length
      ? `同じカードがあります：${plan.names.slice(0, 6).join('、')}${plan.names.length > 6 ? ' ほか' : ''}。\n別々の端末で作ったカードが、同期で合流したためです。1枚にまとめますか？\n（アプリのデータは消えません。カバー画像は、残すカードになければ引き継ぎます）`
      : '同じアプリの登録が重なっています（別々の端末で作ったものが、同期で合流したため）。1つにまとめますか？（カードとアプリのデータはそのまま使えます）';
    launcherDupOverlay.classList.add('is-open');
  }
  function closeLauncherDup(later) {
    launcherDupOverlay.classList.remove('is-open');
    if (later && launcherDupPlan) { try { sessionStorage.setItem(LAUNCHER_DUP_LATER_KEY, launcherDupPlan.sig); } catch (e) { /* 何もしない */ } }
    launcherDupPlan = null;
  }
  document.getElementById('launcherDupLaterBtn').addEventListener('click', () => closeLauncherDup(true));
  launcherDupOverlay.addEventListener('click', (e) => { if (e.target === launcherDupOverlay) closeLauncherDup(true); });
  document.getElementById('launcherDupMergeBtn').addEventListener('click', async () => {
    if (!launcherDupPlan) return;
    const { plan } = launcherDupPlan;
    closeLauncherDup(false);
    try {
      await applyLauncherDedupe(plan);
      showLauncherToast('まとめました');
    } catch (err) {
      console.error('カードをまとめられませんでした', err);
      showLauncherToast('まとめられませんでした（何も変えていません）');
    }
    await loadLauncherData();
    buildCoverflow();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && launcherDupOverlay.classList.contains('is-open')) closeLauncherDup(true);
  });

  // カバーフロー・ランチャーDBの初期化 → データ読み込み → 初回描画。
  // 失敗時（プライベートブラウジング等でIndexedDB不可）は、空のカバーフロー
  // （＋新規作成カードのみ）を表示し、ダッシュボード全体は落とさない。
  openLauncherDb().then(async (_db) => {
    launcherDb = _db;
    await loadLauncherData();
    buildCoverflow();
    setTimeout(() => maybeAskLauncherDedupe(), 1500); // 開いた直後の同期の画面が先に出るのを待ってから
  }).catch((err) => {
    console.error('カバーフロー用DBの初期化に失敗しました', err);
    cards = [];
    apps = [];
    buildCoverflow();
    showLauncherToast('保存機能を利用できません（IndexedDB利用不可）');
  });

  /* =====================================================================
     INTEL（現況）パネル：アプリから届く「集計済みの要約」を表示する（2026-11-26）
     ---------------------------------------------------------------------
     - 届け方：Stageの中のアプリが postMessage で { type: 'sideops:panel-feed', version: 1, panel: 'intel', feed, data } を送る。
       受け付けるのは、いまStageに開いている先天的アプリ（builtin）が、その feed の送り元と決めたアプリのときだけ
       （売上 sales ← RECON、執筆 writing ← MANUSCRIPT（バックアップ忘れの知らせだけに使う）、公開計画 plan ← BACKROOM と、公開の記録を書く DONE MORE・MANUSCRIPT）。インポートしたアプリ・別のアプリからは受け付けない
     - 値は1つずつ確かめてから sideops_settings に保存する（key: 'feed:intel'＝売上・コスト、'feed:intel-writing'＝執筆）。
       アプリを閉じていても、保存済みの要約で表示できる。同期の対象には入れていない（端末ごと。アプリのデータは同期されるので、
       その端末でアプリを開けば作り直される）
     - 本体はアプリのDBを直接読まない（versionchangeのブロック・空のDBを作ってしまう罠のため）
     - 表示：1枠目 売上（前月の同じ日までと比べる）、2枠目 見返り達成度（公開計画。2026-12-29 までは「今月の公開章」）、3枠目 コスト（手数料の概算を含む）／純利益
     - 文字はすべて textContent で入れる（届いた表示名にHTMLが入っていても実行されない）
     ===================================================================== */
  const INTEL_FEED_KEYS = { sales: 'feed:intel', writing: 'feed:intel-writing', plan: 'feed:intel-plan' };
  const INTEL_FEED_SOURCES = { sales: 'apps/recon.html', writing: 'apps/manuscript.html', plan: 'apps/backroom.html' };
  const INTEL_RE_YM = /^\d{4}-(0[1-9]|1[0-2])$/;
  const INTEL_RE_YMD = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/;
  const INTEL_RE_ID = /^[\w-]{1,64}$/;
  const INTEL_RE_HEX = /^#[0-9a-fA-F]{6}$/;
  const INTEL_MAX_MONTHS = 36;
  const INTEL_MAX_BRANDS = 50;
  const INTEL_MAX_YEN = 1e12;
  const INTEL_LEGEND_ROWS = 3;
  let stageFeedSrc = null;   // いまStageに開いている先天的アプリの src（それ以外は null）
  let intelFeeds = { sales: null, writing: null, plan: null }; // { receivedAt, data }
  let intelMask = false;     // 金額を伏せる（この端末だけ）

  function intelNum(v, min, max) { return typeof v === 'number' && Number.isFinite(v) && v >= min && v <= max ? v : null; }
  function intelInt(v, min, max) { const n = intelNum(v, min, max); return n !== null && Number.isInteger(n) ? n : null; }
  function intelDaily(v) {
    const out = {};
    if (!v || typeof v !== 'object') return out;
    Object.keys(v).slice(0, 3).forEach((ym) => {
      const a = v[ym];
      if (!INTEL_RE_YM.test(ym) || !Array.isArray(a) || a.length !== 31) return;
      const nums = a.map((x) => intelNum(x, -INTEL_MAX_YEN, INTEL_MAX_YEN));
      if (nums.every((x) => x !== null)) out[ym] = nums;
    });
    return out;
  }
  function sanitizeSalesFeed(d) {
    if (!d || typeof d !== 'object' || !INTEL_RE_YMD.test(d.today) || !Array.isArray(d.months) || !Array.isArray(d.brands)) return null;
    const brands = d.brands.slice(0, INTEL_MAX_BRANDS).filter((b) => b && INTEL_RE_ID.test(b.id)).map((b) => ({
      id: b.id,
      label: typeof b.label === 'string' && b.label.trim() ? b.label.trim().slice(0, 20) : '—',
      color: INTEL_RE_HEX.test(b.color) ? b.color : null,
      lastImport: INTEL_RE_YMD.test(b.lastImport) ? b.lastImport : '',
    }));
    const months = d.months.slice(0, INTEL_MAX_MONTHS).filter((m) => m && INTEL_RE_YM.test(m.ym)).map((m) => {
      const byBrand = {};
      if (m.byBrand && typeof m.byBrand === 'object') {
        Object.keys(m.byBrand).slice(0, INTEL_MAX_BRANDS).forEach((id) => {
          const v = intelNum(m.byBrand[id], -INTEL_MAX_YEN, INTEL_MAX_YEN);
          if (INTEL_RE_ID.test(id) && v !== null) byBrand[id] = v;
        });
      }
      return { ym: m.ym, total: intelNum(m.total, -INTEL_MAX_YEN, INTEL_MAX_YEN) || 0, cost: intelInt(m.cost, 0, INTEL_MAX_YEN) || 0, byBrand };
    });
    const fee = d.feeRate === null ? null : intelNum(d.feeRate, 0, 90);
    return { today: d.today, hasData: d.hasData === true, feeRate: fee, months, daily: intelDaily(d.daily), brands };
  }
  function sanitizeWritingFeed(d) {
    if (!d || typeof d !== 'object' || !INTEL_RE_YMD.test(d.today) || !Array.isArray(d.months)) return null;
    const months = d.months.slice(0, INTEL_MAX_MONTHS).filter((m) => m && INTEL_RE_YM.test(m.ym))
      .map((m) => ({ ym: m.ym, published: intelInt(m.published, 0, 1e6) || 0 }));
    return { today: d.today, months, daily: intelDaily(d.daily), waiting: intelInt(d.waiting, 0, 1e6) || 0, drafting: intelInt(d.drafting, 0, 1e6) || 0 };
  }
  // 公開計画（BACKROOM）：月ごとの見返りの合計と、まだ公開していない作品（タスクパネル用）
  function sanitizePlanFeed(d) {
    if (!d || typeof d !== 'object' || !INTEL_RE_YMD.test(d.today) || !Array.isArray(d.months) || !Array.isArray(d.upcoming)) return null;
    const months = d.months.slice(0, 12).filter((m) => m && INTEL_RE_YM.test(m.ym) && Array.isArray(m.plans) && m.plans.length === 3).map((m) => ({
      ym: m.ym, plans: m.plans.map((p) => ({ fee: intelInt(p && p.fee, 1, 1e6) || 1, goal: intelNum(p && p.goal, 0.1, 100) || 1, done: intelInt(p && p.done, 0, 1e9) || 0, all: intelInt(p && p.all, 0, 1e9) || 0 })),
    }));
    const upcoming = d.upcoming.slice(0, 100).filter((w) => w && INTEL_RE_ID.test(w.id) && typeof w.title === 'string' && INTEL_RE_YM.test(w.ym)).map((w) => ({
      id: w.id, title: w.title.slice(0, 120), ym: w.ym, date: INTEL_RE_YMD.test(w.date) ? w.date : '', price: intelInt(w.price, 0, 1e6) || 0, slot: w.slot === true, wait: w.wait === true, taskId: INTEL_RE_ID.test(w.taskId) ? w.taskId : '',
    }));
    return { today: d.today, months, upcoming };
  }
  // バックアップ忘れの状態（LOGパネル用）。base：日数を数え始める時刻（0＝知らせない）・last：最後に書き出した時刻・alertDays：知らせるまでの日数
  function intelBackup(v) {
    if (!v || typeof v !== 'object') return null;
    const limit = Date.now() + 86400000;
    const base = intelInt(v.base, 0, limit), last = intelInt(v.last, 0, limit), alertDays = intelInt(v.alertDays, 1, 365);
    return base === null || last === null || alertDays === null ? null : { base, last, alertDays };
  }
  const INTEL_SANITIZE = {
    plan: sanitizePlanFeed,
    sales: (d) => { const r = sanitizeSalesFeed(d); if (r) r.backup = intelBackup(d.backup); return r; },
    writing: (d) => { const r = sanitizeWritingFeed(d); if (r) r.backup = intelBackup(d.backup); return r; },
  };

  window.addEventListener('message', (e) => {
    const fromHidden = !!planFrame && e.source === planFrame.contentWindow;
    if (!fromHidden && (!stageFrame || e.source !== stageFrame.contentWindow)) return;
    const msg = e.data;
    if (fromHidden && msg && msg.type === 'sideops:panel-done') { endPlanFrame(); return; }
    if (!msg || msg.type !== 'sideops:panel-feed' || msg.version !== 1 || msg.panel !== 'intel') return;
    const feed = msg.feed;
    if (!Object.prototype.hasOwnProperty.call(INTEL_FEED_SOURCES, feed) || (fromHidden ? feed !== 'plan' : stageFeedSrc !== INTEL_FEED_SOURCES[feed] && !(feed === 'plan' && ['apps/done-more.html', 'apps/manuscript.html'].includes(stageFeedSrc)))) return;
    const data = INTEL_SANITIZE[feed](msg.data);
    if (!data) { console.warn('INTEL：形の合わない要約を受け取らなかった', feed); return; }
    const before = intelFeeds[feed] ? intelFeeds[feed].data : null;
    intelFeeds[feed] = { receivedAt: Date.now(), data };
    if (feed === 'plan') window.dispatchEvent(new CustomEvent('sideops:plan-changed'));
    else try { logFromIntelFeed(feed, before, data); checkBackupLogs(); } catch (err) { console.error('LOGの出来事を作れませんでした', err); }
    renderIntel();
    saveIntelFeed(feed);
  });

  // 同期で公開計画を受け取ったら、見えない iframe で BACKROOM に要約だけを送らせる（終わったら消す。20秒で必ず消す）
  let planFrame = null, planFrameTimer = null;
  function endPlanFrame() { clearTimeout(planFrameTimer); if (planFrame) { planFrame.remove(); planFrame = null; } }
  window.addEventListener('sideops:sync-applied', (e) => {
    if (!e.detail || !e.detail.dbs.includes('sideops_plan')) return;
    endPlanFrame();
    planFrame = document.createElement('iframe');
    planFrame.style.cssText = 'position:fixed;width:1px;height:1px;left:-10px;top:-10px;border:0;visibility:hidden';
    planFrame.setAttribute('aria-hidden', 'true');
    planFrame.tabIndex = -1;
    planFrame.src = INTEL_FEED_SOURCES.plan + '?panel=1';
    document.body.append(planFrame);
    planFrameTimer = setTimeout(endPlanFrame, 20000);
  });

  async function saveIntelFeed(feed) {
    if (!settingsDb) return;
    try {
      await new Promise((resolve, reject) => {
        const tx = settingsDb.transaction(SETTINGS_STORE, 'readwrite');
        const req = tx.objectStore(SETTINGS_STORE).put({ key: INTEL_FEED_KEYS[feed], ...intelFeeds[feed] });
        req.onsuccess = () => resolve();
        req.onerror = () => reject(req.error);
      });
    } catch (err) {
      console.error('INTELの要約を保存できませんでした', err);
    }
  }
  async function loadIntelFeeds() {
    for (const feed of Object.keys(INTEL_FEED_KEYS)) {
      try {
        const rec = await loadSettingsRecordByKey(INTEL_FEED_KEYS[feed]);
        const data = rec ? INTEL_SANITIZE[feed](rec.data) : null;
        intelFeeds[feed] = data ? { receivedAt: Number(rec.receivedAt) || 0, data } : null;
      } catch (err) {
        console.error('INTELの要約を読み込めませんでした', err);
      }
    }
    renderIntel();
    checkBackupLogs();
    window.dispatchEvent(new CustomEvent('sideops:plan-changed'));
  }

  /* ---- 表示 ---- */
  function intelToday() {
    const d = new Date();
    return { ymd: `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`, day: d.getDate() };
  }
  function intelShiftYm(ym, delta) {
    const [y, m] = ym.split('-').map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
  }
  function intelDaysIn(ym) { const [y, m] = ym.split('-').map(Number); return new Date(y, m, 0).getDate(); }
  function intelSum(arr, n) { let s = 0; for (let i = 0; i < Math.min(n, arr.length); i++) s += arr[i]; return s; }
  function intelYen(n) { return intelMask ? '•••' : Math.round(n).toLocaleString('ja-JP'); }
  function intelEl(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text != null) e.textContent = text;
    return e;
  }
  function intelMd(ymd) { return ymd ? `${Number(ymd.slice(5, 7))}/${Number(ymd.slice(8, 10))}` : ''; }
  // 前月の同じ日までと比べる。比べられないとき（前月の日別がない・前月が0）は null
  function intelCompare(daily, curYm, cur, day) {
    const prevYm = intelShiftYm(curYm, -1);
    if (!daily[prevYm]) return null;
    const prev = intelSum(daily[prevYm], Math.min(day, intelDaysIn(prevYm)));
    return { prev, cur };
  }

  function intelRing(card, name, segs) {
    const ring = intelEl('div', 'intel-ring');
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    const circle = (stroke, dash, offset) => {
      const c = document.createElementNS(NS, 'circle');
      [['cx', 18], ['cy', 18], ['r', 15.9], ['fill', 'none'], ['stroke', stroke], ['stroke-width', 3.2]].forEach(([k, v]) => c.setAttribute(k, v));
      if (dash) { c.setAttribute('stroke-linecap', 'round'); c.setAttribute('stroke-dasharray', dash); c.setAttribute('stroke-dashoffset', offset); }
      return c;
    };
    svg.append(circle('var(--line-soft)'));
    const total = segs.reduce((s, x) => s + Math.max(0, x.value), 0);
    if (total > 0) {
      const gap = segs.filter((x) => x.value > 0).length > 1 ? 1 : 0;
      let start = 0;
      segs.forEach((x) => {
        if (x.value <= 0) return;
        const len = (x.value / total) * 100;
        svg.append(circle(x.color, `${Math.max(0.5, len - gap).toFixed(2)} 100`, (-start).toFixed(2)));
        start += len;
      });
    }
    const label = intelEl('div', 'ring-label');
    label.append(intelEl('span', 'rl-name', name));
    ring.append(svg, label);
    card.append(ring);
  }
  function intelLegend(card, rows) {
    card.append(intelEl('div', 'intel-legend-divider'));
    const lg = intelEl('div', 'intel-legend');
    rows.forEach((r) => {
      const row = intelEl('div', 'lg-row');
      const nm = intelEl('span', 'lg-name');
      const dot = intelEl('span', 'lg-dot');
      dot.style.background = r.color;
      nm.append(dot, document.createTextNode(r.name));
      nm.title = r.name;
      row.append(nm, intelEl('span', 'lg-pct', r.value));
      lg.append(row);
    });
    card.append(lg);
  }
  function intelLeft(card, label, value, unit, delta, note, warn, tip) {
    const left = intelEl('div', 'intel-left');
    if (tip) left.title = tip;
    left.append(intelEl('div', 'label', label));
    const v = intelEl('div', 'value', value);
    if (unit) v.append(intelEl('span', 'unit', unit));
    left.append(v);
    if (delta) {
      const d = intelEl('div', 'delta ' + delta.dir, delta.text);
      d.append(intelEl('span', 'prevlabel', delta.label));
      left.append(d);
    }
    if (note || warn) {
      const n = intelEl('div', 'intel-note', note || '');
      if (warn) n.append(intelEl('span', 'intel-warn', warn));
      left.append(n);
    }
    card.append(left);
  }
  function intelDeltaPct(cmp) {
    if (!cmp || cmp.prev <= 0) return { dir: 'flat', text: '—', label: '前月比' };
    const pct = ((cmp.cur - cmp.prev) / cmp.prev) * 100;
    const dir = pct > 0.05 ? 'up' : pct < -0.05 ? 'down' : 'flat';
    return { dir, text: `${dir === 'up' ? '▲' : dir === 'down' ? '▼' : '±'} ${Math.abs(pct).toFixed(1)}%`, label: '前月比' };
  }

  function renderIntelSales(card, today, curYm) {
    card.textContent = '';
    card.append(intelEl('span', 'panel-corner'));
    const f = intelFeeds.sales && intelFeeds.sales.data;
    if (!f || !f.hasData) {
      intelLeft(card, '今月の売上合計', '—', '', null, f ? 'RECONで取り込むと表示' : '未連携：RECONを開くと表示');
      intelRing(card, 'SALES', []);
      return;
    }
    const m = f.months.find((x) => x.ym === curYm) || { total: 0, byBrand: {} };
    const cmp = intelCompare(f.daily, curYm, m.total, today.day);
    // 取り込みの古さ：前月以前にしか取り込んでいないブランドがあれば、前月分が途中までの可能性がある
    const monthStart = curYm + '-01';
    const used = f.brands.filter((b) => b.lastImport);
    const stale = used.some((b) => b.lastImport < monthStart);
    const last = used.map((b) => b.lastImport).sort().pop() || '';
    intelLeft(card, '今月の売上合計', intelYen(m.total), '円', intelDeltaPct(cmp),
      last ? '取込 ' + intelMd(last) : '', stale ? '要取込' : '',
      '税込の販売額（noteの手数料を引く前）。前月の同じ日までと比べています。'
        + (stale ? '\n要取込：今月まだ取り込んでいないブランドがあります（前月分が途中までの可能性）。RECONで最新のCSVを取り込んでください。' : ''));
    const segs = f.brands.map((b, i) => ({ name: b.label, color: b.color || ['var(--cyan)', 'var(--amber)', 'var(--magenta)'][i % 3], value: m.byBrand[b.id] || 0 }))
      .filter((x) => x.value > 0).sort((a, b) => b.value - a.value);
    let shown = segs;
    if (segs.length > INTEL_LEGEND_ROWS) {
      const rest = segs.slice(INTEL_LEGEND_ROWS - 1).reduce((s, x) => s + x.value, 0);
      shown = segs.slice(0, INTEL_LEGEND_ROWS - 1).concat([{ name: 'その他', color: 'var(--text-faint)', value: rest }]);
    }
    intelRing(card, 'SALES', shown);
    const pos = shown.reduce((s, x) => s + x.value, 0);
    if (shown.length) intelLegend(card, shown.map((x) => ({ name: x.name, color: x.color, value: Math.round((x.value / pos) * 100) + '%' })));
    else intelLegend(card, [{ name: '今月の売上なし', color: 'var(--line-soft)', value: '' }]);
  }

  // 見返り達成度（公開計画）。大きい輪＝プレミアム、小さい輪＝スタンダード・ライト。1周で目標。濃い色＝公開済み、薄い色＝予定も入れた分
  const PLAN_LOOK = [['ライト', '#7fb8e8'], ['スタンダード', '#8fd0a0'], ['プレミアム', '#dcb667']];
  function planRing(x, i, big) {
    const NS = 'http://www.w3.org/2000/svg', target = x ? x.fee * x.goal : 1;
    const wrap = intelEl('div', 'ip-ring' + (big ? ' is-big' : '')), box = intelEl('div', 'ip-c'), svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    const arc = (stroke, part, opacity) => {
      if (part <= 0) return;
      const c = document.createElementNS(NS, 'circle');
      [['cx', 18], ['cy', 18], ['r', 15.9], ['fill', 'none'], ['stroke', stroke], ['stroke-width', 4], ['pathLength', 100], ['stroke-dasharray', `${Math.min(100, part * 100).toFixed(2)} 100`], ['opacity', opacity]].forEach(([k, v]) => c.setAttribute(k, v));
      svg.append(c);
    };
    arc('var(--line-soft)', 1, 1);
    if (x) { arc(PLAN_LOOK[i][1], x.all / target, 0.35); arc(PLAN_LOOK[i][1], x.done / target, 1); }
    const label = intelEl('div', 'ip-num', x ? (x.done / x.fee).toFixed(1) : '—');
    if (big && x) label.append(intelEl('span', '', '倍'));
    box.append(svg, label);
    wrap.append(box, intelEl('div', 'ip-name', PLAN_LOOK[i][0]));
    if (x) wrap.title = `${PLAN_LOOK[i][0]}：公開済み ${(x.done / x.fee).toFixed(1)}倍・予定も入れて ${(x.all / x.fee).toFixed(1)}倍（目標 ${x.goal}倍）`;
    return wrap;
  }
  function renderIntelPlan(card, today, curYm) {
    card.textContent = '';
    card.append(intelEl('span', 'panel-corner'));
    const f = intelFeeds.plan && intelFeeds.plan.data, m = f && f.months.find((x) => x.ym === curYm);
    const p = m ? m.plans : [null, null, null], x = p[2];
    const left = intelDaysIn(curYm) - today.day, tx = intelEl('div', 'ip-text');
    const day = intelEl('div', 'ip-day', left ? 'あと' : '');
    day.append(intelEl('b', '', left ? String(left) : '今日'), document.createTextNode(left ? '日' : 'が月末'));
    tx.append(intelEl('div', 'ip-day', '月末まで'), day, intelEl('div', 'ip-title', '見返り達成度'));
    if (!x) tx.append(intelEl('div', 'ip-sub', 'BACKROOMの公開計画で表示'));
    else {
      const rest = x.fee * x.goal - x.done;
      const line = intelEl('div', 'ip-rest' + (rest <= 0 ? ' is-ok' : x.all < x.fee * x.goal ? ' is-ng' : ''), rest <= 0 ? '達成！' : `残り+${(Math.ceil(rest / x.fee * 10 - 1e-9) / 10).toFixed(1)}倍`);
      if (rest > 0) line.append(intelEl('small', '', `(${intelMask ? '•••' : String(Math.ceil(rest / 100) / 10)}千円)`));
      line.title = rest <= 0 ? '' : x.all < x.fee * x.goal ? '予定している作品を全部公開しても、目標に届きません' : '予定どおり公開すれば、目標に届きます';
      tx.append(line);
    }
    const mini = intelEl('div', 'ip-mini');
    mini.append(planRing(p[1], 1), planRing(p[0], 0));
    card.append(planRing(x, 2, true), tx, mini);
  }

  function renderIntelCost(card, today, curYm) {
    card.textContent = '';
    card.append(intelEl('span', 'panel-corner'));
    const f = intelFeeds.sales && intelFeeds.sales.data;
    const m = f && f.months.find((x) => x.ym === curYm);
    const row = intelEl('div', 'cost-profit-row');
    const item = (cls, label, value, sub) => {
      const it = intelEl('div', 'cp-item ' + cls);
      it.append(intelEl('span', 'cp-label', label));
      const v = intelEl('span', 'cp-value', value);
      if (value !== '—') v.append(intelEl('span', 'unit', '円'));
      it.append(v);
      if (sub) it.append(intelEl('span', 'cp-sub', sub));
      return it;
    };
    if (!f) {
      row.append(item('cost', '今月の総コスト', '—', '未連携：RECONの☰で入力'), intelEl('div', 'cp-mid-divider'), item('profit', '今月の純利益', '—', ''));
    } else {
      const net = m ? m.total : 0;
      const fee = f.feeRate == null || net <= 0 ? 0 : Math.round(net * f.feeRate / 100);
      const cost = (m ? m.cost : 0) + fee;
      const profit = net - cost;
      const profitItem = item('profit' + (profit < 0 ? ' is-neg' : ''), '今月の純利益', intelYen(profit), '概算');
      row.append(
        item('cost', '今月の総コスト', intelYen(cost), f.feeRate == null ? '手数料は未設定' : `手数料${f.feeRate}%を含む`),
        intelEl('div', 'cp-mid-divider'),
        profitItem,
      );
    }
    card.append(row);
  }

  function renderIntel() {
    const today = intelToday();
    const curYm = today.ymd.slice(0, 7);
    const s = document.getElementById('intelSales');
    const w = document.getElementById('intelPlan');
    const c = document.getElementById('intelCost');
    if (s) renderIntelSales(s, today, curYm);
    if (w) renderIntelPlan(w, today, curYm);
    if (c) renderIntelCost(c, today, curYm);
  }
  // 日付が変わったら比べる日もずれるので、10分ごとに描き直す（届いた値はそのまま）
  setInterval(renderIntel, 10 * 60 * 1000);

  // 見返りの枠を押すと、BACKROOM の公開計画が開く
  const intelPlanCard = document.getElementById('intelPlan');
  if (intelPlanCard) {
    const openIt = (ev) => { if (window.SideOpsTaskPanel) window.SideOpsTaskPanel.openPlan(ev, ''); };
    intelPlanCard.addEventListener('click', openIt);
    intelPlanCard.addEventListener('keydown', (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); openIt(ev); } });
  }

  const intelMaskToggle = document.getElementById('intelMaskToggle');
  function applyIntelMask(on) {
    intelMask = !!on;
    try { localStorage.setItem('sideops_mask', intelMask ? '1' : '0'); } catch (err) { /* アプリ側の名前隠しだけが効かない */ }
    if (intelMaskToggle) intelMaskToggle.checked = intelMask;
    renderIntel();
    if (typeof renderLogPanel === 'function') renderLogPanel();
  }
  if (intelMaskToggle) intelMaskToggle.addEventListener('change', () => {
    applyIntelMask(intelMaskToggle.checked);
    saveSettingsPatch({ intelMask });
  });
  renderIntel();

  /* ===================== AMBIENT RANDOM FX ===================== */
  // Occasional, non-looping accents: a border light-sweep on a random
  // panel, and a brief glitch flicker on a random INTEL donut ring. Both
  // fire at random intervals rather than on a fixed cycle, and are
  // skipped entirely under prefers-reduced-motion.
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  function randomBetween(min, max) {
    return min + Math.random() * (max - min);
  }

  function schedulePanelBeam() {
    setTimeout(() => {
      const panels = document.querySelectorAll('.panel');
      if (panels.length) {
        const panel = panels[Math.floor(Math.random() * panels.length)];
        panel.classList.add('beam-active');
        panel.addEventListener('animationend', () => panel.classList.remove('beam-active'), { once: true });
      }
      schedulePanelBeam();
    }, randomBetween(4000, 9000));
  }

  function scheduleIntelGlitch() {
    setTimeout(() => {
      const rings = document.querySelectorAll('.intel-ring');
      if (rings.length) {
        const ring = rings[Math.floor(Math.random() * rings.length)];
        ring.classList.add('glitch-active');
        ring.querySelector('svg').addEventListener('animationend', () => ring.classList.remove('glitch-active'), { once: true });
      }
      scheduleIntelGlitch();
    }, randomBetween(4000, 10000));
  }

  if (!prefersReducedMotion) {
    schedulePanelBeam();
    scheduleIntelGlitch();
  }

  /* =====================================================================
     LOGパネル：外部メール連携（ポーリングのみ、プッシュ通知ではない）

     設計方針（配布前提のため、特定サービスに依存しない）：
       - SIDE-OPS本体は「ユーザーが設定した公開URLを定期fetchしてJSONを
         表示するだけ」の汎用ポーリング機構に徹する。
       - どのサービス（IFTTT・Zapier・GAS等）でJSONを用意するかはユーザー
         側の自由。本体コードは一切のサービス固有ロジックを持たない。
       - タブを開いている間しか動かない（file://やタブが閉じている間は
         当然ポーリングされない）。リアルタイムのOS通知ではない。

     期待するJSON形式：
       { "logs": [
           { "id": "一意なID", "title": "件名等", "body": "本文抜粋(任意)",
             "timestamp": "ISO8601等", "url": "関連リンク(任意)" }, ... ] }

     将来の拡張について（今回の対応範囲）：
       - logデータに source フィールド（今回は 'external' 固定）を持たせて
         いる。将来「アプリ内部イベント（売上◯◯突破 等）」を通知として
         出したくなった場合は、①検知ロジック側で source:'internal' 等を
         付けたオブジェクトを組み立てて logItems に push → logPut で
         保存 → renderLogPanel() を呼ぶだけで、今回の仕組みにそのまま
         乗る。表示上の色分け等が必要になったら .log-source-internal 等
         のCSSクラスを追加するだけでよい（renderLogPanel は既に
         source値からクラス名を自動生成している）。
       - 2026-11-26：アプリ内の出来事（source:'app'）を追加。下の「アプリ内の出来事」を参照

     フールプルーフ（誤作動防止策）一覧：
       1) URL未設定時はポーリング自体を起動しない（早期return）
       2) fetch失敗・タイムアウト時は前回表示を維持し、パネルを壊さない
       3) レスポンスのJSON形式・各エントリのバリデーションを行い、
          不正なエントリは1件ずつスキップ（全体を巻き込んで落とさない）
       4) 取得間隔は下限1分・上限30分にクランプ（相手サービスへの過負荷防止）
       5) id をキーに重複排除。id が無い/空文字のエントリは受け付けない
       6) 保持件数の上限（200件）を超えたら古いものから自動削除
       7) タブが非表示（他タブ・最小化）の間はポーリングを停止し、
          復帰時に即時1回だけ確認する
       8) 通知本文の表示は textContent 経由のみ（innerHTML不使用）。
          外部由来のデータをそのままHTMLとして解釈させずXSSを防止する
       9) 「URL未設定」と「新着なし」でパネルの空表示文言を出し分ける
  ===================================================================== */
  const LOG_DB_NAME = 'sideops_log';
  const LOG_DB_VERSION = 1;
  const LOG_STORE = 'items';
  const LOG_SETTINGS_STORE = 'settings';
  const LOG_MAX_ITEMS = 200; // 2026-12-29：50 → 200（スクロールで履歴を見られるようにしたため）
  const LOG_MIN_INTERVAL_MIN = 1;
  const LOG_MAX_INTERVAL_MIN = 30;
  const LOG_DEFAULT_INTERVAL_MIN = 5;
  const LOG_FETCH_TIMEOUT_MS = 10000;

  let logDb = null;
  let logItems = [];      // { id, title, body, timestamp, url, isUnread }
  let logSourceUrl = '';
  let logIntervalMin = LOG_DEFAULT_INTERVAL_MIN;
  let logTimerId = null;
  let logIsFetching = false; // 多重fetch防止

  function openLogDb() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(LOG_DB_NAME, LOG_DB_VERSION);
      req.onupgradeneeded = (ev) => {
        const _db = ev.target.result;
        if (!_db.objectStoreNames.contains(LOG_STORE)) {
          _db.createObjectStore(LOG_STORE, { keyPath: 'id' });
        }
        if (!_db.objectStoreNames.contains(LOG_SETTINGS_STORE)) {
          _db.createObjectStore(LOG_SETTINGS_STORE, { keyPath: 'key' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  function logStore(name, mode) {
    const tx = logDb.transaction(name, mode);
    return tx.objectStore(name);
  }
  function logGetAll(name) {
    return new Promise((resolve, reject) => {
      const req = logStore(name, 'readonly').getAll();
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }
  function logPut(name, value) {
    return new Promise((resolve, reject) => {
      const req = logStore(name, 'readwrite').put(value);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  function logDelete(name, id) {
    return new Promise((resolve, reject) => {
      const req = logStore(name, 'readwrite').delete(id);
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }
  function logClearAll(name) {
    return new Promise((resolve, reject) => {
      const req = logStore(name, 'readwrite').clear();
      req.onsuccess = () => resolve();
      req.onerror = () => reject(req.error);
    });
  }

  function clampInterval(min) {
    const n = Number(min);
    if (!Number.isFinite(n)) return LOG_DEFAULT_INTERVAL_MIN;
    return Math.min(LOG_MAX_INTERVAL_MIN, Math.max(LOG_MIN_INTERVAL_MIN, Math.round(n)));
  }

  // 個々のエントリを検証。不正なものはnullを返す（呼び出し側でスキップ）。
  // source は通知の発生元を示す識別子（例: 'external' = 外部メール連携,
  // 将来的に 'internal' = アプリ内部イベント等を追加予定）。
  // 呼び出し側が明示的に渡す値をそのまま使い、ここでは検証・保持のみ行う。
  function validateLogEntry(raw, source) {
    if (!raw || typeof raw !== 'object') return null;
    const id = typeof raw.id === 'string' ? raw.id.trim() : (typeof raw.id === 'number' ? String(raw.id) : '');
    if (!id) return null;
    const title = typeof raw.title === 'string' && raw.title.trim() ? raw.title.trim() : '(無題の通知)';
    const body = typeof raw.body === 'string' ? raw.body.trim() : '';
    let timestamp = raw.timestamp;
    let timeMs = Date.parse(timestamp);
    if (!Number.isFinite(timeMs)) timeMs = Date.now();
    const url = typeof raw.url === 'string' && /^https?:\/\//.test(raw.url.trim()) ? raw.url.trim() : '';
    const safeSource = typeof source === 'string' && source ? source : 'unknown';
    return { id, title, body, timeMs, url, source: safeSource };
  }

  function formatRelativeTime(timeMs) {
    const diffSec = Math.max(0, Math.floor((Date.now() - timeMs) / 1000));
    if (diffSec < 60) return 'たった今';
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}分前`;
    const diffHour = Math.floor(diffMin / 60);
    if (diffHour < 24) return `${diffHour}時間前`;
    const diffDay = Math.floor(diffHour / 24);
    if (diffDay === 1) return '昨日';
    if (diffDay < 7) return `${diffDay}日前`;
    const d = new Date(timeMs);
    return `${d.getMonth() + 1}/${d.getDate()}`;
  }

  /* ---- 履歴のスクロール（2026-12-29） ----
     描き直しても読んでいた場所を保つ（いちばん上に見えている行を覚えて、同じ高さに戻す）。
     下を読んでいる間に届いた分は、勝手に先頭へ戻さず「↑ 新着N件」で知らせる */
  let logTopSeenMs = 0;     // 先頭を見ていたときの、いちばん新しい通知の時刻
  const LOG_TOP_PX = 8;     // これ以内なら「先頭を見ている」とみなす
  function logDayLabel(ms) {
    const d = new Date(ms), t = new Date();
    const day = (x) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
    const diff = Math.round((day(t) - day(d)) / 86400000);
    if (diff <= 0) return '今日';
    if (diff === 1) return '昨日';
    return (d.getFullYear() === t.getFullYear() ? '' : d.getFullYear() + '/') + `${d.getMonth() + 1}/${d.getDate()}（${'日月火水木金土'[d.getDay()]}）`;
  }
  function updateLogChrome() {
    const listEl = document.getElementById('logList');
    const pill = document.getElementById('logNewPill');
    if (!listEl || !pill) return;
    if (listEl.scrollTop <= LOG_TOP_PX) logTopSeenMs = logItems.reduce((m, n) => Math.max(m, n.timeMs), 0);
    const above = logItems.filter((n) => n.timeMs > logTopSeenMs).length;
    pill.hidden = above === 0;
    pill.textContent = `↑ 新着${above}件`;
    const unread = logItems.filter((n) => n.isUnread).length;
    document.getElementById('logUnread').textContent = unread ? `未読${unread}` : '';
    document.getElementById('logReadAll').hidden = unread === 0;
  }
  async function markAllLogRead() {
    const list = logItems.filter((n) => n.isUnread);
    list.forEach((n) => { n.isUnread = false; });
    renderLogPanel();
    for (const n of list) { try { await logPut(LOG_STORE, n); } catch (err) { console.error('通知の既読状態の保存に失敗しました', err); } }
  }
  function initLogScroll() {
    const listEl = document.getElementById('logList');
    if (!listEl) return;
    listEl.addEventListener('scroll', updateLogChrome, { passive: true });
    document.getElementById('logNewPill').addEventListener('click', () => { listEl.scrollTop = 0; updateLogChrome(); });
    document.getElementById('logReadAll').addEventListener('click', markAllLogRead);
  }

  function renderLogPanel() {
    const listEl = document.getElementById('logList');
    if (!listEl) return;
    // 読んでいた場所：いちばん上に見えている行と、そのずれ
    const keepTop = listEl.scrollTop;
    let anchor = null;
    if (keepTop > LOG_TOP_PX) {
      const row = Array.from(listEl.querySelectorAll('.log-item')).find((e) => e.offsetTop + e.offsetHeight > keepTop);
      if (row) anchor = { id: row.dataset.id, delta: row.offsetTop - keepTop };
    }
    listEl.textContent = '';

    if (logItems.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'log-empty';
      // 外部の取得元が未登録なら、その案内も出す（アプリ内の出来事は登録しなくても出る）
      empty.textContent = logSourceUrl ? '新着はありません' : '新着はありません（メールなど外部の通知は、設定で取得元を登録すると届きます）';
      listEl.appendChild(empty);
      updateLogChrome();
      return;
    }

    const sorted = logItems.slice().sort((a, b) => b.timeMs - a.timeMs);
    let lastDay = '';
    for (const item of sorted) {
      const dayLabel = logDayLabel(item.timeMs);
      if (dayLabel !== lastDay) {
        lastDay = dayLabel;
        const sep = document.createElement('div');
        sep.className = 'log-day';
        sep.textContent = dayLabel;
        listEl.appendChild(sep);
      }
      const row = document.createElement('div');
      row.dataset.id = item.id;
      const sourceClass = item.source ? ` log-source-${item.source}` : '';
      row.className = 'log-item' + (item.isUnread ? ' is-unread' : '') + sourceClass;
      const dot = document.createElement('div');
      dot.className = 'log-dot';
      const body = document.createElement('div');
      const textEl = document.createElement('div');
      textEl.className = 'log-text';
      textEl.textContent = intelMask && item.maskTitle ? item.maskTitle : item.title; // textContentのみ使用（XSS対策）
      textEl.title = textEl.textContent;
      const timeEl = document.createElement('div');
      timeEl.className = 'log-time';
      timeEl.textContent = formatRelativeTime(item.timeMs);
      body.appendChild(textEl);
      body.appendChild(timeEl);
      row.appendChild(dot);
      row.appendChild(body);
      row.addEventListener('click', (ev) => {
        markLogRead(item.id);
        if (item.open && window.SideOpsTaskPanel) window.SideOpsTaskPanel.open(ev, item.open);
        if (item.url) window.open(item.url, '_blank', 'noopener,noreferrer');
      });
      listEl.appendChild(row);
    }
    if (anchor) {
      const row = Array.from(listEl.querySelectorAll('.log-item')).find((e) => e.dataset.id === anchor.id);
      listEl.scrollTop = row ? row.offsetTop - anchor.delta : keepTop;
    }
    updateLogChrome();
  }

  async function markLogRead(id) {
    const item = logItems.find((n) => n.id === id);
    if (!item || !item.isUnread) return;
    item.isUnread = false;
    try {
      await logPut(LOG_STORE, item);
    } catch (err) {
      console.error('通知の既読状態の保存に失敗しました', err);
    }
    renderLogPanel();
  }

  /* ---- アプリ内の出来事（source: 'app'。2026-11-26） ----
     外部の取得元を登録していなくても出る。文面はすべて本体が決まった型で組み立てる（アプリから届くのは種類と数字・INTEL用の表示名だけ）。
     同じ出来事は id で1回だけ（節目・月のまとめ・取込の催促は「月＋内容」の id。取込・取消は届いた時刻の id）。
     maskTitle：設定の「金額を伏せる」が入っているときに代わりに出す文面（金額を含む出来事だけ持つ） */
  const LOG_SALES_MILESTONES = [10000, 30000, 50000, 100000, 300000, 500000, 1000000, 3000000, 5000000, 10000000];
  const LOG_TEXT_MAX = 120;
  let logPendingApp = [];   // 通知DBを開く前に起きた出来事（開いたら書き込む）
  let logLoaded = false;

  // entry：{ id, title, maskTitle?, source?（'app'｜'mail'）, group?（まとめる鍵）, groupTitle?(n)・groupMaskTitle?(n) }
  // group：同じ鍵の未読の通知が30分以内にあれば、新しい行を足さずに件数を増やす（「スキが5件つきました」。2026-11-29）
  const LOG_GROUP_MS = 30 * 60 * 1000;
  async function addAppLog(entry) {
    const item = {
      id: 'app:' + entry.id,
      title: String(entry.title).slice(0, LOG_TEXT_MAX),
      maskTitle: entry.maskTitle ? String(entry.maskTitle).slice(0, LOG_TEXT_MAX) : '',
      body: '', url: '', source: entry.source === 'mail' ? 'mail' : 'app', timeMs: Date.now(), isUnread: true,
      group: typeof entry.group === 'string' ? entry.group.slice(0, 80) : '', count: 1,
      // 押したら DONE MORE のその項目を開く（締切の知らせ。2026-12-29）
      ...(entry.open ? { open: { projectId: String(entry.open.projectId || '').slice(0, 80), taskId: String(entry.open.taskId || '').slice(0, 80), planId: String(entry.open.planId || '').slice(0, 80) } } : {}),
    };
    if (!logLoaded) { if (!logPendingApp.some((x) => x.id === item.id)) logPendingApp.push(item); return; }
    if (logItems.some((n) => n.id === item.id)) return; // 同じ出来事は1回だけ
    if (item.group && typeof entry.groupTitle === 'function') {
      const g = logItems.find((n) => n.group === item.group && n.isUnread && Date.now() - n.timeMs < LOG_GROUP_MS);
      if (g) {
        g.count = (Number(g.count) || 1) + 1;
        g.title = String(entry.groupTitle(g.count)).slice(0, LOG_TEXT_MAX);
        g.maskTitle = typeof entry.groupMaskTitle === 'function' ? String(entry.groupMaskTitle(g.count)).slice(0, LOG_TEXT_MAX) : g.maskTitle;
        g.timeMs = Date.now();
        try { await logPut(LOG_STORE, g); } catch (err) { console.error('通知の保存に失敗しました', err); }
        renderLogPanel();
        return;
      }
    }
    logItems.push(item);
    try { await logPut(LOG_STORE, item); } catch (err) { console.error('通知の保存に失敗しました', err); }
    await trimLogItems();
    renderLogPanel();
  }
  // メールの通知（js/mail-notify.js）など、本体の別ファイルから使う窓口（2026-11-29）
  // INTELパネルを数回点滅させる（メールの通知のルールで「点滅させる」を付けたもの。2026-12-13）
  // 動きを減らす設定（prefers-reduced-motion）では点滅させず、枠を数秒だけ光らせたままにする。点滅中にもう一度呼ばれたら、最初から光り直す
  const INTEL_FLASH_MS = 3200;
  let intelFlashTimer = null;
  function flashIntel() {
    const g = document.querySelector('.intel-grid');
    if (!g) return false;
    g.classList.remove('intel-alert', 'intel-alert-still');
    void g.offsetWidth; // 付け直しでアニメーションを最初から
    g.classList.add(prefersReducedMotion ? 'intel-alert-still' : 'intel-alert');
    clearTimeout(intelFlashTimer);
    intelFlashTimer = setTimeout(() => g.classList.remove('intel-alert', 'intel-alert-still'), INTEL_FLASH_MS);
    return true;
  }
  window.SideOpsHost = {
    flashIntel,
    planUpcoming: () => (intelFeeds.plan ? intelFeeds.plan.data.upcoming : []), // 公開計画の、まだ公開していない作品（タスクパネル用）
    // 先天的アプリをStageに開く（タスクパネルから。2026-12-29）。もう開いていれば 'already'（開き直さない＝入力中の内容を消さない）。
    // ランチャーにカードがあればその設定（大きさ・名前）で開く。なくても開ける
    openApp: (src, name, ev) => {
      if (stageFrame && stageFeedSrc === src && stageEl.classList.contains('is-open')) return 'already';
      if (BackNav && BackNav.busy()) return '';
      const card = cards.find((c) => { const a = findAppForCard(c); return a && a.type === 'builtin' && a.src === src; });
      openStage(ev, { name: (card && card.overlayText && card.overlayText.trim()) || name, src, type: 'builtin', empty: false }, card ? card.id : null);
      return 'opened';
    },
    log: (entry) => addAppLog(entry),
    isMasked: () => intelMask,
    // いまStageに開いている先天的アプリの src（win がそのiframeのときだけ。それ以外は null）
    stageSrcOf: (win) => (stageFrame && win && win === stageFrame.contentWindow ? stageFeedSrc : null),
    postToStage: (msg) => {
      if (!stageFrame || !stageFrame.contentWindow) return false;
      try { stageFrame.contentWindow.postMessage(msg, location.origin && location.origin !== 'null' ? location.origin : '*'); return true; } catch (err) { return false; }
    },
  };
  async function flushPendingAppLogs() {
    const list = logPendingApp;
    logPendingApp = [];
    for (const item of list) {
      if (logItems.some((n) => n.id === item.id)) continue;
      logItems.push(item);
      try { await logPut(LOG_STORE, item); } catch (err) { /* 個別失敗は無視して継続 */ }
    }
    await trimLogItems();
  }
  function logYen(n) { return Math.round(n).toLocaleString('ja-JP') + '円'; }

  function logFromIntelFeed(feed, before, data) {
    const today = intelToday();
    const curYm = today.ymd.slice(0, 7);
    if (feed === 'writing') {
      // 公開した章が前回より増えた（前回の値がないときは、溜まっていた分を一度に出さないよう何もしない）
      if (!before) return;
      const cnt = (d) => { const m = d.months.find((x) => x.ym === curYm); return m ? m.published : 0; };
      const was = cnt(before), now = cnt(data);
      if (now > was) addAppLog({ id: `ms-pub-${curYm}-${now}`, title: `MANUSCRIPT：章を公開しました（今月 ${now} 本目）` });
      return;
    }
    if (feed !== 'sales' || !data.hasData) return;
    const month = (ym) => data.months.find((x) => x.ym === ym);
    const cur = month(curYm);
    const total = cur ? cur.total : 0;
    // 売上の節目：今月はじめて超えた、いちばん大きい節目だけ
    const hit = LOG_SALES_MILESTONES.filter((t) => total >= t).pop();
    if (hit) addAppLog({ id: `sales-ms-${curYm}-${hit}`, title: `RECON：今月の売上が ${logYen(hit)} を超えました`, maskTitle: 'RECON：今月の売上が節目を超えました' });
    // 取込の催促：今月まだ取り込んでいない名義（月に1回）
    const stale = data.brands.filter((b) => b.lastImport && b.lastImport < curYm + '-01');
    if (stale.length) addAppLog({ id: `recon-stale-${curYm}`, title: `RECON：今月まだ取り込んでいない名義があります（${stale.map((b) => b.label).join('・')}）` });
    // 先月のまとめ：すべての名義が今月に入ってから取り込んでいれば（＝先月分がそろっていれば）、月に1回
    const prevYm = intelShiftYm(curYm, -1);
    const prev = month(prevYm);
    if (prev && !stale.length) {
      const fee = data.feeRate == null || prev.total <= 0 ? 0 : Math.round(prev.total * data.feeRate / 100);
      const profit = prev.total - fee - prev.cost;
      const [py, pm] = prevYm.split('-').map(Number);
      addAppLog({ id: `recon-month-${prevYm}`, title: `RECON：${py}年${pm}月のまとめ　売上 ${logYen(prev.total)}・純利益 ${logYen(profit)}（概算）`, maskTitle: `RECON：${py}年${pm}月の売上がまとまりました` });
    }
  }

  /* ---- データを守るための知らせ（2026-11-26）：同期・バックアップ忘れ・保存領域 ----
     どれも「同じ状態のあいだは決まった間隔で1回だけ」（id に日付や週の番号を入れる）。通知が多すぎて大事なものが埋もれないように */
  const DAY_MS_LOG = 86400000;
  function logYmd(ms) { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; }
  function logMd(ms) { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()}`; }

  // バックアップ忘れ：RECON・MANUSCRIPTが送ってくる状態から、本体の今日で日数を数える（アプリを開いていなくても日は進む）。週に1回
  function checkBackupLogs() {
    const apps = [['sales', 'RECON'], ['writing', 'MANUSCRIPT']];
    for (const [feed, name] of apps) {
      const b = intelFeeds[feed] && intelFeeds[feed].data && intelFeeds[feed].data.backup;
      if (!b || !b.base) continue;
      const days = Math.floor((Date.now() - b.base) / DAY_MS_LOG);
      if (days < b.alertDays) {
        // 書き出した後：まだ未読の「バックアップ忘れ」は既読にする（済んだことで点を光らせ続けない）
        const done = logItems.filter((n) => n.isUnread && n.id.startsWith(`app:backup-${feed}-`));
        done.forEach((n) => { n.isUnread = false; logPut(LOG_STORE, n).catch(() => {}); });
        if (done.length) renderLogPanel();
        continue;
      }
      const week = Math.floor(days / 7);
      addAppLog({ id: `backup-${feed}-${b.base}-${week}`, title: b.last
        ? `${name}：バックアップを ${days} 日書き出していません（${name}の☰から書き出せます）`
        : `${name}：バックアップをまだ一度も書き出していません（${name}の☰から書き出せます）` });
    }
  }

  // 同期：js/sync.js が☁の印を変えるたびに知らせてくる（'sideops:sync-state'）。同期先につないでいないときは何も言わない
  window.addEventListener('sideops:sync-state', (e) => {
    const s = e.detail || {};
    if (!s.connected) return;
    const label = typeof s.providerLabel === 'string' && s.providerLabel ? s.providerLabel : '同期先';
    const today = logYmd(Date.now());
    if (s.error) addAppLog({ id: `sync-error-${today}`, title: '☁ 同期に失敗しました。☁を押して確かめてください' });
    if (s.login) addAppLog({ id: `sync-login-${today}`, title: `☁ ${label}のログインが切れています（自動の同期が止まっています。☁を押すとログインできます）` });
    const last = Number(s.lastSyncAt) || 0;
    if (last && s.stale) {
      const days = Math.floor((Date.now() - last) / DAY_MS_LOG);
      addAppLog({ id: `sync-stale-${last}-${Math.floor(days / 7)}`, title: `☁ ${days} 日同期していません（最後の同期：${logMd(last)}）。ほかの端末と食い違わないよう、☁を押して同期してください` });
    }
  });

  // 保存領域：使用量が上限の80%以上・「消されにくい保存」が無効。週に1回。ブラウザが答えないときは何もしない
  let logPersistAsked = false; // 頼むのは開いている間に1回だけ（ブラウザによっては確認が出るため、何度も聞かない）
  async function checkStorageLogs() {
    if (!navigator.storage) return;
    const week = Math.floor(Date.now() / (7 * DAY_MS_LOG));
    try {
      if (navigator.storage.estimate) {
        const est = await navigator.storage.estimate();
        const ratio = est && est.quota ? est.usage / est.quota : 0;
        if (ratio >= 0.8) {
          const pct = Math.floor(ratio * 100);
          addAppLog({ id: `storage-high-${week}`, title: `保存領域が上限の ${pct}% まで使われています。容量が足りなくなると保存できなくなります。不要な画像やデータを整理してください` });
        }
      }
      if (navigator.storage.persisted) {
        let persisted = await navigator.storage.persisted();
        // まだなら一度だけ頼む（アプリ側でもしている。Chrome は条件を満たせば黙って有効にする）
        if (!persisted && navigator.storage.persist && !logPersistAsked) { logPersistAsked = true; persisted = await navigator.storage.persist().catch(() => false); }
        if (!persisted) addAppLog({ id: `storage-persist-${week}`, title: '「消されにくい保存」が有効になっていません。容量が足りなくなると、ブラウザがデータを消すことがあります（ホーム画面に追加すると有効になりやすくなります）' });
      }
    } catch (err) { /* 確かめられない環境では何もしない */ }
  }
  // 起動して少ししてから1回、その後は1時間ごと（バックアップ忘れの日数もここで数え直す）
  setTimeout(() => { checkStorageLogs(); checkBackupLogs(); }, 5000);
  setInterval(() => { checkStorageLogs(); checkBackupLogs(); }, 60 * 60 * 1000);

  // アプリからの知らせ（いまは RECON の取込・取消だけ）。Stageに開いている RECON（先天的アプリ）からだけ受け付ける
  const LOG_APP_EVENTS = {
    'recon-import': { src: 'apps/recon.html', title: (m) => `RECON：${m.label ? m.label + 'の' : ''}CSVを取り込みました（${m.count}件）` },
    'recon-undo': { src: 'apps/recon.html', title: (m) => `RECON：${m.label ? m.label + 'の' : ''}取込を取り消しました（${m.count}件）` },
  };
  window.addEventListener('message', (e) => {
    if (!stageFrame || e.source !== stageFrame.contentWindow) return;
    const m = e.data;
    if (!m || m.type !== 'sideops:log-event' || m.version !== 1) return;
    const def = Object.prototype.hasOwnProperty.call(LOG_APP_EVENTS, m.kind) ? LOG_APP_EVENTS[m.kind] : null;
    if (!def || stageFeedSrc !== def.src) return;
    const count = Number.isInteger(m.count) && m.count >= 0 && m.count <= 1e7 ? m.count : null;
    if (count === null) return;
    const label = typeof m.label === 'string' ? m.label.trim().slice(0, 20) : '';
    addAppLog({ id: `${m.kind}-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`, title: def.title({ count, label }) });
  });

  // 保持件数の上限を超えた古い通知をDB・メモリ双方から間引く。
  async function trimLogItems() {
    if (logItems.length <= LOG_MAX_ITEMS) return;
    const sorted = logItems.slice().sort((a, b) => b.timeMs - a.timeMs);
    const toRemove = sorted.slice(LOG_MAX_ITEMS);
    for (const item of toRemove) {
      try { await logDelete(LOG_STORE, item.id); } catch (err) { /* 個別失敗は無視して継続 */ }
    }
    const keepIds = new Set(sorted.slice(0, LOG_MAX_ITEMS).map((n) => n.id));
    logItems = logItems.filter((n) => keepIds.has(n.id));
  }

  function setLogStatus(msg, kind) {
    const el = document.getElementById('logSrcStatus');
    if (!el) return;
    el.textContent = msg;
    el.classList.remove('is-error', 'is-ok');
    if (kind) el.classList.add(kind);
  }

  async function fetchLogSource(isManual) {
    if (!logSourceUrl) return;               // 1) URL未設定なら何もしない
    if (logIsFetching) return;                // 多重fetch防止
    logIsFetching = true;
    if (isManual) setLogStatus('確認中…');

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), LOG_FETCH_TIMEOUT_MS);

    try {
      const res = await fetch(logSourceUrl, { signal: controller.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const rawList = Array.isArray(data) ? data : Array.isArray(data && data.logs) ? data.logs : null;
      if (!rawList) throw new Error('形式が不正です（logs配列が見つかりません）');

      const existingIds = new Set(logItems.map((n) => n.id));
      let addedCount = 0;
      for (const raw of rawList) {
        const parsed = validateLogEntry(raw, 'external');       // 3) 不正エントリはスキップ
        if (!parsed) continue;
        if (existingIds.has(parsed.id)) continue;      // 5) 重複排除
        const newItem = { ...parsed, isUnread: true };
        logItems.push(newItem);
        existingIds.add(parsed.id);
        addedCount++;
        try { await logPut(LOG_STORE, newItem); } catch (err) { /* 個別失敗は無視して継続 */ }
      }

      await trimLogItems();                          // 6) 上限超過分を間引く
      renderLogPanel();

      if (isManual) {
        setLogStatus(addedCount > 0 ? `新着 ${addedCount} 件を取得しました` : '新着はありませんでした', 'is-ok');
      }
    } catch (err) {
      console.error('通知の取得に失敗しました', err);   // 2) 失敗時も既存表示は維持
      if (isManual) {
        const reason = err && err.name === 'AbortError' ? 'タイムアウトしました' : '取得に失敗しました（URLや形式を確認してください）';
        setLogStatus(reason, 'is-error');
      }
    } finally {
      clearTimeout(timeoutId);
      logIsFetching = false;
    }
  }

  function stopLogPolling() {
    if (logTimerId) {
      clearInterval(logTimerId);
      logTimerId = null;
    }
  }

  function startLogPolling() {
    stopLogPolling();
    if (!logSourceUrl) return;                       // 1) URL未設定なら起動しない
    if (document.visibilityState === 'hidden') return;  // 7) 非表示タブでは起動しない
    logTimerId = setInterval(() => fetchLogSource(false), logIntervalMin * 60 * 1000);
  }

  // 7) タブの表示状態に応じてポーリングを制御。非表示→表示に戻った瞬間に
  //    1回だけ即時確認し、以降は通常間隔のタイマーへ戻す。
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      stopLogPolling();
    } else {
      fetchLogSource(false);
      startLogPolling();
    }
  });

  async function saveLogSettings(url, intervalMin) {
    const trimmedUrl = (url || '').trim();
    if (trimmedUrl && !/^https?:\/\//.test(trimmedUrl)) {
      setLogStatus('http(s):// で始まるURLを入力してください', 'is-error');
      return false;
    }
    logSourceUrl = trimmedUrl;
    logIntervalMin = clampInterval(intervalMin);      // 4) 下限・上限にクランプ
    try {
      await logPut(LOG_SETTINGS_STORE, { key: 'sourceUrl', value: logSourceUrl });
      await logPut(LOG_SETTINGS_STORE, { key: 'intervalMin', value: logIntervalMin });
    } catch (err) {
      console.error('通知設定の保存に失敗しました', err);
      setLogStatus('設定の保存に失敗しました', 'is-error');
      return false;
    }
    renderLogPanel();
    startLogPolling();
    return true;
  }

  async function loadLogData() {
    try {
      logItems = (await logGetAll(LOG_STORE)) || [];
    } catch (err) {
      console.error('通知データの読み込みに失敗しました', err);
      logItems = [];
    }
    try {
      const settings = await logGetAll(LOG_SETTINGS_STORE);
      const urlRow = settings.find((s) => s.key === 'sourceUrl');
      const intervalRow = settings.find((s) => s.key === 'intervalMin');
      logSourceUrl = urlRow && typeof urlRow.value === 'string' ? urlRow.value : '';
      logIntervalMin = intervalRow ? clampInterval(intervalRow.value) : LOG_DEFAULT_INTERVAL_MIN;
    } catch (err) {
      console.error('通知設定の読み込みに失敗しました', err);
      logSourceUrl = '';
      logIntervalMin = LOG_DEFAULT_INTERVAL_MIN;
    }
  }

  function initLogSettingsUi() {
    const urlInput = document.getElementById('logSrcUrlInput');
    const intervalSelect = document.getElementById('logSrcIntervalSelect');
    const saveBtn = document.getElementById('logSrcSaveBtn');
    const checkNowBtn = document.getElementById('logSrcCheckNowBtn');
    if (!urlInput || !intervalSelect || !saveBtn || !checkNowBtn) return;

    urlInput.value = logSourceUrl;
    intervalSelect.value = String(logIntervalMin);

    saveBtn.addEventListener('click', async () => {
      const ok = await saveLogSettings(urlInput.value, intervalSelect.value);
      if (ok) {
        setLogStatus(logSourceUrl ? '保存しました' : '取得元をクリアしました', 'is-ok');
        if (logSourceUrl) fetchLogSource(true);
      }
    });
    checkNowBtn.addEventListener('click', () => {
      if (!logSourceUrl) {
        setLogStatus('先に取得元URLを保存してください', 'is-error');
        return;
      }
      fetchLogSource(true);
    });
  }

  // 通知DBの初期化 → 設定・データ読み込み → 初回描画 → ポーリング開始。
  // 失敗時（IndexedDB不可等）は空の通知パネル（「設定から〜」表示）に
  // フォールバックし、ダッシュボード全体は落とさない。
  openLogDb().then(async (_db) => {
    logDb = _db;
    await loadLogData();
    logLoaded = true;
    await flushPendingAppLogs();
    renderLogPanel();
    initLogScroll();
    initLogSettingsUi();
    startLogPolling();
  }).catch((err) => {
    console.error('通知用DBの初期化に失敗しました', err);
    logItems = [];
    logSourceUrl = '';
    renderLogPanel();
    initLogSettingsUi();
  });

  /* スマホの画面に浮かぶ戻るボタン・時計（2026-11-05。仕組みは js/float-ui.js）
     出す／出さないは sideops_settings の main レコードの floatBack・floatClock（false のときだけ出さない）。
     同期の対象（js/sync.js の DB_RULES の only）に入れていないので端末ごと。置き場所は float-ui.js が localStorage に覚える。
     float-ui.js がまだ読み込まれていないときに備えて、値は window.SideOpsFloatOptions にも置く（読み込まれたらそれで始める） */
  const floatBackToggle = document.getElementById('floatBackToggle');
  const floatClockToggle = document.getElementById('floatClockToggle');
  function applyFloatOptions(o) {
    window.SideOpsFloatOptions = { back: o.back, clock: o.clock };
    if (floatBackToggle) floatBackToggle.checked = o.back;
    if (floatClockToggle) floatClockToggle.checked = o.clock;
    if (window.SideOpsFloat) window.SideOpsFloat.setOptions(window.SideOpsFloatOptions);
  }
  function onFloatToggle() {
    const o = { back: !!(floatBackToggle && floatBackToggle.checked), clock: !!(floatClockToggle && floatClockToggle.checked) };
    applyFloatOptions(o);
    saveSettingsPatch({ floatBack: o.back, floatClock: o.clock });
  }
  if (floatBackToggle) floatBackToggle.addEventListener('change', onFloatToggle);
  if (floatClockToggle) floatClockToggle.addEventListener('change', onFloatToggle);
  const floatResetPosBtn = document.getElementById('floatResetPosBtn');
  if (floatResetPosBtn) floatResetPosBtn.addEventListener('click', () => {
    if (window.SideOpsFloat) window.SideOpsFloat.resetPositions();
    floatResetPosBtn.textContent = '元に戻しました';
    setTimeout(() => { floatResetPosBtn.textContent = '置き場所を元に戻す'; }, 1400);
  });

  // 設定DBの初期化 → 保存済み設定の復元。
  // 失敗時（IndexedDB不可、レコード破損等）は例外を投げず、既存の
  // デフォルト値（透過率100%・壁紙なし・darkテーマ）のまま起動を
  // 続行する（フールプルーフ：設定復元の失敗でアプリ全体を止めない）。
  openSettingsDb().then(async (_db) => {
    settingsDb = _db;
    let record = null;
    let uploadsRecord = null;
    try {
      record = await loadSettingsRecord();
    } catch (err) {
      console.error('設定の読み込みに失敗しました', err);
    }
    try {
      uploadsRecord = await loadSettingsRecordByKey(SETTINGS_WALLPAPER_UPLOADS_KEY);
    } catch (err) {
      console.error('壁紙アップロードの読み込みに失敗しました', err);
    }

    // 壁紙アップロード一覧（プリセットの後ろに追加表示するため、
    // スウォッチ再構築より前に復元しておく）。record（軽量データ）とは
    // 別レコードなので、record自体が無くても（新規保存前）復元できる。
    if (uploadsRecord && Array.isArray(uploadsRecord.uploads)) {
      wallpaperUploads = uploadsRecord.uploads;
      buildWallpaperSwatches();
    }

    // スマホの画面に浮かぶ戻るボタン・時計（2026-11-05。端末ごと。保存していなければ出す）
    applyFloatOptions({ back: !(record && record.floatBack === false), clock: !(record && record.floatClock === false) });

    // INTELパネル：金額を伏せる（端末ごと）と、保存済みの要約（2026-11-26）
    applyIntelMask(!!(record && record.intelMask === true));
    await loadIntelFeeds();

    if (!record) return; // 軽量レコードが無い（初回起動等）→残りはデフォルトのまま

    // 透過率
    if (typeof record.panelAlpha === 'number' && Number.isFinite(record.panelAlpha)) {
      panelAlpha = Math.min(100, Math.max(0, record.panelAlpha));
      applyAlpha();
    }

    // 壁紙の選択状態
    if (typeof record.wallpaperValue === 'string') {
      applyWallpaper(record.wallpaperValue);
      // 対応するスウォッチボタンをactive表示にする（プリセット／
      // アップロードどちらでも、値が一致するボタンを探して反映）
      const btns = wallpaperSwatchesEl.querySelectorAll('.wallpaper-swatch');
      const presetIdx = wallpaperPresets.findIndex(p => p.value === record.wallpaperValue);
      if (presetIdx >= 0) {
        setActiveWallpaperSwatch(btns[presetIdx]);
      } else {
        const uploadIdx = wallpaperUploads.findIndex(u => `url("${u.dataUrl}")` === record.wallpaperValue);
        if (uploadIdx >= 0) setActiveWallpaperSwatch(btns[wallpaperPresets.length + uploadIdx]);
      }
    }

    // スポイトテーマの色（保存されていればthemes.eyedropperとして復元。
    // 壁紙から自動再生成はせず、保存時点の色をそのまま使う）
    if (record.eyedropperThemeTokens) {
      themes.eyedropper = {
        label: 'スポイト（壁紙から生成）',
        swatchBg: record.eyedropperThemeTokens['--bg'] || '#05070a',
        swatchAccent: record.eyedropperThemeTokens['--cyan'] || '#00f0d0',
        tokens: record.eyedropperThemeTokens,
      };
    }

    // カスタムテーマの色（保存されていればthemes.customとして復元。
    // カスタムテーマ編集モーダル自体は次のステップで実装）
    if (record.customThemeTokens) {
      themes.custom = {
        label: 'カスタム',
        swatchBg: record.customThemeTokens['--bg'] || '#05070a',
        swatchAccent: record.customThemeTokens['--cyan'] || '#00f0d0',
        tokens: record.customThemeTokens,
      };
    }

    // 選択中のテーマ（eyedropper/customは対応する保存済みトークンが
    // 実際に存在する場合のみ復元する。データが欠けたまま適用すると
    // 空のthemes.eyedropper等でエラーになるため）
    if (typeof record.themeKey === 'string' && themes[record.themeKey]) {
      buildThemeSwatches(); // eyedropper/customがthemesに追加された後で作り直す
      applyTheme(record.themeKey);
    }
  }).catch((err) => {
    console.error('設定DBの初期化に失敗しました', err);
  });
