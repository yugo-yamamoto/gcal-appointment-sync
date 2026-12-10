# 予約枠同期（gcal-appointment-sync）

Google カレンダーに入れた「面談予約枠」などの予定を読み、その時間帯を予約スケジュール（予約ページ）の受付時間に反映するブックマークレットです。

**登録ページ: https://yugo-yamamoto.github.io/gcal-appointment-sync/**

## ファイル
- `gsync.js` — 本体。Google カレンダーのページの中で動き、`window.GSync` に関数を出す。`GSync.ui()` で操作パネル
- `bookmarklet/build.py` — `gsync.js` をブックマークレットにして `index.html`（登録ページ）と `bookmarklet/gsync.bookmarklet.txt` を作る（`uv run bookmarklet/build.py`）
- `index.html` — 登録ページ（GitHub Pages の入口。build.py が作る）

## 注意
Google の公開されていない API（カレンダーの画面が内部で使っている通信）を使っています。Google の更新で予告なく動かなくなることがあります。予約スケジュールの受付時間は、対象の予定に合わせて上書きされます。
