# /// script
# dependencies = []
# ///
"""gsync.js を 1 行のブックマークレットに変換する。

出力:
  bookmarklet/gsync.bookmarklet.txt   ブックマークの URL 欄に貼る文字列
  index.html                          ブックマークバーにドラッグして登録するページ（GitHub Pages の入口）

使い方: uv run tools/gsync-js/bookmarklet/build.py
"""
import html
import pathlib
import re
import urllib.parse

here = pathlib.Path(__file__).resolve().parent
root = here.parent
src = (root / "gsync.js").read_text(encoding="utf-8")

# ブロックコメントと、行頭の // コメントを外す（改行は残すので、行末のコメントもそのまま安全）
body = re.sub(r"/\*.*?\*/", "", src, flags=re.S)
body = "\n".join(l for l in body.splitlines() if l.strip() and not l.strip().startswith("//"))
code = body + "\nwindow.GSync.ui();"
url = "javascript:" + urllib.parse.quote(f"(()=>{{{code}\n}})();void 0", safe="(){}[];,:=!'*-_.~/?&+$@")

(here / "gsync.bookmarklet.txt").write_text(url, encoding="utf-8")
(root / "index.html").write_text(f"""<!DOCTYPE html>
<html lang="ja"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>予約枠同期 — Google カレンダーの予約スケジュールを予定から作るブックマークレット</title>
<style>body{{font-family:"游ゴシック","Yu Gothic","メイリオ",Meiryo,sans-serif;margin:2em auto;max-width:760px;padding:0 1em;line-height:1.8;color:#222}}
a.bm{{display:inline-block;padding:.5em 1.2em;background:#1a73e8;color:#fff;border-radius:6px;text-decoration:none;font-weight:bold}}
.note{{background:#fff8e1;border-left:4px solid #f9a825;padding:.6em 1em}}</style></head>
<body>
<h1>予約枠同期</h1>
<p>Google カレンダーに入れた「面談予約枠」などの<strong>予定</strong>を読み、その時間帯を<strong>予約スケジュール</strong>（予約ページ）の受付時間に反映するブックマークレットです。予約スケジュールの時間を画面で 1 つずつ直す手間をなくします。</p>

<h2>登録</h2>
<p>下のボタンをブックマークバーにドラッグしてください。</p>
<p><a class="bm" href="{html.escape(url, quote=True)}">予約枠同期</a></p>

<h2>使い方</h2>
<ol>
<li>Google カレンダーで、予約スケジュールを 1 つ作っておく（反映先）</li>
<li>予約を受けたい時間に、同じ名前の予定（初期値「面談予約枠」）を入れる</li>
<li>Google カレンダーを開いた状態でブックマーク「予約枠同期」を押す → 右下にパネルが出る</li>
<li>予定名と、反映先の予約スケジュールを選ぶ（次回からは保存されている）</li>
<li>「確認（変更しない）」で差分を見る → 「反映する」</li>
</ol>
<p>「反映する」では次のことを行います。</p>
<ul>
<li>「予定あり」になっている対象の予定を「予定なし（空き）」に変える（予約スケジュールは「予定あり」の時間を受け付けないため）</li>
<li>続いている予定を 1 つの時間帯にまとめ、予約スケジュールの受付時間をそのとおりに書き換える</li>
<li>書き換えたあとに読み直し、60 分ずつに区切った枠が予定と一致するか確かめる</li>
</ul>

<h2>注意</h2>
<div class="note">
<ul>
<li>Google の公開されていない API（カレンダーの画面が内部で使っている通信）を使っています。Google の更新で予告なく動かなくなることがあります。</li>
<li>処理はすべてブラウザの中で行い、Google 以外には何も送りません。今ログインしている Google アカウントをそのまま使います。</li>
<li>予約スケジュールの受付時間は、対象の予定に合わせて<strong>上書き</strong>されます。最初は「確認（変更しない）」で差分を見てから使ってください。</li>
<li>予約の長さなどの設定は、作成済みの予約スケジュールのまま変わりません（予定は 60 分単位を想定しています）。</li>
</ul>
</div>

<p>ソース: <a href="gsync.js">gsync.js</a>（ブックマークレットのサイズ {len(url):,} 文字）</p>
</body></html>
""", encoding="utf-8")
print(f"OK: {len(url):,} 文字 → {here / 'gsync.bookmarklet.txt'} / {root / 'index.html'}")
