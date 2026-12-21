/*
 * gsync.js — Google カレンダーの予約スケジュールを、カレンダー画面の非公開 API で操作する（ブラウザ内で完結）
 *
 * 指定した名前の予定（例「面談予約枠」）を読み、その時間帯を予約スケジュールの時間帯に反映する。
 * Google カレンダーのページ（今ログインしているアカウント）の中で、ブックマークレットとして動かす。
 * Google の非公開 API を使うため、Google の更新で予告なく動かなくなることがある。
 * 認証は Cookie。同期トークンは送らない（"" で通ることを 2026-12-09〜10 に確認）。
 *
 * 使い方（コンソール）:
 *   await GSync.getSchedule(ID)                       予約スケジュール本体（タイトル・時間帯）
 *   await GSync.listEvents('面談予約枠', '2026-12-10', '2027-03-01')
 *   await GSync.createSchedule('TEST… 削除予定', ['2027-01-20 12:00-13:00'])
 *   await GSync.editAvail(ID, ['2027-01-20 12:00-14:00'])   変更前は自動で今の値を読む
 *   await GSync.deleteSchedule(ID)
 *   await GSync.setFree(eventId, true)                予定を「予定なし（空き）」に
 *   await GSync.syncFromEvents({title, scheduleId, dryRun})   予定 → 予約スケジュールに反映
 *   GSync.ui()                                        画面右下に操作パネルを出す
 */
(() => {
  'use strict';
  const DEFAULTS = { title: '面談予約枠' };
  // 今開いているカレンダーの u/N をそのまま使う
  const base = () => (location.pathname.match(/^\/calendar\/u\/\d+\//) || ['/calendar/u/0/'])[0];

  // 2026-12-09 に画面から作成したときに記録した、予約スケジュール本体の項目（タイトルと時間帯は差し替える）
  const FIELDS_TEMPLATE = [[[null, 'TITLE']], [null, [null, '']], [null, null, [null, 'Asia/Tokyo']],
    [null, null, null, [null, [null, [[]]]]],
    [null, null, null, null, [null, [[60], [[null, null, 60], [null, 4]], null, null, null, null, [[[86400]]], null, null, null, null, 1, 1, 1]]],
    [null, null, null, null, null, null, [null, 1]], [null, null, null, null, null, [null, []]],
    [null, null, null, null, null, null, null, []], [null, null, null, null, null, null, null, null, null, [null, '']],
    [null, null, null, null, null, null, null, null, null, null, []]];
  // 画面が送っていたクライアント情報。[2] バージョン と [10] サーバー名 は HTML から読んで差し替える
  const HEAD_TEMPLATE = [null, 3, 'VERSION', null, null, null, null, 1035395320, null, 'WEB', 'prod-00-us.web', 1,
    null, null, null, 0, null, '2026f', 1, 1, null, 1, 1, null, 1, 1, 1];

  let logFn = (...a) => console.log('[gsync]', ...a);
  const log = (...a) => logFn(...a);
  const fail = (msg) => { log('ERROR: ' + msg); const e = new Error(msg); e.logged = true; throw e; };
  const clone = (x) => JSON.parse(JSON.stringify(x));

  // ---------- ページ ----------
  // 今ログインしているアカウントのメール（右上のアカウントボタンの aria-label から読む）。予定一覧・送信でカレンダー ID として使う
  function me() {
    const a = document.querySelector('a[aria-label*="@"][href*="accounts.google.com"], a[aria-label*="Google アカウント"], a[aria-label*="Google Account"]');
    const m = a && a.getAttribute('aria-label').match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/);
    if (!m) fail('ログインしているアカウントのメールが画面から読めない');
    return m[0];
  }
  function pageParams() {
    const h = document.documentElement.outerHTML;
    const v = (document.querySelector('meta[name="build-label"]') || {}).content || null;
    const m = h.match(/"([A-Za-z0-9_:-]{20,60})",null,"(prod-[^"]+\.web)"/);
    if (!(v && m)) fail('HTML から secid / バージョンが読めない（Google の画面が変わった可能性。CDP で記録し直す）');
    return { version: v, secid: m[1], server: m[2] };
  }
  function head(p) { const h = clone(HEAD_TEMPLATE); h[2] = p.version; h[10] = p.server; return h; }

  async function post(endpoint, fr, p) {
    const body = new URLSearchParams({ 'f.req': JSON.stringify(fr), cwuik: '10', hl: 'ja', secid: p.secid });
    const r = await fetch(base() + endpoint, {
      method: 'POST', credentials: 'include', body,
      headers: { 'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Is-Xhr-Request': '1', 'X-If-No-Redirect': '1' },
    });
    const text = await r.text();
    if (r.status !== 200) fail(endpoint + ' HTTP ' + r.status + ' ' + text.slice(0, 200));
    const i = text.indexOf('[');
    if (i < 0) fail(endpoint + ' 応答が JSON でない: ' + text.slice(0, 200));
    return { text, json: JSON.parse(text.slice(i)) };
  }

  // sync.sync に操作を 1 つ送る（操作なし＝今の状態を読むだけ）
  async function send(payload) {
    const p = pageParams();
    const ops = payload ? [[900 + Math.floor(Math.random() * 8100), null, payload]] : null;
    const fr = [[head(p), '', null, null, ops, null, null, [], null, [[61, 185, null, [1]]], null, null, null, [null, 1, 1, 1, 1, null, 0, 1]], 20000];
    return post('sync.sync', fr, p);
  }

  // ---------- 時間帯 ----------
  const pad = (n) => String(n).padStart(2, '0');
  const tm = (h, mi) => (mi ? [h, mi] : [h]);
  const hm = (t) => pad(t[0]) + ':' + pad(t[1] || 0);
  // ['2026-12-16 18:00-19:00', ...] → [[[2026,12,16], [[[18],[19]], ...]], ...]（日付順・時刻順）
  function slotsToDays(slots) {
    const days = new Map();
    for (const s of slots) {
      const m = String(s).trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2}) (\d{1,2}):(\d{2})-(\d{1,2}):(\d{2})$/);
      if (!m) fail('SLOT の形が違う: ' + s + '（例 2026-12-16 18:00-19:00）');
      const [y, mo, d, h1, m1, h2, m2] = m.slice(1).map(Number);
      const k = y * 10000 + mo * 100 + d;
      if (!days.has(k)) days.set(k, { date: [y, mo, d], rs: [] });
      days.get(k).rs.push([h1 * 60 + m1, h2 * 60 + m2]);
    }
    return [...days.keys()].sort((a, b) => a - b).map((k) => {
      const { date, rs } = days.get(k);
      rs.sort((a, b) => a[0] - b[0]);
      return [date, rs.map(([a, b]) => [tm(Math.floor(a / 60), a % 60), tm(Math.floor(b / 60), b % 60)])];
    });
  }
  // [[[y,m,d], ranges], ...] → ['2026-12-16 18:00-19:00', ...]
  function daysToSlots(days) {
    const out = [];
    for (const [[y, mo, d], rs] of days || []) for (const [a, b] of rs) out.push(`${y}-${pad(mo)}-${pad(d)} ${hm(a)}-${hm(b)}`);
    return out;
  }
  // 時間帯を 60 分ずつに区切る（照合用）
  function hourly(slots) {
    const out = [];
    for (const s of slots) {
      const m = s.match(/^(\S+) (\d\d):(\d\d)-(\d\d):(\d\d)$/);
      for (let t = +m[2] * 60 + +m[3]; t + 60 <= +m[4] * 60 + +m[5]; t += 60) out.push(`${m[1]} ${pad(t / 60 | 0)}:${pad(t % 60)}`);
    }
    return out.sort();
  }
  // 重なり・隣接する時間帯をまとめる
  function mergeSlots(slots) {
    const byDay = new Map();
    for (const s of slots) {
      const m = s.match(/^(\S+) (\d\d):(\d\d)-(\d\d):(\d\d)$/);
      if (!byDay.has(m[1])) byDay.set(m[1], []);
      byDay.get(m[1]).push([+m[2] * 60 + +m[3], +m[4] * 60 + +m[5]]);
    }
    const out = [];
    for (const day of [...byDay.keys()].sort()) {
      const rs = byDay.get(day).sort((a, b) => a[0] - b[0]);
      const merged = [];
      for (const r of rs) {
        const last = merged[merged.length - 1];
        if (last && r[0] <= last[1]) last[1] = Math.max(last[1], r[1]); else merged.push([...r]);
      }
      for (const [a, b] of merged) out.push(`${day} ${pad(a / 60 | 0)}:${pad(a % 60)}-${pad(b / 60 | 0)}:${pad(b % 60)}`);
    }
    return out;
  }
  const sameList = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

  function newId() {
    const c = '0123456789abcdefghijklmnopqrstuv';
    let s = '';
    for (let i = 0; i < 26; i++) s += c[Math.floor(Math.random() * 32)];
    return s;
  }

  // ---------- 予約スケジュール ----------
  function findNode(x, pred) {
    if (!Array.isArray(x)) return null;
    if (pred(x)) return x;
    for (const y of x) { const r = findNode(y, pred); if (r) return r; }
    return null;
  }
  // 予約スケジュール本体の形：["タイトル", 26 文字の ID, null, "説明", "タイムゾーン", null, [時間帯], …]
  const isSchedule = (a) => typeof a[0] === 'string' && typeof a[1] === 'string' && /^[0-9a-v]{26}$/.test(a[1])
    && typeof a[4] === 'string' && a[4].includes('/') && Array.isArray(a[6]);
  function toSchedule(n) {
    const days = (n[6] && n[6][0]) || [];
    const url = n.find((v) => typeof v === 'string' && v.startsWith('appointments/schedules/'));
    return { id: n[1], title: n[0], raw: n[6], days, slots: daysToSlots(days), bookingUrl: url ? 'https://calendar.google.com/calendar/' + url : null };
  }
  // 操作なしの sync.sync の応答から、予約スケジュール本体を探す。なければ null
  async function getSchedule(id) {
    const { json } = await send(null);
    const n = findNode(json, (a) => a[1] === id && isSchedule(a));
    return n ? toSchedule(n) : null;
  }
  // 今ログインしているアカウントの予約スケジュールをすべて（同じ ID は 1 つにまとめる）
  async function listSchedules() {
    const { json } = await send(null);
    const found = new Map();
    const walk = (x) => {
      if (!Array.isArray(x)) return;
      if (isSchedule(x)) { if (!found.has(x[1])) found.set(x[1], toSchedule(x)); return; }
      x.forEach(walk);
    };
    walk(json);
    return [...found.values()].sort((a, b) => a.title.localeCompare(b.title, 'ja'));
  }

  async function createSchedule(title, slots) {
    const id = newId();
    const f = clone(FIELDS_TEMPLATE);
    f[0][0][1] = title;
    f[3][3][1][1] = [slotsToDays(slots)];
    await send([[...Array(13).fill(null), [id, f, 0]], me()]);
    const s = await getSchedule(id);
    if (!s || !sameList(s.slots, mergeSlots(slots))) fail('作成後の確認で一致しない: ' + JSON.stringify(s && s.slots));
    log(`作成 OK: 「${title}」 ${id}（${s.slots.length} 時間帯）`);
    return s;
  }

  // 時間帯を差し替える。変更前は今の値（保存されている並び順のまま）を自動で使う
  async function editAvail(id, newSlots) {
    const cur = await getSchedule(id);
    if (!cur) fail('予約スケジュールが見つからない: ' + id);
    const want = mergeSlots(newSlots);
    await send([[...Array(14).fill(null), [id, [[null, null, null, [[null, cur.raw], [null, [slotsToDays(want)]]]]]]], me()]);
    const after = await getSchedule(id);
    if (!after || !sameList(after.slots, want)) fail('編集後の確認で一致しない: ' + JSON.stringify(after && after.slots));
    log(`編集 OK: 「${after.title}」 ${cur.slots.length} → ${after.slots.length} 時間帯`);
    return after;
  }

  async function deleteSchedule(id) {
    await send([[...Array(15).fill(null), [id]], me()]);
    if (await getSchedule(id)) fail('削除後もまだ残っている: ' + id);
    log('削除 OK: ' + id);
  }

  // ---------- 予定 ----------
  const DAY = 86400000, JST = 9 * 3600000;
  const dayNum = (ymd) => Math.floor(Date.parse(ymd + 'T00:00:00Z') / DAY); // 1970-01-01 からの日数
  const jst = (ms) => { const d = new Date(ms + JST); return { date: d.toISOString().slice(0, 10), time: d.toISOString().slice(11, 16) }; };
  const todayJst = () => jst(Date.now()).date;
  const addDays = (ymd, n) => new Date(Date.parse(ymd + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);

  // 自分のカレンダーの予定のうち、タイトルが完全一致するもの（from 以上 to 未満の日付、JST）
  async function listEvents(title, from, to) {
    const p = pageParams();
    const acct = me();
    const fr = [[[acct], [null, null, dayNum(from), dayNum(to)], head(p), [null, 1, 1, 1, 1, null, 0, 1]]];
    const { json } = await post('sync.prefetcheventrange', fr, p);
    const cal = ((json[0] && json[0][2] && json[0][2][1]) || []).find((c) => c[0] === acct);
    if (!cal) fail('予定一覧の応答に ' + acct + ' がない（形式が変わった可能性）');
    const out = [];
    for (const e of cal[1] || []) {
      if (e[5] !== title) continue;
      const s = e[35], en = e[36];
      if (!(s && s[0] === null && en && en[0] === null)) { log(`終日の予定は対象外: ${e[0]}`); continue; }
      if (e[12]) { log(`繰り返しの予定は対象外: ${e[0]}`); continue; }
      const a = jst(s[1][0]), b = jst(en[1][0]);
      if (a.date !== b.date) { log(`日をまたぐ予定は対象外: ${e[0]}`); continue; }
      if (a.date < from || a.date >= to) continue;
      out.push({ id: e[0], title: e[5], date: a.date, start: a.time, end: b.time, free: e[15] === 1, slot: `${a.date} ${a.time}-${b.time}` });
    }
    return out.sort((x, y) => (x.slot < y.slot ? -1 : 1));
  }

  // 予定の空き状況を変える（free=true で「予定なし」）。応答に ID は入らないので、呼び出し側で読み直して確かめる
  async function setFree(eventId, free = true) {
    const chg = free ? [0, 1] : [1, 0];
    await send([[null, [eventId, null, null, [[...Array(15).fill(null), chg]], 0]], me()]);
  }

  // ---------- 予定 → 予約スケジュール ----------
  async function syncFromEvents(opt = {}) {
    const title = opt.title || DEFAULTS.title;
    const scheduleId = opt.scheduleId;
    if (!scheduleId) fail('予約スケジュール ID を指定してください');
    const cur = await getSchedule(scheduleId);
    if (!cur) fail('予約スケジュールが見つからない: ' + scheduleId);
    // 期間：今日（または今の時間帯の最初の日）〜 90 日後（または今の時間帯の最後の日の翌日）
    const curDates = cur.slots.map((s) => s.slice(0, 10)).sort();
    let from = opt.from || todayJst();
    let to = opt.to || addDays(todayJst(), 90);
    if (!opt.from && curDates.length && curDates[0] < from) from = curDates[0];
    if (!opt.to && curDates.length && curDates[curDates.length - 1] >= to) to = addDays(curDates[curDates.length - 1], 1);
    log(`予約スケジュール「${cur.title}」 今 ${cur.slots.length} 時間帯`);
    const evs = await listEvents(title, from, to);
    const busy = evs.filter((e) => !e.free);
    const want = mergeSlots(evs.map((e) => e.slot));
    const curSet = new Set(cur.slots), wantSet = new Set(want);
    const add = want.filter((s) => !curSet.has(s)), del = cur.slots.filter((s) => !wantSet.has(s));
    log(`「${title}」 ${evs.length} 件（${from}〜${addDays(to, -1)}）、うち予定あり ${busy.length} 件 → 時間帯 ${want.length} 個`);
    // 時間帯は続いた予定をまとめた数なので、60 分枠に区切った数で予定と照合した結果も出す
    const hCur = hourly(cur.slots), hEv = hourly(evs.map((e) => e.slot));
    const sCur = new Set(hCur), sEv = new Set(hEv);
    const lack = hEv.filter((s) => !sCur.has(s)).length, extra = hCur.filter((s) => !sEv.has(s)).length;
    log(lack || extra || hCur.length !== hEv.length
      ? `60 分枠: 予約スケジュール ${hCur.length} 個 / 「${title}」 ${hEv.length} 件（不足 ${lack}・余分 ${extra}）`
      : `60 分枠: 予約スケジュール ${hCur.length} 個 = 「${title}」 ${hEv.length} 件（一致）`);
    add.forEach((s) => log('  追加 ' + s));
    del.forEach((s) => log('  削除 ' + s));
    busy.forEach((e) => log('  空きにする予定 ' + e.slot));
    const result = { from, to, events: evs, busy, current: cur.slots, want, add, del };
    if (opt.dryRun) { log(add.length || del.length || busy.length ? '（確認のみ。まだ変えていない）' : '変更なし（すでに一致）'); return result; }

    if (busy.length) {
      for (const e of busy) await setFree(e.id, true);
      const again = await listEvents(title, from, to);
      const still = again.filter((e) => !e.free);
      if (still.length) fail('空きにできなかった予定: ' + still.map((e) => e.slot).join(', '));
      log(`空きにした: ${busy.length} 件`);
    }
    let after = cur;
    if (add.length || del.length) after = await editAvail(scheduleId, want);
    // 60 分ずつに区切って、予定と完全一致（不足・余分・重複なし）を確かめる
    const h1 = hourly(after.slots), h2 = hourly(evs.map((e) => e.slot));
    if (JSON.stringify(h1) !== JSON.stringify(h2)) fail('60 分枠が予定と一致しない: 予約 ' + h1.length + ' / 予定 ' + h2.length);
    log(`完全一致: 60 分枠 ${h1.length} 個 = 「${title}」 ${evs.length} 件`);
    return Object.assign(result, { after: after.slots });
  }

  // ---------- 操作パネル ----------
  function ui() {
    const old = document.getElementById('gsync-panel');
    if (old) old.remove();
    const el = (tag, props = {}, kids = []) => {
      const e = document.createElement(tag);
      for (const [k, v] of Object.entries(props)) if (k === 'style') Object.assign(e.style, v); else e[k] = v;
      for (const c of kids) e.append(c);
      return e;
    };
    const font = '"游ゴシック","Yu Gothic","メイリオ",Meiryo,sans-serif';
    const saved = JSON.parse(localStorage.getItem('gsync-settings') || '{}');
    const inTitle = el('input', { value: saved.title || DEFAULTS.title, style: { width: '100%' } });
    // 予約スケジュールはタイトルの一覧から選ぶ（値は ID）
    const inId = el('select', { style: { width: '100%' } }, [el('option', { value: '', textContent: '（読み込み中…）' })]);
    const loadSchedules = async () => {
      const keep = inId.value || saved.scheduleId;
      const list = await listSchedules();
      inId.replaceChildren(...list.map((s) => {
        const ds = s.slots.map((x) => x.slice(5, 10).replace('-', '/'));
        const span = ds.length ? `${ds[0]}〜${ds[ds.length - 1]}・${s.slots.length} 時間帯` : '時間帯なし';
        return el('option', { value: s.id, textContent: `${s.title}（${span}）` });
      }));
      if (!list.length) { inId.append(el('option', { value: '', textContent: '（予約スケジュールがない）' })); log('ERROR: 予約スケジュールが 1 つもない'); return; }
      inId.value = list.some((s) => s.id === keep) ? keep : list[0].id;
      log(`予約スケジュール ${list.length} 個を読み込み → 「${list.find((s) => s.id === inId.value).title}」`);
    };
    const logBox = el('div', { style: { height: '220px', overflow: 'auto', background: '#f6f6f6', border: '1px solid #ccc', padding: '4px', whiteSpace: 'pre-wrap', fontSize: '12px', fontFamily: 'Consolas,' + font } });
    const lines = [];
    logFn = (...a) => {
      const line = new Date().toTimeString().slice(0, 8) + ' ' + a.join(' ');
      lines.push(line); console.log('[gsync]', ...a);
      logBox.append(el('div', { textContent: line, style: { color: line.includes('ERROR') ? '#c00' : '#222' } }));
      logBox.scrollTop = logBox.scrollHeight;
    };
    const btn = (label, fn) => el('button', { textContent: label, onclick: fn, style: { margin: '4px 4px 4px 0', padding: '4px 10px', cursor: 'pointer', fontFamily: font } });
    let busy = false;
    const run = (fn) => async () => {
      if (busy) return;
      if (fn !== loadSchedules && !inId.value) { log('ERROR: 予約スケジュールを選んでください'); return; }
      busy = true;
      if (inId.value) localStorage.setItem('gsync-settings', JSON.stringify({ title: inTitle.value.trim(), scheduleId: inId.value.trim() }));
      try { await fn(); } catch (e) { if (!e.logged) log('ERROR: ' + e.message); } finally { busy = false; }
    };
    const opts = () => ({ title: inTitle.value.trim(), scheduleId: inId.value.trim() });
    const panel = el('div', {
      id: 'gsync-panel',
      style: { position: 'fixed', right: '16px', bottom: '16px', width: '440px', zIndex: 99999, background: '#fff', border: '1px solid #888', borderRadius: '8px', boxShadow: '0 4px 16px rgba(0,0,0,.25)', padding: '10px', fontFamily: font, fontSize: '13px', color: '#222' },
    }, [
      el('div', { textContent: '予約スケジュール同期（gsync.js）', style: { fontWeight: 'bold', marginBottom: '6px' } }),
      el('div', { textContent: '予定名（完全一致）' }), inTitle,
      el('div', { style: { marginTop: '4px' } }, ['予約スケジュール ', btn('一覧を読み直す', run(loadSchedules))]), inId,
      el('div', {}, [
        btn('確認（変更しない）', run(() => syncFromEvents({ ...opts(), dryRun: true }))),
        btn('反映する', run(async () => {
          const r = await syncFromEvents({ ...opts(), dryRun: true });
          if (!(r.add.length || r.del.length || r.busy.length)) return;
          if (!confirm(`予約スケジュールに反映します。\n追加 ${r.add.length}・削除 ${r.del.length}・空きにする予定 ${r.busy.length}\nよろしいですか？`)) { log('取りやめ'); return; }
          await syncFromEvents(opts());
        })),
        btn('予約ページ URL', run(async () => { const s = await getSchedule(opts().scheduleId); log(s ? `「${s.title}」 ${s.bookingUrl}` : 'ERROR: 見つからない'); })),
      ]),
      logBox,
      el('div', {}, [
        btn('ログをコピー', async () => { await navigator.clipboard.writeText(lines.join('\n')); log('（ログをコピーしました）'); }),
        btn('ログを消す', () => { lines.length = 0; logBox.replaceChildren(); }),
        btn('閉じる', () => panel.remove()),
      ]),
    ]);
    document.body.append(panel);
    log('準備 OK: ' + me());
    run(loadSchedules)();
  }

  window.GSync = { me, DEFAULTS, pageParams, send, getSchedule, listSchedules, createSchedule, editAvail, deleteSchedule, listEvents, setFree, syncFromEvents, slotsToDays, daysToSlots, mergeSlots, hourly, ui };
})();
