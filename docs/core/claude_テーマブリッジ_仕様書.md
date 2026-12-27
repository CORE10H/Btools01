# テーマ連携（テーマブリッジ）仕様書

## 概要

本体のテーマ（プリセット・カスタム編集・スポイト生成）を、Stage内で開いている各アプリへ反映させる仕組み。このファイル（`apps/sideops-theme-bridge.js`）は、ほかに「同期のための変えたよの印」（2026-10-06〜）と「戻る操作との連携」（2026-10-06〜）も受け持つ（下記）。色の基本設計（基本色・派生色の分離、STAGE背景の独立化）は`ヘッダーと設定モーダル_仕様書.md`を参照。

## 仕組み（postMessage方式）

本体側（`js/main.js`）が`:root`のstyle変化をMutationObserverで監視し、変化のたびにStageのiframeへ`postMessage`でテーマ色一式を送信する（プリセット切替・カスタム編集中のライブ反映・スポイト生成、どの経路で色が変わっても同じ1本の監視で拾える）。

受信側は共通スクリプト`apps/sideops-theme-bridge.js`で、各アプリが`<head>`で1行読み込むだけのopt-in方式（読み込んでいないアプリには何も起きない＝既存アプリを壊さない）。

## フールプルーフ

- 受け取るのは許可リストの変数名かつ値の形式が妥当なものだけ（不正な値でCSSを壊されない・注入されないための対策）
- 直近に受け取った色は`sessionStorage`に控え、次に開いた瞬間に先回り適用してダークからのチラつきを防ぐ
- 単体で直接開いた場合（親ウィンドウが無い）は何もしない

## STAGE背景の受け渡し

アプリ側では`sideops-theme-bridge.js`がSTAGE用の色をアプリ内の「下地の色」として読み替えるため、各アプリのCSSは`--bg`等の記述を変えずに追従する。

## 固定色の変数化

本体・全アプリ・Discoticaのスクリプトに残っていたダーク前提の固定色（暗幕、画像上の黒グラデ、影、薄い強調色の下地など約50箇所）を、派生色変数に置き換え済み。プロジェクト色・ユーザーが付けたタグ色などアプリ固有の色（ユーザー自身が選ぶ色）は対象外。既定のダークテーマは、この置き換えの前後で画素単位で差分が無いことを確認済み。

## CSS変数だけでは追従できないアプリ

反映後に`document`へ発火する`sideops:themechange`を拾えば、canvas描画や色を解決済みで描くSVGも追従できる。MINDFRAMEは、画面とPNG書き出しの見た目を一致させるためにテーマ色を実際の色コードに解決して描いており、このイベントで色を読み直して全体を描き直している（`アプリ_MINDFRAME_仕様書.md`参照）。

## 同期のための「変えたよ」の印（2026-10-06〜）

テーマとは別の役目として、同期（`js/sync.js`）のための印を付ける処理も、このファイルの先頭に入れた。全アプリが読み込むので、各アプリを直さずに済む。

- アプリがIndexedDBに書き込む（`put` / `add` / `delete` / `clear`、カーソルの`update` / `delete`）と、`localStorage`に`sideops_sync_dirty:<DB名>|<ストア名>`＝時刻を残す
- 同期は、この印があるDBだけを見直す（毎回すべてのデータを読み直さずに済む）
- 単体で開いた場合も印を付ける（テーマの受信とは違い、親ウィンドウがなくても動く）
- 大量に書き込むとき（取込など）は、0.5秒に1回にまとめる。最後の書き込みの後にも1回残す
- 印を付けられなくても、アプリの動作には影響させない（すべてtryで囲む）
- **新しいアプリも、このファイルを読み込むこと**。読み込まないと、そのアプリの変更は☁を押したとき（または1日1回の見直し）まで同期されない
- できるだけ`<head>`の早い位置で読み込む。アプリの最初の書き込みより後に読み込まれると、その書き込みには印が付かない

## 戻る操作との連携（2026-10-06〜）

これもテーマとは別の役目。Stageの中で動いているとき（単体表示では何もしない）に、スマホの戻るボタン等で、アプリのモーダルを1つずつ閉じられるようにする。本体側の仕組みは`claude_メインステージ_仕様書.md`「戻る操作」。

| 方向 | メッセージ | 内容 |
|---|---|---|
| アプリ → 本体 | `{ type: 'sideops:back-layers', count }` | 開いているモーダルの数。変わったときだけ送る。本体はこの数だけ履歴を積む・消費する |
| 本体 → アプリ | `{ type: 'sideops:back' }` | 戻る操作。いちばん手前のモーダルを1つ閉じる |
| アプリ → 本体 | `{ type: 'sideops:picker' }` | 画像などを選ぶ画面を開いた（`input[type=file]`のクリック）。全画面表示の扱いに使う（`claude_ヘッダーと設定モーダル_仕様書.md`「全画面表示と「戻る」」） |

- モーダルの見つけ方：`.modal-overlay.is-open, .confirm-overlay.is-open, .editor-overlay.is-open, .view-overlay.is-open, .thumb-lightbox.is-open, .sideops-frame-overlay.is-open（2026-10-07〜。画像の見え方の調整）, dialog[open]`のうち、見えているもの。`MutationObserver`で`class`・`open`の変化と要素の出入りを見て、1回の操作の変化をまとめて1回だけ数える（`style`の変化は見ない。MINDFRAMEのドラッグ等で多いため）
- 閉じ方：いちばん手前（z-indexが大きいもの、同じなら文書の後ろ側）を、①背景のクリック ②Esc ③✕ボタン（`[data-sideops-back-close]`・`.modal-close`・`.thumb-lightbox-close`）の順に試す。どれかで開いているモーダルの並びが変わったら（閉じた・確認が開いた）、そこで止める（2026-10-07〜）
- 変えたいアプリは、`window.SideOpsBackLayers`（見つけ方。CSSセレクタの文字列）・`window.SideOpsBack`（閉じ方。閉じたら`true`を返す関数）を用意する
- 本体からの`sideops:back`は、親ウィンドウ（`window.parent`）から来たものだけ受け取る

## 新しい派生色を追加する場合の手順

1. `js/main.js`の`completeThemeTokens`関数に計算式を追加
2. `apps/sideops-theme-bridge.js`側の許可リストに変数名を追加（追加しないとアプリへ届かない）

## 共通の見た目「D 案」（`apps/sideops-look.css`、2026-12-02〜）

REELWORKS の作り直し（D 案）で決めた質感を、ほかのアプリにも付けるための共通の CSS。テーマブリッジが「色」を配るのに対し、こちらは「質感」を受け持つ。

- 使うアプリは、自分の `<style>` の**後ろ**で `<link rel="stylesheet" href="sideops-look.css">` を読み込む（同じ強さのセレクタは後から読んだ方が勝つので、アプリの CSS を書き換えずに済む）。読み込まなければ何も起きない（opt-in）
- 対象は各アプリで名前が揃っている部品：`.btn`（`.primary` / `.danger`）・`.chip`（`.active`）・`.field-input` 等の入力欄・`.sort-select`・`.search-box input`・`.modal` / `.confirm-box`・`.modal-overlay` / `.confirm-overlay`・`.modal-title` / `.modal-close`・`.app-bar`
- 変えるのは質感だけ：角の丸み、上の縁の光と下の影（立体感）、薄いグラデーションの塗り、押したときの沈み、モーダルの背景のぼかしと出てくる動き、和文の字詰め（`palt`）。並び・大きさ・表示/非表示は変えない
- 色はテーマの変数（`--cyan` / `--magenta` / `--line` / `--text` / `--shadow-rgb`）から `color-mix` で作るので、テーマを変えても追従する
- モーダルの箱はインラインで `background` を書いているアプリがあるため、重ねる絵（`background-image`）・角・縁の色だけ `!important` にしている
- 動きを減らす設定の端末では、モーダルの出てくる動きと押したときの沈みを止める
- 数字（`input[type=number]`・`output`・`code` など）は字詰めしない（桁がずれないように）
- 強調色は `--look-acc`（＝`--brand-accent` があればそれ、なければ `--cyan`）。PROMPTGALLERY RED は赤のまま（`mkred.pl` を直さずに済む）
- 読み込んでいるアプリ（2026-12-02）：FIELDNOTES（先に試して実機で及第点）→ DONE MORE・LIBRARIUM・MANUSCRIPT・MINDFRAME・PROMPT GALLERY（RED も作り直しで）・RECON・SCAFFOLD・SCRIBIT・STAMPWORKS・TAGFORGE。REELWORKS と PASTEUP は自前の CSS で D 案になっているので読み込まない。DISCOTICA は 2026-12-27 の作り直しで外した（画像から拾った色を使う暗い見た目に固定し、テーマの色にも追従しない）
