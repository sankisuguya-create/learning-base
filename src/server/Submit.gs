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
  var APP = 'homework', KEEP = 7, FRESH = 90, TTL = 900, TAIL = 1500, SLOTS = 9, VER = 3, STAY = 3;   // STAY＝裏方へ移った提出物を、出した児童に✓で残す日数

  function on() { try { return LbStores.ofApp(APP).length > 0; } catch (e) { return false; } }

  /**
   * その学級の児童に出すか（ホームの下のボタンを、使わない学級に出さない）。シートは開かない：
   * 単元に学級を書いた行はそのまま、単元が空の行は、前に読んだ宿題チェックの名簿の学級（KEYS）で決める。まだ一度も読んでいなければ出す
   */
  var KEYS = 'LB_HW_KEYS';
  function onFor(key) {
    try {
      var list = LbStores.ofApp(APP);
      if (!list.length || list.some(function (r) { return r.unit === key; })) return list.length > 0;
      var seen = JSON.parse(PropertiesService.getScriptProperties().getProperty(KEYS) || '{}');
      return list.some(function (r) { return !r.unit && (!seen[r.id] || seen[r.id].indexOf(key) >= 0); });
    } catch (e) { return false; }
  }
  function learn(id, v) {
    try {
      var P = PropertiesService.getScriptProperties(), now = P.getProperty(KEYS) || '{}', o = JSON.parse(now), ks = {};
      v.kids.forEach(function (k) { ks[Base.classKey(Number(k[1].split('-')[0]), k[1].split('-').slice(1).join('-'))] = 1; });
      if (v.kids.length) o[id] = Object.keys(ks).sort();
      if (JSON.stringify(o) !== now) P.setProperty(KEYS, JSON.stringify(o));
    } catch (e) { /* 控えられなくても動く */ }
  }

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
        var ok = [], na = [], fg = [], seen = 0;
        kids.forEach(function (k) {
          var n = k[2], m = marks[d + ':' + it[0] + ':' + n] || (absent[d + ':' + n] ? '休' : '');
          if (m && m !== '消') seen++;
          if (exempt.some(function (x) { return x[2] === n && (!x[3] || x[3] === it[0]) && (!x[0] || d >= x[0]) && (!x[1] || d <= x[1]); })) na.push(n);
          else if (m === '○') ok.push(n);
          else if (m === '休') na.push(n);
          else if (m === '忘') fg.push(n);
        });
        if (kids.length && seen * 2 >= kids.length) home.push({ d: d, n: it[1], ok: ok, na: na, fg: fg });
      });
    });
    var forms = rows(ss, '一回の提出物', 9).filter(function (r) { var made = day(r[4]); var end = day(r[5]); return r[0] && (!end || gap(end, t) <= STAY) && made >= fy && made <= t; }).map(function (r) {
      return { n: String(r[1] || ''), d: day(r[2]), m: day(r[4]), ok: nos(r[7]), na: nos(r[8]), end: day(r[5]) ? 1 : 0 };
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
      learn(id, v);
      try { c.put(key, JSON.stringify({ at: now, v: v }), TTL); } catch (e) { /* 控えられなくても動く */ }
      return v;
    } catch (e) { if (old) return old.v; throw e; }
  }

  /** 1人分。[{ n:名前, k:'h'宿題|'f'提出物, d:〆切（''＝決まりなし）, left:残りの日数, ok:出したか, fg:1＝「忘」 }] 箱の並びの順 */
  function mine(v, no, t, moveIn) {
    var out = [], last = {}, H = v.home.filter(function (h) { return !(moveIn && h.d < moveIn) && h.na.indexOf(no) < 0; });   // 日付の古い順
    H.forEach(function (h) { last[h.n] = h.d; });
    H.forEach(function (h) {   // まだの分は、日ごとに1行ずつ全部。出した分は、一番新しい日だけ
      var ok = h.ok.indexOf(no) >= 0;
      if (ok && last[h.n] !== h.d) return;
      var o = { n: h.n, k: 'h', d: h.d, left: -gap(h.d, t), ok: ok };
      if (h.fg.indexOf(no) >= 0) o.fg = 1;
      out.push(o);
    });
    v.forms.forEach(function (f) {
      if (f.na.indexOf(no) >= 0 || (f.end && f.ok.indexOf(no) < 0)) return;   // 裏方の物は、出した児童にだけ
      out.push({ n: f.n, k: 'f', d: f.d, left: f.d ? -gap(f.d, t) : null, ok: f.ok.indexOf(no) >= 0, m: f.m });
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
    return of(m.child, m.email);
  }
  function of(c, email) {
    var key = Base.classKey(c.grade, c.cls), t = LbSheets.day();
    var list = LbStores.ofApp(APP).filter(function (r) { return !r.unit || r.unit === key; });
    list.sort(function (a, b) { return (b.unit ? 1 : 0) - (a.unit ? 1 : 0); });
    for (var i = 0; i < list.length; i++) {
      var v = snapshot(list[i].id, t), no = noOf(v, c, email);
      if (no) return { t: t, name: c.mei || c.name, list: mine(v, no, t, c.moveIn || ''), todo: c.lid ? todos(c.lid, t) : null };
    }
    return null;
  }
  /**
   * 先生が、児童の面を見る（見るだけ。submitTodo は児童本人しか通らない）。学級を担当しているか・その学級の児童かは、呼ぶ側（Home.gs）で確かめてある。
   * 出せない時は null でなく理由を返す（児童に出ない時の切り分けに使う）
   */
  function see(c) {
    if (!on()) return { why: 'app_sheets に homework の行がありません。' };
    var v;
    try { v = of(c, String(c.mail || '').trim().toLowerCase()); }
    catch (e) { console.error('提出を読めません: ' + (e && e.message || e)); return { why: '宿題チェックのシートを開けません。学習BASE の持ち主に、そのシートの閲覧の権限があるか確かめてください。' }; }
    return v || { why: 'この児童が宿題チェックの名簿に見つかりません。両方の名簿のメールアドレスを確かめてください。' };
  }

  /* ---------- 児童が自分で足す「やること」 ----------
     BASEシートの child_todo に1件1行（別の端末でも見られる。先生もシートで読める）。
     書けるのは本人の行だけ。できた物は7日、〆切を過ぎた物も7日、日にちの無い物は半年で、次に誰かが書いた時に消す（ためない）。 */
  var TODO = 'child_todo', TODO_HEAD = ['ID', '学級', '番号', '学習者ID', 'やること', 'いつまで', '書いた日', 'できた日'], TODO_MAX = 20;
  function live(r, t) {
    var due = day(r[5]), made = day(r[6]), done = day(r[7]);
    return !!r[0] && (done ? gap(done, t) <= KEEP : due ? gap(due, t) <= KEEP : !made || gap(made, t) <= 180);
  }
  function own(list, lid, t) {
    return list.filter(function (r) { return String(r[3]) === lid && live(r, t); }).map(function (r) { return { id: String(r[0]), n: String(r[4]), d: day(r[5]), ok: !!day(r[7]) }; });
  }
  function todoKey(lid, t) { return 'lbtodo:' + lid + ':' + t; }
  function todos(lid, t) {
    var c = CacheService.getScriptCache(), hit = null;
    try { hit = JSON.parse(c.get(todoKey(lid, t)) || 'null'); } catch (e) {}
    if (hit) return hit;
    var out = own(rows(Base.hub(), TODO, TODO_HEAD.length), lid, t);
    try { c.put(todoKey(lid, t), JSON.stringify(out), TTL); } catch (e) {}
    return out;
  }
  /**
   * 画面から呼ぶ。op＝add（足す）・done（できた）・undo（まだに戻す）・del（けす）。返す：本人の新しい一覧。
   * ID は画面が決める：届いたか分からず送り直しても、2件にならない。だれの行かは、ログインから決める（引数で渡せない）
   */
  function submitTodo(op, x) {
    var m = Base.me(), t = LbSheets.day(), lid = m.child && m.child.lid;
    x = x || {};
    if (m.role !== 'child' || !lid || !on()) throw new Error('つかえません');
    var id = String(x.id || ''), name = String(x.n == null ? '' : x.n).replace(/\s+/g, ' ').trim().replace(/^[=+\-@]+/, '').slice(0, 30), due = day(x.d);
    if (!/^[a-z0-9]{8,24}$/.test(id) || ['add', 'done', 'undo', 'del'].indexOf(op) < 0 || (op === 'add' && !name)) throw new Error('よめません');
    if (due && (gap(t, due) > 366 || gap(due, t) > 0)) due = '';
    var lock = LockService.getScriptLock();
    lock.waitLock(15000);
    try {
      var sh = LbSheets.sheet(Base.hub(), TODO, TODO_HEAD, [1, 2, 4, 5, 6, 7, 8]), W = TODO_HEAD.length, all = rows(Base.hub(), TODO, W);
      var keep = all.filter(function (r) { return live(r, t); }), at = -1;
      keep.forEach(function (r, i) { if (String(r[0]) === id) at = i; });
      if (at >= 0 && String(keep[at][3]) !== lid) throw new Error('つかえません');
      if (op === 'add' && at < 0) {
        if (own(keep, lid, t).length >= TODO_MAX) throw new Error('いっぱいです');
        keep.push([id, Base.classKey(m.child.grade, m.child.cls), m.child.no, lid, name, due, t, '']);
      } else if (at >= 0 && op === 'done') keep[at][7] = t;
      else if (at >= 0 && op === 'undo') keep[at][7] = '';
      else if (at >= 0 && op === 'del') keep.splice(at, 1);
      var put = keep.map(function (r) { return [String(r[0]), LbSheets.clsCell(r[1]), r[2], String(r[3]), String(r[4]), day(r[5]), day(r[6]), day(r[7])]; });
      while (put.length < all.length) put.push(['', '', '', '', '', '', '', '']);
      if (put.length) { sh.getRange(2, 1, put.length, W).setNumberFormat('@'); sh.getRange(2, 1, put.length, W).setValues(put); }
      if (typeof SpreadsheetApp.flush === 'function') SpreadsheetApp.flush();
      var out = own(keep, lid, t);
      try { CacheService.getScriptCache().put(todoKey(lid, t), JSON.stringify(out), TTL); } catch (e) {}
      return out;
    } finally { lock.releaseLock(); }
  }

  /** lbSetup の報告：つながっているか（人数と件数だけ） */
  function check() {
    var list = LbStores.ofApp(APP);
    if (!list.length) return '';
    return list.map(function (r) {
      try { var v = read(SpreadsheetApp.openById(r.id), LbSheets.day()); learn(r.id, v); return '宿題チェック' + (r.unit ? '（' + r.unit + '）' : '') + '：名簿 ' + v.kids.length + '人・いまの宿題 ' + v.home.length + '件・提出物 ' + v.forms.length + '件'; }
      catch (e) { return '宿題チェック：× 開けません（' + e.message + '）'; }
    }).join('\n');
  }

  /** ページの終わりに、お知らせの部品を足す。登録が無ければ何もしない */
  function tag() { return '<script async charset="utf-8" src="https://cdn.jsdelivr.net/gh/' + LB_LOADER.repo + '@' + LB_LOADER.ver() + '/web/submit.js"><\/script>'; }
  function attach(out, home, teacher) {
    try { if (on() && out && typeof out.append === 'function') out.append((home ? '<script>window.LB_HOME=1' + (teacher ? ';window.LB_SUBMIT_SEE=1' : '') + '<\/script>' : '') + tag()); }
    catch (e) { console.error('提出のお知らせを足せません: ' + (e && e.message || e)); }
    return out;
  }

  return { on: on, onFor: onFor, read: read, mine: mine, submitMine: submitMine, submitTodo: submitTodo, see: see, check: check, attach: attach, tag: tag };
})();
