/**
 * Submit.gs — 宿題チェック（homework-scan）の記録から、開いた児童の分だけを返す（LbSubmit）
 *
 * 台帳 app_sheets に「homework」の行がある時だけ動く（無ければ、何も差し込まず、何も読まない）。
 *   アプリ homework ／ 単元 空（または学級 3-1）／ スプレッドシート 宿題チェックの URL
 * 宿題チェックのシートは読むだけ。書かない。児童には本人の分だけを返す（ほかの児童の状態・人数・順位は返さない）。
 * 列の約束は homework-scan の links.json `_sheets`（列は右に足すだけ）。
 *
 * 出すもの
 *   毎日の宿題    … 学級の半分以上にチェックが付いた日の分だけ（朝、チェックの前に全員が「まだ」になるのを防ぐ）
 *   一回の提出物  … 裏方へ回していない物。出した物も返す（画面では薄く残る）
 *   どちらも〆切から7日を過ぎたら出さない。休み・免除・対象外・チェックできなかった日・転入の前は出さない
 * 速さ：学級1つ分を読んで一時保存に置き、全員がそれを使う。古くなったら1人だけが読み直し、ほかの人は前の内容を見る
 */
var LbSubmit = (function () {
  var APP = 'homework', KEEP = 7, FRESH = 90, TTL = 900, TAIL = 1500, SLOTS = 9, VER = 1;

  function on() { try { return LbStores.ofApp(APP).length > 0; } catch (e) { return false; } }

  /** シートの日付（日付型・'2026-12-18'・'2026/12/18'）を 'YYYY-MM-DD' に。読めなければ '' */
  function day(v) {
    var s = LbSheets.ymd(v), m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(s);
    return m ? m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2) : '';
  }
  function gap(a, b) { return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 864e5); }
  function minus(d, n) { return new Date(Date.parse(d + 'T00:00:00Z') - n * 864e5).toISOString().slice(0, 10); }
  function int(v) { var n = Number(String(v == null ? '' : v).trim()); return n > 0 && n === Math.floor(n) ? n : 0; }
  function nos(v) { return String(v == null ? '' : v).split(/[^0-9]+/).map(Number).filter(Boolean); }
  function rows(ss, name, cols, tail) {
    var sh = ss.getSheetByName(name), n = sh ? sh.getLastRow() : 0;
    if (n < 2) return [];
    var from = tail ? Math.max(2, n - tail + 1) : 2;
    return sh.getRange(from, 1, n - from + 1, cols).getValues();
  }

  /** 学級1つ分を読む（1回）。t＝きょう */
  function read(ss, t) {
    var fy = (Number(t.slice(5, 7)) < 4 ? Number(t.slice(0, 4)) - 1 : Number(t.slice(0, 4))) + '-04-01', lo = minus(t, KEEP);
    if (lo < fy) lo = fy;
    var inWeek = function (d) { return d && d >= lo && d <= t; };
    var kids = [], byDay = {}, skip = {}, marks = {}, absent = {}, exempt = [];
    rows(ss, '名簿', 5).forEach(function (r) { if (int(r[3])) kids.push([String(r[0] || '').trim().toLowerCase(), String(int(r[1])) + '-' + String(r[2]).trim(), int(r[3])]); });
    rows(ss, '日の品目', 3).forEach(function (r) { var d = day(r[0]), s = int(r[1]), n = String(r[2] || '').trim(); if (inWeek(d) && s && s <= SLOTS && n) (byDay[d] = byDay[d] || []).push([s, n]); });
    rows(ss, '未チェック', 1).forEach(function (r) { var d = day(r[0]); if (d) skip[d] = 1; });
    if (Object.keys(byDay).length) {
      rows(ss, '記録', 2 + SLOTS, TAIL).forEach(function (r) { var d = day(r[0]), n = int(r[1]); if (inWeek(d) && n) for (var s = 1; s <= SLOTS; s++) { var m = /[○休忘△消]/.exec(String(r[1 + s] || '')); if (m) marks[d + ':' + s + ':' + n] = m[0]; } });
      rows(ss, '欠席', 2).forEach(function (r) { var d = day(r[0]); if (inWeek(d)) absent[d + ':' + int(r[1])] = 1; });
      rows(ss, '免除', 4).forEach(function (r) { var n = int(r[2]); if (n) exempt.push([day(r[0]), day(r[1]), n, int(r[3])]); });
    }
    var home = [];
    Object.keys(byDay).sort().forEach(function (d) {
      if (skip[d]) return;
      byDay[d].sort(function (a, b) { return a[0] - b[0]; }).forEach(function (it) {
        var ok = [], na = [], seen = 0;
        kids.forEach(function (k) {
          var n = k[2], m = marks[d + ':' + it[0] + ':' + n] || (absent[d + ':' + n] ? '休' : '');
          if (m && m !== '消') seen++;
          if (exempt.some(function (x) { return x[2] === n && (!x[3] || x[3] === it[0]) && (!x[0] || d >= x[0]) && (!x[1] || d <= x[1]); })) na.push(n);
          else if (m === '○') ok.push(n);
          else if (m === '休') na.push(n);
        });
        if (kids.length && seen * 2 >= kids.length) home.push({ d: d, n: it[1], ok: ok, na: na });
      });
    });
    var forms = rows(ss, '一回の提出物', 9).filter(function (r) { var made = day(r[4]); return r[0] && !day(r[5]) && made >= fy && made <= t; }).map(function (r) {
      return { n: String(r[1] || ''), d: day(r[2]), m: day(r[4]), ok: nos(r[7]), na: nos(r[8]) };
    }).filter(function (f) { return f.n && (!f.d || gap(f.d, t) <= KEEP); });
    return { kids: kids, home: home, forms: forms };
  }

  function snapshot(id, t) {
    var c = CacheService.getScriptCache(), key = 'lbhw' + VER + ':' + id.slice(-24) + ':' + t, now = Date.now(), old = null;
    try { old = JSON.parse(c.get(key) || 'null'); } catch (e) {}
    if (old && now - old.at < FRESH * 1000) return old.v;
    if (old) {   // 古い：誰かが読み直している間は前の内容で返す
      try { if (c.get(key + ':busy')) return old.v; c.put(key + ':busy', '1', 20); } catch (e) {}
    }
    try {
      var v = read(SpreadsheetApp.openById(id), t);
      try { c.put(key, JSON.stringify({ at: now, v: v }), TTL); } catch (e) { /* 控えられなくても動く */ }
      return v;
    } catch (e) { if (old) return old.v; throw e; }
  }

  /** 1人分。[{ n:名前, k:'h'宿題|'f'提出物, d:〆切（''＝決まりなし）, left:残りの日数, ok:出したか, c:宿題の日の数 }] 箱の並びの順 */
  function mine(v, no, t, moveIn) {
    var out = [], at = {};
    v.home.forEach(function (h) {   // 日付の古い順
      if ((moveIn && h.d < moveIn) || h.na.indexOf(no) >= 0) return;
      var done = h.ok.indexOf(no) >= 0, o = at[h.n];
      if (!o) { o = at[h.n] = { n: h.n, k: 'h', d: h.d, left: -gap(h.d, t), ok: done, c: 1 }; out.push(o); return; }
      if (done && !o.ok) return;                       // 前の分がまだなら、まだのまま
      if (!done && !o.ok) { o.c++; return; }           // まだが重なったら、古い日を残して数える
      o.d = h.d; o.left = -gap(h.d, t); o.ok = done; o.c = 1;
    });
    v.forms.forEach(function (f) {
      if (f.na.indexOf(no) >= 0) return;
      out.push({ n: f.n, k: 'f', d: f.d, left: f.d ? -gap(f.d, t) : null, ok: f.ok.indexOf(no) >= 0, c: 1, m: f.m });
    });
    return out;
  }

  /** 番号を引く。メールが一致する行。宿題チェックの名簿にメールが無い時だけ、学年・組・番号が同じ行 */
  function noOf(v, c, email) {
    var key = Base.classKey(c.grade, c.cls), i;
    for (i = 0; i < v.kids.length; i++) if (v.kids[i][0] && v.kids[i][0] === email) return v.kids[i][2];
    for (i = 0; i < v.kids.length; i++) if (!v.kids[i][0] && Number(c.no) === v.kids[i][2] && Base.classKey(Number(v.kids[i][1].split('-')[0]), v.kids[i][1].split('-').slice(1).join('-')) === key) return v.kids[i][2];
    return 0;
  }

  /** 画面から呼ぶ（引数は受け取らない：ほかの児童を指定できない）。児童でない・登録が無い・名簿にいない → null */
  function submitMine() {
    var m = Base.me();
    if (m.role !== 'child' || !on()) return null;
    var key = Base.classKey(m.child.grade, m.child.cls), t = LbSheets.day();
    var list = LbStores.ofApp(APP).filter(function (r) { return !r.unit || r.unit === key; });
    list.sort(function (a, b) { return (b.unit ? 1 : 0) - (a.unit ? 1 : 0); });
    for (var i = 0; i < list.length; i++) {
      var v = snapshot(list[i].id, t), no = noOf(v, m.child, m.email);
      if (no) return { t: t, name: m.child.mei || m.child.name, list: mine(v, no, t, m.child.moveIn || '') };
    }
    return null;
  }

  /** lbSetup の報告：つながっているか（人数と件数だけ） */
  function check() {
    var list = LbStores.ofApp(APP);
    if (!list.length) return '';
    return list.map(function (r) {
      try { var v = read(SpreadsheetApp.openById(r.id), LbSheets.day()); return '宿題チェック' + (r.unit ? '（' + r.unit + '）' : '') + '：名簿 ' + v.kids.length + '人・いまの宿題 ' + v.home.length + '件・提出物 ' + v.forms.length + '件'; }
      catch (e) { return '宿題チェック：× 開けません（' + e.message + '）'; }
    }).join('\n');
  }

  /** ページの終わりに、お知らせの部品を足す。登録が無ければ何もしない */
  function tag() { return '<script async charset="utf-8" src="https://cdn.jsdelivr.net/gh/' + LB_LOADER.repo + '@' + LB_LOADER.ver() + '/web/submit.js"><\/script>'; }
  function attach(out, home) {
    try { if (on() && out && typeof out.append === 'function') out.append((home ? '<script>window.LB_HOME=1<\/script>' : '') + tag()); }
    catch (e) { console.error('提出のお知らせを足せません: ' + (e && e.message || e)); }
    return out;
  }

  return { on: on, read: read, mine: mine, submitMine: submitMine, check: check, attach: attach, tag: tag };
})();
