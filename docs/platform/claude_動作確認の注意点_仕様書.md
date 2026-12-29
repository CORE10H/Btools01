# 動作確認時の注意点（ローカル環境・ブラウザ機能の制限）仕様書

「見た目は正しく実装できているのに、確認方法が原因で動いていないように見える」パターンに関する知見。ブラウザのセキュリティ制限に関わる機能（ストレージ・クリップボード・カメラ／マイク等）を追加する際は、まずここを疑うこと。

## `file://`直接オープンではIndexedDBが使えない（ブラウザ依存）

**現象**：`apps/prompt-gallery.html`等をローカルのファイルシステムからダブルクリックで直接開く（アドレスバーが`file:///C:/...`のような表示になる）と、「保存機能を利用できません」の初期化失敗メッセージが最初から表示される。

**原因**：Edge/Chromium系ブラウザは、`file://`オリジンに対してIndexedDB等のストレージAPIの利用を許可しない仕様になっている（セキュリティ上の制約）。Firefoxなど一部ブラウザでは動作することがあるため、ブラウザによって挙動が割れる点にも注意。

**対策・確認方法**：

- 最も確実なのは、実際にGitHub Pages（`https://core10h.github.io/Btools01/`）にpushしてHTTPS環境で確認すること
- ローカルで素早く試したい場合は、`python3 -m http.server`等でローカルサーバーを立て、`http://localhost:xxxx`経由でアクセスする（`file://`ではなく`http://`にする）
- ダブルクリックでの直接オープンは、どのアプリを実装する場合も動作確認の手段として使わないこと

## ブラウザ機能を使う実装は「配信方法込み」で動作確認する

IndexedDBに限らず、以下のようなAPIも`file://`環境やHTTP（非HTTPS）環境では制限・無効化されることがある：

- `navigator.clipboard`（クリップボードAPI）：HTTPSまたはlocalhostでのみ動作
- Service Worker、通知API、位置情報APIなど

**方針**：新しい機能を「実装できた」と判断する前に、必ず実際の配信環境（GitHub Pagesまたはローカルサーバー）で一度動作確認してから完成報告する。

## このPCで自動操作して確認する方法（ヘッドレスEdge＋CDP）

2026-09-30時点、ローカルPC（`D:\dev`）には Python・Node.js が入っていない（`python`はMicrosoft Storeへの誘導だけ）。Playwrightの代わりに、次の組み合わせで自動操作・画面の撮影をした（MINDFRAMEの検証で使用）。

- **ローカルサーバー**：Flutterに同梱のDart（`C:\flutter\bin\cache\dart-sdk\bin\dart.exe`）で、`dart:io`の`HttpServer`を使った数十行の静的ファイルサーバーを書いて起動する（`localhost`限定、`..`を含むパスは拒否、キャッシュ無効）
- **ブラウザ**：Microsoft Edge（`C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe`）を`--headless=new --remote-debugging-port=<番号> --user-data-dir=<使い捨てのフォルダ>`で起動。使い捨てのフォルダにすれば毎回IndexedDBが空の状態から試せる
- **操作**：Dartの`WebSocket`でChrome DevTools Protocolに接続し、`Input.dispatchMouseEvent`（クリック・ドラッグ・ホイール）、`Input.dispatchKeyEvent`（キー）、`Input.insertText`（文字入力）、`Input.imeSetComposition`→`insertText`（日本語入力の変換中→確定）、`Input.dispatchTouchEvent`＋`Emulation.setTouchEmulationEnabled`（タップ・ピンチ）、`Page.captureScreenshot`（撮影）、`Browser.setDownloadBehavior`（書き出したファイルの受け取り）、`DOM.setFileInputFiles`（ファイル選択欄への指定）を使う
- **iframeの中（Stage）**：同じオリジンなので、親ページから`iframe.contentDocument`で中の要素の位置を取り、ページ全体の座標に足してクリックできる
- **端末2台の受け渡し（同期）**：使い捨てプロファイルのEdgeを2つ（別々のポート・別々の`--user-data-dir`）立ち上げ、同じローカルサーバーを開くと、IndexedDBが別々の「端末A・B」になる。`Target.createTarget`で同じブラウザにタブを足せば「他のタブで開いている」状態も作れる。端末の時計のずれは`Page.addScriptToEvaluateOnNewDocument`で`Date.now`を置き換えて再現する。キットは`D:\dev\40_LAB\sideops_sync_verify\`（`planning/claude_クラウド同期_仕様書.md`の「動作確認」）
- **ログインが要る外部サービス（Googleドライブ）**：本物にはログインできないので、同じ形の要求・応答を返す偽のサーバー（Dartの`HttpServer`。CORSの応答も付ける）を別のポートで立て、ページの読み込み前に`Page.addScriptToEvaluateOnNewDocument`で差し替え用の変数を入れる。差し替えはlocalhostのときだけ効くようにしておく（公開サイトでは効かない）。画面を離れた・戻ったことは、`document.visibilityState`を上書きして`visibilitychange`を起こして再現する
- **戻る操作**：`Page.getNavigationHistory`で履歴の位置を読み、`Page.navigateToHistoryEntry`で1つ前へ移ると、ブラウザの「戻る」と同じく`popstate`が起きる。全画面表示（`requestFullscreen`）はヘッドレスでも動くので、⛶ボタンを本物のクリックで押してから`document.exitFullscreen()`を呼ぶと「⛶ボタン以外で全画面が解けた」場面（Androidの戻るボタン相当）を作れる。タッチ操作の端末かどうか（`pointer: coarse`）は`Emulation.setTouchEmulationEnabled`で切り替わる
- **ホーム画面に追加できるか**：`Page.getAppManifest`（manifestの読み込みエラー）と`Page.getInstallabilityErrors`（インストールできない理由）で確かめる（`pwa_check.dart`。2つ目の引数に公開サイトのURLを渡すとそちらを調べる）
- **display-mode**：このEdgeでは`Emulation.setEmulatedMedia`で`display-mode`を真似できない（効かない）。ホーム画面から開いたときの動きは、`?app=1`の印の扱いだけを確かめている（2026-10-07）
- **ファイル選択の画面**：`Page.setInterceptFileChooserDialog`を有効にしておくと、`input[type=file]`のクリックで選ぶ画面が開いて止まることがない。そのうえで`DOM.setFileInputFiles`でファイルを渡す
- **偽のOneDriveの一覧**：`fake_ms.dart`はページ送りを確かめるため、一覧を3件ずつ返す（`pageSize`）。通信の回数を測るときは200にする（本物と同じく1回で返る。`sync_perf.dart`はそうしている）
- **同じポートのテストを同時に流さない**：`sync_e2e.dart`と`D:\dev\30_DOCS\handoff\_handoff\dart\stage_back.dart`は、どちらもEdgeのポート9341・9342を使う。同時に流すと互いのブラウザにつながって失敗する（2026-10-07に発生）。失敗して残った使い捨てのEdge（`--headless=new`・`sideops-sync-e2e-*`）は止めてから流し直す
- **重い確認を同時に流すと、時間だけ待つ項目が落ちる**（2026-11-08）：`sync_e2e.dart` と MANUSCRIPT の確認を同時に流したら、`sync_e2e.dart` の「SIDE-OPSを他のタブでも開いている間は同期しない」と、`msedit_e2e.dart` の初期テンプレートの項目（読み込みのあと0.7秒だけ待って読んでいた）が NG になり、1本ずつ流すと通った。NG が出たら、まず1本だけで流し直す。新しく書く項目は、決まった時間ではなく「できるまで待つ」（`msedit_e2e.dart` は初期テンプレートが11件になるまで待つように直した）
- **ダウンロード先**：`Browser.setDownloadBehavior`の`downloadPath`に「/」が入っていると、Edgeはダウンロードを取り消す（`Browser.downloadProgress`が`canceled`になり、ファイルは置かれない。2026-10-06に気づき、2026-11-07にEdge 156で取り消しを確かめた。「\」だけのパスなら保存される）。Git Bash から`/c/Users/…`や`/d/dev/…`を引数に渡すと、Windowsのプログラムには`C:/Users/…`の形で届くので、2026-11-05にはこれで`sync_e2e.dart`が「ダウンロードされない：sideops-backup-」で止まった（アプリの不具合ではない）。2026-11-07から、`cdp.dart`の`allowDownloads`が保存先を「\」だけの絶対パスにそろえてから渡す（引数はどちらの書き方でもよい）。それでもダウンロードされないときは、`kit.dart`の`waitDownload`が、ブラウザが取り消した件数と実際の保存先をエラーに出す
- **MANUSCRIPTの工程タブ（2026-11-07〜）**：作品エディタは選んだタブの中身しか出さないので、ほかのタブの欄は見えない（`offsetParent` が null）。`kit.dart` の `Dev.click` は、押したいものが選んでいないタブ（`.ms-pane`）の中なら、先にそのタブ（`.mt-tab`）を押してから押す（人が操作するのと同じ順）。「出ているか」（`shown`）で確かめる項目は、先にタブを押すか、「隠していないか」（`is-hidden`）で見る
- **MANUSCRIPTの章の操作の歯車（2026-11-07〜）**：「前へ移動」「後ろへ移動」「この章を削除」（`#chMoveUp`・`#chMoveDown`・`#chDeleteBtn`）は、閉じた歯車のメニュー（`.gear-menu`）の中にあって見えない。`Dev.click` は、押したいものが閉じた歯車のメニューの中なら、先に歯車（`.gear-btn`）を押す（前へ・後ろへはメニューを開いたままにするので、続けて押せる）
- **引数の要る確認**：`sync_e2e.dart`・`onedrive_e2e.dart`・`drive_e2e.dart`・`conflict_e2e.dart`・`runlog_e2e.dart`・`io_e2e.dart`は`<Btools01のフォルダ> <作業フォルダ>`、`header_fit.dart`は`<Btools01のフォルダ>`が要る（省くと最初の行で止まる）。作業フォルダは流すたびに消して作り直される
- **再読み込みの直前の片付け**：`location.reload()`を呼ぶと、その呼び出しの中で`beforeunload`が起きる（2026-10-06に確認）。そのあとで`history.back()`等を呼ぶと再読み込みが打ち消される（`js/back-nav.js`はこれを避けている）

2026-10-06に足した確認の道具（`D:\dev\40_LAB\sideops_sync_verify\`）：

| ファイル | 確かめること |
|---|---|
| `appshots.dart` | 全アプリを指定の幅（例：320,360,375,768）で開いて撮影し、ヘッダーのはみ出し・ボタンの重なりを数える |
| `gallery_e2e.dart` | PROMPTGALLERY・RED：タップ→拡大→画像タップでメニュー、枠合わせ（ドラッグ・ピンチ・全体を表示）、保存した見え方、PCのマウスのメニュー |
| `backnav_e2e.dart` | 戻る操作：本体のモーダル・アプリのモーダル・Stageが1つずつ閉じる、✕で閉じたときの後片付け、全画面が解けたときの扱い |
| `backsweep.dart` | 全アプリの全モーダルを1つずつ開き、戻る操作で閉じるか |
| `pwa_check.dart` | manifestの読み込みと、ホーム画面に追加できるか |
| `icons.dart` | ホーム画面用のアイコンを描いて書き出す（`icon_src/icon.html`） |
| `mkred.pl` | PROMPTGALLERYからRED版を作る（Git Bashのperl） |
| `frame_e2e.dart` | 画像の見え方（`apps/sideops-frame.js`）：SCAFFOLD・MANUSCRIPT・Discotica・ランチャーで、選ぶ → 調整 → 保存 → 一覧に反映、Esc・戻るボタンで調整だけ閉じる（2026-10-07） |
| `librarium_e2e.dart` | LIBRARIUM：.novel・ZIP・.txt の取り込み、更新、読む画面と続きの位置、情報・表紙、削除、Stageの中の戻るボタン。テスト用の .novel と ZIP はこのテストが作る（2026-10-07） |
| `cover_librarium.dart` | LIBRARIUMのカバー画像を描いて書き出す（`icon_src/librarium.html`） |
| `dedupe_e2e.dart` | 同期で2つずつになったものをまとめる（ランチャー・Discotica）（2026-10-08） |
| `sync_perf.dart` | 同期の速さの計測：偽のOneDriveに遅延（既定200ms/回）、CPUを遅く（既定4倍）して、1回の同期の時間・通信の回数（種類ごと：`PERF_DETAIL=1`）・送ったバイト数・かかった時間の内訳を出す（2026-10-08） |
| `probe_blob.dart` | IndexedDBの画像（Blob）の読み出しと要約の重さを測る |
| `probe_sample.dart` | 実物の .novel を LIBRARIUM の取り込みの確認に通して、題名・発言の分け方を見る（ファイルは読むだけ） |
| `runlog_e2e.dart` | 同期のログ：きっかけごとに残るか・内訳・まとめ・2台分の書き出し・結果の「ログを見る」（2026-10-08・10-10）、結果の「☁の画面を開く」・☁の長押し／右クリックで同期せずに開く（2026-11-26） |
| `imgwifi_e2e.dart` | 同期：モバイル回線のときは画像のあるアプリを Wi-Fi まで待つ（navigator.connection を偽物にして切り替え）・☁の画面のクラウドの使用量（2026-12-02）。`<Btools01のフォルダ> <作業フォルダ>` が要る |
| `msimport_e2e.dart` | MANUSCRIPT ⑧ 本文の「本文にペースト」「ファイルから読み込む」（この章・各章のはしご。マウス・指のドラッグ、長押し、≡ を押して選ぶ、↑↓キー、外す・戻す）（2026-12-15・17）。モックは `mock_import.dart`。実機に近い確認は `android_fidrag.dart`（Android エミュレーターの Chrome を DevTools でつなぎ、adb の本物のタッチで動かす。前もって adb reverse・chrome-command-line・forward tcp:9230 が要る） |
| `msassets5_e2e.dart` | MANUSCRIPT ③ 素材の振り分け：設定集の5つのカテゴリと「説明」、説明の「直前の上書きを戻す」、既定のテンプレートの V2 への入れ替え（2026-12-16） |
| `msfold_e2e.dart` | MANUSCRIPT 作品エディタの ①〜⑥・⑨・⑩・⑪ のたたむ（初めの状態・ひとこと・覚える・移る先を開く）（2026-12-20）。`kit.dart` の `Dev.click` はたたんだ工程の中を押すとき先に開く |
| `conflict_e2e.dart` | 競合の「違いを見る」：差分の部品・結果と帯の入口・項目と行と文字の違い・閉じ方・古い控え・書き出し・控えに戻す・取り消し（2026-10-10） |
| `io_e2e.dart` | 通信を同時に行う・版を上げてもDBのファイルを送り直さない。直す前（HEAD）と今のコードを入れ替えて比べる（2026-10-17） |
| `memo_e2e.dart` | メモの並び順・Tabの循環・変換中のキー、本体の一時メモ（出し入れ・中身の残し方・動かす・大きさ・画面に収める・消す・Stageの上・モーダルの下・戻る操作・スマホ）（2026-10-10） |
| `tempmemo_tools_e2e.dart` | 一時メモの文字数・読み込み・書き出し・検索と置換・元に戻す・狭い幅での収まり（2026-12-30）。`tempmemo_save_e2e.dart` と `librarium_e2e.dart` は同じポート（9376）を使うので、同時に流さない |
| `header_fit.dart` | スマホ幅（320〜479px）で本体のヘッダーが横にあふれず、時計がボタンに重ならないか。Google Fontsあり・なしの両方（2026-10-10） |
| `stampworks_e2e.dart` | STAMPWORKS：企画（作る・自動保存・絞り込み・複製・削除）、ダミー画像4枚の透過と切り分け（`fixtures_stampworks/`）、書き出し（大きさ・四隅・ZIPの中身・メイン画像・個数の確認）、全部ダウンロード、作業中の画像（開き直すと戻る・企画を消すと消える・開いたときの片付け）、取り込みの歯止め、幅320〜768px、Stageの中（戻るボタン・閉じる直前の保存）（2026-10-10） |
| `cover_stampworks.dart` | STAMPWORKSのカバー画像を描いて書き出す（`icon_src/stampworks.html`） |
| `bulkdel_e2e.dart` | 選んでまとめて削除：MANUSCRIPT ネタ帳・LIBRARIUM 本棚・DONE MORE 完了したタスクの片付け・PROMPTGALLERY と RED。選ぶ・外す・表示中を全部選ぶ・確認文（何が危ないか）・キャンセル・紐づけや読んだ位置の後始末・20件以上の2回押し（すぐの2回目は通らない）・Esc・Stageの中の戻るボタン（2026-10-10） |
| `bulkdel_shots.dart` | 上の4つの「選んで削除」の画面と確認をPC・スマホで撮る（`out_bulkdel/`） |
| `msedit_e2e.dart` | MANUSCRIPT：作品の概要（欄・テンプレート・`{{概要}}`・退避・コピー・書き出しと取り込み・閲覧）、ネタのタイトルをなくしたときの移し替え（以前のデータ・以前の形のJSON）、作品エディタの見出しでたたむ（覚える・壊れた値・進み具合・トースト・新しい作品）、ネタの1列の横長のカード（PC・幅700px・スマホ・選んで削除のチェック欄）。画面は`out_msedit/`（2026-10-10） |
| `msflow_e2e.dart` | MANUSCRIPT の導線（2026-10-12）：ネタ → 設定プロット → 素材のプロンプト → AIの出力の振り分け（見出しの読み方・上書きの確認・戻す・歯止め）→ 通しの本文 → 各章の完成稿と段階、要約はたたんである、以前の初稿、使わなくなったテンプレートも書き出しに入る、スマホ。画面は`out_msflow/` |
| `msfind_e2e.dart` | MANUSCRIPT の検索・置換（数・欄の選択・確認・元に戻す・その後の編集は戻さない・大文字小文字・記号のまま・空で消す・長すぎる欄・結果から開く）と注釈の強調（入力欄の層・折り返しとスクロール・打った文字・閲覧・書き出し／登録／コピーの前の確認）（2026-10-13）。画面は`out_msfind/` |
| `probe_hl.dart` | 注釈の強調の層が入力欄の文字とずれていないかを目で見る（層の文字を赤で見せて重ねて撮る。`out_msfind/probe_*.png`） |
| `msui_e2e.dart` | MANUSCRIPT の見た目（項目名・入力欄・ボタン・テーマへの追従・スマホの折り返し）と「8 本文」の推敲中／完成・本文のコピー（2026-10-17）。画面は`out_msui/` |
| `mock_ui.dart` | 見た目の案のモック：本物の画面に見た目だけのCSSを当てて撮り、比べる一覧の画像にする（アプリは変えない。`out_uimock/`） |

**ボタンを押すEnter**：`cdp.dart`の`key('Enter')`は文字なし（`rawKeyDown`）で送るので、入力欄の`keydown`には届くが、ボタンは押されない。ボタンを押すときは`key('Enter', text: '\r')`と文字付きで送る（実機のEnterと同じ）。日本語の変換中のキーは、`KeyboardEvent`を`isComposing: true`（`keyCode: 229`）で作って`dispatchEvent`すれば再現できる。


Claude Code デスクトップの内蔵ブラウザ（Browser pane）は、画面に表示していない間は`requestAnimationFrame`が止まり、スクリーンショットも画面の一部しか写らない（表示倍率136%の環境で確認）。描画を`requestAnimationFrame`でまとめているアプリの確認には、上のヘッドレスEdgeを使う方が確実。

## ポインタを捕まえる（setPointerCapture）と click・dblclick の対象が変わる

ドラッグ操作のために`pointerdown`で`setPointerCapture`を呼ぶと、その後の`click`・`dblclick`の`target`は、実際に指・カーソルの下にある要素ではなく**捕まえた要素**になる（Pointer Eventsの仕様どおりの動き）。MINDFRAMEでは、線やノードをダブルクリックしても`target`が常にキャンバス（`<svg>`）になり、「空白をダブルクリックした」扱いになる不具合が出た。

**対策**：`dblclick`の中では`document.elementFromPoint(e.clientX, e.clientY)`で実際に下にある要素を調べて判定する。自前のダブルタップ判定（`pointerup`で行う）も同様。

## 新しいヘッドレス Edge は全画面を断る（2026-12-13）

本物のクリック（CDP の Input.dispatchMouseEvent）でも、`requestFullscreen()` が `TypeError: not granted` で断られるようになった（以前は通っていた。アプリの不具合ではない）。全画面を確かめる確認（`backnav_e2e.dart`）では、ページを開く前に `Browser.setPermission`（`{name: 'fullscreen', allowWithoutGesture: true}`・`granted`・そのページの origin）で許可を与える。`allowWithoutGesture: false` の指定は受け付けられない。

## 戻ると「1つ前の画面」に戻るモーダル（2026-12-13）

`backsweep.dart` は「モーダルを開く → 戻る1回で閉じる」を全アプリで確かめるが、閉じると親の画面を開き直すモーダルがある（PASTEUP の部品づくり `#maker` → パックの一覧 `#mPacks`。アプリの「‹ 戻る」と同じ動き）。そういうモーダルは `backToParent` に「アプリ#モーダル → 親」を書くと、「戻ると親に戻り、もう1回戻ると閉じる」として確かめる。
