# 機能間依存関係マップ

各仕様書がどの機能に依存し、どの機能から参照されているかの見取り図。改修時に影響範囲を確認する用途。

## 全体構造

```
                        ┌─────────────────┐
                        │  3D変形とスタッキング │
                        │  コンテキスト（技術基盤）│
                        └────────┬────────┘
                                 │ 影響
              ┌──────────────────┼──────────────────┐
              ▼                  ▼                  ▼
      ┌───────────────┐  ┌──────────────┐  ┌──────────────────┐
      │ アプリランチャー │  │ メインステージ │  │ ヘッダーと設定モーダル │
      │（カバーフロー）  │─▶│  （Stage）    │  │  （3D傾斜50度固定含む）│
      └───────┬───────┘  └──────┬───────┘  └─────────┬────────┘
              │ 起動          │ 表示先              │ テーマ・壁紙・
              │              │                     │ アプリ管理導線
              ▼              ▼                     ▼
      ┌────────────────────────────────────┐  ┌──────────────┐
      │           各アプリ（apps/*.html）      │◀─┤ テーマブリッジ  │
      │ プロンプトギャラリー系／メモ／Discotica／ │  │(postMessage方式)│
      │ DONE MORE／SCRIBIT／SCAFFOLD／          │  └──────────────┘
      │ MANUSCRIPT／MINDFRAME／RECON            │
      └──────────────┬─────────────────────┘
                      │ 共通実装パターン
                      ▼
              ┌──────────────────┐
              │ IndexedDB実装パターン │
              └──────────────────┘
```

## 主要な依存関係

### 公開の記録（MANUSCRIPT → DONE MORE → BACKROOM ← RECON。2026-12-30〜）
だれが何を持つか・直せる場所・札の仕組みは `claude_データの持ち主_仕様書.md`。書く処理は `apps/sideops-release.js`、だれの支払いかの決め方は `apps/sideops-buyers.js` の1か所ずつ。どちらかを変えたら `owner_check.mjs` と4つのアプリの確認を流す。

### アプリランチャー → メインステージ
中央バナークリックでStageにiframeを生成する。カードの`sizeMode`はランチャー側の`cards`ストアに保存されるが、実際の表示制御はメインステージ側の`applyStageSizeMode()`が担う。両者は同じ`sideops_launcher`DBを介して連携する。

### メインステージ → 各アプリ（閉じる合図）
Stageを閉じる・別アプリに切り替えるとき、本体はiframeを隠して`sideops:stage-closing`をpostMessageし、1.5秒後に破棄する（`メインステージ_仕様書.md`参照）。自動保存を持つアプリはこの合図で保存待ちを書き込む（現状はMANUSCRIPT・MINDFRAMEが対応）。猶予時間を短くしたり即時破棄に戻したりすると、入力直後に閉じた内容が消える。

### メインステージ ⇄ 各アプリ（戻る操作）
戻る操作の履歴は、本体だけが積んで管理する（`js/back-nav.js`。`メインステージ_仕様書.md`「戻る操作」参照）。2026-10-06から、アプリのモーダルも戻る操作で1つずつ閉じる：テーマブリッジ（`apps/sideops-theme-bridge.js`）が開いているモーダルの数を本体へ知らせ（`sideops:back-layers`）、本体は戻る操作でアプリへ`sideops:back`を送る。モーダルの見つけ方は`.modal-overlay.is-open`等のクラス、閉じ方は「背景のクリック → Esc → ✕」なので、アプリのモーダルのクラス名や閉じ方を変えるときは、この2つに合っているかを確かめる（合わないと、戻る操作でStageごと閉じる）。iframeの履歴は本体の履歴とつながっているため、アプリ側で`history.pushState`や`location.hash`の書き換えを使うと、戻る操作と✕の後片付けが狂う。

### ヘッダー（全画面表示）→ 戻る操作
Androidで全画面表示中に「戻る」を押すと、ブラウザが全画面を解いてしまいページに届かない。本体（`js/main.js`）は⛶ボタン以外で全画面が解けたら、`SideOpsBackNav.backOne()`で戻る操作の代わりをし、次のタップで全画面に戻す（`ヘッダーと設定モーダル_仕様書.md`「全画面表示と「戻る」」）。画像を選ぶ画面を開いた直後は戻る操作とみなさないため、テーマブリッジがアプリの`input[type=file]`のクリックを本体へ知らせる（`sideops:picker`）

### アプリランチャー ⇄ 各アプリ
ランチャーの`apps`ストアは各アプリ本体への「参照」のみを持つ（実体は持たない）。各アプリが使うIndexedDB（`sideops_memo`等）はアプリ本体のJSコードが指定して初めて紐づくため、ランチャー側の設計変更（カード削除等）は各アプリのデータに影響しない設計になっている。アプリ管理画面（後天的アプリ削除）だけは例外で、アプリ本体を消すとランチャー側のカードが連鎖削除される。

### ヘッダーと設定モーダル → テーマブリッジ → 各アプリ
設定モーダルで変更したテーマ・壁紙・透過率は、まずヘッダーと設定モーダル側で基本色→派生色への変換（`completeThemeTokens`）が行われ、その結果がテーマブリッジ経由で各アプリへpostMessageされる。新しい派生色を追加する場合、ヘッダーと設定モーダル側の計算式追加と、テーマブリッジ側の許可リスト追加の両方が必要（片方だけでは反映されない）。

### 3D変形とスタッキングコンテキスト → アプリランチャー／メインステージ／ヘッダーと設定モーダル
カバーフローの3D傾斜、Stageのフルスクリーン化、設定モーダルの表示は、いずれも同じ「`perspective`によるスタッキングコンテキスト分離」の問題を抱えている。新しいオーバーレイ（モーダル・ダイアログ）を追加する際は、この仕様書のルール（`.shell`の外に置く）を必ず確認すること。

### レスポンシブ対応 → アプリランチャー／メインステージ
スマホ版レイアウトでは、メインステージの表示モードが強制的に「四方いっぱい」になり、アプリランチャーの3D傾斜・PC用固定パーツ（`#cfOpenHit`等）が無効化される。CSSとJSで同じ判定条件（`MOBILE_LAYOUT_QUERY`）を共有しており、両方を同時に変更する必要がある。

### 各アプリ → IndexedDB実装パターン
プロンプトギャラリー・PROMPTGALLERY RED・メモ・Discotica・DONE MORE・SCRIBIT・SCAFFOLD・MANUSCRIPT・MINDFRAME・RECONはいずれも同じDB初期化・CRUD・フォールバックの定型パターンを踏襲している（共通モジュール化はされておらず、コピーによる独立実装）。新しいアプリを追加する際はこのパターンを土台にする。

### テーマブリッジ → MINDFRAME（描き直し）
MINDFRAMEのキャンバスはテーマのCSS変数を読んで実際の色コードに解決してから描く（PNG書き出しと見た目を一致させるため）。そのためCSS変数の上書きだけでは色が変わらず、テーマブリッジが発火する`sideops:themechange`を受けて全体を描き直している。テーマブリッジ側でこのイベントの名前や発火のタイミングを変えると、MINDFRAMEだけテーマに追従しなくなる。

### MINDFRAME ⇄ SCRIBIT・MANUSCRIPT（外部AIとの連携の型）
MINDFRAMEの「テキストから作成」は、依頼文をコピー→外部AIに貼る→返答（箇条書き・Mermaid）を貼り戻す、というSCRIBIT・MANUSCRIPTと同じ型を持つ（APIは持たない）。コードは共有しておらず独立実装。MANUSCRIPTの設定プロットなどを箇条書きで書き出して貼れば、そのままマインドマップにできる。

### メモ → プロンプトギャラリー
メモアプリはプロンプトギャラリーのタグ機能（よく使うタグ・タグの色・絞り込み・選択削除モード）のロジックをそのまま流用している（別実装のコピー。共通化はされていない）。プロンプトギャラリー側の仕様変更は自動的にはメモへ反映されない。

### プロンプトギャラリー → PROMPTGALLERY RED
PROMPTGALLERY REDはプロンプトギャラリーの機能・ロジックをそのままコピーした派生版（別ファイル・別DB）。差分は強調色の配色（アプリ固有の赤、テーマブリッジ非追従）のみ。プロンプトギャラリー側の仕様変更は自動的にはREDへ反映されない。2026-10-06からは、本家だけを直し、RED版は本家から機械的に作り直す（`D:devsideops_sync_verifymkred.pl`）。詳細は`アプリ_プロンプトギャラリーRED_仕様書.md`参照。

### MANUSCRIPT ⇄ SCRIBIT
「テンプレートに素材を差し込んでプロンプトを合成→外部AIに貼る→結果を貼り戻す」という同じ型を持つ。SCRIBITが1本の下書きを1工程で扱うのに対し、MANUSCRIPTはネタ→プロット→本文・キービジュアル→推敲の4工程を1作品IDで束ね、完成品を「本」として保管する。コードは共有しておらず、コピーによる独立実装。

### MANUSCRIPT → RECON（作品の突合）
MANUSCRIPTは章の公開URLからnote記事ID（`n`から始まる不変の文字列）を`chapters[].noteId`として記録している。RECONの作品管理（段階3a、`works`・`aliases`。2026-10-02実装）は、noteの販売CSVに記事IDがなくコンテンツ名（タイトル）しかないため、タイトルの対応表（表記違いを人がまとめる）で作品を束ねている。将来この記事IDで突合する場合は、`works`に記事IDを持たせる形になる。現時点ではデータの受け渡しは未実装（DBも別）。

### SCAFFOLD ⇄ SCRIBIT
どちらも「執筆準備プロンプトの生成→外部LLM生成→整形」という同型の役割を持つが、SCAFFOLDは③（LLM出力を固定見出しで解析しAIのべりすとの複数入力欄へ分別するパース処理）を必須で持つ点がSCRIBITと本質的に異なる。統合案は検討したが、パースの有無で必要な工程数・データ構造が変わり複雑化するため見送り、独立アプリとして維持する方針で確定（`アプリ_SCAFFOLD_仕様書.md`参照）。

### note連携 → RECON → INTELパネル（ダッシュボードパネル群）
note連携で設計したINTELパネルの内部データ（readers/works/transactions）は、**正本をRECON（`sideops_recon`）に移した**（2026-09-30）。3層構造・完全一致・隔離の考え方はそのまま引き継ぎ、ブランド軸・決済種別の3択などを加えている（`アプリ_RECON_仕様書.md`）。INTELパネルは、RECONの段階2で`sideops:panel-feed`により「集計済みの要約」（月別×ブランドの合計など。個人名なし）を受け取り、本体の`sideops_settings`に保存して売上枠・コスト枠に表示する（2026-11-26実装。コストと手数料の概算もRECONの☰で入力して一緒に送る）。MANUSCRIPTも同じ仕組みで「今月公開した章」を送り、2枠目に表示する（`feed:intel-writing`）。本体は受け取った要約の前回との差から、LOGパネルにアプリ内の出来事（売上の節目・取込の催促・先月のまとめ・章の公開）を流す。RECONは取込・取消のときに`sideops:log-event`も送る（2026-11-26、`ダッシュボードパネル群_仕様書.md`「LOG」）。本体がRECONのDBを直接読む設計にはしない（versionchangeのブロック・空のDBを作ってしまう罠のため）。`sideops:panel-feed`はDONE MORE→タスクパネルの連携にも流用する想定。

### MANUSCRIPT の作品 → DONE MORE の枠（2026-12-31〜）
DONE MORE が MANUSCRIPT の `works`・`chapters` を読むだけ（`SORelease.peek`）。作品の題名・`units`（`chIds`・`full`・`base`）の形を変えたら、`apps/done-more.html` の `settleCards()` も見る。公開の記録が変わると、`js/task-panel.js` が `BroadcastChannel('sideops_release')` を受けて裏の DONE MORE を1回動かす。

### タスクパネル（ダッシュボードパネル群） ⇄ DONE MORE（2026-12-29 実装）
`js/task-panel.js` は表示だけで、DONE MORE（`sideops_donemore`）を直接読まない。DONE MORE が `sideops:panel-feed`（`panel: 'tasks'`）と画像を送り、本体は `sideops_taskpanel` に控える。押すと `SideOpsHost.openApp()` で開き、`sideops:panel-open` で項目を伝える。同期で受け取ったときは `js/sync.js` の `sideops:sync-applied` をきっかけに裏で作り直す。**DONE MORE のデータの形・`write()`・`openProjPanel`／`openTaskEdit` を変えたら `taskpanel_e2e.dart` で確かめる**。

### 画像の見え方（apps/sideops-frame.js） → MANUSCRIPT・SCAFFOLD・Discotica・LIBRARIUM・FIELDNOTES（カードの背景。2026-12-19〜）・アプリランチャー
2026-10-07〜。カバー画像などを決まった比率の枠に出すときの「見え方」（`{ ar, z, cx, cy }`）の計算と、調整の画面をまとめた共通部品。各アプリは見え方を自分のレコードに保存し、表示のたびに`applyImg()`（`<img>`）か`bgStyle()`（背景画像）で枠に合わせる。保存する値の意味（`z`=1が枠いっぱい、`cx`・`cy`が枠の中心に来る位置）を変えると、全アプリの保存済みの見え方がずれるので変えない。調整の画面（`.sideops-frame-overlay`）はテーマブリッジがモーダルとして数える（戻るボタンで閉じる）。PROMPTGALLERYは同じ考え方の実装を自分の中に持っている（共通部品より前に作ったため。値の形は同じ）

### .novel の読み方（apps/sideops-novel.js） → LIBRARIUM・一時メモ（2026-12-30〜）
LIBRARIUM の中にあった読み方（文字コード・本文の取り出し・思考の除去・会話の分け方）を共通部品にした。変えたら `librarium_e2e.dart` と `tempmemo_tools_e2e.dart` の両方で確かめる（`index.html` では `js/temp-memo.js` より前に読み込む）

### LIBRARIUM → AIのべりすとの .novel の形式
LIBRARIUMは`.novel`（`<|endofsection|>`区切り。先頭が本文、7番目が題名、8番目が作品ID）を読む。形式はAIのべりすと側で変わりうる（公式の仕様は公開されていない。非公式Wikiの2023-06時点の情報による）。読めなくなったら、取り込みの確認に理由が出る。読み方は`apps/claude_アプリ_LIBRARIUM_仕様書.md`「.novel の読み方」。2026-10-08：チャットの作品は発言のアイコン（`chat_icon`の`<img>`）で分けて読む。アイコンの形が変わると、発言を分けられずに全部が1つの本文になる

### STAMPWORKS → 外部の画像生成AI・LINEスタンプメーカー（アプリの外の人の作業）（2026-10-10〜）
STAMPWORKSは、プロンプトを作る（アプリ内）→ ChatGPT・Gemini などで画像を作る（アプリの外）→ 切り抜いて書き出す（アプリ内）→ LINEスタンプメーカー・Creators Market で仕上げて申請する（アプリの外）の流れの一部を受け持つ。外部のAPIは呼ばない。プロンプトは「背景を単色（グリーン等）で塗る」ことを前提に切り抜くので、プロンプトの背景の指示と透過の処理は対になっている（片方だけ変えない）。書き出しの大きさ（740×640・370×320・240×240・96×74）はLINE側の規格による（Creators Marketの規格は第三者の記事が根拠）。スタンプメーカーで背景が透明のまま入るかは未確認（`apps/claude_アプリ_STAMPWORKS_仕様書.md`）

### TAGFORGE → 外部の画像生成（アプリの外の人の作業）（2026-11-20〜）
TAGFORGEは、プロンプトを組み立ててコピーするところまでを受け持つ。貼り付けて画像を作るのはアプリの外（WAI-illustrious-SDXL などの画像生成の環境）。外部のAPIは呼ばない。コピーする文字の書式（`, `区切り・`(語:1.2)`・`\(`のエスケープ・`_`をスペース）は A1111／Forge／ComfyUI 系の書き方に合わせている。PROMPTGALLERY（できた画像とプロンプトの見本）とはデータをやりとりしない（`apps/claude_アプリ_TAGFORGE_仕様書.md`）

### BACKROOM → RECON・MANUSCRIPT・閲覧ページ（2026-12-29〜）
BACKROOMは、RECONのDB（`sideops_recon`の`transactions`・`imports`・`readers`・`aliases`・`settings`の`membership`）を直接読んで継続を判定する。RECONには書かない（2026-12-30〜。ゲストの割り当ては RECON でする）。MANUSCRIPTのDB（`works`・`chapters`・`images`の`<章ID>:img`）は読むだけで、写しを作る。**どちらかのストア名・項目名・`DB_VERSION`を変えたら、BACKROOMも確かめる**。会員が見る閲覧ページは別のリポジトリ（非公開）で、`/api/admin/*`の形を変えるときは両方を同時に直す。

### PASTEUP → 書体の配信（Google Fonts）（2026-11-20〜）
PASTEUPは、文字をキャンバスに描くため、書体（M PLUS Rounded 1c・Dela Gothic One・Yomogi・Yuji Syuku・Noto Serif JP）を Google Fonts から読み込む。読み込めないとき（オフライン）は端末の書体で描く（書き出しの前に最大5秒待つ）。書体のキー（`sans` `serif` `maru` `pop` `hand` `brush`、取り込んだ書体の `u:<id>`・`g:<Google の名前>`）は保存したスタイル（同期する）に入るので、キーの意味は変えない。取り込んだ Google の書体も、名前で fonts.googleapis.com から読み込む

### COMICWORKS → MANUSCRIPT（読むだけ）（2027-01-02〜）
［MANUSCRIPT から写す］だけが `sideops_manuscript` の `works`（title・plot）・`chapters`（title・final・order）・`lore`（kind=person の name・body・imgPrompt）を読む。書かない・版を言わずに開き、なければ作らずにやめる。つながりは残さないので、MANUSCRIPT を変えても COMICWORKS の作品は変わらない。これらの項目の名前を変えたら `apps/comicworks.js` の `openMs` も直す。

### PASTEUP・COMICWORKS → 共通部品 sideops-canvas.js・sideops-files.js・sideops-cutout.js（2027-01-02〜）
描く・読む・文字を組む計算と、ZIP・PDF は共通部品にある。COMICWORKS（漫画制作）も同じ部品を使うので、直したら使っているアプリの両方で見え方を確かめる。レイヤーの項目・書体や枠のキーの意味は変えない（保存した作品と、同期しているテンプレートがずれる）。

### PASTEUP → STAMPWORKS の透過の処理（写し）（2026-11-20〜）
（2027-01-02〜 計算は `apps/sideops-cutout.js` にあり、PASTEUP の中にはない）PASTEUP の「背景を透過する」は、STAMPWORKS の `detectKey`・`keyAlpha`・`floodRestrict`・`despill`・`erodeAlpha`・`dilateMask`・`ycc` を中身を変えずに写したもの。STAMPWORKS 側を直したら、PASTEUP の写しも直すか確かめる（逆も）。ほかのアプリとはデータをやりとりしない（`apps/claude_アプリ_PASTEUP_仕様書.md`）

### Discotica → PASTEUP の透過の処理（写し）・Suno の埋め込み（2026-12-27〜）
`apps/sideops-cutout.js` は、STAMPWORKS の透過の計算を中身を変えずに写したもの。PASTEUP と Discotica が使う（直すと両方に効く）。STAMPWORKS は自分の中に同じ計算を持つので、どちらかを直したら、もう片方も直すか確かめる。
曲の再生は `https://suno.com/embed/<曲のID>` を iframe で出す。埋め込みの可否・見た目・自動再生は Suno 側の変更で変わりうる。鳴らなくなったら、まずこのアドレスを直接開いて確かめる（`apps/claude_アプリ_Discotica_仕様書.md`）

### 同期 ⇄ ランチャー・Discotica（2つずつになったものをまとめる）
同期は「IDが違えば別のもの」として合流するので、別々の端末で作った同じものは両方残る。まとめるのは各アプリの側（開いたときに確認を出す）。残すものを「作った日時がいちばん古いもの」で決めているので、`createdAt`を書き換える処理を足すと、端末ごとに違うものを残して食い違う恐れがある

### 一時メモ（js/temp-memo.js） → ヘッダー・メインステージ（2026-10-10〜）
ヘッダーの ✎（`#tempMemoBtn`）と Stage の ✎（`#stageTempMemoBtn`）を出し入れのボタンとして使う。重なりは Stage（190）より手前・本体のモーダル（200〜）より奥の 195 なので、Stage やモーダルの z-index を変えるときは合わせて見直す。モーダルではないので戻る操作（`js/back-nav.js`）の層にはしない。DB に入れないので同期とは無関係。ヘッダーのボタンが増えたため、スマホのヘッダーの詰め方（`ヘッダーと設定モーダル_仕様書.md`）もこれに合わせている。ヘッダーにボタンを足すときは `header_fit.dart` で確かめる

### 画面に浮かぶ戻るボタンと時計（js/float-ui.js） → 戻る操作・メインステージ・設定（2026-11-05〜）
戻るボタンは`js/back-nav.js`の`SideOpsBackNav.backOne()`・`busy()`を使う（戻る操作の決まりを変えるときは`floatui_e2e.dart`でも確かめる）。出す時は`#stageEl`の`is-open`と、`MOBILE_LAYOUT_QUERY`（`js/main.js`・`style.css`と同じ値を`float-ui.js`にも書いている。変えるときは3か所）で決める。重なりは197（Stage 190・一時メモ 195 より手前、本体のモーダル 250〜 より奥）。設定は`sideops_settings`の`main`の`floatBack`・`floatClock`（同期しない）で、`js/main.js`が`SideOpsFloat.setOptions`で知らせる

### 同期（js/sync.js） → 各アプリのDB・本体の設定・メインステージ
同期は、許可リスト（`DB_RULES`）にある各アプリのDBを直接読み書きする（DBを機能ごとに独立させる原則の唯一の例外）。そのため、アプリ側の次の変更は同期に影響する（`planning/claude_クラウド同期_仕様書.md`の「開発時の決まり」）。
- `DB_VERSION`を上げる → `DB_RULES`の`version`と`SYNC_APP_BUILD`も上げる
- レコードの項目を変える → `SYNC_APP_BUILD`を上げる
- 新しいアプリ・DBを足す → `DB_RULES`に足す
- 同期しない大きなデータは、`DB_RULES`に入れない別のDBにする（2026-10-10〜：STAMPWORKSの企画`sideops_stampworks`は同期、作業中の画像`sideops_stampworks_work`は同期しない）
- 本体の設定（`sideops_settings`の`main`）は項目ごとに分けて同期する（テーマは同期、壁紙・透過率・浮かぶ戻るボタンと時計は端末ごと）。設定に項目を足したら、どちらにするか決める
- Stageでアプリを開いているかどうかを、`#stageEl`の`is-open`と、`#stageBody`内のiframe（閉じた直後の保存の猶予中）で判定している。Stageの作りを変えるときは、この判定も合わせる
- （2026-10-06〜）`main.js`の`openStage`は、同期の`window.SideOpsSyncGate`を呼ぶ（開いた直後の同期の間は、アプリを開くのを預ける）
- （2026-10-06〜）テーマブリッジ（`apps/sideops-theme-bridge.js`）は、アプリのIndexedDBへの書き込みに「変えたよ」の印（`localStorage`の`sideops_sync_dirty:<DB名>|<ストア名>`）を付ける。同期はこの印で、見直すDBを決める。テーマブリッジを読み込まないアプリは、☁を押したとき（または1日1回の見直し）まで同期されない
- （2026-12-10〜）スマホで承認・一時利用（`js/sync-handoff.js`・`handoff.html`・`temp-end.html`・`js/temp-guard.js`）は `window.SideOpsSync` の関数と、`initUi` が出す `window.SideOpsSyncUi`（`syncNow`・`stageBusy`）を使う。ログインの戻り（`redirectResult`）の分岐（`sideops_sync_intent` が `temp`、`sideops_handoff_return`）は `js/sync.js` の起動時の処理にある。OneDrive の `redirectUri` は `handoff.html` も本体の場所にする（登録した戻り先は1か所）。一時端末の印は localStorage の `sideops_temp`（`temp-guard.js`・`temp-end.js`・`sync.js` が同じ名前を使う）

## 改修時の確認ルート（例）

- **新しいアプリを追加する場合**：`アプリランチャー_仕様書.md`（builtin登録）→`IndexedDB実装パターン_仕様書.md`（DB設計）→`テーマブリッジ_仕様書.md`（テーマ追従が必要なら`<head>`で読み込み）→`ファイル構成_仕様書.md`（カバー画像・ファイル配置）→`メインステージ_仕様書.md`「戻る操作」（アプリ内で履歴を増やさない）。モーダルは`.modal-overlay`等に`is-open`を付けて開き、背景のクリック・Escで閉じられるようにする（戻る操作で閉じるため）
- **モーダル・オーバーレイを新設する場合**：`3D変形とスタッキングコンテキスト_仕様書.md`（`.shell`外配置のルール）→`アプリ_メモ_仕様書.md`のモーダル開閉ルール（`classList`方式の徹底）
- **スマホ対応を触る場合**：`レスポンシブ対応_仕様書.md`を先に読み、CSSとJSの条件を必ず同時変更する
- **販売データ・INTELパネルを触る場合**：`アプリ_RECON_仕様書.md`（データの正本・段階計画）→`note連携_仕様書.md`（3層構造の考え方）→`ダッシュボードパネル群_仕様書.md`（INTELの表示面）
- **色・テーマ関連を触る場合**：`ヘッダーと設定モーダル_仕様書.md`（基本色/派生色の設計）→`テーマブリッジ_仕様書.md`（アプリへの反映）

### メールの通知 → 通知のキャラクター（2026-12-29）
`js/mail-notify.js` がルールの `mascot`・`happy` を見て `window.SideOpsMascot.show()`（`js/mascot.js`）を呼ぶ。`js/mascot.js` はキャラクターを消す・カテゴリの名前を変えるとき `window.SideOpsMail.mascotUse / mascotMove` と `window.SideOpsTaskPanel.mascotMove` で、使っている設定を付け替える。選択肢は `SideOpsMascot.fill` がメールのルールと締切の知らせの両方に作る。画像は `sideops_mascot`（同期の対象）。読み込み順は mascot.js → mail-notify.js。
