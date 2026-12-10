# 予約枠同期（gcal-appointment-sync）

Google カレンダーに入れた「面談予約枠」などの予定を読み、その時間帯を予約スケジュール（予約ページ）の受付時間に反映するブックマークレットです。

**登録ページ: https://yugo-yamamoto.github.io/gcal-appointment-sync/**

## ファイル
- `gsync.js` — 本体。Google カレンダーのページの中で動き、`window.GSync` に関数を出す。`GSync.ui()` で操作パネル
- `bookmarklet/build.py` — `gsync.js` をブックマークレットにして `index.html`（登録ページ）と `bookmarklet/gsync.bookmarklet.txt` を作る（`uv run bookmarklet/build.py`）
- `index.html` — 登録ページ（GitHub Pages の入口。build.py が作る）

## 使っている非公式エンドポイント

Google Calendar API（公式）には予約スケジュールを扱う窓口がないため、カレンダーの Web 画面が内部で使っている通信を、画面の操作を記録して調べて使っています（2026-12 時点）。どちらも `https://calendar.google.com/calendar/u/<N>/` の下にあり、今開いているページの `u/<N>` をそのまま使います。

| エンドポイント | 使い道 | gsync.js の関数 |
|---|---|---|
| `POST sync.sync`（操作なし） | 予約スケジュールの一覧・今の受付時間・予約ページ URL を読む | `getSchedule` / `listSchedules` |
| `POST sync.sync`（作成） | 予約スケジュールを作る | `createSchedule` |
| `POST sync.sync`（編集） | 予約スケジュールの受付時間を書き換える | `editAvail` |
| `POST sync.sync`（削除） | 予約スケジュールを消す | `deleteSchedule` |
| `POST sync.sync`（予定の変更） | 予定を「予定あり」⇄「予定なし（空き）」に変える | `setFree` |
| `POST sync.prefetcheventrange` | 期間内の予定の一覧を読む | `listEvents` |

### 共通の送り方
- 認証は Cookie（ログイン中のページから `fetch(..., {credentials: 'include'})`）。OAuth やトークンは使わない。
- 本文は `application/x-www-form-urlencoded` で、`f.req`（JSON）・`secid`・`hl=ja`・`cwuik=10`。
- ヘッダは `X-Is-Xhr-Request: 1` と `X-If-No-Redirect: 1`。
- `secid` はページの HTML の中の `"<secid>",null,"prod-…web"` の形から、クライアントのバージョン（`calendar.web_…`）は `<meta name="build-label">` から読む（`pageParams`）。
- 応答は先頭に `)]}'` が付いた JSON。最初の `[` から後ろを `JSON.parse` する。

### sync.sync
```
f.req = [[クライアント情報, 同期トークン, null, null, [[通し番号, null, 操作]], null, null, [], null,
          [[61,185,null,[1]]], null, null, null, [null,1,1,1,1,null,0,1]], 20000]
```
- **同期トークンは `""`（空）で通る。** 画面は前回の応答のトークンを送っているが、空でも作成・編集・削除が反映される。
- 通し番号は任意の整数（gsync.js は 900〜9000 の乱数）。
- 操作を `null` にして送ると何も変わらず、応答に**予約スケジュールの本体がすべて**入る。本体は
  `["タイトル", ID, null, "説明", "タイムゾーン", null, [受付時間], null, [長さなどの設定], "アカウント", …, "appointments/schedules/…", …]`。
- 操作は `[[null×N, 本体], "アカウントのメール"]` の形で、N で種類が決まる。

| 操作 | N | 本体 |
|---|---|---|
| 予定の変更 | 1 | `[予定ID, null, null, [[null×15, [変更前, 変更後]]], 0]`（空き状況：`[0,1]` で予定あり→空き、`[1,0]` で逆） |
| 予約スケジュールの作成 | 13 | `[ID, 項目, 0]`（ID はクライアントが作る 26 文字の `0-9a-v`。項目は画面の既定値を記録したもの＝60 分枠・60 日前〜4 時間前まで受付） |
| 予約スケジュールの編集 | 14 | `[ID, [[null, null, null, [[null, 変更前の受付時間], [null, 変更後の受付時間]]]]]`（変更前は今の値を保存されている並び順のまま渡す） |
| 予約スケジュールの削除 | 15 | `[ID]` |

受付時間の形：`[[ [[年,月,日], [[[開始],[終了]], …]], … ]]`。時刻は `[時]` または `[時,分]`（例 `[[12],[13,30]]` は 12:00〜13:30）。

トークンなしの編集・削除・予定の変更では、応答に ID が入らない。gsync.js は送ったあとに読み直して、意図どおりになったかを確かめている。

### sync.prefetcheventrange
```
f.req = [[[カレンダーID…], [null, null, 開始日, 終了日], クライアント情報, [null,1,1,1,1,null,0,1]]]
```
- カレンダー ID は自分のカレンダーならアカウントのメール。
- 日付は 1970-01-01 からの日数（終了日は含まない）。
- 応答の `[0][2][1]` がカレンダーごとの `[カレンダーID, [予定…], …]`。予定は配列で、使っている位置は次のとおり。

| 位置 | 中身 |
|---|---|
| `[0]` | 予定 ID |
| `[5]` | タイトル |
| `[12]` | 繰り返しの規則（あれば繰り返しの予定。gsync.js は対象外にする） |
| `[15]` | 空き状況（`1`＝予定なし（空き）、`null`＝予定あり） |
| `[35]` / `[36]` | 開始・終了 `[null, [ミリ秒], "タイムゾーン"]`（終日の予定は先頭が null でない `[ミリ秒]` の形。gsync.js は対象外にする） |

## 注意
Google の公開されていない API（カレンダーの画面が内部で使っている通信）を使っています。Google の更新で予告なく動かなくなることがあります。予約スケジュールの受付時間は、対象の予定に合わせて上書きされます。
