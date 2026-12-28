/**
 * Base.gs — 学習アプリの共通部品（learning-base）
 *
 * 各アプリの GAS に、このファイルをそのまま貼る。正本は learning-base リポジトリ。
 * 設計：`-` リポジトリ principles/learning-app-foundation.md
 *
 * 持つもの（段階1）：版・ハブの場所・年度・本人確認と役割・名簿・教師の担当
 * 名前はすべて Base. の下に置く（アプリの大域名とぶつけない）。
 *
 * 前提：デプロイは「次のユーザーとして実行：自分」「アクセス：ドメイン内の全員」。
 */
// 「ハブ」＝学習BASE のデータのスプレッドシート（もとは算数TA のハブだったので、この名前が残っている。中身は学習BASE のもの。README）
var Base = (function () {
  var VER = 1;   // やりとりの形を変えたら上げる。アプリは Base.VER を見て貼り忘れを知らせる

  /* ---------- 設定 ---------- */

  /**
   * 教師のドメイン。@ の右側の完全一致でだけ判定する。
   * 児童は kyoiku.edu.nishi.or.jp で、教師ドメインのサブドメインになっている。
   * 「含む」で判定すると児童が全員教師になる（算数TA Core.gs の注記と同じ）。
   */
  var TEACHER_DOMAIN = 'edu.nishi.or.jp';
  var CHILD_DOMAIN = 'kyoiku.edu.nishi.or.jp';
  var STRICT_SCOPE = false;   // true にすると、教師ドメインの人も teachers シートの担当の学級だけを見られる

  var SHEET = { ROSTER: 'roster', TEACHERS: 'teachers' };
  var TTL = 6 * 60 * 60;          // 名簿の保存時間（秒）。CacheService の上限
  var CHUNK = 30 * 1000;          // CacheService の1件は100KBまで。日本語は1字3バイトなので3万字で切る
  var PREFIX = 'base:';
  var RELOAD_SEC = 600;           // 名簿にない人が開いた時に名簿を読み直す間隔の下限（秒）

  /** 名簿の見出し。左が正規名、右が受け付ける別名（今の算数TAハブの英語見出しも読む） */
  var ROSTER_HEAD = {
    lid: ['学習者ID', 'lid'], mail: ['メール', 'email', 'mail'], grade: ['学年'], cls: ['組'], no: ['番号'],
    sei: ['姓'], mei: ['名'], seiKana: ['せい'], meiKana: ['めい'], name: ['氏名', '名前'],
    'in': ['最初に登校した日'], out: ['最後に登校する日']   // 転入・転出。無くてよい（書く時に足す）
  };
  var LID_HEAD = '学習者ID';
  var LID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';   // 紛らわしい 0 O o 1 l I i を除く
  var TEACHER_HEAD = {
    mail: ['メール', 'email', 'mail'], sei: ['姓'], mei: ['名'], seiKana: ['せい'], meiKana: ['めい'],
    grade: ['学年'], cls: ['組']
  };

  /* ---------- ハブ ---------- */

  /**
   * BASEシート（学習BASE の本体のスプレッドシート）。BASEシートに付けた GAS では、付いているスプレッドシートがそれ（設定は要らない）。
   * スクリプトのプロパティ HUB_ID があればそれを開く（前の形：算数TA のハブを使っていた GAS。移転するまで）。
   * 同じ実行の中で開き直しても 2ms 程度（実測 2026-11-05）なので、使い回しはしない。
   */
  function hub() {
    var id = hubProp();
    return id ? SpreadsheetApp.openById(id) : SpreadsheetApp.getActiveSpreadsheet();
  }
  /**
   * BASEシートの ID。アプリは「学習BASE の中で動いているか」をこれで見分けるので、HUB_ID が要らない形
   * （BASEシートに付けた GAS）でも必ず返す（2026-12：空を返していて、算数TA が記録も集計も黙って飛ばしていた）。
   * 学習BASE の読み込み係（LB_LOADER）で動く時だけ。アプリ単体の GAS に貼った時は、付いているシートは BASEシートではない
   */
  function hubId() {
    var id = hubProp();
    if (id || typeof LB_LOADER === 'undefined') return id;
    var ss = SpreadsheetApp.getActiveSpreadsheet();
    return ss ? String(ss.getId()) : '';
  }
  function hubProp() {
    return String(PropertiesService.getScriptProperties().getProperty('HUB_ID') || '').trim();
  }
  /** アプリの設置時に1回だけ実行する（ハブのURLかIDを渡す） */
  function setHub(urlOrId) {
    var s = String(urlOrId || '').trim();
    var m = s.match(/\/d\/([a-zA-Z0-9_-]{20,})/);
    var id = m ? m[1] : s;
    if (!/^[a-zA-Z0-9_-]{20,}$/.test(id)) throw new Error('ハブのURLかIDを入れてください: ' + s);
    SpreadsheetApp.openById(id);   // 開けなければここで止まる（共有・IDの誤り）
    PropertiesService.getScriptProperties().setProperty('HUB_ID', id);
    clearCache();
    return id;
  }

  /* ---------- 年度（4/1 はじまり） ---------- */

  /** その時刻の年度。月はスクリプトのタイムゾーンで見る。読めなければ 0。年度の境目の正本 */
  function fyOf(ts) {
    if (!ts) return 0;
    var d = ts instanceof Date ? ts : new Date(ts);
    if (isNaN(d.getTime())) return 0;
    var tz = Session.getScriptTimeZone();
    var y = Number(Utilities.formatDate(d, tz, 'yyyy')), m = Number(Utilities.formatDate(d, tz, 'M'));
    return m >= 4 ? y : y - 1;
  }
  function fy() { return fyOf(new Date()); }

  /* ---------- 本人 ---------- */

  function email() {
    var e = Session.getActiveUser().getEmail();
    return e ? String(e).trim().toLowerCase() : '';
  }
  function domainOf(mail) {
    var s = String(mail || ''), at = s.lastIndexOf('@');
    return at < 0 ? '' : s.slice(at + 1).toLowerCase();
  }
  function isTeacherDomain(mail) { return domainOf(mail) === TEACHER_DOMAIN; }
  function isChildDomain(mail) { return domainOf(mail) === CHILD_DOMAIN; }

  /**
   * 開いた人の役割。
   *   { email, role: 'teacher' | 'child' | 'guest' | 'none', child, teacher }
   * - teacher：教師ドメイン、または teachers シートに載っている人（支援員など別ドメインの口）
   * - child  ：名簿に載っていて、姓か氏名がある児童。記録・分析の対象
   * - guest  ：ログインしているが名簿にない（転入直後など）。おためしで使えるが記録しない
   * - none   ：メールが取れない（デプロイの設定が違う）
   */
  function me() {
    var mail = email();
    if (!mail) return { email: '', role: 'none', child: null, teacher: null };
    var t = teacher(mail);
    if (t || isTeacherDomain(mail)) {
      return { email: mail, role: 'teacher', child: null, teacher: t || { mail: mail, scopes: [] } };
    }
    var c = child(mail);
    if (c) return { email: mail, role: 'child', child: c, teacher: null };
    return { email: mail, role: 'guest', child: null, teacher: null };
  }

  /* ---------- 名簿 ---------- */

  /**
   * きょう学校にいる児童の名簿。転出した児童（最後に登校する日を過ぎた）と、転入の日がまだ先の児童は入らない。
   * 一覧・判定・本人の確かめはこれを使う。転出した児童も要る時（過去の記録の名前・名前の置き換え）は everyone()。
   * 過去年度の名簿は、その年度にいた全員を返す。
   */
  function roster(year) {
    var rows = everyone(year);
    if (year !== undefined && year !== null && year !== fy()) return rows;
    var t = rows.some(function (r) { return r.moveIn || r.moveOut; }) ? dayText(new Date()) : '';
    return t ? rows.filter(function (r) { return isHere(r, t); }) : rows;
  }
  /** その日（既定はきょう）に学校にいるか。日付は今年度のものだけが効く */
  function isHere(r, day) {
    if (!r.moveIn && !r.moveOut) return true;
    var t = day || dayText(new Date()), lo = fy() + '-04-01';
    return !(r.moveIn && r.moveIn >= lo && t < r.moveIn) && !(r.moveOut && r.moveOut >= lo && t > r.moveOut);
  }
  /** シートの日付（日付型でも文字でも）を 'yyyy-MM-dd' に。読めなければ '' */
  function dayText(v) {
    if (Object.prototype.toString.call(v) === '[object Date]') return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
    var m = /^(\d{4})[-\/](\d{1,2})[-\/](\d{1,2})/.exec(String(v == null ? '' : v).trim());
    return m ? m[1] + '-' + two(m[2]) + '-' + two(m[3]) : '';
  }
  function two(n) { return ('0' + n).slice(-2); }

  /**
   * 名簿の行（転出した児童も含む）。{ mail, grade, cls, no, sei, mei, seiKana, meiKana, name } の配列。
   * fy を省略すると現在年度（ハブの roster）。過去年度は roster_<fy>（無ければ []）。
   * - 見出しの名前で列を探す（列の並べ替え・追加に強くする）
   * - '@' を含まない行（途中に混ざった見出し・空行）は捨てる
   * - 同じメールが2行あれば先の行。ただし先の行に名前が無く後の行にあれば後の行
   * - 旧形式（氏名だけ）は空白で姓・名に分ける。空白が無ければ全体を姓に入れる
   */
  function everyone(year) {
    var cur = fy();
    if (year === undefined || year === null) year = cur;
    var key = 'roster:' + year;
    var hit = cacheGet(key);
    if (hit) return hit;
    var name = year === cur ? SHEET.ROSTER : SHEET.ROSTER + '_' + year;
    var ss = hub(), s = ss.getSheetByName(name);
    if (!s) {
      if (year === cur) throw new Error('ハブに名簿のシート「' + SHEET.ROSTER + '」がありません');
      return [];
    }
    var v = s.getDataRange().getValues();
    if (year === cur && fillIds(ss, s, v, year)) v = s.getDataRange().getValues();
    var rows = readRoster(v);
    cachePut(key, rows);
    return rows;
  }

  /**
   * 学習者ID：児童ごとの、記録をつなぐための内部の番号。
   * - 乱数で作る（名前・年齢・メール・出席番号など、外の人が知りうる情報からは導けない）
   * - メールが割り当てられていない転入生にも付く。後でメールを書き足しても同じ ID のまま（記録がつながる）
   * - 名簿に「学習者ID」の列が無ければ作り、空の行に書き足す。前の年度の名簿に同じメールがあれば、その ID を引き継ぐ
   * - 教師は ID を書き換えない（書き換えると、その児童の記録が別人になる）
   * 返す：書き足したか
   */
  function fillIds(ss, sheet, v, year) {
    if (v.length < 2) return false;
    var col = headerIndex(v[0], ROSTER_HEAD), need = [];
    for (var i = 1; i < v.length; i++) if (isChildRow(v[i], col) && !cell(v[i], col.lid)) need.push(i);
    if (!need.length) return false;
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      v = sheet.getDataRange().getValues();             // ロックの中で読み直す
      col = headerIndex(v[0], ROSTER_HEAD);
      if (col.lid < 0) { col.lid = v[0].length; sheet.getRange(1, col.lid + 1).setValue(LID_HEAD); }
      var used = {}, prev = previousIds(ss, year), wrote = false;
      for (var j = 1; j < v.length; j++) { var x = cell(v[j], col.lid); if (x) used[x] = true; }
      for (var k = 1; k < v.length; k++) {
        if (!isChildRow(v[k], col) || cell(v[k], col.lid)) continue;
        var mail = cell(v[k], col.mail).toLowerCase(), id = mail && prev[mail] && !used[prev[mail]] ? prev[mail] : newId(used);
        used[id] = true;
        sheet.getRange(k + 1, col.lid + 1).setValue(id);
        wrote = true;
      }
      return wrote;
    } finally { lock.releaseLock(); }
  }
  /** 前の年度の名簿（roster_<年度-1>）の メール → 学習者ID */
  function previousIds(ss, year) {
    var out = {}, s = ss.getSheetByName(SHEET.ROSTER + '_' + (year - 1));
    if (!s) return out;
    var v = s.getDataRange().getValues();
    if (!v.length) return out;
    var col = headerIndex(v[0], ROSTER_HEAD);
    if (col.lid < 0 || col.mail < 0) return out;
    for (var i = 1; i < v.length; i++) { var m = cell(v[i], col.mail).toLowerCase(), id = cell(v[i], col.lid); if (m && id) out[m] = id; }
    return out;
  }
  function newId(used) {
    for (var tries = 0; tries < 100; tries++) {
      var hex = Utilities.getUuid().replace(/-/g, ''), id = 'L';
      for (var i = 0; i < 10; i++) id += LID_CHARS.charAt(parseInt(hex.substr(i * 2, 2), 16) % LID_CHARS.length);
      if (!used[id]) return id;
    }
    throw new Error('学習者IDを作れません');
  }
  /** 児童の行か（見出しの混入・空行ではない）。メールがある行、またはメールが空で名前と学年がある行（転入直後） */
  function isChildRow(r, col) {
    var mail = cell(r, col.mail);
    if (mail) return mail.indexOf('@') >= 0;
    return !!(cell(r, col.sei) || cell(r, col.mei) || cell(r, col.name)) && Number(cell(r, col.grade)) > 0;
  }

  function readRoster(v) {
    if (!v.length) return [];
    var col = headerIndex(v[0], ROSTER_HEAD);
    if (col.mail < 0) throw new Error('名簿の見出しに「メール」がありません');
    var out = [], seen = {};
    for (var i = 1; i < v.length; i++) {
      if (!isChildRow(v[i], col)) continue;
      var mail = cell(v[i], col.mail).toLowerCase();
      var sei = cell(v[i], col.sei), mei = cell(v[i], col.mei), full = cell(v[i], col.name);
      if (!sei && !mei && full) {
        var parts = full.split(/[\s　]+/);
        sei = parts[0]; mei = parts.slice(1).join(' ');
      }
      var r = {
        lid: cell(v[i], col.lid), mail: mail, provisional: !mail, grade: Number(cell(v[i], col.grade)) || 0, cls: normCls(cell(v[i], col.cls)),
        no: Number(cell(v[i], col.no)) || 0, sei: sei, mei: mei,
        seiKana: cell(v[i], col.seiKana), meiKana: cell(v[i], col.meiKana)
      };
      var a = col['in'] < 0 ? '' : dayText(v[i][col['in']]), z = col.out < 0 ? '' : dayText(v[i][col.out]);
      if (a) r.moveIn = a;
      if (z) r.moveOut = z;
      r.name = (sei + (sei && mei ? ' ' : '') + mei).trim();
      var dk = mail || ('lid:' + r.lid) || ('row:' + i);   // メールの無い転入生は学習者IDで見分ける
      if (!mail && !r.lid) dk = 'row:' + i;
      if (seen[dk] === undefined) { seen[dk] = out.length; out.push(r); }
      else if (!out[seen[dk]].name && r.name) out[seen[dk]] = r;
    }
    return out;
  }

  /**
   * 名簿にあって名前のある児童。無ければ null。
   * 今年度の名簿で見つからない時は、保存分を使わずにハブの名簿を読み直す（転入生を足した日に6時間待たせない）。
   * 読み直しは10分に1回まで（名簿にない人が何度開いても、ハブを読みに行き続けない）。
   */
  function child(mail, year) {
    mail = String(mail || '').trim().toLowerCase();
    if (!mail) return null;
    var hit = find(roster(year), mail);
    if (hit || (year != null && year !== fy())) return hit;
    var c = CacheService.getScriptCache();
    if (c.get(PREFIX + 'roster-reload')) return null;
    c.put(PREFIX + 'roster-reload', '1', RELOAD_SEC);
    dropCache('roster:' + fy());
    return find(roster(), mail);
  }
  function find(rows, mail) {
    for (var i = 0; i < rows.length; i++) if (rows[i].mail && rows[i].mail === mail && rows[i].name) return rows[i];
    return null;
  }

  /** 学習者IDで児童を引く（メールの無い転入生も、転出した児童も引ける：過去の記録に名前を付けるため）。名前の無い行・知らない ID は null */
  function learner(lid, year) {
    lid = String(lid || '').trim();
    if (!lid) return null;
    var rows = everyone(year);
    for (var i = 0; i < rows.length; i++) if (rows[i].lid === lid && rows[i].name) return rows[i];
    return null;
  }

  /** 学級の児童（番号順）。教師が「だれが やる？」を選ぶ画面に使う */
  function members(grade, cls, year) {
    var g = Number(grade), c = normCls(cls);
    return roster(year).filter(function (r) { return r.grade === g && r.cls === c && r.name; })
      .sort(function (a, b) { return a.no - b.no || (a.name < b.name ? -1 : 1); });
  }

  /**
   * 教師が児童の代わりに取り組む（メールの無い転入生・端末の故障など）。
   * 開いた人が教師で、その児童の学級を見てよい時だけ、その児童を返す。記録には操作した教師も残す（by）。
   */
  function actAs(lid) {
    var m = me();
    if (m.role !== 'teacher') throw new Error('児童の代わりに取り組めるのは教師だけです');
    var r = learner(lid);
    if (!r) throw new Error('名簿にいない児童です: ' + lid);
    if (!canSeeClass(m.email, r.grade, r.cls)) throw new Error('担当していない学級の児童です');
    if (!isHere(r)) throw new Error('転出した児童か、転入の日がまだ先の児童です');
    return { learner: r, by: m.email };
  }

  /* ---------- 転入・転出（書く）。権限は呼ぶ側（LbHome）が確かめる ---------- */

  /** 今年度の日付か確かめて 'yyyy-MM-dd' にする */
  function moveDay(v) {
    var d = dayText(v), y = fy();
    if (!d) throw new Error('日付を入れてください');
    if (d < y + '-04-01' || d >= (y + 1) + '-04-01') throw new Error('今年度の日付を入れてください');
    return d;
  }
  /** roster シートをロックの中で読み、fn(sheet, 行の配列, 列) で直す。日付の列が無ければ右に足す。直したらすぐ反映する */
  function editRoster(fn) {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      var s = hub().getSheetByName(SHEET.ROSTER), v = s.getDataRange().getValues(), col = headerIndex(v[0], ROSTER_HEAD), end = v[0].length;
      if (s.getRange(1, 1, v.length, end).getFormulas().some(function (r) { return r.some(Boolean); })) throw new Error('「roster」が数式で作られているので、書けません');
      ['in', 'out'].forEach(function (k) { if (col[k] < 0) { col[k] = end++; v[0].push(''); } });
      if (s.getMaxColumns() < end) s.insertColumnsAfter(s.getMaxColumns(), end - s.getMaxColumns());
      fn(s, v, col);
      ['in', 'out'].forEach(function (k) { if (!cell(v[0], col[k])) s.getRange(1, col[k] + 1).setValue(ROSTER_HEAD[k][0]); });
    } finally { dropCache('roster:' + fy()); lock.releaseLock(); }
  }
  /** kind：'in'（最初に登校した日）／'out'（最後に登校する日）。date が空なら取り消す */
  function setMove(lid, kind, date) {
    if (kind !== 'in' && kind !== 'out') throw new Error('操作が読めません');
    var d = date ? moveDay(date) : '';
    editRoster(function (s, v, col) {
      for (var i = 1; i < v.length; i++) if (lid && cell(v[i], col.lid) === String(lid)) break;
      if (i >= v.length) throw new Error('名簿にいない児童です');
      var other = dayText(v[i][col[kind === 'in' ? 'out' : 'in']]);
      if (d && other >= fy() + '-04-01' && (kind === 'in' ? other < d : d < other)) throw new Error('最後に登校する日が、最初に登校した日より前になっています');
      s.getRange(i + 1, col[kind] + 1).setValue(d);
    });
  }
  /** 転入生を名簿の終わりに足す。o：{ grade, cls, no, sei, mei, mail, date }。メールは空でよい。学習者ID は次に名簿を読む時に付く */
  function addLearner(o) {
    function plain(x) { return String(x == null ? '' : x).trim().replace(/\s+/g, ' ').replace(/^[=+\-@']+/, '').slice(0, 40); }
    var no = Number(String(o.no || '').normalize('NFKC')), sei = plain(o.sei), mei = plain(o.mei), mail = String(o.mail || '').trim().toLowerCase(), d = moveDay(o.date), cls = normCls(o.cls), g = Number(o.grade);
    if (!(no >= 1 && no <= 99 && no === Math.floor(no))) throw new Error('番号を、数字で入れてください');
    if (!sei) throw new Error('姓と名を入れてください');
    if (mail && !/^[a-z0-9_][a-z0-9._+\-]*@[a-z0-9][a-z0-9.\-]*$/.test(mail)) throw new Error('メールの形が違います');
    editRoster(function (s, v, col) {
      var last = 0;
      for (var i = 1; i < v.length; i++) {
        if (v[i].some(function (x) { return String(x == null ? '' : x).trim(); })) last = i;
        if (!isChildRow(v[i], col)) continue;
        if (Number(cell(v[i], col.grade)) === g && normCls(cell(v[i], col.cls)) === cls && Number(cell(v[i], col.no)) === no) throw new Error(no + '番は、もう名簿にいます');
        if (mail && cell(v[i], col.mail).toLowerCase() === mail) throw new Error('同じメールの児童が、もう名簿にいます');
      }
      var row = v[0].map(function () { return ''; }), put = { mail: mail, grade: g, cls: cls, no: no, 'in': d };
      if (col.sei >= 0) { put.sei = sei; if (col.mei >= 0) put.mei = mei; else put.sei = (sei + ' ' + mei).trim(); } else put.name = (sei + ' ' + mei).trim();
      for (var k in put) if (col[k] >= 0) row[col[k]] = put[k];
      if (s.getMaxRows() < last + 2) s.insertRowsAfter(s.getMaxRows(), 1);
      s.getRange(last + 2, 1, 1, row.length).setValues([row]);
    });
  }

  /** 学級のキー「学年-組」。全アプリでこの形に揃える */
  function classKey(grade, cls) { return Number(grade) + '-' + normCls(cls); }

  /** 組の表記ゆれ（「1組」「１」）を「1」に揃える。数字でない組（A・B）はそのまま */
  function normCls(x) {
    var s = String(x == null ? '' : x).trim()
      .replace(/[０-９]/g, function (d) { return String.fromCharCode(d.charCodeAt(0) - 0xFEE0); })
      .replace(/組$/, '').trim();
    return /^\d+$/.test(s) ? String(Number(s)) : s;
  }

  /* ---------- 教師の担当 ---------- */

  /**
   * teachers シートの行を人ごとにまとめる。{ mail, sei, mei, seiKana, meiKana, scopes: [{grade, cls}] }
   * 組が空の行は、その学年の全学級（学年主任など）。学年も空なら全校。
   */
  function teachers() {
    var hit = cacheGet('teachers');
    if (hit) return hit;
    var s = hub().getSheetByName(SHEET.TEACHERS);
    var out = [];
    if (s) {
      var v = s.getDataRange().getValues();
      if (v.length) {
        var col = headerIndex(v[0], TEACHER_HEAD), by = {};
        if (col.mail < 0) throw new Error('teachers の見出しに「メール」がありません');
        for (var i = 1; i < v.length; i++) {
          var mail = cell(v[i], col.mail).toLowerCase();
          if (!mail || mail.indexOf('@') < 0) continue;
          var t = by[mail];
          if (!t) {
            t = by[mail] = { mail: mail, sei: cell(v[i], col.sei), mei: cell(v[i], col.mei),
              seiKana: cell(v[i], col.seiKana), meiKana: cell(v[i], col.meiKana), scopes: [] };
            out.push(t);
          }
          t.scopes.push({ grade: Number(cell(v[i], col.grade)) || 0, cls: normCls(cell(v[i], col.cls)) });
        }
      }
    }
    cachePut('teachers', out);
    return out;
  }

  function teacher(mail) {
    mail = String(mail || '').trim().toLowerCase();
    var list = teachers();
    for (var i = 0; i < list.length; i++) if (list[i].mail === mail) return list[i];
    return null;
  }

  /**
   * その教師がその学級を児童名つきで見てよいか。
   * - スプレッドシートの所有者：全学級
   * - 教師ドメインの人：全学級（決定 2026-11-05：今の算数TA と同じ。担当を書かなくても困らない）
   * - それ以外（支援員など別ドメイン）：teachers シートの担当だけ（学年0＝全校、組''＝その学年の全学級）
   * 担当で絞る運用に変える時は、STRICT_SCOPE を true にする（教師ドメインの人も担当だけになる）。
   */
  function canSeeClass(mail, grade, cls) {
    mail = String(mail || '').trim().toLowerCase();
    if (!mail) return false;
    if (isOwner(mail)) return true;
    if (!STRICT_SCOPE && isTeacherDomain(mail)) return true;
    var t = teacher(mail);
    if (!t) return false;
    var g = Number(grade), c = normCls(cls);
    for (var i = 0; i < t.scopes.length; i++) {
      var s = t.scopes[i];
      if (!s.grade) return true;
      if (s.grade === g && (!s.cls || s.cls === c)) return true;
    }
    return false;
  }

  var ownerMemo = null;
  /** BASEシートの所有者か（1回の実行で1回だけ調べる） */
  function isOwner(mail) {
    if (ownerMemo === null) { try { ownerMemo = String(hub().getOwner().getEmail() || '').toLowerCase(); } catch (e) { ownerMemo = ''; } }
    return !!ownerMemo && ownerMemo === mail;
  }

  /* ---------- 下請け ---------- */

  function headerIndex(head, spec) {
    var norm = head.map(function (h) { return String(h == null ? '' : h).trim().toLowerCase(); });
    var col = {};
    for (var k in spec) {
      col[k] = -1;
      for (var j = 0; j < spec[k].length && col[k] < 0; j++) col[k] = norm.indexOf(spec[k][j].toLowerCase());
    }
    return col;
  }
  function cell(row, i) { return i < 0 || row[i] == null ? '' : String(row[i]).trim(); }

  /**
   * 1回の実行の中では、名簿・担当を一度だけ読む（kept）。名前を引くたびに一時保存（数百KB）を取り直して解いていて、
   * 先生のホーム1回で往復64回・3MB だった（tests/speed.test.cjs が数を見張る）。
   * 返す配列は使い回すので、呼ぶ側は書き換えない（並べ替える時は filter・map・slice で写してから）
   */
  var kept = {};
  var PARTS = 4;   // 個数と中身を1回の往復で取る。これより多く分かれている時だけ、残りをもう1回取る
  /** CacheService に分けて置く（1件100KBの上限を越える名簿のため） */
  function cachePut(key, obj) {
    kept[key] = obj;
    var c = CacheService.getScriptCache(), s = JSON.stringify(obj), n = Math.ceil(s.length / CHUNK) || 1, m = {};
    for (var i = 0; i < n; i++) m[PREFIX + key + ':' + i] = s.slice(i * CHUNK, (i + 1) * CHUNK);
    m[PREFIX + key] = String(n);
    try { c.putAll(m, TTL); } catch (e) { /* 保存できなくても動く（毎回読むだけ） */ }
  }
  function cacheGet(key) {
    if (kept[key]) return kept[key];
    var c = CacheService.getScriptCache(), at = function (i) { return PREFIX + key + ':' + i; }, keys = [PREFIX + key], i;
    for (i = 0; i < PARTS; i++) keys.push(at(i));
    var got = c.getAll(keys), n = Number(got[PREFIX + key]), s = '';
    if (!n) return null;
    if (n > PARTS) {
      keys = [];
      for (i = PARTS; i < n; i++) keys.push(at(i));
      var rest = c.getAll(keys);
      keys.forEach(function (k) { got[k] = rest[k]; });
    }
    for (i = 0; i < n; i++) { if (got[at(i)] == null) return null; s += got[at(i)]; }
    try { return (kept[key] = JSON.parse(s)); } catch (e) { return null; }
  }
  /** 名簿・担当を直した後に実行する（6時間待たずに反映させる） */
  function clearCache() {
    var c = CacheService.getScriptCache(), cur = fy(), keys = ['teachers'];
    for (var y = cur - 6; y <= cur; y++) keys.push('roster:' + y);
    keys.forEach(dropCache);
    c.removeAll([PREFIX + 'roster-reload', 'lbset:ver']);   // lbset:ver：ホームの開く先・学級の設定の控え（Home.gs）
  }
  function dropCache(k) {
    delete kept[k];
    var c = CacheService.getScriptCache(), n = Number(c.get(PREFIX + k)) || 0, del = [PREFIX + k];
    for (var i = 0; i < n; i++) del.push(PREFIX + k + ':' + i);
    c.removeAll(del);
  }

  return {
    VER: VER, TEACHER_DOMAIN: TEACHER_DOMAIN, CHILD_DOMAIN: CHILD_DOMAIN,
    hub: hub, hubId: hubId, setHub: setHub, sheet: hub,   // sheet＝BASEシート（hub は前の名前。読み込み係・アプリが使うので残す）
    fy: fy, fyOf: fyOf,
    email: email, domainOf: domainOf, isTeacherDomain: isTeacherDomain, isChildDomain: isChildDomain, me: me,
    roster: roster, everyone: everyone, isHere: isHere, setMove: setMove, addLearner: addLearner, child: child, learner: learner, members: members, actAs: actAs, classKey: classKey, normCls: normCls,
    teachers: teachers, teacher: teacher, canSeeClass: canSeeClass,
    clearCache: clearCache,
    _readRoster: readRoster   // 検査用
  };
})();

/**
 * エディタから実行する関数は、名前が _ で終わらないので画面（google.script.run）からも呼べてしまう。
 * 所有者がエディタで実行した時だけ動かす（児童・他の教師がハブを付け替えられないように）。
 * 「自分として実行」のウェブアプリでは、開いた人（getActiveUser）と所有者（getEffectiveUser）が違う。
 */
function baseOwnerOnly_() {
  var a = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  var e = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (!a || a !== e) throw new Error('この関数は、スプレッドシートの所有者が Apps Script のエディタから実行してください');
}
/** エディタから実行：ハブを設定する（引数の代わりに下の行を書き換えて実行してもよい） */
function baseSetHub(urlOrId) { baseOwnerOnly_(); return Base.setHub(urlOrId); }
/** エディタから実行：名簿・担当の保存分を消す */
function baseClearCache() { baseOwnerOnly_(); Base.clearCache(); }
