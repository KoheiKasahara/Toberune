# Toberune

Windows 11 用のローカルリンク管理アプリです。Web、ファイル、フォルダー、アプリ、ショートカット、バッチをまとめて登録し、一覧や高速検索から開けます。デスクトップ版は Tauri 2、React、TypeScript、Rust、SQLite で構成しています。

## 画面を試す

Node.js 24.15 以降の 24.x と npm を使います。

```sh
npm ci
npm run dev
```

ブラウザで [localhost:1420](http://localhost:1420) を開きます。開発用モックは承認済み画面と共通のサンプルから始まり、編集内容をそのブラウザに保存します。起動操作を試すと模擬結果を表示します。ブラウザにファイルをドロップすると、ファイル名を使ってテスト用の仮パスに登録します。Windows 版の初期データは空です。

`node tools/preview.mjs` は配布用の単一 HTML を `artifacts/Toberune-preview.html` に生成します。ブラウザで開けばインストールなしで画面と操作を確認できます。Windows 版は通常の `npm run build` を使用します。

## Windows で実行する

前提は Node.js、Rust stable の MSVC ツールチェーン、Visual Studio の「C++ によるデスクトップ開発」と Windows SDK、WebView2 Runtime です。初回に `cargo install tauri-cli --version "^2" --locked` を実行します。

| 操作 | コマンド・成果物 |
| --- | --- |
| デスクトップ開発 | `tools\dev.bat` |
| ブラウザ開発 | `tools\dev.bat browser` |
| Windows 実行ファイルを作成 | `tools\build.bat` → `target\release\toberune.exe` |
| 起動 | `tools\launch.bat` |
| NSIS インストーラーを作成 | `tools\publish.bat` → `target\release\bundle\nsis\` |

VS Code では `npm ci` 後に F5 でブラウザまたは Windows の Rust デバッガーを選べます。Rust のデバッグには推奨拡張の CodeLLDB を使います。

## 操作と保存

- 「＋ 追加」で名前と対象を登録します。複数の項目を選んでフォルダーへ移動できます。手動順では行をドラッグして順序を変えられます。ツリーでフォルダーを別のフォルダーの中央にドロップすると、その子になります。行の上端・下端にドロップすると前後に並べられます。フォルダーのメニューからも上下へ移動できます。
- 検索には名前、対象、タグ、メモ、別名を使えます。ひらがなとカタカナ、全角と半角、大文字と小文字は区別しません。列境界のドラッグで名前や対象の幅を変えられます。
- 高速検索（既定は Ctrl+Alt+Space）は、通常画面の表示中もトレイ収納中も呼び出せます。マウスポインターのあるモニターに表示し、名前・別名の一致を上位に並べ、リンク先も表示します。`https://` または `www.` で始まる入力は登録しなくても Enter で開けます。一致しない語は設定の検索サイトで Web 検索できます（Ctrl+Enter でいつでも検索）。他のウィンドウをクリックするか、ホットキーをもう一度押すと閉じます。
- 幅が約 900px 未満になるとフォルダーの一覧をタイトルバーの ☰ から開きます。一覧の幅が 620px 未満では種別列を隠し、名前とリンク先だけを表示します。Windows 版はタイトルバーで最大化と元のサイズへの切り替えができます。
- お気に入りとドックのピンは別々に設定します。「設定」で終了ボタンの動作、ホットキー、フロート形式、自動起動などを変更できます。
- Windows版は一覧を15秒操作しないとWebView2にメモリ削減を要求します。トレイ収納後30秒間は一覧を再利用し、その後は編集中の下書きがある場合を除いて解放します。
- Windows 版のデータは Windows ユーザーのアプリデータ領域に保存します。登録先のファイルを削除しても、登録は自動削除されません。ローカル DB の内容は同じ Windows ユーザーから読み取れます。

### 取り込み・書き出し・バックアップ

「設定」の「データ」で操作します。各操作は「保存」を待たずにすぐ実行します。ファイルは Windows のダイアログで選び、取り込み中に外部と通信したり、コマンドを実行したりはしません。

- **ブックマーク HTML**: Chrome、Edge、Firefox が書き出す Netscape 形式を読み込みます。「ブックマーク (取り込んだ日付)」フォルダーを作り、その中にフォルダー階層を再現して、リンクを Web 項目として登録します。Firefox のタグとキーワードはタグと別名、説明はメモになります。`http`・`https` 以外の URL（`javascript:`、`file:` など）は登録せず、件数だけを表示します。
- **JSON**: すべての項目を形式 `toberune-export`・バージョン 1 の JSON に書き出し、同じ形式を取り込めます。一覧で選んだ項目は右クリックの「ファイルに書き出す」で、親フォルダーと一緒に書き出します。新しいバージョンの形式や未知の項目、壊れた参照を含むファイルは取り込みません。
- **重複**: 対象（URL やパス）が完全に一致する項目が既にあるか、同じファイルの前の項目と重なれば、既定でスキップします。「追加する」を選ぶと重複も登録します。スキップで空になるフォルダーは作りません。取り込みは1つのトランザクションで行い、途中で失敗すると既存のデータは変わりません。
- **上限**: 1ファイル 32 MiB、項目 10 万件、フォルダー 1 万個、フォルダーの深さ 32 段。超えたファイルは何も登録せずに拒否します。
- **バックアップ**: 「今すぐ作成」で SQLite のバックアップ API を使い、アプリデータ領域（`%LOCALAPPDATA%\jp.toberune.launcher\backups`）に DB の写しを保存します。最新10世代を残し、古いものから削除します。
- **復元**: 世代を選んで確認すると、その時点の登録内容に置き換えます。直前の DB は「復元前の退避」として別に最新3世代まで保存するので、復元も元に戻せます。設定（ホットキーや外観など）は現在の値を維持します。古いスキーマの世代は復元時に現在の形式へ移行します。

ブラウザモックはファイル選択とダウンロードで代用し、バックアップをそのブラウザの保存領域に置きます。モックの結果は製品動作の確認には使えません。

## 開発と検証

| 対象 | コマンド |
| --- | --- |
| 型、lint、フロントエンド単体 | `npm run typecheck`、`npm run lint`、`npm test` |
| ブラウザ操作 | `npx playwright install chromium` の後に `npm run test:e2e` |
| 業務ロジック・SQLite | `cargo test -p toberune-core -p toberune-storage` |
| 検索性能 | `cargo run --release -p toberune-storage --example performance` |
| Windows の起動・常駐 | 検証用ユーザーで `./tests/performance/windows-smoke.ps1 -Executable target/release/toberune.exe` |

[要件](docs/requirements.md) · [UI 設計](docs/ui-design.md) · [承認済み HTML](docs/prototypes/Toberune-prototype-compact.html) · [検証結果と残項目](docs/verification.md)
