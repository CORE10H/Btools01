# ファイル構成 仕様書

## 現在の構成

```
sideops/
├── index.html   # HTML骨格。link/scriptタグで下記2ファイルを参照。
│                 # カバーフロー用の新規作成モーダル・削除確認ダイアログも含む
├── style.css    # 全スタイル・CSS変数・テーマ定義・ランチャー機能拡張分
├── manifest.webmanifest # ホーム画面に追加したとき、全画面のアプリとして開くための設定（2026-10-06〜）
├── icons/       # ホーム画面・タブのアイコン（192px・512px・マスク用512px・iPhone用180px）。
│                 # D:devsideops_sync_verifyicons.dart で描いて書き出したもの
├── js/
│   ├── back-nav.js # 戻る操作で、開いているもの（本体のモーダル・アプリのモーダル・Stage）を
│   │                # 1つずつ閉じる仕組み（window.SideOpsBackNav）。main.jsより前に読み込む
│   ├── main.js  # 時計・ヘッダーアイコン・設定モーダル・透過率・壁紙・
│   │             # テーマ（基本色＋派生色・テーマブリッジ送信）・
│   │             # スポイト・カバーフロー（アプリランチャー、
│   │             # cards/apps分離のIndexedDB駆動）・アンビエントFX
│   ├── temp-memo.js # 一時メモ（画面に浮かぶ書き付け。保存しない・同期しない）。
│   │                 # main.jsの後に読み込む（2026-10-10〜。core/claude_一時メモ_仕様書.md）
│   ├── sync-onedrive.js # 同期の保存先：OneDrive（ログイン＝認可コード＋PKCE・アプリフォルダの読み書き）。
│   │                     # sync.jsより前に読み込む
│   ├── sync-gdrive.js # 同期の保存先：Googleドライブ（ログイン・appDataFolderの読み書き）。
│   │                   # sync.jsより前に読み込む
│   ├── sync.js  # 同期（複数端末）：暗号化・同期ファイル・3方向比較・同期モーダル・
│   │             # 自動の同期・☁の印・全データのバックアップと復元。main.jsの後に読み込む
│   │             # （planning/claude_クラウド同期_仕様書.md）
│   ├── sync-handoff.js # スマホで承認・一時利用の本体ページの画面（2026-12-10〜）。sync.jsの後に読み込む
│   ├── temp-guard.js   # 期限の切れた一時端末を消す画面へ移す。index.htmlの<head>のいちばん最初
│   ├── handoff-page.js # handoff.html（スマホ側の承認の画面）の動き
│   └── temp-end.js     # temp-end.html（一時利用を終えて消す画面）の動き
├── handoff.html  # スマホ側の承認の画面（一時端末の QR を読むと開く。ランチャー・同期を読み込まない）
├── temp-end.html # 一時端末のデータ・鍵・ログインを消す画面（一時利用の印があるときだけ消す）
├── css/mini-page.css # handoff.html・temp-end.html の見た目
└── apps/
    ├── img/                    # 各アプリのカバー画像（BUILTIN_APP_CHOICESのcoverImgとして
    │                            # 「＋新規作成」プルダウン選択時に自動読込される。coverImg未設定の
    │                            # アプリ（blank等）は対象外）
    │   ├── prompt-gallery.jpg
    │   ├── prompt-gallery-red.jpg
    │   ├── manuscript.jpg
    │   ├── memo.jpg
    │   ├── discotica.jpg
    │   ├── done-more.jpg
    │   ├── scribit.jpg
    │   ├── scaffold.jpg
    │   ├── mindframe.jpg
    │   ├── recon.jpg
    │   ├── librarium.jpg
    │   ├── stampworks.jpg
    │   ├── tagforge.jpg
    │   ├── pasteup.jpg
    │   ├── comicworks.jpg
    │   └── backroom.jpg
    ├── sideops-theme-bridge.js  # テーマブリッジの受信側共通スクリプト。各アプリが
    │                            # <head>で1行読み込むopt-in方式
    │                            # （同期の「変えたよ」の印・戻る操作との連携も受け持つ）
    ├── sideops-frame.js         # 画像の「見え方」（枠合わせ）の共通部品（2026-10-07〜）。
    │                            # MANUSCRIPT・SCAFFOLD・Discotica・LIBRARIUM・本体（ランチャーのカバー）が読み込む
    ├── sideops-novel.js         # .novel・テキストの読み方の共通部品（2026-12-30〜）。LIBRARIUM・本体（一時メモ）が読み込む
    ├── sideops-cutout.js        # 背景を色で消す計算（2026-12-27〜）。PASTEUP・Discoticaの立ち絵が使う
    ├── sideops-canvas.js        # 画像に重ねて描く計算（文字・吹き出し・効果・コマ。2027-01-02〜）。PASTEUPとCOMICWORKSが使う
    ├── sideops-files.js         # ZIPの読み書き・画像を並べたPDF（2027-01-02〜）。同上
    ├── prompt-gallery.html      # 画像生成プロンプト見本一覧（本実装済み）
    ├── prompt-gallery-red.html  # PROMPTGALLERYの微調整版（本実装済み。機能は本家と同一、
    │                            # 強調色のみアプリ固有の赤に固定・データも独立）
    ├── manuscript.html      # AI執筆特化の小説制作アプリ（本実装済み）
    ├── scaffold.html        # AIのべりすと執筆支援ツール（本実装済み・push済み）
    ├── memo.html            # メモアプリ（本実装済み）
    ├── discotica.html       # 音楽プロジェクト管理アプリ（本実装済み）
    ├── done-more.html       # タスク＆ガントチャート管理アプリ（本実装済み）
    ├── scribit.html         # AI代書支援ツール（本実装済み・push済み）
    ├── mindframe.html       # マインドマップ／フローチャート／UIラフ（本実装済み）。画面の骨組みとCSS
    ├── mindframe.js         #   本体（描画・操作・保存・書き出し）
    ├── mindframe-io.js      #   テキストの読み書き（箇条書き・Mermaid）と自動整列。DOMに触れない純粋な関数だけ
    ├── recon.html           # 販売データの取込・分析（段階1・3a・3b実装済み）。画面の骨組みとCSS、CSP
    ├── recon.js             #   本体（CSV取込・検算・照合・重複防止・取消・取引履歴・月別・作品別・顧客管理・バックアップ）
    ├── librarium.html       # AIのべりすとの .novel から本文を取り込んで並べる本棚（2026-10-07〜）
    │                        #   本は sideops_librarium、読んだ位置は sideops_librarium_pos（2026-10-08〜）
    ├── stampworks.html      # LINEスタンプの企画・プロンプト・透過と切り分け・書き出し（2026-10-10〜）
    │                        #   企画は sideops_stampworks（同期する）、作業中の画像は sideops_stampworks_work（同期しない）
    ├── tagforge.html        # 画像生成プロンプトのワードを選んで組み立て・コピー・定型文（2026-11-20〜）。sideops_tagforge（同期する）
    ├── pasteup.html         # 画像編集。画像に画像（透過PNGも）と文字（吹き出し・台紙）を重ねて書き出す（2026-11-20〜。漫画の機能は2027-01-02に外した）
    │                        #   保存したスタイルは sideops_pasteup（同期する）、作品と画像は sideops_pasteup_work（同期しない）
    ├── comicworks.html      # 漫画制作。物語→コンテ→素材→ページの4段階（2027-01-02〜）
    ├── comicworks-core.js   #   計算だけ（構図の一覧・AIへの依頼文・答えの読み取り・プロンプト・コマ割り）
    ├── comicworks-page.js   #   ページを組む・描く・点検
    ├── comicworks.js        #   画面と保存。作品は sideops_comicworks（同期する）、絵は sideops_comicworks_img（同期しない）
    ├── backroom.html        # 会員の継続の確認・招待と、会員だけが読む記事の管理（2026-12-29〜）。画面の骨組みとCSS、CSP
    ├── backroom.js          #   本体。sideops_backroom（同期する）
    ├── backroom-plan.js     #   公開計画（見るだけ）
    ├── sideops-release.js   # 公開の記録と記入窓。sideops_plan（同期する）。DONE MORE・MANUSCRIPT・RECON・BACKROOM が使う（2026-12-30〜）
    ├── sideops-buyers.js    # だれの支払いか・どの記録の売上かの決め方。RECON・BACKROOM が使う（2026-12-30〜）
    ├── backroom-core.js     #   日付と継続判定の決まり（画面に触れない計算だけ）
    ├── vendor/              # 同梱の外部ライブラリ（CDNは使わない）
    │   ├── papaparse.min.js      # Papa Parse 5.7.0（CSV解析、MIT）。RECONが使用
    │   └── papaparse.LICENSE.txt # 上記のライセンス全文
    └── blank.html           # 用途未定の予備枠（現状ダミーページ）
```

単一HTML（`dashboard5.html`）だった旧構成から、機能追加のしやすさを優先して3ファイル（`index.html`/`style.css`/`js/main.js`）に分割。分割時に機能面の変更は行っていない。

## 公開・運用

- GitHubリポジトリ：`CORE10H/Btools01`
- 公開URL：`https://core10h.github.io/Btools01/`（GitHub Pages）
- 以降の改修は、このリポジトリの該当ファイルを直接更新する運用

### GitHub作業の運用ルール

- 2026-09-27以降、作業はローカルPC（`D:\dev\10_GITHUB\CORE10H\Btools01`）上のClaude Code（デスクトップアプリのCodeタブ）で行う
- GitHubへの認証はGitHub CLI（`gh`）で`CORE10H`アカウントにログイン済み。Claudeがそのままclone/pushできるため、セッションごとのPAT発行・失効は不要になった
- pushは`CORE10H`アカウントで行うこと（`yoshimitsu08`アカウントではcloneはできてもpushが403で拒否される）
- ローカルのClaude Codeを使えないとき（claude.aiのチャットから作業するとき）は、従来どおりセッションの冒頭で短期のPAT（`CORE10H`、`Btools01`のみ、Contents: Read and write）を発行してもらい、作業後に失効させる。PATは会話に貼った時点で履歴に残るため、必ず短期・最小権限にし、作業後の失効を忘れないこと

## ファイル状態の凡例（変更履歴での表記）

- **本実装済み・push済み**：GitHub Pagesの公開版に反映されている
- **未push**：ローカルの一時的な作業領域にのみ存在し、セッション終了で失われる可能性がある状態
- **コード消失**：一度実装されたが、pushされないままセッション終了で失われたことが確認された状態（例：インターネットショートカット機能。`アプリランチャー_仕様書.md`参照）

現時点でのファイル別状態は`SIDE-OPS_変更履歴.md`の最新行を参照。builtinアプリのカバー画像は、blankを除いて揃っている（RECONは2026-10-02に追加）。

## 開発ナレッジ（docs/）について

仕様書・設計資料は本リポジトリの`docs/`配下（`apps/` `core/` `platform/` `planning/` `history/`の5フォルダ）で管理している。claude.aiの「プロジェクトの知識」欄はClaudeが直接書き込めないため使用しない（経緯・仕分けルールは`docs/README.md`参照）。
