# Toberune 開発ルール

- 着手前に README.md、docs/requirements.md、docs/ui-design.md を読む。
- Tauri 2 + React + TypeScript + Rust + SQLite。クラウドでブラウザモックと共通ロジックを検証し、Windows固有処理は分離する。
- 承認済みA（Fluent風・高密度一覧）を維持する。名前優先、24px行、16pxアイコン、列幅調整、余白最小限。見栄え目的で表示件数を減らさない。
- 大幅なレイアウト・密度・配色の変更はユーザー承認を得る。Playwrightの固定データによる画像比較を行い、基準画像を無条件に更新しない。
- モックを製品動作として扱わない。Windows未検証項目を明記する。
- 機能・操作性を優先し、性能は要件定義の目標に沿って測定する。不要なCI成果物を残さない。
- ブラウザ開発は `npm run dev`、製品ビルドは `npm run build`。単一 HTML プレビューに限って `VITE_TOBERUNE_MOCK=1` を指定する。デスクトップの起動・アイコン・常駐は Windows で検証する。
- UI の比較元は `docs/prototypes/Toberune-prototype-compact.html`。基準データと画面サイズを一致させ、完全に見える行数とスクリーンショットを合わせて確認する。
- Windowsの画面回帰は `docs/screenshots/` のレビュー済み8枚を比較する。基準の変更時は承認HTMLとの同一領域の行数・対象PNG・差分理由をPRに記録する。
