// dist/server.js — 学習BASE のサーバー側のコード（全部入り。前の読み込み係のため。tools/bundle.cjs が作る）
var LB_MODULES = (typeof LB_MODULES !== "undefined" && LB_MODULES) || {};
var LB_PLATFORM_TRIGGERS = true;   // 自動実行は読み込み係が置く（アプリは置かない）
var LB_APP_IDS = ["tamath","kanzi","taiiku"];   // 載っている教科（アプリ）
var LB_APP_READY = {"kanzi":"KANZI_SS_ID"};   // 準備に要るスクリプトのプロパティ

// ===== src/server/Sheets.gs =====
/**
 * Sheets.gs — ハブのシートを読み書きする共通の部品（LbSheets）
 *
 * 正本は learning-base。共通部品の一番先に読み込む（他の部品はこれを使う）。
 * スプレッドシートは書いた文字を勝手に変える：「3-1」→ 3月1日、「2026-11-10」→ 日付、「=」「+」で始まる文字 → 数式。
 * そこで、学級・日付・週を書く列は文字の書式にし（textCol）、読む時も日付に化けた値を元の形に戻す（clsCell・ymd）。
 * 手で直した行・書式を付ける前の行があるので、読む時の戻しは書式を付けた後も外さない。
 */
var LbSheets = (function () {
  var TZ = 'Asia/Tokyo';
  function isDate(v) { return Object.prototype.toString.call(v) === '[object Date]' && !isNaN(v.getTime()); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }

  /** 'YYYY-MM-DD'（日本時間）。d を省略すると今日 */
  function day(d) {
    d = d || new Date();
    if (typeof Utilities !== 'undefined' && Utilities.formatDate) return Utilities.formatDate(d, TZ, 'yyyy-MM-dd');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }
  /** 学級の欄（'3-1'）。日付に化けていれば月-日に戻す */
  function clsCell(v) { return isDate(v) ? (v.getMonth() + 1) + '-' + v.getDate() : String(v == null ? '' : v).trim(); }
  /** 日付・週の欄（'2026-11-10'）。日付に化けていれば文字に戻す */
  function ymd(v) { return isDate(v) ? day(v) : String(v == null ? '' : v).trim(); }

  /** その列を文字の書式にする（行の数は最低1000行分） */
  function textCol(sh, col) { sh.getRange(1, col, Math.max(sh.getMaxRows ? sh.getMaxRows() : 1000, 1000), 1).setNumberFormat('@'); }
  /**
   * 表を用意する。無ければ作って見出しを書き、textCols（1から数える列の番号）を文字の書式にする。
   * opts.always：既にある表にも毎回文字の書式を付け直す（手で列を足した表のため）
   */
  function sheet(ss, name, head, textCols, opts) {
    var sh = ss.getSheetByName(name), made = false;
    if (!sh) { sh = ss.insertSheet(name); made = true; }
    if (made || (opts && opts.always)) (textCols || []).forEach(function (c) { textCol(sh, c); });
    if (made) sh.getRange(1, 1, 1, head.length).setValues([head]);
    return sh;
  }
  /** 見出しの2行目以降を読む（無ければ []）。cols を省略すると見出しの列の数 */
  function rows(ss, name, cols) {
    var sh = ss.getSheetByName(name);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, cols).getValues();
  }

  return { TZ: TZ, isDate: isDate, day: day, clsCell: clsCell, ymd: ymd, textCol: textCol, sheet: sheet, rows: rows };
})();

// ===== src/server/Base.gs =====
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

// ===== src/server/Stores.gs =====
/**
 * Stores.gs — 教科の記録のスプレッドシートの台帳（LbStores）
 *
 * 正本は learning-base。BASEシートの app_sheets シートが、「どの教科・単元が、どのスプレッドシートに記録を貯めるか」を持つ。
 * 教科ごとに GAS は作らない。学習BASE の GAS 1つが、台帳の ID でそれぞれのスプレッドシートを開いて読み書きする
 * （スプレッドシートに GAS が付いている必要はない）。
 *
 *   app_sheets：アプリ | 単元 | スプレッドシート（URL） | 状態 | 作成
 *     - 単元：算数TA は単元の id（kuku など）。単元を持たない教科（国語など）は空
 *     - 状態：空＝使う。「止める」と書くと、その行は読まない（集計にも入らない）
 *     - 行が無い教科・単元は、アプリが頼んだ時に学習BASE がスプレッドシートを作り、BASEシートと同じフォルダに置いて行を足す
 *
 * 前の形（スクリプトのプロパティに ID を持っていた：算数TA の unit_sheet:<id>・漢字の森の KANZI_SS_ID）は、
 * 台帳に写す（syncLegacy。lbSetup と移転の時に1回だけ）。写した後もプロパティは消さない（前の版に戻した時のため）が、もう読まない。
 *   → 台帳の行を消す＝次にその教科・単元が使われた時に新しいスプレッドシートを作る／「止める」＝使わない
 *
 * 速さ：台帳は一時保存に10分置く（練習は1問ごとに呼ぶので、毎回シートを読まない）。手で直した時は lbReload で消える
 */
var LbStores = (function () {
  var SHEET = 'app_sheets', HEAD = ['アプリ', '単元', 'スプレッドシート', '状態', '作成'];
  var CACHE_KEY = 'lb:stores', TTL = 600, DONE_KEY = 'LB_STORES_LEGACY_DONE';
  /** 前の形のプロパティ → 台帳の行 */
  var LEGACY = [
    { re: /^unit_sheet:([a-z0-9_-]+)$/, app: 'tamath', unit: function (m) { return m[1]; } },
    { re: /^KANZI_SS_ID$/, app: 'kanzi', unit: function () { return ''; } }
  ];
  var memo = null;

  function idOf(v) {
    var s = String(v == null ? '' : v).trim(), m = /\/d\/([a-zA-Z0-9_-]{20,})/.exec(s);
    if (m) return m[1];
    return /^[a-zA-Z0-9_-]{20,}$/.test(s) ? s : '';
  }
  function urlOf(id) { return 'https://docs.google.com/spreadsheets/d/' + id + '/edit'; }
  function key(app, unit) { return String(app || '') + '|' + String(unit || ''); }

  /** 台帳の全行 [{ app, unit, id, on }] */
  function list() {
    if (memo) return memo;
    var c = CacheService.getScriptCache(), hit = null;
    try { hit = c.get(CACHE_KEY); } catch (e) {}
    if (hit) { try { return (memo = JSON.parse(hit)); } catch (e) {} }
    var out = LbSheets.rows(Base.hub(), SHEET, 4).map(function (r) {
      return { app: String(r[0] || '').trim(), unit: String(r[1] || '').trim(), id: idOf(r[2]), on: String(r[3] || '').trim() !== '止める' };
    }).filter(function (r) { return r.app; });
    try { c.put(CACHE_KEY, JSON.stringify(out), TTL); } catch (e) {}
    return (memo = out);
  }
  function forget() { memo = null; try { CacheService.getScriptCache().remove(CACHE_KEY); } catch (e) {} }
  function find(app, unit) {
    var k = key(app, unit), rows = list();
    for (var i = 0; i < rows.length; i++) if (key(rows[i].app, rows[i].unit) === k) return rows[i];
    return null;
  }

  /** 台帳に1行足す（同じアプリ・単元が既にあれば足さない）。返す：足したか */
  function add(app, unit, id, note) {
    var hub = Base.hub(), sh = LbSheets.sheet(hub, SHEET, HEAD, [1, 2, 5]);   // アプリ・単元・作成日は文字（単元名・日付が日付や数式に化けないように）
    forget();
    if (find(app, unit)) return false;
    sh.appendRow([app, unit || '', urlOf(id), '', note || LbSheets.day()]);
    forget();
    return true;
  }

  /**
   * その教科・単元の記録のスプレッドシートの ID。無ければ ''。
   *   opts.legacyProp：前の形のプロパティの名前（台帳に無くてプロパティにあれば、台帳に写して使う）
   *   opts.create   ：台帳にもプロパティにも無い時に作るスプレッドシートの名前（省略すると作らない）
   *   opts.peek     ：台帳に書かない（ホームを開くたびに呼ぶ所で使う）
   * 「止める」の行があれば ''（プロパティにあっても使わない：先生が止めたものを勝手に戻さない）
   */
  function id(app, unit, opts) {
    opts = opts || {};
    var r = find(app, unit);
    if (r) return r.on ? r.id : '';
    var props = PropertiesService.getScriptProperties();
    // 前の形のプロパティは、台帳へ写し終えるまでだけ読む（写した後に先生が消した行を、プロパティから勝手に戻さない）
    var legacy = opts.legacyProp && !props.getProperty(DONE_KEY) ? idOf(props.getProperty(opts.legacyProp)) : '';
    if (legacy) { if (!opts.peek) add(app, unit, legacy, '前の形から写した'); return legacy; }
    if (!opts.create || opts.peek) return '';
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      forget();
      r = find(app, unit);
      if (r) return r.on ? r.id : '';
      var ss = SpreadsheetApp.create(String(opts.create));
      besideBase(ss.getId());
      add(app, unit, ss.getId(), LbSheets.day());
      return ss.getId();
    } finally { lock.releaseLock(); }
  }
  function open(app, unit, opts) { var i = id(app, unit, opts); return i ? SpreadsheetApp.openById(i) : null; }
  /** そのアプリの使う行（止めたものを除く） */
  function ofApp(app) { return list().filter(function (r) { return r.app === app && r.on && r.id; }); }

  /** 作ったスプレッドシートを BASEシートと同じフォルダへ（動かせなければマイドライブのまま。権限は Loader の lbScopes_） */
  function besideBase(fileId) {
    try {
      var parents = DriveApp.getFileById(Base.hubId() || Base.hub().getId()).getParents();
      if (parents.hasNext()) DriveApp.getFileById(fileId).moveTo(parents.next());
    } catch (e) { console.error('記録のスプレッドシートを BASEシートのフォルダへ動かせません（マイドライブにあります）: ' + e.message); }
  }

  /**
   * 前の形のプロパティを台帳に写す（1回だけ。写し終えたら印 LB_STORES_LEGACY_DONE を置き、以後はプロパティを読まない）。
   * 返す：写した行の数
   */
  /** 台帳のシートを用意する（行が1つも無くても、見出しだけのシートを置く。先生が「どこに書くか」を探さずに済むように） */
  function ensure() { return LbSheets.sheet(Base.hub(), SHEET, HEAD, [1, 2, 5]); }
  function syncLegacy() {
    var P = PropertiesService.getScriptProperties();
    if (P.getProperty(DONE_KEY)) return 0;
    var props = P.getProperties(), n = 0;
    Object.keys(props).sort().forEach(function (k) {
      LEGACY.forEach(function (L) {
        var m = L.re.exec(k), sid = m && idOf(props[k]);
        if (sid && add(L.app, L.unit(m), sid, '前の形から写した')) n++;
      });
    });
    P.setProperty(DONE_KEY, LbSheets.day());
    return n;
  }

  /**
   * 算数TA のハブ（links シートの sheet 列＝単元ごとの記録のスプレッドシート）から、台帳の tamath の行を一括でつなぎ直す（1回だけ。印 LB_HUB_LINKED）。
   * 学習BASE に入る前に単元ごとの GAS で貯めた記録（図形の育ち・記録・ランキング）を引き継ぐため。
   * ハブ：移転した後は旧ハブ（LB_MOVED_FROM）、移転前は今のハブ。台帳に同じ単元の行があり、別のシートなら置き換える（学習BASE が作った空のシート）。
   * 返す：報告の文（何もしなければ ''）
   */
  function linkFromHub() {
    var P = PropertiesService.getScriptProperties();
    if (P.getProperty('LB_HUB_LINKED')) return '';
    var from = String(P.getProperty('LB_MOVED_FROM') || ''), hub;
    try { hub = from ? SpreadsheetApp.openById(from) : Base.hub(); } catch (e) { return 'ハブから単元のシートをつなぐ：× 旧ハブを開けません（' + e.message + '）'; }
    var lk = hub.getSheetByName('links');
    if (!lk || lk.getLastRow() < 2) { P.setProperty('LB_HUB_LINKED', LbSheets.day()); return ''; }
    var v = lk.getDataRange().getValues(), head = v[0].map(function (h) { return String(h).trim().toLowerCase(); });
    var ci = head.indexOf('id'), cs = head.indexOf('sheet');
    if (ci < 0 || cs < 0) { P.setProperty('LB_HUB_LINKED', LbSheets.day()); return 'ハブから単元のシートをつなぐ：links に id・sheet の列がありません'; }
    var sh = LbSheets.sheet(Base.hub(), SHEET, HEAD, [1, 2, 5]), rows = sh.getLastRow() >= 2 ? sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues() : [];
    var added = [], replaced = [], same = 0;
    for (var i = 1; i < v.length; i++) {
      var unit = String(v[i][ci] || '').trim(), sid = idOf(v[i][cs]);
      if (!/^[a-z0-9_-]+$/.test(unit) || !sid) continue;
      var at = -1;
      for (var j = 0; j < rows.length; j++) if (String(rows[j][0]).trim() === 'tamath' && String(rows[j][1]).trim() === unit) { at = j; break; }
      if (at < 0) { sh.appendRow(['tamath', unit, urlOf(sid), '', 'ハブから ' + LbSheets.day()]); added.push(unit); continue; }
      var cur = idOf(rows[at][2]);
      if (cur === sid) { same++; continue; }
      sh.getRange(at + 2, 3).setValue(urlOf(sid));
      sh.getRange(at + 2, 5).setValue('ハブから ' + LbSheets.day() + '（前：' + cur + '）');
      replaced.push(unit);
    }
    forget();
    P.setProperty('LB_HUB_LINKED', LbSheets.day());
    if (!added.length && !replaced.length) return '';
    return 'ハブから単元のシートをつないだ：置き換え ' + replaced.length + ' 件' + (replaced.length ? '（' + replaced.join('・') + '）' : '') +
      '・足した ' + added.length + ' 件' + (added.length ? '（' + added.join('・') + '）' : '') + (same ? '・同じ ' + same + ' 件' : '') +
      (replaced.length ? '\n  置き換えた単元で学習BASE に入ってから解いた分は、前のシート（作成の欄の「前：」の ID）に残っています' : '');
  }

  return { SHEET: SHEET, linkFromHub: linkFromHub, HEAD: HEAD, LEGACY: LEGACY, list: list, find: find, id: id, open: open, ofApp: ofApp, add: add,
    syncLegacy: syncLegacy, ensure: ensure, forget: forget, idOf: idOf, urlOf: urlOf };
})();

// ===== src/server/Submit.gs =====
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

// ===== src/server/Move.gs =====
/**
 * Move.gs — 学習BASE を新しい BASEシートへ移す（LbMove。決定 2026-11-23：算数TA のハブを本体にせず、BASEシートを本体にする）
 *
 * 正本は learning-base。手順は README「BASEシートへの移転」。
 *   1. 旧GAS（今の学習BASE）で lbMoveOut(新しいBASEシートのURL) … out()
 *        - 学習BASE のシートだけを新しいシートへ写す（算数TA の名残り＝links などは写さない。links の開く先は pages に移す）
 *        - 前の形のプロパティを台帳 app_sheets に写してから写す（教科の記録のスプレッドシートの紐付け）
 *        - スクリプトのプロパティを、新しいシートの _移転 シートに一時的に置く（新しい GAS が読んだら消す）
 *        - 旧ハブの platform シートに「移転先シート」を書き、旧GAS の自動実行を消す
 *   2. 新しいBASEシートに付けた GAS で lbSetup … take()（_移転 を読んでプロパティに入れ、シートを消す）
 *   3. デプロイ後にもう一度 lbSetup … pointOld()（旧ハブの platform に「移転先URL」を書く。旧URL を開いた人に新しい URL を見せる）
 * 旧GAS は、platform に「移転先シート」がある間は夜の処理をせず、開いた人に移転を知らせる（moved()）
 */
var LbMove = (function () {
  var KEEP = ['roster', 'teachers', 'pages', 'class_pages', 'now_learning', 'class_order', 'class_colors', 'catalog', 'facts_cursor',
    'now3', 'now3_log', 'decisions', 'rules', 'directives', 'usage', 'feedback', 'platform', 'app_sheets'];
  var KEEP_RE = /^(roster|teachers|facts|pseudo)_\d{4}$/;
  var TAKE = '_移転';
  var SKIP_PROPS = { HUB_ID: 1, LB_MOVED_FROM: 1 };
  var MOVED_KEY = 'lb:moved';

  function keepSheet(name) { return KEEP.indexOf(name) >= 0 || KEEP_RE.test(name); }

  /** platform シートの値（A列＝名前、B列＝値）。無ければ '' */
  function platformGet(ss, k) {
    var sh = ss.getSheetByName('platform');
    if (!sh || !sh.getLastRow()) return '';
    var v = sh.getDataRange().getValues();
    for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim() === k) return String(v[i][1] == null ? '' : v[i][1]).trim();
    return '';
  }
  function platformSet(ss, k, val) {
    var sh = ss.getSheetByName('platform') || ss.insertSheet('platform');
    var n = sh.getLastRow(), v = n ? sh.getRange(1, 1, n, 1).getValues() : [];
    for (var i = 0; i < v.length; i++) if (String(v[i][0]).trim() === k) { sh.getRange(i + 1, 2).setValue(val); return; }
    sh.getRange(n + 1, 1, 1, 2).setValues([[k, val]]);
  }

  /** 1. 旧GAS で実行。返す：報告の文 */
  function out(urlOrId) {
    var dstId = LbStores.idOf(urlOrId);
    if (!dstId) throw new Error('新しいBASEシートの URL か ID を入れてください: ' + urlOrId);
    var src = Base.hub();
    if (src.getId() === dstId) throw new Error('今のハブと同じスプレッドシートです。新しく作ったスプレッドシートの URL を入れてください');
    var dst = SpreadsheetApp.openById(dstId);
    if (dst.getSheetByName(TAKE)) throw new Error('新しいシートに ' + TAKE + ' が残っています（前の移転の途中）。新しいシートの GAS で lbSetup を実行してから、もう一度');
    var msg = [];

    // 教科の記録の紐付けを台帳に（前の形のプロパティから）
    LbStores.ensure();   // 紐付けが0件でも台帳のシートを写す
    msg.push('台帳 app_sheets に写した紐付け：' + LbStores.syncLegacy() + ' 件');

    // 学習BASE のシートを写す。同じ名前のシートが新しい側にあれば写さない（上書きしない）
    var copied = [], skipped = [], left = [];
    src.getSheets().forEach(function (sh) {
      var name = sh.getName();
      if (!keepSheet(name)) { left.push(name); return; }
      if (dst.getSheetByName(name)) { skipped.push(name); return; }
      sh.copyTo(dst).setName(name);
      copied.push(name);
    });
    msg.push('写したシート：' + (copied.join('・') || 'なし'));
    if (skipped.length) msg.push('新しい側に既にあるので写さなかった：' + skipped.join('・'));
    if (left.length) msg.push('写さなかった（学習BASE のものでない）：' + left.join('・'));
    formulaWarnings(src, copied, left).forEach(function (w) { msg.push('【要確認】' + w); });

    // links（算数TA の開く先）のうち pages に無いものを pages へ
    msg.push('links から pages に移した開く先：' + linksToPages(src, dst) + ' 件');

    // 新しいスプレッドシートが最初から持つ空のシートを消す
    dst.getSheets().forEach(function (sh) {
      if (dst.getSheets().length > 1 && !keepSheet(sh.getName()) && sh.getName() !== TAKE && sh.getLastRow() === 0) dst.deleteSheet(sh);
    });

    // スクリプトのプロパティ（算数TA の学級の設定・署名の鍵など）を、新しい GAS に渡す。値の頭に # を付ける（数式にしない）
    var props = PropertiesService.getScriptProperties().getProperties(), rows = [['#from', '#' + src.getId()]];
    Object.keys(props).sort().forEach(function (k) { if (!SKIP_PROPS[k]) rows.push(['#' + k, '#' + props[k]]); });
    var t = dst.insertSheet(TAKE);
    t.getRange(1, 1, rows.length, 2).setNumberFormat('@').setValues(rows);
    msg.push('新しい GAS に渡すプロパティ：' + (rows.length - 1) + ' 件（新しいシートの GAS で lbSetup を実行すると取り込まれ、' + TAKE + ' シートは消えます）');

    // 旧ハブに移転先を書き、旧GAS の自動実行を止める
    platformSet(src, '移転先シート', dstId);
    try { CacheService.getScriptCache().removeAll([MOVED_KEY, 'lb:ver']); } catch (e) {}
    var n = 0;
    ScriptApp.getProjectTriggers().forEach(function (tr) { ScriptApp.deleteTrigger(tr); n++; });
    msg.push('旧GAS の自動実行を止めた：' + n + ' 件');

    // 共有は写らない（新しいシートは所有者だけ）。旧ハブを編集できた人を知らせる（共有するかは所有者が決める）
    try {
      var me = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
      var eds = src.getEditors().map(function (u) { return String(u.getEmail() || '').toLowerCase(); }).filter(function (m) { return m && m !== me; });
      msg.push(eds.length ? '【要確認】旧ハブを編集できた人（新しいシートには共有していません。名簿を直してもらうなら共有する）：' + eds.join('・') : '旧ハブを編集できた人：所有者だけ');
    } catch (e) { msg.push('旧ハブの共有を調べられません: ' + e.message); }
    return msg.join('\n');
  }

  /**
   * 写したシートの数式のうち、新しいシートでそのままでは動かないもの。
   * - 他のファイルを読む数式（IMPORTRANGE など）：新しいシートでは「アクセスを許可」を押すまで #REF!（名簿なら全員が「名簿にない人」になる）
   * - 写さなかったシートを指す数式：#REF! になる
   */
  function formulaWarnings(src, copied, left) {
    var out = [];
    copied.forEach(function (name) {
      var sh = src.getSheetByName(name), f = [];
      try { f = [].concat.apply([], sh.getDataRange().getFormulas()).filter(function (x) { return x; }); } catch (e) { return; }
      if (!f.length) return;
      if (f.some(function (x) { return /\bIMPORT(RANGE|DATA|XML|HTML|FEED)\s*\(/i.test(x); })) out.push(name + ' に他のファイルを読む数式があります。新しいシートでそのシートを開き、セルの「アクセスを許可」を押してください');
      var bad = left.filter(function (l) { return f.some(function (x) { return x.indexOf(l + '!') >= 0 || x.indexOf("'" + l + "'!") >= 0; }); });
      if (bad.length) out.push(name + ' に、写さなかったシート（' + bad.join('・') + '）を指す数式があります。新しいシートでは #REF! になるので、値に直してください');
    });
    return out;
  }

  function linksToPages(src, dst) {
    var lk = src.getSheetByName('links');
    if (!lk || lk.getLastRow() < 2) return 0;
    var sh = LbSheets.sheet(dst, 'pages', ['キー', 'URL', '色', '補足', '更新'], [1, 2]);
    var have = {};
    LbSheets.rows(dst, 'pages', 1).forEach(function (r) { have[String(r[0] || '').trim()] = 1; });
    var add = [];
    lk.getRange(2, 1, lk.getLastRow() - 1, 6).getValues().forEach(function (r) {
      var id = String(r[0] || '').trim();
      if (!id || have[id]) return;
      have[id] = 1;
      add.push([id, String(r[3] || '').trim(), String(r[5] || '').trim(), String(r[2] || '').trim(), new Date()]);
    });
    if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, 5).setValues(add);
    return add.length;
  }

  /** 2. 新しい GAS の lbSetup から。_移転 シートがあればプロパティに入れて消す。返す：報告の文（何も無ければ ''） */
  function take() {
    var ss = Base.hub(), t = ss.getSheetByName(TAKE);
    if (!t) return '';
    var props = PropertiesService.getScriptProperties(), have = props.getProperties(), put = {}, n = 0, kept = 0, from = '';
    t.getDataRange().getValues().forEach(function (r) {
      var k = String(r[0]).replace(/^#/, ''), v = String(r[1]).replace(/^#/, '');
      if (!k) return;
      if (k === 'from') { from = v; return; }
      if (SKIP_PROPS[k]) return;
      if (have[k] != null && have[k] !== '') { kept++; return; }   // 新しい側で既に入れたものは残す
      put[k] = v; n++;
    });
    if (from) put.LB_MOVED_FROM = from;
    props.setProperties(put, false);
    ss.deleteSheet(t);
    return '旧GAS のプロパティを取り込んだ：' + n + ' 件' + (kept ? '（新しい側に既にあったので残した：' + kept + ' 件）' : '');
  }

  /** 3. 新しい GAS の lbSetup から（デプロイ後）。旧ハブに移転先の URL を書く */
  function pointOld() {
    var from = String(PropertiesService.getScriptProperties().getProperty('LB_MOVED_FROM') || '');
    if (!from) return '';
    var url = '';
    try { url = ScriptApp.getService().getUrl() || ''; } catch (e) {}
    if (!url) return '旧URL の案内：まだ（デプロイしてから、もう一度 lbSetup を実行すると、旧URL を開いた人に新しい URL が出ます）';
    try {
      var old = SpreadsheetApp.openById(from);
      if (platformGet(old, '移転先URL') === url) return '旧URL の案内：済み';
      platformSet(old, '移転先URL', url);
      return '旧URL の案内：旧ハブに新しい URL を書いた（旧URL を開くと新しい URL が出ます）';
    } catch (e) { return '旧URL の案内：× 旧ハブを開けません（' + e.message + '）'; }
  }

  /**
   * 旧GAS か（このハブの platform に「移転先シート」がある）。{ to, url } か null。5分覚える
   * （夜の処理・ホームを開くたびに呼ぶので、毎回シートを読まない）
   */
  function moved() {
    // 新しい読み込み係は、版と一緒に platform シートを読んでいる（一時保存への往復を増やさない）
    if (typeof LB_LOADER !== 'undefined' && typeof LB_LOADER.moved === 'function') return LB_LOADER.moved();
    var c = CacheService.getScriptCache(), hit = null;
    try { hit = c.get(MOVED_KEY); } catch (e) {}
    if (hit != null) return hit !== '0' ? JSON.parse(hit) : null;
    var out = null;
    try {
      var ss = Base.hub(), to = platformGet(ss, '移転先シート');
      if (to && to !== ss.getId()) out = { to: to, url: platformGet(ss, '移転先URL') };
    } catch (e) { return null; }
    try { c.put(MOVED_KEY, out ? JSON.stringify(out) : '0', 300); } catch (e) {}
    return out;
  }

  return { KEEP: KEEP, keepSheet: keepSheet, out: out, take: take, pointOld: pointOld, moved: moved, TAKE: TAKE };
})();

// ===== src/server/Pseudo.gs =====
/**
 * Pseudo.gs — 名前を記号に置き換える（Gemini・NotebookLM に渡す前）
 *
 * 正本は learning-base。設計：`-` リポジトリ principles/learning-app-foundation.md §8
 * 画面も保存も持たない（純粋な計算だけ）。確認画面と書き出しはハブが持つ。
 *
 *   var t = LbPseudo.table(people, { existing: 保存した記号表 });   // 初めては existing なし
 *   var r = LbPseudo.replace(text, t);   // { text, hits, skipped1, warn }
 *   LbPseudo.restore(r.text, t);          // 記号を名前に戻す（1人に決まる記号だけ）
 *
 * people: [{ id, sei, mei, seiKana, meiKana }]（id は学習者ID。教師はメール。児童も教師も入れる）
 *
 * 規則（決定 2026-11）
 * - 1人につき 姓・名・姓名 × 漢字／ひらがな／カタカナ（姓名は空白あり・なし）。あだ名は対象外
 * - 照合の前に揃える：NFKC（全角半角）・異体字（髙→高 など）・カタカナ→ひらがな
 * - 長い表記から先に。重ならないように左から
 * - 姓だけ・名だけの表記が複数の人に当たる時は、誰か1人の記号にせず共通の記号〔共n〕にする
 * - 1文字の姓・名は単独では置き換えない。直後に敬称（さん・くん・ちゃん・君・先生・せんせい）がある時だけ置き換える。
 *   置き換えなかった箇所は skipped1 に返す（教師が目で確かめる）
 * - 敬称は残す（はなこさん → 〔z8〕さん）
 * - 2文字以下のひらがなの名（まい・ゆう）は一般語の中で多く当たるので warn に件数を返す
 */
var LbPseudo = (function () {
  var OPEN = '〔', CLOSE = '〕';
  var HONORIFIC = ['さん', 'くん', 'ちゃん', '君', '先生', 'せんせい', 'さま', '様'];
  // 名前に使われる主な異体字 → 通用字体（照合の時だけ使う。元の文は変えない）
  var ITAIJI = {
    '髙': '高', '﨑': '崎', '嵜': '崎', '碕': '崎', '邉': '辺', '邊': '辺', '濵': '浜', '濱': '浜',
    '齋': '斎', '齊': '斉', '斎': '斎', '澤': '沢', '櫻': '桜', '廣': '広', '國': '国', '眞': '真',
    '藪': '薮', '槇': '槙', '德': '徳', '惠': '恵', '曻': '昇', '瀨': '瀬', '冨': '富', '桒': '桑',
    '鄕': '郷', '條': '条', '圓': '円', '龍': '竜', '彌': '弥', '壽': '寿', '實': '実', '淸': '清', '靜': '静'
  };
  // 記号に使う文字（紛らわしい 0 O o 1 l I i を除く）
  var LETTERS = 'abcdefghjkmnpqrstuvwxyz'.split('');
  var DIGITS = '23456789'.split('');

  /* ---------- 文字を揃える ---------- */

  function normChar(c) {
    var s = c.normalize ? c.normalize('NFKC') : c;
    var out = '';
    for (var i = 0; i < s.length; i++) {
      var ch = s.charAt(i);
      ch = ITAIJI[ch] || ch;
      var code = ch.charCodeAt(0);
      if (code >= 0x30A1 && code <= 0x30F6) ch = String.fromCharCode(code - 0x60);   // カタカナ → ひらがな
      out += ch;
    }
    return out;
  }
  /** 揃えた文字列と、揃えた後の各文字が元の何文字目から来たかの対応 */
  function normalize(text) {
    var out = '', map = [];
    var chars = Array.from(String(text == null ? '' : text));
    var pos = 0;
    for (var i = 0; i < chars.length; i++) {
      var n = normChar(chars[i]);
      for (var j = 0; j < n.length; j++) { out += n.charAt(j); map.push(pos); }
      pos += chars[i].length;
    }
    map.push(pos);   // 末尾
    return { text: out, map: map };
  }
  function normName(s) { return normalize(String(s || '').replace(/[\s　]+/g, '')).text; }

  /* ---------- 記号表 ---------- */

  function pool(len) {
    var p = [];
    if (len === 2) LETTERS.forEach(function (l) { DIGITS.forEach(function (d) { p.push(l + d); }); });
    else LETTERS.forEach(function (l) { DIGITS.forEach(function (d) { LETTERS.forEach(function (l2) { p.push(l + d + l2); }); }); });
    return p;
  }
  /** 0 以上 1 未満の乱数。GAS では UUID（暗号論的な乱数）から作る */
  function defaultRandom() {
    if (typeof Utilities !== 'undefined' && Utilities.getUuid) {
      var hex = Utilities.getUuid().replace(/-/g, '');
      return parseInt(hex.slice(0, 12), 16) / 281474976710656;
    }
    return Math.random();
  }

  /**
   * 記号表を作る。
   * - 記号は乱数で振る。名前・年齢・メール・ID・出席番号など、外の人が知りうる情報からは導けない
   *   （計算で求める方式にしない。種を知られても、ID と記号の対応を再現できない）
   * - そのため記号表は保存して使い続ける：opts.existing（{ id: 記号 }、ハブに保存した今年度の記号表）を渡すと、
   *   その記号をそのまま使い、まだ記号の無い人（転入生）にだけ空いている記号を振る
   * - id は学習者ID（メールではない。メールの無い転入生にも付き、後でメールが付いても変わらない）
   * - 記号の長さ：人数が 90 人以下なら2文字（z8）、それより多ければ3文字（k3m）。existing があればその長さ
   * 返す：{ people: [{ id, code, name }], variants, codeOf: {id: code}, byCode: {code: name} }
   */
  function table(people, opts) {
    opts = opts || {};
    var random = opts.random || defaultRandom;
    var list = (people || []).filter(function (p) { return p && p.id; });
    var existing = opts.existing || {};
    var exCodes = Object.keys(existing).map(function (k) { return existing[k]; });
    var len = exCodes.length ? exCodes[0].length : (list.length <= 90 ? 2 : 3);
    var P = pool(len);
    if (list.length > P.length * 0.9) { len = 3; P = pool(3); }
    var used = {}, codeOf = {};
    list.forEach(function (p) { if (existing[p.id]) { codeOf[p.id] = existing[p.id]; used[existing[p.id]] = true; } });
    var free = P.filter(function (c) { return !used[c]; });
    list.forEach(function (p) {
      if (codeOf[p.id]) return;
      if (!free.length) throw new Error('記号が足りません');
      var k = Math.floor(random() * free.length);
      codeOf[p.id] = free[k];
      free.splice(k, 1);
    });
    var byCode = {}, out = [];
    list.forEach(function (p) {
      var name = [p.sei, p.mei].filter(Boolean).join(' ');
      byCode[codeOf[p.id]] = name;
      out.push({ id: p.id, code: codeOf[p.id], name: name });
    });

    // 表記 → その表記を持つ人
    var vmap = {};
    function add(raw, id, part) {
      var key = normName(raw);
      if (!key) return;
      var v = vmap[key] || (vmap[key] = { key: key, len: key.length, ids: {}, part: part });
      v.ids[id] = true;
      if (part === 'full') v.part = 'full';
    }
    list.forEach(function (p) {
      var sei = String(p.sei || ''), mei = String(p.mei || ''), sk = String(p.seiKana || ''), mk = String(p.meiKana || '');
      if (sei) add(sei, p.id, 'sei');
      if (mei) add(mei, p.id, 'mei');
      if (sei && mei) add(sei + mei, p.id, 'full');
      if (sk) add(sk, p.id, 'sei');
      if (mk) add(mk, p.id, 'mei');
      if (sk && mk) add(sk + mk, p.id, 'full');
      if (sei && mk) add(sei + mk, p.id, 'full');   // 「田中はなこ」のような混ぜ書き
      if (sk && mei) add(sk + mei, p.id, 'full');
    });
    var variants = Object.keys(vmap).map(function (k) {
      var v = vmap[k];
      return { key: v.key, len: v.len, ids: Object.keys(v.ids), part: v.part };
    }).sort(function (a, b) { return b.len - a.len || (a.key < b.key ? -1 : 1); });

    // 複数の人に当たる表記に共通の記号を振る（表の中で安定した番号）
    var shared = 0;
    variants.forEach(function (v) {
      if (v.ids.length > 1) { shared++; v.code = '共' + shared; }
      else v.code = codeOf[v.ids[0]];
    });
    return { people: out, variants: variants, codeOf: codeOf, byCode: byCode };
  }

  /* ---------- 置き換え ---------- */

  function isHira(s) { return /^[ぁ-ゖー]+$/.test(s); }

  /**
   * 文の中の名前を記号に置き換える。
   * 返す：{ text, hits: [{ from, to, code, start, end }], skipped1: [{ name, start, end }], warn: [{ name, count }] }
   * start / end は元の文での位置（UTF-16 の添字）。確認画面で色を付けるのに使う。
   */
  function replace(text, tbl) {
    text = String(text == null ? '' : text);
    var nz = normalize(text), s = nz.text;
    // 先頭の文字 → その文字で始まる表記（長い順）
    var byFirst = {};
    tbl.variants.forEach(function (v) { (byFirst[v.key.charAt(0)] = byFirst[v.key.charAt(0)] || []).push(v); });
    // 空白をはさんだ姓名（「田中 はなこ」）も1つの表記として当てる
    function matchAt(i, v) {
      var k = 0, j = i;
      while (k < v.key.length && j < s.length) {
        if (s.charAt(j) === v.key.charAt(k)) { j++; k++; continue; }
        if (v.part === 'full' && k > 0 && /[\s]/.test(s.charAt(j))) { j++; continue; }
        return -1;
      }
      return k === v.key.length ? j : -1;
    }
    function honorificAt(j) {
      for (var h = 0; h < HONORIFIC.length; h++) if (s.substr(j, HONORIFIC[h].length) === normName(HONORIFIC[h])) return true;
      return false;
    }
    var hits = [], skipped1 = [], warnCount = {};
    var i = 0;
    while (i < s.length) {
      var cands = byFirst[s.charAt(i)], done = false;
      if (cands) {
        for (var c = 0; c < cands.length; c++) {
          var v = cands[c], end = matchAt(i, v);
          if (end < 0) continue;
          if (v.len === 1 && v.part !== 'full') {
            if (!honorificAt(end)) { skipped1.push({ name: text.slice(nz.map[i], nz.map[end]), start: nz.map[i], end: nz.map[end] }); continue; }
          }
          if (v.part !== 'full' && v.len <= 2 && isHira(v.key)) warnCount[v.key] = (warnCount[v.key] || 0) + 1;
          hits.push({ from: text.slice(nz.map[i], nz.map[end]), to: OPEN + v.code + CLOSE, code: v.code, start: nz.map[i], end: nz.map[end] });
          i = end; done = true; break;
        }
      }
      if (!done) i++;
    }
    // 後ろから置き換える（位置がずれないように）
    var out = text;
    for (var h = hits.length - 1; h >= 0; h--) out = out.slice(0, hits[h].start) + hits[h].to + out.slice(hits[h].end);
    var warn = Object.keys(warnCount).map(function (k) { return { name: k, count: warnCount[k] }; });
    return { text: out, hits: hits, skipped1: skipped1, warn: warn };
  }

  /** 名簿の中で、照合の前に件数を見せるべき名（2文字以下のひらがなの姓・名） */
  function riskyNames(tbl) {
    return tbl.variants.filter(function (v) { return v.part !== 'full' && v.len <= 2 && isHira(v.key); }).map(function (v) { return v.key; });
  }

  /** 記号を名前に戻す。共通の記号〔共n〕は戻さない（誰か1人に決まらないため） */
  function restore(text, tbl) {
    return String(text == null ? '' : text).replace(/〔([a-z0-9]{2,3})〕/g, function (m, code) {
      return Object.prototype.hasOwnProperty.call(tbl.byCode, code) ? tbl.byCode[code] : m;
    });
  }

  return { table: table, replace: replace, restore: restore, riskyNames: riskyNames, _normalize: normalize };
})();

// ===== src/server/Catalog.gs =====
/**
 * Catalog.gs — アプリが宣言する「技能の目録」
 *
 * 正本は learning-base。記録（Session）・集計（Facts）・指示・得意苦手は、すべてこの目録の技能のキーでつながる。
 * アプリが違っても、同じキーなら同じ技能として扱う。
 *
 * 目録の形：
 * {
 *   app: 'tamath',                 // アプリの id（英小文字・数字・-）
 *   title: '算数タイムアタック',
 *   version: 3,                    // 目録の版（中身を変えたら上げる）
 *   skills: [                      // 技能。キーは「/」区切りの階層（日本語の字も使える：kanji/g3/港）
 *     { key: 'math/mul/kuku/7', label: '7の段', grade: 3, curriculum: '3A(3)', mastery: { acc: 0.95 } }
 *   ],
 *   misconceptions: [             // 誤答の型（任意）
 *     { key: 'mul/adjacent-row', label: '隣の段と取り違える' }
 *   ],
 *   mastery: { minN: 20, acc: 0.9, gmMs: 0, windowWeeks: 4 },   // 「到達」の基準（技能ごとに上書きできる）
 *   rollup: 0,                     // 集計の細かさ。0＝キーのまま。2 なら頭の2段（kanji/g3）にまとめる
 *   directives: ['weight', 'unlock', 'range']   // 受け取れる指示の種類
 * }
 */
var LbCatalog = (function () {
  var DIRECTIVE_KINDS = ['weight', 'unlock', 'range'];
  var DEFAULT_MASTERY = { minN: 20, acc: 0.9, gmMs: 0, windowWeeks: 4 };
  var KEY_RE = /^[^\/\s]+(\/[^\/\s]+)*$/;
  var SHEET = 'catalog';
  var HEAD = ['app', 'version', 'title', 'updated', 'json'];

  /** 目録の誤り。空の配列なら正しい */
  function validate(cat) {
    var e = [];
    if (!cat || typeof cat !== 'object') return ['目録がありません'];
    if (!/^[a-z][a-z0-9-]*$/.test(String(cat.app || ''))) e.push('app は英小文字・数字・- で書く: ' + cat.app);
    if (!cat.title) e.push('title がありません');
    if (!(Number(cat.version) >= 1)) e.push('version は 1 以上の数');
    var seen = {};
    (cat.skills || []).forEach(function (s, i) {
      if (!s || !KEY_RE.test(String(s.key || ''))) { e.push('skills[' + i + '] のキーが不正: ' + (s && s.key)); return; }
      if (seen[s.key]) e.push('技能のキーが重複: ' + s.key);
      seen[s.key] = true;
      if (!s.label) e.push('技能 ' + s.key + ' に label がありません');
      if (s.mastery) e = e.concat(checkMastery(s.mastery, '技能 ' + s.key));
    });
    if (!(cat.skills || []).length) e.push('skills が空です');
    var ms = {};
    (cat.misconceptions || []).forEach(function (m, i) {
      if (!m || !m.key) { e.push('misconceptions[' + i + '] に key がありません'); return; }
      if (ms[m.key]) e.push('誤答の型のキーが重複: ' + m.key);
      ms[m.key] = true;
      if (!m.label) e.push('誤答の型 ' + m.key + ' に label がありません');
    });
    if (cat.mastery) e = e.concat(checkMastery(cat.mastery, '目録'));
    if (cat.rollup != null && !(Number(cat.rollup) >= 0)) e.push('rollup は 0 以上の整数');
    (cat.directives || []).forEach(function (d) { if (DIRECTIVE_KINDS.indexOf(d) < 0) e.push('知らない指示の種類: ' + d); });
    return e;
  }
  function checkMastery(m, where) {
    var e = [];
    if (m.acc != null && !(m.acc > 0 && m.acc <= 1)) e.push(where + ' の mastery.acc は 0〜1');
    if (m.minN != null && !(m.minN >= 1)) e.push(where + ' の mastery.minN は 1 以上');
    if (m.gmMs != null && !(m.gmMs >= 0)) e.push(where + ' の mastery.gmMs は 0 以上（0＝時間を見ない）');
    if (m.windowWeeks != null && !(m.windowWeeks >= 1)) e.push(where + ' の mastery.windowWeeks は 1 以上');
    return e;
  }

  function index(cat) {
    var o = {};
    (cat.skills || []).forEach(function (s) { o[s.key] = s; });
    return o;
  }

  /** その技能の「到達」の基準（技能の上書き > 目録 > 既定） */
  function mastery(cat, key) {
    var out = {}, k;
    for (k in DEFAULT_MASTERY) out[k] = DEFAULT_MASTERY[k];
    if (cat && cat.mastery) for (k in cat.mastery) out[k] = cat.mastery[k];
    var s = cat ? index(cat)[key] : null;
    if (s && s.mastery) for (k in s.mastery) out[k] = s.mastery[k];
    return out;
  }

  /** 集計のキー（rollup 段にまとめる） */
  function rollupKey(cat, key) {
    var r = Number(cat && cat.rollup) || 0;
    if (!r) return key;
    return String(key).split('/').slice(0, r).join('/');
  }

  /** 目録をハブの catalog シートに書く。中身が同じなら書かない。返す：書いたか */
  function publish(hubSs, cat) {
    var err = validate(cat);
    if (err.length) throw new Error('目録の誤り：' + err.join(' / '));
    var sh = hubSs.getSheetByName(SHEET) || hubSs.insertSheet(SHEET);
    var v = sh.getDataRange().getValues();
    if (!v.length || String(v[0][0]) !== HEAD[0]) { sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]); v = [HEAD]; }
    var json = JSON.stringify(cat);
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][0]) === cat.app) {
        if (String(v[i][4]) === json) return false;
        sh.getRange(i + 1, 1, 1, HEAD.length).setValues([[cat.app, cat.version, cat.title, new Date(), json]]);
        return true;
      }
    }
    sh.appendRow([cat.app, cat.version, cat.title, new Date(), json]);
    return true;
  }

  /** ハブの目録を全部読む。{ app: 目録 }。壊れた行は飛ばす */
  function readAll(hubSs) {
    var sh = hubSs.getSheetByName(SHEET), out = {};
    if (!sh) return out;
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      try { var c = JSON.parse(String(v[i][4])); if (c && c.app) out[c.app] = c; } catch (e) {}
    }
    return out;
  }

  return { DIRECTIVE_KINDS: DIRECTIVE_KINDS, DEFAULT_MASTERY: DEFAULT_MASTERY, validate: validate, index: index,
    mastery: mastery, rollupKey: rollupKey, publish: publish, readAll: readAll };
})();

// ===== src/server/LbSession.gs =====
/**
 * LbSession.gs — 1回の取り組み（セッション）を1行で記録する
 *
 * 正本は learning-base。GAS には組み込みの Session があるので、名前は LbSession。
 *
 * セッションの形：
 * {
 *   ts: Date か ms, lid: '学習者ID'（または mail。どちらかで本人を決める）, app: 'tamath', activity: 'kuku',
 *   context: 'live' | 'practice' | 'test' | …（本番・練習など。アプリが決める）,
 *   directive: '指示ID'（指示を受けて出した問題なら）, ver: 'アプリの版',
 *   items: [{ q: '7×8', a: '56', ok: true, ms: 2140, first: 1200, tries: 1, skill: 'math/mul/kuku/7', mis: '誤答の型' }],
 *   extra: { …アプリだけが使う小さな情報 }
 * }
 * - ms：問題が出てから答えを確定するまで。first：最初のキー（タップ）まで。時間の集計は first を優先する
 *   （打鍵の数の差を時間に混ぜないため。算数TA の README「所要時間で測る」）
 * - 本人は学習者ID（lid）で束ねる。メールの無い転入生も記録でき、後でメールが付いても記録がつながる
 * - 教師が児童の代わりに取り組んだ時は、操作した教師を by に残す（Base.actAs）
 * - 全問を1つのセルに JSON で残す（解いた順・後半の崩れ・問題ごとの時間を後から分析できる）
 * - 書く時に技能ごとの統計（skills）もまとめておく（毎晩の集計で問題の欄を読まずに済む）
 */
var LbSession = (function () {
  var HEAD = ['ts', 'lid', 'mail', 'by', 'grade', 'cls', 'no', 'app', 'activity', 'context', 'directive', 'ver', 'items', 'skills', 'extra'];
  var COL = {}; HEAD.forEach(function (h, i) { COL[h] = i; });
  var CELL_MAX = 45000;          // セルの上限 50,000 字に余裕を見る
  var SHARD_ROWS = 150000;       // 1シートの行数の上限（越えたら sessions_<年度>_2 へ）

  function validate(sess, cat) {
    var e = [];
    if (!sess) return ['セッションがありません'];
    if (!sess.lid && !(sess.mail && String(sess.mail).indexOf('@') >= 0)) e.push('本人（lid か mail）がありません');
    if (!/^[a-z][a-z0-9-]*$/.test(String(sess.app || ''))) e.push('app が不正');
    if (!sess.activity) e.push('activity がありません');
    if (!Array.isArray(sess.items)) e.push('items は配列');
    var idx = cat ? LbCatalog.index(cat) : null;
    (sess.items || []).forEach(function (it, i) {
      if (!it || typeof it.ok !== 'boolean') e.push('items[' + i + '].ok は true / false');
      if (it && it.ms != null && !(Number(it.ms) >= 0)) e.push('items[' + i + '].ms は 0 以上');
      if (it && it.first != null && !(Number(it.first) >= 0)) e.push('items[' + i + '].first は 0 以上');
      if (!it || !it.skill) e.push('items[' + i + '] に skill がありません');
      else if (idx && !idx[it.skill]) e.push('items[' + i + '] の技能が目録にない: ' + it.skill);
    });
    return e;
  }

  /**
   * 技能ごとの統計。{ 技能: { n, ok, tn, sl, sl2, mis: { 型: 回数 } } }
   * tn：時間のある問題の数、sl・sl2：時間（ms）の対数の和と二乗和（反応時間は遅い側に裾を引くので対数で扱う）
   * cat を渡すと rollup の段にまとめる
   */
  function summarize(items, cat) {
    var out = {};
    (items || []).forEach(function (it) {
      if (!it || !it.skill) return;
      var key = cat ? LbCatalog.rollupKey(cat, it.skill) : it.skill;
      var s = out[key] || (out[key] = { n: 0, ok: 0, tn: 0, sl: 0, sl2: 0, mis: {} });
      s.n++;
      if (it.ok) s.ok++;
      var t = it.first != null ? Number(it.first) : Number(it.ms);
      if (t > 0 && isFinite(t)) { var l = Math.log(t); s.tn++; s.sl += l; s.sl2 += l * l; }
      if (!it.ok && it.mis) s.mis[it.mis] = (s.mis[it.mis] || 0) + 1;
    });
    for (var k in out) { out[k].sl = round(out[k].sl); out[k].sl2 = round(out[k].sl2); }
    return out;
  }
  function round(x) { return Math.round(x * 1e6) / 1e6; }

  /** シートの1行にする。child は名簿の行（Base.child / Base.learner の返り値。所属を記録時点の値で残す） */
  function toRow(sess, child, cat, by) {
    var ts = sess.ts instanceof Date ? sess.ts : new Date(sess.ts || Date.now());
    var skills = summarize(sess.items, cat);
    var extra = sess.extra ? JSON.parse(JSON.stringify(sess.extra)) : {};
    var items = JSON.stringify(sess.items || []);
    if (items.length > CELL_MAX) { items = ''; extra.truncated = (sess.items || []).length; }   // 技能別の統計は残る
    var ex = JSON.stringify(extra);
    if (ex === '{}') ex = '';
    var sk = JSON.stringify(skills);
    if (sk.length > CELL_MAX) throw new Error('技能別の統計が大きすぎます（' + sk.length + ' 字）。目録の rollup でまとめてください');
    var lid = child && child.lid ? child.lid : String(sess.lid || '');
    var mail = child ? (child.mail || '') : String(sess.mail || '').toLowerCase();
    return [ts, lid, mail, String(by || ''), child ? child.grade : '', child ? child.cls : '', child ? child.no : '',
      sess.app, String(sess.activity), String(sess.context || ''), String(sess.directive || ''), String(sess.ver || ''),
      items, sk, ex];
  }

  function fromRow(r) {
    function j(x, d) { try { return x === '' || x == null ? d : JSON.parse(String(x)); } catch (e) { return d; } }
    return { ts: r[COL.ts], lid: String(r[COL.lid]), mail: String(r[COL.mail]), by: String(r[COL.by]), grade: Number(r[COL.grade]) || 0, cls: String(r[COL.cls]), no: Number(r[COL.no]) || 0,
      app: String(r[COL.app]), activity: String(r[COL.activity]), context: String(r[COL.context]), directive: String(r[COL.directive]),
      ver: String(r[COL.ver]), items: j(r[COL.items], []), skills: j(r[COL.skills], {}), extra: j(r[COL.extra], {}) };
  }

  /** その年度のセッションのシート名の一覧（sessions_2026, sessions_2026_2, …）。古い順 */
  function sheetNames(ss, fy) {
    var base = 'sessions_' + fy, out = [];
    ss.getSheets().forEach(function (s) {
      var n = s.getName();
      if (n === base || n.indexOf(base + '_') === 0) out.push(n);
    });
    return out.sort(function (a, b) { return part(a) - part(b); });
    function part(n) { var m = n.match(/_(\d+)$/); return n === base ? 1 : (m ? Number(m[1]) : 1); }
  }

  /**
   * 書き込む。名簿にない人（おためし）は書かない（opts.allowGuest で書ける）。
   * 本人の決め方：opts.learner（名簿の行。教師が代わりに取り組む時は Base.actAs の learner）> sess.lid > sess.mail
   * opts.by：操作した教師のメール（代わりに取り組んだ時）
   * 返す：{ ok, sheet, reason }
   * ss はアプリの記録のスプレッドシート。cat は目録（検査と rollup に使う。省略可）
   */
  function write(ss, sess, opts) {
    opts = opts || {};
    var child = opts.learner !== undefined ? opts.learner : (sess.lid ? Base.learner(sess.lid) : Base.child(sess.mail));
    var err = validate(child ? withLid(sess, child.lid) : sess, opts.catalog);
    if (err.length) throw new Error('セッションの誤り：' + err.join(' / '));
    if (!child && !opts.allowGuest) return { ok: false, reason: 'guest' };
    var row = toRow(sess, child, opts.catalog, opts.by);
    var fy = Base.fyOf(row[COL.ts]);
    var lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      var names = sheetNames(ss, fy), name = names.length ? names[names.length - 1] : 'sessions_' + fy;
      var sh = ss.getSheetByName(name);
      if (sh && sh.getLastRow() >= SHARD_ROWS) { name = 'sessions_' + fy + '_' + (names.length + 1); sh = null; }
      if (!sh) { sh = ss.insertSheet(name); sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]); sh.setFrozenRows(1); }
      sh.appendRow(row);
      return { ok: true, sheet: name };
    } finally { lock.releaseLock(); }
  }

  function withLid(sess, lid) { var o = {}; for (var k in sess) o[k] = sess[k]; o.lid = lid; return o; }

  return { HEAD: HEAD, COL: COL, SHARD_ROWS: SHARD_ROWS, validate: validate, summarize: summarize,
    toRow: toRow, fromRow: fromRow, sheetNames: sheetNames, write: write };
})();

// ===== src/server/Facts.gs =====
/**
 * Facts.gs — 全アプリのセッションを「児童 × 技能 × 週」に集計する（計算の方法はここに1つだけ）
 *
 * 正本は learning-base。アプリは集計の計算を書かない。セッションを書けば、ここが毎晩まとめる。
 *
 * 集計の行（ハブの facts_<年度>）：
 *   週（月曜の日付）| 学習者ID | 学年 | 組 | 番号 | アプリ | 技能 | 件数 | 正答 | 時間のある件数 | 対数時間の和 | 二乗和 | 誤答の型 | セッション数
 * 状態（未着手・練習中・到達）は、目録の基準で、直近の数週をまとめて判定する（state）。
 */
var LbFacts = (function () {
  var HEAD = ['week', 'lid', 'grade', 'cls', 'no', 'app', 'skill', 'n', 'ok', 'tn', 'sl', 'sl2', 'mis', 'sess'];
  var CURSOR_SHEET = 'facts_cursor', CURSOR_HEAD = ['app', 'sheet', 'row', 'updated'];
  var BATCH = 5000, BUDGET_MS = 240 * 1000;
  var DAY = 86400000;

  /* ---------- 純粋な計算 ---------- */

  /** その時刻が属する週の月曜（日本時間）。'YYYY-MM-DD' */
  function weekOf(ts) {
    var ms = ts instanceof Date ? ts.getTime() : new Date(ts).getTime();
    if (!isFinite(ms)) return '';
    var d = new Date(ms + 9 * 3600000);              // 日本時間（夏時間なし）
    var back = (d.getUTCDay() + 6) % 7;              // 月曜まで戻る日数
    var m = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - back * DAY);
    return m.getUTCFullYear() + '-' + pad(m.getUTCMonth() + 1) + '-' + pad(m.getUTCDate());
  }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  function addWeeks(week, k) {
    var p = week.split('-');
    var m = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + k * 7 * DAY);
    return m.getUTCFullYear() + '-' + pad(m.getUTCMonth() + 1) + '-' + pad(m.getUTCDate());
  }

  function key(week, lid, app, skill) { return week + '|' + lid + '|' + app + '|' + skill; }
  function blank(week, s, app, skill) {
    return { week: week, lid: s.lid, grade: s.grade, cls: s.cls, no: s.no, app: app, skill: skill, n: 0, ok: 0, tn: 0, sl: 0, sl2: 0, mis: {}, sess: 0 };
  }
  function addInto(f, st) {
    f.n += st.n || 0; f.ok += st.ok || 0; f.tn += st.tn || 0;
    f.sl = round(f.sl + (st.sl || 0)); f.sl2 = round(f.sl2 + (st.sl2 || 0));
    for (var m in (st.mis || {})) f.mis[m] = (f.mis[m] || 0) + st.mis[m];
  }
  function round(x) { return Math.round(x * 1e6) / 1e6; }

  /** セッション（LbSession.fromRow の形）を集計に足す。acc は { キー: 行 } */
  function addSession(acc, s) {
    var week = weekOf(s.ts);
    if (!week || !s.lid) return acc;            // 学習者IDの無い行（おためしを書いた行）は集計しない
    for (var skill in (s.skills || {})) {
      var k = key(week, s.lid, s.app, skill);
      var f = acc[k] || (acc[k] = blank(week, s, s.app, skill));
      addInto(f, s.skills[skill]);
      f.sess++;
      f.grade = s.grade; f.cls = s.cls; f.no = s.no;     // 週の中で所属が変わったら後の値
    }
    return acc;
  }

  function merge(a, b) {
    for (var k in b) {
      if (!a[k]) { a[k] = JSON.parse(JSON.stringify(b[k])); continue; }
      addInto(a[k], b[k]); a[k].sess += b[k].sess;
      a[k].grade = b[k].grade; a[k].cls = b[k].cls; a[k].no = b[k].no;
    }
    return a;
  }

  function toRows(acc) {
    return Object.keys(acc).sort().map(function (k) {
      var f = acc[k];
      return [f.week, f.lid, f.grade, f.cls, f.no, f.app, f.skill, f.n, f.ok, f.tn, f.sl, f.sl2, JSON.stringify(f.mis), f.sess];
    });
  }
  function fromRows(rows) {
    var acc = {};
    rows.forEach(function (r) {
      if (!r[0] || !r[1]) return;
      var week = r[0] instanceof Date ? weekOf(r[0]) : String(r[0]);
      var mis = {}; try { mis = JSON.parse(String(r[12] || '{}')); } catch (e) {}
      acc[key(week, r[1], r[5], r[6])] = { week: week, lid: String(r[1]), grade: Number(r[2]) || 0, cls: String(r[3]), no: Number(r[4]) || 0,
        app: String(r[5]), skill: String(r[6]), n: +r[7] || 0, ok: +r[8] || 0, tn: +r[9] || 0, sl: +r[10] || 0, sl2: +r[11] || 0, mis: mis, sess: +r[13] || 0 };
    });
    return acc;
  }

  /** 複数の行を1つにまとめる（週をまたいで足すなど） */
  function combine(list) {
    var f = { n: 0, ok: 0, tn: 0, sl: 0, sl2: 0, mis: {}, sess: 0, weeks: 0 };
    list.forEach(function (x) { addInto(f, x); f.sess += x.sess || 0; f.weeks++; });
    return f;
  }

  /** 正答率・幾何平均の時間（ms）・ゆらぎ（対数時間の標準偏差） */
  function stats(f) {
    if (!f || !f.n) return { n: 0, acc: null, gmMs: null, sdLog: null };
    var mean = f.tn ? f.sl / f.tn : null;
    var sd = f.tn > 1 ? Math.sqrt(Math.max(0, f.sl2 / f.tn - mean * mean)) : null;
    return { n: f.n, acc: f.ok / f.n, gmMs: mean == null ? null : Math.exp(mean), sdLog: sd };
  }

  /** その児童・技能の、endWeek を含む直近 weeks 週の行 */
  function recent(acc, lid, app, skill, endWeek, weeks) {
    var from = addWeeks(endWeek, -(weeks - 1)), out = [];
    for (var k in acc) {
      var f = acc[k];
      if (f.lid === lid && f.app === app && f.skill === skill && f.week >= from && f.week <= endWeek) out.push(f);
    }
    return out;
  }

  /**
   * 状態。rule は LbCatalog.mastery の返り値 { minN, acc, gmMs, windowWeeks }
   * 未着手＝記録なし／到達＝件数が minN 以上・正答率が acc 以上・（gmMs が 0 でなければ）幾何平均の時間が gmMs 以下／それ以外は練習中
   */
  function state(f, rule) {
    var s = stats(f);
    if (!s.n) return '未着手';
    if (s.n >= rule.minN && s.acc >= rule.acc && (!rule.gmMs || (s.gmMs != null && s.gmMs <= rule.gmMs))) return '到達';
    return '練習中';
  }

  /* ---------- シートとの読み書き ---------- */

  /**
   * 新しいセッションだけを読んで集計に足す（毎晩）。
   * sources: [{ app, key, ss }]（アプリの id・記録先の名前・記録のスプレッドシート）。hubSs：ハブ。
   *   key は読んだ位置を覚える名前（省略時は app）。同じアプリが記録先を複数持つ時（算数TA は単元ごと）は別の key にする
   * 練習（context が practice）の行は集計に入れない（opts.contexts で集計に入れる文脈を変えられる）
   * 読んだ位置（facts_cursor）を覚えるので、同じセッションを2回足さない。
   * 4分を越えたら途中でやめ、続きは次の実行で読む。返す：{ read, more }
   * 集計を書いた後・位置を書く前に止まると二重に足しうる。その時は rebuild で作り直す。
   */
  function ingest(hubSs, sources, opts) {
    opts = opts || {};
    var fy = opts.fy || Base.fyOf(new Date()), start = Date.now(), budget = opts.budgetMs || BUDGET_MS;
    var cur = readCursor(hubSs), add = {}, read = 0, more = false, touched = {};
    var skipCtx = opts.excludeContexts || ['practice'];
    sources.forEach(function (src) {
      LbSession.sheetNames(src.ss, fy).forEach(function (name) {
        if (more) return;
        var sh = src.ss.getSheetByName(name), last = sh.getLastRow(), ck = (src.key || src.app) + '|' + name;
        var from = Math.max(2, (cur[ck] || 1) + 1);
        while (from <= last) {
          if (Date.now() - start > budget) { more = true; break; }
          var n = Math.min(BATCH, last - from + 1);
          var nh = LbSession.COL.items;                                              // 問題の欄は読まない
          var head = sh.getRange(from, 1, n, nh).getValues();
          var sk = sh.getRange(from, LbSession.COL.skills + 1, n, 1).getValues();
          for (var i = 0; i < n; i++) {
            var s = LbSession.fromRow(head[i].concat(['', sk[i][0], '']));
            if (s.lid && skipCtx.indexOf(s.context) < 0) addSession(add, s);
          }
          read += n; from += n; cur[ck] = from - 1; touched[ck] = true;
        }
      });
    });
    if (read) {
      var name = 'facts_' + fy, sh = hubSs.getSheetByName(name) || hubSs.insertSheet(name);
      var old = sh.getLastRow() > 1 ? fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues()) : {};
      writeFacts(sh, merge(old, add));
      writeCursor(hubSs, cur);
    }
    return { read: read, more: more };
  }

  /** その年度の集計を、全セッションから作り直す（位置を消して ingest をやり直す） */
  function rebuild(hubSs, sources, opts) {
    opts = opts || {};
    var fy = opts.fy || Base.fyOf(new Date());
    var sh = hubSs.getSheetByName('facts_' + fy);
    if (sh) sh.clearContents();
    var cur = readCursor(hubSs);
    sources.forEach(function (src) { LbSession.sheetNames(src.ss, fy).forEach(function (n) { delete cur[(src.key || src.app) + '|' + n]; }); });
    writeCursor(hubSs, cur, true);
    return ingest(hubSs, sources, opts);
  }

  /**
   * セッションの形（{ ts, lid, grade, cls, no, app, context, skills }）の配列を集計に足す。
   * 過去の記録（アプリの log など、新しい形の記録が無い頃の分）の取り込みに使う。練習（practice）は足さない
   */
  function mergeSessions(hubSs, fy, sessions, missingOnly) {
    var add = {};
    (sessions || []).forEach(function (s) { if (s.lid && s.context !== 'practice' && Base.fyOf(s.ts) === fy) addSession(add, s); });
    if (!Object.keys(add).length) return 0;
    var name = 'facts_' + fy, sh = hubSs.getSheetByName(name) || hubSs.insertSheet(name);
    var old = sh.getLastRow() > 1 ? fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues()) : {};
    if (missingOnly) for (var k in add) if (old[k]) delete add[k];   // もう集計にある 児童×技能×週 には足さない
    if (Object.keys(add).length) writeFacts(sh, merge(old, add));
    return Object.keys(add).length;
  }
  /** 読んだ位置の表に「済み」の印を置く・見る（過去の記録を1回だけ取り込むため） */
  function marked(hubSs, key) { return !!readCursor(hubSs)[key]; }
  function mark(hubSs, key) { var c = readCursor(hubSs); c[key] = 1; writeCursor(hubSs, c); }
  /** 「済み」の印に付いているスプレッドシートの ID の一覧（ID の無い古い印は ''） */
  function markedIds(hubSs, flags) {
    var c = readCursor(hubSs), out = [];
    for (var k in c) flags.forEach(function (f) { if (k === f) out.push(''); else if (k.indexOf(f + '|') === 0) out.push(k.slice(f.length + 1)); });
    return out;
  }
  /** 読んだ位置を消す（記録先のシートが差し替わった時。消さないと、新しいシートの初めの行を読み飛ばす） */
  function resetCursor(hubSs, prefix) {
    var c = readCursor(hubSs), hit = false;
    for (var k in c) if (k.indexOf(prefix) === 0) { delete c[k]; hit = true; }
    if (hit) writeCursor(hubSs, c);
  }
  /** その記録先の最初の新しい形の記録の時刻（無ければ null）。過去の記録はこれより前だけを取り込む */
  function firstSessionTs(ss, fy) {
    var names = LbSession.sheetNames(ss, fy);
    for (var i = 0; i < names.length; i++) {
      var sh = ss.getSheetByName(names[i]);
      if (sh && sh.getLastRow() >= 2) return sh.getRange(2, 1, 1, 1).getValues()[0][0];
    }
    return null;
  }

  /** 集計を読む（年度・絞り込み）。{ キー: 行 } */
  function read(hubSs, fy, filter) {
    var sh = hubSs.getSheetByName('facts_' + fy);
    if (!sh || sh.getLastRow() < 2) return {};
    var acc = fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues());
    if (!filter) return acc;
    var out = {};
    for (var k in acc) if (filter(acc[k])) out[k] = acc[k];
    return out;
  }

  function writeFacts(sh, acc) {
    var rows = toRows(acc);
    sh.clearContents();
    // 週（'2026-11-09'）が日付に化けないよう、1列目を文字の書式にする
    sh.getRange(1, 1, Math.max(rows.length + 1, sh.getMaxRows ? sh.getMaxRows() : 1000), 1).setNumberFormat('@');
    sh.getRange(1, 1, 1, HEAD.length).setValues([HEAD]);
    if (rows.length) sh.getRange(2, 1, rows.length, HEAD.length).setValues(rows);
  }
  function readCursor(hubSs) {
    var sh = hubSs.getSheetByName(CURSOR_SHEET), out = {};
    if (!sh || sh.getLastRow() < 2) return out;
    sh.getRange(2, 1, sh.getLastRow() - 1, 3).getValues().forEach(function (r) { if (r[0]) out[r[0] + '|' + r[1]] = Number(r[2]) || 1; });
    return out;
  }
  function writeCursor(hubSs, cur) {
    var sh = hubSs.getSheetByName(CURSOR_SHEET) || hubSs.insertSheet(CURSOR_SHEET);
    var rows = Object.keys(cur).sort().map(function (k) { var i = k.indexOf('|'); return [k.slice(0, i), k.slice(i + 1), cur[k], new Date()]; });
    sh.clearContents();
    sh.getRange(1, 1, 1, CURSOR_HEAD.length).setValues([CURSOR_HEAD]);
    if (rows.length) sh.getRange(2, 1, rows.length, CURSOR_HEAD.length).setValues(rows);
  }

  return { HEAD: HEAD, weekOf: weekOf, addWeeks: addWeeks, addSession: addSession, merge: merge, toRows: toRows, fromRows: fromRows,
    combine: combine, stats: stats, recent: recent, state: state, ingest: ingest, rebuild: rebuild, read: read,
    mergeSessions: mergeSessions, markedIds: markedIds, resetCursor: resetCursor, marked: marked, mark: mark, firstSessionTs: firstSessionTs };
})();

// ===== src/server/Alerts.gs =====
/**
 * Alerts.gs — 今週の3件（教師が次に手を打つ相手を、学級ごとに3件まで）
 *
 * 正本は learning-base。設計：`-` リポジトリ principles/learning-app-foundation.md §6
 * 毎晩、集計（facts）から学級ごとに候補を計算し、ハブの now3 シートに置く。教師が学習BASE を開くと最上部に出る。
 * 判定の規則と閾値の初期値は RULES の1か所だけに置く（初期値は根拠なし）。
 * 所有者は学習BASE の「閾値を見直す」画面で値を変えられる（ハブの rules シートに保存。翌晩の計算から効く）。
 * 変えられる項目と範囲は SPEC。週の数（4週・2週）は規則の形なので変えない。
 * 閾値を見直す数（候補の数・分布）は児童の学習状態なので学校の中だけで見る（改善用の書き出しには入れない）。
 *
 * 候補の種類（強い順）
 *   drop   急に崩れた児童：今週の正答率が直近4週の平均より15ポイント以上下がった（今週10問以上）、または時間が25%以上長くなった
 *   class  学級でつまずいている技能：直近2週にその技能に取り組んだ児童（5問以上を5人以上）のうち、半数以上が正答率70%未満
 *   stall  伸びが止まった児童：練習中の技能で、直近4週とその前の4週がどちらも20問以上あるのに、
 *          正答率が2ポイント以上上がっておらず、時間も3%以上短くなっていない
 */
var LbAlerts = (function () {
  var RULES = {
    drop: { weekMinN: 10, baseWeeks: 4, baseMinN: 10, accDrop: 0.15, timeRise: 1.25 },
    klass: { weeks: 2, kidMinN: 5, minKids: 5, accBelow: 0.7, share: 0.5 },
    stall: { weeks: 4, minN: 20, accGain: 0.02, timeRatio: 0.97 },
    max: 3,
    dismissDays: 14
  };
  /**
   * 所有者が変えられる項目。scale：画面での表し方（0.15 → 15 ポイント）。step：見直す画面で試す幅（'x' は半分と1.5倍）
   */
  var SPEC = [
    { path: 'drop.accDrop', kind: 'drop', label: '正答率の下がり幅（これ以上で出す）', unit: 'ポイント', scale: 100, min: 0.03, max: 0.5, step: 0.05 },
    { path: 'drop.timeRise', kind: 'drop', label: '時間の伸び（これ以上で出す）', unit: '倍', scale: 1, min: 1.05, max: 3, step: 0.15 },
    { path: 'drop.weekMinN', kind: 'drop', label: '今週の問題数（これ以上の時だけ）', unit: '問', scale: 1, min: 1, max: 200, int: true, step: 'x' },
    { path: 'drop.baseMinN', kind: 'drop', label: '前の4週の問題数（これ以上の時だけ）', unit: '問', scale: 1, min: 1, max: 400, int: true, step: 'x' },
    { path: 'klass.accBelow', kind: 'klass', label: '低いとみなす正答率（これ未満）', unit: '%', scale: 100, min: 0.3, max: 0.95, step: 0.1 },
    { path: 'klass.share', kind: 'klass', label: '低い児童の割合（これ以上で出す）', unit: '%', scale: 100, min: 0.1, max: 1, step: 0.1 },
    { path: 'klass.minKids', kind: 'klass', label: '取り組んだ児童（これ以上の時だけ）', unit: '人', scale: 1, min: 2, max: 40, int: true, step: 2 },
    { path: 'klass.kidMinN', kind: 'klass', label: '1人の問題数（これ以上で数に入れる）', unit: '問', scale: 1, min: 1, max: 200, int: true, step: 'x' },
    { path: 'stall.minN', kind: 'stall', label: '前後4週それぞれの問題数（これ以上の時だけ）', unit: '問', scale: 1, min: 5, max: 400, int: true, step: 'x' },
    { path: 'stall.accGain', kind: 'stall', label: '正答率の伸び（これ未満なら止まった）', unit: 'ポイント', scale: 100, min: 0, max: 0.3, step: 0.02 },
    { path: 'stall.timeRatio', kind: 'stall', label: '時間の比（これより大きければ止まった）', unit: '倍', scale: 1, min: 0.5, max: 1.2, step: 0.02 },
    { path: 'max', kind: 'all', label: '学級ごとに出す数', unit: '件', scale: 1, min: 1, max: 10, int: true },
    { path: 'dismissDays', kind: 'all', label: '押した項目を出さない日数', unit: '日', scale: 1, min: 1, max: 60, int: true }
  ];
  var RULE_SHEET = 'rules', RULE_HEAD = ['項目', '値', '初期値', '説明', '変えた日', '変えた人'];
  var KIND_RANK = { drop: 3, klass: 2, stall: 1 };
  /** 種類の名前（ここが唯一の置き場。メール・書き出し・先生の画面はここから取る）。LABEL は記号つき（色だけで伝えないため） */
  var KIND_NAME = { drop: '急に崩れた', klass: '学級でつまずき', stall: '伸びが止まった' };
  var KIND_MARK = { drop: '▼', klass: '●', stall: '―' };
  var LABEL = {}; Object.keys(KIND_NAME).forEach(function (k) { LABEL[k] = KIND_MARK[k] + ' ' + KIND_NAME[k]; });
  var SHEET = 'now3', HEAD = ['学級', '順', 'キー', '種類', '学習者ID', 'アプリ', '技能', '根拠', '週'];
  var DEC_SHEET = 'decisions', DEC_HEAD = ['日時', '教師', '学級', 'キー', '種類', 'どうした', 'メモ'];

  /** 学習者ID|アプリ|技能 → { 週: 集計の行 } */
  function index(acc) {
    var ix = {};
    for (var k in acc) {
      var f = acc[k], key = f.lid + '|' + f.app + '|' + f.skill;
      (ix[key] = ix[key] || {})[f.week] = f;
    }
    return ix;
  }
  function weeksBack(w0, from, to) { var out = []; for (var i = from; i <= to; i++) out.push(LbFacts.addWeeks(w0, -i)); return out; }
  function sum(byWeek, weeks) { return LbFacts.combine(weeks.map(function (w) { return byWeek[w]; }).filter(Boolean)); }

  /** 名簿 → { 学習者ID: 学級キー } */
  function classMap(roster) { var m = {}; roster.forEach(function (r) { if (r.lid) m[r.lid] = r.grade + '-' + r.cls; }); return m; }

  /**
   * 規則に当たる候補を全部返す（上位3件に切る前。判断済みも含む）。
   * ix：index(acc)／clsOf：classMap(roster)／rules：RULES と同じ形（閾値を変えたらどうなるかを数える時に別の値を渡す）
   * 返す：[{ cls, key, kind, lids, app, skill, week, mag, ev }]
   */
  function candidates(ix, clsOf, cats, w0, rules) {
    var R = rules || RULES, out = [];
    function add(cls, item) { item.cls = cls; out.push(item); }
    var perSkill = {};   // 学級|アプリ|技能 → [{ lid, acc }]
    Object.keys(ix).forEach(function (key) {
      var p = key.split('|'), lid = p[0], app = p[1], skill = p.slice(2).join('|'), byWeek = ix[key], cls = clsOf[lid];
      if (!cls) return;
      // drop
      var d = R.drop, now = sum(byWeek, [w0]), base = sum(byWeek, weeksBack(w0, 1, d.baseWeeks));
      if (now.n >= d.weekMinN && base.n >= d.baseMinN) {
        var sn = LbFacts.stats(now), sb = LbFacts.stats(base);
        var accDrop = sb.acc - sn.acc, rise = (sn.gmMs && sb.gmMs) ? sn.gmMs / sb.gmMs : 1;
        if (accDrop >= d.accDrop || rise >= d.timeRise) add(cls, { key: 'drop|' + lid + '|' + app + '|' + skill + '|' + w0, kind: 'drop', lids: [lid], app: app, skill: skill, week: w0,
          mag: Math.max(accDrop / d.accDrop, rise / d.timeRise), ev: { accNow: sn.acc, accBase: sb.acc, msNow: sn.gmMs, msBase: sb.gmMs, nNow: now.n } });
      }
      // stall
      var st = R.stall, rec = sum(byWeek, weeksBack(w0, 0, st.weeks - 1)), prev = sum(byWeek, weeksBack(w0, st.weeks, 2 * st.weeks - 1));
      if (rec.n >= st.minN && prev.n >= st.minN && LbFacts.state(rec, LbCatalog.mastery(cats[app], skill)) !== '到達') {
        var sr = LbFacts.stats(rec), sp = LbFacts.stats(prev);
        var noGain = (sr.acc - sp.acc) < st.accGain, noFaster = (sr.gmMs && sp.gmMs) ? sr.gmMs / sp.gmMs > st.timeRatio : true;
        if (noGain && noFaster) add(cls, { key: 'stall|' + lid + '|' + app + '|' + skill + '|' + w0, kind: 'stall', lids: [lid], app: app, skill: skill, week: w0,
          mag: rec.n / st.minN, ev: { accNow: sr.acc, accBase: sp.acc, msNow: sr.gmMs, msBase: sp.gmMs, nNow: rec.n, nBase: prev.n } });
      }
      // klass の材料
      var k = R.klass, two = sum(byWeek, weeksBack(w0, 0, k.weeks - 1));
      if (two.n >= k.kidMinN) (perSkill[cls + '|' + app + '|' + skill] = perSkill[cls + '|' + app + '|' + skill] || []).push({ lid: lid, acc: LbFacts.stats(two).acc });
    });
    Object.keys(perSkill).forEach(function (key) {
      var k = R.klass, kids = perSkill[key];
      if (kids.length < k.minKids) return;
      var low = kids.filter(function (x) { return x.acc < k.accBelow; }), share = low.length / kids.length;
      if (share < k.share) return;
      var p = key.split('|'), cls = p[0], app = p[1], skill = p.slice(2).join('|');
      add(cls, { key: 'klass|' + cls + '|' + app + '|' + skill + '|' + w0, kind: 'klass', lids: low.map(function (x) { return x.lid; }), app: app, skill: skill, week: w0,
        mag: share / k.share, ev: { kids: kids.length, low: low.length, below: k.accBelow } });
    });
    return out;
  }

  /**
   * 候補を計算する（純粋な計算）。
   * acc：集計（LbFacts.read の返り値）／roster：名簿（lid・grade・cls）／cats：{ アプリ: 目録 }／today：'YYYY-MM-DD'
   * 返す：{ 学級: [{ key, kind, lids, app, skill, ev, week }] }（強い順に最大3件）
   */
  function compute(acc, roster, cats, today, dismissed, rules) {
    dismissed = dismissed || {};
    var R = rules || RULES, cand = {};
    candidates(index(acc), classMap(roster), cats, weekOfDay(today), R).forEach(function (x) {
      if (!dismissed[x.key]) (cand[x.cls] = cand[x.cls] || []).push(x);
    });
    var out = {};
    Object.keys(cand).forEach(function (cls) {
      out[cls] = cand[cls].sort(function (a, b) { return KIND_RANK[b.kind] - KIND_RANK[a.kind] || b.mag - a.mag || (a.key < b.key ? -1 : 1); })
        .slice(0, R.max).map(function (x) { return { key: x.key, kind: x.kind, lids: x.lids, app: x.app, skill: x.skill, ev: x.ev, week: x.week }; });
    });
    return out;
  }
  function weekOfDay(today) { return LbFacts.weekOf(new Date(today + 'T12:00:00+09:00')); }

  /** 根拠の一文（教師の画面に出す。名前は含めない） */
  function describe(item) {
    var e = item.ev || {}, pct = function (x) { return x == null ? '—' : Math.round(x * 100) + '%'; }, sec = function (x) { return x ? (x / 1000).toFixed(1) + '秒' : '—'; };
    if (item.kind === 'drop') return '正答率 ' + pct(e.accBase) + ' → ' + pct(e.accNow) + '・時間 ' + sec(e.msBase) + ' → ' + sec(e.msNow) + '（今週 ' + e.nNow + '問・前の4週と比べて）';
    if (item.kind === 'stall') return '正答率 ' + pct(e.accBase) + ' → ' + pct(e.accNow) + '・時間 ' + sec(e.msBase) + ' → ' + sec(e.msNow) + '（前の4週 ' + e.nBase + '問 → 直近4週 ' + e.nNow + '問）';
    return '取り組んだ ' + e.kids + '人のうち ' + e.low + '人が正答率' + Math.round((e.below || 0.7) * 100) + '%未満（直近2週）';
  }

  /* ---------- 保存 ---------- */

  var textCol = LbSheets.textCol, clsCell = LbSheets.clsCell;

  /** 計算した候補を now3 シートに置く（丸ごと入れ替え） */
  function store(hubSs, byClass) {
    var sh = hubSs.getSheetByName(SHEET) || hubSs.insertSheet(SHEET), rows = [HEAD];
    Object.keys(byClass).sort().forEach(function (cls) {
      byClass[cls].forEach(function (x, i) { rows.push([cls, i + 1, x.key, x.kind, x.lids.join(','), x.app, x.skill, JSON.stringify(x.ev), x.week]); });
    });
    sh.clearContents(); textCol(sh, 1); textCol(sh, 9);
    sh.getRange(1, 1, rows.length, HEAD.length).setValues(rows);
    return rows.length - 1;
  }
  /** その学級の候補（判断済み・見たものを除く）。dismissed：もう読んである decidedKeys（省略すると読む） */
  function read(hubSs, classKey, dismissed) {
    var sh = hubSs.getSheetByName(SHEET);
    if (!sh || sh.getLastRow() < 2) return [];
    var done = dismissed || decidedKeys(hubSs);
    return sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues().filter(function (r) { return clsCell(r[0]) === classKey && !done[r[2]]; })
      .sort(function (a, b) { return a[1] - b[1]; }).map(function (r) {
        var ev = {}; try { ev = JSON.parse(String(r[7])); } catch (e) {}
        return { key: String(r[2]), kind: String(r[3]), lids: String(r[4]).split(',').filter(Boolean), app: String(r[5]), skill: String(r[6]), ev: ev };
      });
  }
  /** 判断の記録（判断が変わった／見た）。押された時だけ1行 */
  function decide(hubSs, classKey, item, action, memo, by) {
    var sh = hubSs.getSheetByName(DEC_SHEET);
    if (!sh) { sh = hubSs.insertSheet(DEC_SHEET); sh.getRange(1, 1, 1, DEC_HEAD.length).setValues([DEC_HEAD]); textCol(sh, 3); }
    sh.appendRow([new Date(), by || '', classKey, String(item.key), String(item.kind || ''), action === 'changed' ? '判断が変わった' : '見た', String(memo || '').slice(0, 500)]);
  }
  /** 判断済み・見た キー（直近 dismissDays 日。同じ週のキーは同じなので、次の週にまた条件に当たれば出る） */
  function decidedKeys(hubSs, now, days) {
    var sh = hubSs.getSheetByName(DEC_SHEET), out = {};
    if (!sh || sh.getLastRow() < 2) return out;
    var since = (now || Date.now()) - (days || active(hubSs).dismissDays) * 86400000;
    sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
      var t = r[0] instanceof Date ? r[0].getTime() : new Date(r[0]).getTime();
      if (!isNaN(t) && t >= since) out[String(r[3])] = true;
    });
    return out;
  }

  /* ---------- 所有者が変えた値（rules シート） ---------- */

  function getPath(o, path) { return path.split('.').reduce(function (x, k) { return x == null ? undefined : x[k]; }, o); }
  function setPath(o, path, v) { var ks = path.split('.'), x = o; for (var i = 0; i < ks.length - 1; i++) x = x[ks[i]]; x[ks[ks.length - 1]] = v; }
  function specOf(path) { for (var i = 0; i < SPEC.length; i++) if (SPEC[i].path === path) return SPEC[i]; return null; }
  /** 値を確かめる。返す：数（直した値）か null（使えない値） */
  function clean(spec, v) {
    var x = typeof v === 'number' ? v : Number(String(v == null ? '' : v).trim());
    if (String(v).trim() === '' || !isFinite(x)) return null;
    if (spec.int) x = Math.round(x);
    if (x < spec.min - 1e-9 || x > spec.max + 1e-9) return null;
    return x;
  }
  /**
   * 初期値に {項目: 値} を重ねた規則（使えない値・知らない項目は捨てる）。
   * 返す：{ rules, bad: [項目] }
   */
  function withValues(values) {
    var r = JSON.parse(JSON.stringify(RULES)), bad = [];
    Object.keys(values || {}).forEach(function (path) {
      var sp = specOf(path), x = sp ? clean(sp, values[path]) : null;
      if (x == null) { bad.push(path); return; }
      setPath(r, path, x);
    });
    return { rules: r, bad: bad };
  }
  /** 所有者が変えた値（rules シート）。{ 項目: 値 }。初期値と同じ行は返さない */
  function savedValues(hubSs) {
    var sh = hubSs.getSheetByName(RULE_SHEET), out = {};
    if (!sh || sh.getLastRow() < 2) return out;
    sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) {
      var path = String(r[0] || '').trim(), sp = specOf(path);
      if (!sp || r[1] === '' || r[1] == null) return;
      var x = clean(sp, r[1]);
      if (x != null && x !== getPath(RULES, path)) out[path] = x;
    });
    return out;
  }
  /** いま効いている規則（初期値＋rules シート）。シートの使えない値は無視する（初期値のまま） */
  function active(hubSs) { return withValues(savedValues(hubSs)).rules; }
  /**
   * 所有者が値を保存する。values：{ 項目: 値 }（初期値に戻す項目は値を空にする）。
   * 使えない値が1つでもあれば何も保存しない。返す：保存後の { 項目: 値 }
   */
  function saveValues(hubSs, values, by) {
    var cur = savedValues(hubSs), next = {};
    Object.keys(cur).forEach(function (k) { next[k] = cur[k]; });
    var bad = [];
    Object.keys(values || {}).forEach(function (path) {
      var sp = specOf(path);
      if (!sp) { bad.push(path); return; }
      var v = values[path];
      if (v === '' || v == null) { delete next[path]; return; }
      var x = clean(sp, v);
      if (x == null) { bad.push(path); return; }
      if (x === getPath(RULES, path)) delete next[path]; else next[path] = x;
    });
    if (bad.length) throw new Error('使えない値です：' + bad.map(function (p) { var sp = specOf(p); return sp ? sp.label : p; }).join('・'));
    var sh = hubSs.getSheetByName(RULE_SHEET) || hubSs.insertSheet(RULE_SHEET), now = new Date();
    var old = {};
    if (sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 6).getValues().forEach(function (r) { old[String(r[0])] = r; });
    var rows = [RULE_HEAD].concat(SPEC.map(function (sp) {
      var has = Object.prototype.hasOwnProperty.call(next, sp.path), o = old[sp.path];
      var changed = (has ? next[sp.path] : '') !== (o ? (o[1] === '' ? '' : Number(o[1])) : '');
      return [sp.path, has ? next[sp.path] : '', getPath(RULES, sp.path), sp.label + '（' + sp.unit + (sp.scale !== 1 ? '・' + sp.scale + '倍して表示' : '') + '）',
        changed ? now : (o ? o[4] : ''), changed ? String(by || '') : (o ? o[5] : '')];
    }));
    sh.clearContents();
    sh.getRange(1, 1, rows.length, RULE_HEAD.length).setValues(rows);
    return next;
  }
  /** 今週の3件を計算し直して now3 に置く（毎晩・所有者が保存した時）。返す：{ 学級: [...] } */
  function refresh(hubSs, fy, roster, cats, today) {
    var R = active(hubSs);
    var by = compute(LbFacts.read(hubSs, fy), roster, cats, today, decidedKeys(hubSs, null, R.dismissDays), R);
    store(hubSs, by);
    return by;
  }

  return { RULES: RULES, SPEC: SPEC, KIND_NAME: KIND_NAME, specOf: specOf, getPath: getPath, setPath: setPath, withValues: withValues, savedValues: savedValues, active: active, saveValues: saveValues, refresh: refresh, LABEL: LABEL, KIND_RANK: KIND_RANK, compute: compute, candidates: candidates, index: index, classMap: classMap, weekOfDay: weekOfDay, sum: sum, weeksBack: weeksBack, describe: describe, store: store, read: read, decide: decide, decidedKeys: decidedKeys };
})();

// ===== src/server/Directives.gs =====
/**
 * Directives.gs — 指示（LbDirectives）：先生が今週の3件から「手を打つ」と、アプリの練習の出題が変わる
 *
 * 正本は learning-base。設計：`-` リポジトリ principles/learning-app-foundation.md §6・§16
 *
 * 決定（2026-11-10）
 * - 種類は weight（練習の出題に重みを付ける）だけ。アプリの目録の directives に 'weight' があるアプリだけが受け取る
 * - 効かせるのは練習だけ。本番の出題は変えない（本番の記録で指示の前と後を同じ条件で比べるため）
 * - 練習の「ぜんぶ」で、指示した技能の問題を半分混ぜる（アプリが WEIGHT_SHARE を使う）
 * - 児童の画面の「★ おすすめ」は、先生が指示ごとに選んだ時だけ（既定は出さない）。理由・先生の名前は出さない
 * - 期間（1週／2週）が終わった翌朝、本番の記録で結果を出す：対象の児童の変化から、同じ学年で指示を受けていない児童の変化を引く。
 *   本番が10問未満なら「数が少ない」とだけ出す（人数も期間も小さいので、差は目安）
 *
 * ハブの directives シート：1行＝1つの指示（対象の児童は複数のことがある）
 */
var LbDirectives = (function () {
  var SHEET = 'directives';
  var HEAD = ['ID', '作成日', '教師', '学級', '学習者ID', 'アプリ', '技能', 'から', 'まで', '見せる', '元のキー', '状態', '結果', '結果の日'];
  var C = {}; HEAD.forEach(function (h, i) { C[h] = i; });
  var TEXT_COLS = [1, 4, 8, 9, 14];   // ID・学級・から・まで・結果の日（日付・3-1 に化けないように）
  var DAYS = [7, 14], WEIGHT_SHARE = 0.5, MIN_N = 10, BEFORE_WEEKS = 4, RESULT_DAYS = 14, CACHE_SEC = 600;
  var day = LbSheets.day, ymd = LbSheets.ymd, clsCell = LbSheets.clsCell;

  function addDays(d, k) { return day(new Date(new Date(d + 'T12:00:00+09:00').getTime() + k * 86400000)); }
  function bool(v) { return v === true || String(v).toUpperCase() === 'TRUE'; }

  /** 全部の行（{ row: シートの行番号, id, … }） */
  function all(hub) {
    var sh = hub.getSheetByName(SHEET);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues().map(function (r, i) {
      var res = null;
      try { res = r[C['結果']] ? JSON.parse(String(r[C['結果']])) : null; } catch (e) { res = null; }
      return { row: i + 2, id: String(r[C.ID]), at: r[C['作成日']], by: String(r[C['教師']]), classKey: clsCell(r[C['学級']]),
        lids: String(r[C['学習者ID']]).split(',').filter(Boolean), app: String(r[C['アプリ']]), skill: String(r[C['技能']]),
        from: ymd(r[C['から']]), to: ymd(r[C['まで']]), show: bool(r[C['見せる']]), fromKey: String(r[C['元のキー']]),
        state: String(r[C['状態']]), result: res, resultDay: ymd(r[C['結果の日']]) };
    });
  }
  function bump() { try { CacheService.getScriptCache().put('lbdir:ver', Utilities.getUuid(), 21600); } catch (e) {} }   // 同じミリ秒に2回変えても別の印になるように
  function ver() { try { return CacheService.getScriptCache().get('lbdir:ver') || '0'; } catch (e) { return '0'; } }

  /**
   * 指示を作る。o：{ classKey, lids: [学習者ID], app, skill, days: 7|14, show, fromKey }。返す：作った指示
   * 期間は今日から days 日（今日を含む）
   */
  function create(hub, o, by, today) {
    today = today || day();
    var lids = (o.lids || []).map(String).filter(function (l) { return /^[A-Za-z0-9]{1,20}$/.test(l); });
    if (!lids.length) throw new Error('指示の対象の児童がいません');
    if (!o.app || !o.skill) throw new Error('指示の技能がありません');
    var days = Number(o.days);
    if (DAYS.indexOf(days) < 0) throw new Error('期間は1週か2週です');
    var id = 'D' + today.replace(/-/g, '') + Utilities.getUuid().replace(/-/g, '').slice(0, 6);
    var d = { id: id, classKey: String(o.classKey), lids: lids, app: String(o.app), skill: String(o.skill), from: today, to: addDays(today, days - 1),
      show: !!o.show, fromKey: String(o.fromKey || ''), state: '有効' };
    var sh = LbSheets.sheet(hub, SHEET, HEAD, TEXT_COLS);
    var row = []; row[C.ID] = id; row[C['作成日']] = new Date(); row[C['教師']] = String(by || ''); row[C['学級']] = d.classKey;
    row[C['学習者ID']] = lids.join(','); row[C['アプリ']] = d.app; row[C['技能']] = d.skill; row[C['から']] = d.from; row[C['まで']] = d.to;
    row[C['見せる']] = d.show; row[C['元のキー']] = d.fromKey; row[C['状態']] = '有効'; row[C['結果']] = ''; row[C['結果の日']] = '';
    sh.appendRow(row);
    bump();
    return d;
  }
  function setCells(hub, d, vals) {
    var sh = hub.getSheetByName(SHEET);
    Object.keys(vals).forEach(function (h) { sh.getRange(d.row, C[h] + 1).setValue(vals[h]); });
  }
  /** 指示をやめる（有効なものだけ）。classKey が違えば変えない */
  function end(hub, id, classKey) {
    var d = all(hub).filter(function (x) { return x.id === String(id); })[0];
    if (!d) throw new Error('もう ない指示です');
    if (d.classKey !== String(classKey)) throw new Error('この学級の指示ではありません');
    if (d.state !== '有効') return false;
    setCells(hub, d, { '状態': '取消' });
    bump();
    return true;
  }
  function find(hub, id) { return all(hub).filter(function (x) { return x.id === String(id); })[0] || null; }

  /** その学級の、いま効いている指示 */
  function active(hub, classKey, today) {
    today = today || day();
    return all(hub).filter(function (d) { return d.classKey === classKey && d.state === '有効' && d.from <= today && today <= d.to; });
  }
  /**
   * その児童がいま受けている指示（アプリが練習の出題で使う）。[{ id, skill, show }]。
   * 練習は1問ごとに呼ばれるので、児童ごとに10分覚えておく（指示を作る・やめると覚えた分は使わなくなる）
   */
  function forLearner(hub, lid, app, today) {
    today = today || day();
    var key = 'lbdir|' + ver() + '|' + today + '|' + lid + '|' + app, c = null;
    try { c = CacheService.getScriptCache(); var hit = c.get(key); if (hit) return JSON.parse(hit); } catch (e) { c = null; }
    var out = all(hub).filter(function (d) { return d.state === '有効' && d.app === app && d.lids.indexOf(lid) >= 0 && d.from <= today && today <= d.to; })
      .map(function (d) { return { id: d.id, skill: d.skill, show: d.show }; });
    try { if (c) c.put(key, JSON.stringify(out), CACHE_SEC); } catch (e) {}
    return out;
  }

  /* ---------- 結果（期間が終わった翌朝） ---------- */

  function sumOf(acc, lids, app, skill, weeks) {
    var list = [];
    for (var k in acc) { var f = acc[k]; if (f.app === app && f.skill === skill && lids[f.lid] && weeks.indexOf(f.week) >= 0) list.push(f); }
    return LbFacts.combine(list);
  }
  function weeksBetween(from, to) {
    var out = [], w = LbFacts.weekOf(new Date(from + 'T12:00:00+09:00')), last = LbFacts.weekOf(new Date(to + 'T12:00:00+09:00'));
    while (w <= last) { out.push(w); w = LbFacts.addWeeks(w, 1); }
    return out;
  }
  /**
   * 1つの指示の結果（純粋な計算）。acc：集計（本番だけ）／roster：名簿。
   * 前＝始めた週の前の4週、期間中＝始めた週から終えた週まで。比べる相手＝同じ学年で、指示の対象ではなく、その技能を前と期間中の両方で解いた児童
   */
  function measure(d, acc, roster) {
    var w0 = LbFacts.weekOf(new Date(d.from + 'T12:00:00+09:00')), during = weeksBetween(d.from, d.to), before = [];
    for (var i = BEFORE_WEEKS; i >= 1; i--) before.push(LbFacts.addWeeks(w0, -i));
    var grade = Number(String(d.classKey).split('-')[0]), tgt = {}, others = {};
    d.lids.forEach(function (l) { tgt[l] = true; });
    roster.forEach(function (r) { if (r.lid && r.grade === grade && !tgt[r.lid]) others[r.lid] = true; });
    var tb = LbFacts.stats(sumOf(acc, tgt, d.app, d.skill, before)), td = LbFacts.stats(sumOf(acc, tgt, d.app, d.skill, during));
    var both = {};
    Object.keys(others).forEach(function (l) {
      var one = {}; one[l] = true;
      if (sumOf(acc, one, d.app, d.skill, before).n && sumOf(acc, one, d.app, d.skill, during).n) both[l] = true;
    });
    var ob = LbFacts.stats(sumOf(acc, both, d.app, d.skill, before)), od = LbFacts.stats(sumOf(acc, both, d.app, d.skill, during));
    return { enough: tb.n >= MIN_N && td.n >= MIN_N, nBefore: tb.n, nDuring: td.n, accBefore: tb.acc, accDuring: td.acc, msBefore: tb.gmMs, msDuring: td.gmMs,
      others: Object.keys(both).length, oAccBefore: ob.acc, oAccDuring: od.acc, oMsBefore: ob.gmMs, oMsDuring: od.gmMs };
  }
  /** 毎晩：期間が終わった指示の結果を出す。返す：結果を出した数 */
  function evaluate(hub, acc, roster, today) {
    today = today || day();
    var n = 0;
    all(hub).forEach(function (d) {
      if (d.state !== '有効' || d.to >= today) return;
      setCells(hub, d, { '状態': '終了', '結果': JSON.stringify(measure(d, acc, roster)), '結果の日': today });
      n++;
    });
    if (n) bump();
    return n;
  }
  /** 結果の一文（先生の画面に出す。名前は含めない） */
  function describe(r) {
    if (!r) return '';
    if (!r.enough) return '本番の記録が少ないので比べられません（前の4週 ' + r.nBefore + '問・期間中 ' + r.nDuring + '問。' + MIN_N + '問ずつ要ります）';
    var pct = function (x) { return x == null ? '—' : Math.round(x * 100) + '%'; }, sec = function (x) { return x ? (x / 1000).toFixed(1) + '秒' : '—'; };
    var pt = function (a, b) { return a == null || b == null ? '—' : ((b - a) >= 0 ? '+' : '') + Math.round((b - a) * 100) + 'ポイント'; };
    var s = '正答率 ' + pct(r.accBefore) + ' → ' + pct(r.accDuring) + '・時間 ' + sec(r.msBefore) + ' → ' + sec(r.msDuring);
    s += r.others ? '（同じ学年のほかの児童 ' + r.others + '人は正答率 ' + pt(r.oAccBefore, r.oAccDuring) + '）' : '（比べる相手の児童がいません）';
    return s + '。本番の記録で、前の4週と期間中を比べた目安です';
  }
  /** その学級の、まだ見ていない結果（出してから14日まで）。dismissed：見たキー（'result|ID'） */
  function results(hub, classKey, today, dismissed) {
    today = today || day();
    var since = addDays(today, -RESULT_DAYS);
    return all(hub).filter(function (d) {
      return d.classKey === classKey && d.state === '終了' && d.result && d.resultDay >= since && !(dismissed || {})['result|' + d.id];
    });
  }

  return { SHEET: SHEET, DAYS: DAYS, WEIGHT_SHARE: WEIGHT_SHARE, MIN_N: MIN_N, all: all, find: find, create: create, end: end, active: active,
    forLearner: forLearner, measure: measure, evaluate: evaluate, describe: describe, results: results };
})();

// ===== src/server/Telemetry.gs =====
/**
 * Telemetry.gs — 観察では見えないものを自動で集める（LbTelemetry）
 *
 * 正本は learning-base。設計：`-` リポジトリ principles/learning-app-foundation.md §15、手順：docs/tuning-log.md
 * 改善の入力の主役は観察の報告と画面写真。ここで集めるのは次だけ（決定 2026-11-10）：
 *   - 失敗：サーバーの失敗と画面の JavaScript の失敗（どこで・エラー文。メール・ID・長い数字は伏せる）
 *   - 実機の速さ：サーバーの処理時間と、開いてから表示までの往復（端末のメモリ 4GB以下／8GB 別）
 *   - 始めるまで：児童がホームを開いてから最初のページを開くまでの時間と経路、教科の行き止まり（直した時に効いたかを比べる）
 * 1つ起きるたびにスクリプトのプロパティに足す（シートに書くと遅いので）。プロパティは日付と番号（0〜15、くじ）ごとに分け、
 * 同じ瞬間に2人が同じ所へ書く確率を下げる（重なると1回分落ちる。目安の数）。毎晩、前日までの分を usage シートに1日1行でまとめる。
 */
var LbTelemetry = (function () {
  var PFX = 'LB_U|', SHARDS = 16;
  var USAGE = 'usage', USAGE_HEAD = ['日付', '区分', '出来事', '回数'];
  var SPEED = { srv: [[1000, '1秒未満'], [2000, '1〜2秒'], [4000, '2〜4秒'], [Infinity, '4秒以上']],
    rt: [[2000, '2秒未満'], [4000, '2〜4秒'], [8000, '4〜8秒'], [Infinity, '8秒以上']],
    page: [[300, '0.3秒未満'], [700, '0.3〜0.7秒'], [1500, '0.7〜1.5秒'], [3000, '1.5〜3秒'], [Infinity, '3秒以上']],   // アプリのページを作る（GAS の中）
    start: [[5000, '5秒未満'], [10000, '5〜10秒'], [20000, '10〜20秒'], [Infinity, '20秒以上']] };
  var PATHS = { now: 'いまの学習', tile: '教科のタイル', subject: '教科の中' };
  var MAX_KEYS = 80;   // 1つのプロパティに置く出来事の種類の上限（エラー文が大量に違う時、9KB を越えないように）

  var day = LbSheets.day, ymd = LbSheets.ymd, sheet = LbSheets.sheet;
  function bucket(ms, edges) { for (var i = 0; i < edges.length; i++) if (ms < edges[i][0]) return edges[i][1]; return edges[edges.length - 1][1]; }
  function cleanName(s) { return String(s == null ? '' : s).replace(/[|\r\n\t]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 120); }
  /** エラー文を記録に使える形に（メール・学習者ID・6桁以上の数は伏せる。80字まで） */
  function errText(e) {
    return cleanName(String(e && e.message != null ? e.message : e))
      .replace(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+/g, '＜メール＞').replace(/\bL[0-9A-Za-z]{10}\b/g, '＜ID＞').replace(/\d{6,}/g, '＜数＞').slice(0, 80);
  }
  /** 端末のメモリ（navigator.deviceMemory。Chrome は 0.25〜8 に丸めて返す）→ 区分 */
  function memClass(m) { m = Number(m); return !m ? '不明' : m <= 4 ? '4GB以下' : '8GB'; }

  /* ---------- 使われ方 ---------- */

  /**
   * 出来事を数える（1回の呼び出しで1回だけ書く）。失敗しても画面の動きを止めない。
   * role：child / teacher / guest / none / -（不明）。events：'boot' や ['boot', 'srv:1秒未満']
   */
  function count(role, events) {
    try {
      var list = (Array.isArray(events) ? events : [events]).filter(Boolean);
      if (!list.length) return;
      var p = PropertiesService.getScriptProperties(), key = PFX + day() + '|' + Math.floor(Math.random() * SHARDS);
      var o = {};
      try { o = JSON.parse(p.getProperty(key) || '{}') || {}; } catch (e) { o = {}; }
      list.forEach(function (ev) {
        var k = cleanName(role || '-') + '|' + cleanName(ev);
        if (!(k in o) && Object.keys(o).length >= MAX_KEYS) k = cleanName(role || '-') + '|その他';
        o[k] = (o[k] || 0) + 1;
      });
      p.setProperty(key, JSON.stringify(o));
    } catch (e) { /* 数えられなくても動く */ }
  }
  function bucketOf(kind, ms) { return bucket(Number(ms) || 0, SPEED[kind]); }
  function speed(kind, ms) { return kind + ':' + bucket(Number(ms) || 0, SPEED[kind]); }
  /** 失敗の出来事の名前：err:どこで:エラー文 */
  function err(where, e) { return 'err:' + cleanName(where).slice(0, 40) + ':' + errText(e); }
  /**
   * ホームを開いた時に画面が送る、前回分の記録（呼び出しを増やさない）から出来事を作る。
   * o: { lastMs, mem, start: { path, ms }, dead }。児童の「始めるまで」「行き止まり」は学年ごと
   */
  function bootEvents(role, grade, o) {
    o = o || {};
    var ev = [];
    if (Number(o.lastMs) > 0) ev.push('rt:' + memClass(o.mem) + ':' + bucket(Number(o.lastMs), SPEED.rt));
    if (role === 'child' && grade) {
      var st = o.start || {};
      if (PATHS[st.path] && Number(st.ms) > 0) ev.push('start:' + grade + '年:' + PATHS[st.path] + ':' + bucket(Number(st.ms), SPEED.start));
      var d = Math.min(Number(o.dead) || 0, 20);
      for (var i = 0; i < d; i++) ev.push('deadend:' + grade + '年');
    }
    return ev;
  }

  /** プロパティにある分（日付 → { 区分|出来事: 回数 }）。beforeDay を渡すとその日より前だけ */
  function pending(beforeDay) {
    var all = PropertiesService.getScriptProperties().getProperties() || {}, out = {}, keys = [];
    Object.keys(all).forEach(function (k) {
      if (k.indexOf(PFX) !== 0) return;
      var d = k.split('|')[1];
      if (beforeDay && d >= beforeDay) return;
      var o = {};
      try { o = JSON.parse(all[k]) || {}; } catch (e) { o = {}; }
      var to = out[d] || (out[d] = {});
      Object.keys(o).forEach(function (e) { to[e] = (to[e] || 0) + (Number(o[e]) || 0); });
      keys.push(k);
    });
    return { byDay: out, keys: keys };
  }
  /** 毎晩：前日までの分を usage シートへ（1日×区分×出来事で1行）。書いてから消す（落ちても数え落としより二重の方が気づける） */
  function flush(hub, today) {
    var pd = pending(today || day()), rows = [];
    Object.keys(pd.byDay).sort().forEach(function (d) {
      Object.keys(pd.byDay[d]).sort().forEach(function (e) { var i = e.indexOf('|'); rows.push([d, e.slice(0, i), e.slice(i + 1), pd.byDay[d][e]]); });
    });
    if (rows.length) {
      var sh = sheet(hub, USAGE, USAGE_HEAD, [1]);
      sh.getRange(sh.getLastRow() + 1, 1, rows.length, USAGE_HEAD.length).setValues(rows);
    }
    var p = PropertiesService.getScriptProperties();
    pd.keys.forEach(function (k) { p.deleteProperty(k); });
    return rows.length;
  }
  /** sinceDay 以降の使われ方（シート＋まだプロパティにある分）。{ 日付: { 区分|出来事: 回数 } } */
  function usage(hub, sinceDay) {
    var out = {};
    function add(d, e, n) { if (d < sinceDay) return; var o = out[d] || (out[d] = {}); o[e] = (o[e] || 0) + n; }
    var sh = hub.getSheetByName(USAGE);
    if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) { add(ymd(r[0]), String(r[1]) + '|' + String(r[2]), Number(r[3]) || 0); });
    var pd = pending(null).byDay;
    Object.keys(pd).forEach(function (d) { Object.keys(pd[d]).forEach(function (e) { add(d, e, pd[d][e]); }); });
    return out;
  }

  /** 直近7日の失敗の件数（月曜のメールに1行） */
  function errorCount(hub, today) {
    var since = day(new Date(new Date((today || day()) + 'T12:00:00+09:00').getTime() - 6 * 86400000)), u = usage(hub, since), n = 0;
    Object.keys(u).forEach(function (d) { Object.keys(u[d]).forEach(function (e) { if (/\|(err|js|client):/.test(e)) n += u[d][e]; }); });
    return n;
  }

  return { cleanName: cleanName, count: count, speed: speed, bucketOf: bucketOf, err: err, errText: errText, memClass: memClass, bootEvents: bootEvents, errorCount: errorCount,
    pending: pending, flush: flush, usage: usage };
})();

// ===== src/server/Tuning.gs =====
/**
 * Tuning.gs — 閾値を見直す材料（LbTuning）。所有者の画面の中だけで見る（児童の学習状態なので、書き出しには入れない）
 *
 * 正本は learning-base。今週の3件の規則と値は Alerts.gs（RULES・SPEC・ハブの rules）。ここはそれを数え比べるだけ：
 *   - 出た記録（now3_log）と先生の反応（decisions）を週×種類で
 *   - 閾値を1つずつ変えた時・入れた値の時の候補の数
 *   - 規則が見ている値の散らばり（人数は5人未満を伏せる）
 */
var LbTuning = (function () {
  var MIN_CELL = 5;
  var LOG = 'now3_log', LOG_HEAD = ['週', '学級', 'キー', '種類', '初めて出た日'];
  var day = LbSheets.day, ymd = LbSheets.ymd, sheet = LbSheets.sheet;
  /** 人数の欄：0 はそのまま、1〜4 は「5人未満」 */
  function people(n) { return !n ? '0' : n < MIN_CELL ? MIN_CELL + '人未満' : String(n); }

  /* ---------- 今週の3件の働き ---------- */

  /** 毎晩：画面に出した項目を now3_log に残す（同じキーは1回だけ。now3 は毎晩入れ替わるので、出たことの記録はここにしか残らない） */
  function logAlerts(hub, byClass, today) {
    var sh = sheet(hub, LOG, LOG_HEAD, [1, 2, 5]), have = {};
    if (sh.getLastRow() >= 2) sh.getRange(2, 3, sh.getLastRow() - 1, 1).getValues().forEach(function (r) { have[String(r[0])] = true; });
    var rows = [];
    Object.keys(byClass).sort().forEach(function (cls) {
      byClass[cls].forEach(function (x) { if (!have[x.key]) { have[x.key] = true; rows.push([x.week, cls, x.key, x.kind, today || day()]); } });
    });
    if (rows.length) sh.getRange(sh.getLastRow() + 1, 1, rows.length, LOG_HEAD.length).setValues(rows);
    return rows.length;
  }
  /** 週×種類：出た・判断が変わった・見た・押されていない（直近 weeks 週） */
  function performance(hub, today, weeks) {
    var w0 = LbAlerts.weekOfDay(today), from = LbFacts.addWeeks(w0, -((weeks || 8) - 1));
    var dec = {}, dsh = hub.getSheetByName('decisions');
    if (dsh && dsh.getLastRow() >= 2) dsh.getRange(2, 1, dsh.getLastRow() - 1, 6).getValues().forEach(function (r) {
      var k = String(r[3]), a = String(r[5]) === '判断が変わった' ? 'changed' : 'seen';
      if (dec[k] !== 'changed') dec[k] = a;
    });
    var by = {}, sh = hub.getSheetByName(LOG);
    if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
      var w = ymd(r[0]), kind = String(r[3]);
      if (w < from || w > w0) return;
      var o = by[w + '|' + kind] || (by[w + '|' + kind] = { week: w, kind: kind, fired: 0, changed: 0, seen: 0, open: 0 });
      o.fired++;
      o[dec[String(r[2])] || 'open']++;
    });
    return Object.keys(by).map(function (k) { return by[k]; })
      .sort(function (a, b) { return a.week < b.week ? 1 : a.week > b.week ? -1 : (LbAlerts.KIND_RANK[b.kind] || 0) - (LbAlerts.KIND_RANK[a.kind] || 0); });
  }

  /* ---------- 閾値を変えたら ---------- */

  function round(x) { return Math.round(x * 1000) / 1000; }
  /** 試す値：いまの値から step だけ上下（'x' は半分と1.5倍）。範囲の外と、いまの値と同じものは除く */
  function variants(sp, cur) {
    if (!sp.step) return [];
    var v = sp.step === 'x' ? [cur * 0.5, cur * 1.5] : [cur - sp.step, cur + sp.step];
    return v.map(function (x) { return sp.int ? Math.round(x) : round(x); })
      .filter(function (x, i, a) { return x >= sp.min - 1e-9 && x <= sp.max + 1e-9 && x !== cur && a.indexOf(x) === i; });
  }
  /** 規則で候補を数える（3件に切る前・判断済みも含む）。{ drop, klass, stall, classes } */
  function counter(acc, roster, cats, today) {
    var ix = LbAlerts.index(acc), clsOf = LbAlerts.classMap(roster), w0 = LbAlerts.weekOfDay(today);
    return function (rules) {
      var c = { drop: 0, klass: 0, stall: 0 }, cls = {};
      LbAlerts.candidates(ix, clsOf, cats, w0, rules).forEach(function (x) { c[x.kind]++; cls[x.cls] = true; });
      c.classes = Object.keys(cls).length;
      return c;
    };
  }
  /** いまの規則（base）と、項目を1つずつ上下に変えた時の候補の数。学校の中だけで見る */
  function sensitivity(acc, roster, cats, today, base) {
    base = base || LbAlerts.RULES;
    var run = counter(acc, roster, cats, today);
    var rows = [Object.assign({ rule: 'いまの値', label: 'いまの値', value: '', now: '' }, run(base))];
    LbAlerts.SPEC.forEach(function (sp) {
      var cur = LbAlerts.getPath(base, sp.path);
      variants(sp, cur).forEach(function (val) {
        var r = JSON.parse(JSON.stringify(base));
        LbAlerts.setPath(r, sp.path, val);
        rows.push(Object.assign({ rule: sp.path, label: sp.label, unit: sp.unit, scale: sp.scale, value: val, now: cur }, run(r)));
      });
    });
    return rows;
  }
  /** 所有者が画面で入れた値で数える（保存しない）。values は { 項目: 値 }（画面の表し方ではなく元の値）。返す：{ now, tried, bad } */
  function tryRules(acc, roster, cats, today, base, values) {
    var run = counter(acc, roster, cats, today), cur = {};
    LbAlerts.SPEC.forEach(function (sp) { cur[sp.path] = LbAlerts.getPath(base, sp.path); });
    Object.keys(values || {}).forEach(function (k) { cur[k] = values[k]; });
    var w = LbAlerts.withValues(cur);
    return { now: run(base), tried: run(w.rules), bad: w.bad };
  }

  /* ---------- 記録の分布（人数は5人未満を伏せる） ---------- */

  /** 値 → 区間の名前。edges は [上限, 名前] の昇順（最後は Infinity） */
  function bin(x, edges) { for (var i = 0; i < edges.length; i++) if (x < edges[i][0]) return edges[i][1]; return edges[edges.length - 1][1]; }
  var BINS = {
    dropAcc: [[0, '上がった'], [5, '0〜5'], [10, '5〜10'], [15, '10〜15'], [20, '15〜20'], [Infinity, '20以上']],
    dropTime: [[0.9, '0.9倍未満'], [1.1, '0.9〜1.1倍'], [1.25, '1.1〜1.25倍'], [1.5, '1.25〜1.5倍'], [Infinity, '1.5倍以上']],
    stallAcc: [[-5, '-5未満'], [0, '-5〜0'], [2, '0〜2'], [5, '2〜5'], [Infinity, '5以上']],
    stallTime: [[0.9, '0.9倍未満'], [0.97, '0.9〜0.97倍'], [1.03, '0.97〜1.03倍'], [Infinity, '1.03倍以上']],
    klassShare: [[0.3, '3割未満'], [0.5, '3〜5割'], [0.7, '5〜7割'], [Infinity, '7割以上']]
  };
  /**
   * 規則が見ている値が、全校でどう散らばっているか（閾値がどこを切っているかを見るため）。
   * 児童の数は区間ごとに数え（同じ児童が別の技能で別の区間に入ることはある）、5人未満は伏せる。合計は書かない（引き算で伏せた欄が分かるため）
   */
  function distributions(acc, roster, cats, today, rules) {
    var R = rules || LbAlerts.RULES, ix = LbAlerts.index(acc), clsOf = LbAlerts.classMap(roster), w0 = LbAlerts.weekOfDay(today);
    var sets = {}; Object.keys(BINS).forEach(function (k) { sets[k] = {}; BINS[k].forEach(function (b) { sets[k][b[1]] = {}; }); });
    var grade = {}, groups = {};
    roster.forEach(function (r) { if (r.lid && r.grade) grade[r.grade] = grade[r.grade] || { week: {}, month: {}, n: 0 }; });
    Object.keys(ix).forEach(function (key) {
      var p = key.split('|'), lid = p[0], app = p[1], skill = p.slice(2).join('|'), byWeek = ix[key], cls = clsOf[lid];
      if (!cls) return;
      var g = grade[Number(cls.split('-')[0])];
      var now = LbAlerts.sum(byWeek, [w0]), month = LbAlerts.sum(byWeek, LbAlerts.weeksBack(w0, 0, 3));
      if (g && now.n) { g.week[lid] = true; g.n += now.n; }
      if (g && month.n) g.month[lid] = true;
      var base = LbAlerts.sum(byWeek, LbAlerts.weeksBack(w0, 1, R.drop.baseWeeks));
      if (now.n >= R.drop.weekMinN && base.n >= R.drop.baseMinN) {
        var sn = LbFacts.stats(now), sb = LbFacts.stats(base);
        sets.dropAcc[bin((sb.acc - sn.acc) * 100, BINS.dropAcc)][lid] = true;
        if (sn.gmMs && sb.gmMs) sets.dropTime[bin(sn.gmMs / sb.gmMs, BINS.dropTime)][lid] = true;
      }
      var st = R.stall, rec = LbAlerts.sum(byWeek, LbAlerts.weeksBack(w0, 0, st.weeks - 1)), prev = LbAlerts.sum(byWeek, LbAlerts.weeksBack(w0, st.weeks, 2 * st.weeks - 1));
      if (rec.n >= st.minN && prev.n >= st.minN && LbFacts.state(rec, LbCatalog.mastery(cats[app], skill)) !== '到達') {
        var sr = LbFacts.stats(rec), sp = LbFacts.stats(prev);
        sets.stallAcc[bin((sr.acc - sp.acc) * 100, BINS.stallAcc)][lid] = true;
        if (sr.gmMs && sp.gmMs) sets.stallTime[bin(sr.gmMs / sp.gmMs, BINS.stallTime)][lid] = true;
      }
      var two = LbAlerts.sum(byWeek, LbAlerts.weeksBack(w0, 0, R.klass.weeks - 1));
      if (two.n >= R.klass.kidMinN) { var gk = cls + '|' + app + '|' + skill, o = groups[gk] || (groups[gk] = { kids: 0, low: 0 }); o.kids++; if (LbFacts.stats(two).acc < R.klass.accBelow) o.low++; }
    });
    var hist = {};
    Object.keys(BINS).forEach(function (k) { if (k !== 'klassShare') hist[k] = BINS[k].map(function (b) { return [b[1], people(Object.keys(sets[k][b[1]]).length)]; }); });
    // 学級でつまずき：学級×技能のまとまりの数（児童の数ではないので伏せない）。取り組んだ児童が規則の人数に足りないまとまりは数えない
    var gc = {}; BINS.klassShare.forEach(function (b) { gc[b[1]] = 0; });
    Object.keys(groups).forEach(function (k) { var o = groups[k]; if (o.kids >= R.klass.minKids) gc[bin(o.low / o.kids, BINS.klassShare)]++; });
    hist.klassShare = BINS.klassShare.map(function (b) { return [b[1], String(gc[b[1]])]; });
    var grades = Object.keys(grade).map(Number).sort().map(function (g) {
      var o = grade[g], wk = Object.keys(o.week).length;
      return { grade: g, week: people(wk), month: people(Object.keys(o.month).length), n: wk >= MIN_CELL ? String(o.n) : '—' };
    });
    return { hist: hist, grades: grades };
  }

  /**
   * 閾値を見直す画面の材料（所有者だけ・学校の中だけ）。
   * o: { hub, today, roster, acc, cats }。返す：{ spec: [...], counts, sens, dist, perf }
   */
  function tuning(o) {
    var base = LbAlerts.active(o.hub), saved = LbAlerts.savedValues(o.hub);
    var spec = LbAlerts.SPEC.map(function (sp) {
      return { path: sp.path, kind: sp.kind, label: sp.label, unit: sp.unit, scale: sp.scale, int: !!sp.int, min: sp.min, max: sp.max,
        value: LbAlerts.getPath(base, sp.path), def: LbAlerts.getPath(LbAlerts.RULES, sp.path), changed: Object.prototype.hasOwnProperty.call(saved, sp.path) };
    });
    var sens = sensitivity(o.acc, o.roster, o.cats, o.today, base);
    return { spec: spec, counts: sens[0], sens: sens.slice(1), dist: distributions(o.acc, o.roster, o.cats, o.today, base), perf: performance(o.hub, o.today, 8) };
  }

  return { MIN_CELL: MIN_CELL, people: people, logAlerts: logAlerts, performance: performance, variants: variants, sensitivity: sensitivity,
    tryRules: tryRules, distributions: distributions, tuning: tuning };
})();

// ===== src/server/Export.gs =====
/**
 * Export.gs — 先生の気づきと「失敗と速さ」の書き出し（LbExport）
 *
 * 正本は learning-base。所有者がコピーして Claude（私用 PC）に渡す。渡すのは学習BASE の使い勝手・機能性だけで、児童の学習状態は入れない。
 * 児童の名前・メール・学習者ID を書かない：気づきの名前は記号に置き換え（記号表はハブの pseudo_<年度> にだけある）、
 * 全文にも置き換えをかけ、最後に機械で確かめ、残っていれば文を返さない。先生のメールは「先生n」、学級は学年だけ。
 */
var LbExport = (function () {
  var FB = 'feedback', FB_HEAD = ['日時', '教師', '学級', '画面', '本文'];
  var CODE_HEAD = ['学習者ID・メール', '記号'];
  var day = LbSheets.day, sheet = LbSheets.sheet, usage = LbTelemetry.usage, cleanName = LbTelemetry.cleanName;

  /* ---------- 先生の気づき ---------- */

  function saveFeedback(hub, by, classKey, view, text) {
    text = String(text == null ? '' : text).trim().slice(0, 1000);
    if (!text) throw new Error('気づきが空です');
    var sh = sheet(hub, FB, FB_HEAD, [3, 4, 5]);
    sh.appendRow([new Date(), String(by || ''), String(classKey || ''), cleanName(view), text]);
  }
  function readFeedback(hub, sinceMs) {
    var sh = hub.getSheetByName(FB);
    if (!sh || sh.getLastRow() < 2) return [];
    return sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().map(function (r) {
      var t = r[0] instanceof Date ? r[0].getTime() : new Date(r[0]).getTime();
      return { t: t, by: String(r[1]), cls: String(r[2]), view: String(r[3]), text: String(r[4]) };
    }).filter(function (f) { return !isNaN(f.t) && f.t >= sinceMs && f.text; });
  }

  /* ---------- 記号（名前をかくす・気づきの置き換え） ---------- */

  /**
   * 今年度の記号表（ハブの pseudo_<年度>。学習者ID（教師はメール）→ 記号）。まだ記号の無い人にだけ振って足す。
   * 記号は乱数で振る（名前・番号・ID から導けない）。表はハブにだけ置く。
   */
  function codes(hub, fy, roster, teachers) {
    var name = 'pseudo_' + fy;
    function readEx() {
      var sh = hub.getSheetByName(name), ex = {};
      if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 2).getValues().forEach(function (r) { if (r[0] && r[1]) ex[String(r[0])] = String(r[1]); });
      return ex;
    }
    var ppl = roster.filter(function (r) { return r.lid && r.name; }).map(function (r) { return { id: r.lid, sei: r.sei, mei: r.mei, seiKana: r.seiKana, meiKana: r.meiKana }; })
      .concat((teachers || []).filter(function (t) { return t.mail && (t.sei || t.mei); }).map(function (t) { return { id: t.mail, sei: t.sei, mei: t.mei, seiKana: t.seiKana, meiKana: t.meiKana }; }));
    var ex = readEx();
    if (ppl.every(function (p) { return ex[p.id]; })) return LbPseudo.table(ppl, { existing: ex });
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      ex = readEx();
      var tbl = LbPseudo.table(ppl, { existing: ex });
      var rows = ppl.filter(function (p) { return !ex[p.id]; }).map(function (p) { return [p.id, tbl.codeOf[p.id]]; });
      if (rows.length) {
        var sh = sheet(hub, name, CODE_HEAD, [1, 2]);
        sh.getRange(sh.getLastRow() + 1, 1, rows.length, 2).setValues(rows);
      }
      return tbl;
    } finally { lock.releaseLock(); }
  }
  /* ---------- 改善用の書き出し ---------- */

  /**
   * 最後の確かめ：メール・学習者ID・名前（記号表の全表記）が残っていないか。
   * 返す：{ ok, problems: [文] }。名前は置き換えをもう一度かけて、当たる箇所が無いことで確かめる
   */
  function guard(text, tbl, roster) {
    var probs = [];
    if (/[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)+/.test(text)) probs.push('メールアドレスが残っています');
    var lids = 0;
    roster.forEach(function (r) { if (r.lid && text.indexOf(r.lid) >= 0) lids++; });
    if (lids) probs.push('学習者ID が ' + lids + ' 件 残っています');
    var again = LbPseudo.replace(text, tbl);
    if (again.hits.length) probs.push('名前が ' + again.hits.length + ' か所 残っています');
    return { ok: !probs.length, problems: probs };
  }

  function table(head, rows) {
    return '| ' + head.join(' | ') + ' |\n|' + head.map(function () { return '---'; }).join('|') + '|\n' +
      rows.map(function (r) { return '| ' + r.map(function (c) { return String(c).replace(/\|/g, '／').replace(/\n/g, ' '); }).join(' | ') + ' |'; }).join('\n');
  }

  /**
   * 「失敗と速さ」の書き出し（Markdown。所有者が Claude に渡す）。観察では見えないものだけ。児童の学習状態は入れない。
   * o: { hub, fy, today, ver, roster, teachers, settings: [{ classKey, hidden, now }], days }
   * 返す：{ ok, text（ok の時だけ）, problems, notes: [目で確かめてほしいこと（画面にだけ出す。書き出しには入れない）] }
   */
  function exportText(o) {
    var today = o.today || day(), days = o.days || 14;
    var sinceDay = day(new Date(new Date(today + 'T12:00:00+09:00').getTime() - (days - 1) * 86400000));
    var last7 = day(new Date(new Date(today + 'T12:00:00+09:00').getTime() - 6 * 86400000));
    var out = [], notes = [];
    out.push('# 学習BASE 失敗と速さ');
    out.push('書き出した日：' + today + '／版：' + (o.ver || '不明') + '／年度：' + o.fy + '／児童の学習状態は入れていません');

    var u = usage(o.hub, sinceDay), ev = {};
    Object.keys(u).forEach(function (d) {
      Object.keys(u[d]).forEach(function (e) { var x = ev[e] || (ev[e] = { a: 0, b: 0 }); if (d >= last7) x.a += u[d][e]; else x.b += u[d][e]; });
    });
    function pick(re) {
      return Object.keys(ev).filter(function (e) { return re.test(e.slice(e.indexOf('|') + 1)); }).sort().map(function (e) {
        var i = e.indexOf('|'); return { role: e.slice(0, i), name: e.slice(i + 1), a: ev[e].a, b: ev[e].b };
      });
    }
    var boots = pick(/^boot$/);
    out.push('\n開いた回数（分母）：' + (boots.length ? boots.map(function (r) { return r.role + ' ' + r.a + '（その前7日 ' + r.b + '）'; }).join('・') : 'まだ記録がありません'));

    var errs = pick(/^(err|js|client):|^その他$/);
    out.push('\n## 1. 失敗（直近7日と、その前の7日）\nerr＝サーバーの失敗（どこで:エラー文）／js＝画面の JavaScript の失敗／client＝画面の読み込みの失敗。メール・ID・長い数は伏せています');
    out.push(errs.length ? table(['区分', '失敗', '直近7日', 'その前7日'], errs.map(function (r) { return [r.role, r.name, r.a, r.b]; })) : '（ありません）');

    var sp = pick(/^(srv|rt):/);
    out.push('\n## 2. 速さ\nsrv＝サーバーでの処理時間（ホームを開く時）／rt＝開いてから表示までの往復（端末のメモリ別。前回分）');
    out.push(sp.length ? table(['区分', '速さ', '直近7日', 'その前7日'], sp.map(function (r) { return [r.role, r.name, r.a, r.b]; })) : '（まだ記録がありません）');

    var st = pick(/^(start|deadend):/);
    out.push('\n## 3. 始めるまで（児童。直した時に効いたかを比べる用）\nstart＝ホームを開いてから最初のページを開くまで（学年:経路:時間）／deadend＝教科に入って何も開かずに戻った回数');
    out.push(st.length ? table(['出来事', '直近7日', 'その前7日'], st.map(function (r) { return [r.name, r.a, r.b]; })) : '（まだ記録がありません）');

    var s = o.settings || [], saved = LbAlerts.savedValues(o.hub);
    var hidCls = s.filter(function (x) { return x.hidden > 0; }).length, nowCls = s.filter(function (x) { return x.now > 0; }).length;
    out.push('\n## 4. 先生の設定\n- 学級：' + s.length + '／かくしたページ：計 ' + s.reduce(function (a, x) { return a + x.hidden; }, 0) + ' 件（' + hidCls + ' 学級）' +
      '／いまの学習：計 ' + s.reduce(function (a, x) { return a + x.now; }, 0) + ' 件（' + nowCls + ' 学級）');
    out.push('- 閾値（所有者が初期値から変えたもの）：' + (Object.keys(saved).length ? Object.keys(saved).map(function (k) { return k + ' ' + LbAlerts.getPath(LbAlerts.RULES, k) + '→' + saved[k]; }).join('・') : 'なし'));

    // 気づき：先生のメールは「先生n」に、学級は学年だけに、文の中の名前は記号に
    var tbl = codes(o.hub, o.fy, o.roster, o.teachers);
    var fb = readFeedback(o.hub, new Date(sinceDay + 'T00:00:00+09:00').getTime()), tno = {}, tn = 0;
    out.push('\n## 5. 先生の気づき（直近' + days + '日。文の中の名前は記号〔…〕に置き換え済み）');
    if (!fb.length) out.push('（ありません）');
    fb.forEach(function (f) {
      if (!tno[f.by]) tno[f.by] = '先生' + (++tn);
      var r = LbPseudo.replace(f.text, tbl);
      r.skipped1.forEach(function (x) { notes.push('1文字の名前かもしれない「' + x.name + '」を置き換えていません（' + day(new Date(f.t)) + ' の気づき）'); });
      r.warn.forEach(function (x) { notes.push('「' + x.name + '」を名前として ' + x.count + ' か所 置き換えました。普通の言葉なら、元の文を言い換えてください'); });
      if (r.hits.length) notes.push(day(new Date(f.t)) + ' の気づきに児童・先生の名前がありました（記号に置き換え済み）。児童の学習のようすが書かれていないか読んでください');
      var g = String(f.cls).split('-')[0];
      out.push('- ' + day(new Date(f.t)) + '・' + tno[f.by] + '・' + (Number(g) ? g + '年' : '学級なし') + '・' + (f.view || '—') + '：' + r.text);
    });

    // 全体にも置き換えをかける（エラー文などに名前と同じ表記がある時のため）。置き換えた所は画面で知らせる
    var text = out.join('\n'), all = LbPseudo.replace(text, tbl);
    var fbStart = text.indexOf('\n## 5. ');
    all.hits.filter(function (h) { return h.start < fbStart; }).forEach(function (h) { notes.push('気づき以外の所で「' + h.from + '」を記号に置き換えました（エラー文などと重なっています）'); });
    text = all.text;
    var g = guard(text, tbl, o.roster);
    return { ok: g.ok, text: g.ok ? text : '', problems: g.problems, notes: notes.filter(function (v, i, a) { return a.indexOf(v) === i; }) };
  }
  return { saveFeedback: saveFeedback, readFeedback: readFeedback, codes: codes, guard: guard, exportText: exportText };
})();

// ===== src/server/Pages.gs =====
/**
 * Pages.gs — 学習BASE の入口（学習BASE → 教科 → ページ）と「いまの学習」
 *
 * 正本は learning-base。設計：`-` リポジトリ principles/learning-app-foundation.md §14「入口の階層」
 *
 * - ページの目録（catalog/pages.json）はリポジトリに置く。Claude が足す。教師はスプレッドシートで目録を作らない
 * - 教師が決めるのは学級ごとの「公開」と「いまの学習」だけ（ハブのシートに保存）
 * - 目録は公開のリポジトリにあり、児童名を含まない。画面（ブラウザ）が jsDelivr から直接読む
 * - このファイルは画面でも使う（web/pages.js は tools/build.cjs が作るこのファイルの写し）。
 *   判定の部分（validate・isOn・inPeriod・home・teacherView）は GAS の機能を使わずに書く（ブラウザでも動くように）
 *
 * 目録の形：
 * { version: 1, pages: [
 *   { id: 'tamath-kuku', subject: 'sansu', grades: [3], unit: 'かけ算', title: '九九 タイムアタック', ruby: 'くく タイムアタック',
 *     kind: 'app', app: 'tamath', params: { unit: 'kuku' }, order: 10, defaultOn: true },
 *   { id: 'rhythm-ondoku', subject: 'kokugo', grades: [1, 2, 3, 4, 5, 6], unit: '音読', title: 'リズムで音読', kind: 'page', defaultOn: false,
 *     src: { repo: 'sankisuguya-create/kanzi', path: 'rhythm/index.html', ver: '<コミット>' } },
 *     … 1ファイルで完結した HTML（…/exec?doc=<id>）。端末が jsDelivr から版で固定して読み、学習BASE の枠をそのページに置き換える（Platform.gs の docPage）。
 *       開けるのは利用者（sankisuguya-create）のリポジトリの .html だけ。記録・名簿には触れない
 *   { id: 'toi-board', subject: 'sogo', grades: [3], title: 'といボード', kind: 'link', linkId: 'toi-board' }
 *     … 別の GAS で動くもの。開く先の URL は公開の目録に書かず、学習BASE のデータの pages シート（キー＝linkId）の URL を使う
 * ] }
 */
var LbPages = (function () {
  /** 教科（並び順もこの順）。色では見分けない（教科は10以上あり、色で区別できるのは4つまで）。絵と名前で見分ける */
  var SUBJECTS = [
    { id: 'kokugo', label: '国語', ruby: 'こくご', low: 'こくご' },
    { id: 'shakai', label: '社会', ruby: 'しゃかい', low: 'しゃかい' },
    { id: 'sansu', label: '算数', ruby: 'さんすう', low: 'さんすう' },
    { id: 'rika', label: '理科', ruby: 'りか', low: 'りか' },
    { id: 'seikatsu', label: '生活', ruby: 'せいかつ', low: 'せいかつ' },
    { id: 'ongaku', label: '音楽', ruby: 'おんがく', low: 'おんがく' },
    { id: 'zuko', label: '図工', ruby: 'ずこう', low: 'ずこう' },
    { id: 'katei', label: '家庭', ruby: 'かてい', low: 'かてい' },
    { id: 'taiiku', label: '体育', ruby: 'たいいく', low: 'たいいく' },
    { id: 'gaikokugo', label: '外国語', ruby: 'がいこくご', low: 'えいご' },
    { id: 'dotoku', label: '道徳', ruby: 'どうとく', low: 'どうとく' },
    { id: 'sogo', label: '総合', ruby: 'そうごう', low: 'そうごう' },
    { id: 'other', label: 'その他', ruby: 'そのほか', low: 'そのほか' }
  ];
  var SUBJECT_IDS = SUBJECTS.map(function (s) { return s.id; });
  var NOW_MAX = 3;                       // いまの学習は3件まで（多いと「いま」が分からなくなる）
  var PUB_SHEET = 'class_pages', PUB_HEAD = ['学級', 'ページ', '公開', '更新', '教師'];
  var NOW_SHEET = 'now_learning', NOW_HEAD = ['学級', 'ページ', '順', 'から', 'まで', '更新', '教師', '場面'];   // 場面：目録の scenes の id（空＝最初から）。古い表（7列）もそのまま読める
  var ORDER_SHEET = 'class_order', ORDER_HEAD = ['学級', '教科', '並び', '更新', '教師'];   // 先生モードでドラッグした教科の中の並び
  var COLOR_SHEET = 'class_colors', COLOR_HEAD = ['学級', 'ページ', '色', '更新', '教師'];   // 先生モードで選んだタイルの色
  /** 単元ボタンの文字（学級ごと）：大きさ（m 自動＝枠に収まる大きさ／s 小／l 大／xl 特大。空＝一括の大きさに従う）と、改行する位置（題の何文字目の後ろか。3か所まで）。
   *  ページ '*' の行は学級の一括の大きさ（無ければ小） */
  var STYLE_SHEET = 'class_styles', STYLE_HEAD = ['学級', 'ページ', '大きさ', '改行', '更新', '教師'];
  var ROW_SHEET = 'class_rows', ROW_HEAD = ['学級', 'ページ', '更新', '教師'];   // 教科のページで、このページの前で行を改める
  var TEXT_SIZES = ['s', 'm', 'l', 'xl'];
  /** 改行の位置を整える（1〜60 の整数・重ならない・小さい順・3か所まで） */
  function cleanBreaks(br) {
    var seen = {};
    return (Array.isArray(br) ? br : String(br || '').split(',')).map(Number)
      .filter(function (n) { if (!(n >= 1 && n <= 60) || n !== Math.floor(n) || seen[n]) return false; seen[n] = 1; return true; })
      .sort(function (a, b) { return a - b; }).slice(0, 3);
  }
  /**
   * タイルの色（算数TA のハブ apps/hub/Code.gs の COLORS と同じ30色）：名前 → [地の色, 文字の色]。
   * 先生が学級ごとに選べる（無ければ学習BASE のデータの pages、移る間は算数TA の links の色）。色だけで見分けさせない（題を必ず出す）
   */
  var TILE_COLORS = {
    mint: ['#12C48B', '#052A1F'], blue: ['#2B4CF2', '#F0F3FF'], amber: ['#FFC400', '#2E2200'], red: ['#FF5C38', '#2C0A02'],
    purple: ['#6D4AE0', '#F3EEFF'], gray: ['#4A5568', '#EEF1F6'], lavender: ['#D3C9FB', '#1C152F'], olive: ['#696713', '#F6F6EB'],
    wine: ['#900D2A', '#F7F7F7'], cyan: ['#0DA2C6', '#1A1A1A'], rose: ['#DE5F99', '#2C101C'], teal: ['#13745F', '#EBF9F4'],
    brown: ['#964D0C', '#FEF3EC'], peach: ['#FCC1B6', '#2E100C'], lime: ['#9EB919', '#181E01'], aqua: ['#2CECF2', '#1A1A1A'],
    plum: ['#80146F', '#FCF1F9'], periwinkle: ['#6B89F9', '#121932'], ochre: ['#CB7E19', '#1A1A1A'], sky: ['#A8D8FB', '#001D2F'],
    orchid: ['#CE88F7', '#22132B'], peacock: ['#1C6E80', '#EBF8FC'], green: ['#057918', '#EFF8EF'], pink: ['#FEA4D2', '#2B101F'],
    mustard: ['#AA9117', '#1A1A1A'], leaf: ['#97EB79', '#0E2007'], apricot: ['#FDB171', '#2B1401'], coral: ['#FB8087', '#2E1012'],
    turquoise: ['#16A7A3', '#1A1A1A'], cobalt: ['#1468A3', '#EDF6FF']
  };
  /** 色の代わりに選べるもの：none＝いろなし（白い地・帯なし）。「教科の色」は何も選ばない（保存しない）こと */
  var NO_COLOR = 'none';
  function isColorKey(c) { return c === NO_COLOR || !!TILE_COLORS[c]; }

  /* ---------- 目録 ---------- */

  function validate(cat) {
    var e = [];
    if (!cat || !Array.isArray(cat.pages)) return ['pages がありません'];
    var seen = {};
    cat.pages.forEach(function (p, i) {
      var w = 'pages[' + i + ']（' + (p && p.id) + '）';
      if (!p || !/^[a-z0-9][a-z0-9-]*$/.test(String(p.id || ''))) { e.push(w + ' の id は英小文字・数字・-'); return; }
      if (seen[p.id]) e.push('id が重複: ' + p.id);
      seen[p.id] = true;
      if (SUBJECT_IDS.indexOf(p.subject) < 0) e.push(w + ' の教科が不明: ' + p.subject);
      if (!Array.isArray(p.grades) || !p.grades.length || p.grades.some(function (g) { return !(g >= 1 && g <= 6); })) e.push(w + ' の grades は 1〜6 の配列');
      if (!p.title) e.push(w + ' に title がありません');
      if (p.kind === 'app') {
        if (!/^[a-z][a-z0-9-]*$/.test(String(p.app || ''))) e.push(w + ' の app が不正');
        // linkId：アプリの準備ができるまでの開く先（移る間。pages シートのキー）
        if (p.linkId !== undefined && !/^[a-z0-9][a-z0-9-]*$/.test(String(p.linkId))) e.push(w + ' の linkId が不正');
      }
      else if (p.kind === 'page') {
        var s = p.src || {};
        if (!s.repo || !s.path || !/^[0-9a-f]{7,40}$|^v[\w.\-]+$/.test(String(s.ver || ''))) e.push(w + ' の src は repo・path・ver（コミットかタグ）');
      } else if (p.kind === 'link') {
        if (!/^[a-z0-9][a-z0-9-]*$/.test(String(p.linkId || ''))) e.push(w + ' の linkId（pages シートのキー）が不正');
      } else e.push(w + ' の kind は app・page・link');
      if (p.actAs != null && typeof p.actAs !== 'boolean') e.push(w + ' の actAs は true / false（代わりに取り組むに対応しているか）');
      if (p.terms != null && (typeof p.terms !== 'boolean' || p.kind !== 'app')) e.push(w + ' の terms は true / false（アプリの教師画面に「ようご」があるか。kind: app だけ）');
      if (p.scenes != null) { // 場面：いまの学習で先生が選べる、開き方の候補（kind: app だけ）。{ id, label, params }
        if (!Array.isArray(p.scenes) || p.kind !== 'app') e.push(w + ' の scenes は配列（kind: app だけ）');
        else p.scenes.forEach(function (c, k) {
          if (!c || !/^[a-z0-9][a-z0-9-]*$/.test(String(c.id || '')) || !c.label || typeof c.params !== 'object') e.push(w + ' の scenes[' + k + '] は id・label・params');
        });
      }
    });
    return e;
  }

  /* ---------- 学級の設定（教師が決める） ---------- */

  /**
   * 学級の設定。{ publish: { ページ: true/false }, now: [{ page, order, from, to }] }
   * 公開：書かれていないページは目録の defaultOn（省略時 true）に従う
   */
  function isOn(page, settings) {
    var v = settings && settings.publish ? settings.publish[page.id] : undefined;
    if (v === true || v === false) return v;
    return page.defaultOn !== false;
  }
  /** 'YYYY-MM-DD' の範囲に today が入るか（from・to は空なら無制限） */
  function inPeriod(n, today) {
    return (!n.from || String(n.from) <= today) && (!n.to || today <= String(n.to));
  }

  /**
   * 児童のホームに出すもの。
   * 返す：{ now: [ページ], subjects: [{ id, label, ruby, low, count }], bySubject: { 教科: [{ unit, pages: [ページ] }] } }
   * - その学年のページだけ・公開のページだけ
   * - いまの学習：期間内のもの・公開しているもの・学年が合うものを順に最大3件
   * - 教科：その学年に公開のページがある教科だけ。ページが1つだけの教科は only にそのページ（タイルから直接開く）
   */
  function home(cat, grade, settings, today) {
    var g = Number(grade);
    var vis = (cat.pages || []).filter(function (p) { return p.grades.indexOf(g) >= 0 && isOn(p, settings); });
    var byId = {}; vis.forEach(function (p) { byId[p.id] = p; });
    var now = ((settings && settings.now) || []).filter(function (n) { return byId[n.page] && inPeriod(n, today); })
      .sort(function (a, b) { return (a.order || 0) - (b.order || 0); })
      .slice(0, NOW_MAX).map(function (n) { return withScene(byId[n.page], n.scene); });
    var bySubject = {};
    vis.slice().sort(function (a, b) { return (a.order || 0) - (b.order || 0) || (a.title < b.title ? -1 : 1); }).forEach(function (p) {
      var units = bySubject[p.subject] || (bySubject[p.subject] = []);
      var u = units.filter(function (x) { return x.unit === (p.unit || ''); })[0];
      if (!u) { u = { unit: p.unit || '', pages: [] }; units.push(u); }
      u.pages.push(p);
    });
    var subjects = SUBJECTS.filter(function (s) { return bySubject[s.id]; }).map(function (s) {
      var count = bySubject[s.id].reduce(function (t, u) { return t + u.pages.length; }, 0);
      var o = { id: s.id, label: s.label, ruby: s.ruby, low: s.low, count: count };
      // 見せるページが1つだけの教科は、教科の画面を挟まずにそのページを開く（押す回数を1回減らす）
      if (count === 1) o.only = bySubject[s.id][0].pages[0];
      return o;
    });
    return { now: now, subjects: subjects, bySubject: bySubject };
  }

  /** いまの学習の場面：目録の scenes にある id だけ、ページの写しに scene を付ける（無い id は最初から） */
  function withScene(p, id) {
    if (!id || !Array.isArray(p.scenes) || !p.scenes.some(function (c) { return c.id === id; })) return p;
    var o = {}; for (var k in p) o[k] = p[k]; o.scene = id; return o;
  }

  /** 教師画面：その学年の全ページ（公開していないものも）と、いまの状態 */
  function teacherView(cat, grade, settings, today) {
    var g = Number(grade);
    var nowIds = ((settings && settings.now) || []).filter(function (n) { return inPeriod(n, today); }).map(function (n) { return n.page; });
    return (cat.pages || []).filter(function (p) { return p.grades.indexOf(g) >= 0; }).map(function (p) {
      return { page: p, on: isOn(p, settings), now: nowIds.indexOf(p.id) >= 0 };
    });
  }

  /* ---------- 保存（ハブのシート） ---------- */

  /** その学級の設定を読む */
  /**
   * 教科の中のページを、先生が並べた順にする（純粋な計算。画面でも使う）。
   * ids：先生が並べたページの id の並び。そこに無いページ（後で目録に足したものなど）は、元の順のまま後ろに付ける
   */
  function sortByOrder(pages, ids) {
    if (!ids || !ids.length) return pages.slice();
    var pos = {}; ids.forEach(function (id, i) { pos[id] = i; });
    return pages.map(function (p, i) { return { p: p, i: i }; }).sort(function (a, b) {
      var x = pos.hasOwnProperty(a.p.id) ? pos[a.p.id] : ids.length + a.i, y = pos.hasOwnProperty(b.p.id) ? pos[b.p.id] : ids.length + b.i;
      return x - y;
    }).map(function (o) { return o.p; });
  }

  function readSettings(hubSs, classKey) {
    var out = { publish: {}, now: [], order: {}, colors: {}, styles: {}, rows: {} };
    var ps = hubSs.getSheetByName(PUB_SHEET);
    if (ps && ps.getLastRow() > 1) ps.getRange(2, 1, ps.getLastRow() - 1, 3).getValues().forEach(function (r) {
      if (clsCell(r[0]) === classKey && r[1]) out.publish[String(r[1])] = r[2] === true || String(r[2]).toUpperCase() === 'TRUE';
    });
    var ns = hubSs.getSheetByName(NOW_SHEET);
    if (ns && ns.getLastRow() > 1) ns.getRange(2, 1, ns.getLastRow() - 1, 8).getValues().forEach(function (r) {
      if (clsCell(r[0]) === classKey && r[1]) out.now.push({ page: String(r[1]), order: Number(r[2]) || 0, from: ymd(r[3]), to: ymd(r[4]), scene: String(r[7] || '') });
    });
    var os = hubSs.getSheetByName(ORDER_SHEET);
    if (os && os.getLastRow() > 1) os.getRange(2, 1, os.getLastRow() - 1, 3).getValues().forEach(function (r) {
      if (clsCell(r[0]) === classKey && r[1]) out.order[String(r[1])] = String(r[2] || '').split(',').filter(Boolean);
    });
    var cs = hubSs.getSheetByName(COLOR_SHEET);
    if (cs && cs.getLastRow() > 1) cs.getRange(2, 1, cs.getLastRow() - 1, 3).getValues().forEach(function (r) {
      if (clsCell(r[0]) === classKey && r[1] && isColorKey(String(r[2]))) out.colors[String(r[1])] = String(r[2]);
    });
    var ss = hubSs.getSheetByName(STYLE_SHEET);
    if (ss && ss.getLastRow() > 1) ss.getRange(2, 1, ss.getLastRow() - 1, 4).getValues().forEach(function (r) {
      if (clsCell(r[0]) !== classKey || !r[1]) return;
      var size = TEXT_SIZES.indexOf(String(r[2])) >= 0 ? String(r[2]) : '', br = cleanBreaks(r[3]);
      if (size || br.length) out.styles[String(r[1])] = { size: size, br: br };
    });
    var rs = hubSs.getSheetByName(ROW_SHEET);
    if (rs && rs.getLastRow() > 1) rs.getRange(2, 1, rs.getLastRow() - 1, 2).getValues().forEach(function (r) {
      if (clsCell(r[0]) === classKey && /^[a-z0-9][a-z0-9-]{0,63}$/.test(String(r[1]))) out.rows[String(r[1])] = true;
    });
    return out;
  }
  // 学級・日付が日付に化けた値を戻す（Sheets.gs。保存の関数の中でだけ使う：画面の写し web/pages.js では呼ばれない）
  function clsCell(v) { return LbSheets.clsCell(v); }
  function ymd(v) { return LbSheets.ymd(v); }

  /** 公開を切り替える（押すたびに保存）。その学級・そのページの行を書き換える（無ければ足す） */
  function setPublish(hubSs, classKey, pageId, on, by) {
    var sh = sheet(hubSs, PUB_SHEET, PUB_HEAD), v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey && String(v[i][1]) === pageId) { sh.getRange(i + 1, 1, 1, 5).setValues([[classKey, pageId, !!on, new Date(), by || '']]); return; }
    }
    sh.appendRow([classKey, pageId, !!on, new Date(), by || '']);
  }

  /** 教科の中の並びを保存する（その学級・その教科の行を置き換える）。ids が空なら行を消す（目録の順に戻る） */
  function setOrder(hubSs, classKey, subject, ids, by) {
    if (SUBJECT_IDS.indexOf(subject) < 0) throw new Error('知らない教科です: ' + subject);
    var clean = (ids || []).map(String).filter(function (id) { return /^[a-z0-9][a-z0-9-]{0,63}$/.test(id); });
    var sh = sheet(hubSs, ORDER_SHEET, ORDER_HEAD), v = sh.getDataRange().getValues(), keep = [v[0]];
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey && String(v[i][1]) === subject) continue;
      var row = v[i].slice(0, ORDER_HEAD.length); row[0] = clsCell(row[0]); while (row.length < ORDER_HEAD.length) row.push(''); keep.push(row);
    }
    if (clean.length) keep.push([classKey, subject, clean.join(','), new Date(), by || '']);
    sh.clearContents();
    sh.getRange(1, 1, keep.length, ORDER_HEAD.length).setValues(keep);
    return clean;
  }

  /** タイルの色を選ぶ（その学級・そのページ）。color が空ならハブの links の色に戻す */
  function setColor(hubSs, classKey, pageId, color, by) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(pageId))) throw new Error('ページの名前が不正です');
    color = String(color || '');
    if (color && !isColorKey(color)) throw new Error('知らない色です: ' + color);
    var sh = sheet(hubSs, COLOR_SHEET, COLOR_HEAD), v = sh.getDataRange().getValues(), keep = [v[0]];
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey && String(v[i][1]) === pageId) continue;
      var row = v[i].slice(0, COLOR_HEAD.length); row[0] = clsCell(row[0]); while (row.length < COLOR_HEAD.length) row.push(''); keep.push(row);
    }
    if (color) keep.push([classKey, pageId, color, new Date(), by || '']);
    sh.clearContents();
    sh.getRange(1, 1, keep.length, COLOR_HEAD.length).setValues(keep);
  }

  /** 単元ボタンの文字（その学級・そのページ。'*' は学級の一括）。大きさが空（＝一括に従う）で改行も無ければ行を消す */
  function setStyle(hubSs, classKey, pageId, size, br, by) {
    if (pageId !== '*' && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(pageId))) throw new Error('ページの名前が不正です');
    size = String(size || '');
    if (size && TEXT_SIZES.indexOf(size) < 0) throw new Error('知らない大きさです: ' + size);
    br = cleanBreaks(br);
    var sh = sheet(hubSs, STYLE_SHEET, STYLE_HEAD), v = sh.getDataRange().getValues(), keep = [v[0]];
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey && String(v[i][1]) === pageId) continue;
      var row = v[i].slice(0, STYLE_HEAD.length); row[0] = clsCell(row[0]); row[3] = String(row[3] == null ? '' : row[3]); while (row.length < STYLE_HEAD.length) row.push(''); keep.push(row);
    }
    if (size || br.length) keep.push([classKey, pageId, size, br.join(','), new Date(), by || '']);
    sh.clearContents();
    sh.getRange(1, 1, keep.length, STYLE_HEAD.length).setValues(keep);
  }

  /** 教科のページのボタンの並びで、このページの前で行を改める（学級ごと）。on=false で取り消す */
  function setRowBreak(hubSs, classKey, pageId, on, by) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(pageId))) throw new Error('ページの名前が不正です');
    var sh = sheet(hubSs, ROW_SHEET, ROW_HEAD), v = sh.getDataRange().getValues(), keep = [v[0]];
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey && String(v[i][1]) === pageId) continue;
      var row = v[i].slice(0, ROW_HEAD.length); row[0] = clsCell(row[0]); while (row.length < ROW_HEAD.length) row.push(''); keep.push(row);
    }
    if (on) keep.push([classKey, pageId, new Date(), by || '']);
    sh.clearContents();
    sh.getRange(1, 1, keep.length, ROW_HEAD.length).setValues(keep);
  }

  /** その学級の公開を全部、目録の既定に戻す */
  function resetPublish(hubSs, classKey) {
    if (!hubSs.getSheetByName(PUB_SHEET)) return 0;
    var sh = sheet(hubSs, PUB_SHEET, PUB_HEAD);
    var v = sh.getDataRange().getValues(), keep = [v[0]], n = 0;
    for (var i = 1; i < v.length; i++) { var row = v[i].slice(); row[0] = clsCell(row[0]); if (row[0] === classKey) n++; else keep.push(row); }
    sh.clearContents();
    sh.getRange(1, 1, keep.length, PUB_HEAD.length).setValues(keep.map(function (r) { return pad5(r); }));
    return n;
  }
  function pad5(r) { var o = r.slice(0, PUB_HEAD.length); while (o.length < PUB_HEAD.length) o.push(''); return o; }

  /**
   * いまの学習を置き換える（その学級の分を list で丸ごと入れ替える）。list：[{ page, from, to }]（順は並びのとおり）
   * 3件を越える分は捨てる
   */
  function setNow(hubSs, classKey, list, by) {
    var sh = sheet(hubSs, NOW_SHEET, NOW_HEAD), v = sh.getDataRange().getValues(), keep = [v[0]];
    for (var i = 1; i < v.length; i++) {
      if (clsCell(v[i][0]) === classKey) continue;
      var row = v[i].slice(); row[0] = clsCell(row[0]); row[3] = ymd(row[3]); row[4] = ymd(row[4]); keep.push(row);
    }
    (list || []).slice(0, NOW_MAX).forEach(function (n, k) { keep.push([classKey, n.page, k + 1, n.from || '', n.to || '', new Date(), by || '', n.scene || '']); });
    sh.clearContents();
    sh.getRange(1, 1, keep.length, NOW_HEAD.length).setValues(keep.map(function (r) { var o = r.slice(0, NOW_HEAD.length); while (o.length < NOW_HEAD.length) o.push(''); return o; }));
  }

  /** 表を用意する。学級と日付の列は毎回文字の書式にする（「3-1」が日付に化けないように） */
  function sheet(ss, name, head) {
    var cols = [];
    head.forEach(function (h, i) { if (h === '学級' || h === 'から' || h === 'まで' || h === '改行') cols.push(i + 1); });   // 改行（3,5）も数に化けないように
    return LbSheets.sheet(ss, name, head, cols, { always: true });
  }

  return { SUBJECTS: SUBJECTS, NOW_MAX: NOW_MAX, TILE_COLORS: TILE_COLORS, NO_COLOR: NO_COLOR, isColorKey: isColorKey, setColor: setColor, setStyle: setStyle, setRowBreak: setRowBreak, TEXT_SIZES: TEXT_SIZES, cleanBreaks: cleanBreaks, validate: validate, isOn: isOn, inPeriod: inPeriod, home: home, teacherView: teacherView, sortByOrder: sortByOrder, setOrder: setOrder,
    readSettings: readSettings, setPublish: setPublish, resetPublish: resetPublish, setNow: setNow };
})();

// ===== src/server/Home.gs =====
/**
 * Home.gs — 学習BASE のホーム（児童・教師）の窓口
 *
 * 正本は learning-base。画面（web/home.js）が google.script.run で呼ぶ関数を持つ。
 * 名前が _ で終わらない大域の関数は画面から呼べる。ここに置くのは画面から呼んでよいものだけで、
 * 中で必ず「誰が開いたか」と「その学級を扱ってよいか」を確かめる。
 */
var LbHome = (function () {
  // ページの目録の置き場（公開リポジトリ）。版は読み込み係と同じ版（ハブの platform シートの 版）。
  // スクリプトのプロパティ PAGES_VER があればそれを使う（目録だけ先に変えたい時）。@main は使わない（jsDelivr が古い中身を返すことがある）
  var PAGES_REPO = 'sankisuguya-create/learning-base';
  var PAGES_PATH = 'catalog/pages.json';

  function today() { return LbSheets.day(); }
  function pagesUrl() {
    var v = String(PropertiesService.getScriptProperties().getProperty('PAGES_VER') || (typeof LB_LOADER !== 'undefined' ? LB_LOADER.ver() : '') || '');
    if (!v) throw new Error('ページの目録の版が決まりません（読み込み係の版も PAGES_VER もない）');
    return 'https://cdn.jsdelivr.net/gh/' + PAGES_REPO + '@' + v + '/' + PAGES_PATH;
  }

  /** 教師が扱える学級（名簿にある学級のうち、canSeeClass が通るもの）。番号順 */
  function classesFor(mail) {
    var seen = {}, out = [];
    Base.roster().forEach(function (r) {
      var k = Base.classKey(r.grade, r.cls);
      if (seen[k] || !Base.canSeeClass(mail, r.grade, r.cls)) return;
      seen[k] = true;
      out.push({ key: k, grade: r.grade, cls: r.cls });
    });
    return out.sort(function (a, b) { return a.grade - b.grade || (a.cls < b.cls ? -1 : a.cls > b.cls ? 1 : 0); });
  }
  function parseKey(k) { var i = String(k).indexOf('-'); return { grade: Number(String(k).slice(0, i)), cls: String(k).slice(i + 1) }; }
  function requireClass(classKey) {
    var m = Base.me();
    if (m.role !== 'teacher') throw new Error('先生だけが変えられます');
    var c = parseKey(classKey);
    if (!c.grade || !Base.canSeeClass(m.email, c.grade, c.cls)) throw new Error('担当していない学級です: ' + classKey);
    return m;
  }

  /**
   * ページの設定（開く先の URL・既定の色・補足）。学習BASE のデータの pages シートが持ち主。
   *   pages：キー（算数TA の単元の id・目録の linkId・ページの id）／URL／色／補足
   * 移る間は、算数TA のハブの links シートの値も読み、pages に同じキーがあれば pages を使う（links は読むだけ。書かない）。
   * 返す：{ キー: { url, color, subtitle } }
   */
  var PAGES_SHEET = 'pages', PAGES_HEAD = ['キー', 'URL', '色', '補足', '更新'];
  function hubLinks() {
    var hub = Base.hub(), out = {};
    var lk = hub.getSheetByName('links');
    if (lk && lk.getLastRow() >= 2) lk.getRange(2, 1, lk.getLastRow() - 1, 6).getValues().forEach(function (r) {
      var id = String(r[0] || '').trim();
      if (id) out[id] = { url: String(r[3] || '').trim(), color: String(r[5] || '').trim(), subtitle: String(r[2] || '').trim() };
    });
    LbSheets.rows(hub, PAGES_SHEET, 4).forEach(function (r) {
      var id = String(r[0] || '').trim();
      if (!id) return;
      var o = out[id] || (out[id] = { url: '', color: '', subtitle: '' });
      o.url = String(r[1] || '').trim();                            // pages に行があれば、URL は pages のもの（空なら「無い」。所有者が消した時）
      if (String(r[2] || '').trim()) o.color = String(r[2]).trim();
      if (String(r[3] || '').trim()) o.subtitle = String(r[3]).trim();
    });
    return out;
  }
  /** 別の GAS のページとして受け付ける URL（Apps Script のウェブアプリだけ。学校のドメインの /a/macros/… も） */
  //   https://script.google.com/macros/s/<ID>/exec  または  https://script.google.com/a/macros/<学校のドメイン>/s/<ID>/exec
  var LINK_URL = /^https:\/\/script\.google\.com\/(a\/macros\/[A-Za-z0-9.\-]+|macros)\/s\/[A-Za-z0-9_\-]+\/exec(\?[A-Za-z0-9_=&%.\-]*)?$/;
  /**
   * 別の GAS のページ（目録の kind: link）の開く先を、学習BASE のデータの pages シートに書く（所有者だけ）。
   * 全校の児童が開く先なので、所有者以外は変えられない。算数TA のハブの links シートには書かない
   */
  function setLink(linkId, url, title) {
    requireOwner();
    linkId = String(linkId || ''); url = String(url || '').trim();
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(linkId)) throw new Error('リンクの名前が不正です');
    if (url && !LINK_URL.test(url)) throw new Error('Apps Script のウェブアプリの URL（https://script.google.com/…/exec）を貼ってください');
    var hub = Base.hub(), sh = LbSheets.sheet(hub, PAGES_SHEET, PAGES_HEAD, [1, 2]);
    var n = sh.getLastRow(), ids = n >= 2 ? sh.getRange(2, 1, n - 1, 1).getValues().map(function (r) { return String(r[0] || '').trim(); }) : [];
    var i = ids.indexOf(linkId);
    if (i >= 0) { sh.getRange(i + 2, 2).setValue(url); sh.getRange(i + 2, 5).setValue(new Date()); }
    else sh.appendRow([linkId, url, '', '', new Date()]);
    void title;
    var links = hubLinks();
    changed();
    return links;
  }

  /* ---------- 開く先と学級の設定の控え ---------- */

  /**
   * ホームに出す「開く先」と「学級の設定」は、シート8枚を読む。授業の始めに学級の全員が同時に開くと、全員が同じ8枚を読んでいた。
   * そこで一時保存に控える（SET_SEC 秒）。画面で変えた時は印（ver）を変えるので、次に開いた人から新しい設定になる。
   * シートを手で直した時だけ、最大5分前の内容のまま（lbReload か lbSetup ですぐ反映）。
   * 控えには読み始めた時の印を付ける：読んでいる間に誰かが変えたら印が合わず、古い内容の控えは使われない
   */
  var SET_VER = 'lbset:ver', SET_SEC = 300;   // SET_VER は Base.clearCache も消す
  function settingsFor(classKey) {
    var c = CacheService.getScriptCache(), kl = 'lbset:links', ks = 'lbset:c:' + classKey, got = {}, put = {}, out = {};
    try { got = c.getAll([SET_VER, kl, ks]) || {}; } catch (e) {}
    var ver = got[SET_VER];
    if (!ver) { ver = Utilities.getUuid(); try { c.put(SET_VER, ver, 21600); } catch (e) {} }
    function use(key, read) {
      try { var o = JSON.parse(got[key] || 'null'); if (o && o.ver === ver) return o.v; } catch (e) {}
      var v = read();
      put[key] = JSON.stringify({ ver: ver, v: v });
      return v;
    }
    try { out.links = use(kl, hubLinks); } catch (e) { out.links = {}; }
    if (classKey) out.settings = use(ks, function () { return LbPages.readSettings(Base.hub(), classKey); });
    if (Object.keys(put).length) try { c.putAll(put, SET_SEC); } catch (e) { /* 控えられなくても動く（毎回読むだけ） */ }
    return out;
  }
  /** 控えを使わせない（書いた内容がシートに届いた後に呼ぶ） */
  function changed() { try { CacheService.getScriptCache().put(SET_VER, Utilities.getUuid(), 21600); } catch (e) {} }
  /** 学級の設定を書いた後：シートから読み直して返す（読むと、書いた分が先にシートに届く） */
  function saved(classKey) {
    var s = LbPages.readSettings(Base.hub(), classKey);
    changed();
    return s;
  }

  /**
   * ホームを開いた時の情報。
   * - 児童：本人の名前・学年・学級と、学級の設定（公開・いまの学習）
   * - 教師：扱える学級の一覧、選んだ学級の設定と児童の一覧（代わりに取り組む児童を選ぶため）
   * - 名簿にない人：おためし（学年を選んで見られる。記録はしない）
   */
  function boot(opt) {
    opt = opt || {};
    var t0 = Date.now(), out = bootInner(opt), ev = ['boot', LbTelemetry.speed('srv', Date.now() - t0)];
    // 前回分（往復の時間・端末のメモリ・始めるまで・行き止まり）は画面が覚えて次に送る（呼び出しを増やさない）
    LbTelemetry.count(out.role, ev.concat(LbTelemetry.bootEvents(out.role, out.learner ? out.learner.grade : 0, opt)));
    return out;
  }
  function bootInner(opt) {
    var m = Base.me(), out = { role: m.role, today: today(), pagesUrl: pagesUrl(), subjects: LbPages.SUBJECTS };
    // アプリが使える状態か（まだ準備ができていないアプリのページは、目録の linkId の開く先があればそちらを開く）
    try { out.apps = typeof LbPlatform !== 'undefined' ? LbPlatform.appsReady() : {}; } catch (e) { out.apps = {}; }
    if (m.role === 'child') {
      var c = m.child;
      out.learner = { name: c.name, mei: c.mei, grade: c.grade, cls: c.cls };
      out.classKey = Base.classKey(c.grade, c.cls);
      put(out, settingsFor(out.classKey));
      if (typeof LbSubmit !== 'undefined' && LbSubmit.onFor(out.classKey)) out.submit = true;   // ホームの下に「提出物を見る」を置く
      return out;
    }
    if (m.role === 'teacher') {
      var cls = classesFor(m.email);
      out.classes = cls;
      out.owner = isOwnerView();
      out.kinds = { names: LbAlerts.KIND_NAME, labels: LbAlerts.LABEL };   // 今週の3件の種類の名前（Alerts.gs の1か所から）
      // 開く学級：画面で選んだ学級 → teachers シートのその先生の学級（最初の行）→ 先頭の学級
      var want = opt.classKey || homeClassKey(m.email, cls);
      var pick = cls.filter(function (x) { return x.key === want; })[0] || cls[0];
      if (pick) {
        out.classKey = pick.key;
        put(out, settingsFor(pick.key));
        // 帯に「提出物を見る」を置く（見るだけ）。所有者には、名簿に無い学級でも出す（出ない理由を確かめられるように）
        // submitKid＝その学級の児童のホームに、本当にボタンが出ているか（児童と同じ条件）。「代わりに取り組む」の間のボタンはこれで決める
        if (typeof LbSubmit !== 'undefined') { out.submitKid = LbSubmit.onFor(pick.key); if (out.submitKid || (out.owner && LbSubmit.on())) out.submit = true; }
        out.members = Base.members(pick.grade, pick.cls).map(memberView);
        try { out.moves = moves(pick.key); } catch (e) { out.moves = []; console.error('転入・転出を読めません: ' + e.message); }
        var seen = seenOnce();   // 技能の目録と判断の記録は、今週の3件と指示の両方が使う。1回だけ読む
        try { out.now3 = now3(pick.key, seen); } catch (e) { out.now3 = []; console.error('今週の3件を読めません: ' + e.message); }
        try { var dv = directiveView(pick.key, seen); out.directives = dv.directives; out.results = dv.results; }
        catch (e) { out.directives = []; out.results = []; console.error('指示を読めません: ' + e.message); }
      } else put(out, settingsFor(''));
      return out;
    }
    put(out, settingsFor(''));
    out.message = m.role === 'none' ? '学校のアカウントで ひらいてください' : 'なまえが まだ とうろく されていません。せんせいに つたえてね';
    return out;
  }

  function put(out, o) { for (var k in o) out[k] = o[k]; }

  /**
   * その先生が開いた時の学級。teachers シートの、その先生の行を上から見て、最初に名簿にある学級。
   * 学年だけの行（組が空）はその学年の最初の学級。全校の行（学年も空）は飛ばす。無ければ ''（先頭の学級を開く）
   */
  function homeClassKey(mail, cls) {
    var t = null;
    try { t = Base.teacher(mail); } catch (e) { return ''; }
    if (!t) return '';
    for (var i = 0; i < t.scopes.length; i++) {
      var s = t.scopes[i];
      if (!s.grade) continue;
      var hit = cls.filter(function (x) { return x.grade === s.grade && (!s.cls || Base.normCls(x.cls) === s.cls); })[0];
      if (hit) return hit.key;
    }
    return '';
  }

  /* ---------- 転入・転出（Base.setMove・Base.addLearner） ---------- */

  /** その学級の、日付の入っている児童（転出した児童・転入した児童）。日付は今年度のものだけ。番号順 */
  function moves(classKey) {
    var c = parseKey(classKey), lo = Base.fy() + '-04-01';
    return Base.everyone().filter(function (r) { return r.grade === c.grade && r.cls === Base.normCls(c.cls) && r.name && r.lid; }).map(function (r) {
      return { lid: r.lid, no: r.no, name: r.name, 'in': r.moveIn >= lo ? r.moveIn : '', out: r.moveOut >= lo ? r.moveOut : '', here: Base.isHere(r) };
    }).filter(function (r) { return r['in'] || r.out; }).sort(function (a, b) { return a.no - b.no; });
  }
  function afterMove(classKey) {
    var c = parseKey(classKey);
    return { moves: moves(classKey), members: Base.members(c.grade, c.cls).map(memberView) };
  }
  function memberView(r) { return { lid: r.lid, no: r.no, name: r.name, provisional: !!r.provisional }; }
  function saveMove(classKey, lid, kind, date) {
    requireClass(classKey);
    var c = parseKey(classKey), r = Base.learner(lid);
    if (!r || r.grade !== c.grade || r.cls !== Base.normCls(c.cls)) throw new Error('この学級の児童ではありません');
    Base.setMove(lid, kind, date);
    return afterMove(classKey);
  }
  /** 先生が、担当の学級の児童の提出の面を見る（見るだけ） */
  function submitSee(classKey, lid) {
    requireClass(classKey);
    var c = parseKey(classKey), r = Base.learner(lid);
    if (!r || r.grade !== c.grade || r.cls !== Base.normCls(c.cls)) throw new Error('この学級の児童ではありません');
    return LbSubmit.see(r);
  }
  function addLearner(classKey, o) {
    requireClass(classKey);
    var c = parseKey(classKey);
    o = o || {};
    Base.addLearner({ grade: c.grade, cls: c.cls, no: o.no, sei: o.sei, mei: o.mei, mail: o.mail, date: o.date });
    return afterMove(classKey);
  }

  /** 技能の目録（cats）と判断済みのキー（done）を、使う時に1回だけ読む */
  function seenOnce() {
    var hub = Base.hub(), cats = null, done = null;
    return { cats: function () { return cats || (cats = LbCatalog.readAll(hub)); }, done: function () { return done || (done = LbAlerts.decidedKeys(hub)); } };
  }

  /** 今週の3件（名前・技能の名前・根拠の一文を付ける）。名前は教師にだけ渡す。seen：seenOnce()（省略すると読む） */
  function now3(classKey, seen) {
    seen = seen || seenOnce();
    var hub = Base.hub(), cats = seen.cats();
    // 計算（毎晩）の後に転出した児童だけの項目は、出さない
    return LbAlerts.read(hub, classKey, seen.done()).filter(function (x) { return !x.lids.length || x.lids.some(function (l) { var r = Base.learner(l); return !r || Base.isHere(r); }); }).map(function (x) {
      var cat = cats[x.app], sk = cat ? LbCatalog.index(cat)[x.skill] : null;
      return { key: x.key, kind: x.kind, label: LbAlerts.LABEL[x.kind] || x.kind, skill: sk ? sk.label : x.skill, app: cat ? cat.title : x.app,
        names: x.lids.map(function (l) { var r = Base.learner(l); return r ? r.name : '（名簿にない）'; }), text: LbAlerts.describe(x),
        canDirect: !!(cat && (cat.directives || []).indexOf('weight') >= 0) };   // その技能のアプリが指示（練習の重み）を受け取れるか
    });
  }

  /* ---------- 指示（Directives.gs） ---------- */

  /** その学級の、いま効いている指示と、まだ見ていない結果（名前・技能の名前を付ける。名前は教師にだけ） */
  function directiveView(classKey, seen) {
    seen = seen || seenOnce();
    var hub = Base.hub(), cats = seen.cats(), t = today();
    function dress(d) {
      var cat = cats[d.app], sk = cat ? LbCatalog.index(cat)[d.skill] : null;
      return { id: d.id, skill: sk ? sk.label : d.skill, app: cat ? cat.title : d.app, from: d.from, to: d.to, show: d.show,
        names: d.lids.map(function (l) { var r = Base.learner(l); return r ? r.name : '（名簿にない）'; }), text: LbDirectives.describe(d.result) };
    }
    return { directives: LbDirectives.active(hub, classKey, t).map(dress),
      results: LbDirectives.results(hub, classKey, t, seen.done()).map(dress) };
  }
  function afterDirective(classKey) { var seen = seenOnce(), dv = directiveView(classKey, seen); return { now3: now3(classKey, seen), directives: dv.directives, results: dv.results }; }
  /**
   * 今週の3件の項目から指示を作る（手を打つ）。days：7 か 14、show：児童に「★ おすすめ」を見せるか。
   * 作ると、その項目には「判断が変わった」も記録する（2回押させない）
   */
  function direct(classKey, key, days, show) {
    var m = requireClass(classKey), hub = Base.hub();
    var item = LbAlerts.read(hub, classKey).filter(function (x) { return x.key === String(key); })[0];
    if (!item) throw new Error('もう ない項目です（ページを開き直してください）');
    var cat = LbCatalog.readAll(hub)[item.app];
    if (!cat || (cat.directives || []).indexOf('weight') < 0) throw new Error('このアプリは まだ 指示を受け取れません');
    var d = LbDirectives.create(hub, { classKey: classKey, lids: item.lids, app: item.app, skill: item.skill, days: days, show: !!show, fromKey: item.key }, m.email, today());
    LbAlerts.decide(hub, classKey, item, 'changed', '指示 ' + d.id, m.email);
    return afterDirective(classKey);
  }
  function endDirective(classKey, id) {
    requireClass(classKey);
    LbDirectives.end(Base.hub(), id, classKey);
    return afterDirective(classKey);
  }
  /** 結果を見た（結果の欄から消える）。again が 7 か 14 なら、同じ対象・技能でもう1期間続ける */
  function seeResult(classKey, id, again) {
    var m = requireClass(classKey), hub = Base.hub(), d = LbDirectives.find(hub, id);
    if (!d || d.classKey !== String(classKey)) throw new Error('この学級の指示ではありません');
    LbAlerts.decide(hub, classKey, { key: 'result|' + d.id, kind: 'result' }, again ? 'changed' : 'seen', again ? '続ける' : '', m.email);
    if (again) LbDirectives.create(hub, { classKey: classKey, lids: d.lids, app: d.app, skill: d.skill, days: again, show: d.show, fromKey: 'result|' + d.id }, m.email, today());
    return afterDirective(classKey);
  }
  /** 判断の記録（判断が変わった／見た）。押した項目は今週の3件から消える */
  function decide(classKey, key, action, memo) {
    var m = requireClass(classKey);
    var item = LbAlerts.read(Base.hub(), classKey).filter(function (x) { return x.key === String(key); })[0];
    if (!item) throw new Error('もう ない項目です（ページを開き直してください）');
    LbAlerts.decide(Base.hub(), classKey, item, action === 'changed' ? 'changed' : 'seen', memo, m.email);
    return now3(classKey);
  }

  function setPublish(classKey, pageId, on) {
    var m = requireClass(classKey);
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(pageId))) throw new Error('ページの名前が不正です');
    LbPages.setPublish(Base.hub(), classKey, String(pageId), !!on, m.email);
    return saved(classKey);
  }
  /** 教科の中の並び（先生モードでドラッグ）。ids が空なら目録の順に戻す */
  function setOrder(classKey, subject, ids) {
    var m = requireClass(classKey);
    LbPages.setOrder(Base.hub(), classKey, String(subject), Array.isArray(ids) ? ids : [], m.email);
    return saved(classKey);
  }
  /** タイルの色（学級ごと）。color が空ならハブの links の色に戻す */
  function setColor(classKey, pageId, color) {
    var m = requireClass(classKey);
    LbPages.setColor(Base.hub(), classKey, String(pageId), String(color || ''), m.email);
    return saved(classKey);
  }
  /** 教科のページのボタンの並びの改行（学級ごと）：このページの前で行を改める／取り消す */
  function setRowBreak(classKey, pageId, on) {
    var m = requireClass(classKey);
    LbPages.setRowBreak(Base.hub(), classKey, String(pageId), !!on, m.email);
    return saved(classKey);
  }
  /** 単元ボタンの文字（学級ごと）：大きさ（s／m／l／xl、空＝一括に従う）と改行の位置。pageId '*' は学級の一括の大きさ */
  function setStyle(classKey, pageId, size, br) {
    var m = requireClass(classKey);
    LbPages.setStyle(Base.hub(), classKey, String(pageId), String(size || ''), br, m.email);
    return saved(classKey);
  }
  function resetPublish(classKey) {
    requireClass(classKey);
    LbPages.resetPublish(Base.hub(), classKey);
    return saved(classKey);
  }
  function setNow(classKey, list) {
    var m = requireClass(classKey);
    var clean = (Array.isArray(list) ? list : []).map(function (n) {
      return { page: String(n.page || ''), from: /^\d{4}-\d{2}-\d{2}$/.test(n.from || '') ? n.from : '', to: /^\d{4}-\d{2}-\d{2}$/.test(n.to || '') ? n.to : '', scene: /^[a-z0-9][a-z0-9-]{0,31}$/.test(n.scene || '') ? n.scene : '' };
    }).filter(function (n) { return /^[a-z0-9][a-z0-9-]*$/.test(n.page); });
    LbPages.setNow(Base.hub(), classKey, clean, m.email);
    return saved(classKey);
  }

  /* ---------- 直すための材料（Telemetry.gs・Tuning.gs・Export.gs） ---------- */

  /** 所有者が開いているか（「自分として実行」では、開いた人＝所有者の時だけ getActiveUser と getEffectiveUser が同じ） */
  function isOwnerView() {
    try {
      var a = String(Session.getActiveUser().getEmail() || '').toLowerCase(), e = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
      return !!a && a === e;
    } catch (err) { return false; }
  }
  /** 先生の気づき（学習BASE の使い勝手・機能。児童の学習のようすは書かない）。ハブの feedback シートに1行 */
  function feedback(classKey, view, text) {
    var m = Base.me();
    if (m.role !== 'teacher') throw new Error('先生だけが送れます');
    var ck = '';
    if (classKey) { requireClass(classKey); ck = String(classKey); }
    LbExport.saveFeedback(Base.hub(), m.email, ck, view, text);
    return true;
  }
  /**
   * 前回分の記録（往復・端末のメモリ・始めるまで・行き止まり）。ホームの情報をページの枠に入れて返す時は、
   * 画面が表示の後にこれで送る（表示は待たせない）
   */
  function beat(o) {
    var m = Base.me();
    LbTelemetry.count(m.role, LbTelemetry.bootEvents(m.role, m.child ? m.child.grade : 0, o || {}));
    return true;
  }
  /**
   * 画面の失敗を数える。loadfail：画面のファイルが読めない／bootfail：ホームの情報が取れない／catfail：目録が取れない／
   * jserror：画面の JavaScript の失敗（detail にエラー文。メール・ID・長い数は伏せて記録）
   */
  var REPORT = { loadfail: 1, bootfail: 1, catfail: 1, docfail: 1, jserror: 1 };
  function report(kind, detail) {
    if (!REPORT[kind]) return false;
    var role = '-';
    try { role = Base.me().role; } catch (e) {}
    LbTelemetry.count(role, kind === 'jserror' ? 'js:' + LbTelemetry.errText(detail) : 'client:' + kind);
    return true;
  }
  function requireOwner() { if (!isOwnerView()) throw new Error('スプレッドシートの所有者だけが使えます'); }
  /** 失敗と速さの書き出し（所有者だけ。観察では見えないものだけ・学習状態は入れない）。{ ok, text, problems, notes } */
  function exportForTuning() {
    requireOwner();
    var hub = Base.hub(), fy = Base.fy(), roster = Base.everyone(), t = today();   // 転出した児童の名前も置き換える
    var settings = classesFor(String(Session.getActiveUser().getEmail() || '').toLowerCase()).map(function (c) {
      var st = LbPages.readSettings(hub, c.key), hidden = 0;
      Object.keys(st.publish || {}).forEach(function (k) { if (st.publish[k] === false) hidden++; });
      return { classKey: c.key, hidden: hidden, now: (st.now || []).filter(function (n) { return LbPages.inPeriod(n, t); }).length };
    });
    var ver = '';
    try { ver = typeof LB_LOADER !== 'undefined' ? LB_LOADER.ver() : ''; } catch (e) {}
    var r = LbExport.exportText({ hub: hub, fy: fy, today: t, ver: ver, roster: roster, teachers: Base.teachers(), settings: settings });
    return r;
  }

  /* 閾値を見直す（所有者だけ・学校の中だけ。児童の学習状態を扱うので書き出しには入れない） */
  function tuningInput() { var hub = Base.hub(), fy = Base.fy(); return { hub: hub, today: today(), roster: Base.roster(), acc: LbFacts.read(hub, fy), cats: LbCatalog.readAll(hub) }; }
  function tuning() {
    requireOwner();
    return LbTuning.tuning(tuningInput());
  }
  /** 入れた値で数える（保存しない）。values：{ 項目: 値 }（元の値。0.15 など） */
  function tryRules(values) {
    requireOwner();
    var o = tuningInput();
    return LbTuning.tryRules(o.acc, o.roster, o.cats, o.today, LbAlerts.active(o.hub), values || {});
  }
  /** 値を保存する（翌晩から効く）。now が true なら今週の3件をすぐ計算し直す。返す：見直す画面の材料 */
  function saveRules(values, now) {
    requireOwner();
    var o = tuningInput();
    LbAlerts.saveValues(o.hub, values || {}, String(Session.getActiveUser().getEmail() || ''));
    if (now) LbTuning.logAlerts(o.hub, LbAlerts.refresh(o.hub, Base.fy(), o.roster, o.cats, o.today), o.today);
    return LbTuning.tuning(o);
  }

  /**
   * 画面から呼べる関数の表（ここが唯一の登録場所）。Platform.gs はこの表だけを lbCall で通し、
   * 画面は LB_PLATFORM.call('homeXxx', …) で呼ぶ（'home' を外して頭を小文字にした名前でこの表を引く）。
   * 中で必ず「誰が開いたか」と「その学級・その操作をしてよいか」を確かめる関数だけを置く
   */
  var API = { boot: boot, beat: beat, setLink: setLink, decide: decide, setPublish: setPublish, resetPublish: resetPublish, setNow: setNow, setOrder: setOrder, setColor: setColor, setStyle: setStyle, setRowBreak: setRowBreak,
    saveMove: saveMove, addLearner: addLearner, feedback: feedback, report: report, 'export': exportForTuning, tuning: tuning, tryRules: tryRules, saveRules: saveRules,
    direct: direct, endDirective: endDirective, seeResult: seeResult, submitMine: function () { return LbSubmit.submitMine(); }, submitSee: submitSee, submitTodo: function (op, x) { return LbSubmit.submitTodo(op, x); } };

  return { API: API, boot: boot, feedback: feedback, report: report, exportForTuning: exportForTuning, isOwnerView: isOwnerView, tuning: tuning, tryRules: tryRules, saveRules: saveRules, decide: decide, now3: now3, setPublish: setPublish, resetPublish: resetPublish, setNow: setNow, classesFor: classesFor, pagesUrl: pagesUrl };
})();

// ===== アプリ tamath（sankisuguya-create/arithmetic-timeattack@37cf3ab） =====
LB_MODULES["tamath"] = (function () { try { return (function () {
var LB_APP_REPO = "sankisuguya-create/arithmetic-timeattack";
var LB_APP_COMMIT = "37cf3abf4196a6e2d210a10a9fea02728f126e2b";
var LB_APP_QUERY = "app=tamath";
var LB_RESOLVE_ = function (n) { return /^[A-Za-z][A-Za-z0-9]*$/.test(n) ? eval('typeof ' + n + " === 'function' ? " + n + ' : undefined') : undefined; };
// --- gas/Core.gs ---
/**
 * Core.gs — 算数タイムアタック 共通エンジン
 *
 * 単元固有の知識をここに書かないこと。
 * 「この単元のときだけ」という分岐が現れたら、それは Unit.gs に置くべきもの。
 *
 * 必要なもの: 同じプロジェクトに UNIT を定義した Unit.gs があること。
 */

var SHEETS = {
  CONFIG: 'config', ROSTER: 'roster', CLASS: 'class_config',
  LOG: 'log', DAILY: 'daily', SUMMARY: 'summary',
  WCHILD: 'weak_child', WCLASS: 'weak_class',
  COOP: 'coop', COOPLOG: 'coop_log', COOPSAVE: 'coop_save',
  MISTAKES: 'mistakes', USED: 'used',
  LEARNED: 'review_learned'
};

/**
 * log シートの列。[キー, ヘッダ名] の並びが正本 — 添字が列の位置（15列）。
 * 書き込み（submitSession の appendRow）・読み取り（集計・過年度・誤答展開）・
 * 1行目のヘッダ宣言（ensureSheets_ の defs）は全部ここから引く。
 * ハブ側には Core.gs が無いので、Analysis.gs の AN_LOG_COL_ / AN_LOG_WIDTH_ と
 * Archive.gs の AR_LOG_COL_ / AR_SHEETS_ が写しを持つ
 * — 一致は tests/analysis.test.cjs / past.test.cjs が検査する。
 * 列の挿入・並べ替えは既存の記録と写しを壊すので、単元・ハブ・テストを揃えて行うこと。
 */
var LOG_DEF_ = [
  ['TS', 'ts'], ['MAIL', 'email'], ['GRADE', '学年'], ['CLS', '組'], ['NO', '番号'], ['NAME', '氏名'],
  ['MODE', 'mode'], ['MNAME', 'モード名'], ['LIM', 'limit_sec'], ['CORRECT', 'correct'],
  ['ATTEMPTS', 'attempts'], ['MISS', 'miss_items'], ['SLOW', 'slow_items'], ['TSTAT', 'type_stats'], ['WRONG', 'wrong_items']
];
var LOG_COL_ = {}, LOG_HEAD_ = [];
LOG_DEF_.forEach(function (d, i) { LOG_COL_[d[0]] = i; LOG_HEAD_[i] = d[1]; });
var LOG_WIDTH_ = LOG_DEF_.length;

/** 全単元で共通の既定値。UNIT.defaults で上書きできる */
var BASE_DEFAULTS = {
  limit_sec: 60,      // 制限時間（秒）
  miss_limit: 3,      // 何回誤答したら正答を提示して次へ
  key_gap: 8,         // 画面キーの横間隔(px)
  teachers: '',       // 教師のメールアドレス（カンマ区切り）

  // 「遅い」は秒数の閾値で決めない。同じ学年・同じ型の児童の平均想起時間の
  // 分布（平均と標準偏差）と比べる（slowNorm_ / slowBand_）。
  // 秒の閾値は単元・型ごとに打鍵数と難しさが違うため1つに決まらず、
  // 決めた値も学級の実態と無関係な当てずっぽうになっていた。

  // 想起時間のばらつきの閾値（%）。標準偏差 ÷ 平均。
  // 秒ではなく比にするのは、閾値が単元の速さに依存しないようにするため
  // （九九と単位換算では平均が倍ちがうので、秒で決めるとどちらかで必ず外れる）。
  // 想起が自動化していれば 20〜30%程度。想起と計数が混ざると 50%を超える。
  wobble_pct: 40,

  // weak_child / weak_class の集計に使う期間（日）。0 なら全期間。
  // 全期間平均にすると、年間数百試行に対して直近の変化が1%程度に薄まり、
  // 伸びも落ちも見えなくなる。
  window_days: 30,

  // 協力プレイの見返し（児童画面の「前回の協力プレイ」）に「じぶん ○もん」を
  // 出すか。既定は出さない（「みんなで ○もん」だけ。教師画面の協力プレイタブで切り替え）。
  coop_mine: 0,

  // 児童の見返しに出す保存データ（クラスごと）。"クラス=保存ID" をカンマでつなぐ（例 "3-1=s0123abcd45"）。
  // 書かないクラスは、そのクラスの直前の回を出す（教師画面の協力プレイタブ「見返す回」で選ぶ。coopSetReview）
  coop_rv: '',

  // モードごとの育ちの倍率（背景の床と協力プレイの図形）。"モード:倍率" をカンマでつなぐ（例 "3:2,7:1.5"）。
  // 書かないモードは単元の UNIT.growWeights、それも無ければ1倍。0.5〜3倍に丸める（growWeights_）
  grow_w: ''
};

var TTL = { config: 60, roster: 300, session: 21600, index: 30 };
var QN = 200;                              // 1セッションの出題数
var SCHEMA_VERSION = 7;                    // 2 = kind/best_count / 3 = モード名列・見やすい表示 / 4 = roster 注記（名簿外はおためし） / 5 = 年度ロールオーバー用トリガー / 6 = 協力モードのシート / 7 = 記録済み token の used シート
var STAR_MAX = 99;                         // 個人内評価（自己ベスト更新回数）の上限

/**
 * Core.gs と共通画面（index.html / teacher.html）の間の版の番号。
 * Core が画面に新しい関数や返却値を要求されたとき、または画面が Core の
 * 新しい応答を前提にするときに1ずつ上げる。画面側は同じ番号を WANT_VER として持ち、
 * 食い違いがあれば「貼り直し」を画面に出す（片方だけ古いまま動き続けるのを防ぐ）。
 */
var ENGINE_VER = 10;   // 10 = 別記録版モード（modes[].pair）・図なし切り替え / 9 = 正答回数の図（unit.menuFigure・floor.tcm/gw） / 8 = 特殊枠・素数選択・順不同採点 / 7 = 筆算の並べ方（col） / 6 = 署名つき token（キャッシュが消えても採点できる） / 2 = 「遅い」を学年・型の分布との比較に（slowTk をやめ、型ごとに段階 b を返す） / 3 = 協力モード
                      // 3 = 協力モード（boot/startSession が coop を返す。教師API coop*）
                      // 4 = coopPeek（児童画面の定期確認。開いたままの画面に印をすぐ出す）
                      // 5 = getPastYears（教師画面の過年度タブ）
/**
 * 教師のドメイン。ここに属するアカウントは、名簿になくても教師として扱う。
 *
 * **児童は @kyoiku.edu.nishi.or.jp で、教師ドメインのサブドメインになっている。**
 * 「edu.nishi.or.jp を含む」で判定すると児童が全員教師になり、
 * weak_child（誰がどの型で遅いか）まで児童の画面から開けてしまう。
 * @ の右側の完全一致でだけ判定すること。
 */
var TEACHER_DOMAIN = 'edu.nishi.or.jp';

function defaults_() {
  var d = {};
  for (var k in BASE_DEFAULTS) d[k] = BASE_DEFAULTS[k];
  var u = UNIT.defaults || {};
  for (var k2 in u) d[k2] = u[k2];
  return d;
}

/* ============================================================
 *  基盤
 * ============================================================ */

function ss_() { return isMulti_() ? unitSpreadsheet_() : SpreadsheetApp.getActiveSpreadsheet(); }
function cache_() { return isMulti_() ? nsCache_(UNIT.id) : CacheService.getScriptCache(); }
/** スクリプトのプロパティ。全単元をまとめたプロジェクトでは、名前の頭に単元の id を付けて分ける */
function props_() { return isMulti_() ? nsProps_(UNIT.id) : PropertiesService.getScriptProperties(); }

/* ============================================================
 *  全単元を1つの GAS にまとめる（UNIT_DEFS に2単元以上がある時）
 *
 *  単元が1つだけのプロジェクト（今までの設置）では、ここは何もしない。
 *  まとめたプロジェクトでは：
 *    - URL の ?unit=<id> で単元を選ぶ（doGet）
 *    - 画面からの呼び出しは apiCall(<id>, 関数名, 引数) を通り、呼ぶ前に UNIT を差し替える
 *    - 記録は単元ごとのスプレッドシート（今までの単元のスプレッドシートをそのまま使う）
 *    - 一時保存・プロパティの名前は単元ごとに分ける
 *    - 毎晩・毎朝の処理は全単元について回す（*All）
 * ============================================================ */

function isMulti_() {
  return typeof UNIT_DEFS !== 'undefined' && Object.keys(UNIT_DEFS).length > 1;
}

/** この実行で使う単元を決める。知らない id なら止める */
function useUnit_(id) {
  id = String(id || '');
  if (typeof UNIT_DEFS === 'undefined' || !Object.prototype.hasOwnProperty.call(UNIT_DEFS, id)) {
    throw new Error('単元がありません: ' + id);
  }
  UNIT = UNIT_DEFS[id];
  return UNIT;
}

function unitIds_() { return typeof UNIT_DEFS === 'undefined' ? [] : Object.keys(UNIT_DEFS); }
/** 検査用（学習BASE の中で apiCall が包んだ中の関数を見つけられるかを確かめる）。単元の id の一覧を返すだけ */
function unitIdsForTest() { return unitIds_(); }

/** 単元のスプレッドシートの ID を置く場所（単元で分けない、プロジェクト共通のプロパティ） */
function unitSheetKey_(id) { return 'unit_sheet:' + id; }
/**
 * 記録の台帳（学習BASE の中で動く時だけ）。学習BASE の BASEシートの app_sheets が「単元 → 記録のスプレッドシート」を持つ（learning-base gas/Stores.gs）。
 * 単体の GAS（学習BASE の外）では今まで通りスクリプトのプロパティ unit_sheet:<id>
 */
function lbStores_() { return typeof LB_APP_COMMIT !== 'undefined' && typeof LbStores !== 'undefined' ? LbStores : null; }
/** 単元の記録のスプレッドシートの ID（まだ無ければ ''。作らない）。前の形のプロパティにあれば台帳に写す */
function unitSheetId_(id) {
  var S = lbStores_();
  if (S) return S.id('tamath', id, { legacyProp: unitSheetKey_(id) });
  return String(PropertiesService.getScriptProperties().getProperty(unitSheetKey_(id)) || '');
}

var UNIT_SS_MEMO_ = {};
/**
 * いまの単元のスプレッドシート。登録が無ければ新しく作って登録する。
 * 同じ実行の中で開き直しても 2ms 程度（実測 2026-11-05）だが、1回の実行で何十回も呼ぶので覚えておく。
 */
function unitSpreadsheet_() {
  var id = UNIT.id;
  if (UNIT_SS_MEMO_[id]) return UNIT_SS_MEMO_[id];
  var S = lbStores_();
  if (S) {   // 学習BASE の中：台帳から。無ければ学習BASE が作って BASEシートのフォルダに置き、台帳に足す
    return (UNIT_SS_MEMO_[id] = SpreadsheetApp.openById(S.id('tamath', id, { legacyProp: unitSheetKey_(id), create: '算数TA ' + (UNIT.teacherTitle || UNIT.title || id) + '（' + id + '）' })));
  }
  var gp = PropertiesService.getScriptProperties(), sid = gp.getProperty(unitSheetKey_(id));
  var ss;
  if (sid) {
    ss = SpreadsheetApp.openById(sid);
  } else {
    var lock = LockService.getScriptLock();
    lock.waitLock(20000);
    try {
      sid = gp.getProperty(unitSheetKey_(id));
      if (sid) ss = SpreadsheetApp.openById(sid);
      else {
        ss = SpreadsheetApp.create('算数TA ' + (UNIT.teacherTitle || UNIT.title || id) + '（' + id + '）');
        gp.setProperty(unitSheetKey_(id), ss.getId());
        clearUnitReady_(id);
      }
    } finally { lock.releaseLock(); }
  }
  UNIT_SS_MEMO_[id] = ss;
  return ss;
}

/**
 * 移行：今までの単元のスプレッドシートを、まとめたプロジェクトに登録する（エディタから単元ごとに1回）。
 * 例：registerUnitSheet('kuku', 'https://docs.google.com/spreadsheets/d/xxxx/edit')
 * 記録はそのスプレッドシートに書き続ける（移し替えない）。
 */
function registerUnitSheet(id, urlOrId) {
  ownerOnly_();
  useUnit_(id);
  var s = String(urlOrId || '').trim(), m = s.match(/\/d\/([a-zA-Z0-9_-]{20,})/), sid = m ? m[1] : s;
  if (!/^[a-zA-Z0-9_-]{20,}$/.test(sid)) throw new Error('スプレッドシートのURLかIDを入れてください: ' + s);
  var ss = SpreadsheetApp.openById(sid);   // 開けなければここで止まる
  var S = lbStores_();
  if (S) {
    if (S.find('tamath', id)) throw new Error('台帳（BASEシートの app_sheets）に ' + id + ' の行があります。付け替える時は、その行のスプレッドシートの URL を書き換えてから lbReload');
    S.add('tamath', id, sid, '登録');
  } else PropertiesService.getScriptProperties().setProperty(unitSheetKey_(id), sid);
  delete UNIT_SS_MEMO_[id];
  clearUnitReady_(id);
  return id + ' → ' + ss.getName();
}

/**
 * 移行：ハブの links シートの sheet 列（単元の記録スプレッドシート）から、全単元をまとめて登録する（エディタから1回）。
 * links の id が単元の id と一致する行だけを使う。結果の一覧を返す（登録できなかった単元も書く）。
 */
function importUnitSheetsFromHub() {
  ownerOnly_();
  var v = hubLinks_(), out = [], done = {};
  for (var i = 1; i < v.length; i++) {
    var id = String(v[i][0]).trim(), sheet = String(v[i][8] || '').trim();
    if (!id || !Object.prototype.hasOwnProperty.call(UNIT_DEFS, id)) continue;
    if (!sheet) { out.push(id + '\t× links の sheet 列が空'); continue; }
    try { out.push(id + '\t○ ' + registerUnitSheet(id, sheet)); done[id] = true; }
    catch (e) { out.push(id + '\t× ' + e.message); }
  }
  unitIds_().forEach(function (id) { if (!done[id] && !out.some(function (l) { return l.indexOf(id + '\t') === 0; })) out.push(id + '\t- links に行が無い（最初に開いた時に新しいスプレッドシートを作る）'); });
  console.log(out.join('\n'));   // エディタから実行した時は、返り値ではなくこのログだけが見える
  return out.join('\n');
}

/**
 * 移行：ハブの links シートの url 列を、まとめたプロジェクトの ?unit=<id> に書き換える（エディタから1回）。
 * 書き換える前の links シートを links_backup に写して残す。戻す時は restoreHubLinks。
 */
function switchHubLinks() {
  ownerOnly_();
  var hub = Base.hub(), sh = hub.getSheetByName('links');
  if (!sh) throw new Error('ハブに links シートがありません');
  var v = sh.getDataRange().getValues();
  if (hub.getSheetByName('links_backup')) throw new Error('links_backup が既にあります（戻すなら restoreHubLinks、やり直すなら links_backup を消してから）');
  var bk = hub.insertSheet('links_backup');
  bk.getRange(1, 1, v.length, v[0].length).setValues(v);
  var base = ScriptApp.getService().getUrl(), out = [];
  if (!base) throw new Error('先にこのプロジェクトをウェブアプリとしてデプロイしてください');
  for (var i = 1; i < v.length; i++) {
    var id = String(v[i][0]).trim();
    if (!Object.prototype.hasOwnProperty.call(UNIT_DEFS, id)) continue;
    var u = unitHref_(base, id);
    sh.getRange(i + 1, 4).setValue(u);
    out.push(id + '\t' + u);
  }
  var msg = out.join('\n') + '\n（ハブの links の保存は最大1分で切り替わる）';
  console.log(msg);
  return msg;
}

/** switchHubLinks を取り消す：links_backup の url 列を links に戻す */
function restoreHubLinks() {
  ownerOnly_();
  var hub = Base.hub(), sh = hub.getSheetByName('links'), bk = hub.getSheetByName('links_backup');
  if (!sh || !bk) throw new Error('links または links_backup がありません');
  var b = bk.getDataRange().getValues(), cur = sh.getDataRange().getValues(), byId = {}, n = 0;
  for (var i = 1; i < b.length; i++) byId[String(b[i][0]).trim()] = b[i][3];
  for (var j = 1; j < cur.length; j++) {
    var id = String(cur[j][0]).trim();
    if (Object.prototype.hasOwnProperty.call(byId, id)) { sh.getRange(j + 1, 4).setValue(byId[id]); n++; }
  }
  console.log(n + ' 行の url を戻した（links_backup は残してある）');
  return n + ' 行の url を戻した（links_backup は残してある）';
}

function hubLinks_() {
  if (!hubRoster_()) throw new Error('先にスクリプトのプロパティ HUB_ID にハブのスプレッドシートの ID を入れてください');
  var sh = Base.hub().getSheetByName('links');
  if (!sh) throw new Error('ハブに links シートがありません');
  return sh.getDataRange().getValues();
}

/**
 * setup が作ってしまった空のスプレッドシートの登録を外す（エディタから実行）。
 * 外すのは「今までの単元のスプレッドシート」ではないもの、つまりハブの links の sheet 列と違う登録だけ。
 * 外した後、ドライブの「算数TA …（<id>）」は手で消してよい。
 */
function forgetCreatedUnitSheets() {
  ownerOnly_();
  if (lbStores_()) throw new Error('学習BASE の中では、台帳（BASEシートの app_sheets）で、その単元の状態に「止める」と書いてください（行を消すと、次に開いた時に新しいスプレッドシートを作ります）');
  var v = hubLinks_(), want = {}, gp = PropertiesService.getScriptProperties(), out = [];
  for (var i = 1; i < v.length; i++) {
    var m = String(v[i][8] || '').match(/\/d\/([a-zA-Z0-9_-]{20,})/), raw = String(v[i][8] || '').trim();
    want[String(v[i][0]).trim()] = m ? m[1] : raw;
  }
  unitIds_().forEach(function (id) {
    var sid = gp.getProperty(unitSheetKey_(id));
    if (sid && sid !== want[id]) { gp.deleteProperty(unitSheetKey_(id)); clearUnitReady_(id); out.push(id + '\t登録を外した（' + sid + '）'); }
  });
  var msg = out.length ? out.join('\n') : '外す登録はなかった';
  console.log(msg);
  return msg;
}

/** 登録の一覧（エディタから実行して確かめる） */
function listUnitSheets() {
  ownerOnly_();
  var gp = PropertiesService.getScriptProperties();
  var msg = unitIds_().map(function (id) {
    var sid = unitSheetId_(id);
    if (!sid) return id + '\t（未登録：最初に開いた時に新しく作る）';
    var name = '';
    try { name = SpreadsheetApp.openById(sid).getName(); } catch (e) { name = '× 開けません'; }
    return id + '\t' + name + '\t' + sid;
  }).join('\n');
  console.log(msg);
  return msg;
}

/**
 * エディタ用の関数は、名前が _ で終わらないので画面（google.script.run）からも直接呼べてしまう。
 * 所有者がエディタで実行した時だけ動かす（「自分として実行」では、開いた人と所有者が違う）。
 */
function ownerOnly_() {
  var a = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  var e = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (!a || a !== e) throw new Error('この関数は、スプレッドシートの所有者が Apps Script のエディタから実行してください');
}

/**
 * 単元の「準備済み」の印を消す。登録するスプレッドシートを付け替えた時に呼ぶ。
 * 印は単元ごとに持つので、消さないと新しいスプレッドシートにシートを作らないまま「準備済み」と見なす
 * （2026-11-06 本番：付け替えた後の九九で「シートが見つかりません: config」）。
 */
function clearUnitReady_(id) {
  nsProps_(id).deleteProperty(READY_KEY);
  nsCache_(id).remove('ready');
}

/* ------------------------------------------------------------
 *  学習BASE（learning-base の読み込み係）の中で動く時
 *  読み込み係は、このファイルを関数の中に包んで実行し、次の大域の名前を用意する。単体の GAS ではどれも未定義で、今までどおり動く。
 *    LB_FILES        画面のファイル（'tamath/index' など）。GAS のファイルの代わりにここから読む
 *    LB_APP_QUERY    URL に付ける 'app=tamath'（学習BASE の URL は1つなので、どのアプリかを示す）
 *    LB_PLATFORM_TRIGGERS  true なら自動実行は読み込み係が置く（ここでは置かない）
 *  包んだ関数の中の LB_RESOLVE_ は、画面から呼ぶ関数を名前で探す（包むと関数が globalThis に載らないため）
 * ------------------------------------------------------------ */
function lbFile_(name) {
  // 画面のファイルは要る時だけ読む（児童の画面は jsDelivr から読むので、ふだんは読まない。学習BASE の Platform が lbFilesLazy_ を見て先に読まない）
  if ((typeof LB_FILES === 'undefined' || !LB_FILES || LB_FILES['tamath/' + name] == null) && typeof LB_LOADER !== 'undefined' && LB_LOADER && typeof LB_LOADER.files === 'function') {
    try { LB_LOADER.files('tamath'); } catch (e) { console.error('画面のファイルを読めません: ' + (e && e.message || e)); }
  }
  return (typeof LB_FILES !== 'undefined' && LB_FILES && LB_FILES['tamath/' + name] != null) ? LB_FILES['tamath/' + name] : null;
}
/** 学習BASE に「画面のファイルは先に読まなくてよい」と伝える（apps.lock.json の exports の filesLazy） */
function lbFilesLazy_() { return true; }
/**
 * 学習BASE の中の児童の画面：小さな枠だけを返し、プログラム（dist/multi/web/index.js）は jsDelivr から版（コミット）で固定して読む。
 * 2回目からは端末に保存した分を使う。jsDelivr が読めない時は、今まで通りの画面（?full=1）へ切り替える
 */
function webShell_() {
  var src = 'https://cdn.jsdelivr.net/gh/' + LB_APP_REPO + '@' + LB_APP_COMMIT + '/dist/multi/web/index.js';
  var full = unitUrl_('full=1');
  var fail = 'var m=document.getElementById("lbBootMsg");if(m)m.textContent="いま ひらけません。すこし まってから、ひらきなおしてね。";' +
    (full ? 'try{window.open(' + JSON.stringify(full) + ',"_top");}catch(e){}' : '');
  var html = '<!DOCTYPE html><html lang="ja"><head>' + multiShim_() + '<base target="_top"><meta charset="utf-8"></head><body>' +
    '<script>window.LB_APP_ID=' + JSON.stringify(String(UNIT.id)) + ';<\/script>' +
    '<div id="lbBootMsg" style="font:20px/1.7 \'BIZ UDPGothic\',sans-serif;padding:24px;color:#616870">よみこみ中…</div>' +
    '<script src="' + src + '" onerror=\'' + fail.replace(/'/g, '&#39;') + '\'><\/script></body></html>';
  return HtmlService.createHtmlOutput(html);
}
function tplFromFile_(name) {
  var src = lbFile_(name);
  var t = src != null ? HtmlService.createTemplate(src) : HtmlService.createTemplateFromFile(name);
  // テンプレートの <?!= ?> は大域の名前しか見えない。学習BASE ではこのファイルが関数の中に包まれて
  // UNIT などが大域に出ないので、テンプレートが使う名前をテンプレートに直接渡す（単体の GAS でも害はない）。
  // 2026-11-10 本番：渡さなかったため「UNIT is not defined」。multiShim_ は typeof で確かめているので、
  // 渡さないとエラーにならずに差し替えが抜け、画面からサーバーを呼べなくなる
  t.UNIT = UNIT;
  t.include = include;
  t.floorGenForTeacher_ = floorGenForTeacher_;
  t.multiShim_ = multiShim_;
  return t;
}
function appQuery_() { return typeof LB_APP_QUERY !== 'undefined' && LB_APP_QUERY ? String(LB_APP_QUERY) : ''; }
function unitHref_(base, id) { var a = appQuery_(); return base + '?' + (a ? a + '&' : '') + 'unit=' + encodeURIComponent(id); }

/* ------------------------------------------------------------
 *  学習BASE の新しい形の記録（LbSession）・技能の目録（LbCatalog）
 *  学習BASE の中（LbSession・Base がある時）だけ書く。単体の GAS では何もしない。
 * ------------------------------------------------------------ */
/** 技能のキー：math/<単元>/<型>（型は Unit.gs の types のキー） */
function lbSkill_(t) { return 'math/' + UNIT.id + '/' + t; }
/**
 * 1問ぶん。ok は「一度で正答したか」（やり直して当たったものは正答に数えない。type_stats と同じ基準）。
 * 時間は一度で正答した問題の「最初のキーまで」だけ（間違えた問題の時間は想起の速さを表さない）
 */
function lbItem_(it, qq, hist, hit, firstTry) {
  var last = hist.length ? hist[hist.length - 1] : null, tk = Number(it.tk) || 0;
  var meta = qq.meta || null;
  var skill = (meta && meta.srcUnit && meta.origT) ? ('math/' + meta.srcUnit + '/' + meta.origT) : lbSkill_(qq.t);
  var t = (meta && meta.origT) ? String(meta.origT) : String(qq.t);
  var o = { i: Number(it.i), q: String(qq.tag), t: t, a: last ? last.join('/') : '', tries: hist.length, hit: !!hit, ok: !!firstTry, skill: skill };
  if (firstTry && tk > 0) o.first = tk;
  return o;
}
function lbWriteSession_(s, mail, isPractice, items) {
  if (typeof LbSession === 'undefined' || typeof Base === 'undefined' || !hubRoster_()) return false;
  var learner = ACT_.learner || Base.child(mail);
  if (!learner || !learner.lid) return false;                     // 名簿にない人（おためし）は書かない
  var now = new Date();
  var ok = LbSession.write(ss_(), {
    ts: now, lid: learner.lid, mail: learner.mail || '', app: 'tamath', activity: UNIT.id + '/' + s.mode,
    context: isPractice ? 'practice' : 'live', ver: String(ENGINE_VER), items: items
  }, { learner: learner, by: ACT_.by || '', catalog: tamathCatalog_() }).ok;
  if (ok && !isPractice) { try { lbRecentAdd_(learner.lid, now, items); } catch (e) { console.error('当日の控えを置けません: ' + (e && e.message || e)); } }
  return ok;
}
/**
 * まだ集計（facts）に入っていない本番の回の控え。集計は夜なので、本だなはこの控えを足して、解いた直後の成績を出す。
 * 全単元のスプレッドシートを読み直さないための一時保存（最長6時間）。消えても、記録そのものは残っていて夜の集計で出る。
 * [{ t: 時刻ms, k: { 技能: [問題数, 正答数] } }]。単元をまたいで使うので、単元で分けない一時保存に置く
 */
function lbRecentKey_(lid) { return 'lb_recent_' + lid; }
function lbRecent_(lid) {
  try { return JSON.parse(CacheService.getScriptCache().get(lbRecentKey_(lid)) || '[]'); } catch (e) { return []; }
}
function lbRecentAdd_(lid, ts, items) {
  var k = {};
  items.forEach(function (it) { var a = k[it.skill] || (k[it.skill] = [0, 0]); a[0]++; if (it.ok) a[1]++; });
  if (!Object.keys(k).length) return;
  var list = lbRecent_(lid);
  list.push({ t: ts.getTime(), k: k });
  CacheService.getScriptCache().put(lbRecentKey_(lid), JSON.stringify(list.slice(-60)), 21600);
}
/** 単元を決めて新しい形の記録を書く（学習BASE の検査が使う。名前が _ で終わるので画面からは呼べない） */
function lbWriteForUnit_(unit, s, mail, isPractice, items) { useUnit_(unit); return lbWriteSession_(s, mail, isPractice, items); }
/**
 * 過去の記録（log シート）を、新しい形の集計に取り込める形にする（学習BASE の夜の処理が1回だけ使う）。
 * log には1問ずつの記録は無いが、型ごとの統計（type_stats）と、一度で正答しなかった問題（miss_items）から、
 * 技能ごとの 件数・一度で正答した数・時間の統計 が分かる：
 *   一度で正答した数 = type_stats の1番目／件数 = それ ＋ miss_items のその型の数／時間 = type_stats の 初打鍵の数・Σln・Σln²
 * 本人はメールで書かれているので、名簿（学習者ID）で引く。名簿にない人の行は取り込まない。
 * before より前の行だけ（それ以後は新しい形の記録がある）。返す：[{ ts, lid, grade, cls, no, app, context, skills }]
 */
function lbLegacySessions_(unit, before) {
  useUnit_(unit);
  if (UNIT.isReview) return [];   // 学年まとめの単元は新しい形の記録から始まった。過去の記録は無い
  if (typeof Base === 'undefined' || !hubRoster_()) return [];
  var sh = ss_().getSheetByName(SHEETS.LOG);
  if (!sh || sh.getLastRow() < 2) return [];
  var lidOf = {};
  Base.roster().forEach(function (r) { if (r.lid) { if (r.mail) lidOf[r.mail] = r.lid; lidOf['lid:' + r.lid] = r.lid; } });
  // 新しい形の最初の回は log にも書かれ、その時刻は少し早い（同じ送信の中で log が先）。1分の幅を引いて、同じ回を二重に数えない
  var cut = before ? new Date(before).getTime() - 60000 : Infinity, out = [];
  // 単元ごとの GAS だった頃のシートは列の並びが違うことがある（モード名が無いなど）。見出しで引いて、今の並びに直す
  var all = sh.getRange(1, 1, sh.getLastRow(), Math.max(sh.getLastColumn(), 1)).getValues();
  var head = all[0].map(function (h) { return String(h).trim(); }), at = LOG_HEAD_.map(function (h) { return head.indexOf(h); });
  if (at[LOG_COL_.TS] < 0 || at[LOG_COL_.MAIL] < 0) throw new Error('log の見出しに ts・email がありません');
  // 取り込めなかった訳を先生に出すための数（氏名・メールは出さない）
  var stat = out.stat = { rows: 0, noRoster: 0, noType: 0 };
  all.slice(1).forEach(function (raw) {
    var r = at.map(function (i) { return i < 0 ? '' : raw[i]; });
    var ts = rowTime_(r[LOG_COL_.TS]);
    if (!ts || ts >= cut) return;
    stat.rows++;
    var lid = lidOf[String(r[LOG_COL_.MAIL]).trim().toLowerCase()];
    if (!lid) { stat.noRoster++; return; }
    var skills = {};
    String(r[LOG_COL_.TSTAT] || '').split(',').forEach(function (part) {
      var v = part.split(':');
      if (v.length < 2 || !v[0]) return;   // 古い記録は時間の欄が少ない。正答の数だけは使う
      skills[lbSkill_(v[0])] = { n: Number(v[1]) || 0, ok: Number(v[1]) || 0, tn: v.length < 8 ? 0 : Number(v[3]) || 0, sl: Number(v[6]) || 0, sl2: Number(v[7]) || 0, mis: {} };
    });
    String(r[LOG_COL_.MISS] || '').split(',').forEach(function (m) {
      var t = m.split(':')[0];
      if (!t) return;
      var k = lbSkill_(t), sk = skills[k] || (skills[k] = { n: 0, ok: 0, tn: 0, sl: 0, sl2: 0, mis: {} });
      sk.n++;
    });
    if (!Object.keys(skills).length) { stat.noType++; return; }
    out.push({ ts: new Date(ts), lid: lid, grade: Number(r[LOG_COL_.GRADE]) || 0, cls: String(r[LOG_COL_.CLS]), no: Number(r[LOG_COL_.NO]) || 0,
      app: 'tamath', context: 'live', skills: skills });
  });
  return out;
}
/** 過去の記録を取り込める単元（登録済み）。{ key, unit } */
function lbLegacySources_() {
  return unitIds_().filter(function (id) { return !!unitSheetId_(id); }).map(function (id) { return { key: 'tamath:' + id, unit: id }; });
}

/** 算数TA の技能の目録（全単元の型）。到達の基準の初期値は正答率90%・20問以上（単元ごとに Unit.gs の mastery で直せる） */
function tamathCatalog_() {
  var skills = [];
  unitIds_().forEach(function (id) {
    var u = UNIT_DEFS[id], types = u.types || {};
    if (u.isReview) return;
    Object.keys(types).forEach(function (t) {
      var sk = { key: 'math/' + id + '/' + t, label: (u.title ? String(u.title).replace(/\s*タイムアタック.*$/, '') + '：' : '') + String(types[t]), grade: Number(u.grade) || 0 };
      if (u.mastery) sk.mastery = u.mastery;
      skills.push(sk);
    });
  });
  return { app: 'tamath', title: '算数タイムアタック', version: ENGINE_VER, skills: skills, mastery: { minN: 20, acc: 0.9, gmMs: 0, windowWeeks: 4 }, directives: ['weight'] };
}
/** 集計が読む記録先（登録済みの単元のスプレッドシート）。学習BASE の夜の処理が使う */
function lbSessionSources_() {
  var gp = PropertiesService.getScriptProperties(), out = [];
  unitIds_().forEach(function (id) {
    var sid = unitSheetId_(id);
    if (!sid) return;
    try { out.push({ app: 'tamath', key: 'tamath:' + id, ss: SpreadsheetApp.openById(sid) }); } catch (e) { console.error(id + ' を開けません: ' + e.message); }
  });
  return out;
}

/** 名前の頭に単元の id を付ける CacheService（今までの呼び方 get/put/remove/…All をそのまま使える） */
function nsCache_(id) {
  var c = CacheService.getScriptCache(), p = 'u:' + id + ':';
  function pre(keys) { return keys.map(function (k) { return p + k; }); }
  return {
    get: function (k) { return c.get(p + k); },
    put: function (k, v, t) { return t === undefined ? c.put(p + k, v) : c.put(p + k, v, t); },
    remove: function (k) { return c.remove(p + k); },
    getAll: function (keys) {
      var got = c.getAll(pre(keys)), out = {};
      keys.forEach(function (k) { if (got[p + k] != null) out[k] = got[p + k]; });
      return out;
    },
    putAll: function (m, t) { var o = {}; for (var k in m) o[p + k] = m[k]; return t === undefined ? c.putAll(o) : c.putAll(o, t); },
    removeAll: function (keys) { return c.removeAll(pre(keys)); }
  };
}

/** 名前の頭に単元の id を付ける ScriptProperties */
function nsProps_(id) {
  var g = PropertiesService.getScriptProperties(), p = 'u:' + id + ':';
  return {
    getProperty: function (k) { return g.getProperty(p + k); },
    setProperty: function (k, v) { g.setProperty(p + k, v); return this; },
    deleteProperty: function (k) { g.deleteProperty(p + k); return this; }
  };
}

/**
 * 画面からの呼び出しの入口（まとめたプロジェクトだけで使う）。
 * 画面の google.script.run.xxx(…) は、画面側の差し替え（multiShim_）でここに来る。
 * 呼べるのは、今まで画面から直接呼べた関数（プロジェクトに書いた、名前が _ で終わらない大域の関数）と同じ範囲。
 * 組み込みの関数（eval など）は呼ばせない（呼べると、画面から任意のコードを所有者の権限で動かせてしまう）。
 */
var API_DENY_ = { apiCall: 1, doGet: 1, setup: 1, registerUnitSheet: 1, listUnitSheets: 1,
  nightlyAggregate: 1, rolloverRoster: 1, resetDaily: 1, nightlyAggregateAll: 1, rolloverRosterAll: 1, resetDailyAll: 1,
  continueAll: 1, include: 1, checkUnit: 1, baseSetHub: 1, baseClearCache: 1,
  importUnitSheetsFromHub: 1, switchHubLinks: 1, restoreHubLinks: 1, forgetCreatedUnitSheets: 1 };
function apiCall(unitId, name, args) {
  var uk = parseUnitKey_(unitId);
  useUnit_(uk.unit);
  if (uk.as) setActAs_(uk.as);
  name = String(name || '');
  var fn = typeof LB_RESOLVE_ === 'function' ? LB_RESOLVE_(name) : globalThis[name];
  // 組み込みの関数（eval・Function など）は呼ばせない。GAS が画面から呼ばせるのも、プロジェクトに書いた関数だけ
  var native = typeof fn === 'function' && /\[native code\]/.test(Function.prototype.toString.call(fn));
  if (!/^[A-Za-z][A-Za-z0-9]*$/.test(name) || API_DENY_[name] || typeof fn !== 'function' || native) {
    throw new Error('呼べない関数です: ' + name);
  }
  return fn.apply(null, Array.isArray(args) ? args : []);
}

/**
 * 画面の google.script.run を、apiCall を通るものに差し替える小さな script。
 * index.html / teacher.html の head でテンプレートとして埋め込む。単元が1つのプロジェクトでは空。
 * withSuccessHandler / withFailureHandler / withUserObject のつなぎ方は今までどおり使える。
 */
function multiShim_() {
  if (!isMulti_()) return '';
  return '<script>(function(){' +
    'if(typeof google==="undefined"||!google.script||!google.script.run)return;' +
    'var real=google.script.run,KEY=' + JSON.stringify(String(UNIT.id) + (ACT_.lid ? '|as=' + ACT_.lid : '')) + ';' +
    'var W={withSuccessHandler:1,withFailureHandler:1,withUserObject:1};' +
    'function mk(h){return new Proxy({},{get:function(t,k){' +
    'if(W[k])return function(f){var n={};for(var x in h)n[x]=h[x];n[k]=f;return mk(n);};' +
    'return function(){var r=real;for(var x in h)r=r[x](h[x]);' +
    'return r.apiCall(KEY,k,Array.prototype.slice.call(arguments));};}});}' +
    'try{Object.defineProperty(google.script,"run",{value:mk({}),configurable:true,writable:true});}' +
    'catch(e){google.script.run=mk({});}})();</script>';
}

/** この単元の画面の URL。まとめたプロジェクトでは ?unit=<id> を付ける */
function unitUrl_(extra) {
  var u = '';
  try { u = ScriptApp.getService().getUrl() || ''; } catch (e) { return ''; }
  if (!u) return '';
  var q = [];
  if (appQuery_()) q.push(appQuery_());
  if (isMulti_()) q.push('unit=' + encodeURIComponent(UNIT.id));
  if (extra) q.push(extra);
  return q.length ? u + (u.indexOf('?') >= 0 ? '&' : '?') + q.join('&') : u;
}

/**
 * 毎晩・毎朝の処理を全単元について回す。1単元が失敗しても他は続ける。
 * 1回の実行は6分で止められる（GAS の上限）。単元ごとのプロジェクトでは単元ごとに6分あったが、
 * まとめると全単元で6分になる。そこで4分半を越えたら残りの単元をプロパティに残し、
 * 1分後に continueAll で続きを回す（残りが無くなるまで繰り返す）。
 */
var ALL_BUDGET_MS_ = 270 * 1000;
var ALL_TODO_KEY_ = 'all_todo';
var ALL_JOBS_ = {
  nightlyAggregate: function () { nightlyAggregate(); },
  rolloverRoster: function () { rolloverRoster(new Date()); },
  resetDaily: function () { resetDaily(); }
};
function runAll_(job, ids) {
  var gp = PropertiesService.getScriptProperties(), errs = [];
  // 学習BASE の夜の処理では、この前に本だな用の集計が走る。その時間も含めて6分に収める
  var start = typeof LB_JOB_START === 'number' && LB_JOB_START ? LB_JOB_START : Date.now();
  ids = (ids || unitIds_()).slice();
  while (ids.length) {
    if (Date.now() - start > ALL_BUDGET_MS_) {
      var todo = {};
      try { todo = JSON.parse(gp.getProperty(ALL_TODO_KEY_) || '{}'); } catch (e) {}
      todo[job] = ids;
      gp.setProperty(ALL_TODO_KEY_, JSON.stringify(todo));
      ScriptApp.newTrigger('continueAll').timeBased().after(60 * 1000).create();
      break;
    }
    var id = ids.shift();
    // スプレッドシートが未登録の単元（まだ誰も開いていない）は飛ばす。夜の処理で空のスプレッドシートを作らない
    if (!unitSheetId_(id)) continue;
    try { useUnit_(id); ALL_JOBS_[job](); }
    catch (e) { errs.push(id + ': ' + (e && e.message || e)); console.error(job + ' ' + id + ' 失敗: ' + (e && e.message || e)); }
  }
  return errs;
}
function nightlyAggregateAll() { return runAll_('nightlyAggregate'); }
function rolloverRosterAll() { return runAll_('rolloverRoster'); }
function resetDailyAll() { return runAll_('resetDaily'); }
/** 時間切れで残った単元の続き（runAll_ が1回だけの自動実行で呼ぶ） */
function continueAll() {
  ScriptApp.getProjectTriggers().forEach(function (t) {
    if (t.getHandlerFunction() === 'continueAll') ScriptApp.deleteTrigger(t);
  });
  var gp = PropertiesService.getScriptProperties(), todo = {};
  try { todo = JSON.parse(gp.getProperty(ALL_TODO_KEY_) || '{}'); } catch (e) {}
  gp.deleteProperty(ALL_TODO_KEY_);
  var errs = [];
  Object.keys(todo).forEach(function (job) {
    if (ALL_JOBS_[job]) errs = errs.concat(runAll_(job, todo[job].filter(function (id) { return unitIds_().indexOf(id) >= 0; })));
  });
  return errs;
}

/** 名簿をハブから Base.gs で読むか（Base.gs が貼られ、ハブが設定されている時） */
function hubRoster_() {
  try { return typeof Base !== 'undefined' && !!Base.hubId(); } catch (e) { return false; }
}

/** 全単元をまとめたプロジェクトで、単元を選ばずに開いた時の一覧 */
function unitIndexPage_() {
  var base = '';
  try { base = ScriptApp.getService().getUrl() || ''; } catch (e) {}
  var items = unitIds_().map(function (id) {
    var u = UNIT_DEFS[id];
    return '<li><a href="' + unitHref_(base, id) + '">' + String(u.title || id).replace(/[<>&]/g, '') + '</a></li>';
  }).join('');
  return HtmlService.createHtmlOutput('<base target="_top"><meta name="viewport" content="width=device-width, initial-scale=1">' +
    '<div style="font-family:sans-serif;font-size:20px;line-height:2;padding:16px"><ul>' + items + '</ul></div>').setTitle('算数タイムアタック');
}

function sh_(name) {
  var s = ss_().getSheetByName(name);
  if (!s) throw new Error('シートが見つかりません: ' + name);
  return s;
}

function email_() {
  // 教師が児童の代わりに取り組んでいる時は、その児童として振る舞う（setActAs_ で確かめた後だけ）。
  // メールの無い転入生は 'lid:<学習者ID>' を本人のメールの代わりに使う（今の記録の列に入る）
  if (ACT_.learner) return ACT_.learner.mail || ('lid:' + ACT_.learner.lid);
  var e = Session.getActiveUser().getEmail();
  return e ? e.toLowerCase() : '';
}

/* ------------------------------------------------------------
 *  代わりに取り組む（学習BASE の中だけ）
 *  教師が学習BASE で児童を選ぶと、URL に &as=<学習者ID> が付く。画面からの呼び出しでは、単元の欄に
 *  'kuku|as=<学習者ID>' として載る（読み込み係の呼び出しの形を変えずに運ぶため）。
 *  実行のたびに Base.actAs で「開いた人が教師で、その学級を見てよいか」を確かめ、通った時だけ児童として振る舞う。
 * ------------------------------------------------------------ */
var ACT_ = { lid: '', learner: null, by: '' };
function setActAs_(lid) {
  lid = String(lid || '').trim();
  if (!lid) return;
  if (typeof Base === 'undefined' || !hubRoster_()) throw new Error('代わりに取り組むは、学習BASE の中でだけ使えます');
  var r = Base.actAs(lid);                   // 教師でない・担当外・名簿にいない なら止まる
  ACT_ = { lid: lid, learner: r.learner, by: r.by };
}
/** 'kuku|as=L…' を { unit, as } に分ける */
function parseUnitKey_(k) {
  var s = String(k || ''), i = s.indexOf('|as=');
  return i < 0 ? { unit: s, as: '' } : { unit: s.slice(0, i), as: s.slice(i + 4) };
}

function today_() {
  return Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy-MM-dd');
}

/** log の ts を数値時刻にする。読めなければ 0（＝期間窓で捨てない側に倒す） */
function rowTime_(x) {
  if (x instanceof Date) return x.getTime();
  var d = new Date(x);
  return isNaN(d.getTime()) ? 0 : d.getTime();
}

/** シートが日付を Date に変換していても文字列比較できるようにする */
function dstr_(v) {
  if (v instanceof Date) return Utilities.formatDate(v, Session.getScriptTimeZone(), 'yyyy-MM-dd');
  return String(v);
}

function domainOf_(mail) {
  var at = String(mail || '').lastIndexOf('@');
  return at < 0 ? '' : String(mail).slice(at + 1);
}

function isTeacherDomain_(mail) { return domainOf_(mail) === TEACHER_DOMAIN; }

/**
 * 名簿になくても試用できる（記録しない＝分析の対象にもならない）。
 * 教師ドメインに限らず、ログインしている全員。
 * 名簿にない児童は「おためし」として全モードを使える。記録されないので、
 * 転入直後や他学年の児童が触っても分析は濁らない。
 */
function isGuest_(mail) { return !!mail; }

function toBool_(x) {
  if (x === true) return true;
  if (x === false || x === '' || x == null) return false;
  var s = String(x).trim().toLowerCase();
  return s === 'true' || s === '1' || s === 'on' || s === 'yes' || s === '○';
}

function config_() {
  var hit = cache_().get('config');
  if (hit) return JSON.parse(hit);

  var def = defaults_(), c = {};
  for (var k in def) c[k] = def[k];
  var v = sh_(SHEETS.CONFIG).getDataRange().getValues();
  for (var i = 1; i < v.length; i++) {
    var key = String(v[i][0]).trim();
    if (!key) continue;
    c[key] = (typeof def[key] === 'number') ? Number(v[i][1]) : v[i][1];
  }
  cache_().put('config', JSON.stringify(c), TTL.config);
  return c;
}

function isTeacher_(mail) {
  if (!mail) return false;
  if (isTeacherDomain_(mail)) return true;          // 設定を読まずに済むので先に見る
  try { if (mail === ss_().getOwner().getEmail().toLowerCase()) return true; } catch (e) {}
  // config.teachers は例外の口。別ドメインの教師（支援員・非常勤など）を1件ずつ足す
  var list = String(config_().teachers || '').toLowerCase().split(',');
  for (var i = 0; i < list.length; i++) if (list[i].trim() === mail) return true;
  return false;
}

/** いまの年度（4月始まり）を返す */
function curSchoolYear_() { return fyOfTime_(Date.now()); }

/** その時刻が属する年度（4月始まり。月の境目はスクリプトのタイムゾーンで見る）。読めなければ 0。年度の境目の正本 */
function fyOfTime_(ts) {
  if (!ts) return 0;
  var d = new Date(ts), tz = Session.getScriptTimeZone();
  var y = Number(Utilities.formatDate(d, tz, 'yyyy')), m = Number(Utilities.formatDate(d, tz, 'M'));
  return m >= 4 ? y : y - 1;
}

/** 年度のはじめ（4/1 0:00）の時刻。年度の境目はここと fyOfTime_ の2箇所にだけ書く */
function fyStartMs_(fy) { return new Date(fy, 3, 1).getTime(); }

/**
 * 名簿の行を正規化して返す。{ mail, grade, cls, no, name } の配列。
 *
 * fy を省略すると現在年度（roster シート）。fy を渡すとその年度の名簿:
 *   - fy === 現在年度      → roster（ライブ。新しい児童がすぐ乗る）
 *   - 過去年度で roster_<fy> あり → そのシート（年度アーカイブ）
 *   - 過去年度で roster_<fy> なし → []（呼び出し側が log の行から組み立てる）
 *
 * 学年ごとのハブから複数の IMPORTRANGE を縦積みで取り込むと、
 * 各ソースのヘッダ行が途中に混ざるので、'@' を含まない行（ヘッダ・空行）を除く。
 * 氏名の有無はここでは見ない（見るのは呼び出し側）。
 */
function rosterRows_(fy) {
  if (fy === undefined) fy = curSchoolYear_();
  if (hubRoster_()) {
    // ハブの名簿を Base.gs で読む（IMPORTRANGE をやめる）。過去年度はハブの roster_<年度>、
    // 無ければ今までどおり単元のスプレッドシートの roster_<年度>（4/1 に単元ごとに残していた分）
    var hr = Base.roster(fy).map(function (r) { return { mail: r.mail || (r.lid ? 'lid:' + r.lid : ''), grade: r.grade, cls: r.cls, no: r.no, name: r.name }; })
      .filter(function (r) { return r.mail; });   // メールの無い転入生は 'lid:<学習者ID>'（代わりに取り組んだ記録の本人）
    if (hr.length || fy === curSchoolYear_()) return hr;
  }
  var s;
  if (fy === curSchoolYear_()) {
    s = sh_(SHEETS.ROSTER);                    // 現在年度は常にライブの roster
  } else {
    s = ss_().getSheetByName('roster_' + fy); // 過去年度は年度名簿だけ（無ければ無い）
    if (!s) return [];
  }
  var v = s.getDataRange().getValues();
  var out = [], seen = {};
  for (var i = 1; i < v.length; i++) {
    var mail = String(v[i][0] || '').trim().toLowerCase();
    if (!mail || mail.indexOf('@') < 0) continue;
    var r = { mail: mail, grade: Number(v[i][1]),
              cls: String(v[i][2] || '').trim(), no: Number(v[i][3]),
              name: String(v[i][4] || '').trim() };
    // 同じ児童が複数のハブの名簿に載っていると、縦積みで行が重複する。
    // 正本は先に出てきた行。ただし先の行が氏名なし・後の行が氏名ありなら
    // 後の行を使う（記録・分析の対象になる児童を消さないため）
    if (seen[mail] === undefined) { seen[mail] = out.length; out.push(r); }
    else if (!out[seen[mail]].name && r.name) out[seen[mail]] = r;
  }
  return out;
}

function child_(mail) {
  if (!mail) return null;
  var key = 'roster_' + mail;
  var hit = cache_().get(key);
  if (hit) return JSON.parse(hit);

  var rows = rosterRows_();
  for (var i = 0; i < rows.length; i++) {
    if (rows[i].mail === mail) {
      // 氏名の無い登録は記録・分析の対象にしない。本人はゲストとして使える
      var r = rows[i];
      if (!r.name) continue;
      var c = { email: mail, grade: r.grade, cls: r.cls, no: r.no, name: r.name };
      cache_().put(key, JSON.stringify(c), TTL.roster);
      return c;
    }
  }
  return null;   // 未登録はキャッシュしない（名簿追加が即反映されるように）
}

/**
 * 名簿に email と氏名の両方がある児童のメール集合。{ mail: true }
 * 記録が書き込めるのはこの児童だけだが、集計側でも同じ条件で絞る。
 * 名簿から氏名を消した児童の過去分まで weak_child に残ると、
 * 「分析の対象は名簿にある児童だけ」という約束が画面上で破れるため。
 */
function namedMails_() {
  var set = {};
  rosterRows_().forEach(function (r) {
    if (r.name) set[r.mail] = true;
  });
  return set;
}

function classKey_(c) { return c.grade + '-' + c.cls; }

/* ---- モードの解禁フラグ（学年既定 + クラスごとの上書き） ---- */

/**
 * クラスごとの公開設定。{ '3-1': { modes: {1:true,2:false,...}, seqOff: false } }
 *
 * 公開はモード単位で持つ。以前は「フラグ」（かけ算の拡張・計算モードなど）を単元が
 * 宣言し、複数のモードが1つのフラグを共有していた。その形では
 * 「わり算9×16 だけ閉じる」ができず、`flag: null` のモードは閉じる手段が無かった。
 * 20モードのうち単独で閉じられるものが1つも無い状態だったので、モード単位にした。
 */
/**
 * class_config の1列目（クラス名「学年-組」）を文字列に戻す。
 * スプレッドシートは「3-1」を日付（3月1日）として受け取ってしまい、読むと Date が返る。
 * そのままだと名簿のクラス（"3-1"）と一致せず、公開したモードが児童に1つも出ない。
 * Date なら月-日に読み替えて元の「学年-組」に戻す（保存時は列を文字列の書式にして、そもそも化けないようにする）。
 */
function clsCell_(x) {
  if (Object.prototype.toString.call(x) === '[object Date]' && !isNaN(x.getTime())) {
    return (x.getMonth() + 1) + '-' + x.getDate();
  }
  return String(x == null ? '' : x).trim();
}

function classConfig_(fresh) {
  // 教師画面は fresh で呼ぶ。設定した本人が見る画面が、
  // 最大60秒古い写しを見せると「保存できていない」と区別がつかない。
  // 児童側は毎回シートを読むと重いので、これまでどおりキャッシュを使う。
  if (!fresh) {
    var hit = cache_().get('classcfg');
    if (hit) return JSON.parse(hit);
  }
  var map = {};
  var sh = ss_().getSheetByName(SHEETS.CLASS);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getDataRange().getValues();
    var head = v[0].map(String);
    for (var i = 1; i < v.length; i++) {
      var ck = clsCell_(v[i][0]);
      if (!ck) continue;
      var row = { modes: {}, seqOff: false };
      modeIds_().forEach(function (id) {
        var col = head.indexOf('mode_' + id);
        if (col >= 0) row.modes[id] = toBool_(v[i][col]);
      });
      var sc = head.indexOf('seq_off');
      if (sc >= 0) row.seqOff = toBool_(v[i][sc]);
      var nc = head.indexOf('n_unlock');
      if (nc >= 0) row.nUnlock = toBool_(v[i][nc]);
      map[ck] = row;
    }
  }
  cache_().put('classcfg', JSON.stringify(map), TTL.config);
  return map;
}

/**
 * そのクラスで公開されているモード。{ modeId: true/false }
 *
 * 学年による既定は持たない。教師が class_config で明示したものだけを開ける。
 * 「学年が3以上なら自動で開く」は、担任が触っていないのに開いている状態を作る。
 * どのモードを出すかは進度の判断なので、既定で開けない側に倒す。
 */
function openFor_(grade, cls) {
  var over = classConfig_()[grade + '-' + cls];
  var out = {};
  modeIds_().forEach(function (id) { out[id] = !!(over && over.modes[id]); });
  // pair のあるモード（図なし等の別記録版）は、相方の公開設定に従う。class_config に列を持たない
  UNIT.modes.forEach(function (m) { if (m.pair) out[m.id] = !!out[m.pair]; });
  return out;
}

/** そのクラスが順次開放を外しているか */
function seqOffFor_(grade, cls) {
  var over = classConfig_()[grade + '-' + cls];
  return !!(over && over.seqOff);
}

/** gateN：段階解放を使うクラスなら児童の正答回数 N、使わないなら null（nGateFor_） */
function modeAllowed_(mode, open, seqOff, tries, gateN) {
  var m = modeDef_(mode);
  if (!m) return false;
  if (!open[m.id]) return false;
  if (!nMet_(m, gateN)) return false;
  return needsMet_(m, seqOff, tries);
}

/*
 * 正答回数による段階解放（UNIT.nUnlock = { モード: 必要な正答回数 }）。
 * 正答回数 N はメニューの「正答回数の図」と同じ数（モードごとの本番の正答 × 育ちの倍率、切り捨ての合計）。
 * 児童が画面で見ている数で開くので、次がいつ開くかを自分で見通せる。
 * 成績（1回の正答数）ではなく累計なので、遅い子も続ければ必ず届く（needsMet_ の注記と同じ理由）。
 * クラスごとに class_config の n_unlock で入れる。pair のモードは相方の閾値に従う。
 */
function hasNUnlock_() { return !!(UNIT.nUnlock && Object.keys(UNIT.nUnlock).length); }
function nNeed_(m) { var t = UNIT.nUnlock || {}; return Number(t[m.pair || m.id]) || 0; }
function nMet_(m, gateN) { return gateN == null || nNeed_(m) <= gateN; }
function nUnlockFor_(grade, cls) {
  var over = classConfig_()[grade + '-' + cls];
  return hasNUnlock_() && !!(over && over.nUnlock);
}
/** 正答回数 N（index.html の menuFigCount_ と同じ式） */
function figCount_(tcm) {
  var gw = growWeights_(), n = 0;
  Object.keys(tcm || {}).forEach(function (m) { n += Math.floor((Number(tcm[m]) || 0) * (Number(gw[m]) || 1)); });
  return n;
}
function nGateFor_(c, mail) {
  if (!nUnlockFor_(c.grade, c.cls)) return null;
  var e = summaryIndex_(config_().limit_sec)[mail] || {};
  return figCount_(e.tcm);
}

/**
 * 順次開放。前のモードを規定回数やるまで、次のモードを開けない。
 *
 *   modes: [{ id: 2, needs: { mode: 1, tries: 3 } }]
 *
 * 条件を「回数」にしてあるのは、成績（正答数）にすると閾値の適正値が学級ごとに違い、
 * 下位層が最後のモードに永久に到達しないため。README が到達バッジを却下したのと
 * 同型の欠陥で、それを個人内評価ではなく解禁の顔をして持ち込むことになる。
 * 回数なら遅い子でも必ず到達し、順序だけが担保される。
 *
 * class_config の seq_off にチェックを入れると、そのクラスだけ順序を外せる
 * （授業で全員に同じモードをやらせる場面のため）。
 *
 * tries が無いとき（名簿にない試用者）は開けておく。記録が無いので条件を判定できず、
 * 閉じる側に倒すと試用そのものができなくなる。
 */
function needsMet_(m, seqOff, tries) {
  var nd = m.needs || (m.pair && (modeDef_(m.pair) || {}).needs);
  if (!nd) return true;
  if (!tries) return true;
  if (seqOff) return true;
  return (Number(tries[nd.mode]) || 0) >= Number(nd.tries);
}

/**
 * まだ開いていないモードに、開け方の案内文を付ける。{ モードid: 文言 }
 * 教師が非公開にしたモードはここに入れない（画面から消えるので案内する相手がいない）。
 */
function lockNotes_(open, seqOff, tries, gateN) {
  var out = {};
  UNIT.modes.forEach(function (m) {
    if (!open[m.id]) return;
    if (!nMet_(m, gateN)) { out[m.id] = 'せいかいの かいすうが ' + nNeed_(m) + ' に なると あきます'; return; }
    if (needsMet_(m, seqOff, tries)) return;
    var nd = m.needs || modeDef_(m.pair).needs;
    out[m.id] = '「' + modeName_(nd.mode) + '」を ' +
                nd.tries + 'かい やると あきます';
  });
  return out;
}

/** 順次開放を使う単元か。教師画面に「じゅんばん解除」の列を出すかの判定に使う */
function hasNeeds_() {
  for (var i = 0; i < UNIT.modes.length; i++) if (UNIT.modes[i].needs) return true;
  return false;
}

function modeDef_(id) {
  for (var i = 0; i < UNIT.modes.length; i++) if (UNIT.modes[i].id === Number(id)) return UNIT.modes[i];
  return null;
}

function modeIds_() { return UNIT.modes.map(function (m) { return m.id; }); }

/** class_config で公開を決めるモード（pair のあるモードは相方に従うので除く） */
function cfgModeIds_() { return UNIT.modes.filter(function (m) { return !m.pair; }).map(function (m) { return m.id; }); }

/** class_config の見出し。class | mode_1 … mode_n | seq_off（順次開放を使う単元だけ） */
function classHead_() {
  var head = ['class'].concat(cfgModeIds_().map(function (id) { return 'mode_' + id; }));
  if (hasNeeds_()) head.push('seq_off');
  if (hasNUnlock_()) head.push('n_unlock');
  return head;
}

/** シート上で mode 番号の意味が分かるように、名前も並べて記録する */
function modeName_(m) { var d = modeDef_(m); return d ? d.name : ('mode' + m); }

/* ============================================================
 *  出題 — 生成はサーバーだけが行う
 * ============================================================ */

function rng_(seed) {
  return function () {
    seed |= 0; seed = seed + 0x6D2B79F5 | 0;
    var t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}
function ri_(rand, lo, hi) { return lo + Math.floor(rand() * (hi - lo + 1)); }
function pick_(rand, arr) { return arr[Math.floor(rand() * arr.length)]; }

/**
 * そのモードに出る問題型を、gen を実際に回して求める。
 * Unit.gs に pool を別途宣言させると gen と二重管理になり、
 * 片方だけ直したときに「練習の選択肢」と「実際に出る問題」がずれる。
 * 出題の正本は gen ひとつだけ、を保つために derive する。
 *
 * 300回引く。プールが4型なら取りこぼす確率は事実上ゼロ。
 * 極端に出現率の低い型（1%未満）を作った単元では取りこぼしうる。
 */
function typesInMode_(mode) {
  var rand = rng_(20260903), seen = {}, out = [];
  for (var i = 0; i < 300; i++) {
    var t = UNIT.gen(rand, Number(mode)).t;
    if (t && !seen[t]) { seen[t] = true; out.push(t); }
  }
  return out;
}

function typesByMode_() {
  var hit = cache_().get('typesbymode');
  if (hit) return JSON.parse(hit);
  var out = {};
  modeIds_().forEach(function (m) { out[m] = typesInMode_(m); });
  cache_().put('typesbymode', JSON.stringify(out), 3600);
  return out;
}

/** 直前3問と同じ問題を避けながら n 問作る */
function genQueue_(seed, mode, n) {
  var rand = rng_(seed);
  if (typeof UNIT.queue === 'function') return UNIT.queue(rand, Number(mode), n);
  var out = [], recent = [];
  for (var i = 0; i < n; i++) {
    var it, guard = 0;
    do { it = UNIT.gen(rand, Number(mode)); guard++; }
    while (recent.indexOf(it.tag) >= 0 && guard < 8);
    recent.push(it.tag); if (recent.length > 3) recent.shift();
    out.push(it);
  }
  return out;
}

/**
 * キュー項目（1問分の送信用の配列）の位置づけ。
 *   Q: 出題トークン, F: 欄, ANS: 答え（F の順）, RULER: まきじゃく,
 *   T: 問題型, DIAL: はかりの文字盤, ROWS: 並べ方, VEIL: 覆い, FIG: 図
 *
 * 書き込みは packQueue_、読み取りは index.html の2箇所（begin/beginPractice）と
 * tests/divmod.test.cjs。同じ1問をオブジェクトで組み立てるのが
 * nextPracticeItem と index.html の pFetch（キーはここの小文字）。
 * 添字・キーを変えるときは両側を同じこの表で揃えること
 * （配列の並び自体は送信中データとの互換なので変えない）。
 */
var QI_ = { Q:0, F:1, ANS:2, RULER:3, T:4, DIAL:5, ROWS:6, VEIL:7, FIG:8, COL:9, META:10 };

/**
 * 送信用に切り詰める（配列の並びは QI_）。
 *
 * 並べ方（rows）と覆い（veil）を問題ごとに載せるのは、まきじゃくや文字盤と同じ理由。
 * 単元が「この問題はこう並べる」と決められないと、共通画面が単元ごとの形を
 * 知ることになり、依存が逆流する。
 */
function packQueue_(q) {
  return q.map(function (x) {
    var it = [];
    it[QI_.Q] = x.q;
    it[QI_.F] = x.f;
    it[QI_.ANS] = x.f.map(function (k) { return x.ans[k]; });
    it[QI_.RULER] = x.ruler || null;
    it[QI_.T] = x.t;
    it[QI_.DIAL] = x.dial || null;
    it[QI_.ROWS] = x.rows || null;
    it[QI_.VEIL] = (x.veil == null ? null : x.veil);
    it[QI_.FIG] = x.fig || null;
    it[QI_.COL] = x.col ? 1 : 0;
    it[QI_.META] = x.meta || null;
    return it;
  });
}

/* ============================================================
 *  ルーティング
 * ============================================================ */

function include(name) {
  var src = lbFile_(name);
  if (src != null) return src;
  return HtmlService.createHtmlOutputFromFile(name).getContent();
}

function doGet(e) {
  if (isMulti_()) {
    var uid = (e && e.parameter && e.parameter.unit) || '';
    if (!uid || !Object.prototype.hasOwnProperty.call(UNIT_DEFS, uid)) return unitIndexPage_();
    useUnit_(uid);
    if (e.parameter.as) setActAs_(e.parameter.as);
  }
  ensureReady_();
  var page = (e && e.parameter && e.parameter.page) || '';
  if (page === 'teacher') {
    if (!isTeacher_(email_())) {
      return HtmlService.createHtmlOutput('<p style="font-family:sans-serif">この画面を開く権限がありません。</p>');
    }
    var t = tplFromFile_('teacher');
    // ハブの「協力プレイ↗」は ?page=teacher&tab=coop、学習BASE の「ようご」は &tab=term で来る。最初に開くタブ（知らない値は既定のタブ）
    t.startTab = ['mode', 'coop', 'term', 'set', 'ana', 'past'].indexOf(e.parameter.tab) >= 0 ? e.parameter.tab : '';
    return t.evaluate()
      .setTitle(UNIT.teacherTitle)
      .addMetaTag('viewport', 'width=device-width, initial-scale=1');
  }
  var useShell = typeof LB_APP_COMMIT !== 'undefined' && typeof LB_APP_REPO !== 'undefined' && !(e && e.parameter && e.parameter.full);
  return (useShell ? webShell_() : tplFromFile_('index').evaluate())
    .setTitle(UNIT.title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/* ============================================================
 *  児童用 API
 * ============================================================ */

function boot() {
  var mail = email_();
  if (!mail) return { ok: false, msg: 'ログイン情報を取得できません。学校のアカウントで開いてください。' };
  var cfg = config_();
  var c = child_(mail);

  // 単元が UNIT.settings で宣言した設定だけを児童画面に渡す。
  // Core はキーの意味を知らない（何に使うかは単元と index.html の描画側の取り決め）。
  var uset = {};
  (UNIT.settings || []).forEach(function (s) {
    var v = cfg[s.key];
    uset[s.key] = (s.type === 'text') ? v : Number(v);
  });

  var base = {
    ok: true,
    ver: ENGINE_VER,               // 画面側は WANT_VER と比べて版ずれを検知する
    // digitCap は「宣言」なので、そのままクライアントへ渡してよい（答えは含まない）。
    // 渡さないと index.html の digitCap_() が宣言を読めず、自動確定も欄移動も動かない。
    // gen は絶対に渡さない（クライアントに出題ロジックを持たせない）。
    unit: { id: UNIT.id, title: UNIT.title, titleRuby: UNIT.titleRuby || null, modes: UNIT.modes,
            // 学年の進みの色・まちがいの赤・「？」の印の色。画面は色の値を持たず、ここから受け取る
            grade: UNIT.grade, category: UNIT.category || 'grade', interaction: UNIT.interaction || null, menuFigure: UNIT.menuFigure || '', colDir: !!UNIT.colDir, nUnlock: UNIT.nUnlock || null, accent: gradeAccent_(), alert: ALERT_COLOR_, q: questionColor_(),
            units: UNIT.units || {}, digitCap: UNIT.digitCap || {},
            // 型を絞った練習の選択肢。ラベルは types、どの型がどのモードに出るかは gen から導出
            types: UNIT.types || {}, typesByMode: typesByMode_(),
            // 合計で判定するときの換算率。index.html が単位名を決め打ちしないために渡す
            scale: UNIT.scale || {},
            // 欄ごとの数字の字形（九九の「八九72」を漢数字で見せるなど）。
            // digitCap と同じく「宣言」であって、答えは含まない
            glyph: UNIT.glyph || {},
            // 目立たせる欄の色。これも宣言で、答えは含まない
            slotColor: UNIT.slotColor || {},
            // 背景の床（成長する図形）の第二の色。第一の色は accent（学年の色）
            floor2: floorColor_(),
            // 床の図形（design リポジトリ growing-figures の生成器の id）。宣言が無ければペンローズ
            floorPattern: UNIT.floorPattern || 'penrose' },
    settings: uset,
    limitSec: cfg.limit_sec, missLimit: cfg.miss_limit, keyGap: Number(cfg.key_gap)
  };

  // 教師が児童画面から教師画面へ移れるようにする。
  // 児童のアカウントではこの2つが入らないので、リンク自体が描かれない
  if (UNIT.isReview) {
    base.unit.isReview = true;
    base.unit.totalFloor = !!UNIT.totalFloor;
    // 同じ学年の単元がこのプロジェクトに無い（単元ごとに配った）時は出題しない。まとめた版でだけ動く
    base.unit.reviewReady = reviewUnits_(UNIT.grade).length > 0;
  }
  base.teacher = isTeacher_(mail);
  if (base.teacher) base.teacherUrl = teacherUrl_();

  if (!c) {
    if (!isGuest_(mail)) {
      return { ok: false, msg: '名簿に登録がありません。担任の先生に伝えてください。' };
    }
    var allOn = {};
    modeIds_().forEach(function (m) { allOn[m] = true; });
    base.guest = true; base.name = ''; base.grade = 0;
    base.open = allOn;                // 名簿外の試用者。記録されないので全モード出す
    base.locked = {};                 // 記録が無いので順次開放は判定できない。開けておく
    base.best = {}; base.practiceBest = {}; base.stars = {}; base.medals = {};
    base.floor = { min: 0, pace: floorPace_(null) };   // 記録が無いので床は育たない（summary も読まない）
    modeIds_().forEach(function (m) {
      base.best[m] = 0; base.practiceBest[m] = 0; base.stars[m] = 0; base.medals[m] = '';
    });
    return base;
  }

  base.guest = false; base.name = c.name; base.grade = c.grade;
  base.open = openFor_(c.grade, c.cls);
  var b = bests_(mail, cfg.limit_sec);
  base.best = b.best; base.practiceBest = b.practiceBest; base.stars = b.stars;
  base.floor = b.floor;
  base.nGate = nUnlockFor_(c.grade, c.cls);   // 段階解放のクラス。画面は本番の後に正答回数で開け直す（nUnlockRelock_）
  base.locked = lockNotes_(base.open, seqOffFor_(c.grade, c.cls), b.tries,
                           base.nGate ? figCount_(b.floor.tcm) : null);
  base.medals = medals_(classKey_(c), mail, cfg.limit_sec);
  base.coop = coopForChild_(c);   // 協力モード中なら自分の色（なければ active:false）
  // 先生が「★ おすすめを見せる」を選んだ指示の型だけ（見せない指示は画面に渡さない。出題だけが変わる）
  base.reco = lbDirectives_(mail).filter(function (d) { return d.show; }).map(function (d) { return d.t; });
  if (UNIT.isReview) {
    var rvLearned = learnedFor_(c.grade, c.cls);
    var rvStats = reviewFactsFor_(c, mail, rvLearned);
    base.reviewStats = rvStats;
    base.reviewLearnedCount = Object.keys(rvLearned).length;
    if (UNIT.totalFloor && rvStats && rvStats.hasFacts && rvStats.totalAnswers >= 0) {
      base.floor = base.floor || { min: 0, pace: {}, tcm: {}, gw: {} };
      base.floor.min = Math.round((rvStats.totalAnswers / FLOOR_REF_PER_MIN_) * 100) / 100;
      base.floor.totalAnswers = rvStats.totalAnswers;
    }
  }
  return base;
}

/**
 * 学習BASE の指示（先生が今週の3件から「手を打つ」）のうち、いまの単元の型。[{ id, t, show }]
 * 学習BASE の中で動く時だけ（LbDirectives が無い単体の GAS では []）。読めなくても練習は止めない。
 * 本人は代わりに取り組む児童（ACT_）か、開いた児童。名簿にない人・学習者ID の無い人は []
 */
function lbDirectives_(mail) {
  if (typeof LbDirectives === 'undefined' || typeof Base === 'undefined') return [];
  try {
    var learner = ACT_.learner || Base.child(mail);
    if (!learner || !learner.lid) return [];
    var pre = 'math/' + UNIT.id + '/';
    return LbDirectives.forLearner(Base.hub(), learner.lid, 'tamath').filter(function (d) { return d.skill.indexOf(pre) === 0; })
      .map(function (d) { return { id: d.id, t: d.skill.slice(pre.length), show: !!d.show }; });
  } catch (e) { console.error('指示を読めません: ' + (e && e.message || e)); return []; }
}

/**
 * 記録しない練習（むせいげん）の1問。クライアントに出題ロジックを持たせないため、
 * ここで1問ずつ作って返す。記録しないので token もシードも要らない。
 */
function nextPracticeItem(mode, type) {
  var mail = email_();
  var c = child_(mail);
  if (!c && !isGuest_(mail)) return { ok: false };
  mode = Number(mode);
  if (modeIds_().indexOf(mode) < 0) return { ok: false };
  if (c && !modeAllowed_(mode, openFor_(c.grade, c.cls),
                         seqOffFor_(c.grade, c.cls), triesForGate_(mail), nGateFor_(c, mail))) return { ok: false };

  var rand = rng_(Math.floor(Math.random() * 2147483647));
  var it;
  if (UNIT.isReview) {
    // 出題範囲は児童×モードでキャッシュし、1問ごとにシートを読まない
    it = reviewGenFromCtx_(rand, mode, reviewPracticeCtx_(c, mail, mode));
    if (!it) return { ok: false };
    // 学習BASEの型指示・型しぼりは3年生TAの型に当たらないので使わない。むせいげんは記録しない（ほかの単元と同じ）
    return {
      ok: true, q: it.q, f: it.f, ans: it.f.map(function (k) { return it.ans[k]; }),
      ruler: it.ruler || null, t: it.t || null, dial: it.dial || null,
      rows: it.rows || null, veil: (it.veil == null ? null : it.veil),
      fig: it.fig || null, col: it.col ? 1 : 0, meta: it.meta || null
    };
  }
  it = UNIT.gen(rand, mode);

  // 学習BASE の指示：「ぜんぶ」（型を選ばない練習）で、指示された型を半分の確率で出す（本番の出題は変えない）。
  // 型の当たり待ちは下の棄却法をそのまま使う。このモードに無い型は使わない
  if (!type && c) {
    var dirs = lbDirectives_(mail), inMode = typesByMode_()[mode] || [];
    var cand = dirs.filter(function (d) { return inMode.indexOf(d.t) >= 0; });
    var share = typeof LbDirectives !== 'undefined' && LbDirectives.WEIGHT_SHARE ? LbDirectives.WEIGHT_SHARE : 0.5;
    if (cand.length && Math.random() < share) type = cand[Math.floor(Math.random() * cand.length)].t;
  }

  // 型を絞った練習。gen を引き直して当たりを待つ（棄却法）。
  // 型ごとの生成関数を Unit.gs に足させると gen と二重管理になるので、
  // 出題の正本は gen のままにしておく。プールが4型なら平均4回で当たる。
  // 60回引いても当たらなければ、そのまま返す（画面が止まるよりはよい）。
  if (type) {
    for (var i = 0; i < 60 && it.t !== type; i++) it = UNIT.gen(rand, mode);
  }

  // 返す形は packQueue_ の配列と同じ1問を、QI_ の小文字のキーで渡す
  return {
    ok: true, q: it.q, f: it.f,
    ans: it.f.map(function (k) { return it.ans[k]; }),
    ruler: it.ruler || null, t: it.t || null, dial: it.dial || null,
    rows: it.rows || null, veil: (it.veil == null ? null : it.veil),
    fig: it.fig || null, col: it.col ? 1 : 0,
    meta: it.meta || null
  };
}

function startSession(mode, practice) {
  var mail = email_();
  var c = child_(mail);
  var cfg = config_();
  mode = Number(mode);
  if (modeIds_().indexOf(mode) < 0) return { ok: false, msg: 'モードが不正です。' };

  if (!c) {
    if (!isGuest_(mail)) return { ok: false, msg: '名簿に登録がありません。' };
    return {
      ok: true, guest: true, token: '',
      limitSec: cfg.limit_sec, missLimit: cfg.miss_limit,
      qs: packQueue_(UNIT.isReview
        ? reviewQueueFromCtx_(Math.floor(Math.random() * 2147483647), mode, QN, buildReviewContext_(null, mail, mode))
        : genQueue_(Math.floor(Math.random() * 2147483647), mode, QN))
    };
  }

  if (!modeAllowed_(mode, openFor_(c.grade, c.cls),
                    seqOffFor_(c.grade, c.cls), triesForGate_(mail), nGateFor_(c, mail))) {
    return { ok: false, msg: 'このモードは まだ つかえません。' };
  }

  var seed = Math.floor(Math.random() * 2147483647);
  var rvCtx = UNIT.isReview ? buildReviewContext_(c, mail, mode) : null;
  if (rvCtx && !rvCtx.pairs.length) return { ok: false, msg: 'もんだいが まだ ありません。' };
  var sess = { n: Utilities.getUuid(), seed: seed, mode: mode, mail: mail, t: Date.now(),
               lim: Number(cfg.limit_sec), p: !!practice };
  // 出題範囲は token に入れる。採点は token だけで同じ問題列を作り直せる（途中で既習設定や成績が変わっても）
  if (rvCtx) sess.rv = { g: rvCtx.grade, p: rvCtx.pairs, w: rvCtx.weak, u: rvCtx.upcoming };
  var token = makeToken_(sess);
  // キャッシュは「まだ記録していない」の速い印。消えていても token だけで採点できる
  cache_().put('sess_' + sess.n, '1', TTL.session);

  return {
    ok: true, token: token,
    limitSec: cfg.limit_sec, missLimit: cfg.miss_limit,
    qs: packQueue_(rvCtx ? reviewQueueFromCtx_(seed, mode, QN, rvCtx) : genQueue_(seed, mode, QN)),
    // 協力モード中なら自分の色を教える（なければ active:false）
    coop: coopForChild_(c, Number(cfg.limit_sec) || 60)
  };
}

/**
 * items = [{i:出題index, a:[解答の履歴], ms:最初の解答までのミリ秒}, ...]
 * サーバーがシードから問題列を再生成して採点し直す。点数は受け取らない。
 */
function submitSession(token, items) {
  var mail = email_();
  // 署名つき token はそれ自体が回の情報を持つ。旧形式（UUID）はキャッシュに回の情報がある
  var s = readToken_(token), ckey;
  if (s) {
    if (Date.now() - Number(s.t) > TOKEN_DAYS_ * 86400000) {
      return { ok: false, code: 'gone', msg: 'きろくの きげんが きれました。' };
    }
    ckey = 'sess_' + s.n;
  } else {
    ckey = 'sess_' + token;
    var raw = cache_().get(ckey);
    if (!raw) return { ok: false, code: 'gone', msg: 'この記録は すでに ほぞんされています。' };
    s = JSON.parse(raw);
  }
  if (s.mail !== mail) return { ok: false, code: 'bad', msg: '不正なリクエストです。' };

  var cfg = config_();
  var c = child_(mail);
  if (!c) return { ok: false, code: 'bad', msg: '名簿に登録がありません。' };
  var limSec = Number(s.lim) || Number(cfg.limit_sec);

  if (!itemsValid_(items)) {
    return { ok: false, code: 'bad', msg: '記録できませんでした。' };
  }
  var sumMs = 0;
  for (var n = 0; n < items.length; n++) sumMs += Number(items[n].ms) || 0;
  if (sumMs > (limSec + 5) * 1000) {
    return { ok: false, code: 'bad', msg: '時間が合いません。記録できませんでした。' };
  }

  var q;
  if (UNIT.isReview) {
    if (!s.rv) return { ok: false, code: 'bad', msg: '記録できませんでした。' };
    q = reviewQueueFromCtx_(s.seed, s.mode, QN, { grade: s.rv.g, pairs: s.rv.p || [], weak: s.rv.w || [], upcoming: s.rv.u || [] });
  } else {
    q = genQueue_(s.seed, s.mode, QN);
  }
  var correct = 0, attempts = 0, lbItems = [];
  var miss = [], slow = [], wrong = [], stat = {}, msByType = {};

  for (var i = 0; i < items.length; i++) {
    var it = items[i], qq = q[it.i];
    if (!qq) continue;
    var hist = it.a || [];
    attempts += hist.length;

    var byTotal = (qq.meta && qq.meta.byTotal != null) ? !!qq.meta.byTotal : (UNIT.byTotal ? !!UNIT.byTotal(qq) : false);
    var want = qq.f.map(function (u) { return qq.ans[u]; });
    var last = hist.length ? hist[hist.length - 1] : null;
    var hit = !!last && match_(last, qq, byTotal);
    var firstTry = hist.length === 1 && hit;

    if (hit) correct++;
    lbItems.push(lbItem_(it, qq, hist, hit, firstTry));
    if (!hit || hist.length > 1) {
      miss.push(qq.t + ':' + qq.tag);
      // 誤答明細シート用に、正しい答えと最初に間違えた値をセットで残す
      for (var w = 0; w < hist.length; w++) {
        if (!match_(hist[w], qq, byTotal)) {
          wrong.push(qq.t + '|' + qq.tag + '|' + want.join('/') + '|' + hist[w].join('/'));
          break;
        }
      }
    }
    if (firstTry) {
      // [試行数, Σ送信まで, 初打鍵が取れた数, Σ初打鍵まで, Σ(初打鍵まで)^2, Σln(初打鍵まで), Σln(初打鍵まで)^2]
      // 二乗和まで持つのは、平均だけでは「毎回同じ速さで遅い子」と
      // 「想起と計数を行き来していて時々速い子」が区別できないため。
      // 前者は手続きの短縮、後者は想起そのものの練習が要る。
      // 対数の和を持つのは、反応時間の分布が遅い側に長く裾を引くため。代表値は
      // 対数の平均（幾何平均）で取る（Ratcliff 1993。docs/ARCHITECTURE.md「遅いの判定」）
      if (!stat[qq.t]) stat[qq.t] = [0, 0, 0, 0, 0, 0, 0];
      var tk = Number(it.tk) || 0;
      stat[qq.t][0]++; stat[qq.t][1] += Number(it.ms) || 0;
      if (tk > 0) {
        var lt = Math.log(tk);
        stat[qq.t][2]++; stat[qq.t][3] += tk; stat[qq.t][4] += tk * tk;
        stat[qq.t][5] += lt; stat[qq.t][6] += lt * lt;
      }
      (msByType[qq.t] || (msByType[qq.t] = [])).push({ tag: qq.tag, ms: Number(it.ms) || 0 });
    }
  }

  // slow_items：この回の同じ型の中で、対数時間が 中央値＋2.5×MAD を超えた問題（5問以上ある型だけ）。
  // 平均±SDは外れ値そのものに引っぱられて外れ値を見落とす（Leys et al. 2013）。学年との比較は集計側で行う
  Object.keys(msByType).forEach(function (t) {
    var xs = msByType[t].filter(function (x) { return x.ms > 0; });
    if (xs.length < 5) return;
    var nm = robustNorm_(xs.map(function (x) { return Math.log(x.ms); }));
    if (!(nm.s > 0)) return;
    xs.forEach(function (x) {
      if ((Math.log(x.ms) - nm.med) / nm.s > SLOW_ITEM_Z_) slow.push(t + ':' + x.tag + ':' + Math.round(x.ms));
    });
  });

  var statStr = Object.keys(stat).map(function (k) {
    return k + ':' + stat[k].map(function (v, j) { return j >= 5 ? Math.round(v * 1000) / 1000 : v; }).join(':');
  }).join(',');

  var isPractice = !!s.p;
  var rank = 0, res = { best: correct, star: 0, updated: false };

  /*
   * 記録は直列に書く（同じ行を読んで書き換えるため）。
   * 待ち時間を30秒から10秒に縮めてある。40人が同じ1分の終わりに送ると、
   * 待っている実行が同時実行の枠（1ユーザーあたり30）を埋めたまま居座り、
   * その間、他の児童の boot と startSession が実行されない。
   * 教室で最初に壊れるのは記録ではなく「始められないこと」なので、
   * 混んでいるときは記録を諦めて枠を空ける。
   *
   * 諦めても失われない。token をキャッシュから消すのはロックの内側なので、
   * ここで抜けた回は何も書いていない。端末は未送信として持ち続け、
   * 数秒〜十数秒ばらけた間を置いて自分から送り直す（index.html の pendRetry_）。
   * 協力プレイは終了から10分以内に届いた回しか数えないので、次の起動まで待つと間に合わない。
   */
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) {
    return { ok: false, msg: 'こんでいます。あとで おくりなおします。' };
  }
  try {
    if (s.n) {
      // キャッシュの印が残っていれば未記録。消えていたら used シートで二重記録を確かめる
      if (!cache_().get(ckey) && tokenUsed_(s.n)) {
        return { ok: false, code: 'gone', msg: 'この記録は すでに ほぞんされています。' };
      }
      sh_(SHEETS.USED).appendRow([s.n, new Date()]);
    }
    cache_().remove(ckey);

    if (!isPractice) {
      // 本番だけ log に残す。練習を混ぜると分析が濁る（列の位置は LOG_COL_）
      var lr = [];
      lr[LOG_COL_.TS] = new Date();
      lr[LOG_COL_.MAIL] = mail;
      lr[LOG_COL_.GRADE] = c.grade;
      lr[LOG_COL_.CLS] = c.cls;
      lr[LOG_COL_.NO] = c.no;
      lr[LOG_COL_.NAME] = c.name;
      lr[LOG_COL_.MODE] = s.mode;
      lr[LOG_COL_.MNAME] = modeName_(s.mode);
      lr[LOG_COL_.LIM] = limSec;
      lr[LOG_COL_.CORRECT] = correct;
      lr[LOG_COL_.ATTEMPTS] = attempts;
      lr[LOG_COL_.MISS] = miss.join(',');
      lr[LOG_COL_.SLOW] = slow.join(',');
      lr[LOG_COL_.TSTAT] = statStr;
      lr[LOG_COL_.WRONG] = wrong.join(',');
      sh_(SHEETS.LOG).appendRow(lr);
    }
    res = updateSummary_(mail, s.mode, limSec, isPractice ? 'p' : 'r', correct, attempts);
    if (!isPractice) rank = updateDaily_(classKey_(c), s.mode, limSec, mail, correct);
    // 索引を作り直させる。次に起動した児童が古いベストを見ないように
    cache_().remove('sumidx_' + limSec);
    if (!isPractice) cache_().remove('top3_' + classKey_(c) + '_' + limSec);
    // 協力モード：本番の提出だけを、終了時刻までに届いた分だけ数える。
    // 協力モードは表示だけの仕組みなので、ここで失敗しても採点の記録（上で書き終えている）は成功として返す。
    // catch の外へ投げると「記録に失敗しました」になり、token を消した後なので再送も 'gone' になって結果が出ない
    if (!isPractice) { try { coopNote_(c, s.mode, correct, s); } catch (eCoop) {} }
  } catch (err) {
    return { ok: false, msg: '記録に失敗しました。' };   // code 無し = 再送する
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
  // 学習BASE の新しい形の記録（学習者ID・全問）。今の記録（log）と採点の結果はここまでで確定している。
  // ここで失敗しても結果は返す（新しい形が欠けるだけ。今の記録には影響しない）
  try { lbWriteSession_(s, mail, isPractice, lbItems); } catch (eLb) { console.error('新しい形の記録に失敗: ' + (eLb && eLb.message || eLb)); }
  // 3年生TA：いまの回を足した本だなの成績（画面を開き直さなくても本が厚くなる）
  var rvStats = null;
  if (UNIT.isReview && !isPractice) { try { rvStats = reviewFactsFor_(c, mail, learnedFor_(c.grade, c.cls)); } catch (eRv) { console.error('本だなの成績: ' + (eRv && eRv.message || eRv)); } }

  return {
    ok: true, mode: s.mode, limitSec: limSec, practice: isPractice, reviewStats: rvStats,
    score: correct, attempts: attempts,
    best: res.best, star: res.star, updated: res.updated, rank: rank,
    medal: (!isPractice && rank >= 1 && rank <= 3) ? ['🥇', '🥈', '🥉'][rank - 1] : ''
  };
}

/*
 * 署名つき token。回の情報（出題の種・モード・メール・開始時刻・制限時間・練習か）を
 * サーバーだけが持つ鍵で署名して児童の端末に持たせる。CacheService は保存を保証しないので、
 * 回の情報をキャッシュだけに置くと、消えた回は採点できずに記録が失われていた。
 * 形は "s2.<本体>.<署名>"（どちらも URL 安全な base64）。
 */
var TOKEN_DAYS_ = 7;                       // 端末に退避した記録を受け付ける日数。used シートもこの日数より古い行を消す
var SIGN_KEY_ = 'sign_key';

function signKey_() {
  var props = props_();
  var k = props.getProperty(SIGN_KEY_);
  if (!k) {
    // 通常は ensureReady_ がロックの中で作る。ここは作られていなかったときの保険
    k = Utilities.getUuid() + Utilities.getUuid();
    props.setProperty(SIGN_KEY_, k);
  }
  return k;
}

function sign_(body) {
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(body, signKey_()));
}

function makeToken_(sess) {
  var body = Utilities.base64EncodeWebSafe(JSON.stringify(sess), Utilities.Charset.UTF_8);
  return 's2.' + body + '.' + sign_(body);
}

/** 署名が合えば回の情報を返す。旧形式・改竄・壊れた token は null */
function readToken_(token) {
  var p = String(token || '').split('.');
  if (p.length !== 3 || p[0] !== 's2' || !p[1] || p[2] !== sign_(p[1])) return null;
  try {
    var s = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(p[1])).getDataAsString('UTF-8'));
    return (s && s.n) ? s : null;
  } catch (e) { return null; }
}

/** 記録済みか。キャッシュの印が消えた回でだけ呼ぶ（シートを読むので遅い） */
function tokenUsed_(n) {
  var sh = sh_(SHEETS.USED);
  var last = sh.getLastRow();
  if (last < 2) return false;
  var v = sh.getRange(2, 1, last - 1, 1).getValues();
  for (var i = 0; i < v.length; i++) if (String(v[i][0]) === n) return true;
  return false;
}

/** used シートから受付期限を過ぎた行を消す（resetDaily から呼ぶ） */
function pruneUsed_() {
  var sh = ss_().getSheetByName(SHEETS.USED);
  if (!sh || sh.getLastRow() < 2) return;
  var v = sh.getDataRange().getValues();
  var lim = Date.now() - (TOKEN_DAYS_ + 1) * 86400000, keep = [v[0]];
  for (var i = 1; i < v.length; i++) if (rowTime_(v[i][1]) >= lim) keep.push(v[i]);
  if (keep.length === v.length) return;
  sh.clearContents();
  sh.getRange(1, 1, keep.length, 2).setValues(keep);
}

/**
 * 送られた解答列の形を検査する。正答は児童側に配っているので、同じ正解の1問を
 * 何度も送れば点数を水増しできてしまう（学級のメダル・順位が埋まる）。
 * 出題番号は 0〜QN-1 の整数で重複なし、ms・tk は 0 以上、解答の履歴は配列の配列に限る。
 * ms を負にすると合計時間の検査をすり抜けられるので、ここで止める。
 */
function itemsValid_(items) {
  if (!items || !items.length || items.length > QN) return false;
  var seen = {};
  for (var n = 0; n < items.length; n++) {
    var it = items[n];
    if (!it) return false;
    var i = it.i;
    if (typeof i !== 'number' || i !== Math.floor(i) || i < 0 || i >= QN || seen[i]) return false;
    seen[i] = true;
    if (!(Number(it.ms) >= 0) || (it.tk != null && !(Number(it.tk) >= 0))) return false;
    var a = it.a || [];
    if (!Array.isArray(a)) return false;
    for (var w = 0; w < a.length; w++) if (!Array.isArray(a[w])) return false;
  }
  return true;
}

/** 空欄は 0 とみなす。byTotal なら合計で、そうでなければ欄ごとに比べる。
 *  答え a[i] は qq.f[i] の順で届く（QI_.ANS と同じ並び。児童側は currentAns が f.map で作る） */
function match_(a, qq, byTotal) {
  if (!a || a.length !== qq.f.length) return false;
  var meta = qq.meta || null;
  var order = (meta && meta.answerOrder) || UNIT.answerOrder;
  var scaleMap = (meta && meta.scale) || UNIT.scale;
  if (order === 'unordered') {
    var actual = a.map(Number).sort(function(x,y){ return x-y; });
    var expected = qq.f.map(function(k){ return Number(qq.ans[k]); }).sort(function(x,y){ return x-y; });
    return actual.every(function(v,i){ return isFinite(v) && v === expected[i]; });
  }
  var got = 0, want = 0;
  for (var i = 0; i < qq.f.length; i++) {
    var u = qq.f[i];
    var v = (a[i] === '' || a[i] === null || a[i] === undefined) ? 0 : Number(a[i]);
    if (isNaN(v)) return false;
    if (byTotal) {
      // 宣言（UNIT.scale）を正とする。unitScale(関数) は旧単元との互換のため残す
      var k = (scaleMap && scaleMap[u]) || (UNIT.unitScale ? UNIT.unitScale(u) : 1);
      got += v * k; want += Number(qq.ans[u]) * k;
    } else {
      if (v !== Number(qq.ans[u])) return false;
    }
  }
  return byTotal ? (got === want) : true;
}

/* ============================================================
 *  summary / daily（制限時間ごとに別の記録として持つ）
 * ============================================================ */

/**
 * summary: email | mode | limit_sec | kind | tries | total_correct | total_attempts | best | best_count
 *   kind … 'r' 本番 / 'p' 練習（時間制限あり・ランダムのみ）
 *   best_count … 自己ベストを塗り替えた回数。個人内評価の★になる
 */
var SUM = { MAIL:0, MODE:1, NAME:2, LIM:3, KIND:4, TRIES:5, TC:6, TA:7, BEST:8, COUNT:9 };

/**
 * summary をメール別に畳んだ索引。1回の読み取りを学級全体で分け合う。
 *
 * 帯活動では40人が同じ1分に起動する。児童ごとに summary 全体を読んでいると、
 * 同じ内容を40回読むことになり、実行時間がそのまま同時実行の枠を埋める。
 * 索引にすれば、シートを読むのは最初の1つの実行だけになる。
 *
 * TTL は30秒。自分の記録は submitSession の戻り値でその場で画面に入るので、
 * ここが数十秒古くても児童には見えない（送信時に該当キーは落とす）。
 */
function summaryIndex_(limitSec) {
  var key = 'sumidx_' + limitSec;
  var hit = cache_().get(key);
  if (hit) return JSON.parse(hit);

  var v = sh_(SHEETS.SUMMARY).getDataRange().getValues();
  var idx = {};
  for (var i = 1; i < v.length; i++) {
    var mail = String(v[i][SUM.MAIL]).toLowerCase().trim();
    if (!mail) continue;
    var e = idx[mail];
    if (!e) e = idx[mail] = { best: {}, prac: {}, stars: {}, tries: {}, tcm: {} };
    var m = Number(v[i][SUM.MODE]);
    // 順次開放に使う試行回数だけは、制限時間も本番／練習も問わずに合算する。
    // 「何回やったか」の条件なので、条件を満たす道を制限時間の設定で塞がない。
    e.tries[m] = (e.tries[m] || 0) + (Number(v[i][SUM.TRIES]) || 0);
    // 背景の床（成長する図形）に使う累計正答と、そのサイト全体の「1分あたりの正答」。
    // 本番だけを、モードごとに・全制限時間で合算する。練習を入れないのは ★ と同じ理由
    // （記録しない場で増えると意味が薄れる）。詳細は floorPace_
    if (String(v[i][SUM.KIND]) !== 'p') {
      var tcv = Number(v[i][SUM.TC]) || 0, sec = (Number(v[i][SUM.TRIES]) || 0) * (Number(v[i][SUM.LIM]) || 0);
      e.tcm[m] = (e.tcm[m] || 0) + tcv;
      if (!idx['*']) idx['*'] = { tc: {}, sec: {} };
      idx['*'].tc[m] = (idx['*'].tc[m] || 0) + tcv;
      idx['*'].sec[m] = (idx['*'].sec[m] || 0) + sec;
    }
    if (Number(v[i][SUM.LIM]) !== Number(limitSec)) continue;
    if (String(v[i][SUM.KIND]) === 'p') {
      e.prac[m] = Number(v[i][SUM.BEST]) || 0;
    } else {
      e.best[m] = Number(v[i][SUM.BEST]) || 0;
      e.stars[m] = Math.min(Number(v[i][SUM.COUNT]) || 0, STAR_MAX);
    }
  }
  // キャッシュ1件は100KBまで。児童数が多い年は入らないので、その時は素で読む
  var json = JSON.stringify(idx);
  if (json.length < 90000) cache_().put(key, json, TTL.index);
  return idx;
}

function bests_(mail, limitSec) {
  var idx = summaryIndex_(limitSec), e = idx[mail] || {};
  var real = {}, prac = {}, stars = {}, tries = {}, pace = floorPace_(idx), floorMin = 0;
  modeIds_().forEach(function (m) {
    floorMin += (Number((e.tcm || {})[m]) || 0) / pace[m];
    real[m]  = Number((e.best  || {})[m]) || 0;
    prac[m]  = Number((e.prac  || {})[m]) || 0;
    stars[m] = Number((e.stars || {})[m]) || 0;
    tries[m] = Number((e.tries || {})[m]) || 0;
  });
  return { best: real, practiceBest: prac, stars: stars, tries: tries,
           floor: { min: Math.round(floorMin * 100) / 100, pace: pace,
                    // モードごとの本番の正答の累計と育ちの倍率。メニューに「正答回数の図」を出す単元（UNIT.menuFigure）が使う
                    tcm: e.tcm || {}, gw: growWeights_() } };
}

/**
 * 背景の床の「育ちやすさ」を、そのサイトの解きやすさで揃える。
 *
 * 床は正答の数ではなく「標準の分数」で育てる。標準の分数とは、
 * そのサイトの児童が平均的な速さで解いたとして、その正答数を取るのに要る時間（分）。
 *   標準の分数 ＝ Σ（モードごとの累計正答 ÷ そのモードの1分あたりの平均正答）
 * 床の枚数 ＝ 標準の分数 × 20 × 教師が決める「1正答あたりの育ち」（floor_per_answer）。
 * 20 は基準の速さ（1分20問）。つまり「1分に20問解ける速さのモードの1正答」がちょうど floor_per_answer 枚になり、
 * 1正答の枚数 ＝ floor_per_answer × 20 ÷ そのモードの1分あたりの平均正答。
 * 解きにくい問題（1分で取れる正答が少ない）を載せたサイト・モードほど1問で多く染まる
 * （九九で1分30問なら1問 0.67倍、単位換算で1分8問なら 2.5倍）。平均的な速さなら1分の練習でどのサイトも同じだけ育つ。
 * 基準をサイトの平均ではなく固定の20にするのは、サイトをまたいで「解きにくいほど染まりやすい」を保つため
 * （サイトの平均を基準にすると、どのサイトでも平均の1問が同じ枚数になり、サイト間の差が消える）。
 *
 * 1分あたりの平均正答は、summary の本番の行（全児童・全制限時間）から出す：
 *   （累計正答 ＋ 事前の正答）÷（遊んだ分数 ＋ 事前の分数）
 * 「事前」は記録の少ない年度初めに値が暴れないための下駄（1分20問を10分ぶん）。
 * 記録が増えるほど実際の速さに寄る。単元が floorPrior で別の事前値を宣言してもよい。
 *
 * 注意：平均が変わると標準の分数も少し変わる（学級全体が速くなると、同じ正答の重みが少し減る）。
 */
/*
 * モードごとの育ちの倍率 { モード: 倍率 }。床（floorPace_）と協力プレイ（回に写して持つ gw）の両方に効く。
 * 床は速さで自動に揃えた上に掛ける（倍率2なら、そのモードの1正答が2倍の枚数）。最も練習させたいモードを高くする使い方。
 * 教師画面の全般設定で変える（config の grow_w）。単元が UNIT.growWeights で既定を宣言してもよい
 */
var GROW_W_MIN_ = 0.5, GROW_W_MAX_ = 3;
function growWeights_() {
  var out = {}, base = UNIT.growWeights || {};
  modeIds_().forEach(function (m) { out[m] = Number(base[m]) || 1; });
  var raw = '';
  try { raw = String(config_().grow_w || ''); } catch (e) { /* 設定が読めない時は単元の既定（無ければ1倍）で続ける */ }
  raw.split(',').forEach(function (kv) {
    var p = kv.split(':'), m = Number(p[0]), w = Number(p[1]);
    if (out[m] !== undefined && w > 0) out[m] = w;
  });
  for (var m in out) out[m] = Math.max(GROW_W_MIN_, Math.min(GROW_W_MAX_, Math.round(out[m] * 10) / 10));
  return out;
}

var FLOOR_PRIOR_ = { perMin: 20, min: 10 };
var FLOOR_REF_PER_MIN_ = 20;   // 「1正答あたりの育ち」の基準の速さ。index.html の FLOOR_REF と同じ値にする
function floorPace_(idx) {
  var st = (idx && idx['*']) || { tc: {}, sec: {} }, pr = UNIT.floorPrior || {}, out = {}, gw = growWeights_();
  modeIds_().forEach(function (m) {
    var perMin = Number(pr[m]) || FLOOR_PRIOR_.perMin;
    var tc = (Number(st.tc[m]) || 0) + perMin * FLOOR_PRIOR_.min;
    var min = (Number(st.sec[m]) || 0) / 60 + FLOOR_PRIOR_.min;
    // 育ちの倍率で割る：1正答の「標準の分数」が倍率ぶん大きくなる（倍率2のモードは1問で2倍育つ）。
    // 児童の画面はこの値で割って足すだけなので、倍率を知らなくてよい
    out[m] = Math.max(0.1, Math.round(Math.max(1, tc / min) / gw[m] * 100) / 100);
  });
  return out;
}

/**
 * 順次開放の判定だけに使う。boot は bests_ が返す tries を使い、ここは通らない。
 *
 * needs を持たない単元（九九・長さ・おもさ）では判定そのものが不要なので読まない。
 * 以前は単元を問わず呼んでいて、児童が1回始めるたびに summary 全体を読んでいた。
 * 40人が同時に始める帯活動では、これが同時実行の枠を埋める側に回る。
 */
function triesForGate_(mail) { return hasNeeds_() ? triesByMode_(mail) : null; }

function triesByMode_(mail) {
  var v = sh_(SHEETS.SUMMARY).getDataRange().getValues();
  var out = {};
  modeIds_().forEach(function (m) { out[m] = 0; });
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][SUM.MAIL]).toLowerCase() !== mail) continue;
    var m = Number(v[i][SUM.MODE]);
    if (out[m] !== undefined) out[m] += Number(v[i][SUM.TRIES]) || 0;
  }
  return out;
}

/**
 * 記録を更新して { best, star, updated } を返す。
 * star は本番だけ増える（練習で増やすと個人内評価の意味が薄れる）。
 */
/*
 * summary の行の位置の覚え書き（キー：メール・モード・制限秒・kind → 行番号）。
 * 提出はロックの内側で summary を書き換える。以前は毎回シート全体を読んで行を探しており、
 * 名簿×モード×種類で行が増えるほど、1人あたりのロックの時間が伸びていた。
 * 一斉に送る協力プレイでは、その時間の積み重ねが10秒の待ちを越え、後ろに並んだ児童の記録が弾かれていた。
 * 覚えた行は、読んだ1行がキーと一致する時だけ使う（並べ替え・年度の切り替えで位置が変わっても、ずれた行には書かない）。
 */
function sumRowKey_(mail, mode, limitSec, kind) { return 'sumrow_' + mail + '_' + mode + '_' + Number(limitSec) + '_' + kind; }
function sumRowIs_(r, mail, mode, limitSec, kind) {
  return String(r[SUM.MAIL]).toLowerCase() === mail && Number(r[SUM.MODE]) === mode &&
         Number(r[SUM.LIM]) === Number(limitSec) && String(r[SUM.KIND]) === kind;
}

function updateSummary_(mail, mode, limitSec, kind, correct, attempts) {
  var sh = sh_(SHEETS.SUMMARY);
  var key = sumRowKey_(mail, mode, limitSec, kind);
  var row = Number(cache_().get(key)) || 0, r = null;
  if (row >= 2 && row <= sh.getLastRow()) {
    r = sh.getRange(row, 1, 1, SUM.COUNT + 1).getValues()[0];
    if (!sumRowIs_(r, mail, mode, limitSec, kind)) r = null;
  }
  if (!r) {
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (sumRowIs_(v[i], mail, mode, limitSec, kind)) { row = i + 1; r = v[i]; break; }
    }
  }
  if (r) {
    var prev = Number(r[SUM.BEST]) || 0;
    var updated = correct > prev;
    var star = Number(r[SUM.COUNT]) || 0;
    if (updated && kind === 'r') star = Math.min(star + 1, STAR_MAX);
    sh.getRange(row, SUM.TRIES + 1, 1, 5).setValues([[
      Number(r[SUM.TRIES]) + 1,
      Number(r[SUM.TC]) + correct,
      Number(r[SUM.TA]) + attempts,
      Math.max(prev, correct),
      star
    ]]);
    cache_().put(key, String(row), TTL.session);
    return { best: Math.max(prev, correct), star: star, updated: updated };
  }
  var first = (kind === 'r') ? 1 : 0;      // 初回の記録も「自己ベスト更新」と数える
  sh.appendRow([mail, mode, modeName_(mode), Number(limitSec), kind, 1, correct, attempts, correct, first]);
  cache_().put(key, String(sh.getLastRow()), TTL.session);
  return { best: correct, star: first, updated: true };
}

/** 当日・同一学級・同一モード・同一制限時間の中での順位。同点は先着優先 */
function rankOf_(rows, ck, mode, limitSec, mail) {
  var td = today_(), pool = [];
  for (var i = 1; i < rows.length; i++) {
    if (dstr_(rows[i][0]) === td && String(rows[i][1]) === ck &&
        Number(rows[i][2]) === mode && Number(rows[i][4]) === Number(limitSec)) {
      pool.push({ mail: String(rows[i][5]).toLowerCase(), s: Number(rows[i][6]), t: Number(rows[i][7]) });
    }
  }
  pool.sort(function (a, b) { return b.s - a.s || a.t - b.t; });
  for (var k = 0; k < pool.length; k++) if (pool[k].mail === mail) return k + 1;
  return 0;
}

function updateDaily_(ck, mode, limitSec, mail, score) {
  var sh = sh_(SHEETS.DAILY);
  var v = sh.getDataRange().getValues();
  var td = today_();
  limitSec = Number(limitSec);

  var row = -1;
  for (var i = 1; i < v.length; i++) {
    if (dstr_(v[i][0]) === td && String(v[i][1]) === ck &&
        Number(v[i][2]) === mode && Number(v[i][4]) === limitSec &&
        String(v[i][5]).toLowerCase() === mail) { row = i; break; }
  }
  var now = new Date();   // 内部の並び替え用。Date型にすると daily を開いたときも読める
  if (row < 0) {
    var line = [td, ck, mode, modeName_(mode), limitSec, mail, score, now];
    sh.appendRow(line); v.push(line);
  } else if (score > Number(v[row][6])) {
    sh.getRange(row + 1, 7, 1, 2).setValues([[score, now]]);
    v[row][6] = score; v[row][7] = now;
  }
  return rankOf_(v, ck, mode, limitSec, mail);
}

/**
 * そのクラス・その制限時間の、当日の上位3名。{ モードid: [1位, 2位, 3位] }
 * 児童に見えるのは自分がメダル圏内かどうかだけなので、3人ぶんで足りる。
 * summary と同じ理由で、daily の読み取りも学級で1回にまとめる。
 */
function top3_(ck, limitSec) {
  var key = 'top3_' + ck + '_' + limitSec;
  var hit = cache_().get(key);
  if (hit) return JSON.parse(hit);

  var v = sh_(SHEETS.DAILY).getDataRange().getValues();
  var td = today_(), out = {};
  modeIds_().forEach(function (m) {
    var pool = [];
    for (var i = 1; i < v.length; i++) {
      if (dstr_(v[i][0]) === td && String(v[i][1]) === ck &&
          Number(v[i][2]) === m && Number(v[i][4]) === Number(limitSec)) {
        pool.push({ mail: String(v[i][5]).toLowerCase(), s: Number(v[i][6]), t: Number(v[i][7]) });
      }
    }
    pool.sort(function (a, b) { return b.s - a.s || a.t - b.t; });   // 同点は先着優先
    out[m] = pool.slice(0, 3).map(function (x) { return x.mail; });
  });
  cache_().put(key, JSON.stringify(out), TTL.index);
  return out;
}

function medals_(ck, mail, limitSec) {
  var t = top3_(ck, limitSec), out = {};
  modeIds_().forEach(function (m) {
    var k = (t[m] || []).indexOf(mail);
    out[m] = k >= 0 ? ['🥇', '🥈', '🥉'][k] : '';
  });
  return out;
}

/**
 * 年度替わり（4/1）の名簿引き継ぎ。毎朝のトリガーから呼び、4/1だけ動く。
 * roster の中身を roster_<前年度> に「値」で退避（IMPORTRANGEの結果を固める）し、
 * roster は新年度用に戻す。A1に式（IMPORTRANGE）があれば式を戻すので、
 * ハブ側が新年度になれば名簿はそのまま流れ替わる。
 * roster_<前年度> がすでにあれば何もしない（冪等）。
 */
function rolloverRoster(now) {
  now = (now instanceof Date) ? now : new Date();   // トリガー呼び出しはイベントobjが来る
  var tz = Session.getScriptTimeZone();
  if (Utilities.formatDate(now, tz, 'MMdd') !== '0401') return;
  if (hubRoster_()) return;                              // 名簿の年度保存はハブが行う（単元の roster は使っていない）
  var ss = ss_();
  var rs = ss.getSheetByName(SHEETS.ROSTER);
  if (!rs) return;
  var archName = 'roster_' + (Number(Utilities.formatDate(now, tz, 'yyyy')) - 1);   // 4/1の年度は新年度。残すのは1つ前
  if (ss.getSheetByName(archName)) return;             // 済み

  var v = rs.getDataRange().getValues();
  var hasKids = v.some(function (r) { return String(r[0]).indexOf('@') >= 0; });
  if (!hasKids) return;                                // 空の名簿は残さない（初めての年度など）

  var arch = ss.insertSheet(archName);
  arch.getRange(1, 1, v.length, v[0].length).setValues(v);   // 値だけ（式は残さない）
  arch.setTabColor('#93C47D');

  var a1 = rs.getRange(1, 1).getFormula();
  var head = rs.getRange(1, 1, 1, 5).getValues()[0];
  rs.clearContents();
  if (a1) {
    rs.getRange(1, 1).setFormula(a1);                  // IMPORTRANGEを戻す
  } else {
    rs.getRange(1, 1, 1, 5).setValues([head[0] ? head : ['email', '学年', '組', '番号', '氏名']]);
  }
}

/** 時間主導トリガー。前日以前の行を落とすだけ */
function resetDaily() {
  try { pruneUsed_(); } catch (e) { console.error('pruneUsed_ 失敗: ' + e.message); }   // 失敗しても日々の順位は消す
  var sh = sh_(SHEETS.DAILY);
  var v = sh.getDataRange().getValues();
  if (v.length <= 1) return;
  var td = today_(), keep = [v[0]];
  for (var i = 1; i < v.length; i++) if (dstr_(v[i][0]) === td) keep.push(v[i]);
  sh.clearContents();
  sh.getRange(1, 1, keep.length, 8).setValues(keep);
  sh.getRange('A:A').setNumberFormat('@');
}

/* ============================================================
 *  教師用 API
 * ============================================================ */

/**
 * いまどの写しを操作しているか。教師画面の見出しに出す。
 *
 * 版を入れ替えた直後は、古い写しと新しい写しが両方開ける状態になる
 * （ゴミ箱に入れただけのスプレッドシートも、履歴やブックマークから開ける）。
 * 教師が古い方で公開し、児童が新しい方を開いていると、
 * 症状は「公開したのに反映されない」になり、どちらの画面を見ても原因が出ない。
 * 名前とURLを画面に出しておけば、取り違えはその場で分かる。
 */
/** 教師画面の URL。いま動いているデプロイに ?page=teacher を付ける */
function teacherUrl_() { return unitUrl_('page=teacher'); }

function where_() {
  var out = { file: '', id: '', url: '', sheetUrl: '' };
  try { out.file = ss_().getName(); } catch (e) {}
  try { out.sheetUrl = ss_().getUrl(); } catch (e) {}
  // 名前は写しても同じになる。取り違えを確かめられるのは ID のほうで、
  // スプレッドシートの URL の /d/ と /edit のあいだにある文字列と突き合わせる
  try { out.id = ss_().getId(); } catch (e) {}
  out.url = unitUrl_('');
  return out;
}

function getConfigForUI() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  writeMeta_();   // ハブの横断分析が読む。中身が同じなら書かない
  return { config: config_(), where: where_(), ver: ENGINE_VER,
           warnings: unitCheck_(),
           unit: { id: UNIT.id, title: UNIT.title, isReview: !!UNIT.isReview,
           modes: UNIT.modes, types: UNIT.types,
           settings: UNIT.settings || [],
           tips: UNIT.tips || '',
           growW: growWeights_(),   // モードごとの育ちの倍率（今の設定。単元の既定込み）
           // 床のプレビュー（教師画面）に使う。児童の画面と同じ図形・同じ2色
           floor: { pattern: UNIT.floorPattern || 'penrose', c1: gradeAccent_(), c2: floorColor_(), ref: FLOOR_REF_PER_MIN_ },
           menuFigure: UNIT.menuFigure || '',   // 'factor' の単元は、協力プレイの図形も「正答数の図」にする
           // 協力モードの図形の選択肢。宣言できるのは画面に写した生成器と同じ id だけ
           coopPatterns: FLOOR_PATTERNS_ } };
}

/**
 * 教師画面の床のプレビューに、児童の画面（index.html）と同じ生成器を渡す。
 * 生成器の写しは index.html の 'FLOOR_GEN_BEGIN';〜'FLOOR_GEN_END';（何もしない文）の間の1か所だけに置き、ここで切り出して埋め込む
 * （teacher.html に2つ目の写しを置くと、片方だけ直して図形が食い違う。貼るファイルも増やさない）。
 * その直後の 'FLOOR_UI_BEGIN';〜'FLOOR_UI_END'; には、描画に使う定数・計算（色の系統・3層の進み・菱形のパス）を置く。
 * こちらも同じものを埋め込み、教師画面に2つ目の実装を持たせない。
 * 印が見つからなければ空を返し、教師画面はプレビューの欄に「読み込めません」と出す。
 */
function floorGenSource_(html) {
  // 印はコメントではなく「何もしない文」。HtmlService の getContent() は JS のコメントを消して返すため、
  // コメントの印（旧 /* FLOOR_GEN_BEGIN */）はサーバーからは見えなかった（len が約2.7万字減り、印が -1 になる）
  var seg_ = function (begin, end) {
    var a = html.indexOf(begin), b = html.indexOf(end);
    return (a < 0 || b < a) ? '' : html.slice(a, b);
  };
  var gen = seg_("'FLOOR_GEN_BEGIN';", "'FLOOR_GEN_END';"), ui = seg_("'FLOOR_UI_BEGIN';", "'FLOOR_UI_END';");
  if (!gen || !ui) return '';
  return (gen + ui).replace(/<\/script/gi, '<\\/script');   // 念のため：埋め込み先の script を閉じさせない
}
function floorGenForTeacher_() {
  // 失敗しても evaluate() ごと倒さず、埋め込み側の try/catch（teacher.html）が拾える断片を返す。
  // ここで握りつぶすと原因が分からず「読み込めません」だけが残る。
  try {
    var html = include('index');
    var src = floorGenSource_(html);
    if (!src) return "throw new Error('index.html 内に FLOOR_GEN_BEGIN / FLOOR_GEN_END / FLOOR_UI_BEGIN / FLOOR_UI_END の印が見つかりません（index を最新の版に貼り直す。読めた長さ " + html.length + "）')";
    return src;
  } catch (e) {
    return "throw new Error('index ファイルを読めません（" + String(e.message || e).replace(/'/g, '') + "）')";
  }
}

function saveConfig(obj) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var sh = sh_(SHEETS.CONFIG);
  var v = sh.getDataRange().getValues();
  for (var key in obj) {
    var found = false;
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][0]).trim() === key) { sh.getRange(i + 1, 2).setValue(obj[key]); found = true; break; }
    }
    if (!found) sh.appendRow([key, obj[key]]);
  }
  cache_().remove('config'); cache_().remove('classcfg');
  return config_();
}

function listClasses() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var over = classConfig_(true);
  var classes = listClassesCore_(over);

  /*
   * class_config にあるのに、名簿から作られるクラスと一致しない行を拾う。
   *
   * 公開の判定は「学年-組」の文字列一致だけで決まる（openFor_）。
   * 名簿の組が「1」で class_config が「1組」なら、シートには TRUE が入っているのに
   * 児童には1つも開かない。この食い違いはどちらの画面にも出ないので、
   * 「保存したのに反映されない」としか見えない。名前を並べて出す。
   */
  var known = {};
  classes.forEach(function (c) { known[c.cls] = true; });
  var orphans = [];
  for (var k in over) if (!known[k]) orphans.push(k);

  return { classes: classes, modes: UNIT.modes.filter(function (m) { return !m.pair; }), hasNeeds: hasNeeds_(), nUnlock: UNIT.nUnlock || null,
           orphans: orphans, where: where_() };
}

function saveClassConfig(rows) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var sh = ss_().getSheetByName(SHEETS.CLASS) || ss_().insertSheet(SHEETS.CLASS);
  sh.clear();
  var head = classHead_();
  var ids = cfgModeIds_();
  var out = [head];
  (rows || []).forEach(function (r) {
    var line = [String(r.cls)].concat(ids.map(function (id) { return !!(r.modes && r.modes[id]); }));
    if (hasNeeds_()) line.push(!!r.seqOff);
    if (hasNUnlock_()) line.push(!!r.nUnlock);
    out.push(line);
  });
  sh.getRange(1, 1, out.length, 1).setNumberFormat('@');   // クラス名の列は文字列。「3-1」が日付に化けないように
  sh.getRange(1, 1, out.length, head.length).setValues(out);
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  cache_().remove('classcfg');

  /*
   * 書いたら読み戻して照合する。
   *
   * 「保存しました」とだけ返していると、書けていない時に教師は児童側を疑い、
   * 原因のない場所を探し続けることになる（実際そうなった）。
   * 保存が通ったかどうかは、保存の瞬間に教師の画面で分かるべきもの。
   *
   * 読み戻しは classConfig_ を通す。児童の公開判定が読むのと同じ経路なので、
   * ここが一致していれば「教師が見ている状態＝児童に効く状態」が保証される。
   */
  var back = classConfig_(true);
  var bad = [];
  (rows || []).forEach(function (r) {
    var b = back[String(r.cls)];
    var same = ids.every(function (id) {
      return !!(b && b.modes[id]) === !!(r.modes && r.modes[id]);
    });
    if (!same) bad.push(String(r.cls));
  });
  if (bad.length) {
    throw new Error('保存できていません（' + bad.join('・') +
                    '）。class_config シートが編集中でないか確かめてください。');
  }
  return { msg: '保存しました（' + (out.length - 1) + ' クラス）',
           classes: listClassesCore_(back) };
}

/**
 * class_config の内容を、教師画面の表と同じ形にして返す。
 * listClasses と保存後の読み戻しで同じ組み立てを使う
 * （別々に書くと、保存直後の表示と再読み込み後の表示がずれる）。
 */
function listClassesCore_(over) {
  var seen = {}, out = [];
  rosterRows_().forEach(function (r) {
    var grade = r.grade, cls = r.cls;
    if (!grade || !cls) return;
    var ck = grade + '-' + cls;
    if (seen[ck]) { seen[ck].n++; return; }
    var o = over[ck];
    var row = { cls: ck, grade: grade, room: cls, n: 1,
                modes: {}, seqOff: !!(o && o.seqOff), nUnlock: !!(o && o.nUnlock) };
    cfgModeIds_().forEach(function (id) { row.modes[id] = !!(o && o.modes[id]); });
    seen[ck] = row; out.push(row);
  });
  out.sort(function (a, b) { return a.grade - b.grade || (a.room < b.room ? -1 : 1); });
  return out;
}

/* ============================================================
 *  協力モード
 *
 *  クラス全員の本番の正答で、教師画面の図形がいっしょに育つモード。
 *
 *  数えるもの：提出が確定した本番（practice ではない）の正答だけ。
 *  集計はその単元サイト上の、クラスが一致する提出だけ。
 *  締め切りは「遊び終えた時刻」。協力の終わり（＋10秒）までに遊び終えた回だけ数え、送り直しは終わりから10分まで待つ。
 *  次の協力を始めても、直前の協力の送り直しはその10分の間は直前の方に数える（coop_prev）。
 *  同時に動くセッションは1つ（coopStart が進行中を拒む）。
 *
 *  「エラーに見える」ところは画面に理由を出す（数え方の規則は変えない）：
 *    教師画面 … 最初の1回が終わるまで何も増えない／残り1分から始めた回は数えない／締め切り後の送り直しを待っている／参加人数
 *    児童画面 … 残り1分を切ってから始めた本番は、印を「この回は数えません」にする（counts=false）
 *
 *  シート:
 *    coop       … セッションの履歴（1開始＝1行）。live の行は status='run'
 *    coop_log   … イベント列（1提出＝1行: session, t_ms, email, correct, mode）
 *    coop_save  … 教師が名付けて保存した再生データ（payload=JSON）
 * ============================================================ */
var COOP_DEF_MIN = 10;
var COOP_GN_MAX = 10;
var COOP_SLACK_MS = 10000;    // 遊び終えた時刻の、終了の後ろ側の余裕（時計のずれと通信の遅れ）
var COOP_COUNTDOWN_MS = 4000;  // 応答から協力が始まるまで（モニターで よーい…(1秒)→3→2→1→スタート を出す間。送信中も「よーい…」）
var COOP_EARLY_MS = 5000;     // 協力の始まりより前に始めてよい幅。遊び終えた時刻が「始まり＋(制限秒−5秒)」より前の回は数えない
var COOP_LATE_MS = 600000;    // 送り直しを数える上限：協力の終了から10分（混雑で弾かれた回は次の起動で送り直される）
var COOP_FLUSH_AT = 40;       // シートへ書いていない分がこの件数を超えたら、提出の側でもまとめ書きする（教師画面が閉じている間の備え）

/**
 * 進行中（または最後に開いていた）セッション。終了しても coopStop されるまで残す。
 * キャッシュは期限前に消えることがある（CacheService は保存を保証しない）。消えたら coop シートの最後の行から
 * 組み直す（児童の並びは名簿から、合計は coop_log から）。セッションが1つも無いときは null を置いて、
 * 起動のたびにシートを読みに行かないようにする（boot と startSession が毎回ここを通る）
 */
function coopLive_() {
  var h = cache_().get('coop_live');
  if (h) return JSON.parse(h);
  var s = coopFromSheet_();
  cache_().put('coop_live', JSON.stringify(s), TTL.session);
  return s;
}
function coopFromSheet_() {
  var sh = ss_().getSheetByName(SHEETS.COOP);
  if (!sh || sh.getLastRow() < 2) return null;
  return coopFromRow_(sh.getRange(sh.getLastRow(), 1, 1, 17).getValues()[0]);
}
/** coop シートの1行からセッションを組み立てる（児童の並びは今の名簿、合計は coop_log） */
function coopFromRow_(r) {
  var id = String(r[0] || '');
  if (!id) return null;
  function ms(v) { return v instanceof Date ? v.getTime() : new Date(v).getTime(); }
  function arr(v) { try { var a = JSON.parse(String(v || '[]')); return Array.isArray(a) ? a : []; } catch (e) { return []; } }
  var cls = String(r[1] || ''), kids = coopKids_(cls), map = {}, order = [];
  kids.forEach(function (k, i) { map[k.mail] = i; order.push(k.mail); });
  var start = ms(r[9]), end = ms(r[10]);
  var s = { id: id, cls: cls, pat: String(r[2] || 'penrose'), seed: Number(r[3]) || 1,
            mode: String(r[4]) === 'group' ? 'group' : 'child', gn: Number(r[5]) || 6,
            minutes: Math.max(1, Math.round((end - start) / 60000)),
            start: start, end: end, status: String(r[11] || 'done') === 'run' ? 'run' : 'done', total: 0,
            kids: map, order: order, names: arr(r[7]), nos: arr(r[8]), gi: arr(r[6]),
            skip: coopSkip_(cls), org: Number(r[14]) || 1 };
  try { s.orgPts = coopOrgPts_(JSON.parse(String(r[15] || 'null')), s.org); } catch (e) { s.orgPts = null; }
  try { s.gw = coopGw_(JSON.parse(String(r[16] || 'null'))); } catch (e) { s.gw = null; }
  try { var pr = JSON.parse(String(r[13] || 'null')); if (pr && pr.ev) s.prior = pr; } catch (e) {}
  s.total = coopEvents_(s).reduce(function (a, e) { return a + (Number(e[2]) || 0); }, 0);
  return s;
}

/**
 * 教師の操作（開始・終了・組の編集・時刻での打ち切り）は、提出（submitSession）と同じロックの内側で行う。
 * どちらも coop_live を読んで書き戻すので、重なると後から書いた方が前の変更を消す
 * （提出が教師の組の編集を古い組で上書きする、打ち切った状態を 'run' に戻す、など）
 */
function coopLocked_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: false, msg: '混んでいます。少し待ってから、もう一度押してください。' };
  try { return fn(); } finally { try { lock.releaseLock(); } catch (e) {} }
}
function coopPutLive_(s) { cache_().put('coop_live', JSON.stringify(s), TTL.session); }

/**
 * 名簿からそのクラスの児童（氏名あり）を番号順に並べる。
 * 色・組・タイルの割り当ては、この順の index で決まる。
 */
function coopKids_(ck) {
  var kids = [];
  rosterRows_().forEach(function (r) {
    if (!r.name) return;
    if (r.grade + '-' + r.cls !== ck) return;
    kids.push({ mail: r.mail, no: r.no, name: r.name });
  });
  kids.sort(function (a, b) { return a.no - b.no || (a.mail < b.mail ? -1 : 1); });
  return kids;
}
/** 名簿にそのクラスの行はあるが氏名が空の児童の数（協力には数えない。教師画面に人数だけ出す） */
function coopSkip_(ck) {
  var n = 0;
  rosterRows_().forEach(function (r) { if (!r.name && r.grade + '-' + r.cls === ck) n++; });
  return n;
}

/** セッションのイベント列 [[t_ms, 児童index, 正答数], …]。キャッシュを欠いたら coop_log から組み直す */
function coopEvents_(s) {
  var key = 'coop_ev_' + s.id;
  var hit = cache_().get(key);
  if (hit) return JSON.parse(hit);
  var ev = [], seen = {};
  var sh = ss_().getSheetByName(SHEETS.COOPLOG);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (String(v[i][0]) !== s.id) continue;
      var idx = s.kids[String(v[i][2])];
      if (idx === undefined) continue;
      // まとめ書き（coopFlush_）が重なって同じ行が2度書かれていても、1件として数える
      var k = v[i][1] + '|' + v[i][2] + '|' + v[i][3];
      if (seen[k]) continue;
      seen[k] = 1;
      ev.push([Number(v[i][1]) || 0, idx, Number(v[i][3]) || 0, Number(v[i][4]) || 0]);
    }
  }
  cache_().put(key, JSON.stringify(ev), TTL.session);
  cache_().put('coop_fl_' + s.id, String(ev.length), TTL.session);   // シートから読んだ分は書き済み
  return ev;
}

/** 教師画面へ返す形（個人情報は名札に必要な氏名と番号まで。mail は出さない） */
function coopPub_(s, since) {
  var ev = coopEvents_(s), n = ev.length;
  return { id: s.id, cls: s.cls, pat: s.pat, seed: s.seed, mode: s.mode, gn: s.gn, org: s.org || 1, orgPts: s.orgPts || null, gw: s.gw || null,
           start: s.start, end: s.end, status: s.status, total: s.total,
           names: s.names, nos: s.nos, gi: s.gi,
           // 画面の案内に使う：1回の制限秒（残りがこれを切ると、これから始める回は数えない）・送り直しの締め切り・氏名のない児童の数
           lim: Number(config_().limit_sec) || 60, slack: COOP_SLACK_MS, lateUntil: s.end + COOP_LATE_MS, skip: s.skip || 0,
           pace: s.pace || FLOOR_PRIOR_.perMin, minutes: s.minutes,   // minutes：「おわる」で早く閉じても枚数の計算は予定の時間で
           evN: n, ev: ev.slice(Math.max(0, Number(since) || 0)),
           // 続きからの回：前の回までの正答。差分の問い合わせ（since>0）では送らない（画面が持っている）
           prior: (Number(since) || 0) > 0 ? undefined : (s.prior || null) };
}

/**
 * 「次の開始」で live から外れた直前のセッション。終了から COOP_LATE_MS の間だけ置き、
 * その間に届いた直前の回の送り直しをこちらに数える（開始を押した瞬間に前の回の取りこぼしが出ないように）
 */
/*
 * グループ分け（開始前に教師が作っておく編成）。クラスごとに1つだけ、スクリプトプロパティ coop_grp_<クラス> に持つ。
 *   { gn: グループ数, by: { email: グループ番号(0〜) } }
 * グループ数は編成そのものが決める（教師画面のグループ数の欄とは別に持たない）。
 *
 * 以前は単元のスプレッドシートの「グループ分け」シートに、クラス×グループ数ごとの塊で持っていた。
 * 欄のグループ数を変えると別の塊（無ければ番号順の等分）を読むので、「4人ずつにしたのに番号順になる」
 * 「シートの値と画面の値が食い違う」が起きていた。シートはもう読まない（残っていても消してよい）。
 * 教師画面では、編成を文字で貼り付けて読み取り、文字で写し取れる（コピー・貼り付けで持ち運ぶ）。
 */
var COOP_GRP_KEY = 'coop_grp_';
function coopGrpLoad_(cls) {
  try {
    var p = JSON.parse(props_().getProperty(COOP_GRP_KEY + cls) || 'null');
    var gn = Number(p && p.gn);
    if (!p || !p.by || !(gn >= 2 && gn <= COOP_GN_MAX)) return null;
    return { gn: gn, by: p.by };
  } catch (e) { return null; }
}
function coopPlanDefault_(gn, kids) {
  return kids.map(function (k, i) { return Math.min(gn - 1, Math.floor(i * gn / kids.length)); });
}
/**
 * 保存した編成を児童の並び（kids）に合わせる。{ gn, gi } か、保存が無ければ null。
 * 編成に無い児童（転入など）は、その時いちばん人数の少ないグループに入れる
 */
function coopPlanGet_(cls, kids) {
  var p = coopGrpLoad_(cls);
  if (!p) return null;
  var gi = kids.map(function (k) {
    var g = Number(p.by[k.mail]);
    return (g >= 0 && g < p.gn && g === Math.floor(g)) ? g : -1;
  });
  var cnt = []; for (var g = 0; g < p.gn; g++) cnt.push(0);
  gi.forEach(function (x) { if (x >= 0) cnt[x]++; });
  gi = gi.map(function (x) {
    if (x >= 0) return x;
    var m = 0; for (var j = 1; j < p.gn; j++) if (cnt[j] < cnt[m]) m = j;
    cnt[m]++; return m;
  });
  return { gn: p.gn, gi: gi };
}
/** 編成を保存する。gi が null なら消す（番号順の等分に戻す） */
function coopPlanPut_(cls, gn, order, gi) {
  var props = props_();
  if (!gi) { props.deleteProperty(COOP_GRP_KEY + cls); return; }
  var by = {};
  order.forEach(function (m, i) { by[m] = gi[i]; });
  props.setProperty(COOP_GRP_KEY + cls, JSON.stringify({ gn: gn, by: by }));
}
function coopGnOf_(gn) { return Math.max(2, Math.min(COOP_GN_MAX, Number(gn) || 6)); }

/** 開始前の編成を読む。保存が無ければ、欄のグループ数（gn）で番号順の等分 */
function coopPlan(cls, gn) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  cls = String(cls || ''); gn = coopGnOf_(gn);
  var kids = coopKids_(cls);
  if (!kids.length) return { ok: false, msg: 'そのクラスの児童が名簿にありません。' };
  var plan = coopPlanGet_(cls, kids);
  return { ok: true, cls: cls, gn: plan ? plan.gn : gn, gi: plan ? plan.gi : coopPlanDefault_(gn, kids), saved: !!plan,
           names: kids.map(function (k) { return k.name; }), nos: kids.map(function (k) { return k.no; }) };
}

/** 開始前の編成を保存する。gi は coopPlan が返した児童の並びに合わせる。reset なら消して番号順の等分（gn）に戻す */
function coopSavePlan(cls, gn, gi, reset) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  cls = String(cls || ''); gn = coopGnOf_(gn);
  var kids = coopKids_(cls);
  if (reset) { coopPlanPut_(cls, gn, null, null); return coopPlan(cls, gn); }
  if (!Array.isArray(gi) || gi.length !== kids.length) {
    return { ok: false, msg: '名簿が変わりました。画面を開き直してください。' };
  }
  coopPlanPut_(cls, gn, kids.map(function (k) { return k.mail; }),
    gi.map(function (g) { return Math.max(0, Math.min(gn - 1, Math.round(Number(g) || 0))); }));
  return { ok: true };
}

function coopPrev_() {
  var h = cache_().get('coop_prev');
  if (!h) return null;
  var p = JSON.parse(h);
  return Date.now() > p.end + COOP_LATE_MS ? null : p;
}

/** coop の行の合計を、キャッシュの合計に追いつかせる（締め切り後の送り直しで合計が増えるため） */
function coopSyncTotal_(s) {
  if (!s || s.status === 'run') return;
  var key = 'coop_rt_' + s.id;
  if (cache_().get(key) === String(s.total)) return;
  coopRowWrite_(s.id, { total: s.total });
  cache_().put(key, String(s.total), TTL.session);
}

/**
 * 提出1件を協力セッションに数える。submitSession のロック内から呼ぶ（直列前提）。
 * 呼ぶ前に練習は弾いてある（!isPractice の中だけ）。game は startSession が置いた回の記録（t＝開始時刻、lim＝制限秒）。
 *
 * 締め切りは「届いた時刻」ではなく「遊び終えた時刻」（開始時刻＋制限時間）で見る。
 * クラス全員が同じ1分の終わりに送るので、提出はロックを待ちきれずに弾かれることがある。弾かれた回は
 * 次の起動で送り直されるが、届いた時刻で見ると協力の終了後になって数えられず、混んだ瞬間に送った子に片寄る。
 * 協力の時間内に遊び終えた回なら、終了から COOP_LATE_MS（10分）以内に届いたものまで数える。
 *
 * ロックの内側では、キャッシュのイベント列に足すだけにする（シートは coopFlush_ がまとめて書く）。
 * シートへの1行の書き込みが、混む瞬間の提出1件ごとのロックの時間を延ばしていたため。
 */
function coopNote_(c, mode, correct, game) {
  if (!c) return;
  var now = Date.now();
  // 回の記録が無い呼び出し（古い経路）は届いた時刻で見る。余裕（カウントダウン分）は回の記録があるときだけ
  var known = !!(game && game.t);
  var limMs = (Number(game && game.lim) || 60) * 1000;
  var played = known ? Number(game.t) + limMs : now;
  // 始まりより前に始めておいて、始まった直後に正答をまとめて数えさせる回を弾く：
  // 遊び終えた時刻が「始まり＋(制限秒−5秒)」より前（＝始まりの5秒より前に始めた回）は数えない。
  // 5秒は「よーい…」の間に押した回と、モニターの表示の遅れを数えるための幅
  var early = known ? Math.max(0, limMs - COOP_EARLY_MS) : 0;
  function fits(x) {
    return !!x && played >= x.start + early && played <= x.end + (known ? COOP_SLACK_MS : 0) &&   // 協力の時間の外で遊び終えた回は数えない
      now <= x.end + COOP_LATE_MS &&                                                      // 送り直しが遅すぎる
      classKey_(c) === x.cls && x.kids[c.email] !== undefined;
  }
  var s = coopLive_(), live = true;
  if (!fits(s)) { s = coopPrev_(); live = false; if (!fits(s)) return; }   // 直前のセッションの送り直し
  var i = s.kids[c.email];
  // 画面の時間軸は届いた時刻（終了後に届いた回は終了の時点に置く。再生の順が崩れないように）
  var t = Math.min(now, s.end) - s.start;
  var ev = coopEvents_(s);
  ev.push([t, i, correct, mode]);
  cache_().put('coop_ev_' + s.id, JSON.stringify(ev), TTL.session);
  s.total = (s.total || 0) + correct;
  if (live) coopPutLive_(s); else cache_().put('coop_prev', JSON.stringify(s), TTL.session);
  // 教師画面が閉じていると、まとめ書きが起きずキャッシュにだけ溜まる。溜まりすぎたらここで書く（ロックは持っている）
  if (ev.length - Number(cache_().get('coop_fl_' + s.id) || 0) >= COOP_FLUSH_AT) coopFlush_(s, true);
}

/**
 * キャッシュのイベント列のうち、まだシート（coop_log）に書いていない分をまとめて1回で書く。
 * 教師画面の問い合わせ（3秒ごと）・終了・保存・次の開始のときに呼ぶ。
 * 書き込みは提出と同じロックの内側（coop_log の同じ行に2人の教師が書かないように）。混んでいれば
 * 0.5秒で諦めて次の回に回す（提出を待たせない）。haveLock＝呼ぶ側がすでにロックを持っている。
 * キャッシュが消えると、まだ書いていない分（最大で問い合わせ1回分）は失われる
 */
function coopFlush_(s, haveLock) {
  if (!s) return;
  var key = 'coop_fl_' + s.id, ev = coopEvents_(s);
  if (Number(cache_().get(key) || 0) >= ev.length) return;
  var lock = null;
  if (!haveLock) { lock = LockService.getScriptLock(); if (!lock.tryLock(500)) return; }
  try {
    ev = coopEvents_(s);
    var done = Number(cache_().get(key) || 0);
    if (done >= ev.length) return;
    var sh = ss_().getSheetByName(SHEETS.COOPLOG);
    if (!sh) return;
    var rows = ev.slice(done).map(function (e) { return [s.id, e[0], s.order[e[1]] || '', e[2], e[3] || '']; });
    sh.getRange(sh.getLastRow() + 1, 1, rows.length, 5).setValues(rows);
    cache_().put(key, String(ev.length), TTL.session);
  } catch (e) {
    // 書けなくてもキャッシュには残っているので、次の回にもう一度書く
  } finally {
    if (lock) { try { lock.releaseLock(); } catch (e2) {} }
  }
}

/** coop の行を id で探して status/total/gi を更新する */
function coopRowWrite_(id, patch) {
  var sh = ss_().getSheetByName(SHEETS.COOP);
  if (!sh || sh.getLastRow() < 2) return;
  var v = sh.getDataRange().getValues();
  for (var i = v.length - 1; i >= 1; i--) {
    if (String(v[i][0]) !== id) continue;
    if (patch.gi !== undefined) sh.getRange(i + 1, 7).setValue(JSON.stringify(patch.gi));
    if (patch.end !== undefined) sh.getRange(i + 1, 11).setValue(new Date(patch.end));
    if (patch.status !== undefined) sh.getRange(i + 1, 12).setValue(patch.status);
    if (patch.total !== undefined) sh.getRange(i + 1, 13).setValue(patch.total);
    return;
  }
}

/**
 * 協力プレイを開始する。{cls, pat, minutes, mode('child'|'group'), gn}
 * リセットもここに来る（新しいセッションとして切り直す。旧分は coop_log に残る）。
 */
function coopStart(o) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  // 解く速さは summary を読むので、ロック（児童の提出と共有）の外で先に出しておく
  var pace = coopPace_();
  return coopLocked_(function () { return coopStart_(o, pace); });
}

/**
 * 協力の「1正答の枚数」の自動計算に使う、このサイトの本番の1分あたりの平均正答（全モード・全児童をまとめて）。
 * 協力は生の正答数で育つので、モードごとではなくサイト全体の速さを1つだけ渡す。
 * 記録の少ない年度初めに暴れないよう、床と同じ下駄（1分20問を10分ぶん。単元の floorPrior があればその平均）をはかせる。
 * 読めなければ下駄の値を返す（開始は止めない）。
 */
function coopPace_() {
  var pr = UNIT.floorPrior || {}, ms = modeIds_(), priorPerMin = 0;
  ms.forEach(function (m) { priorPerMin += Number(pr[m]) || FLOOR_PRIOR_.perMin; });
  priorPerMin = ms.length ? priorPerMin / ms.length : FLOOR_PRIOR_.perMin;
  var tc = priorPerMin * FLOOR_PRIOR_.min, min = FLOOR_PRIOR_.min;
  try {
    var st = summaryIndex_(Number(config_().limit_sec) || 60)['*'];
    if (st) ms.forEach(function (m) { tc += Number(st.tc[m]) || 0; min += (Number(st.sec[m]) || 0) / 60; });
  } catch (e) { /* 下駄の値で続ける */ }
  return Math.max(1, Math.round(tc / min * 10) / 10);
}
function coopMinOf_(m) { return Math.max(1, Math.min(30, Math.round(Number(m) || COOP_DEF_MIN))); }
/*
 * 起点の数（1〜児童数、グループの色づかいでは1〜組数）。起点ごとに担当が決まり、
 * 児童 i（グループなら組 g）の正答は起点 (i mod 起点の数) から育つ。1 なら今までどおり1つの図形。
 * 起点の数を児童数にすると、児童ごとの島の大きさがその子の正答数になる（モニターでも見返しでも見える）
 */
function coopOrgOf_(v, max) { return Math.max(1, Math.min(Math.max(1, max), Math.round(Number(v) || 1))); }
/*
 * 起点の位置（教師が見本の上で動かしたもの）。[[u, v], ...]：最初の画面（縮尺1）の左上を (0, 0)、右下を (1, 1) とした割合。
 * 画面の大きさ（箱・全画面・児童の画面）が違っても同じ所に来る。範囲は最小の縮尺の画面の中（u −0.3〜2.8、v −1.6〜1.45）。
 * 数が起点の数と合わなければ使わない（既定の格子に戻る）。どの起点を誰が担当するかは位置を決めてもシードで混ぜる
 */
/** 回に写した育ちの倍率 { モード: 倍率 } を確かめる（読めなければ null＝すべて1倍として描く） */
function coopGw_(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  var out = {}, n = 0;
  for (var k in v) {
    var w = Number(v[k]);
    if (!isFinite(w) || w <= 0) continue;
    out[k] = Math.max(GROW_W_MIN_, Math.min(GROW_W_MAX_, w)); n++;
  }
  return n ? out : null;
}
function coopOrgPts_(v, org) {
  if (!Array.isArray(v) || v.length !== org || org > 60) return null;
  var out = [];
  for (var i = 0; i < v.length; i++) {
    var p = v[i];
    if (!Array.isArray(p) || !isFinite(Number(p[0])) || !isFinite(Number(p[1]))) return null;
    out.push([Math.round(Math.max(-0.3, Math.min(2.8, Number(p[0]))) * 1000) / 1000,
              Math.round(Math.max(-1.6, Math.min(1.45, Number(p[1]))) * 1000) / 1000]);
  }
  return out;
}

/*
 * 続きから（prior）。引き継ぐ前の回の正答を、1本の時間軸に並べ直して新しいセッションに持たせる。
 *   prior = { dur: 前の回までの合計ms, ev: [[t, 児童index, 正答, mode], ...]（新しい名簿の並び）,
 *             segs: [{ end: その回の終わり（累計ms）, minutes, n, lim, pace, total }, ...] }
 * segs は画面が「1正答の枚数」を回ごとに決め直すため（前の回の枚数は前の回の条件で、続きの回は残りの余白で決める）。
 * 前の回が続きからの回なら、その prior も含めて引き継ぐ（何回でも続けられる）。
 * 児童の並びは名簿で変わりうるので、メールで照らし直す（メールを持たない古い保存データは番号と氏名で照らす）。いない児童の分は落とす。
 */
function coopContBase_(cont, prev) {
  var src = null, ev = null, keys = null;
  if (String(cont).indexOf('save:') === 0) {
    var r = coopLoadRaw_(String(cont).slice(5));
    if (!r.ok) return { err: r.msg };
    src = r.payload; ev = src.ev || [];
  } else {
    if (!prev) return { err: '続ける協力プレイがありません。' };
    if (prev.status === 'run') return { err: '進行中の協力プレイがあります。「終了」を押してから続けてください。' };
    src = prev; ev = coopEvents_(prev);
  }
  var n = (src.names || []).length;
  keys = [];
  for (var i = 0; i < n; i++) {
    keys.push(src.order && src.order[i] ? 'm:' + src.order[i] : 'n:' + (src.nos || [])[i] + '|' + (src.names || [])[i]);
  }
  var pin = src.prior || { dur: 0, ev: [], segs: [] };
  var dur = Math.max(0, Number(src.end) - Number(src.start));
  var all = (pin.ev || []).slice();
  var tot = 0;
  ev.forEach(function (e) {
    tot += Number(e[2]) || 0;
    all.push([pin.dur + Math.min(Math.max(0, Number(e[0]) || 0), dur), e[1], Number(e[2]) || 0, Number(e[3]) || 0]);
  });
  var segs = (pin.segs || []).concat([{ end: pin.dur + dur, minutes: Number(src.minutes) || Math.max(1, Math.round(dur / 60000)),
    n: Math.max(1, n - (src.skip || 0)), lim: Number(src.lim) || Number(config_().limit_sec) || 60,
    pace: Number(src.pace) || FLOOR_PRIOR_.perMin, total: tot }]);
  return { cls: String(src.cls), pat: String(src.pat), seed: Number(src.seed) || 1,
           mode: src.mode === 'group' ? 'group' : 'child', gn: Number(src.gn) || 6, org: Number(src.org) || 1, orgPts: src.orgPts || null, gw: src.gw || null,
           keys: keys, order: src.order || null, gi: src.gi || null,   // 続きの回のグループは前の回の編成のまま
           prior: { dur: pin.dur + dur, ev: all, segs: segs } };
}
/** 引き継いだ正答の児童 index を、新しいセッションの名簿の並びへ付け替える */
function coopContRemap_(base, kids) {
  var to = {};
  kids.forEach(function (k, i) { to['m:' + k.mail] = i; to['n:' + k.no + '|' + k.name] = i; });
  var ev = [];
  base.prior.ev.forEach(function (e) {
    var key = base.keys[e[1]], j = key === undefined ? undefined : to[key];
    if (j !== undefined) ev.push([e[0], j, e[2], e[3]]);
  });
  return { dur: base.prior.dur, ev: ev, segs: base.prior.segs };
}
/** coop シートの14列目に置く（キャッシュが消えても続きの部分を失わない）。セルの上限を超えるときは置かない */
function coopPriorCell_(prior) {
  if (!prior) return '';
  var j = JSON.stringify(prior);
  return j.length < 45000 ? j : '';
}

function coopStart_(o, pace) {
  var prev = coopLive_();
  if (prev && prev.status === 'run' && !(o && o.reset)) {
    return { ok: false, msg: '進行中の協力プレイがあります。「終了」を押してから始めてください。' };
  }
  var old = prev || {};
  // 続きから：前の回（いま映している終わった回、または保存データ）の図形と正答を引き継ぐ。
  // 図形・色（シード）・クラス・色づかいは前の回に合わせる（変えると、引き継いだ部分の見え方が変わる）
  var base = null;
  if (o && o.cont) {
    base = coopContBase_(o.cont, prev);
    if (base.err) return { ok: false, msg: base.err };
  }
  var cls = String(base ? base.cls : ((o && o.cls) || old.cls || ''));
  var kids = coopKids_(cls);
  if (!kids.length) return { ok: false, msg: 'そのクラスの児童が名簿にありません。' };
  var pat = String(base ? base.pat : ((o && o.pat) || old.pat || UNIT.floorPattern || 'penrose'));
  if (FLOOR_PATTERNS_.indexOf(pat) < 0) pat = 'penrose';
  var minutes = coopMinOf_((o && o.minutes) || old.minutes || COOP_DEF_MIN);
  var mode = base ? base.mode : (((o && o.mode) || old.mode) === 'group' ? 'group' : 'child');
  // グループ数：保存した編成があればその数（欄の値より優先。欄と編成が食い違って番号順に戻るのを防ぐ）
  var plan = (!base && mode === 'group') ? coopPlanGet_(cls, kids) : null;
  var gn = coopGnOf_(base ? base.gn : plan ? plan.gn : ((o && o.gn) || old.gn || 6));
  var seed = base ? base.seed : Math.floor(Math.random() * 2147483647);
  // 起点の数：続きからは前の回のまま（変えると引き継いだ部分の形が変わる）。名簿・組数が減っていれば上限で切る
  var org = coopOrgOf_(base ? base.org : ((o && o.org) || old.org || 1), mode === 'group' ? gn : kids.length);
  // 起点の位置：続きからは前の回のまま。画面が送ってきた時はそれ（null＝既定の格子）、送らない時（リセット・古い画面）は前の回のまま
  var orgPts = coopOrgPts_(base ? base.orgPts : (o && 'orgPts' in o ? o.orgPts : old.orgPts), org);
  // 育ちの倍率は開始の時点の設定を回に写す（あとで設定を変えても、その回の再生・見返し・続きからの形は変わらない）。続きからは前の回のまま
  var gw = (base && coopGw_(base.gw)) || growWeights_();
  var kidsMap = {}, order = [], gi = [];
  // グループは保存した編成。無ければ番号順の等分。
  // 続きからの回は前の回の編成を引き継ぐ（メールで照らす。前の回にいない児童は番号順の等分の位置）
  var bmap = {};
  if (base && base.order && base.gi) base.order.forEach(function (m, i) { bmap[m] = Number(base.gi[i]); });
  kids.forEach(function (k, i) {
    kidsMap[k.mail] = i; order.push(k.mail);
    var bg = bmap[k.mail];
    gi.push(plan ? plan.gi[i]
         : (bg >= 0 && bg < gn) ? bg
         : Math.min(gn - 1, Math.floor(i * gn / kids.length)));
  });
  var prior = base ? coopContRemap_(base, kids) : null;
  var id = Utilities.getUuid().replace(/-/g, '').slice(0, 12);
  var now = Date.now();
  // countdown 付きの開始は、始まりを今から COOP_COUNTDOWN_MS 後に置く。教師画面はこの start に合わせて数える。
  // 始まりをサーバーが先に決めるので、混雑で開始に失敗しても「スタート」を出す前に分かる
  var start = now + (o && o.countdown ? COOP_COUNTDOWN_MS : 0);
  var s = { id: id, cls: cls, pat: pat, seed: seed, mode: mode, gn: gn, minutes: minutes,
            start: start, end: start + minutes * 60000, status: 'run', total: 0,
            kids: kidsMap, order: order,
            names: kids.map(function (k) { return k.name; }),
            nos: kids.map(function (k) { return k.no; }),
            gi: gi, skip: coopSkip_(cls), prior: prior, org: org, orgPts: orgPts, gw: gw,
            pace: Number(pace) || old.pace || FLOOR_PRIOR_.perMin };   // 画面が「1正答の枚数」を自動で決めるのに使う
  sh_(SHEETS.COOP).appendRow([id, cls, pat, seed, mode, gn, JSON.stringify(gi),
    JSON.stringify(s.names), JSON.stringify(s.nos), new Date(start), new Date(s.end), 'run', 0, coopPriorCell_(prior), org, orgPts ? JSON.stringify(orgPts) : '', JSON.stringify(gw)]);
  cache_().put('coop_ev_' + id, '[]', TTL.session);
  cache_().put('coop_fl_' + id, '0', TTL.session);
  if (prev) {
    // リセットで途中から切り直したときは、前のセッションの終わりをいまにする（これから遊び終える回は新しい方へ）
    prev.status = 'done'; prev.end = Math.min(prev.end, now);
    coopFlush_(prev, true);
    coopRowWrite_(prev.id, { status: 'done', total: prev.total, end: prev.end });
    cache_().put('coop_rt_' + prev.id, String(prev.total), TTL.session);
    cache_().put('coop_prev', JSON.stringify(prev), TTL.session);
  }
  coopPutLive_(s);
  return { ok: true, session: coopPub_(s, 0), now: Date.now() };   // now：教師画面がカウントダウンを時計のずれ込みで数える
}

/** 進行中のセッションの様子。since 以降のイベントだけ返す（差分ポーリング用） */
function coopState(since) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var s = coopLive_();
  if (!s) return { ok: true, status: 'none' };
  var now = Date.now();
  if (s.status === 'run' && now > s.end) {    // 時刻で打ち切り。おわるの押し忘れでも閉じる
    // 3秒ごとに呼ばれるので、ロックは閉じるときだけ取る。取れなければ次の呼び出しで閉じる（提出は時刻で弾かれている）
    var lock = LockService.getScriptLock();
    if (lock.tryLock(3000)) {
      try {
        var cur = coopLive_();
        if (cur && cur.id === s.id && cur.status === 'run') {
          cur.status = 'done'; coopPutLive_(cur);
          coopRowWrite_(cur.id, { status: 'done', total: cur.total });
          cache_().put('coop_rt_' + cur.id, String(cur.total), TTL.session);
        }
        s = cur || s;
      } finally { try { lock.releaseLock(); } catch (e) {} }
    }
  }
  coopFlush_(s, false);
  coopSyncTotal_(s);
  var p = coopPrev_();               // 直前のセッションに届いた送り直しも書いておく
  if (p) { coopFlush_(p, false); coopSyncTotal_(p); }
  var r = coopPub_(s, since);
  r.ok = true; r.now = now; r.ended = now > s.end;
  return r;
}

/** 打ち切り：これ以降の提出は数えず、画面は終了表示になる */
function coopStop() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  return coopLocked_(function () {
    var s = coopLive_();
    if (!s) return { ok: false, msg: '協力プレイはありません。' };
    s.status = 'done'; s.end = Math.min(s.end, Date.now());
    coopPutLive_(s);
    coopFlush_(s, true);
    coopRowWrite_(s.id, { status: 'done', total: s.total, end: s.end });
    cache_().put('coop_rt_' + s.id, String(s.total), TTL.session);
    return { ok: true, session: coopPub_(s, 0) };
  });
}

/** 図形を消して同じ設定で始め直す（新しいセッション。前の分は履歴に残る）。o.countdown で開始と同じく数えてから始める */
function coopReset(o) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  return coopStart({ reset: true, countdown: !!(o && o.countdown) });
}

/** 組の編成を一括で書き換える。gi = 児童indexごとの組番号（0〜gn-1） */
function coopSetGroups(gi) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  return coopLocked_(function () {
    var s = coopLive_();
    if (!s) return { ok: false, msg: '協力プレイはありません。' };
    if (!Array.isArray(gi) || gi.length !== s.names.length) {
      return { ok: false, msg: 'グループの数が名簿と合いません。' };
    }
    s.gi = gi.map(function (g) { return Math.max(0, Math.min(s.gn - 1, Math.round(Number(g) || 0))); });
    coopPutLive_(s);
    coopRowWrite_(s.id, { gi: s.gi });
    // 遊んでいる途中の編集も編成に残す（次の開始で同じグループから始められるように）
    if (s.order) { try { coopPlanPut_(s.cls, s.gn, s.order, s.gi); } catch (e) {} }
    return { ok: true };
  });
}

/**
 * 保存した編成を、進行中（映している）回の児童の並びに合わせて読む。回には書かない。
 * 教師画面はこれを窓に読み込み、「保存」（coopSetGroups）で回に効かせる。
 */
function coopLivePlan() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var s = coopLive_();
  if (!s || s.mode !== 'group' || !s.order) return { ok: false, msg: 'グループの協力プレイがありません。' };
  var kids = s.order.map(function (m, i) { return { mail: m, no: s.nos[i] }; });
  var plan = coopPlanGet_(s.cls, kids);
  if (plan && plan.gn !== s.gn) return { ok: false, msg: '保存した編成は' + plan.gn + 'グループで、この回（' + s.gn + 'グループ）と数が違います。' };
  return { ok: true, gi: plan ? plan.gi : coopPlanDefault_(s.gn, kids), saved: !!plan };
}

/** いまのセッションを再生データとして保存する。終了前でもその時点までを保存 */
function coopSave(name) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var s = coopLive_();
  if (!s) return { ok: false, msg: '保存する協力プレイがありません。' };
  coopFlush_(s, false);
  // pace・lim・skip は再生で「1正答の枚数」を開始時と同じに自動計算するため（無い古い保存は既定値で計算する）
  var payload = { v: 1, cls: s.cls, pat: s.pat, seed: s.seed, mode: s.mode, gn: s.gn, org: s.org || 1, orgPts: s.orgPts || null, gw: s.gw || null,
                  start: s.start, end: s.end, total: s.total,
                  pace: s.pace || FLOOR_PRIOR_.perMin, minutes: s.minutes, lim: Number(config_().limit_sec) || 60, skip: s.skip || 0,
                  names: s.names, nos: s.nos, gi: s.gi, ev: coopEvents_(s),
                  order: s.order, prior: s.prior || null };   // order：続きから始める時に児童をメールで照らす
  var sid = 's' + Utilities.getUuid().replace(/-/g, '').slice(0, 10);
  var nm = String(name || '').trim() ||
    (s.cls.replace('-', '年') + '組 ' +
     Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'M/d H:mm'));
  var pj = JSON.stringify(payload);
  if (pj.length > 49000 && payload.prior) {
    // セルの上限（5万字）を超える：前の回までの分を外して保存する（この回の分は残る）
    payload.prior = null; pj = JSON.stringify(payload);
  }
  sh_(SHEETS.COOPSAVE).appendRow([sid, nm, new Date(), s.id, pj]);
  return { ok: true, id: sid, name: nm };
}

/** 保存済みの一覧（payload は返さない。読むときは coopLoad） */
function coopList() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var sh = ss_().getSheetByName(SHEETS.COOPSAVE), out = [];
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      if (!v[i][0]) continue;
      // クラスは payload の先頭近くにある。一覧のために全体を JSON.parse しない
      var mc = String(v[i][4] || '').match(/"cls":"([^"]*)"/);
      out.push({ id: String(v[i][0]), name: String(v[i][1]), saved: dstr_(v[i][2]), cls: mc ? mc[1] : '' });
    }
  }
  out.reverse();
  return { ok: true, saves: out, rv: coopRvMap_() };
}

/** 保存データを読む（再生用。live のセッションは動かさない） */
function coopLoad(id) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var r = coopLoadRaw_(id);
  // 画面にはメールアドレスを渡さない（order は続きから始める時にサーバーの中だけで使う）
  if (r.ok && r.payload) delete r.payload.order;
  return r;
}
function coopLoadRaw_(id) {
  var sh = ss_().getSheetByName(SHEETS.COOPSAVE);
  if (!sh || sh.getLastRow() < 2) return { ok: false, msg: '保存データがありません。' };
  var v = sh.getDataRange().getValues();
  for (var i = 1; i < v.length; i++) {
    if (String(v[i][0]) !== String(id)) continue;
    return { ok: true, name: String(v[i][1]), payload: JSON.parse(v[i][4]) };
  }
  return { ok: false, msg: '保存データが見つかりません。' };
}

/* ---- 児童の見返しに出す回（教師が保存データを選ぶ。選ばなければそのクラスの直前の回） ---- */
/** config の coop_rv（"3-1=s0123abcd45,3-2=…"）を { クラス: 保存ID } に */
function coopRvMap_() {
  var m = {};
  String(config_().coop_rv || '').split(',').forEach(function (kv) {
    var p = kv.split('='); var k = String(p[0] || '').trim(), id = String(p[1] || '').trim();
    if (k && /^s[0-9a-f]{10}$/.test(id)) m[k] = id;
  });
  return m;
}
/**
 * 選ばれた保存データの、児童の判定に要る分だけ（クラス・図形・合計・児童の並び）。
 * coopPeek は開いている児童画面から何度も呼ばれるので、payload 全体ではなくこの小さい控えをキャッシュから読む。
 * 保存データが消えていれば null（直前の回に戻る）
 */
function coopRvHead_(id) {
  var key = 'coop_rvh_' + id, hit = cache_().get(key);
  if (hit) return JSON.parse(hit);
  var r = coopLoadRaw_(id);
  var h = null;
  if (r.ok && r.payload) {
    var p = r.payload, tot = Number(p.total) || 0;   // 続きからの回は前の回までの正答も見返しに入る
    ((p.prior && p.prior.ev) || []).forEach(function (e) { tot += Number(e[2]) || 0; });
    h = { cls: String(p.cls || ''), pat: p.pat, total: tot, order: p.order || [] };
  }
  cache_().put(key, JSON.stringify(h), TTL.session);
  return h;
}
/** 教師画面：そのクラスの見返しに出す保存データを選ぶ。id が空なら「直前の回」に戻す */
function coopSetReview(cls, id) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  cls = String(cls || '').trim(); id = String(id || '').trim();
  if (!cls) return { ok: false, msg: 'クラスを選んでください。' };
  if (id) {
    cache_().remove('coop_rvh_' + id);
    var h = coopRvHead_(id);
    if (!h) return { ok: false, msg: '保存データが見つかりません。' };
    if (h.cls !== cls) return { ok: false, msg: 'この保存データは別のクラスの回です。' };
  }
  var m = coopRvMap_(), parts = [];
  if (id) m[cls] = id; else delete m[cls];
  for (var k in m) parts.push(k + '=' + m[k]);
  saveConfig({ coop_rv: parts.join(',') });
  return { ok: true, rv: m };
}

/**
 * 児童画面用：協力モード中なら自分の色に必要な分だけ（他の児童の情報は出さない）。
 * lim（制限秒）を渡すと、いま始める回が協力の終わりまでに遊び終わるか（counts）も返す。
 * 残り1分を切ってから始めた回は数えないので、印を「数えません」に切り替えるため
 */
function coopForChild_(c, lim) {
  var s = coopLive_();
  if (!s || s.status !== 'run' || Date.now() > s.end || !c || classKey_(c) !== s.cls) {
    // 終わった回を見返せるか。キャッシュだけを見る軽い判定。正答が1つも無い回（試しに開始して終えた回など）は見せない
    //  - 教師が保存データを選んだクラス：その回に自分がいれば
    //  - 選んでいないクラス：最後の回が自分のクラスの回で、自分が名簿にいれば
    if (!c) return { active: false };
    var ck = classKey_(c);
    var pick = coopRvMap_()[ck], h = pick ? coopRvHead_(pick) : null;
    if (h && h.cls === ck) {
      return (h.total > 0 && h.order.indexOf(c.email) >= 0) ? { active: false, review: true, rid: 'sv:' + pick, pat: h.pat } : { active: false };
    }
    var rv = !!(s && ck === s.cls && s.kids[c.email] !== undefined && (s.status !== 'run' || Date.now() > s.end) && s.total > 0);
    return rv ? { active: false, review: true, rid: s.id, pat: s.pat } : { active: false };
  }
  var i = s.kids[c.email];
  if (i === undefined) return { active: false };
  var r = { active: true, i: i, n: s.order.length, seed: s.seed, pat: s.pat, mode: s.mode };
  if (lim) r.counts = Date.now() + Number(lim) * 1000 <= s.end + COOP_SLACK_MS && Date.now() >= s.start - COOP_EARLY_MS;
  if (s.mode === 'group') { r.g = s.gi[i]; r.gn = s.gn; }
  return r;
}

/**
 * 児童画面の定期確認用。boot よりはるかに軽い応答だけ返す（キャッシュ読み2つ程度）。
 * 開いたままの画面に「協力プレイ中」の印をすぐ出すため、児童側が間を置いて聞き続ける
 */
function coopPeek(lim) {
  return coopForChild_(child_(email_()), Number(lim) || 0);
}

/*
 * 児童が、終わった協力プレイの図形を見返す（児童画面の左上の「前回の協力プレイ」）。
 * できるのは自分（グループなら自分の組）の色を目立たせることだけ。他の児童の色を選んで目立たせる手段は作らない
 * （誰の正答が少ないかを児童どうしで見つけられないようにするため）。応答には名前・番号・メール・組の一覧（gi）を入れない。
 * 色は教師画面（モニター）と同じ（index はそのまま）。色の割り当ては回ごとのシードで決まり、新しく始めるたびに変わる（続きからの回だけ前の回と同じ）。
 * 組の色づかいでは、各正答にその児童の組番号だけを付ける（組の合計はモニターにも出ている）。
 */
function coopReview() {
  var c = child_(email_());
  if (!c) return { ok: false, msg: 'めいぼに とうろくが ありません。' };
  var ck = classKey_(c), s = coopLive_();
  var running = s && s.status === 'run' && Date.now() <= s.end;
  if (running && s.cls === ck) return { ok: false, msg: 'まだ 見られる 協力プレイが ありません。' };
  var none = { ok: false, msg: 'まだ 見られる 協力プレイが ありません。' };
  var notMine = { ok: false, msg: 'この 協力プレイには あなたの きろくが ありません。' };
  // 教師が保存データを選んだクラスはその回（消えていれば直前の回に戻る）
  var pick = coopRvMap_()[ck], raw = pick ? coopLoadRaw_(pick) : null, p = raw && raw.ok ? raw.payload : null;
  if (p && String(p.cls) === ck) {
    var pm = (p.order || []).indexOf(c.email);
    if (pm < 0) return notMine;
    return coopRvOut_({ pat: p.pat, seed: p.seed, mode: p.mode, gn: p.gn, gi: p.gi || [], gw: p.gw, org: p.org, orgPts: p.orgPts,
                        n: (p.names || []).length, prior: p.prior, minutes: p.minutes, pace: p.pace, skip: p.skip, end: p.end },
                      pm, p.ev || []) || none;
  }
  if (!s || s.cls !== ck || running) s = coopLastDone_(ck);
  if (!s) return none;
  var me = s.kids[c.email];
  if (me === undefined) return notMine;
  return coopRvOut_({ pat: s.pat, seed: s.seed, mode: s.mode, gn: s.gn, gi: s.gi || [], gw: s.gw, org: s.org, orgPts: s.orgPts,
                      n: (s.names || []).length, prior: s.prior, minutes: s.minutes, pace: s.pace, skip: s.skip, end: s.end },
                    me, coopEvents_(s)) || none;
}
/** 見返しの応答を組む（直前の回・保存データで共通）。ev はこの回の [時刻, 児童 index, 正答数, モード]。正答が1つも無ければ null */
function coopRvOut_(s, me, evNow) {
  var group = s.mode === 'group', pri = (s.prior && s.prior.dur) || 0, gn = s.gn || 1;
  function gOf(i) { return Math.max(0, Math.min(gn - 1, Number(s.gi[i]) || 0)); }
  // 各正答：[時刻, 児童 index, 正答数, 組番号（児童ごとの回は 0）, 育ちの倍率]。正答数は生のまま（「じぶん N もん」に使う）
  var gw = s.gw || {}, ws = [];
  for (var gk in gw) ws.push(Number(gw[gk]) || 1);
  function out(e, shift) {
    return [Number(e[0]) + shift, Number(e[1]) || 0, Number(e[2]) || 0, group ? gOf(e[1]) : 0, Number(gw[e[3]]) || 1];
  }
  var ev = ((s.prior && s.prior.ev) || []).map(function (e) { return out(e, 0); })
    .concat((evNow || []).map(function (e) { return out(e, pri); }));
  var total = ev.reduce(function (a, e) { return a + e[2]; }, 0);
  if (!total) return null;   // 正答が1つも無い回（試しに開始して終えた回など）は見せない
  return { ok: true, pat: s.pat, seed: s.seed, mode: s.mode, gn: s.gn, org: s.org || 1, orgPts: s.orgPts || null, n: s.n, me: me,
           mine: toBool_(config_().coop_mine),   // 教師の設定で「じぶん」の数を出さないこともできる（出すだけ。他の児童の数は出ない）
           g: group ? gOf(me) : null,
           ev: ev, total: total, pri: pri, segs: (s.prior && s.prior.segs) || [],
           wm: ws.length ? ws.reduce(function (a, w) { return a + w; }, 0) / ws.length : 1,   // 倍率の平均（自動の枚数の見込みに使う。教師画面と同じ）
           minutes: s.minutes, lim: Number(config_().limit_sec) || 60, pace: s.pace || FLOOR_PRIOR_.perMin, skip: s.skip || 0,
           end: s.end };
}
/** そのクラスの最後に終わった回（キャッシュに無い時は coop シートから） */
function coopLastDone_(ck) {
  var sh = ss_().getSheetByName(SHEETS.COOP);
  if (!sh || sh.getLastRow() < 2) return null;
  var v = sh.getRange(2, 1, sh.getLastRow() - 1, 17).getValues(), now = Date.now();
  for (var i = v.length - 1; i >= 0; i--) {
    if (String(v[i][1]) !== ck) continue;
    var end = v[i][10] instanceof Date ? v[i][10].getTime() : new Date(v[i][10]).getTime();
    if (String(v[i][11]) === 'run' && now <= end) return null;   // そのクラスはいま遊んでいる
    return coopFromRow_(v[i]);
  }
  return null;
}

/* ---- 集計 ---- */

function aggregate() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  return aggregateCore_();
}

function nightlyAggregate() {
  try { aggregateCore_(); } catch (e) { console.error('nightlyAggregate 失敗: ' + e.message); }
}

function typeOrder_() { return Object.keys(UNIT.types); }

function aggregateCore_() {
  var cfg = config_();
  var v = sh_(SHEETS.LOG).getDataRange().getValues();
  var child = {}, typeMiss = {}, wrongCnt = {};
  var named = namedMails_();   // 分析の対象は、名簿に email と氏名の両方がある児童だけ

  function slot(mail, row) {
    if (!child[mail]) {
      child[mail] = { name: row[LOG_COL_.NAME], grade: row[LOG_COL_.GRADE], cls: row[LOG_COL_.CLS], no: row[LOG_COL_.NO], t: {}, miss: 0 };
    }
    return child[mail];
  }

  // 期間窓。全期間平均にすると直近の変化が薄まって伸びが見えなくなる。
  var days = Number(cfg.window_days) || 0;
  var cutoff = days > 0 ? (Date.now() - days * 86400000) : 0;
  var used = 0;

  for (var i = 1; i < v.length; i++) {
    var mail = String(v[i][LOG_COL_.MAIL]).toLowerCase();
    if (!mail || !named[mail]) continue;
    var row = v[i];

    if (cutoff) {
      var ts = rowTime_(row[LOG_COL_.TS]);
      if (ts && ts < cutoff) continue;    // 読めない ts は残す（見落としを避ける）
    }
    used++;

    String(row[LOG_COL_.TSTAT] || '').split(',').forEach(function (t) {
      if (!t) return;
      var p = t.split(':');
      if (p.length < 3) return;
      var c = slot(mail, row);
      if (!c.t[p[0]]) c.t[p[0]] = [0, 0, 0, 0, 0, 0, 0];
      c.t[p[0]][0] += Number(p[1]) || 0;
      c.t[p[0]][1] += Number(p[2]) || 0;
      var x = typeStat_(t);               // 初打鍵を記録するようになってからの行
      if (x) {
        c.t[p[0]][2] += x.ntk; c.t[p[0]][3] += x.tk; c.t[p[0]][4] += x.tk2;
        c.t[p[0]][5] += x.ln;  c.t[p[0]][6] += x.ln2;
      }
    });

    String(row[LOG_COL_.MISS] || '').split(',').forEach(function (t) {
      if (!t) return;
      var ty = t.split(':')[0];
      if (!ty) return;
      typeMiss[ty] = (typeMiss[ty] || 0) + 1;
      slot(mail, row).miss++;
    });

    String(row[LOG_COL_.WRONG] || '').split(',').forEach(function (t) {
      if (!t || t.indexOf('|') < 0) return;
      wrongCnt[t] = (wrongCnt[t] || 0) + 1;
    });
  }

  writeWeakChild_(child, cfg);
  writeWeakClass_(typeMiss, wrongCnt);
  writeMistakes_(v, named);

  var stamp = Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'yyyy/MM/dd HH:mm');
  var span = days > 0 ? ('直近' + days + '日') : '全期間';
  try {
    sh_(SHEETS.WCHILD).getRange(1, typeOrder_().length + 9)
      .setValue('最終集計: ' + stamp + '（' + span + '）').setFontColor('#888888');
  } catch (e) {}
  return '集計しました（' + span + ' ' + used + ' 試行 / 全 ' + (v.length - 1) + ' 試行 / ' + stamp + '）';
}

/**
 * "1/200" と問題型から "1km200m" のような単位つき表示を作る。
 * UNIT.fieldsByType が無い単元（九九など、答えが単一値でよい単元）では素の値を返す。
 */
function fmtByType_(type, joined) {
  var vals = String(joined).split('/');
  // 欄の順と読みの順が違う単元（筆算は一の位から打つ）は、単元が読める形に直す
  if (typeof UNIT.fmtAnswer === 'function') { try { return String(UNIT.fmtAnswer(type, vals)); } catch (e) {} }
  var fields = UNIT.fieldsByType && UNIT.fieldsByType[type];
  if (!fields || fields.length !== vals.length) return vals.join(' ');
  return vals.map(function (v, i) { return v + fields[i]; }).join('');
}

/**
 * 誰が・どの問題を・何と間違えたかを1行1件で並べる。
 * log の wrong_items を展開する。新しい記録ほど上に来る。直近2000件まで。
 * 旧形式（型｜出題｜誤答 の3分割）にも後方互換で対応する（正答欄は空欄になる）。
 * named が渡されたときは、その集合に無い児童の記録を除く（名簿外は分析対象外）。
 */
function writeMistakes_(logRows, named) {
  var sh = ss_().getSheetByName(SHEETS.MISTAKES) || ss_().insertSheet(SHEETS.MISTAKES);
  sh.clear(); sh.setConditionalFormatRules([]);

  var head = ['日時', '学年', '組', '番号', '氏名', 'モード', '問題型', 'もんだい', '正しい答え', 'こたえた値'];
  var body = [];

  for (var i = 1; i < logRows.length; i++) {
    var row = logRows[i];
    if (named && !named[String(row[LOG_COL_.MAIL] || '').toLowerCase()]) continue;
    var wrongStr = String(row[LOG_COL_.WRONG] || '');
    if (!wrongStr) continue;
    wrongStr.split(',').forEach(function (entry) {
      var p = entry.split('|');
      if (p.length < 3) return;
      var type = p[0], tag = p[1], correct, wrong;
      if (p.length >= 4) { correct = fmtByType_(type, p[2]); wrong = fmtByType_(type, p[3]); }
      else { correct = ''; wrong = fmtByType_(type, p[2]); }   // 旧形式
      body.push([row[LOG_COL_.TS], row[LOG_COL_.GRADE], row[LOG_COL_.CLS], row[LOG_COL_.NO],
                 row[LOG_COL_.NAME], row[LOG_COL_.MNAME], type, tag, correct, wrong]);
    });
  }
  body.reverse();
  if (body.length > 2000) body = body.slice(0, 2000);

  var out = [head].concat(body);
  sh.getRange(1, 1, out.length, head.length).setValues(out);
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (body.length) sh.getRange(2, 1, body.length, 1).setNumberFormat('yyyy/mm/dd hh:mm');
  else sh.getRange(2, 1).setValue('まだ誤答のデータがありません（この機能を入れる前の記録は対象外です）。');

  sh.getRange('A1').setNote(
    '誰が・どの問題を・何と間違えたかを1行1件で並べたものです。新しい記録ほど上にあります。\n' +
    '個別に声をかけるときの参考にしてください。全体の傾向を見るなら weak_class を見てください。'
  );
  sh.setTabColor('#93C47D');
}

function writeWeakChild_(child, cfg) {
  var sh = sh_(SHEETS.WCHILD);
  sh.clear(); sh.setConditionalFormatRules([]);
  var order = typeOrder_();

  var wobble = Number(cfg.wobble_pct) || 40;

  // 「遅い」は同じ学年・同じ型の児童の分布と比べる（秒の固定閾値は使わない）
  var norms = gradeNorms_(Object.keys(child).map(function (k) {
    var c = child[k], t = {};
    Object.keys(c.t).forEach(function (ty) {
      var x = c.t[ty];
      if (x && x[2]) t[ty] = { n: x[2], ms: Math.exp(x[5] / x[2]) };
    });
    return { grade: c.grade, t: t };
  }));
  var BAND_BG = { 2: '#F8C9C9', 3: '#EE8E8E' };
  var bgs = [];

  var head = ['学年', '組', '番号', '氏名'];
  order.forEach(function (t) { head.push(UNIT.types[t]); });
  head.push('ゆらぎ', 'ゆらぎの型', '誤答数');

  var rows = [head];
  Object.keys(child).sort(function (a, b) {
    var x = child[a], y = child[b];
    return x.grade - y.grade || (x.cls < y.cls ? -1 : x.cls > y.cls ? 1 : 0) || x.no - y.no;
  }).forEach(function (k) {
    var c = child[k], r = [c.grade, c.cls, c.no, c.name], bg = [];
    var wMax = 0, wType = '';
    order.forEach(function (t) {
      var x = c.t[t];
      if (!x || !x[2]) { r.push(''); bg.push(null); return; }   // 初打鍵のデータが無い型は空欄
      var n = x[2], mean = x[3] / n, gm = Math.exp(x[5] / n);
      r.push(Math.round(gm / 100) / 10);         // 表示は秒。代表値は幾何平均（判定と同じ値）
      // 回数が少ない型は平均が不安定なので色を付けない（分布にも入れていない）
      var band = n >= SLOW_MIN_TRIES_ ? slowBand_(gm, (norms[c.grade] || {})[t]) : -1;
      bg.push(BAND_BG[band] || null);

      // ばらつきは 標準偏差÷平均（%）。試行が少ないと不安定なので5回以上の型だけ候補にする
      if (n >= 5 && mean > 0) {
        var vr = x[4] / n - mean * mean;
        var cv = Math.round((vr > 0 ? Math.sqrt(vr) : 0) / mean * 100);
        if (cv > wMax) { wMax = cv; wType = UNIT.types[t]; }
      }
    });
    r.push(wMax || '', wType, c.miss);
    rows.push(r); bgs.push(bg);
  });

  sh.getRange(1, 1, rows.length, head.length).setValues(rows);
  sh.getRange(1, 1, 1, head.length).setFontWeight('bold');
  sh.setFrozenRows(1); sh.setFrozenColumns(4);

  if (rows.length > 1) {
    var n = rows.length - 1, wob = 5 + order.length;   // ゆらぎ列 / その右が型名 / さらに右が誤答数
    sh.getRange(2, 5, n, order.length).setNumberFormat('0.0"秒"');
    sh.getRange(2, wob, n, 1).setNumberFormat('0"%"');
    sh.getRange(2, wob + 2, n, 1).setNumberFormat('0"回"');
    // 基準が学年×型ごとに違うので、条件付き書式ではなくセルごとに色を塗る
    if (order.length) sh.getRange(2, 5, n, order.length).setBackgrounds(bgs);
    sh.setConditionalFormatRules([
      SpreadsheetApp.newConditionalFormatRule()
        .whenNumberGreaterThan(wobble).setBackground('#FDE4B8')
        .setRanges([sh.getRange(2, wob, n, 1)]).build()
    ]);
  }
  sh.getRange('A1').setNote(
    (UNIT.tips ? UNIT.tips.replace(/<[^>]+>/g, '') + '\n\n' : '') +
    '各型の数字は「問題が出てから最初のキーを押すまで」の代表値（幾何平均）です（想起にかかった時間）。\n' +
    'ときどき大きく遅れた回に引っぱられにくいよう、ふつうの平均ではなく幾何平均にしています。\n' +
    '打鍵にかかる時間を含まないので、答えの桁数が違う型どうしを比べられます。\n' +
    '赤いセルは、同じ学年・同じ型の児童の中央より 1σ以上遅い（濃い赤は2σ以上）。\n' +
    'σは中央値からの絶対偏差（MAD）を標準偏差の目盛りにそろえたもので、時間は対数に直して比べています\n' +
    '（時間は遅い側に裾が長く、ふつうの平均と標準偏差は数人の極端な値に引っぱられるため）。\n' +
    '秒の固定の基準は使っていません（型ごとに打つ数や手順が違うため）。\n' +
    'その型を ' + SLOW_MIN_TRIES_ + ' 回以上やった児童が ' + SLOW_MIN_KIDS_ + ' 人未満の学年・型、' + SLOW_MIN_TRIES_ + ' 回未満の児童には色を付けません。\n\n' +
    '「ゆらぎ」は、その子がいちばん不安定だった型の ばらつき（標準偏差÷平均）です（' + wobble + '%超で色）。\n' +
    '平均が基準内でもここが大きい子は、想起できる時と数えている時が混ざっています。\n' +
    '平均だけを見ていると、この子は「基準内」に見えて素通りします。\n' +
    '平均が遅い子は手続きの短縮、ゆらぎが大きい子は想起そのものの練習が要ります。\n\n' +
    '空欄は、この期間にその型のデータが無いという意味です。\n' +
    '（初打鍵の記録は途中から始めたため、それ以前の記録しかない子は空欄になります）'
  );
  sh.setTabColor('#93C47D');
}

function writeWeakClass_(typeMiss, wrongCnt) {
  var sh = sh_(SHEETS.WCLASS);
  sh.clear(); sh.setConditionalFormatRules([]);

  var rows = [['問題型', '説明', '誤答数']];
  typeOrder_().forEach(function (t) { rows.push([t, UNIT.types[t], typeMiss[t] || 0]); });
  sh.getRange(1, 1, rows.length, 3).setValues(rows);
  sh.getRange(1, 1, 1, 3).setFontWeight('bold');

  var start = rows.length + 2;
  sh.getRange(start, 1).setValue('よくある誤答（多い順）').setFontWeight('bold');
  sh.getRange(start + 1, 1, 1, 5)
    .setValues([['問題型', '出題', '正しい答え', 'こたえた値', '回数']]).setFontWeight('bold');

  var list = Object.keys(wrongCnt).map(function (k) {
    var p = k.split('|');
    var type = p[0], tag = p[1], correct, wrong;
    if (p.length >= 4) { correct = fmtByType_(type, p[2]); wrong = fmtByType_(type, p[3]); }
    else { correct = ''; wrong = fmtByType_(type, p[2]); }   // 旧形式（正答が無い）
    return [type, tag, correct, wrong, wrongCnt[k]];
  }).sort(function (a, b) { return b[4] - a[4]; }).slice(0, 40);

  if (list.length) sh.getRange(start + 2, 1, list.length, 5).setValues(list);
  else sh.getRange(start + 2, 1).setValue('データなし');
  sh.setColumnWidth(2, 150); sh.setColumnWidth(3, 130); sh.setColumnWidth(4, 130);

  sh.getRange('A1').setNote(
    '学級全体で、どの型の問題がよく間違えられているかの一覧です。\n' +
    '下の「よくある誤答」は、正しい答えと実際の誤答を並べたものです。\n' +
    '一斉指導でどの型を扱うか決めるときに使ってください。'
  );
  sh.setTabColor('#93C47D');
}

/* ---- 教師画面「ぶんせき」タブ ----
 * weak_child / weak_class と同じ期間窓（window_days）と名簿条件で
 * log を1回だけ読み、クラス別・児童別・日別の集計をまとめて返す。
 * シートには書き込まない（weak_* は従来どおり nightly 集計が作る）。
 * 年度替わり（4/1）を越える記録は分析に混ぜない。クラス替えの履歴が
 * 新しいクラスに混入するのを防ぐためで、log の行自体は履歴として残る。
 */

/**
 * miss_items / wrong_items は ',' 区切りだが、円と球の初版ではタグ自体に ',' が入っていた
 * （例 'B:chord,rad,short,off'。現在は '-' 区切りで、tag の ',' は契約検査で禁止）。過去の行のために残す。
 * 「既知の型名 + ':' または '|'」で始まる断片だけを
 * 新しい要素として切り、それ以外は直前の要素のタグの続きとして連結して戻す。
 */
function splitCellItems_(cell, typeSet) {
  var out = [];
  String(cell || '').split(',').forEach(function (f) {
    if (!f) return;
    var c0 = f.indexOf(':'), c1 = f.indexOf('|');
    var cut = c0 < 0 ? c1 : (c1 < 0 ? c0 : Math.min(c0, c1));
    var head = cut < 0 ? '' : f.slice(0, cut);
    if (head && typeSet[head]) out.push(f);
    else if (out.length) out[out.length - 1] += ',' + f;
    else out.push(f);   // 先頭が壊れていても落とさない（見落としを避ける）
  });
  return out;
}
function getAnalysis(fresh, fyear) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var fy = Number(fyear) || 0;
  var key = 'analysis_' + fy;
  if (!fresh) {
    var hit = cache_().get(key);
    if (hit) return JSON.parse(hit);
  }
  var out = buildAnalysis_(fy);
  var json = JSON.stringify(out);
  if (json.length < 90000) cache_().put(key, json, 120);
  return out;
}

/* ============================================================
 *  過年度（教師画面の「過年度」タブ）
 *
 *  log を年度（4/1〜翌3/31）ごとに畳み、型ごと・問題ごとに
 *  「どこで時間がかかり、どこで誤答が多かったか」を出す。個人は出さない（集団の値だけ）。
 *
 *  問題ごとの出題数は log に残っていない（残るのは誤答・遅かった問題だけ）。
 *  そこで出題の正本 UNIT.gen を回して「モードごとの各問題の出やすさ」を求め、
 *  その年度の回ごとの解いた数（attempts）に掛けて出題数を推定する（推定出題数）。
 *  genQueue_ は直前3問の重複を避けるので、実際の出題とは少しずれる（推定と明記して出す）。
 *
 *  個人情報の消去（児童001などへの置き換え）はハブの「過年度」タブで全単元まとめて行う。
 *  単元ごとに振ると、同じ児童が単元ごとに別の番号になるため（apps/hub/Archive.gs）。
 * ============================================================ */

var PAST_FREQ_DRAWS_ = 3000;   // モードごとに gen を回す回数。1%の問題で相対誤差 約±18%（二項分布の標準誤差）
var PAST_ITEM_MIN_ = 20;       // 推定出題数がこれ未満の問題は誤答率の順位に入れない（an_min_trials と同じ値）
var PAST_ITEM_TOP_ = 15;

/** モードごとの各問題の出やすさ { mode: { 't|tag': 確率 } }。gen は決定的なのでシードを固定すれば毎回同じ */
function tagFreq_() {
  var hit = cache_().get('tagfreq');
  if (hit) return JSON.parse(hit);
  var out = {};
  modeIds_().forEach(function (m) {
    var rand = rng_(20250401 + Number(m)), cnt = {}, f = {};
    for (var i = 0; i < PAST_FREQ_DRAWS_; i++) {
      var it = UNIT.gen(rand, m), k = (it.t || '') + '|' + it.tag;
      cnt[k] = (cnt[k] || 0) + 1;
    }
    Object.keys(cnt).forEach(function (k) { f[k] = cnt[k] / PAST_FREQ_DRAWS_; });
    out[m] = f;
  });
  var j = JSON.stringify(out);
  if (j.length < 90000) cache_().put('tagfreq', j, 21600);
  return out;
}

/**
 * log の行 → 年度ごとの集計（純粋。tests/past.test.cjs が叩く）。
 * rows: log の値（見出し行を含む）。fyOf: 時刻 → 年度。freq: tagFreq_() の形。order: 型の並び。
 */
function pastStats_(rows, fyOf, freq, order) {
  var typeSet = {};
  order.forEach(function (t) { typeSet[t] = true; });
  var Y = {};
  function yr(fy) {
    return Y[fy] || (Y[fy] = { fy: fy, trials: 0, kids: {}, pii: {}, types: {}, items: {} });
  }
  function item(y, k) { return y.items[k] || (y.items[k] = { miss: 0, slow: 0, est: 0 }); }

  for (var i = 1; i < rows.length; i++) {
    var row = rows[i], ts = rowTime_(row[LOG_COL_.TS]);
    var fy = ts ? fyOf(ts) : 0;
    if (!fy) continue;
    var y = yr(fy), mail = String(row[LOG_COL_.MAIL] || '').trim().toLowerCase();
    y.trials++;
    if (mail) y.kids[mail] = true;
    if (mail.indexOf('@') >= 0) y.pii[mail] = true;   // 消去前の児童（メールが残っている）

    String(row[LOG_COL_.TSTAT] || '').split(',').forEach(function (e) {
      var p = String(e).split(':');
      if (p.length < 6 || !typeSet[p[0]]) return;
      var a = y.types[p[0]] || (y.types[p[0]] = { n: 0, miss: 0, ntk: 0, ln: 0 });
      a.n += Number(p[1]) || 0;                        // 1回目で正答した問題の数
      var x = typeStat_(e);
      if (x && x.ntk > 0 && x.ln) { a.ntk += x.ntk; a.ln += x.ln; }
    });
    splitCellItems_(row[LOG_COL_.MISS], typeSet).forEach(function (e) {
      var c = e.indexOf(':'), t = e.slice(0, c);
      if (c < 0 || !typeSet[t]) return;
      var a = y.types[t] || (y.types[t] = { n: 0, miss: 0, ntk: 0, ln: 0 });
      a.miss++;
      item(y, t + '|' + e.slice(c + 1)).miss++;
    });
    splitCellItems_(row[LOG_COL_.SLOW], typeSet).forEach(function (e) {
      // "型:タグ:ms"。タグに ':' は入らない（契約）が、念のため最後の ':' で切る
      var c = e.indexOf(':'), l = e.lastIndexOf(':');
      if (c < 0 || l <= c) return;
      item(y, e.slice(0, c) + '|' + e.slice(c + 1, l)).slow++;
    });
    var f = freq[String(row[LOG_COL_.MODE])] || freq[Number(row[LOG_COL_.MODE])];
    var att = Number(row[LOG_COL_.ATTEMPTS]) || 0;
    if (f && att) Object.keys(f).forEach(function (k) { item(y, k).est += att * f[k]; });
  }

  return Object.keys(Y).map(Number).sort(function (a, b) { return b - a; }).map(function (fy) {
    var y = Y[fy], types = {}, items = [];
    order.forEach(function (t) {
      var a = y.types[t];
      if (!a) return;
      var tot = a.n + a.miss;
      types[t] = { n: tot, miss: a.miss,
                   rate: tot ? Math.round(1000 * a.miss / tot) / 10 : null,       // 誤答率（%）
                   ms: a.ntk ? Math.round(Math.exp(a.ln / a.ntk)) : null };       // 初打鍵までの幾何平均
    });
    Object.keys(y.items).forEach(function (k) {
      var o = y.items[k];
      if (!o.miss && !o.slow) return;
      var p = k.indexOf('|');
      var est = Math.round(o.est);
      items.push({ t: k.slice(0, p), tag: k.slice(p + 1), miss: o.miss, slow: o.slow, est: est,
                   rate: est >= PAST_ITEM_MIN_ ? Math.round(1000 * Math.min(o.miss, est) / est) / 10 : null });
    });
    function topBy(key) {
      return items.filter(function (o) { return key === 'rate' ? (o.rate != null && o.miss > 0) : o.slow > 0; })
        .sort(function (a, z) { return (z[key] - a[key]) || (z.miss - a.miss); }).slice(0, PAST_ITEM_TOP_);
    }
    return { fy: fy, trials: y.trials, kids: Object.keys(y.kids).length, pii: Object.keys(y.pii).length,
             types: types, missTop: topBy('rate'), slowTop: topBy('slow') };
  });
}

function getPastYears(fresh) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var key = 'past_' + today_();
  if (!fresh) {
    var hit = cache_().get(key);
    if (hit) return JSON.parse(hit);
  }
  var v = sh_(SHEETS.LOG).getDataRange().getValues();
  var order = typeOrder_(), cur = curSchoolYear_(), freq = tagFreq_();
  // 「過年度すべて」は今年度より前の行を1つの年度（番号 1）として畳み直す。年度ごとの上位表を足し合わせると、
  // 上位に入らなかった年度の分が抜けて誤答率がゆがむため
  var all = pastStats_(v, function (ts) { var f = fyOfTime_(ts); return (f && f < cur) ? 1 : 0; }, freq, order);
  var out = { cur: cur, order: order, types: UNIT.types, itemMin: PAST_ITEM_MIN_,
              years: pastStats_(v, fyOfTime_, freq, order), allPast: all[0] || null,
              rosters: ss_().getSheets().map(function (s) { return s.getName(); })
                .filter(function (n) { return /^roster_\d{4}$/.test(n); }) };
  var j = JSON.stringify(out);
  if (j.length < 90000) cache_().put(key, j, 600);
  return out;
}

/* ============================================================
 *  「遅い」の判定
 *
 *  根拠と選択の理由は docs/ARCHITECTURE.md「遅いの判定」。要点だけ:
 *  - 想起時間は遅い側に長く裾を引く（反応時間の一般的な性質）。対数に直してから扱う
 *    （Ratcliff 1993）。児童の代表値は対数の平均＝幾何平均
 *  - 学年の分布の中心と広がりは、平均・SD ではなく 中央値・MAD（×1.4826）で取る。
 *    平均・SD は数人の極端な値に引っぱられる（Leys et al. 2013）
 *  - 比べるのは同じ学年・同じ型だけ。型をまたぐと打鍵数・手順の数の差が混ざる
 * ============================================================ */

/** MAD を正規分布の標準偏差と同じ目盛りにそろえる係数（Leys et al. 2013） */
var MAD_K_ = 1.4826;
/** 比べる児童がこれより少ない学年・型は判定しない（中央値・MADが数人で決まってしまう）。根拠なしの保守的な値 */
var SLOW_MIN_KIDS_ = 10;
/** 児童の代表値を分布に入れる・色を付けるのに要る、その型の初打鍵の回数。根拠なし（ゆらぎの判定と同じ5にそろえた） */
var SLOW_MIN_TRIES_ = 5;
/** slow_items（1回の中で飛びぬけて遅い問題）のしきい値。Leys et al. 2013 の既定 2.5 */
var SLOW_ITEM_Z_ = 2.5;
/** 本人の中で苦手な型：本人の偏差値の中央値より、この値以上低い型（かつ誤差の2倍を超える） */
var SELF_GAP_DV_ = 10;

function median_(xs) {
  var a = xs.slice().sort(function (p, q) { return p - q; }), n = a.length;
  if (!n) return 0;
  return n % 2 ? a[(n - 1) / 2] : (a[n / 2 - 1] + a[n / 2]) / 2;
}

/** 頑健な中心と広がり。xs は対数時間。{ n, med, s }（s は MAD×1.4826＝SD相当） */
function robustNorm_(xs) {
  var med = median_(xs);
  var mad = median_(xs.map(function (x) { return Math.abs(x - med); }));
  return { n: xs.length, med: med, s: mad * MAD_K_ };
}

/** 児童ごとの代表値（ms）の列 → 学年・型の分布（対数で中央値・MAD） */
function slowNorm_(msList) {
  return robustNorm_(msList.filter(function (x) { return x > 0; }).map(Math.log));
}

/** 分布の中での位置（頑健なz。＋が遅い）。判定できなければ null */
function slowZ_(ms, nm) {
  if (!(ms > 0) || !nm || nm.n < SLOW_MIN_KIDS_ || !(nm.s > 0)) return null;
  return (Math.log(ms) - nm.med) / nm.s;
}

/**
 * 段階：-1 判定なし／0 中央値以下／1 〜＋1σ／2 ＋1σ超（遅い）／3 ＋2σ超
 * σ は MAD×1.4826（正規分布なら SD と一致する）。
 */
function slowBand_(ms, nm) {
  var z = slowZ_(ms, nm);
  if (z === null) return -1;
  return z <= 0 ? 0 : z <= 1 ? 1 : z <= 2 ? 2 : 3;
}

/**
 * 学年×型ごとの分布。kids は [{ grade, t: { 型: { n, ms } } }]（ms は児童の幾何平均）。
 * 回数が SLOW_MIN_TRIES_ 未満の児童は分布に入れない（代表値が不安定）。
 * 返り値 { 学年: { 型: { n, med, s } } }
 */
function gradeNorms_(kids) {
  var xs = {};
  kids.forEach(function (k) {
    Object.keys(k.t || {}).forEach(function (ty) {
      var o = k.t[ty];
      if (!o || o.n < SLOW_MIN_TRIES_ || !(o.ms > 0)) return;
      var g = xs[k.grade] || (xs[k.grade] = {});
      (g[ty] || (g[ty] = [])).push(o.ms);
    });
  });
  var out = {};
  Object.keys(xs).forEach(function (g) {
    out[g] = {};
    Object.keys(xs[g]).forEach(function (ty) { out[g][ty] = slowNorm_(xs[g][ty]); });
  });
  return out;
}

/* ============================================================
 *  抜け一覧（教師画面の分析タブの先頭）
 *
 *  判断は「どの児童の、どこに理解の抜けがあるか」。集団の図表ではなく、児童ごとに
 *  最大 GAP_MAX_ 件の「抜け」を言葉で出す。基準は本人の中での比較（学年との比較だと、
 *  全体に低い子は全部の型が該当して、一覧から何も読めない）。
 *
 *  抜けの種類（強い順）
 *    wrong … 同じ誤概念の誤答を GAP_WRONG_MIN_ 回以上（UNIT.wrongLabel のある単元だけ）
 *    miss  … 本人の誤答率の中央値より GAP_RATE_ 以上高く、その差が誤答率の標準誤差の2倍を超える型
 *    slow  … ◆（本人の他の型より遅い。markSelfSlow_）
 *  状態
 *    few  … 判定できる型（GAP_MIN_N_ 問以上）が無い
 *    flat … 本人の誤答率の中央値が GAP_FLAT_ 以上（どの型も誤答が多く、型の差では読めない）
 *    ok   … それ以外（抜けが0件なら「目立つ抜けなし」）
 * ============================================================ */
var GAP_MIN_N_ = 10;     // 型ごとの問題数（1回目正答＋誤答）の下限。10問で誤答率の標準誤差は最大±0.16。根拠なし（仮の値）
var GAP_RATE_ = 0.2;     // 本人の中央値からの差。根拠なし（仮の値）
var GAP_FLAT_ = 0.3;     // 中央値の誤答率がこれ以上なら「全体に誤答が多い」。根拠なし（仮の値）
var GAP_WRONG_MIN_ = 2;  // 同じ誤概念を選んだ回数。1回は押し間違いと区別できない
var GAP_MAX_ = 3;

/**
 * 純粋。tok/tm: { 型: 1回目正答数／誤答数 }、wl: { '型|誤概念': 回数 }、t: 児童の型ごとの想起（self 付き）。
 * 返り値 { st: 'ok'|'few'|'flat', items: [{ t, k: 'wrong'|'miss'|'slow', txt, n, rate }] }
 */
function gapsOf_(tok, tm, wl, t, order) {
  tok = tok || {}; tm = tm || {}; wl = wl || {}; t = t || {};
  var rates = {}, elig = [];
  order.forEach(function (ty) {
    var m = tm[ty] || 0, N = (tok[ty] || 0) + m;
    if (N >= GAP_MIN_N_) { rates[ty] = { r: m / N, N: N, m: m }; elig.push(ty); }
  });
  var items = [];
  Object.keys(wl).forEach(function (k) {
    if (wl[k] < GAP_WRONG_MIN_) return;
    var i = k.indexOf('|');
    items.push({ t: k.slice(0, i), k: 'wrong', txt: k.slice(i + 1), n: wl[k], s: 100 + wl[k] });
  });
  var center = elig.length ? median_(elig.map(function (ty) { return rates[ty].r; })) : 0;
  elig.forEach(function (ty) {
    var o = rates[ty], gap = o.r - center, se = Math.sqrt(Math.max(o.r * (1 - o.r), 0.01) / o.N);
    if (elig.length >= 2 && gap >= GAP_RATE_ && gap > 2 * se) {
      items.push({ t: ty, k: 'miss', txt: '', n: o.m, rate: Math.round(o.r * 100), s: 50 + gap * 10 });
    }
  });
  order.forEach(function (ty) {
    if (t[ty] && t[ty].self) items.push({ t: ty, k: 'slow', txt: '', n: t[ty].n, s: 10 });
  });
  items.sort(function (a, z) { return z.s - a.s; });
  items = items.slice(0, GAP_MAX_).map(function (x) { delete x.s; return x; });
  var stt = !elig.length && !items.length ? 'few' : (elig.length && center >= GAP_FLAT_ ? 'flat' : 'ok');
  return { st: stt, items: items, med: Math.round(center * 100) };
}

/**
 * 本人の中で遅い型（◆）。学年との比較だけだと、全体に遅い子は行全体が「遅い」になり、
 * その子がとくに苦手な型が読めない。
 *
 * 個人内の差（得意・不得意の型）は、差をとる2つの値の誤差が両方乗るので、
 * 見かけの凸凹が出やすい（下位検査のプロフィール分析への批判：McDermott et al. 1990 ほか）。
 * そのため次の3つを満たす型だけに付ける。
 *   1. 偏差値（dv）のある型が3つ以上（中心を決められる）
 *   2. 本人の dv の中央値より SELF_GAP_DV_ 以上低い
 *   3. その差が、その型の dv の標準誤差（se）の2倍を超える（回数が少なく揺れているだけの型を除く）
 */
function markSelfSlow_(t) {
  var tys = Object.keys(t).filter(function (ty) { return t[ty].dv != null; });
  if (tys.length < 3) return;
  var center = median_(tys.map(function (ty) { return t[ty].dv; }));
  tys.forEach(function (ty) {
    var gap = center - t[ty].dv;
    if (gap >= SELF_GAP_DV_ && gap > 2 * (t[ty].se || 0)) t[ty].self = true;
  });
}

/**
 * log の type_stats の1要素を読む。
 * "型:試行数:Σ送信まで:初打鍵あり数:Σ初打鍵まで:Σ(初打鍵まで)^2[:Σln:Σln^2]"
 * 対数の和が無い古い行は、平均の対数で代用する（その行の中のばらつきは0として扱う）。
 * 初打鍵の無いさらに古い行は null。
 */
function typeStat_(e) {
  var p = String(e).split(':');
  if (p.length < 6 || !p[0]) return null;
  var o = { t: p[0], ntk: Number(p[3]) || 0, tk: Number(p[4]) || 0, tk2: Number(p[5]) || 0, ln: 0, ln2: 0 };
  if (p.length >= 8) { o.ln = Number(p[6]) || 0; o.ln2 = Number(p[7]) || 0; }
  else if (o.ntk > 0 && o.tk > 0) { var l = Math.log(o.tk / o.ntk); o.ln = o.ntk * l; o.ln2 = o.ntk * l * l; }
  return o;
}

/**
 * 型ごとの想起時間の畳み込み。{ ntk, tk, tk2, ln, ln2 } → { n, ms, cv, sl }
 * ms は代表値＝幾何平均（初打鍵まで）。cv は標準偏差÷平均（%、ゆらぎ）。sl は対数時間の標準偏差。
 */
function recallOut_(acc, miss) {
  if (!acc || !acc.ntk) return { n: 0, ms: 0, cv: 0, sl: 0, miss: miss || 0 };
  var mean = acc.tk / acc.ntk;
  var vr = acc.tk2 / acc.ntk - mean * mean;
  var cv = mean > 0 ? Math.round((vr > 0 ? Math.sqrt(vr) : 0) / mean * 100) : 0;
  var lm = acc.ln / acc.ntk, lv = acc.ln2 / acc.ntk - lm * lm;
  return { n: acc.ntk, ms: Math.round(Math.exp(lm)), cv: cv,
           sl: Math.round((lv > 0 ? Math.sqrt(lv) : 0) * 1000) / 1000, miss: miss || 0 };
}

/**
 * fyear: 参照したい年度の開始年（2025年度なら2025）。0/未指定で今年度。
 * 今年度は「window_days 日前」と年度始まり（4/1）の遅い方を窓の下端にする。
 * 過去年度はその年度の4/1〜翌3/31の全体を参考用に集計する。
 */
function newAcc_() { return { ntk: 0, tk: 0, tk2: 0, ln: 0, ln2: 0, miss: 0 }; }
function addAcc_(a, x) { a.ntk += x.ntk; a.tk += x.tk; a.tk2 += x.tk2; a.ln += x.ln; a.ln2 += x.ln2; }

function buildAnalysis_(fyear) {
  var cfg = config_();
  var days = Number(cfg.window_days) || 0;

  var curFy = curSchoolYear_();
  var viewFy = (fyear > 0 && fyear < curFy) ? fyear : curFy;
  var now = new Date();

  var cutoff, until = 0, span;
  if (viewFy === curFy) {
    // 今年度: 年度の切り替わりでリセット。進級・編入で所属が変わった児童の
    // 過去分が新クラスに混ざるのを防ぐ（log の行は履歴として残る）
    var win = days > 0 ? (now.getTime() - days * 86400000) : 0;
    var fyStart = fyStartMs_(curFy);
    cutoff = Math.max(win, fyStart);
    span = win > fyStart ? ('直近' + days + '日') : '4/1以降';
  } else {
    cutoff = fyStartMs_(viewFy);
    until = fyStartMs_(viewFy + 1);
    span = viewFy + '年度';
  }

  var order = typeOrder_();
  var typeSet = {};
  order.forEach(function (t) { typeSet[t] = true; });
  var wobble = Number(cfg.wobble_pct) || 40;

  // 名簿。記録・分析の対象は email と氏名の両方がある児童だけ。
  // 表示年度の名簿を読む（過去年度は roster_<年度>。無ければ空で、
  // log 行が持つ「記録時点の学年・組・氏名」からその年度の名簿を組み立てる——
  // 進級した児童が旧年度で新しいクラスに混ざるのを防ぐ）
  var roster = {}, classes = {}, hasYearRoster = false;
  rosterRows_(viewFy).forEach(function (rr) {
    if (!rr.name) return;
    hasYearRoster = true;
    var ck = rr.grade + '-' + rr.cls;
    roster[rr.mail] = { ck: ck, no: rr.no, name: rr.name };
    if (!classes[ck]) classes[ck] = { cls: ck, label: rr.grade + '年' + rr.cls + '組', grade: rr.grade, room: rr.cls, n: 0, trials: 0 };
    classes[ck].n++;
  });

  // ck -> { trials, types: {t: {ntk,tk,tk2,miss}}, daily: {date: n}, wrong: {entry: n}, kids: {mail: stu} }
  var perCls = {};
  function bag(ck) {
    var b = perCls[ck];
    if (!b) b = perCls[ck] = { trials: 0, types: {}, daily: {}, wrong: {}, kids: {} };
    return b;
  }

  var v = sh_(SHEETS.LOG).getDataRange().getValues();
  var minTs = 0;   // 年度選択肢を出すための最古の記録時刻
  for (var i2 = 1; i2 < v.length; i2++) {
    var row = v[i2], m = String(row[LOG_COL_.MAIL]).toLowerCase();
    var ts = rowTime_(row[LOG_COL_.TS]);
    if (!ts) continue;
    // 年度選択肢のために最古の記録を追う。記録が残っていれば、卒業した児童の
    // 分（現行名簿に無い）も年度リストに出せる。氏名の無い行は対象外
    if (String(row[LOG_COL_.NAME] || '').trim() && (!minTs || ts < minTs)) minTs = ts;
    if (ts < cutoff || (until && ts >= until)) continue;

    var rc = roster[m];
    if (!rc && !hasYearRoster && String(row[LOG_COL_.NAME] || '').trim()) {
      // 年度名簿が無い過去年度: log 行の所属（その時点の学年・組）を名簿にする
      var g = Number(row[LOG_COL_.GRADE]), rm = String(row[LOG_COL_.CLS]).trim();
      var ck = g + '-' + rm;
      rc = roster[m] = { ck: ck, no: Number(row[LOG_COL_.NO]), name: String(row[LOG_COL_.NAME]).trim() };
      if (!classes[ck]) classes[ck] = { cls: ck, label: g + '年' + rm + '組', grade: g, room: rm, n: 0, trials: 0 };
      classes[ck].n++;
    }
    if (!rc) continue;

    var b = bag(rc.ck);
    b.trials++;
    if (classes[rc.ck]) classes[rc.ck].trials++;
    var d = dstr_(row[LOG_COL_.TS]);
    b.daily[d] = (b.daily[d] || 0) + 1;

    var st = b.kids[m];
    if (!st) st = b.kids[m] = { name: rc.name, no: rc.no, tries: 0, miss: 0, t: {}, tok: {}, tm: {}, wl: {} };
    st.tries++;

    // type_stats … "型:試行数:Σ送信まで:初打鍵あり数:Σ初打鍵まで:Σ(初打鍵まで)^2"
    String(row[LOG_COL_.TSTAT] || '').split(',').forEach(function (e) {
      var p0 = String(e).split(':');
      if (typeSet[p0[0]] && p0.length >= 2) st.tok[p0[0]] = (st.tok[p0[0]] || 0) + (Number(p0[1]) || 0);   // 1回目で正答した数（抜け一覧の分母）
      var x = typeStat_(e);
      if (!x) return;                          // 初打鍵の無い古い行は想起の集計に入れない
      var ty = x.t;
      var acc = b.types[ty] || (b.types[ty] = newAcc_());
      var sa = st.t[ty] || (st.t[ty] = newAcc_());
      addAcc_(acc, x); addAcc_(sa, x);
    });

    splitCellItems_(row[LOG_COL_.MISS], typeSet).forEach(function (e) {
      var ty = e.split(':')[0];
      if (!ty) return;
      var acc = b.types[ty] || (b.types[ty] = newAcc_());
      acc.miss++;
      st.miss++;
      st.tm[ty] = (st.tm[ty] || 0) + 1;
    });

    splitCellItems_(row[LOG_COL_.WRONG], typeSet).forEach(function (e) {
      if (e.indexOf('|') < 0) return;
      b.wrong[e] = (b.wrong[e] || 0) + 1;
      // 誤答の値から誤概念を読める単元（UNIT.wrongLabel）は、児童ごとに数える（抜け一覧）
      var wp = e.split('|');
      if (typeof UNIT.wrongLabel === 'function' && wp.length >= 4) {
        var lb = UNIT.wrongLabel(wp[0], wp[1], wp[2], wp[3]);
        if (lb) { var lk = wp[0] + '|' + lb; st.wl[lk] = (st.wl[lk] || 0) + 1; }
      }
    });
  }

  // 「全体」= 全クラスの合算。クラス別と同じ形にして画面側の分岐を減らす
  var all = { trials: 0, types: {}, daily: {}, wrong: {} };
  Object.keys(perCls).forEach(function (ck) {
    var b = perCls[ck];
    all.trials += b.trials;
    Object.keys(b.types).forEach(function (ty) {
      var a = all.types[ty] || (all.types[ty] = newAcc_());
      var x = b.types[ty];
      addAcc_(a, x); a.miss += x.miss;
    });
    Object.keys(b.daily).forEach(function (dd) { all.daily[dd] = (all.daily[dd] || 0) + b.daily[dd]; });
    Object.keys(b.wrong).forEach(function (k) { all.wrong[k] = (all.wrong[k] || 0) + b.wrong[k]; });
  });

  function scopeOut(b) {
    var types = {}, wrongTop = [];
    order.forEach(function (ty) { types[ty] = recallOut_(b.types[ty], b.types[ty] ? b.types[ty].miss : 0); });
    Object.keys(b.wrong).forEach(function (k) {
      var p = k.split('|'), ty = p[0];
      wrongTop.push({
        t: ty, tag: p[1] || '',
        ok: p.length >= 4 ? fmtByType_(ty, p[2]) : '',
        ng: fmtByType_(ty, p.length >= 4 ? p[3] : p[2]),   // 旧形式（正答なし）は3分割
        n: b.wrong[k]
      });
    });
    wrongTop.sort(function (a, z) { return z.n - a.n; });
    var daily = Object.keys(b.daily).sort().map(function (dd) { return [dd, b.daily[dd]]; });
    return { trials: b.trials, types: types, wrongTop: wrongTop.slice(0, 12), daily: daily };
  }

  var scopes = { all: scopeOut(all) };
  Object.keys(perCls).forEach(function (ck) { scopes[ck] = scopeOut(perCls[ck]); });

  // 児童別。名簿の児童は記録がなくても行を出す（「まだやっていない」が見えるように）。
  // 期間内の記録が1件も無いクラスも同じ形で出す（未実施児童が全員 '–' の表になる）。
  var students = {};
  Object.keys(classes).forEach(function (ck) {
    var bk = (perCls[ck] || { kids: {} }).kids, kids = [];
    Object.keys(roster).forEach(function (m) {
      if (roster[m].ck !== ck) return;
      var st = bk[m] || { name: roster[m].name, no: roster[m].no, tries: 0, miss: 0, t: {}, tok: {}, tm: {}, wl: {} };
      var wMax = 0, wType = '', t = {};
      order.forEach(function (ty) {
        var o = recallOut_(st.t[ty]);
        if (!o.n) return;
        t[ty] = { n: o.n, ms: o.ms, cv: o.cv, sl: o.sl };
        // 試行が少ないとばらつきが不安定なので、weak_child と同じく5回以上の型だけ候補にする
        if (o.n >= 5 && o.cv > wMax) { wMax = o.cv; wType = ty; }
      });
      kids.push({ no: st.no, name: st.name, tries: st.tries, miss: st.miss,
                  wobble: wMax, wobbleType: wType ? (UNIT.types[wType] || wType) : '', t: t,
                  _tok: st.tok, _tm: st.tm, _wl: st.wl });
    });
    kids.sort(function (a, z) { return a.no - z.no; });
    students[ck] = kids;
  });

  // 「遅い」の段階（b）。同じ学年・同じ型の児童の分布と比べる（秒の固定閾値は使わない）
  var flat = [];
  Object.keys(students).forEach(function (ck) {
    students[ck].forEach(function (k) { flat.push({ grade: classes[ck].grade, t: k.t }); });
  });
  var norms = gradeNorms_(flat);
  Object.keys(students).forEach(function (ck) {
    var nm = norms[classes[ck].grade] || {};
    students[ck].forEach(function (k) {
      Object.keys(k.t).forEach(function (ty) {
        var o = k.t[ty];
        o.b = o.n >= SLOW_MIN_TRIES_ ? slowBand_(o.ms, nm[ty]) : -1;
        // 偏差値。速いほど高い（50−10×頑健z）。se は偏差値の標準誤差（その子の対数時間のばらつき÷√回数）
        if (o.b >= 0) {
          o.dv = Math.round(50 - 10 * slowZ_(o.ms, nm[ty]));
          o.se = Math.round(10 * (o.sl / Math.sqrt(o.n)) / nm[ty].s * 10) / 10;
        }
      });
      markSelfSlow_(k.t);
      k.gap = gapsOf_(k._tok, k._tm, k._wl, k.t, order);
      delete k._tok; delete k._tm; delete k._wl;
    });
  });
  // クラス・全体の型平均も同じ分布に当てる。全体は学年が1つのときだけ（学年をまたぐ分布は無い）
  var grades = {};
  Object.keys(classes).forEach(function (ck) { grades[classes[ck].grade] = true; });
  Object.keys(scopes).forEach(function (sk) {
    var g = sk === 'all' ? (Object.keys(grades).length === 1 ? Object.keys(grades)[0] : null)
                         : (classes[sk] ? classes[sk].grade : null);
    var nm = g != null ? (norms[g] || {}) : {};
    Object.keys(scopes[sk].types).forEach(function (ty) {
      var o = scopes[sk].types[ty];
      o.b = o.n ? slowBand_(o.ms, nm[ty]) : -1;
    });
  });

  var clsList = Object.keys(classes).map(function (k) { return classes[k]; })
    .sort(function (a, b) {
      return a.grade - b.grade ||
        (a.room < b.room ? -1 : a.room > b.room ? 1 : 0);
    });

  // 年度選択肢: 最古の記録が属する年度から今年度まで（記録がなければ今年度のみ）
  var years = [curFy];
  if (minTs) {
    var firstFy = fyOfTime_(minTs);
    for (var y = curFy - 1; y >= firstFy; y--) years.push(y);
  }

  return {
    span: span,
    fy: viewFy,
    years: years,
    days: days,
    at: Utilities.formatDate(new Date(), Session.getScriptTimeZone(), 'M/d H:mm'),
    wobble: wobble, slowMinKids: SLOW_MIN_KIDS_, slowMinTries: SLOW_MIN_TRIES_,
    norms: norms, selfGap: SELF_GAP_DV_,
    order: order, types: UNIT.types,
    classes: clsList,
    scopes: scopes,
    students: students
  };
}

/* ============================================================
 *  用語モード（教師画面の「ようご」タブ）
 *
 *  毎時間の定例として教室モニターに映し、全員で声をそろえて読む。
 *  ① 図だけを映す → ② 押すと名前が出る、の2段階。
 *
 *  台帳 TERMS_ は全単元共通で、並びは学習の順（学年→単元の順）。
 *  単元は UNIT.terms で自分の用語を宣言する。台帳でその単元の最初の用語より前にある用語は既習とみなし、
 *  毎回 TERM_PAST_N_ 個まで、しばらく出していないものから混ぜる（間隔をあけた復習）。
 *  図は Core.gs の中で描く（単元のプロジェクトをまたいで既習の用語を描くため）。
 * ============================================================ */
var TERM_PAST_N_ = 2;       // 1回に混ぜる既習の用語の数。根拠なし（1〜2分に収める仮の値）
var TERM_FIGS_ = 4;         // 1語あたりに用意する図の向きの数（毎回向きを変え、典型図への固着を避ける）
var TERM_KEY_ = 'terms_seen';

var TM_LINE_ = '#8C93AC';
var TM_INK_ = '#FFFFFF';

function tmSvg_(body) {
  return '<svg viewBox="0 0 400 300" xmlns="http://www.w3.org/2000/svg">' + body + '</svg>';
}
function tmAt_(cx, cy, r, th) { return [Math.round(cx + r * Math.cos(th)), Math.round(cy - r * Math.sin(th))]; }
function tmCircle_(r, stroke, w) {
  return '<circle cx="200" cy="150" r="' + r + '" fill="none" stroke="' + stroke + '" stroke-width="' + w + '"/>';
}
function tmDot_(p, c) { return '<circle cx="' + p[0] + '" cy="' + p[1] + '" r="9" fill="' + c + '"/>'; }
function tmSeg_(p, q, c) {
  return '<line x1="' + p[0] + '" y1="' + p[1] + '" x2="' + q[0] + '" y2="' + q[1] +
         '" stroke="' + c + '" stroke-width="9" stroke-linecap="round"/>';
}

/**
 * 用語の台帳（学習の順）。fig(rand, hi) は図の SVG。hi は名称が指すところの色（学年の色）。
 * 指すところだけを hi で塗り、ほかは輪郭の灰にする（何を言う図なのかを1つに絞る）。
 */
var TERMS_ = [
  { id: 'circle', grade: 3, unit: 'circle', name: '円', yomi: 'えん',
    fig: function (rand, hi) { return tmSvg_(tmCircle_(110, hi, 9)); } },
  { id: 'center', grade: 3, unit: 'circle', name: '中心', yomi: 'ちゅうしん',
    fig: function (rand, hi) { return tmSvg_(tmCircle_(110, TM_LINE_, 5) + tmDot_([200, 150], hi)); } },
  { id: 'radius', grade: 3, unit: 'circle', name: '半径', yomi: 'はんけい',
    fig: function (rand, hi) {
      var th = rand() * Math.PI * 2;
      return tmSvg_(tmCircle_(110, TM_LINE_, 5) + tmSeg_([200, 150], tmAt_(200, 150, 110, th), hi) + tmDot_([200, 150], TM_INK_));
    } },
  { id: 'diameter', grade: 3, unit: 'circle', name: '直径', yomi: 'ちょっけい',
    fig: function (rand, hi) {
      var th = rand() * Math.PI;
      return tmSvg_(tmCircle_(110, TM_LINE_, 5) + tmSeg_(tmAt_(200, 150, 110, th), tmAt_(200, 150, 110, th + Math.PI), hi) +
                    tmDot_([200, 150], TM_INK_));
    } },
  { id: 'sphere', grade: 3, unit: 'circle', name: '球', yomi: 'きゅう',
    fig: function (rand, hi) {
      var ry = 22 + Math.round(rand() * 14);
      return tmSvg_('<circle cx="200" cy="150" r="110" fill="' + hi + '" fill-opacity=".28" stroke="' + hi + '" stroke-width="7"/>' +
        '<ellipse cx="200" cy="150" rx="110" ry="' + ry + '" fill="none" stroke="' + TM_LINE_ + '" stroke-width="4" stroke-dasharray="10 8"/>' +
        '<ellipse cx="160" cy="105" rx="26" ry="16" fill="#FFFFFF" fill-opacity=".35"/>');
    } },
  { id: 'bunsu', grade: 3, unit: 'bunsu', name: '分数', yomi: 'ぶんすう',
    fig: function (rand, hi) { var d = 2 + Math.floor(rand() * 8), n = 1 + Math.floor(rand() * (d - 1));
      return tmSvg_(tmFrac_(200, 150, n, d, 110, hi, hi)); } },
  { id: 'bunbo', grade: 3, unit: 'bunsu', name: '分母', yomi: 'ぶんぼ',
    fig: function (rand, hi) { var d = 2 + Math.floor(rand() * 8), n = 1 + Math.floor(rand() * (d - 1));
      return tmSvg_(tmFrac_(200, 150, n, d, 110, TM_LINE_, hi)); } },
  { id: 'bunshi', grade: 3, unit: 'bunsu', name: '分子', yomi: 'ぶんし',
    fig: function (rand, hi) { var d = 2 + Math.floor(rand() * 8), n = 1 + Math.floor(rand() * (d - 1));
      return tmSvg_(tmFrac_(200, 150, n, d, 110, hi, TM_LINE_)); } },
  /* 分数の読み。図ごとに答えが変わるので、fig は { svg, name, yomi } を返す。i が偶数ならテープ、奇数なら数直線 */
  { id: 'bunsuyomi', grade: 3, unit: 'bunsu', name: '分数の よみ', yomi: '○ぶんの○',
    fig: function (rand, hi, i) {
      var d = 2 + Math.floor(rand() * 8), k = 1 + Math.floor(rand() * (d - 1));
      return { svg: tmSvg_(i % 2 ? tmNumLine_(d, k, hi) : tmTape_(d, k, hi)),
               name: d + '分の' + k, yomi: TM_YOMI_[d] + 'ぶんの' + TM_YOMI_[k] };
    } },
  { id: 'tougou', grade: 3, unit: 'bunsu', name: '等号', yomi: 'とうごう',
    fig: function (rand, hi) { var d = 2 + Math.floor(rand() * 8);
      return tmSvg_(tmFrac_(110, 150, d, d, 80, TM_INK_, TM_INK_) + tmTxt_(200, 150, '=', 120, hi) + tmTxt_(290, 150, '1', 110, TM_INK_)); } },
  { id: 'futougou', grade: 3, unit: 'bunsu', name: '不等号', yomi: 'ふとうごう',
    fig: function (rand, hi) { var d = 3 + Math.floor(rand() * 7), a = 1 + Math.floor(rand() * (d - 1)), b;
      do { b = 1 + Math.floor(rand() * (d - 1)); } while (b === a);
      return tmSvg_(tmFrac_(100, 150, a, d, 80, TM_INK_, TM_INK_) + tmTxt_(200, 150, a > b ? '&gt;' : '&lt;', 120, hi) +
                    tmFrac_(300, 150, b, d, 80, TM_INK_, TM_INK_)); } }
];

var TM_YOMI_ = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう'];
function tmTxt_(x, y, s, size, c) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" fill="' + c +
         '" text-anchor="middle" dominant-baseline="central" font-weight="800">' + s + '</text>';
}
/** 分数の字。nc＝分子の色、dc＝分母の色（指す方だけ学年の色にする） */
function tmFrac_(x, y, n, d, size, nc, dc) {
  var w = Math.round(size * 0.8);
  return tmTxt_(x, y - Math.round(size * 0.55), String(n), size, nc) +
    '<line x1="' + (x - w / 2) + '" y1="' + y + '" x2="' + (x + w / 2) + '" y2="' + y + '" stroke="' + TM_INK_ + '" stroke-width="7"/>' +
    tmTxt_(x, y + Math.round(size * 0.6), String(d), size, dc);
}
/** 横のテープを d 等分し、左から k こ塗る */
function tmTape_(d, k, hi) {
  var x0 = 30, w = 340, y = 110, h = 80, b = '';
  b += '<rect x="' + x0 + '" y="' + y + '" width="' + Math.round(w * k / d) + '" height="' + h + '" fill="' + hi + '"/>';
  for (var i = 1; i < d; i++) { var x = Math.round(x0 + w * i / d);
    b += '<line x1="' + x + '" y1="' + y + '" x2="' + x + '" y2="' + (y + h) + '" stroke="' + TM_INK_ + '" stroke-width="4"/>'; }
  return b + '<rect x="' + x0 + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="none" stroke="' + TM_INK_ + '" stroke-width="6"/>';
}
/** 0〜1 の数直線を d 等分し、0 から k 目もりまでを太く塗る。0 と 1 だけ書く */
function tmNumLine_(d, k, hi) {
  var x0 = 40, x1 = 360, y = 140, b = '';
  b += '<line x1="' + x0 + '" y1="' + y + '" x2="' + x1 + '" y2="' + y + '" stroke="' + TM_INK_ + '" stroke-width="5"/>';
  b += '<line x1="' + x0 + '" y1="' + y + '" x2="' + Math.round(x0 + (x1 - x0) * k / d) + '" y2="' + y + '" stroke="' + hi + '" stroke-width="16" stroke-linecap="round"/>';
  for (var i = 0; i <= d; i++) { var x = Math.round(x0 + (x1 - x0) * i / d), big = (i === 0 || i === d);
    b += '<line x1="' + x + '" y1="' + (y - (big ? 26 : 16)) + '" x2="' + x + '" y2="' + (y + (big ? 26 : 16)) + '" stroke="' + TM_INK_ + '" stroke-width="5"/>'; }
  return b + tmTxt_(x0, y + 62, '0', 44, TM_INK_) + tmTxt_(x1, y + 62, '1', 44, TM_INK_);
}

function termById_(id) {
  for (var i = 0; i < TERMS_.length; i++) if (TERMS_[i].id === id) return TERMS_[i];
  return null;
}

/**
 * 今日の用語の束（純粋。tests/terms.test.cjs が叩く）。
 * cur: この単元の用語 id、seen: { id: { n: 出した回数, at: 最後に出した時刻 } }。
 * 返り値 [{ id, name, yomi, cur, n, figs: [svg...] }]。この単元の用語が先、既習が後。
 */
function termDeck_(cur, seen, grade, rand) {
  cur = (cur || []).filter(function (id) { return !!termById_(id); });
  seen = seen || {};
  var hi = GRADE_ACCENT_[grade] || GRADE_ACCENT_[3];
  var first = TERMS_.length;
  cur.forEach(function (id) { first = Math.min(first, TERMS_.indexOf(termById_(id))); });
  if (!cur.length) {   // 用語を宣言していない単元：下の学年の用語だけを既習とする
    first = 0;
    while (first < TERMS_.length && TERMS_[first].grade < grade) first++;
  }
  var past = TERMS_.slice(0, first).filter(function (x) { return cur.indexOf(x.id) < 0 && x.grade <= grade; })
    .sort(function (a, z) { return ((seen[a.id] || {}).at || 0) - ((seen[z.id] || {}).at || 0); })
    .slice(0, TERM_PAST_N_);
  function out(x, isCur) {
    // fig は SVG の文字列か、図ごとに答えが変わる用語なら { svg, name, yomi }（names に図と同じ順で入れる）
    var figs = [], names = [], vary = false;
    for (var i = 0; i < TERM_FIGS_; i++) {
      var f = x.fig(rand, hi, i);
      if (typeof f === 'string') { figs.push(f); names.push(null); }
      else { figs.push(f.svg); names.push({ name: f.name, yomi: f.yomi }); vary = true; }
    }
    var n = (seen[x.id] || {}).n || 0;
    var o = { id: x.id, name: x.name, yomi: x.yomi, cur: isCur, n: n, figs: figs };
    if (vary) o.names = names;
    return o;
  }
  return cur.map(function (id) { return out(termById_(id), true); })
    .concat(past.map(function (x) { return out(x, false); }));
}

function termSeen_() {
  try { return JSON.parse(PropertiesService.getScriptProperties().getProperty(TERM_KEY_) || '{}') || {}; }
  catch (e) { return {}; }
}

/** 教師画面：今日の用語の束 */
function getTermDeck() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var seed = Math.floor(Math.random() * 1e9);
  return { deck: termDeck_(UNIT.terms || [], termSeen_(), UNIT.grade, rng_(seed)), declared: (UNIT.terms || []).length };
}

/**
 * 教師画面：単元が持つ「映す図」（UNIT.showcase）。分数なら、任意の分数を長さ（テープ）とかさ（ます）で映す。
 * 共通画面は中身を知らない：選ぶ軸（pick）と見せ方（views）と、組み合わせごとの図（items）を受け取って並べるだけ。
 * 図は単元が描く。学年の色は Core が渡す。宣言が無い単元は null（画面に区画を出さない）
 */
function getShowcase() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  if (!UNIT.showcase || typeof UNIT.showcase.items !== 'function') return null;
  var sc = UNIT.showcase;
  return { title: sc.title || '', lead: sc.lead || '', pick: sc.pick || [], views: sc.views || [],
           items: sc.items(GRADE_ACCENT_[UNIT.grade] || GRADE_ACCENT_[3]) };
}

/** 教師画面：最後まで映し終えた用語を記録する（既習の用語の出す順に使う） */
function termDone(ids) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(5000)) return { ok: false };
  try {
    var seen = termSeen_(), now = Date.now();
    (ids || []).forEach(function (id) {
      if (!termById_(String(id))) return;
      var o = seen[id] || (seen[id] = { n: 0, at: 0 });
      o.n++; o.at = now;
    });
    PropertiesService.getScriptProperties().setProperty(TERM_KEY_, JSON.stringify(seen));
    return { ok: true };
  } finally { lock.releaseLock(); }
}

/* ============================================================
 *  Unit.gs の契約検査
 *
 *  新しい単元を増やしたとき、宣言の漏れや形のずれをここが拾う。
 *  setup() の末尾と、教師画面の読み込み（getConfigForUI）で呼ばれる。
 *  検査は宣言と gen の実働の両方を見る。宣言だけ合っていても、
 *  実際に gen が返す形がずれていれば画面は壊れるため。
 * ============================================================ */

/* ============================================================
 *  学年の色（全単元共通の配色の正本）
 *
 *  学年ごとに「進みの色」を1色持つ（タイマーの帯・せいかい数・いま打つ欄）。
 *  どの学年も背景 #101728 の黒で、まちがい・注意は共通の赤 #FF1A30 を使う。
 *  7色は check-palette.mjs で、背景・白文字・赤と見分けられることを実測して決めた。
 *
 *  単元がもう1色使いたいとき（units の単位色、slotColor）は、別の学年の色を使う。
 *  ただし自分の学年の色と色覚タイプによって同じに見える組があるので、
 *  使ってよい色は GRADE_EXTRA_ に限る（validateUnit_ が検査する）。
 * ============================================================ */
var GRADE_ACCENT_ = { 1: '#F1B1E4', 2: '#49B9DF', 3: '#35D0A5', 4: '#8A6CE5', 5: '#D4D454', 6: '#E4B195' };
var ALERT_COLOR_ = '#FF1A30';
/**
 * 学年ごとに、もう1色として使ってよい別学年の色。
 * 自分の学年の色と、一般・1型・2型・3型のどれでも色差18以上、
 * または明るさの比1.25以上（その場合は文字や形が別であること）の組だけを残した。
 * 例：3年はからし（1型で色差16）・そら（3型で4）・あんず（1型で4）が落ちる。
 */
var GRADE_EXTRA_ = {
  1: ['#49B9DF', '#35D0A5', '#8A6CE5'],
  2: ['#F1B1E4', '#8A6CE5', '#D4D454', '#E4B195'],
  3: ['#F1B1E4', '#8A6CE5'],
  4: ['#F1B1E4', '#49B9DF', '#35D0A5', '#D4D454', '#E4B195'],
  5: ['#49B9DF', '#8A6CE5'],
  6: ['#49B9DF', '#8A6CE5']
};
function gradeAccent_() { return UNIT.category === 'special' && UNIT.grade === null ? '#85ADFF' : (GRADE_ACCENT_[UNIT.grade] || GRADE_ACCENT_[3]); }

/**
 * 「？」（問われている位置を示す印）の色。
 * 赤はまちがい・注意に予約するので使わない。進みの色と混ざらないよう
 * GRADE_EXTRA_ の先頭から取る（各学年とも進みの色・赤・背景と見分けられる組だけを残してある）。
 */
function questionColor_() {
  var ex = GRADE_EXTRA_[UNIT.grade] || [];
  return ex[0] || '#FFFFFF';
}

/**
 * 背景の床（成長する図形）の第二の色。第一の色は学年の色。
 * 第二の色はサイト（単元）ごとに変え、どのサイトの床かが色で分かるようにする。
 * 単元が UNIT.floorColor で FLOOR_GEMS_ の中から1色を宣言する（validateUnit_ が検査する）。
 * 割り当ての台帳は design リポジトリの growing-figures/COLORS.md が正本。
 *
 * 床の色は薄く塗る背景で、意味を伝える色（進み・まちがい・？の印）ではない。
 * そのため GRADE_EXTRA_（見分けの検査を通した組）には縛らず、宝石の名の8色から選ぶ。
 * 学年の色と同じ色だけは禁止（2つの層が見分けられなくなる）。
 */
/** 床の図形として選べる生成器（common/index.html に写した generators.js の id） */
var FLOOR_PATTERNS_ = ['penrose','octagon','heptagon','dodecagon','sunflower','whirl','flower','mandala','decagon','petals','tape','clockstar','pascal','chair','fibgrid','farey','padovan','decimal','scaleswirl','scalefib','circlesphere','carry','borrow','factor720','kake1','kake2'];

var FLOOR_GEMS_ = {
  amethyst:   '#8A6CE5',   // すみれ
  sapphire:   '#3D6FD6',   // 青
  topaz:      '#E0A43A',   // こはく
  peridot:    '#8DC63F',   // 若葉
  aquamarine: '#49B9DF',   // 空
  rose:       '#E27DB0',   // 桃
  garnet:     '#B5476B',   // えんじ
  citrine:    '#D4C04A'    // からし
};
function floorColor_() {
  var c = String(UNIT.floorColor || '');
  if (FLOOR_GEMS_[c]) return FLOOR_GEMS_[c];
  var ex = GRADE_EXTRA_[UNIT.grade] || [];
  return ex[1] || ex[0] || FLOOR_GEMS_.amethyst;
}

/**
 * UNIT が共通エンジンの契約に合っているかを調べる。
 * 問題点の文字列の配列を返す（空なら合格）。
 * エディタからは checkUnit() で手動確認できる。
 */
function validateUnit_() {
  var probs = [];
  if (typeof UNIT !== 'object' || !UNIT) {
    return ['UNIT が定義されていません（Unit.gs が読み込まれていない）'];
  }
  if (!UNIT.id) probs.push('UNIT.id がありません');
  if (!UNIT.title) probs.push('UNIT.title がありません');
  if (!UNIT.teacherTitle) probs.push('UNIT.teacherTitle がありません');
  // 学年はプレビューのメニューとリポジトリの置き場（apps/grade<学年>/）の分類に使う
  if (!(UNIT.category === 'special' && UNIT.grade === null) && !(UNIT.grade >= 1 && UNIT.grade <= 6 && UNIT.grade % 1 === 0)) probs.push('UNIT.grade（1〜6、または category:special と grade:null）がありません');
  if (UNIT.answerOrder && UNIT.answerOrder !== 'unordered') probs.push('answerOrder が不正です');
  // 単元が足す色（単位の色・目立たせる欄の色）は、別学年の色のうち GRADE_EXTRA_ にあるものだけ
  var extraOk = GRADE_EXTRA_[UNIT.grade] || [];
  function checkColor(where, c) {
    if (!c) return;
    if (extraOk.indexOf(String(c).toUpperCase()) < 0) {
      probs.push(where + ' の色 ' + c + ' は ' + UNIT.grade + '年で使えません（使える色: ' + extraOk.join(' ') + '）');
    }
  }
  Object.keys(UNIT.units || {}).forEach(function (k) { checkColor('units.' + k, UNIT.units[k]); });
  Object.keys(UNIT.slotColor || {}).forEach(function (k) { checkColor('slotColor.' + k, UNIT.slotColor[k]); });
  if (typeof UNIT.gen !== 'function') probs.push('UNIT.gen がありません');
  if (UNIT.terms != null) {
    if (!Array.isArray(UNIT.terms)) probs.push('UNIT.terms は用語 id の配列にしてください');
    else UNIT.terms.forEach(function (id) { if (!termById_(id)) probs.push('UNIT.terms の ' + id + ' が用語の台帳（TERMS_）にありません'); });
  }
  if (UNIT.wrongLabel != null && typeof UNIT.wrongLabel !== 'function') probs.push('UNIT.wrongLabel は関数にしてください');

  // モードの宣言
  var modeIds = [];
  if (!Array.isArray(UNIT.modes) || !UNIT.modes.length) {
    probs.push('UNIT.modes が空です');
  } else {
    var seenMode = {};
    UNIT.modes.forEach(function (m) {
      if (m.id == null || !m.name) {
        probs.push('モードの宣言に id または name がありません');
        return;
      }
      if (seenMode[m.id]) probs.push('モード id ' + m.id + ' が重複しています');
      seenMode[m.id] = true;
      modeIds.push(m.id);
    });
  }

  // 解放条件の参照先とループ
  (UNIT.modes || []).forEach(function (m) {
    if (!m.needs) return;
    if (!(m.needs.mode > 0)) { probs.push('モード ' + m.id + ' の needs.mode がありません'); return; }
    if (modeIds.indexOf(m.needs.mode) < 0) probs.push('モード ' + m.id + ' の needs.mode=' + m.needs.mode + ' は存在しません');
    if (!(m.needs.tries > 0)) probs.push('モード ' + m.id + ' の needs.tries がありません');
  });
  // 別記録版（pair）の参照先。相方は pair を持たない実在のモード
  (UNIT.modes || []).forEach(function (m) {
    if (!m.pair) return;
    var b = null;
    UNIT.modes.forEach(function (x) { if (x.id === m.pair) b = x; });
    if (!b) probs.push('モード ' + m.id + ' の pair=' + m.pair + ' は存在しません');
    else if (b.pair) probs.push('モード ' + m.id + ' の pair 先 ' + m.pair + ' も pair を持っています');
    if (m.needs) probs.push('モード ' + m.id + ' は pair を持つので needs は相方に書いてください');
  });
  // 段階解放の閾値は、pair を持たない実在のモードに書く
  Object.keys(UNIT.nUnlock || {}).forEach(function (k) {
    var b = null;
    (UNIT.modes || []).forEach(function (x) { if (String(x.id) === String(k)) b = x; });
    if (!b) probs.push('UNIT.nUnlock のモード ' + k + ' は modes にありません');
    else if (b.pair) probs.push('UNIT.nUnlock のモード ' + k + ' は pair を持つので、相方に書いてください');
    else if (!(Number(UNIT.nUnlock[k]) > 0)) probs.push('UNIT.nUnlock のモード ' + k + ' の値は正の数にしてください');
  });
  // ループ検出（AがB、BがA を必要とする形だと永遠に開かない）
  modeIds.forEach(function (id) {
    var cur = id, hops = 0;
    while (cur && hops < 10) {
      var m = null;
      UNIT.modes.forEach(function (x) { if (x.id === cur) m = x; });
      if (!m || !m.needs) break;
      cur = m.needs.mode; hops++;
      if (cur === id) { probs.push('モード ' + id + ' の解放条件がループしています'); break; }
    }
  });

  if (!UNIT.types || !Object.keys(UNIT.types).length) probs.push('UNIT.types が空です');
  if (!UNIT.digitCap) probs.push('注意：UNIT.digitCap がありません（自動確定の桁数が決められません）');

  if (UNIT.floorColor !== undefined) {
    if (!FLOOR_GEMS_[UNIT.floorColor]) probs.push('UNIT.floorColor は ' + Object.keys(FLOOR_GEMS_).join('/') + ' のどれかにしてください');
    else if (FLOOR_GEMS_[UNIT.floorColor].toUpperCase() === String(gradeAccent_()).toUpperCase()) probs.push('UNIT.floorColor が学年の色と同じです（床の2つの層が見分けられません）');
  }
  if (UNIT.floorPattern !== undefined && FLOOR_PATTERNS_.indexOf(UNIT.floorPattern) < 0) {
    probs.push('UNIT.floorPattern は ' + FLOOR_PATTERNS_.join('/') + ' のどれかにしてください');
  }
  if (UNIT.floorPrior !== undefined) {
    Object.keys(UNIT.floorPrior).forEach(function (m) {
      if (!(Number(UNIT.floorPrior[m]) > 0)) probs.push('UNIT.floorPrior のモード ' + m + ' は正の数（1分あたりの正答）にしてください');
    });
  }

  // 育ちの倍率の既定：単元のモードの id に、0.5〜3 の数
  if (UNIT.growWeights !== undefined) {
    var gmIds = modeIds_().map(String);
    Object.keys(UNIT.growWeights).forEach(function (m) {
      var w = Number(UNIT.growWeights[m]);
      if (gmIds.indexOf(String(m)) < 0) probs.push('UNIT.growWeights のモード ' + m + ' は modes にありません');
      else if (!(w >= GROW_W_MIN_ && w <= GROW_W_MAX_)) probs.push('UNIT.growWeights のモード ' + m + ' は ' + GROW_W_MIN_ + '〜' + GROW_W_MAX_ + ' の数にしてください');
    });
  }

  // 設定キーは defaults に宣言があること（無いと config_() が拾えず保存も効かない）
  (UNIT.settings || []).forEach(function (s) {
    if (!s.key) { probs.push('UNIT.settings に key の無い項目があります'); return; }
    if (BASE_DEFAULTS[s.key] !== undefined) probs.push('UNIT.settings のキー ' + s.key + ' は共通の設定名と重なっています');
    if ((UNIT.defaults || {})[s.key] === undefined) probs.push('UNIT.settings のキー ' + s.key + ' が UNIT.defaults にありません');
    if (s.type !== undefined && s.type !== 'text' && s.type !== 'number' && s.type !== 'onoff') probs.push('UNIT.settings のキー ' + s.key + ' の type は text/number/onoff のどれかにしてください');
    if (s.type === 'onoff' && [0, 1].indexOf(Number((UNIT.defaults || {})[s.key])) < 0) probs.push('UNIT.settings のキー ' + s.key + ' は onoff なので、既定値は 0 か 1 にしてください');
    if (s.type !== 'text' && s.type !== 'onoff' && (s.min == null || s.max == null)) probs.push('注意：UNIT.settings のキー ' + s.key + ' に min/max がありません');
  });

  // gen の実働検査。モードごとに固定シードで引いて、返す形を見る
  // 同じ指摘を60回分並べないよう、重複は1件にまとめる
  var seenTypes = {}, said = {};
  function say(msg) { if (!said[msg]) { said[msg] = true; probs.push(msg); } }
  function warn(msg) { say('注意：' + msg); }
  if (typeof UNIT.gen === 'function') {
    modeIds.forEach(function (mid) {
      var rand = rng_(20260903 + Number(mid));
      for (var i = 0; i < 60; i++) {
        var it;
        try { it = UNIT.gen(rand, Number(mid)); }
        catch (e) { say('gen(モード' + mid + ') が例外: ' + e.message); break; }
        if (!it || typeof it !== 'object') { say('gen(モード' + mid + ') が問題を返しませんでした'); break; }
        if (!it.t || !UNIT.types[it.t]) say('gen(モード' + mid + ') の型 ' + it.t + ' が UNIT.types にありません');
        else seenTypes[it.t] = true;
        if (typeof it.tag !== 'string' || !it.tag) say('gen(モード' + mid + ') の tag が文字列ではありません');
        // ',' は log の miss_items / wrong_items の区切り。含むと mistakes シートと誤り数の集計で1件が割れる
        else if (/[|\n",]/.test(it.tag)) say('gen(モード' + mid + ') の tag に | ・,・改行・" が含まれています: ' + it.tag);
        // q が空でも、まきじゃく・はかり・図で問う型は正しい
        if (!Array.isArray(it.q)) say('gen(モード' + mid + ') の q が配列ではありません');
        else if (!it.q.length && !it.ruler && !it.dial && !it.fig) say('gen(モード' + mid + ') の q が空です（図や道具での出題なら正しい）');
        else if (it.q.some(function (x) { return x === undefined || (typeof x === 'number' && isNaN(x)); })) say('gen(モード' + mid + ') の q に undefined/NaN があります');
        if (!Array.isArray(it.f) || !it.f.length) say('gen(モード' + mid + ') の f が空です');
        else {
          var seenF = {};
          it.f.forEach(function (f) {
            if (seenF[f]) say('gen(モード' + mid + ') の f に重複があります');
            seenF[f] = true;
            var a = it.ans ? it.ans[f] : undefined;
            if (a === undefined || a === null || isNaN(Number(a))) say('gen(モード' + mid + ') の ans[' + f + '] が数値ではありません');
            else {
              var dc = (UNIT.digitCap || {})[it.t] || (UNIT.digitCap || {})[mid];
              // 欄の宣言が無いと答えの桁数がそのまま確定タイミングになる（桁数がヒントとして漏れる）
              if (!dc) warn('digitCap に型 ' + it.t + '（またはモード ' + mid + '）の宣言がありません');
              else if (dc[f] === undefined) warn('digitCap の型 ' + it.t + ' に欄 ' + f + ' の宣言がありません（答えの桁数で確定されます）');
              else if (dc[f] < String(a).length) say('digitCap の ' + f + ' = ' + dc[f] + ' が答え ' + a + ' の桁数より小さいです（モード' + mid + '、型 ' + it.t + '）');
            }
            // byTotal の単位は scale の換算率が無いと合計が合わない
            if (UNIT.byTotal && UNIT.byTotal(it)) {
              var k = (UNIT.scale || {})[f];
              if (!k) say('UNIT.scale に欄 ' + f + ' の換算率がありません（byTotal の判定に必要）');
            }
          });
        }
        // 採点の合計判定は、児童側（index.html の isRight）が ruler/dial の有無、
        // サーバー側（match_）が UNIT.byTotal で切り替える。両者がずれると
        // 正しく答えた児童が「まちがい」になるので、一致をここで検査する
        var wantsTotal = UNIT.byTotal ? !!UNIT.byTotal(it) : false;
        if (wantsTotal !== !!(it.ruler || it.dial)) say('gen(モード' + mid + ') の型 ' + it.t + ': byTotal=' + wantsTotal + ' ですが ruler/dial 出題が ' + !!(it.ruler || it.dial) + ' です（児童側は ruler/dial で合計判定するため正答が誤採点になります）');
        if (it.rows !== undefined) {
          var us = String(it.rows).split('').filter(function (c) { return c === '_'; }).length;
          if (us !== (it.f || []).length) say('gen(モード' + mid + ') の rows の空欄数 ' + us + ' が f の数 ' + (it.f || []).length + ' と合いません');
        }
        if (it.veil !== undefined && it.veil !== null) {
          if (!(it.veil > 0) || it.veil > (it.f || []).length) say('gen(モード' + mid + ') の veil ' + it.veil + ' が f の範囲外です');
        }
        if (it.fig !== undefined && it.fig !== null) {
          var fs = String(it.fig);
          if (fs.indexOf('<svg') !== 0 || fs.slice(-6) !== '</svg>') say('gen(モード' + mid + ') の fig が <svg>...</svg> ではありません');
          if (fs.length > 4000) say('gen(モード' + mid + ') の fig が大きすぎます（' + fs.length + '字）');
          if (/NaN|undefined/.test(fs)) say('gen(モード' + mid + ') の fig に NaN/undefined が含まれています');
        }
      }
    });
    // 宣言した型が1つも出ないと、練習の選択肢に現れても実際には出ない
    Object.keys(UNIT.types || {}).forEach(function (t) {
      if (!seenTypes[t]) warn('型 ' + t + ' は全モードで出題されませんでした（宣言だけ残っている可能性）');
    });
    // 同じシードで同じ並びが出ること（児童が「同じ問題が出る」と迷わないため）
    var r1 = rng_(7), r2 = rng_(7);
    try {
      var tags1 = [], tags2 = [];
      for (var j = 0; j < 50; j++) { tags1.push(UNIT.gen(r1, Number(modeIds[0])).tag); }
      for (var k2 = 0; k2 < 50; k2++) { tags2.push(UNIT.gen(r2, Number(modeIds[0])).tag); }
      if (JSON.stringify(tags1) !== JSON.stringify(tags2)) probs.push('gen がシードに対して決定的ではありません');
    } catch (e2) { /* gen の例外は上で拾う */ }
  }
  return probs;
}

/** 検査結果をキャッシュする（教師画面の読み込みで毎回 gen 60回×モード数を回さないため） */
function unitCheck_() {
  var hit = cache_().get('unitcheck');
  if (hit) return JSON.parse(hit);
  var probs;
  try { probs = validateUnit_(); } catch (e) { probs = ['単元の検査中に失敗: ' + e.message]; }
  cache_().put('unitcheck', JSON.stringify(probs), TTL.roster);
  return probs;
}

/** エディタから手動で走らせる確認口。問題があれば文字列で列挙して返す */
function checkUnit() {
  var probs = validateUnit_();
  return probs.length ? ('Unit.gs の確認:\n- ' + probs.join('\n- ')) : 'Unit.gs: 問題ありません';
}

/* ============================================================
 *  自動セットアップ（手動実行は不要）
 * ============================================================ */

/**
 * 準備が要るのは設置直後と版を上げた直後だけ。通常はプロパティを1つ読んで終わる。
 *
 * 以前は「済んだ印」をスクリプトキャッシュに置いていた。キャッシュは消えるので、
 * 消えた直後に40人が同時に開くと、40の実行が同じシート操作を並行に走らせる。
 * ensureSheets_ は書き込みを含み、ensureSchema_ は30秒待つロックを取るので、
 * 実行は直列化したまま同時実行の枠（1ユーザーあたり30）を埋め、
 * その間に来た boot / startSession が実行できなくなる。
 * 「40人中1人だけ動いた」の主因はここ。
 *
 * 印は消えないプロパティに持ち、ロックは取れなければ待たずに諦める。
 * 準備は誰か1つの実行がやれば足りる。待つ側に回るくらいなら、
 * その実行はそのまま先へ進めたほうがよい（シートは既にあることがほとんど）。
 */
var READY_KEY = 'ready_schema';

function ensureReady_() {
  // 速い順に見る。キャッシュは消えるので判断の正本ではないが、
  // 消えていない間はプロパティの読み取り（毎回100ms前後かかることがある）を省ける
  if (cache_().get('ready') === String(SCHEMA_VERSION)) return;

  var props = props_();
  if (props.getProperty(READY_KEY) === String(SCHEMA_VERSION)) {
    cache_().put('ready', String(SCHEMA_VERSION), 3600);
    return;
  }

  var lock = LockService.getScriptLock();
  if (!lock.tryLock(0)) return;              // 誰かが準備中。待たない
  try {
    if (props.getProperty(READY_KEY) === String(SCHEMA_VERSION)) return;
    ensureSheets_();
    ensureSchema_();
    ensureTriggers_();
    signKey_();                              // 署名の鍵はロックの中で1回だけ作る（同時に作ると鍵が割れる）
    props.setProperty(READY_KEY, String(SCHEMA_VERSION));
    cache_().put('ready', String(SCHEMA_VERSION), 3600);
  } catch (e) {
    console.error('ensureReady_ 失敗: ' + e.message);   // 印を立てない＝次回再挑戦
  } finally {
    try { lock.releaseLock(); } catch (e2) {}
  }
}

/**
 * スキーマの自動移行。手動実行は不要。
 * 呼ぶのは ensureReady_ だけで、そこで排他ロックを取っている。
 */
function ensureSchema_() {
  var props = props_();
  if (Number(props.getProperty('schema_version')) >= SCHEMA_VERSION) return;
  migrateSummaryV2_();
  migrateModeNameAndWrong_();
  props.setProperty('schema_version', String(SCHEMA_VERSION));
}

/** v1 (kind / best_count なし) から v2 へ。既存データは本番・更新1回として扱う */
function migrateSummaryV2_() {
  var sh = ss_().getSheetByName(SHEETS.SUMMARY);
  if (!sh || sh.getLastRow() === 0) return;
  var head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
  if (head.indexOf('kind') >= 0) return;                 // 既に v2

  sh.insertColumnAfter(3);
  sh.getRange(1, 4).setValue('kind').setFontWeight('bold');
  var n = sh.getLastRow() - 1;
  if (n > 0) sh.getRange(2, 4, n, 1).setValue('r');

  var last = sh.getLastColumn() + 1;
  sh.getRange(1, last).setValue('best_count').setFontWeight('bold');
  if (n > 0) sh.getRange(2, last, n, 1).setValue(1);      // 少なくとも1回は達成している
}

/**
 * log / summary / daily に「モード名」列を追加する。
 * 既存データの「モード名」は、その行の mode 番号から逆引きして埋める。
 * 各シートの見た目（タブ色・A1の注記）もここで整える。冪等。
 */
function migrateModeNameAndWrong_() {
  function insertModeName(sh, modeCol) {
    if (!sh || sh.getLastRow() === 0) return;
    var head = sh.getRange(1, 1, 1, Math.max(sh.getLastColumn(), 1)).getValues()[0];
    if (head.indexOf('モード名') >= 0) return;               // 済み
    sh.insertColumnAfter(modeCol);
    sh.getRange(1, modeCol + 1).setValue('モード名').setFontWeight('bold');
    var n = sh.getLastRow() - 1;
    if (n > 0) {
      var modes = sh.getRange(2, modeCol, n, 1).getValues();
      var names = modes.map(function (r) { return [modeName_(Number(r[0])) || '']; });
      sh.getRange(2, modeCol + 1, n, 1).setValues(names);
    }
  }

  insertModeName(ss_().getSheetByName(SHEETS.LOG), LOG_COL_.MODE + 1);   // mode 列（1始まり）の直後に入れる
  insertModeName(ss_().getSheetByName(SHEETS.SUMMARY), 2);
  insertModeName(ss_().getSheetByName(SHEETS.DAILY), 3);

  applyFriendlyStyling_();
}

/**
 * どのシートを見ればよいか一目で分かるよう、タブに色をつけ、
 * 直接編集しないほうがよいシートには A1 に注記を入れる。冪等。
 */
function applyFriendlyStyling_() {
  var ss = ss_();
  var technical = { config: '#B7B7B7', class_config: '#B7B7B7', roster: '#4A86E8',
                     log: '#B7B7B7', daily: '#B7B7B7',
                     coop: '#B7B7B7', coop_log: '#B7B7B7', coop_save: '#B7B7B7' };
  var friendly = { summary: '#93C47D', weak_child: '#93C47D', weak_class: '#93C47D' };

  Object.keys(technical).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) sh.setTabColor(technical[name]);
  });
  Object.keys(friendly).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) sh.setTabColor(friendly[name]);
  });

  var notes = {
    roster: 'ここに児童を登録します（email／学年／組／番号／氏名）。\n学年・組の表記はそろえてください（「2」に統一。「2組」などを混ぜない）。\n記録・分析（weak_child など）の対象になるのは、email と氏名の両方が入っている児童だけです。\n名簿にないアカウントも「おためし」として全モードを使えますが、記録は一切されません。',
    config: '各種設定です。通常は教師用ページ（?page=teacher）から変更してください。\n直接編集した場合、児童への反映は最大1分遅れます（教師用ページから保存すると即時）。',
    class_config: 'クラスごとに、どのモードを児童に見せるかの設定です。チェックの無いモードは表示されません。\n' +
                  'A列は roster の「学年」「組」から作る「学年-組」と1文字も違ってはいけません（例: 3-1）。\n' +
                  '通常は教師用ページ（?page=teacher）から操作してください。直接編集した場合、児童への反映は最大1分遅れます。',
    log: '1回のプレイ（1試行）を1行で記録した内部データです。直接は読まなくてよいシートです。\n個々の誤答を読みたいときは mistakes シートを、傾向を見たいときは weak_child / weak_class を見てください。',
    daily: '当日の学級内ランキングを計算するための内部データです。直接は見なくてよいシートです。',
    summary: '児童ごと・モードごと・制限時間ごとの累計成績とハイスコアです。kind列は r=本番／p=練習です。',
    coop: '協力モードのセッション履歴です（1開始＝1行）。教師用ページの「きょうりょく」から操作してください。',
    coop_log: '協力モードの提出記録（内部データ）です。直接は読まなくてよいシートです。',
    coop_save: '協力モードの保存データです（再生用のスナップショット）。教師用ページの「きょうりょく」から読み込みます。'
  };
  Object.keys(notes).forEach(function (name) {
    var sh = ss.getSheetByName(name);
    if (sh) sh.getRange('A1').setNote(notes[name]);
  });
}

function ensureSheets_() {
  var ss = ss_(), defs = {};
  defs[SHEETS.CONFIG] = ['key', 'value'];
  defs[SHEETS.ROSTER] = ['email', '学年', '組', '番号', '氏名'];
  defs[SHEETS.CLASS] = classHead_();
  defs[SHEETS.LOG] = LOG_HEAD_;
  defs[SHEETS.DAILY] = ['date', 'class', 'mode', 'モード名', 'limit_sec', 'email', 'best', 'ts'];
  defs[SHEETS.SUMMARY] = ['email', 'mode', 'モード名', 'limit_sec', 'kind',
                          'tries', 'total_correct', 'total_attempts', 'best', 'best_count'];
  defs[SHEETS.WCHILD] = [];
  defs[SHEETS.WCLASS] = [];
  defs[SHEETS.COOP] = ['id', 'class', 'pattern', 'seed', 'mode', 'gn', 'groups',
                       'names', 'nos', 'start', 'end', 'status', 'total', 'prior', 'origins', 'origin_pos', 'grow_w'];
  defs[SHEETS.COOPLOG] = ['session', 't', 'email', 'correct', 'mode'];
  defs[SHEETS.COOPSAVE] = ['save_id', 'name', 'saved', 'session', 'payload'];
  defs[SHEETS.USED] = ['token', 'ts'];

  // 旧形式の class_config（フラグ単位の allow_* 列）が残っていると、
  // 列がずれたまま読み込んで公開設定を誤読する。見出しごと作り直す。
  // モード単位に変えた時点で中身は読めないので、残しても意味がない。
  var made = false, reset = {};
  var cls = ss.getSheetByName(SHEETS.CLASS);
  if (cls && cls.getLastRow() > 0) {
    var h0 = cls.getRange(1, 1, 1, cls.getLastColumn()).getValues()[0].map(String);
    var hasMode = h0.some(function (x) { return x.indexOf('mode_') === 0; });
    // 作り直したら made を立てる。キャッシュに旧形式の読み取り結果が残ったままだと、
    // 消した直後の最大60秒、公開設定を古い列のまま返し続ける。
    if (!hasMode) {
      cls.clear();
      // clear() の直後に getLastRow() が0を返すとは限らない（保留中の変更が
      // 反映される保証が無い）。見出しを書くかどうかをそこに賭けると、
      // 見出しの無い class_config が残り、公開設定が全部オフのまま読まれる。
      // 消したことは自分で覚えておく。
      reset[SHEETS.CLASS] = true;
      made = true;
    }
  }

  for (var name in defs) {
    var sh = ss.getSheetByName(name);
    if (!sh) { sh = ss.insertSheet(name); made = true; }
    if (defs[name].length && (reset[name] || sh.getLastRow() === 0)) {
      sh.getRange(1, 1, 1, defs[name].length).setValues([defs[name]]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
  }
  // 書式の指定は書き込み。毎回やると、開いただけの実行が全部シートに書きに行く
  if (made) ss.getSheetByName(SHEETS.DAILY).getRange('A:A').setNumberFormat('@');

  var cf = ss.getSheetByName(SHEETS.CONFIG);
  if (cf.getLastRow() <= 1) {
    var def = defaults_(), rows = [];
    for (var k in def) rows.push([k, def[k]]);
    cf.getRange(2, 1, rows.length, 2).setValues(rows);
    made = true;
  }
  if (made) {
    cache_().remove('config'); cache_().remove('classcfg');
    applyFriendlyStyling_();
  }
  return made;
}

function ensureTriggers_() {
  if (typeof LB_PLATFORM_TRIGGERS !== 'undefined' && LB_PLATFORM_TRIGGERS) return;   // 学習BASE の読み込み係が置く
  // まとめたプロジェクトでは、全単元を回す *All を1つずつ置く（単元ごとには置かない）
  var want = isMulti_() ? { nightlyAggregateAll: 23, rolloverRosterAll: 2, resetDailyAll: 3 }
                        : { nightlyAggregate: 23, rolloverRoster: 2, resetDaily: 3 }, have = {};
  ScriptApp.getProjectTriggers().forEach(function (t) { have[t.getHandlerFunction()] = true; });
  for (var fn in want) {
    if (!have[fn]) ScriptApp.newTrigger(fn).timeBased().atHour(want[fn]).everyDays(1).create();
  }
}

/**
 * 単元の自己紹介を meta シートに書く。ハブの横断分析（apps/hub/Analysis.gs）がこれを読む。
 * ハブは別プロジェクトなので UNIT.types を直接は読めない。型の定義の正本は Unit.gs のままにし、
 * ハブへはデータとして渡す（依存の向きを保つ。docs/ANALYSIS_REQUIREMENTS.md「データの取り方」）。
 *
 * 書くのは setup と教師画面を開いたときだけ。児童の起動では書かない（「開いただけの実行で書き込まない」）。
 * 中身が同じなら書かない。
 */
var META_SHEET = 'meta';
function writeMeta_() {
  var rows = [
    ['unit_id', String(UNIT.id)],
    ['grade', Number(UNIT.grade) || 0],
    ['title', String(UNIT.teacherTitle || UNIT.title || UNIT.id)],
    ['engine_ver', ENGINE_VER],
    ['types', JSON.stringify(UNIT.types || {})],
    ['modes', JSON.stringify((UNIT.modes || []).map(function (m) { return { id: m.id, name: m.name }; }))]
  ];
  try {
    var ss = ss_(), sh = ss.getSheetByName(META_SHEET);
    if (sh && sh.getLastRow() === rows.length) {
      var cur = sh.getRange(1, 1, rows.length, 2).getValues();
      var same = cur.every(function (r, i) { return String(r[0]) === String(rows[i][0]) && String(r[1]) === String(rows[i][1]); });
      if (same) return false;
    }
    if (!sh) sh = ss.insertSheet(META_SHEET);
    sh.clear();
    sh.getRange(1, 1, rows.length, 2).setValues(rows);
    return true;
  } catch (e) {
    console.error('writeMeta_ 失敗: ' + e.message);
    return false;
  }
}

/** 承認のために最初に1度だけ実行する */
function setup() {
  if (isMulti_()) {
    ownerOnly_();
    var gp = PropertiesService.getScriptProperties();
    // スプレッドシートが未登録の単元は飛ばす（ここで作らない。児童か教師が初めて開いた時に作る）
    var cat = '';
    if (typeof LbCatalog !== 'undefined' && hubRoster_()) {
      try { cat = '技能の目録：' + (LbCatalog.publish(Base.hub(), tamathCatalog_()) ? 'ハブに書いた' : '変わりなし') + '\n\n'; }
      catch (eC) { cat = '技能の目録：× ' + eC.message + '\n\n'; }
    }
    var msg = cat + unitIds_().map(function (id) {
      if (!unitSheetId_(id)) return '【' + id + '】未登録のため飛ばした';
      useUnit_(id);
      try { return '【' + id + '】' + setupOne_(); } catch (e) { return '【' + id + '】× ' + e.message; }
    }).join('\n\n');
    console.log(msg);
    return msg;
  }
  return setupOne_();
}
function setupOne_() {
  props_().deleteProperty(READY_KEY);
  cache_().remove('ready');
  cache_().remove('unitcheck');
  ensureReady_();
  writeMeta_();
  return 'セットアップ完了（シート・トリガーを確認しました）\n' + checkUnit();
}

/* ============================================================
 *  3年生TAなど、学年まとめのタイムアタック（isReview: true の単元が使う共通仕組み）
 *
 *  - UNIT_DEFS から同学年の非review単元を自動検出する（新単元追加時に自動対応）
 *  - 既習の単元×モードは review_learned シートでクラスごとに管理（既定はすべて OFF）
 *  - 学習結果（得意不得意）と背景の床の総解答数は learning-base の facts_<年度> から算出
 *  - 1問ごとに元単元の宣言（units / digitCap / scale / glyph / slotColor / colDir / interaction / byTotal）を meta に同梱
 *  - むせいげん（記録しない練習）は、ほかの単元と同じく記録も成績もしない
 * ============================================================ */

/** 3年生TAの格子に出す単元名。Unit.gs の shortTitle（4文字まで）、無ければ題の頭4文字 */
function reviewShort_(u) {
  var t = String(u.shortTitle || String(u.title || u.id).replace(/\s*タイムアタック.*$/, ''));
  return t.slice(0, 4);
}

/** 同じ学年の非review単元のID一覧（special は除く） */
function reviewUnits_(grade) {
  var g = Number(grade);
  if (typeof UNIT_DEFS === 'undefined' || !g) return [];
  return Object.keys(UNIT_DEFS).filter(function (id) {
    var u = UNIT_DEFS[id];
    return u && !u.isReview && u.category !== 'special' && Number(u.grade) === g;
  }).sort();
}

/** 教師画面用：同学年の単元とモード一覧 */
function reviewCatalogModes_(grade) {
  return reviewUnits_(grade).map(function (id) {
    var u = UNIT_DEFS[id];
    return {
      unitId: id,
      title: String(u.title || id).replace(/\s*タイムアタック.*$/, ''),
      modes: (u.modes || []).filter(function (m) { return !m.pair; }).map(function (m) {
        return { id: Number(m.id), name: String(m.name || ''), desc: String(m.desc || '') };
      })
    };
  });
}

/** review_learned シートから全クラスの既習設定を読む。{ classKey: { 'unitId:modeId': true } } */
function learnedConfig_(fresh) {
  if (!fresh) {
    var hit = cache_().get('rv_learned');
    if (hit) return JSON.parse(hit);
  }
  var map = {};
  var sh = ss_().getSheetByName(SHEETS.LEARNED);
  if (sh && sh.getLastRow() > 1) {
    var v = sh.getDataRange().getValues();
    for (var i = 1; i < v.length; i++) {
      var ck = clsCell_(v[i][0]);
      if (!ck) continue;
      var obj = {};
      String(v[i][1] || '').split(',').forEach(function (part) {
        var s = part.trim();
        if (s && s.indexOf(':') > 0) obj[s] = true;
      });
      map[ck] = obj;
    }
  }
  cache_().put('rv_learned', JSON.stringify(map), TTL.config);
  return map;
}

/** そのクラスで既習ONにされた単元×モード。{ 'unitId:modeId': true } */
function learnedFor_(grade, cls) {
  var map = learnedConfig_(false);
  return map[grade + '-' + cls] || {};
}

/** 教師画面API：既習設定の一覧と同学年単元カタログを返す */
function listReviewLearned() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  if (!UNIT.isReview) return { ok: false, msg: '3年生TAではない単元です' };
  var over = learnedConfig_(true);
  var classes = listClassesCore_(classConfig_(true)).filter(function (c) { return Number(c.grade) === Number(UNIT.grade); }).map(function (c) {
    return { cls: c.cls, grade: c.grade, room: c.room, n: c.n, learned: over[c.cls] || {} };
  });
  return { ok: true, classes: classes, catalog: reviewCatalogModes_(UNIT.grade) };
}

/** 教師画面API：既習設定を保存して読み戻し照合する */
function saveReviewLearned(rows) {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  if (!UNIT.isReview) throw new Error('3年生TAではない単元です');
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try { return saveReviewLearnedCore_(rows || []); } finally { lock.releaseLock(); }
}
/** 送られた学級だけを書き換え、ほかの学級の設定は残す */
function saveReviewLearnedCore_(rows) {
  var all = learnedConfig_(true);
  rows.forEach(function (r) { all[String(r.cls)] = r.learned || {}; });
  var sh = ss_().getSheetByName(SHEETS.LEARNED) || ss_().insertSheet(SHEETS.LEARNED);
  sh.clear();
  var out = [['クラス', 'learned']];
  Object.keys(all).sort().forEach(function (ck) {
    var keys = Object.keys(all[ck]).filter(function (k) { return all[ck][k] && k.indexOf(':') > 0; }).sort();
    out.push([ck, keys.join(',')]);
  });
  sh.getRange(1, 1, out.length, 1).setNumberFormat('@');
  sh.getRange(1, 1, out.length, 2).setValues(out);
  sh.getRange(1, 1, 1, 2).setFontWeight('bold');
  sh.setFrozenRows(1);
  cache_().remove('rv_learned');

  var back = learnedConfig_(true);
  var bad = [];
  (rows || []).forEach(function (r) {
    var want = Object.keys(r.learned || {}).filter(function (k) { return r.learned[k] && k.indexOf(':') > 0; }).sort().join(',');
    var got = Object.keys(back[String(r.cls)] || {}).sort().join(',');
    if (want !== got) bad.push(String(r.cls));
  });
  if (bad.length) throw new Error('既習設定を保存できていません（' + bad.join('・') + '）');
  return { ok: true, msg: '既習設定を保存しました（' + rows.map(function (r) { return r.cls; }).join('・') + '）' };
}

/**
 * 児童の learning-base 集計（facts_<年度>）から、
 * - 全単元の解答数総和（totalAnswers）
 * - 同学年・既習単元の単元×型の成績・状態（units）
 * - 苦手スキル一覧（weakSkills）・未着手スキル一覧（upcomingSkills）
 * を算出して返す。学習BASE外では hasFacts: false で安全に返す。
 */
function reviewFactsFor_(c, mail, learned) {
  var grade = Number(c && c.grade) || Number(UNIT.grade) || 0;
  var units = reviewUnits_(grade);
  var learnedUnits = {};
  Object.keys(learned || {}).forEach(function (k) {
    var uid = k.split(':')[0];
    if (uid) learnedUnits[uid] = true;
  });

  var out = {
    hasFacts: false,
    totalAnswers: 0,
    totalOk: 0,
    units: [],
    weakSkills: [],
    upcomingSkills: []
  };

  var weeks = {};   // 'math/unit/type' -> [{ w, n, ok }]（週ごと）
  if (typeof Base !== 'undefined' && hubRoster_()) {
    try {
      var learner = ACT_.learner || (c ? Base.child(mail) : null);
      if (learner && learner.lid) {
        var fw = reviewWeeks_(learner.lid);
        weeks = fw.weeks;
        // 集計を最後に読み終えた時刻より後の回は、まだ集計に無い
        lbRecent_(learner.lid).forEach(function (r) {
          if (r.t <= fw.at) return;
          var w = LbFacts.weekOf(r.t);
          Object.keys(r.k).forEach(function (sk) { (weeks[sk] || (weeks[sk] = [])).push({ w: w, n: r.k[sk][0], ok: r.k[sk][1] }); });
        });
        Object.keys(weeks).forEach(function (sk) { weeks[sk].forEach(function (x) { out.totalAnswers += x.n; out.totalOk += x.ok; }); });
        out.hasFacts = true;
      }
    } catch (e) {
      console.error('reviewFactsFor_ 読込失敗: ' + (e && e.message || e));
    }
  }

  var agg = {};
  Object.keys(weeks).forEach(function (sk) { agg[sk] = reviewRecent_(weeks[sk]); });

  // 「これから」は全期間の問題数で、◎○△は直近の正答率で決める
  function statusOf_(all, n, ok) {
    if (all < 5 || !n) return 'upcoming';
    var acc = ok / n;
    if (n >= 10 && acc >= 0.9) return 'good';
    if (acc < 0.7) return 'weak';   // △：正答率70%未満
    return 'learning';
  }

  units.forEach(function (uid) {
    var u = UNIT_DEFS[uid];
    if (!u) return;
    var isLearned = !!learnedUnits[uid];
    var types = u.types || {};
    var uN = 0, uOk = 0, uAll = 0, uAllOk = 0, typeList = [];
    Object.keys(types).forEach(function (t) {
      var sk = 'math/' + uid + '/' + t;
      var a = agg[sk] || { n: 0, ok: 0, all: 0, allOk: 0 };
      uN += a.n; uOk += a.ok; uAll += a.all; uAllOk += a.allOk;
      var st = statusOf_(a.all, a.n, a.ok);
      typeList.push({
        t: t,
        label: String(types[t] || t),
        n: a.n,
        ok: a.ok,
        all: a.all,
        allOk: a.allOk,
        acc: a.n > 0 ? Math.round((a.ok / a.n) * 100) : null,
        status: st
      });
      if (isLearned) {
        if (st === 'weak') out.weakSkills.push(sk);
        else if (st === 'upcoming') out.upcomingSkills.push(sk);
      }
    });
    if (isLearned || uAll > 0) {
      out.units.push({
        id: uid,
        title: reviewShort_(u),
        learned: isLearned,
        n: uN,
        ok: uOk,
        fullTitle: String(u.title || '').replace(/\s*タイムアタック[！!]?\s*$/, ''),   // 開いた本に出す正式な名前
        all: uAll,   // 全期間の問題数（本の厚さ）
        allOk: uAllOk,   // 全期間の正解数（正解数の多い順）
        acc: uN > 0 ? Math.round((uOk / uN) * 100) : null,
        status: statusOf_(uAll, uN, uOk),
        types: typeList
      });
    }
  });

  return out;
}

/**
 * 直近の成績：新しい週から足していき、全期間の問題数の 25% に届いた所まで（ただし最低 20 問）。
 * 苦手だった時期の成績がいつまでも残らないようにする。週ごとの集計なので、境目の週は丸ごと入る。
 * rows: [{ w: 'YYYY-MM-DD', n, ok }] → { n, ok, all }（n・ok は直近、all は全期間の問題数）
 */
var RV_RECENT_SHARE_ = 0.25, RV_RECENT_MIN_ = 20;
function reviewRecent_(rows) {
  var all = 0, allOk = 0;
  rows.forEach(function (r) { all += r.n; allOk += r.ok; });
  var need = Math.max(Math.ceil(all * RV_RECENT_SHARE_), RV_RECENT_MIN_);
  var sorted = rows.slice().sort(function (a, b) { return a.w < b.w ? 1 : a.w > b.w ? -1 : 0; });
  var n = 0, ok = 0;
  for (var i = 0; i < sorted.length && n < need; i++) { n += sorted[i].n; ok += sorted[i].ok; }
  return { n: n, ok: ok, all: all, allOk: allOk };
}

/** セッション開始時（または練習1問生成時）の出題スナップショットを作る */
function buildReviewContext_(c, mail, mode) {
  var grade = Number(c && c.grade) || Number(UNIT.grade) || 0;
  var learned = learnedFor_(grade, c ? c.cls : '');
  var pairs = [];
  Object.keys(learned).sort().forEach(function (k) {
    if (!learned[k]) return;
    var p = k.split(':'), uid = p[0], mid = Number(p[1]);
    var u = typeof UNIT_DEFS !== 'undefined' && UNIT_DEFS[uid];
    if (!u || u.isReview || u.category === 'special' || Number(u.grade) !== grade) return;
    pairs.push([uid, mid]);
  });
  var weak = [], upcoming = [];
  if (Number(mode) === 2 && c) {
    var st = reviewFactsFor_(c, mail, learned);
    weak = st.weakSkills || [];
    upcoming = st.upcomingSkills || [];
  }
  return { grade: grade, pairs: pairs, weak: weak, upcoming: upcoming, guest: !c };
}

/** 元単元の出題オブジェクトに、1問ごとの描画・採点メタ情報を載せて包む */
function wrapReviewItem_(it, srcUnit, srcMode) {
  var origT = String(it.t || '');
  var byTotal = srcUnit.byTotal ? !!srcUnit.byTotal(it) : false;
  var copy = {};
  for (var k in it) copy[k] = it[k];
  copy.t = srcUnit.id + '__' + origT;
  copy.tag = srcUnit.id + ':' + origT + ':' + String(it.tag || '');
  copy.meta = {
    srcUnit: srcUnit.id,
    srcTitle: reviewShort_(srcUnit),
    srcMode: Number(srcMode),
    origT: origT,
    units: srcUnit.units || {},
    digitCap: srcUnit.digitCap || {},
    scale: srcUnit.scale || {},
    glyph: srcUnit.glyph || {},
    slotColor: srcUnit.slotColor || {},
    colDir: !!srcUnit.colDir,
    interaction: srcUnit.interaction || null,
    answerOrder: srcUnit.answerOrder || null,
    byTotal: byTotal
  };
  return copy;
}

/** スナップショットから1問生成する（完全ランダム / にがてランダム＋不足時補充） */
function reviewGenFromCtx_(rand, mode, rvCtx) {
  var pairs = (rvCtx && rvCtx.pairs) || [];
  if (!pairs.length && rvCtx && rvCtx.guest) {
    pairs = [];   // rvCtx の配列は書き換えない
    // おためし（名簿外。先生が自分のアカウントで開いた時など）は既習の設定が無いので、同学年の全単元・全モードから出す
    reviewUnits_(rvCtx.grade || UNIT.grade).forEach(function (uid) {
      (UNIT_DEFS[uid].modes || []).forEach(function (m) { pairs.push([uid, Number(m.id)]); });
    });
  }
  if (!pairs.length) return null;

  var pick = null;
  var wantType = null;

  if (Number(mode) === 2) {
    var targetPool = (rvCtx.weak && rvCtx.weak.length) ? rvCtx.weak : [];
    if (targetPool.length < 3 && rvCtx.upcoming && rvCtx.upcoming.length) {
      targetPool = targetPool.concat(rvCtx.upcoming);
    }
    if (targetPool.length) {
      var sk = targetPool[Math.floor(rand() * targetPool.length)];
      var parts = String(sk).split('/');
      if (parts.length === 3) {
        var uid = parts[1], wt = parts[2];
        var candPairs = pairs.filter(function (p) { return p[0] === uid; });
        if (candPairs.length) {
          pick = candPairs[Math.floor(rand() * candPairs.length)];
          wantType = wt;
        }
      }
    }
  }

  if (!pick) pick = pairs[Math.floor(rand() * pairs.length)];
  var srcUnit = UNIT_DEFS[pick[0]];
  var srcMode = Number(pick[1]);
  if (!srcUnit || typeof srcUnit.gen !== 'function') return null;

  var it = srcUnit.gen(rand, srcMode);
  if (wantType) {
    for (var i = 0; i < 60 && String(it.t || '') !== wantType; i++) {
      it = srcUnit.gen(rand, srcMode);
    }
  }
  return wrapReviewItem_(it, srcUnit, srcMode);
}

/** 完全ランダム（直前問題の除外を行わず予測不可能性を最大化）で n 問作る */
function reviewQueueFromCtx_(seed, mode, n, rvCtx) {
  var rand = rng_(seed), out = [];
  for (var i = 0; i < n; i++) {
    var it = reviewGenFromCtx_(rand, mode, rvCtx);
    if (it) out.push(it);
  }
  return out;
}

/**
 * 学習BASE の集計（facts_<年度>）から、その児童の 技能ごとの週の列。表は全児童ぶんで重いので、児童ごとに短く覚える。
 * 返す：{ at: 集計がどの時刻までの記録を含むか(ms), weeks: { 技能: [{ w, n, ok }] } }
 */
var RV_FACTS_TTL_ = 300;
function reviewWeeks_(lid) {
  var key = 'rvw_' + lid, hit = cache_().get(key);
  if (hit) return JSON.parse(hit);
  var out = { at: Number(PropertiesService.getScriptProperties().getProperty('LB_FACTS_AT')) || 0, weeks: {} };
  var sh = Base.hub().getSheetByName('facts_' + curSchoolYear_());
  if (sh && sh.getLastRow() > 1) {
    sh.getRange(2, 1, sh.getLastRow() - 1, 9).getValues().forEach(function (r) {
      if (String(r[1]) !== lid || String(r[5]) !== 'tamath' || !r[6]) return;
      var w = r[0] instanceof Date ? Utilities.formatDate(r[0], 'Asia/Tokyo', 'yyyy-MM-dd') : String(r[0]);
      (out.weeks[r[6]] || (out.weeks[r[6]] = [])).push({ w: w, n: Number(r[7]) || 0, ok: Number(r[8]) || 0 });
    });
  }
  try { cache_().put(key, JSON.stringify(out), RV_FACTS_TTL_); } catch (e) {}
  return out;
}

/** 教師画面API：児童の記録を今すぐ集計して、本だなに反映する。どこまで記録があるかも返す */
function refreshReviewFacts() {
  if (!isTeacher_(email_())) throw new Error('権限がありません');
  if (!UNIT.isReview) throw new Error('3年生TAではない単元です');
  if (typeof LbPlatform === 'undefined' || typeof LbPlatform.refreshFacts !== 'function') return { ok: false, msg: '学習BASE の中でだけ使えます' };
  var unit = UNIT.id, r = LbPlatform.refreshFacts();
  useUnit_(unit);   // 集計は全単元を回るので、元の単元に戻す
  if (r.busy) return { ok: false, msg: 'いま集計しています。数分たってから、もう一度押してください' };
  var grade = Number(UNIT.grade), inGrade = {}, kids = {};
  Base.roster().forEach(function (x) { if (x.lid && x.name && Number(x.grade) === grade) inGrade[x.lid] = true; });
  var f = LbFacts.read(Base.hub(), curSchoolYear_());
  Object.keys(f).forEach(function (k) { if (f[k].app === 'tamath' && inGrade[f[k].lid]) kids[f[k].lid] = true; });
  Object.keys(kids).forEach(function (lid) { cache_().remove('rvw_' + lid); });
  var n = Object.keys(kids).length, all = Object.keys(inGrade).length;
  var msg = r.errs.length ? '集計できませんでした：' + r.errs.join(' / ')
    : (n ? grade + '年 ' + all + '人のうち ' + n + '人の記録を、本だなに反映しました' : grade + '年 ' + all + '人の本番の記録は、学習BASE にまだ1件もありません（調べた単元 ' + r.sources +
        (r.past ? '・取り込もうとした過去の記録 ' + r.past.rows + ' 回・うち名簿に無い人 ' + r.past.noRoster + '・型の記録が無い ' + r.past.noType + '・前の年度 ' + r.past.oldYear : '') + '）') +
      (r.more ? '。まだ続きがあります。もう一度押してください' : '');
  return { ok: !r.errs.length, msg: msg, kids: n, all: all, read: r.read, sources: r.sources, more: r.more };
}

/** むせいげんの出題範囲。児童×モードでキャッシュする */
function reviewPracticeCtx_(c, mail, mode) {
  var key = 'rvpc_' + mail + '_' + mode;
  var hit = cache_().get(key);
  if (hit) return JSON.parse(hit);
  var ctx = buildReviewContext_(c, mail, mode);
  cache_().put(key, JSON.stringify(ctx), RV_FACTS_TTL_);
  return ctx;
}


// --- gas/AllUnits.gs ---
// AllUnits.gs — 全単元の Unit.gs をつないだもの（tools/bundle/build.cjs が作る。直接直さない）
// 単元: bai, bignum, bunsu, circle, decimal, divmod, factor, hiku, kakehissan, kuku, length, operation-choice, review3, tasu, volume, weight

// ===== apps/grade3/bai/Unit.gs =====
/**
 * Unit.gs — 何倍でしょう（3年：倍の第1〜第3用法、a×b×c）
 *
 * モードは前提スキルの依存順。型の混在は最後の「ぜんぶ」だけ。
 *
 *   ① もとにする大きさ  「赤は 青の 4倍」→ もとにする大きさは どちら？（タップ）
 *   ② ずに かく         文と図（テープ図／関係図）→ 図の ア に入る数は？
 *   ③ しきを えらぶ      文 → ① 24×4 ② 24÷4 ③ 24＋4 から選ぶ（計算はさせない）
 *   ④ なんばい けいさん  第1・第2・第3用法を 1:1:1
 *   ⑤ ばいの ばい        2倍の3倍は何倍？／3つの数のかけ算の場面
 *   ⑥ ぜんぶ            ①〜⑤をまぜる
 *
 * 【語順は①から混ぜる】数が出てくる順と計算の順がそろう文だけで練習すると、
 * 「出てきた順に式を立てる」方略でも正解できてしまい、その誤り（N2）を練習が強める。
 * 各型の半分は、数の出てくる順が計算の順と逆になる文にする。tag の o/r がその区別
 * （o＝そろう、r＝逆）。同じ児童の o と r の正答率の差が、N2 の手がかりになる。
 *
 * 【③は選ぶだけ】演算を決める力と計算の速さを分けて測る。計算の速さは九九・わり算の
 * タイムアタックで測れる。誤りの選択肢は「倍ならかける」（N1）と「倍を差とみる」（N3）。
 *
 * 【④⑤は Enter で確定】第1・第3用法の答えは1桁、第2用法は2桁になる。1桁で自動確定
 * すると、かけてしまった児童（N1）の2桁目が切られ、誤答の値が記録に残らない。
 * 「何倍」は九九の範囲なので全問2桁にもそろえられない。digitCap は2で宣言し、
 * 1桁の答えは Enter で確定する（正しい答えは打った時点で通る）。
 *
 * 【②はテープ図と関係図を半々】同じ場面を両方の図で出し、tag に図の種類を残す。
 * 片方の図だけで誤る児童は、倍の概念ではなく図の読み方（N6）でつまずいている。
 *
 * 文は図（fig）の中に書く。式の欄の大きな字で文を出すと、2行に折り返して図と欄が押し出される。
 */

var BA_INK = '#FFFFFF';
var BA_SUB = '#C9D1E8';
var BA_LINE = '#8C93AC';
var BA_MARK = ['①', '②', '③'];
var BA_NAMES = [['赤', '青'], ['白', '黄'], ['ながい', 'みじかい']];

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['bai'] = {
  id: 'bai',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '何倍でしょう タイムアタック！',
  shortTitle: '何倍',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '何倍でしょう 設定・分析',

  units: { cm: '', '倍': '' },

  modes: [
    { id: 1, name: 'もとにする大きさ', desc: '赤は 青の 4倍 → もとにする大きさは？（タップ）' },
    { id: 2, name: 'ずに かく', desc: 'テープ図・関係図の ア に入る数', needs: { mode: 1, tries: 3 },
      help: 'Enter で こたえあわせ' },
    { id: 3, name: 'しきを えらぶ', desc: '24×4 ／ 24÷4 ／ 24＋4 から選ぶ', needs: { mode: 2, tries: 3 } },
    { id: 4, name: 'なんばい けいさん', desc: '第1・第2・第3用法', needs: { mode: 3, tries: 3 },
      help: 'Enter で こたえあわせ' },
    { id: 5, name: 'ばいの ばい', desc: '2倍の3倍は？／a×b×c の場面', needs: { mode: 4, tries: 3 },
      help: 'Enter で こたえあわせ' },
    { id: 6, name: 'ぜんぶ', desc: '①〜⑤をまぜて出す', needs: { mode: 5, tries: 3 },
      help: 'Enter で こたえあわせ' }
  ],

  types: {
    A: 'もとにする大きさ',
    D: 'ず テープ', E: 'ず 関係図',
    S: 'しき えらび',
    F: '何倍（第1）', G: 'くらべる量（第2）', H: 'もとにする量（第3）',
    I: '倍の倍', J: 'a×b×c'
  },

  digitCap: {
    A: { '': 1 }, S: { '': 1 },
    D: { cm: 2, '倍': 2 }, E: { cm: 2, '倍': 2 },
    F: { '倍': 2 }, G: { cm: 2 }, H: { cm: 2 },
    I: { '倍': 2 }, J: { cm: 2 }
  },

  tips: 'tag の o は「数の出てくる順＝計算の順」の文、r は逆順の文。' +
        'r だけで誤る児童は、出てきた順に式を立てている可能性がある。' +
        '第3用法（H）の誤答が正答×倍×倍（くらべる量×倍）なら「倍ならかける」、' +
        '倍の倍（I）の誤答が2つの倍の和なら、倍を足している。' +
        'しき えらび（S）の誤りは、tag の並び（例 S:mul-div-add）と答えた番号で読む。',

  gen: function (rand, mode) {
    switch (mode) {
      case 1: return baBase_(rand);
      case 2: return baDiagram_(rand);
      case 3: return baPick_(rand);
      case 4: return baCalc_(rand);
      case 5: return baTwice_(rand);
      case 6: return UNIT_DEFS['bai'].gen(rand, ri_(rand, 1, 5));   // 全単元をまとめた時も自分の gen を呼ぶ
    }
    throw new Error('mode ' + mode);
  }
};

/* ============================================================
 *  場面（数と文）
 * ============================================================ */

/**
 * 1つの場面：くらべる量 c ＝ もとにする量 m × 倍 k。
 * m・k は 2〜9（c は九九の範囲）。u は 1〜3（第1〜第3用法＝何を問うか）、
 * ord は 'o'（数の出てくる順＝計算の順）か 'r'（逆順）。
 */
function baScene_(rand, u) {
  var nm = pick_(rand, BA_NAMES), m = ri_(rand, 2, 9), k = ri_(rand, 2, 9);
  return { big: nm[0], small: nm[1], m: m, k: k, c: m * k, u: u, ord: rand() < 0.5 ? 'o' : 'r' };
}

/**
 * 場面を文にする（行の配列）。関係の文は常に「<くらべる>は <もと>の k倍」。
 * 「の」の前がもとにする量、という読み方だけで判定できるようにする。
 *
 *   第1用法（何倍）  そろう: c → m（c÷m）   逆: m → c
 *   第2用法（くらべる量）かけ算なので順は答えに影響しない。関係の文を先か後かで分ける
 *   第3用法（もとにする量）そろう: c → k（c÷k） 逆: k → c
 */
function baText_(s) {
  var B = s.big, S = s.small, rel = B + 'は ' + S + 'の ' + s.k + '倍です。';
  var cLine = B + 'は ' + s.c + 'cmです。', mLine = S + 'は ' + s.m + 'cmです。';
  if (s.u === 1) {
    return s.ord === 'o' ? [cLine, mLine, B + 'は ' + S + 'の 何倍？']
                         : [mLine, cLine, B + 'は ' + S + 'の 何倍？'];
  }
  if (s.u === 2) {
    return s.ord === 'o' ? [mLine, rel, B + 'は 何cm？'] : [rel, mLine, B + 'は 何cm？'];
  }
  return s.ord === 'o' ? [cLine, rel, S + 'は 何cm？'] : [rel, cLine, S + 'は 何cm？'];
}

function baTag_(s) {
  return 'u' + s.u + s.ord + ' m' + s.m + ' k' + s.k;
}

/* ============================================================
 *  図（SVG 文字列）
 * ============================================================ */

function baR_(x) { return Math.round(x); }

function baShuffle_(rand, arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rand() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

function baSvg_(w, h, body) {
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" xmlns="http://www.w3.org/2000/svg" ' +
         'font-family="sans-serif" font-weight="800">' + body + '</svg>';
}
function baText1_(x, y, s, size, fill, anchor, cls) {
  return '<text' + (cls ? ' class="' + cls + '"' : '') + ' x="' + baR_(x) + '" y="' + baR_(y) + '" font-size="' + (size || 44) +
         '" fill="' + (fill || BA_INK) + '" text-anchor="' + (anchor || 'start') +
         '" dominant-baseline="middle">' + s + '</text>';
}
/** 文の行を上から並べる。返り値は次に描ける y */
function baLines_(lines, y0) {
  var body = '', y = y0;
  lines.forEach(function (ln) { body += baText1_(40, y, ln, 44); y += 62; });
  return { svg: body, y: y };
}
function baRect_(x, y, w, h, fill) {
  return '<rect x="' + baR_(x) + '" y="' + baR_(y) + '" width="' + baR_(w) + '" height="' + baR_(h) +
         '" fill="' + (fill || 'none') + '" stroke="' + BA_LINE + '" stroke-width="4"/>';
}
function baLine_(x1, y1, x2, y2, color, w) {
  return '<line x1="' + baR_(x1) + '" y1="' + baR_(y1) + '" x2="' + baR_(x2) + '" y2="' + baR_(y2) +
         '" stroke="' + (color || BA_LINE) + '" stroke-width="' + (w || 4) + '"/>';
}

/** 文だけの図（④⑤）。選択肢があれば下に1行で並べる */
function baPlain_(lines, choices) {
  var W = 960, t = baLines_(lines, 50), body = t.svg, y = t.y + 10;
  if (choices) {
    var boxW = choices.length === 2 ? 330 : 260, boxH = 96, gap = choices.length === 2 ? 80 : 60;
    var x = (W - (choices.length * boxW + (choices.length - 1) * gap)) / 2;
    choices.forEach(function (c, i) {
      body += '<g data-pick="' + (i + 1) + '">' +
              '<rect class="pkb" x="' + baR_(x) + '" y="' + baR_(y) + '" width="' + boxW + '" height="' + boxH +
              '" rx="6" fill="#000" fill-opacity="0" stroke="' + BA_LINE + '" stroke-width="3"/>' +
              baText1_(x + 22, y + boxH / 2, BA_MARK[i], 40, BA_SUB) +
              baText1_(x + boxW / 2 + 24, y + boxH / 2, c, 48, BA_SUB, 'middle', 'pkv') +
              '</g>';
      x += boxW + gap;
    });
    y += boxH + 10;
  }
  return baSvg_(W, y, body);
}

/**
 * テープ図。上＝もとにする量（1つ分）、下＝くらべる量（k つ分に区切る）。
 * 数の欄は vals（'ア' '？' や数）で受け、図は数の大きさに比例させない
 * （比例させると長さの比から答えが読めてしまう）。倍は下のテープの右に書く。
 */
/** '？'や'ア'の問い印なら「？」の色（Core.gs の questionColor_）、数なら既定色 */
function baQfill_(v) { return (v === '？' || v === 'ア') ? questionColor_() : BA_INK; }

function baTape_(s, vals, y0) {
  var x0 = 170, full = 620, one = full / s.k, h = 50, body = '';
  var yS = y0, yB = y0 + 90;
  body += baText1_(40, yS + h / 2, s.small, 40, BA_SUB) + baText1_(40, yB + h / 2, s.big, 40, BA_SUB);
  body += baRect_(x0, yS, one, h, 'rgba(255,255,255,.12)');
  body += baRect_(x0, yB, full, h, 'rgba(255,255,255,.12)');
  for (var i = 1; i < s.k; i++) body += baLine_(x0 + one * i, yB, x0 + one * i, yB + h, BA_LINE, 3);
  body += baText1_(x0 + one + 16, yS + h / 2, vals.m + 'cm', 40, baQfill_(vals.m));
  body += baText1_(x0 + full + 16, yB + h / 2, vals.c + 'cm', 40, baQfill_(vals.c));
  body += baText1_(x0 + full / 2, yB + h + 40, '（' + vals.k + '倍）', 40, baQfill_(vals.k), 'middle');
  return { svg: body, y: yB + h + 80 };
}

/** 関係図。[もとにする量] —×倍→ [くらべる量]。矢印の向きは常に もと→くらべる */
function baRel_(s, vals, y0) {
  var bw = 240, bh = 80, xL = 60, xR = 660, y = y0, body = '';
  body += baRect_(xL, y, bw, bh) + baRect_(xR, y, bw, bh);
  body += baText1_(xL + bw / 2, y + bh / 2, vals.m + 'cm', 44, baQfill_(vals.m), 'middle');
  body += baText1_(xR + bw / 2, y + bh / 2, vals.c + 'cm', 44, baQfill_(vals.c), 'middle');
  body += baText1_(xL + bw / 2, y + bh + 34, s.small, 36, BA_SUB, 'middle');
  body += baText1_(xR + bw / 2, y + bh + 34, s.big, 36, BA_SUB, 'middle');
  var ay = y + bh / 2;
  body += baLine_(xL + bw + 10, ay, xR - 20, ay, BA_INK, 5) +
          '<path d="M' + (xR - 10) + ' ' + ay + ' L' + (xR - 34) + ' ' + (ay - 14) + ' L' + (xR - 34) + ' ' + (ay + 14) + ' Z" fill="' + BA_INK + '"/>';
  body += baText1_((xL + bw + xR) / 2, ay - 36, '×' + vals.k, 44, baQfill_(vals.k), 'middle');
  return { svg: body, y: y + bh + 70 };
}

/* ============================================================
 *  ① もとにする大きさ
 * ============================================================ */

function baBase_(rand) {
  var s = baScene_(rand, 1 + Math.floor(rand() * 3));
  // 関係の文だけを2通りの語順で出す：「赤は 青の k倍」／「青の k倍が 赤」
  var form = rand() < 0.5 ? 'o' : 'r';
  var rel = form === 'o' ? s.big + 'は ' + s.small + 'の ' + s.k + '倍です。'
                         : s.small + 'の ' + s.k + '倍が ' + s.big + 'です。';
  var order = baShuffle_(rand, ['small', 'big']);
  var fig = baPlain_([rel], order.map(function (x) { return s[x]; }));
  return {
    t: 'A', q: ['もとにする 大きさは？'], f: [''], ans: { '': order.indexOf('small') + 1 },
    tag: 'A:' + form + ' ' + order.join('-'), fig: fig
  };
}

/* ============================================================
 *  ② ずに かく（テープ図／関係図）
 * ============================================================ */

function baDiagram_(rand) {
  var s = baScene_(rand, 1 + Math.floor(rand() * 3));
  var unknown = ['k', 'c', 'm'][s.u - 1];               // 第1＝倍、第2＝くらべる、第3＝もと
  var known = unknown === 'k' ? ['m', 'c'] : unknown === 'c' ? ['m', 'k'] : ['c', 'k'];
  var ask = pick_(rand, known);
  var vals = { m: s.m, c: s.c, k: s.k };
  vals[unknown] = '？';
  vals[ask] = 'ア';
  var tape = rand() < 0.5, t = tape ? 'D' : 'E';
  var head = baLines_(baText_(s).slice(0, 2), 50);
  var fig = tape ? baTape_(s, vals, head.y + 10) : baRel_(s, vals, head.y + 10);
  var f = ask === 'k' ? '倍' : 'cm', ans = {};
  ans[f] = s[ask];
  return {
    t: t, q: ['ア に 入る 数は'], f: [f], ans: ans,
    tag: t + ':' + baTag_(s) + ' ア=' + ask,
    fig: baSvg_(960, fig.y, head.svg + fig.svg)
  };
}

/* ============================================================
 *  ③ しきを えらぶ
 * ============================================================ */

function baPick_(rand) {
  var s = baScene_(rand, 1 + Math.floor(rand() * 3));
  // 文に出てくる2つの数。式は大きい数を先に書く（÷が3年で読める形になる）
  var nums = s.u === 1 ? [s.c, s.m] : s.u === 2 ? [s.m, s.k] : [s.c, s.k];
  var a = Math.max(nums[0], nums[1]), b = Math.min(nums[0], nums[1]);
  var right = s.u === 2 ? 'mul' : 'div';
  var exp = { mul: a + '×' + b, div: a + '÷' + b, add: a + '＋' + b };
  var order = baShuffle_(rand, ['mul', 'div', 'add']);
  return {
    t: 'S', q: ['しきは どれ？'], f: [''], ans: { '': order.indexOf(right) + 1 },
    tag: 'S:' + order.join('-') + ' ' + baTag_(s),
    fig: baPlain_(baText_(s), order.map(function (x) { return exp[x]; }))
  };
}

/* ============================================================
 *  ④ なんばい けいさん
 * ============================================================ */

function baCalc_(rand) {
  var u = 1 + Math.floor(rand() * 3), s = baScene_(rand, u);
  var t = ['F', 'G', 'H'][u - 1];
  var f = u === 1 ? '倍' : 'cm', ans = {};
  ans[f] = u === 1 ? s.k : u === 2 ? s.c : s.m;
  return { t: t, q: ['こたえは'], f: [f], ans: ans, tag: t + ':' + baTag_(s), fig: baPlain_(baText_(s)) };
}

/* ============================================================
 *  ⑤ ばいの ばい
 * ============================================================ */

function baTwice_(rand) {
  var nm = pick_(rand, [['赤', '青', '白'], ['黄', '白', '青']]);
  var a = ri_(rand, 2, 5), b = ri_(rand, 2, 4), ord = rand() < 0.5 ? 'o' : 'r';
  // C → B（b倍）→ A（a倍）。A は C の a×b 倍
  var l1 = nm[1] + 'は ' + nm[2] + 'の ' + b + '倍です。';
  var l2 = nm[0] + 'は ' + nm[1] + 'の ' + a + '倍です。';
  var rel = ord === 'o' ? [l1, l2] : [l2, l1];
  if (rand() < 0.5) {
    return { t: 'I', q: ['こたえは'], f: ['倍'], ans: { '倍': a * b },
             tag: 'I:' + ord + ' a' + a + ' b' + b,
             fig: baPlain_(rel.concat([nm[0] + 'は ' + nm[2] + 'の 何倍？'])) };
  }
  var m = ri_(rand, 2, 4);   // m×a×b ≦ 4×5×4 ＝ 80（2桁に収める）
  return { t: 'J', q: ['こたえは'], f: ['cm'], ans: { cm: m * a * b },
           tag: 'J:' + ord + ' m' + m + ' a' + a + ' b' + b,
           fig: baPlain_([nm[2] + 'は ' + m + 'cmです。'].concat(rel, [nm[0] + 'は 何cm？'])) };
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['bai'];

// ===== apps/grade3/bignum/Unit.gs =====
/** 大きな数TA。万・億・兆の位取りを、各欄4桁以内で練習する。 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['bignum'] = {
  id: 'bignum',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '大きな数 タイムアタック！',
  shortTitle: '大きな数',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '大きな数 設定・分析',
  units: { '万': '#F1B1E4', '億': '#8A6CE5', '兆': '', 'こ': '' },
  modes: [
    { id: 1, name: '万に わける', desc: '30506 → 3万506（1〜9万の範囲）', help: 'つぎの欄は →、こたえあわせは Enter' },
    { id: 2, name: '億・兆に わける', desc: '300040000 → 3億4万 ／ 3000400000000 → 3兆4億', help: 'つぎの欄は →、こたえあわせは Enter' },
    { id: 3, name: '位の 数字', desc: '大きな数の、指定された位の数字（0も出題）' },
    { id: 4, name: 'いくつ分', desc: '3500000 は 10000 が 350こ', help: 'Enter で こたえあわせ' },
    { id: 5, name: '10倍・100倍', desc: '35万 × 10 = 350万', help: 'Enter で こたえあわせ' },
    { id: 6, name: '10分の1・100分の1', desc: '350万 ÷ 10 = 35万', help: 'Enter で こたえあわせ' }
  ],
  types: {
    splitMan: '万と残り', splitOku: '億と万', splitCho: '兆と億',
    digitMan: '万のまとまりの位', digitOku: '億のまとまりの位', digitCho: '一兆の位',
    countSen: '千がいくつ', countMan: '一万がいくつ', countOku: '一億がいくつ',
    times10: '10倍', times100: '100倍', divide10: '10分の1', divide100: '100分の1'
  },
  digitCap: {
    splitMan: { '万': 1, '': 4 }, splitOku: { '億': 1, '万': 4 }, splitCho: { '兆': 1, '億': 4 },
    3: { '': 1 }, 4: { 'こ': 4 }, 5: { '万': 4, '億': 4 }, 6: { '万': 4, '億': 4 }
  },
  fieldsByType: {
    splitMan: ['万', ''], splitOku: ['億', '万'], splitCho: ['兆', '億'],
    countSen: ['こ'], countMan: ['こ'], countOku: ['こ']
  },
  tips: '万・億・兆は4桁ずつのまとまり。0のある問題の誤答も確認してください。<br>' +
    '位の数字、いくつ分、10倍と10分の1を分けて見ると、指導する内容を選べます。<br>' +
    '初打鍵までの時間には読む時間や操作への慣れも含まれます。遅さだけで未定着とは判断せず、誤答や授業中の様子と合わせてください。',

  gen: function (rand, mode) {
    var high, low, names, ans, q, t, n, unit, factor;
    if (mode === 1 || mode === 2) {
      // 上位は1桁。下位は0や途中の0を含む4桁のまとまり。
      // 下位を1000以上に絞ると、位を埋める0の練習ができない。
      high = ri_(rand, 1, 9);
      low = ri_(rand, 0, 9999);
      var level = mode === 1 ? 0 : ri_(rand, 1, 2);
      names = [['万', ''], ['億', '万'], ['兆', '億']][level];
      t = ['splitMan', 'splitOku', 'splitCho'][level];
      n = (high * 10000 + low) * Math.pow(10000, level);
      ans = {}; ans[names[0]] = high; ans[names[1]] = low;
      return { t: t, q: [String(n)], f: names, ans: ans, tag: t + ':' + n };
    }
    if (mode === 3) {
      // 各位を同じ頻度で選ぶ。文字列で作って途中の0も保持する。
      var pos = ri_(rand, 4, 12);
      var places = ['一万', '十万', '百万', '千万', '一億', '十億', '百億', '千億', '一兆'];
      var width = Math.min(13, pos + 2);
      var digits = [String(ri_(rand, 1, 9))];
      for (var i = 1; i < width; i++) digits.push(String(ri_(rand, 0, 9)));
      n = digits.join('');
      t = pos < 8 ? 'digitMan' : (pos < 12 ? 'digitOku' : 'digitCho');
      return { t: t, q: [n, 'の', places[pos - 4] + 'の位の数字'], f: [''],
        ans: { '': Number(digits[width - pos - 1]) }, tag: n + ':place' + pos };
    }
    if (mode === 4) {
      var ix = ri_(rand, 0, 2);
      unit = [1000, 10000, 100000000][ix];
      n = ri_(rand, 1, 9999);
      return { t: ['countSen', 'countMan', 'countOku'][ix],
        q: [String(n * unit), 'は', String(unit) + 'が'], f: ['こ'],
        ans: { 'こ': n }, tag: (n * unit) + ':groups' + unit };
    }
    if (mode !== 5 && mode !== 6) throw new Error('大きな数: モードが不正です');
    factor = pick_(rand, [10, 100]);
    unit = pick_(rand, ['万', '億']);
    // 積も被除数も9999以下。除算は整数になり、全回答が4桁欄に収まる。
    n = ri_(rand, 1, Math.floor(9999 / factor));
    var divide = mode === 6;
    t = (divide ? 'divide' : 'times') + factor;
    q = [String(divide ? n * factor : n), unit, divide ? '÷' : '×', String(factor)];
    ans = {}; ans[unit] = divide ? n : n * factor;
    return { t: t, q: q, f: [unit], ans: ans, tag: t + ':' + n + unit };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['bignum'];

// ===== apps/grade3/bunsu/Unit.gs =====
/**
 * Unit.gs — 分数（3年：単位分数のいくつ分、1と分数、数直線、大小、同分母の加減）
 *
 *   ① いくつ分        1/5 が 3こで □/□ ／ 4/7 は 1/7 が □こ
 *   ② 1は いくつ分    1/9 が □こで 1 ／ 7/7 = □ ／ 1 = □/6
 *   ③ 数直線          0〜1 の数直線で、やじるしの分数（図）
 *   ④ どっちが大きい  7/9 □ 3/9 に >・=・< をタップ（同分母／単位分数／分数と1）
 *   ⑤ たし算          同分母、和は1未満
 *   ⑥ ひき算          同分母、1−□/□ をふくむ
 *
 * 【分数の答えは分母→分子の順に打つ】分母も打たせるのは、分母どうしも足す誤り
 * （2/5+1/5=3/10。M1）を誤答の記録に残すため。分子だけを打たせるとこの誤りは測れない。
 * 分母は2〜9で、答えはどの欄も1桁にそろう（digitCap はすべて1）。
 * M1 の 2/5+1/5 では分母に「10」を打とうとして最初の「1」で確定する。
 * したがって**正しい分母が5以上なのに分母の欄が1**なら、M1 の可能性が高い。
 *
 * 【④は単位分数の比較を半分の重さで混ぜる】分母が大きいほど大きいとみる誤り（1/8>1/3。M2）
 * は同分母の比較だけでは出ない。
 *
 * 【⑤の和は1未満】和が1の答え（6/8+2/8）は「1」と「8/8」の両方が正しいが、
 * 採点は欄ごとの一致なので片方しか受けられない。1と分数の関係は②で測る。
 */

var BU_INK = '#FFFFFF';
var BU_SUB = '#C9D1E8';
var BU_LINE = '#8C93AC';

var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['bunsu'] = {
  id: 'bunsu',
  grade: 3,
  title: '分数 タイムアタック！',
  shortTitle: '分数',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '分数 設定・分析',

  units: { 'こ': '' },

  /**
   * 教師画面「ようご」の「分数の図」：任意の分数を、教科書の形で映す。
   * 長さ＝1m のテープを分母の数に等分して分子の数だけ塗る（上に 1m、下に塗った長さの分数）。
   * かさ＝1L ますに、分母の数の目もりを付け、分子の目もりまで水を入れる。分母は2〜12、分子は1〜分母
   */
  showcase: {
    title: '分数の図（長さ・かさ）',
    lead: '分母と分子を選んで映します。押すと読み方が出ます。',
    pick: [{ key: 'd', label: '分母' }, { key: 'n', label: '分子' }],
    views: [{ key: 'tape', label: '長さ（1mのテープ）' }, { key: 'mass', label: 'かさ（1Lます）' }],
    items: function (hi) {
      var out = [];
      for (var d = 2; d <= 12; d++) for (var n = 1; n <= d; n++) {
        var yomi = BU_YOMI[d] + 'ぶんの' + BU_YOMI[n];
        out.push({ d: d, n: n, figs: {
          tape: { svg: buShowTape_(d, n, hi), name: d + '分の' + n + 'm', yomi: yomi + 'めーとる' },
          mass: { svg: buShowMass_(d, n, hi), name: d + '分の' + n + 'L', yomi: yomi + 'りっとる' } } });
      }
      return out;
    }
  },

  terms: ['bunsu', 'bunbo', 'bunshi', 'bunsuyomi', 'tougou', 'futougou'],   // 教師画面「ようご」で毎時間の定例に読む

  modes: [
    { id: 1, name: 'いくつ分', desc: '1/5 が 3こで □/□ ／ 4/7 は 1/7 が □こ' },
    { id: 2, name: '1は いくつ分', desc: '1/9 が □こで 1 ／ 7/7 = □ ／ 1 = □/6' },
    { id: 3, name: '数直線', desc: '0〜1 の数直線の やじるしの 分数' },
    { id: 4, name: 'どっちが 大きい', desc: '7/9 □ 3/9 に >・=・< をタップ' },
    { id: 5, name: 'たし算', desc: '2/5 + 1/5（和は1より小さい）' },
    { id: 6, name: 'ひき算', desc: '5/7 − 2/7 ／ 1 − 1/6' }
  ],

  types: {
    A: 'いくつ分→分数', B: '分数→いくつ分',
    C: '1は単位分数が何こ', D: '○/○ は いくつ', E: '1 = □/○',
    F: '数直線',
    G: '大小 同分母', H: '大小 単位分数', I: '大小 分数と1',
    J: 'たし算',
    K: 'ひき算', L: '1 − 分数'
  },

  digitCap: {
    A: { '分母': 1, '分子': 1 }, B: { 'こ': 1 },
    C: { 'こ': 1 }, D: { '': 1 }, E: { '分子': 1 },
    F: { '分母': 1, '分子': 1 },
    G: { '': 1 }, H: { '': 1 }, I: { '': 1 },
    J: { '分母': 1, '分子': 1 },
    K: { '分母': 1, '分子': 1 }, L: { '分母': 1, '分子': 1 }
  },

  /** 誤答の表示。分母→分子の順に打つので、読める形「分子/分母」に直す */
  fmtAnswer: function (type, vals) {
    if (vals.length === 2) return vals[1] + '/' + vals[0];
    if (type === 'G' || type === 'H' || type === 'I') return ['', '>', '=', '<'][+vals[0]] || String(vals[0]);
    return String(vals[0]);
  },

  tips: '分数の答えは分母→分子の順に打つ。たし算・ひき算（J・K）で、正しい分母が5以上なのに' +
        '分母を「1」と打った誤答は、分母どうしも足して10以上にした（2/5+1/5=3/10）可能性が高い。<br>' +
        '単位分数の大小（H）だけで誤る児童は、分母が大きいほど大きいとみている可能性がある。<br>' +
        '1と分数（C・D・E・L）で誤る児童は、分数を「1をつくる数」として見られていない可能性がある。',

  gen: function (rand, mode) {
    var d, a, b, k, r;
    if (mode === 1) {
      d = ri_(rand, 3, 9);
      if (rand() < 0.5) {
        a = ri_(rand, 2, d - 1);
        return { t: 'A', q: ['1/' + d, 'が', String(a), 'こで'],
          rows: [['1/' + d, 'が', String(a), 'こで', '_1/_0']],
          f: ['分母', '分子'], ans: { '分母': d, '分子': a }, tag: 'A' + a + '/' + d };
      }
      a = ri_(rand, 2, d - 1);
      return { t: 'B', q: [a + '/' + d, 'は', '1/' + d, 'が'],
        rows: [[a + '/' + d, 'は', '1/' + d, 'が', '_', 'こ']],
        f: ['こ'], ans: { 'こ': a }, tag: 'B' + a + '/' + d };
    }
    if (mode === 2) {
      d = ri_(rand, 2, 9);
      r = ri_(rand, 0, 2);
      if (r === 0) return { t: 'C', q: ['1/' + d, 'が', '□こで', '1'],
        rows: [['1/' + d, 'が', '_', 'こで', '1']],
        f: ['こ'], ans: { 'こ': d }, tag: 'C' + d };
      if (r === 1) return { t: 'D', q: [d + '/' + d],
        f: [''], ans: { '': 1 }, tag: 'D' + d };
      return { t: 'E', q: ['1', '=', '□/' + d],
        rows: [['1', '=', '_0/' + d]],
        f: ['分子'], ans: { '分子': d }, tag: 'E' + d };
    }
    if (mode === 3) {
      d = ri_(rand, 2, 9);
      k = ri_(rand, 1, d - 1);
      return { t: 'F', q: ['やじるしの 分数は'],
        rows: [['やじるしの 分数は', '_1/_0']],
        f: ['分母', '分子'], ans: { '分母': d, '分子': k }, tag: 'F' + k + '/' + d,
        fig: buLine_(d, k) };
    }
    if (mode === 4) {
      r = rand();
      var L, R, t;
      if (r < 0.5) {
        d = ri_(rand, 3, 9); a = ri_(rand, 1, d);
        do { b = ri_(rand, 1, d); } while (b === a && rand() < 0.7);   // 等しい組も時々出す（4/4 と 4/4 は出ない程度に）
        L = [a, d]; R = [b, d]; t = 'G';
      } else if (r < 0.8) {
        a = ri_(rand, 2, 9);
        do { b = ri_(rand, 2, 9); } while (b === a);
        L = [1, a]; R = [1, b]; t = 'H';
      } else {
        d = ri_(rand, 2, 9); a = ri_(rand, d - 1, d);
        L = [a, d]; R = null; t = 'I';
      }
      if (rand() < 0.5) { var tmp = L; L = R; R = tmp; }   // 1 や大きい方が左右どちらにも来るように
      var lv = L ? L[0] / L[1] : 1, rv = R ? R[0] / R[1] : 1;
      var ans = lv > rv + 1e-9 ? 1 : (Math.abs(lv - rv) < 1e-9 ? 2 : 3);
      var side = function (s) { return s ? s[0] + '/' + s[1] : '1'; };
      return { t: t, q: ['あてはまる きごうは'], f: [''], ans: { '': ans },
        tag: t + side(L) + 'v' + side(R), fig: buCmp_(L, R) };
    }
    if (mode === 5) {
      d = ri_(rand, 3, 9);
      a = ri_(rand, 1, d - 2);
      b = ri_(rand, 1, d - 1 - a);
      return { t: 'J', q: [a + '/' + d, '+', b + '/' + d, '='],
        rows: [[a + '/' + d, '+', b + '/' + d, '=', '_1/_0']],
        f: ['分母', '分子'], ans: { '分母': d, '分子': a + b }, tag: 'J' + a + '+' + b + '/' + d };
    }
    if (mode === 6) {
      d = ri_(rand, 3, 9);
      if (rand() < 0.3) {
        b = ri_(rand, 1, d - 1);
        return { t: 'L', q: ['1', '-', b + '/' + d, '='],
          rows: [['1', '-', b + '/' + d, '=', '_1/_0']],
          f: ['分母', '分子'], ans: { '分母': d, '分子': d - b }, tag: 'L' + b + '/' + d };
      }
      a = ri_(rand, 2, d - 1);
      b = ri_(rand, 1, a - 1);
      return { t: 'K', q: [a + '/' + d, '-', b + '/' + d, '='],
        rows: [[a + '/' + d, '-', b + '/' + d, '=', '_1/_0']],
        f: ['分母', '分子'], ans: { '分母': d, '分子': a - b }, tag: 'K' + a + '-' + b + '/' + d };
    }
    throw new Error('分数: モードが不正です');
  }
};

var BU_YOMI = ['', 'いち', 'に', 'さん', 'よん', 'ご', 'ろく', 'なな', 'はち', 'きゅう', 'じゅう', 'じゅういち', 'じゅうに'];

/** 長さ：1m のテープ。上に「1m」の幅、等分の仕切り、塗った部分の下に分数 */
function buShowTape_(d, n, hi) {
  var W = 960, x0 = 80, x1 = 880, y = 140, h = 90, w = x1 - x0, b = '';
  var xn = x0 + w * n / d;
  b += '<rect x="' + x0 + '" y="' + y + '" width="' + buR_(w * n / d) + '" height="' + h + '" fill="' + hi + '"/>';
  for (var i = 1; i < d; i++) { var x = buR_(x0 + w * i / d);
    b += '<line x1="' + x + '" y1="' + y + '" x2="' + x + '" y2="' + (y + h) + '" stroke="' + BU_INK + '" stroke-width="3"/>'; }
  b += '<rect x="' + x0 + '" y="' + y + '" width="' + w + '" height="' + h + '" fill="none" stroke="' + BU_INK + '" stroke-width="5"/>';
  // 上：1m の幅（両端の縦線と矢印の線）
  b += '<line x1="' + x0 + '" y1="70" x2="' + x1 + '" y2="70" stroke="' + BU_SUB + '" stroke-width="3"/>' +
       '<line x1="' + x0 + '" y1="52" x2="' + x0 + '" y2="88" stroke="' + BU_SUB + '" stroke-width="3"/>' +
       '<line x1="' + x1 + '" y1="52" x2="' + x1 + '" y2="88" stroke="' + BU_SUB + '" stroke-width="3"/>' +
       '<rect x="' + (W / 2 - 50) + '" y="48" width="100" height="44" fill="#101728"/>' + buText_(W / 2, 70, '1m', 40, BU_SUB);
  // 下：塗った長さの幅と分数
  var yb = y + h + 30;
  b += '<line x1="' + x0 + '" y1="' + yb + '" x2="' + buR_(xn) + '" y2="' + yb + '" stroke="' + hi + '" stroke-width="3"/>' +
       '<line x1="' + x0 + '" y1="' + (yb - 14) + '" x2="' + x0 + '" y2="' + (yb + 14) + '" stroke="' + hi + '" stroke-width="3"/>' +
       '<line x1="' + buR_(xn) + '" y1="' + (yb - 14) + '" x2="' + buR_(xn) + '" y2="' + (yb + 14) + '" stroke="' + hi + '" stroke-width="3"/>';
  var cx = Math.max(x0 + 40, Math.min(x1 - 60, (x0 + xn) / 2));
  b += buFrac_(cx, yb + 74, n, d, 52, BU_INK) + buText_(cx + 50, yb + 74, 'm', 46, BU_INK, 'start');
  return '<svg viewBox="0 0 ' + W + ' 420" xmlns="http://www.w3.org/2000/svg">' + b + '</svg>';
}

/** かさ：1L ます。左に分母の数の目もり、分子の目もりまで水。右に分数 */
function buShowMass_(d, n, hi) {
  var W = 960, x0 = 330, x1 = 590, top = 70, bot = 430, H = bot - top, b = '';
  var yw = bot - H * n / d;
  b += '<rect x="' + x0 + '" y="' + buR_(yw) + '" width="' + (x1 - x0) + '" height="' + buR_(bot - yw) + '" fill="' + hi + '" fill-opacity=".85"/>';
  for (var i = 1; i < d; i++) { var y = buR_(bot - H * i / d);
    b += '<line x1="' + x0 + '" y1="' + y + '" x2="' + (x0 + 40) + '" y2="' + y + '" stroke="' + BU_INK + '" stroke-width="3"/>'; }
  // ます（上が開いた入れ物）
  b += '<path d="M' + x0 + ' ' + (top - 10) + ' L' + x0 + ' ' + bot + ' L' + x1 + ' ' + bot + ' L' + x1 + ' ' + (top - 10) +
       '" fill="none" stroke="' + BU_INK + '" stroke-width="6" stroke-linejoin="round"/>';
  b += '<line x1="' + x0 + '" y1="' + top + '" x2="' + (x0 + 60) + '" y2="' + top + '" stroke="' + BU_INK + '" stroke-width="3"/>' +
       buText_(x0 - 20, top, '1L', 40, BU_SUB, 'end');
  b += buFrac_(x1 + 120, buR_(yw), n, d, 56, BU_INK) + buText_(x1 + 172, buR_(yw), 'L', 50, BU_INK, 'start') +
       '<line x1="' + (x1 + 8) + '" y1="' + buR_(yw) + '" x2="' + (x1 + 70) + '" y2="' + buR_(yw) + '" stroke="' + hi + '" stroke-width="3" stroke-dasharray="8 6"/>';
  return '<svg viewBox="0 0 ' + W + ' 470" xmlns="http://www.w3.org/2000/svg">' + b + '</svg>';
}

/* ---- 図 ---- */
function buR_(v) { return Math.round(v * 10) / 10; }
function buText_(x, y, s, size, color, anchor, cls) {
  return '<text x="' + buR_(x) + '" y="' + buR_(y) + '" font-size="' + size + '" fill="' + (color || BU_INK) +
    '" text-anchor="' + (anchor || 'middle') + '" dominant-baseline="central" font-weight="700"' +
    (cls ? ' class="' + cls + '"' : '') + '>' + s + '</text>';
}
/** SVG の分数（中心 x、横線の y） */
function buFrac_(x, y, n, d, size, color) {
  var w = size * 0.75;
  return buText_(x, y - size * 0.58, String(n), size, color) +
    '<line x1="' + buR_(x - w / 2) + '" y1="' + buR_(y) + '" x2="' + buR_(x + w / 2) + '" y2="' + buR_(y) +
    '" stroke="' + (color || BU_INK) + '" stroke-width="' + buR_(size / 14) + '"/>' +
    buText_(x, y + size * 0.6, String(d), size, color);
}

/**
 * 0〜1 の数直線を d 等分し、k 番目の目もりを矢印で指す。
 * 目もりに分数は書かない（書くと読むだけになる）。0 と 1 だけ書く。
 */
function buLine_(d, k) {
  var W = 960, x0 = 90, x1 = 870, y = 150, body = '';
  body += '<line x1="' + x0 + '" y1="' + y + '" x2="' + x1 + '" y2="' + y + '" stroke="' + BU_INK + '" stroke-width="5"/>';
  for (var i = 0; i <= d; i++) {
    var x = x0 + (x1 - x0) * i / d, big = (i === 0 || i === d);
    body += '<line x1="' + buR_(x) + '" y1="' + (y - (big ? 34 : 22)) + '" x2="' + buR_(x) + '" y2="' + (y + (big ? 34 : 22)) +
      '" stroke="' + BU_INK + '" stroke-width="' + (big ? 5 : 4) + '"/>';
  }
  body += buText_(x0, y + 72, '0', 48) + buText_(x1, y + 72, '1', 48);
  var ax = x0 + (x1 - x0) * k / d, qc = questionColor_();
  body += '<line x1="' + buR_(ax) + '" y1="40" x2="' + buR_(ax) + '" y2="' + (y - 40) + '" stroke="' + qc + '" stroke-width="6"/>' +
    '<path d="M' + buR_(ax - 16) + ' ' + (y - 58) + ' L' + buR_(ax + 16) + ' ' + (y - 58) + ' L' + buR_(ax) + ' ' + (y - 32) +
    ' Z" fill="' + qc + '"/>';
  return '<svg viewBox="0 0 ' + W + ' 260" xmlns="http://www.w3.org/2000/svg">' + body + '</svg>';
}

/** 大小の図。上に「左 □ 右」、下に ① > ② = ③ < の選択肢 */
function buCmp_(L, R) {
  var W = 960, body = '', y = 110, qc = questionColor_();
  var side = function (s, x) { return s ? buFrac_(x, y, s[0], s[1], 64) : buText_(x, y, '1', 72); };
  body += side(L, 330) + side(R, 630);
  body += '<rect x="440" y="' + (y - 50) + '" width="80" height="100" rx="6" fill="none" stroke="' + qc + '" stroke-width="5"/>';
  var marks = ['①', '②', '③'], syms = ['&gt;', '=', '&lt;'];
  var boxW = 220, boxH = 110, gap = 60, x = (W - (3 * boxW + 2 * gap)) / 2, by = 230;
  for (var i = 0; i < 3; i++) {
    body += '<g data-pick="' + (i + 1) + '">' +
      '<rect class="pkb" x="' + x + '" y="' + by + '" width="' + boxW + '" height="' + boxH +
      '" rx="6" fill="#000" fill-opacity="0" stroke="' + BU_LINE + '" stroke-width="3"/>' +
      buText_(x + 30, by + boxH / 2, marks[i], 40, BU_SUB) +
      buText_(x + boxW / 2 + 20, by + boxH / 2, syms[i], 72, BU_SUB, 'middle', 'pkv') +
      '</g>';
    x += boxW + gap;
  }
  return '<svg viewBox="0 0 ' + W + ' 360" xmlns="http://www.w3.org/2000/svg">' + body + '</svg>';
}

var UNIT = UNIT || UNIT_DEFS['bunsu'];

// ===== apps/grade3/circle/Unit.gs =====
/**
 * Unit.gs — 円と球（3年）
 *
 * モードは前提スキルの依存順に並べ、土台に近いものを先に置く。
 * 型の混在（ランダム出題）は最後の「ぜんぶ」だけ。
 *
 *   ① ちゅうしん・はんけい  中心はどれ／半径はどれ（タップで答える）
 *   ② ちょっけい            直径はどれ（タップで答える）
 *   ③ はんけい⇄ちょっけい   半径→直径／直径→半径（同じモードに両向きを混ぜる）
 *   ④ きゅう                いちばん大きい切り口はどれ／球の半径⇄直径
 *   ⑤ ならんだ まる          箱に並んだボールの長さ（1列・たてよこ・逆算）
 *   ⑥ ぜんぶ                ①〜⑤を混ぜる
 *
 * 図の向きは①から毎問ランダムに回す。向きを固定して練習すると
 * 「半径は右向きの1本」「直径は横の端から端」という典型図への固着を
 * 練習がかえって強める（推定）。「ランダムは最後」は型の混在のことで、図の向きのことではない。
 *
 * タップで答える問いの誤答の選択肢は、誤概念ごとに1つずつ置く。
 * 並びは毎問入れ替わるので、答えた番号だけでは何を選んだか分からない。
 * tag に並び（例 'B:chord-rad-short-off'）を入れておき、mistakes シートの
 * 「もんだい」と「こたえた値」から、どの誤りの選択肢を選んだかを読めるようにしている。
 *
 *   A 中心    center＝正答 near/mid/edge＝中心からずれた点（内側の点ならどれでも中心、とみなす誤り）
 *   B 半径    rad＝正答 short＝円周まで届かない chord＝半径と同じ長さの弦（「半分の長さ＝半径」）
 *             off＝中心以外から円周へ
 *   C 直径    dia＝正答 hchord＝中心を通らない横の弦（「横の端から端＝直径」） rad＝半径
 *             part＝中心を通るが円周まで届かない
 *   F 切り口  mid＝正答 up/top/down＝中心を通らない切り口（「切り口はどれも同じ大きさ」）
 *
 * 長さの答えはすべて2桁（10〜99）にそろえる。桁数が確定のタイミングとして漏れないため
 * （docs/ADD_UNIT.md 3章）。半径を答える問いは直径を偶数に限る（小数は未習）。
 */

var CI_MARK = ['①', '②', '③', '④'];
/** タップの問いの誤答の選択肢 → 誤概念（UNIT.wrongLabel）。並びの意味は先頭の注記の表と同じ */
var CI_WRONG_ = {
  'A:near': '中心からずれた点を中心とみる', 'A:mid': '中心からずれた点を中心とみる', 'A:edge': '中心からずれた点を中心とみる',
  'B:short': '円周まで届かない線を半径とみる', 'B:chord': '半分の長さの線（弦）を半径とみる', 'B:off': '中心を通らない線を半径とみる',
  'C:hchord': '横の端から端（中心を通らない）を直径とみる', 'C:rad': '半径を直径とみる', 'C:part': '円周まで届かない線を直径とみる',
  'F:up': '中心を通らない切り口を最大とみる', 'F:top': '中心を通らない切り口を最大とみる', 'F:down': '中心を通らない切り口を最大とみる'
};
var CI_LINE = '#8C93AC';    // 円の輪郭（背景の図）
var CI_INK = '#FFFFFF';     // 選ぶ対象の線・点
var CI_LABEL = '#C9D1E8';   // 長さの字

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['circle'] = {
  id: 'circle',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '円と球 タイムアタック！',
  shortTitle: '円と球',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '円と球 設定・分析',

  defaults: {
    // 最初のメニューの背景に敷く「成長する図形」（docs/ARCHITECTURE.md「背景の床」）
    floor_on: 1,
    floor_per_answer: 0.75
  },

  /** 教師画面に出す単元固有の設定欄（Core も teacher.html もキーの意味を知らず、ここの宣言だけを見て欄を描く） */
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）。0.75 なら、1分20問の速さでおよそ3,700問で全部そろう',
      min: 0.05, max: 10, step: 0.05 }
  ],

  /**
   * 床の図形と第二の色。このサイトは「円と球」：起点が2つで、左下（縦長の画面では上）から円の模様（鱗のピルの渦）、
   * 反対側の隅寄りから球の模様（フィボナッチ球）が、どのモードの正答でも同じ割合ずつ交互に育つ。
   * 球は床の上に乗っている見え方。台帳は design リポジトリの growing-figures/COLORS.md
   */
  floorPattern: 'circlesphere',
  floorColor: 'amethyst',

  units: { cm: '' },

  modes: [
    { id: 1, name: 'ちゅうしん・はんけい', desc: '中心はどれ？／半径はどれ？（タップ）' },
    { id: 2, name: 'ちょっけい', desc: '直径はどれ？（タップ）', needs: { mode: 1, tries: 3 } },
    { id: 3, name: 'はんけい⇄ちょっけい', desc: '半径12cm → 直径は？', needs: { mode: 2, tries: 3 } },
    { id: 4, name: 'きゅう', desc: 'いちばん大きい切り口／球の半径⇄直径', needs: { mode: 3, tries: 3 } },
    { id: 5, name: 'ならんだ まる', desc: '箱に並んだボールの長さ', needs: { mode: 4, tries: 3 } },
    { id: 6, name: 'ぜんぶ', desc: '①〜⑤をまぜて出す', needs: { mode: 5, tries: 3 } }
  ],

  types: {
    A: '中心', B: '半径', C: '直径',
    D: '半径→直径', E: '直径→半径',
    F: '切り口', G: '球 半径→直径', H: '球 直径→半径',
    I: 'ならび 1れつ', J: 'ならび 1こ分', K: 'ならび たてよこ'
  },

  digitCap: {
    A: { '': 1 }, B: { '': 1 }, C: { '': 1 }, F: { '': 1 },
    D: { cm: 2 }, E: { cm: 2 }, G: { cm: 2 }, H: { cm: 2 },
    I: { cm: 2 }, J: { cm: 2 }, K: { cm: 2 }
  },

  tips: 'タップの問い（中心・半径・直径・切り口）の誤りは mistakes シートで読む。' +
        '「もんだい」の欄が選択肢の並び（例 B:chord-rad-short-off）で、' +
        '「こたえた値」が3なら③の short（円周まで届かない線）を選んだ、と読む。' +
        'ならび（I・J）で答えが正答のちょうど半分なら、ボール1こ分を半径で数えている可能性がある。',

  /** 用語モード（教師画面の「ようご」）に出す用語。台帳は Core.gs の TERMS_ */
  terms: ['circle', 'center', 'radius', 'diameter', 'sphere'],

  /**
   * 誤答 → 誤概念（教師画面の抜け一覧）。tag と、正しい答え・最初に間違えた値（文字列）から読む。
   * 読めない誤り（単なる計算違い）は '' を返す。
   */
  wrongLabel: function (t, tag, want, got) {
    var g = Number(got), w = Number(want);
    if (/^[ABCF]$/.test(t)) {
      var kinds = String(tag).split(':')[1];
      var k = kinds ? kinds.split('-')[g - 1] : '';
      return CI_WRONG_[t + ':' + k] || '';
    }
    if (/^[DEGH]$/.test(t) && g && (g * 2 === w || g === w * 2)) return '半径と直径を取りちがえる';
    if (/^[IJK]$/.test(t) && g && (g * 2 === w || g === w * 2)) return 'ボール1こ分を半径で数える';
    return '';
  },

  gen: function (rand, mode) {
    switch (mode) {
      case 1: return rand() < 0.5 ? ciCenter_(rand) : ciRadius_(rand);
      case 2: return ciDiameter_(rand);
      case 3: return ciConvert_(rand);
      case 4: return rand() < 0.4 ? ciCut_(rand) : ciSphere_(rand);
      case 5: return ciRow_(rand);
      case 6: return UNIT_DEFS['circle'].gen(rand, ri_(rand, 1, 5));   // 全単元をまとめた時も自分の gen を呼ぶ
    }
    throw new Error('mode ' + mode);
  }
};

/* ============================================================
 *  図の部品（SVG 文字列）
 * ============================================================ */

function ciR_(x) { return Math.round(x); }

/** rand で並べ替える（Math.random を使うとサーバーの再採点と食い違う） */
function ciShuffle_(rand, arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rand() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** 中心 (cx,cy)、半径 r、角 th（ラジアン、上向きが正）の点 */
function ciAt_(cx, cy, r, th) {
  return [cx + r * Math.cos(th), cy - r * Math.sin(th)];
}

function ciSvg_(w, h, body) {
  return '<svg viewBox="0 0 ' + w + ' ' + h + '" xmlns="http://www.w3.org/2000/svg" ' +
         'font-family="sans-serif" font-weight="800">' + body + '</svg>';
}
function ciCircle_(cx, cy, r, stroke, width, className) {
  return '<circle cx="' + ciR_(cx) + '" cy="' + ciR_(cy) + '" r="' + ciR_(r) +
         '" fill="none" stroke="' + (stroke || CI_LINE) + '" stroke-width="' + (width || 4) +
         '"' + (className ? ' class="' + className + '"' : '') + '/>';
}
function ciDot_(p) {
  return '<circle cx="' + ciR_(p[0]) + '" cy="' + ciR_(p[1]) + '" r="6" fill="' + CI_INK + '"/>';
}
function ciSeg_(p, q) {
  return '<line x1="' + ciR_(p[0]) + '" y1="' + ciR_(p[1]) + '" x2="' + ciR_(q[0]) + '" y2="' + ciR_(q[1]) +
         '" stroke="' + CI_INK + '" stroke-width="6" stroke-linecap="round"/>';
}
function ciText_(x, y, s, size, fill) {
  return '<text x="' + ciR_(x) + '" y="' + ciR_(y) + '" font-size="' + (size || 30) +
         '" fill="' + (fill || CI_LABEL) + '" text-anchor="middle" dominant-baseline="middle">' + s + '</text>';
}
/** 線分 p→q の中点から、線に垂直に d だけずらした位置に長さを書く */
function ciLenLabel_(p, q, s, d) {
  var mx = (p[0] + q[0]) / 2, my = (p[1] + q[1]) / 2;
  var dx = q[0] - p[0], dy = q[1] - p[1], L = Math.sqrt(dx * dx + dy * dy) || 1;
  var nx = -dy / L, ny = dx / L;
  if (ny > 0) { nx = -nx; ny = -ny; }   // 上側に書く
  // 縦に近い線では字の横幅（「40cm」で約70画素）が線に掛かるので、横へのずれを足す
  var k = (d || 26) + Math.abs(nx) * 40;
  return ciText_(mx + nx * k, my + ny * k, s, 30);
}

/**
 * タップで答える問い。4つの小さな図を横に並べる。
 * draw(kind, cx, cy, r) が1枚分の図を返す。
 */
function ciChoice_(rand, t, ask, kinds, right, draw) {
  var order = ciShuffle_(rand, kinds);
  var W = 240, H = 220, r = 78, body = '';
  order.forEach(function (k, i) {
    var cx = i * W + W / 2, cy = H / 2 + 12;
    body += '<g data-pick="' + (i + 1) + '">' +
            '<rect x="' + (i * W) + '" y="0" width="' + W + '" height="' + H + '" fill="none" stroke="none" pointer-events="all"/>' +
            ciText_(i * W + 22, 24, CI_MARK[i], 32) + draw(k, cx, cy, r) + '</g>';
  });
  return {
    t: t, q: ask, f: [''], ans: { '': order.indexOf(right) + 1 },
    tag: t + ':' + order.join('-'),   // ',' は記録の区切りなので使わない
    fig: ciSvg_(W * 4, H, body)
  };
}

function ciAngle_(rand) { return rand() * Math.PI * 2; }

/* ============================================================
 *  ① ちゅうしん・はんけい
 * ============================================================ */

function ciCenter_(rand) {
  var off = { center: 0, near: 0.32, mid: 0.5, edge: 0.7 };
  return ciChoice_(rand, 'A', ['ちゅうしんは', 'どれ？'], ['center', 'near', 'mid', 'edge'], 'center',
    function (k, cx, cy, r) {
      return ciCircle_(cx, cy, r, CI_LINE, 4, 'pkb') + ciDot_(ciAt_(cx, cy, r * off[k], ciAngle_(rand)));
    });
}

function ciRadius_(rand) {
  return ciChoice_(rand, 'B', ['はんけいは', 'どれ？'], ['rad', 'short', 'chord', 'off'], 'rad',
    function (k, cx, cy, r) {
      var th = ciAngle_(rand), c = [cx, cy], s = '';
      if (k === 'rad') s = ciSeg_(c, ciAt_(cx, cy, r, th));
      else if (k === 'short') s = ciSeg_(c, ciAt_(cx, cy, r * 0.55, th));
      else if (k === 'chord') s = ciSeg_(ciAt_(cx, cy, r, th), ciAt_(cx, cy, r, th + Math.PI / 3));
      else s = ciSeg_(ciAt_(cx, cy, r * 0.45, th), ciAt_(cx, cy, r, th + Math.PI / 2));
      return ciCircle_(cx, cy, r, CI_LINE, 4, 'pkb') + s + ciDot_(c);
    });
}

/* ============================================================
 *  ② ちょっけい
 * ============================================================ */

function ciDiameter_(rand) {
  return ciChoice_(rand, 'C', ['ちょっけいは', 'どれ？'], ['dia', 'hchord', 'rad', 'part'], 'dia',
    function (k, cx, cy, r) {
      var th = ciAngle_(rand), c = [cx, cy], s = '';
      if (k === 'dia') s = ciSeg_(ciAt_(cx, cy, r, th), ciAt_(cx, cy, r, th + Math.PI));
      else if (k === 'hchord') {
        // 中心を通らない横の弦。中心から上か下へ 0.35r ずらす
        var y = cy + (rand() < 0.5 ? -1 : 1) * r * 0.35, hw = r * Math.sqrt(1 - 0.35 * 0.35);
        s = ciSeg_([cx - hw, y], [cx + hw, y]);
      } else if (k === 'rad') s = ciSeg_(c, ciAt_(cx, cy, r, th));
      else s = ciSeg_(ciAt_(cx, cy, r * 0.6, th), ciAt_(cx, cy, r * 0.6, th + Math.PI));
      return ciCircle_(cx, cy, r, CI_LINE, 4, 'pkb') + s + ciDot_(c);
    });
}

/* ============================================================
 *  ③ はんけい⇄ちょっけい
 * ============================================================ */

/** 半径 r（5〜20）→ 直径、または 直径 d（20〜40 の偶数）→ 半径。答えは常に2桁 */
function ciPair_(rand) {
  return rand() < 0.5 ? { give: 'r', r: ri_(rand, 5, 20) } : { give: 'd', r: ri_(rand, 10, 20) };
}

function ciConvert_(rand) {
  var p = ciPair_(rand), W = 420, H = 300, cx = W / 2, cy = H / 2 + 8, R = 120;
  var th = ciAngle_(rand), c = [cx, cy], body = ciCircle_(cx, cy, R), a, b, t, ask, ans, label;
  if (p.give === 'r') {
    a = c; b = ciAt_(cx, cy, R, th);
    t = 'D'; ask = ['ちょっけいは']; ans = p.r * 2; label = p.r + 'cm';
  } else {
    a = ciAt_(cx, cy, R, th + Math.PI); b = ciAt_(cx, cy, R, th);
    t = 'E'; ask = ['はんけいは']; ans = p.r; label = (p.r * 2) + 'cm';
  }
  body += ciSeg_(a, b) + ciDot_(c) + ciLenLabel_(a, b, label, 28);
  return { t: t, q: ask, f: ['cm'], ans: { cm: ans }, tag: t + ':' + label, fig: ciSvg_(W, H, body) };
}

/* ============================================================
 *  ④ きゅう
 * ============================================================ */

/** 球（輪郭）と、高さ h（-1〜1、上が正）の水平な切り口 */
function ciBall_(cx, cy, r, h, className) {
  var rx = r * Math.sqrt(1 - h * h), ry = Math.max(4, rx * 0.28), y = cy - h * r;
  return ciCircle_(cx, cy, r, CI_LINE, 4, className) +
         '<ellipse cx="' + ciR_(cx) + '" cy="' + ciR_(y) + '" rx="' + ciR_(rx) + '" ry="' + ciR_(ry) +
         '" fill="rgba(255,255,255,.18)" stroke="' + CI_INK + '" stroke-width="5"/>';
}

function ciCut_(rand) {
  var h = { mid: 0, up: 0.5, top: 0.8, down: -0.6 };
  return ciChoice_(rand, 'F', ['いちばん大きい', 'きり口は？'], ['mid', 'up', 'top', 'down'], 'mid',
    function (k, cx, cy, r) { return ciBall_(cx, cy, r, h[k], 'pkb'); });
}

/** 球を中心で切った切り口に、半径か直径を引いて長さを書く */
function ciSphere_(rand) {
  var p = ciPair_(rand), W = 420, H = 300, cx = W / 2, cy = H / 2 + 8, R = 120, ry = R * 0.28;
  var body = ciBall_(cx, cy, R, 0), c = [cx, cy], a, b, t, ask, ans, label;
  if (p.give === 'r') {
    a = c; b = [cx + R, cy];
    t = 'G'; ask = ['この きゅうの', 'ちょっけいは']; ans = p.r * 2; label = p.r + 'cm';
  } else {
    a = [cx - R, cy]; b = [cx + R, cy];
    t = 'H'; ask = ['この きゅうの', 'はんけいは']; ans = p.r; label = (p.r * 2) + 'cm';
  }
  body += ciSeg_(a, b) + ciDot_(c) + ciText_((a[0] + b[0]) / 2, cy + ry + 30, label, 30);
  return { t: t, q: ask, f: ['cm'], ans: { cm: ans }, tag: t + ':' + label, fig: ciSvg_(W, H, body) };
}

/**
 * p から q までの長さを示す括弧（｛ を横倒しにした形）。side は括弧の張り出す向き（+1/-1、
 * p→q の進行方向に対して右が +1）。返り値の tip は括弧の先端（字を置く位置の手前）。
 *
 * 点線（線分）で示すと、図の中の半径・直径の線と同じ「線」に見え、
 * 「箱の辺に線が引いてある＝その線の長さ」と、長さを線そのものと取り違えさせる。
 * 括弧は「ここからここまで」という範囲の記号で、線分の仲間に見えない。
 * 色も選ぶ対象の線（白）と分けて、長さの字と同じ色にする。
 */
function ciBrace_(p, q, side) {
  var dx = q[0] - p[0], dy = q[1] - p[1], L = Math.sqrt(dx * dx + dy * dy);
  var ux = dx / L, uy = dy / L, nx = -uy * side, ny = ux * side, k = 14;
  function pt(t, o) { return ciR_(p[0] + ux * t + nx * o) + ' ' + ciR_(p[1] + uy * t + ny * o); }
  var m = L / 2;
  var d = 'M' + pt(0, 0) + ' Q' + pt(0, k) + ' ' + pt(k, k) +
          ' L' + pt(m - k, k) + ' Q' + pt(m, k) + ' ' + pt(m, 2 * k) +
          ' Q' + pt(m, k) + ' ' + pt(m + k, k) +
          ' L' + pt(L - k, k) + ' Q' + pt(L, k) + ' ' + pt(L, 0);
  return {
    svg: '<path d="' + d + '" fill="none" stroke="' + CI_LABEL + '" stroke-width="4" stroke-linejoin="round"/>',
    tip: [p[0] + ux * m + nx * 2 * k, p[1] + uy * m + ny * 2 * k]
  };
}

/* ============================================================
 *  ⑤ ならんだ まる（箱に入ったボール）
 * ============================================================ */

/**
 * rows×cols に並べたボールと箱を描く。
 * give: 'd'（1こに直径を引く）/'r'（1こに半径を引く）/'box'（箱のよこに長さ）/null
 * ask:  'w'（よこに？の寸法線）/'h'（たてに？）/null
 */
function ciBox_(rows, cols, d, give, ask, boxLen) {
  // ボール1こ分を120画素に固定し、図の外枠を中身に合わせて切る。
  // 外枠を固定幅にすると、ボールが少ない図ほど余白ばかりになり、表示が縮んで長さの字が読めない
  var u = 120, pad = 90;
  var bw = u * cols, bh = u * rows, x0 = pad, y0 = pad;
  var W = bw + pad * 2, H = bh + pad * 2;
  var body = '<rect x="' + ciR_(x0) + '" y="' + ciR_(y0) + '" width="' + ciR_(bw) + '" height="' + ciR_(bh) +
             '" fill="none" stroke="' + CI_LINE + '" stroke-width="5"/>';
  for (var i = 0; i < rows; i++) for (var j = 0; j < cols; j++) {
    body += ciCircle_(x0 + u * (j + 0.5), y0 + u * (i + 0.5), u / 2, CI_LINE, 3);
  }
  // 長さを示すのは左上のボール（向きは横に固定：箱の辺と平行で、比べる向きがそろう）
  var c = [x0 + u / 2, y0 + u / 2];
  if (give === 'd') {
    body += ciSeg_([x0, c[1]], [x0 + u, c[1]]) + ciDot_(c) + ciText_(c[0], c[1] - 26, d + 'cm', 34);
  } else if (give === 'r') {
    body += ciSeg_(c, [x0 + u, c[1]]) + ciDot_(c) + ciText_(c[0] + u / 4, c[1] - 26, (d / 2) + 'cm', 34);
  } else if (give === 'box') {
    var bt = ciBrace_([x0, y0 - 6], [x0 + bw, y0 - 6], -1);   // 箱の上、上へ張り出す
    body += bt.svg + ciText_(bt.tip[0], bt.tip[1] - 22, boxLen + 'cm', 36);
  }
  if (ask === 'w') {
    var bw_ = ciBrace_([x0, y0 + bh + 6], [x0 + bw, y0 + bh + 6], 1);   // 箱の下、下へ
    body += bw_.svg + ciText_(bw_.tip[0], bw_.tip[1] + 24, '？', 38, questionColor_());
  } else if (ask === 'h') {
    var bh_ = ciBrace_([x0 + bw + 6, y0], [x0 + bw + 6, y0 + bh], -1);   // 箱の右、右へ
    body += bh_.svg + ciText_(bh_.tip[0] + 24, bh_.tip[1], '？', 38, questionColor_());
  }
  return ciSvg_(W, H, body);
}

function ciRow_(rand) {
  var k = rand();
  if (k < 0.4) {
    // I：1列に n こ、1こ分の長さ（直径か半径）から箱のよこを出す。答え 10〜99
    var n = ri_(rand, 2, 5), d = 2 * ri_(rand, Math.ceil(5 / n), Math.floor(49 / n));
    var give = rand() < 0.5 ? 'd' : 'r';
    return { t: 'I', q: ['はこの', 'よこは'], f: ['cm'], ans: { cm: n * d },
             tag: 'I:' + n + 'こ ' + (give === 'd' ? 'ちょっけい' + d : 'はんけい' + (d / 2)),
             fig: ciBox_(1, n, d, give, 'w') };
  }
  if (k < 0.7) {
    // J：箱のよこ L と個数 n から、1こ分の直径か半径を出す。答え 10〜20台
    var n2 = ri_(rand, 2, 4), wantR = rand() < 0.5;
    var d2 = wantR ? 2 * ri_(rand, 10, Math.floor(49 / n2)) : ri_(rand, 10, Math.floor(99 / n2));
    return { t: 'J', q: ['ボール1この', wantR ? 'はんけいは' : 'ちょっけいは'], f: ['cm'],
             ans: { cm: wantR ? d2 / 2 : d2 },
             tag: 'J:' + n2 + 'こ ' + (n2 * d2) + (wantR ? '→はんけい' : '→ちょっけい'),
             fig: ciBox_(1, n2, d2, 'box', null, n2 * d2) };
  }
  // K：たて rows × よこ cols に並べ、たてかよこを問う。直径で与える
  var rows = ri_(rand, 2, 3), cols = ri_(rand, 2, 4), side = rand() < 0.5 ? 'w' : 'h';
  var cnt = side === 'w' ? cols : rows;
  var d3 = ri_(rand, Math.ceil(10 / cnt), Math.floor(99 / cnt));
  return { t: 'K', q: ['はこの', side === 'w' ? 'よこは' : 'たては'], f: ['cm'], ans: { cm: cnt * d3 },
           tag: 'K:' + rows + 'x' + cols + ' ちょっけい' + d3 + (side === 'w' ? ' よこ' : ' たて'),
           fig: ciBox_(rows, cols, d3, 'd', side) };
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['circle'];

// ===== apps/grade3/decimal/Unit.gs =====
/** 小数TA。小数を整数化して生成し、浮動小数の丸め誤差を採点に持ち込まない。 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['decimal'] = {
  id: 'decimal',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '小数 タイムアタック！',
  shortTitle: '小数',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '小数 設定・分析',
  units: { 'こ': '' },
  modes: [
    { id: 1, name: '0.1の いくつ分', desc: '3.7 は 0.1 が 37こ' },
    { id: 2, name: '0.01の いくつ分', desc: '3.70 は 0.01 が 370こ' },
    { id: 3, name: '位の 数字', desc: '4.08 の 百分の一の位' },
    { id: 4, name: '10倍・100倍', desc: '0.36 × 10 をした数の 一の位' },
    { id: 5, name: '10分の1・100分の1', desc: '36 ÷ 100 をした数の 十分の一の位' }
  ],
  types: {
    countTenth: '0.1がいくつ', countHundredth: '0.01がいくつ',
    digitOnes: '一の位', digitTenth: '十分の一の位', digitHundredth: '百分の一の位',
    times10Ones: '10倍後の一の位', times10Tenth: '10倍後の十分の一の位',
    times100Tens: '100倍後の十の位', times100Ones: '100倍後の一の位',
    divide10Ones: '10分の1後の一の位', divide10Tenth: '10分の1後の十分の一の位',
    divide100Tenth: '100分の1後の十分の一の位',
    divide100Hundredth: '100分の1後の百分の一の位'
  },
  digitCap: {
    countTenth: { 'こ': 2 }, countHundredth: { 'こ': 3 },
    digitOnes: { '': 1 }, digitTenth: { '': 1 }, digitHundredth: { '': 1 },
    times10Ones: { '': 1 }, times10Tenth: { '': 1 },
    times100Tens: { '': 1 }, times100Ones: { '': 1 },
    divide10Ones: { '': 1 }, divide10Tenth: { '': 1 },
    divide100Tenth: { '': 1 }, divide100Hundredth: { '': 1 }
  },
  fieldsByType: { countTenth: ['こ'], countHundredth: ['こ'] },
  tips: 'いくつ分、位の数字、10倍・100倍とその逆を分けて見ると、つまずきを絞れます。<br>' +
    '初打鍵までの時間だけで理解を決めず、正答率と誤答も合わせて確認してください。',

  /** 百分の一を1とする整数を、末尾の0を保った小数にする。 */
  decimal_: function (n) {
    var whole = Math.floor(n / 100);
    var fraction = String(n % 100);
    if (fraction.length < 2) fraction = '0' + fraction;
    return whole + '.' + fraction;
  },

  /** 十分の一を1とする整数を、小数第1位まで表示する。 */
  tenth_: function (n) {
    return Math.floor(n / 10) + '.' + (n % 10);
  },

  gen: function (rand, mode) {
    var n, type, place, answer, factor;
    if (mode === 1) {
      n = ri_(rand, 10, 99);
      return { t: 'countTenth', q: [this.tenth_(n), 'は', '0.1 が'],
        f: ['こ'], ans: { 'こ': n }, tag: 'tenth:' + n };
    }
    if (mode === 2) {
      n = ri_(rand, 100, 999);
      return { t: 'countHundredth', q: [this.decimal_(n), 'は', '0.01 が'],
        f: ['こ'], ans: { 'こ': n }, tag: 'hundredth:' + n };
    }
    if (mode === 3) {
      n = ri_(rand, 100, 999);
      place = ri_(rand, 0, 2);
      type = ['digitOnes', 'digitTenth', 'digitHundredth'][place];
      answer = [Math.floor(n / 100), Math.floor(n / 10) % 10, n % 10][place];
      return { t: type, q: [this.decimal_(n), 'の',
        ['一の位の数字', '十分の一の位の数字', '百分の一の位の数字'][place]],
        f: [''], ans: { '': answer }, tag: 'digit:' + n + ':' + place };
    }
    if (mode === 4) {
      // 0.ab を10倍／100倍し、移動先の2つの位から一つを問う。
      n = ri_(rand, 10, 99);
      factor = pick_(rand, [10, 100]);
      place = ri_(rand, 0, 1);
      if (factor === 10) {
        type = place === 0 ? 'times10Ones' : 'times10Tenth';
      } else {
        type = place === 0 ? 'times100Tens' : 'times100Ones';
      }
      answer = place === 0 ? Math.floor(n / 10) : n % 10;
      return { t: type, q: [this.decimal_(n), '×', String(factor), 'をした数の',
        factor === 10 ? (place === 0 ? '一の位' : '十分の一の位')
                      : (place === 0 ? '十の位' : '一の位')],
        f: [''], ans: { '': answer }, tag: 'times:' + n + ':' + factor + ':' + place };
    }
    if (mode === 5) {
      // ab を10分の1／100分の1にし、移動先の2つの位から一つを問う。
      n = ri_(rand, 10, 99);
      factor = pick_(rand, [10, 100]);
      place = ri_(rand, 0, 1);
      if (factor === 10) {
        type = place === 0 ? 'divide10Ones' : 'divide10Tenth';
      } else {
        type = place === 0 ? 'divide100Tenth' : 'divide100Hundredth';
      }
      answer = place === 0 ? Math.floor(n / 10) : n % 10;
      return { t: type, q: [String(n), '÷', String(factor), 'をした数の',
        factor === 10 ? (place === 0 ? '一の位' : '十分の一の位')
                      : (place === 0 ? '十分の一の位' : '百分の一の位')],
        f: [''], ans: { '': answer }, tag: 'divide:' + n + ':' + factor + ':' + place };
    }
    throw new Error('小数: モードが不正です');
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['decimal'];

// ===== apps/grade3/divmod/Unit.gs =====
/**
 * Unit.gs — あまりのあるわり算（3年）
 *
 * 九九タイムアタックが測るのは「1回の想起の速さ」。
 * こちらが測るのは「あまりを出す手続きが1手で出るか、数え上げているか」。
 * 同じ児童を並べると「わり切れるわり算は速いのに、あまりが出ると遅い」が見える。
 *
 * ③が遅い児童がいても、現行の型だけでは原因が絞れない。
 * 九九の逆が出ないのか、上限つきの探索ができないのか、引き算で止まるのか、
 * 商とあまりの同時表記で落ちるのか——候補が4つあって弁別できない。
 * そこで手続きを分解し、1段階＝1モードにしてある。
 *
 *   ① くくのあな   四□32               九九の となえの 空き（積から、かけた数）
 *   ② 九九さがし   64まで ／ 七□□      こえない最大の九九（かけた数と積）
 *   ③ あといくつ   73−72 → 1           差を出す（あまりの決定）
 *   ④ ひとつなぎ   73÷8＝／八【九】【72】／73−72＝【1】  ②③を同じ数値で通す
 *   ⑤ あってる？   32÷9＝2あまり14      示された式を確かめて正しい答えを書く
 *   ⑥ わり算      32÷9                 あまりのあるわり算
 *
 * ④は2段組みで、1段目を正答するまで2段目を覚っておく。
 * 覚いが無いと「73−72」の72を先に読めてしまい、
 * 九九を探す手続きを飛ばして引き算だけで答えが出る。
 *
 * ①②は九九の唱えの形（「四八32」）で出し、埋める字を欄にしてある。
 * 「4のだん 32」と書くと、段と積を読んでから唱えに翻訳する一手が挟まる。
 * 唱えの形のまま出せば、探すもの（□）と唱えが同じ並びになる。
 * ①は積が示してあり埋めるのは かけた数だけ、②は上限だけが示してあり
 * かけた数と積の両方を埋める。差は「ぴったりの数」か「こえない数」かで、
 * その差がそのまま わり切れる場合とあまりが出る場合の差になる。
 *
 * ②の1行目は「64まで」だけにしてある。「いちばん大きい」は
 * モード名（こえない 九九さがし）と help が持つ。式の場に文を置くと、
 * 大きな字で2行に折り返して、探す対象の「七□□」が画面の下に押される。
 *
 * 混合モードは置いていない。モードは6つまで（児童の数字キー1〜6）で、
 * この6段階で枠が埋まるため。
 */

/**
 * 数字 → 漢数字。④の商の表示と、④の1段目に置く「わる数」の両方で使う。
 * 九九は唱えで覚えるので、「八 九 72」と漢数字で並べると唱え（はちく72）に重なる。
 * 「8 9 72」だと、かけ算の式にも読めて唱えに乗らない。
 */
var DM_KANJI = ['', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['divmod'] = {
  id: 'divmod',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: 'あまりのあるわり算 タイムアタック！',
  shortTitle: 'あまり',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: 'あまりのあるわり算 設定・分析',

  // 「遅い」は秒の閾値ではなく、同じ学年・同じ型の児童の分布と比べる（Core の slowBand_）。
  // 以前は単元で1つの slow_ms を⑤に合わせて持っていたため、①③は赤が出にくかった。

  /** 「あまり」は答えの欄のあいだに出る。q の中にも同じトークンで出す */
  units: { 'あまり': '' },

  /**
   * モードidは据え置いてある。①③を 5・6 にしたのは、既存の log / summary が
   * mode=1〜4 で記録済みで、idを振り直すと過去の行が別モードの記録に混ざるため。
   * 児童が見る番号は表示順（index.html の cardTop が idx+1 を振る）なので、
   * 配列を学習順に並べておけば画面では 1〜5 の連番になる。
   *
   * id=4 の「ぜんぶまぜ」は外した。枠が6つしかなく、分解した5段階で埋まる。
   * 保持の面では混合練習のほうがよい（docs/ADD_UNIT.md 7章）ので、
   * 混ぜたいときは⑤の「むせいげん」を型を絞らずに回す運用で代える。
   */
  modes: [
    { id: 5, name: 'くくの あな', desc: '四□32',
      help: '九九の となえに なるように、□に かずを 入れよう' },

    { id: 1, name: 'こえない 九九さがし', desc: '64まで ／ 七□□',
      needs: { mode: 5, tries: 3 },
      help: 'その かずを こえない、いちばん 大きい 九九。□は かける かずと こたえ' },

    { id: 6, name: 'あと いくつ', desc: '73−72',
      needs: { mode: 1, tries: 3 },
      help: 'ひいた のこりが、そのまま あまりに なる' },

    { id: 7, name: 'ひとつなぎ', desc: '73÷8＝ ／ 八□□ ／ 73−72＝□',
      needs: { mode: 6, tries: 3 },
      help: '上の くくが あったら、したの しきが 見える' },

    { id: 2, name: 'あってる？', desc: '32÷9＝2あまり14',
      needs: { mode: 7, tries: 3 },
      help: '上の しきを たしかめて、正しい こたえを 書こう' },

    { id: 3, name: 'あまりのある わり算', desc: '32÷9',
      needs: { mode: 2, tries: 3 } }
  ],

  /**
   * 分析の軸。段別（2〜9の段）に割らない。
   * 段の想起は九九タイムアタックが既に測っていて、ここで8列作ると二重計測になり、
   * weak_child が読めない幅になる。ここで見たいのは段ではなく手続きの段階。
   *
   * ④を「正しい式」と「誤りの式」に分けてあるのは、
   * 正しい式まで直してしまう過剰修正（あまりを見ずに解き直す子）を切り分けるため。
   */
  types: {
    K:  '①くくのあな',
    P:  '②九九さがし',
    D:  '③あといくつ',
    C:  '④ひとつなぎ',
    Jo: '⑤はんだん(正しい式)',
    Jx: '⑤はんだん(あまりが大)',
    R:  '⑥あまりのあるわり算'
  },

  /**
   * ①③は1打、⑤⑥は2打（商1桁＋あまり1桁）、②は3打（かける数1桁＋積2桁）、
   * ④は4打。モードの中では打鍵数が揃うので、モード内の児童間比較は成立する。
   * 揃わないのは型をまたいだときで、①③と②④⑤⑥を直接くらべてはいけない
   * （docs/ARCHITECTURE.md「自動判定と情報漏れ」。tips にも書いてある）。
   *
   * ①③の答えは必ず1桁。②のかける数は必ず1桁（積を2桁に絞ってあるので
   * かける数は2〜9）、積は必ず2桁なので、宣言と実際の桁数は食い違わない。
   */
  /**
   * 教師が調整する設定。最初のメニューの背景に敷く「成長する図形」（九九と同じ仕組み）。
   * 本番の正答を「標準の分数」（そのモードの1分あたり平均正答で割った値）に直して積み、
   * 無地 → 輪郭 → 学年の色 → 第二の色 と画面全体を覆うたびに次の層へ進む。
   * このサイトはペンローズ（5回対称：太い菱形と細い菱形）。色1＝太い菱形、色2＝細い菱形。
   * 表示だけに効き、出題にも採点にも関わらない。仕様の正本は design リポジトリの growing-figures/
   */
  defaults: {
    floor_on: 1,
    floor_per_answer: 0.75
  },
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '練習を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）。0.75 なら、1分20問の速さでおよそ6,000問（約5時間の練習）で全部そろう',
      min: 0.05, max: 10, step: 0.05 }
  ],

  /** 床の図形と第二の色。サイトごとに変える（台帳は design リポジトリの growing-figures/COLORS.md） */
  floorPattern: 'penrose',
  floorColor: 'sapphire',

  /** 育ちの倍率の既定（教師画面の全般設定で変えられる）。単元の仕上げの「あまりのある わり算」をいちばん練習させたいので2倍 */
  growWeights: { 3: 2 },

  digitCap: {
    K:  { 'かける': 1 },
    P:  { 'かける': 1, 'つみ': 2 },
    D:  { '': 1 },
    C:  { 'しょう': 1, 'つみ': 2, 'のこり': 1 },
    Jo: { 'あまり': 1, '': 1 },
    Jx: { 'あまり': 1, '': 1 },
    R:  { 'あまり': 1, '': 1 }
  },

  /**
   * 欄ごとの数字の字形。九九の唱えの位置にある欄だけ、打った数字を漢数字で描く。
   * ①②の「かける」と④の「しょう」がそれで、どちらも唱えの2字目に当たる。
   * 共通画面はこの表の意味を知らず、宣言された欄の数字を引き当てるだけ。
   *
   * 欄キー '' には宣言しないこと。③⑤⑥のあまりの欄が '' なので、
   * 宣言するとあまりまで漢数字になる。
   */
  glyph: { 'かける': DM_KANJI, 'しょう': DM_KANJI },

  /**
   * ④で目立たせる欄。商とあまり＝そのまま「73÷8」の答えになる2つだけを色で示し、
   * 途中の積（つみ）は白のままにする。手続きの断片と答えを見分けるため。
   *
   * 色は 4年の すみれ #8A6CE5（別学年の色をもう1色として使う決まり。Core.gs の GRADE_EXTRA_）。
   * 実測（check-palette.mjs、背景 #101728）：白との ΔE00 は最小 38.4、赤 #FF1A30 とは 41.0、
   * 3年のミントとは 3型で 13.9 に下がるが明るさの比 2.0 が残る。背景とのコントラスト 4.6。
   *
   * 色だけに意味を持たせない。色を宣言した欄は共通画面が下線も太くし、薄く塗るので、
   * 色相が潰れる見え方でも太さと塗りが残る。
   *
   * ①②の欄には宣言しない。この2つは全部の欄が答えで、分ける対象が無い。
   * 分けるもののないところに色を足すと、④の紫（途中の積と最終の答えを分ける）が
   * 何を指しているのか読めなくなる。
   */
  slotColor: { 'しょう': '#8A6CE5', 'のこり': '#8A6CE5' },

  /** 誤答を「3あまり5」の形で出す。欄キーがそのまま後ろに付く */
  fieldsByType: {
    K:  ['かける'],
    P:  ['かける', 'つみ'],
    D:  [''],
    C:  ['しょう', 'つみ', 'のこり'],
    Jo: ['あまり', ''],
    Jx: ['あまり', ''],
    R:  ['あまり', '']
  },

  tips:
    '<b>weak_child</b>：児童ごと・型ごとの平均想起時間(秒)。同じ学年・同じ型の児童の平均より標準偏差1つ分以上遅いと赤。<br>' +
    '測っているのは想起の速さではなく、あまりを出す手続きが1手で出るかどうか。<br>' +
    '⑥までの手続きを①〜④に分解してあるので、⑥が遅い原因をどこか1つに絞れる。<br><br>' +
    '・①が赤 → 九九の逆（積から、かけた数）が出ない。九九タイムアタックの段別を見る<br>' +
    '・①は緑で②が赤 → 逆は出るが、こえない最大をさがす手続きで止まっている<br>' +
    '・③が赤 → 引き算で止まっている。あまりの意味の前に、くり下がりの手当てが要る<br>' +
    '・①②③が緑で⑥が赤 → 部品はあるが、つなげて1手にできていない。④の反復へ<br>' +
    '・④で1段目のまちがいが多い → 部品は出るが、同じ数値で通すところで落ちている<br>' +
    '・⑤が⑥より遅い → 示された答えを確かめられず、一から解き直している<br>' +
    '・Jo（正しい式）だけ誤答が多い → あまりを見ずに直す過剰修正。「たしかめ」の指導へ<br>' +
    '・Jx（あまりが大）だけ誤答が多い → あまり＜わる数 が条件として入っていない<br>' +
    '・ゆらぎが大きい → 想起と数え上げを行き来している。手続きの短縮より想起の練習<br><br>' +
    '<b>型をまたいで秒数をくらべないこと。</b> 打つ数が型ごとに違う' +
    '（①③は1打、⑤⑥は2打、②は3打、④は4打）。差の打鍵ぶんは想起ではない。' +
    'くらべるのは同じ型の中の児童どうし、または同じ児童の同じ型の推移。<br>' +
    '赤は型ごとに学年の分布と比べて付くので、打つ数の違う型どうしでも赤の有無はくらべてよい。<br>' +
    '<b>④の秒数は1段目までしか測っていない。</b> 所要msは提示から最初の打鍵までなので、' +
    '2段目の引き算にかかった時間は入らない。④は連結の練習用で、引き算の速さは③で見る。',

  /**
   * 1問作る。
   *
   * ①の積と②の答えは2桁（10〜81）、③の答えは1桁（1〜8）、
   * ④⑤は商1桁・あまり1〜(わる数-1)、わられる数は2桁（10〜89）に揃えてある。
   *
   * あまり0（わり切れる）を④⑤で出さないのは2つ理由がある。
   * 1つは指導との整合で、3年ではわり切れるとき「あまり0」とは書かない。
   * もう1つは画面の仕様で、index.html は空欄を0として扱い、
   * 全欄が正解と一致した瞬間に自動送信する。あまり0の問題を出すと、
   * 商を打った時点（あまり欄は空＝0）で正解と一致してしまい、
   * あまりを書かせないまま次の問題へ進む。
   *
   * ①はわり切れる場合そのものだが、欄が1つで「あまり」が無いので
   * この事故は起きない。むしろ①と②を並べることで、
   * ぴったり分けられる場合と そうでない場合の差が型として見える。
   */
  gen: function (rand, mode) {
    if (mode === 5) return dmFactor_(rand);
    if (mode === 1) return dmSearch_(rand);
    if (mode === 6) return dmGap_(rand);
    if (mode === 7) return dmChain_(rand);
    if (mode === 2) return dmJudge_(rand);
    if (mode === 3) return dmDivide_(rand);
    // 知らないモードでは落とす。既定を⑤にすると、modes と gen が食い違ったときに
    // 「なぜか全部わり算が出る」という形でしか表に出ず、原因にたどり着けない。
    throw new Error('divmod: 知らないモード ' + mode);
  }
};

/**
 * ①「四□32」＝ 四八32 の となえの 2字目を埋める → 8（欄は漢数字で「八」と出る）。
 *
 * 唱えの形のまま出す。「4のだん　32」だと、段と積を読んでから唱えに翻訳する
 * 一手が挟まり、測っているものに翻訳の時間が乗る。
 * 欄が式の途中に入るので rows を使う（既定の経路は欄を右端にまとめてしまう）。
 * 覆いは要らないので veil は載せない。
 *
 * ②と同じ並び（漢数字の段 → 欄）にしてある。違いは、積が示してあるか
 * 上限だけが示してあるかで、その差が ぴったりの数（わり切れる）と
 * こえない数（あまりが出る）の対比になる。
 *
 * 積を2桁（10〜81）に絞るのは、1桁の積（二一2）が混ざると
 * 同じ型の中で難度が割れるため。答えは必ず1桁なので桁数は漏れない。
 */
function dmFactor_(rand) {
  var a = ri_(rand, 2, 9);                               // だん
  var b = ri_(rand, Math.ceil(10 / a), 9);               // かけた数＝答え（積を2桁に）
  return {
    t: 'K',
    q: [DM_KANJI[a], '□', String(a * b)],                // 記録用。画面は rows で描く
    rows: [[DM_KANJI[a], '_', String(a * b)]],
    f: ['かける'], ans: { 'かける': b },
    tag: 'K' + a + '*' + b
  };
}

/**
 * ②「64まで ／ 七□□」＝ 64 をこえない 七の段の九九のうち いちばん大きいもの
 * → 七九63（欄は「九」と「63」）。
 *
 * ①から変えたのは、埋める字を1つ増やしたところ。
 * 積だけを書かせると、九九の唱えを通さずに「64に近い7の倍数」を
 * 引き算で当てにいく経路が残る。かける数を先に置くと、唱えを通す順になり、
 * 主指標（提示から初打鍵まで）が「何をかけるか」の決定時刻を指す。
 * これは④の1段目（八□□）と同じ形で、②が④の部品であることが見た目で伝わる。
 *
 * 1行目は「64まで」だけ。「いちばん大きい」はモード名と help が持つ
 * （式の場は字が大きく、文を置くと折り返して問題本体が下へ押される）。
 *
 * 基準数は必ず「その段の倍数ではない数」にする（dmFit_ の あまりが1以上）。
 * 倍数を出すと、教科書の「64より小さい」と手続き上の「64以下」で答えが割れ、
 * 同じ問題文が2通りに読めてしまう。
 */
function dmSearch_(rand) {
  var x = dmFit_(rand);
  return {
    t: 'P',
    q: [String(x.n), 'まで', DM_KANJI[x.a], '□', '□'],   // 記録用。画面は rows で描く
    rows: [
      [String(x.n), 'まで'],
      [DM_KANJI[x.a], '_', '_']
    ],
    f: ['かける', 'つみ'], ans: { 'かける': x.b, 'つみ': x.p },
    tag: x.n + '<' + x.a
  };
}

/**
 * ④「73÷8＝ ／ 八 □ □ ／ 73−72＝□」＝ 商・積・あまりを、同じ数値のまま順に通す。
 *
 * 0段目は解いている式そのもの。欄が無いので覆いはかからず、最後まで出したままにする。
 * 何の問題を解いているかが見えていないと、下の2段が手続きの断片にしか見えない。
 * 1段目は九九の唱え。わる数（八）は出してあり、児童が埋めるのは
 * かけた数（九＝商）と答え（72＝積）。商だけ漢数字で出るのは glyph の宣言による。
 * 2段目は覆いの下にあり、1段目を両方とも正解するまで見えない（veil: 2）。
 *
 * 覆いが要るのは、2段目に「73−72」と書いてあるため。
 * 先に読めてしまうと、九九を探す手続きを飛ばして引き算だけで答えが出る。
 * ②と③を別々に通せる児童が、つなげて通せるかを見るのがこの型の目的なので、
 * 順番を飛ばせる状態にすると測るものが変わる。
 *
 * 値域は②と同じ dmFit_。積を2桁に揃えてあるので、
 * 「つみ」の欄は常に2桁で、宣言した桁数と食い違わない。
 */
function dmChain_(rand) {
  var x = dmFit_(rand);
  return {
    t: 'C',
    q: [String(x.n), '÷', String(x.a)],
    rows: [
      [String(x.n), '÷', String(x.a), '='],
      [DM_KANJI[x.a], '_', '_'],
      [String(x.n), '-', String(x.p), '=', '_']
    ],
    veil: 2,
    f: ['しょう', 'つみ', 'のこり'],
    ans: { 'しょう': x.b, 'つみ': x.p, 'のこり': x.r },
    tag: 'C' + x.n + '/' + x.a
  };
}

/**
 * ②④が共有する値域。わる数 2〜9、積は2桁（10〜81）、
 * あまり 1〜(わる数−1)、わられる数 11〜89。
 *
 * 基準数は必ず「その段の倍数ではない数」になる（あまりが1以上だから）。
 * 倍数を出すと、教科書の「29より小さい」と手続き上の「29以下」で答えが割れ、
 * 同じ問題文が2通りに読めてしまう。
 *
 * 積を2桁に絞ってあるので、商は必ず1桁になる（積が2桁になる最小の
 * かける数が2以上のため）。④の桁数の宣言はこれに依っている。
 */
function dmFit_(rand) {
  var a = ri_(rand, 2, 9);
  var b = ri_(rand, Math.ceil(10 / a), 9);
  var r = ri_(rand, 1, a - 1);
  return { a: a, b: b, r: r, p: a * b, n: a * b + r };
}

/**
 * ③「73−72」＝ 1。②で見つけた積を引いて、あまりを出す段階。
 *
 * ただの2桁−2桁ではなく、④⑤に実際に出てくる組だけを引く。
 * 引かれる数は わられる数、引く数は その段の こえない最大の積で、
 * 差は必ず 1〜(わる数−1)＝1〜8 になる。くり下がりのある組（42−35）も
 * そのまま出る。ここで止まる児童は、あまりの意味以前に引き算で止まっている。
 */
function dmGap_(rand) {
  var x = dmParts_(rand);
  return {
    t: 'D',
    q: [String(x.n), '-', String(x.a * x.b)],
    f: [''], ans: { '': x.r },
    tag: x.n + '-' + (x.a * x.b)
  };
}

/**
 * ④示された式を確かめて、正しい商とあまりを書く。
 *
 * ○×の2択にしていない。スコアは正答数だけで誤答に減点が無く、
 * miss_limit 回まちがえると正答が出る作りなので、2択は連打が最適戦略になり、
 * 順位と weak_child の想起時間が同時に壊れる。
 *
 * 誤りは「商が1小さく、あまりが わる数だけ大きい」の1種類だけ。
 * 商を1大きくするとあまりが負になるので、3年の範囲で作れる誤りはこの向きしかない。
 * 正しい式を3問に1問まぜ、「いつも直せばよい」戦略を潰す。
 */
function dmJudge_(rand) {
  var x = dmParts_(rand);
  var ok = (ri_(rand, 1, 3) === 1);
  var sb = ok ? x.b : x.b - 1;                           // 示された商
  var sr = ok ? x.r : x.r + x.a;                         // 示されたあまり
  return {
    t: ok ? 'Jo' : 'Jx',
    q: [String(x.n), '÷', String(x.a), '=', String(sb), 'あまり', String(sr)],
    f: ['あまり', ''], ans: { 'あまり': x.b, '': x.r },
    tag: x.n + '/' + x.a + '>' + sb + 'a' + sr
  };
}

/** ⑤あまりのあるわり算 */
function dmDivide_(rand) {
  var x = dmParts_(rand);
  return {
    t: 'R',
    q: [String(x.n), '÷', String(x.a)],
    f: ['あまり', ''], ans: { 'あまり': x.b, '': x.r },
    tag: x.n + '/' + x.a
  };
}

/**
 * ③④⑤が共有する値域。わる数 2〜9、商 2〜9、あまり 1〜(わる数-1)、
 * わられる数は2桁（10〜89）。
 * 商が2以上なのは、④の誤り式（商を1小さくする）が作れるようにするため。
 */
function dmParts_(rand) {
  var a = ri_(rand, 2, 9);
  var r = ri_(rand, 1, a - 1);
  var b = ri_(rand, Math.max(2, Math.ceil((10 - r) / a)), 9);
  return { a: a, b: b, r: r, n: a * b + r };
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['divmod'];

// ===== apps/special/factor/Unit.gs =====
/** 素因数分解。学年に属さない特殊枠。出題・再採点の正本。 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['factor'] = {
  id: 'factor', category: 'special', grade: null,
  title: '素因数分解タイムアタック！',
  // 児童メニューのタイトルのふりがな。[漢字, 読み] か、読みの要らない文字列を並べる（つなぐと title と同じ文字列になる）
  titleRuby: [['素','そ'],['因','いん'],['数','すう'],['分','ぶん'],['解','かい'],'タイムアタック！'], teacherTitle: '素因数分解 設定・分析',
  units: {}, answerOrder: 'unordered',
  interaction: { kind: 'prime-division', keys: factorPrimes_(179) },   // 既定。今は全モードが keys を持つ（そのモードに出る素数の上限までのキーだけ出す）
  modes: [
    { id: 1, name: '16まで', desc: '4〜16の合成数', diagram: true, keys: factorPrimes_(7) },
    { id: 2, name: '九九まで', desc: '九九に現れる合成数', diagram: true, keys: factorPrimes_(7) },
    { id: 3, name: '360まで(素数〜13)', desc: '360までの合成数で、素因数が2・3・5・7・11・13だけのもの', diagram: true, keys: factorPrimes_(13) },
    { id: 4, name: '360まで(素数〜97)', desc: '360までの合成数で、最大の素因数が97以下のもの', diagram: true, keys: factorPrimes_(97) },
    // 画面では5・6番目。id 5・6 は旧「図なし」の記録をそのまま引き継ぐために図なし側へ回したので、7・8にする。
    // 1024＝2の10乗は、このモードで最も長い分解（因数10個）
    { id: 7, name: '1024まで(素数〜13)', desc: '1024までの合成数で、素因数が2・3・5・7・11・13だけのもの', diagram: true, keys: factorPrimes_(13) },
    { id: 8, name: '1024まで(素数〜97)', desc: '1024までの合成数で、最大の素因数が97以下のもの', diagram: true, keys: factorPrimes_(97) },
    // 図なし。pair のモードと同じ出題範囲・同じ公開設定で、記録だけ分ける。メニューでは左下の切り替えで出す。
    // 5・6 は旧モード5「九九まで（図なし）」・旧モード6「360まで（図なし）」の id。既存の記録をそのまま使う
    { id: 11, name: '16まで（図なし）', desc: 'モード1と同じ出題範囲', diagram: false, pair: 1, keys: factorPrimes_(7) },
    { id: 5, name: '九九まで（図なし）', desc: 'モード2と同じ出題範囲', diagram: false, pair: 2, keys: factorPrimes_(7) },
    { id: 13, name: '360まで(素数〜13)（図なし）', desc: 'モード3と同じ出題範囲', diagram: false, pair: 3, keys: factorPrimes_(13) },
    { id: 6, name: '360まで(素数〜97)（図なし）', desc: 'モード4と同じ出題範囲', diagram: false, pair: 4, keys: factorPrimes_(97) },
    { id: 17, name: '1024まで(素数〜13)（図なし）', desc: 'モード7と同じ出題範囲', diagram: false, pair: 7, keys: factorPrimes_(13) },
    { id: 18, name: '1024まで(素数〜97)（図なし）', desc: 'モード8と同じ出題範囲', diagram: false, pair: 8, keys: factorPrimes_(97) }
  ],
  // 正答回数による段階解放の閾値（画面の番号 2〜6）。教師画面のクラス設定で「段階解放」を入れたクラスだけに効く。
  // 図なしは相方の閾値に従う
  nUnlock: { 2: 20, 3: 40, 4: 80, 7: 160, 8: 320 },
  // 図なしは図形の育ちを3倍にする（倍率の上限。教師画面の全般設定で変えられる）
  growWeights: { 11: 3, 5: 3, 13: 3, 6: 3, 17: 3, 18: 3 },
  types: factorTypes_(),
  digitCap: factorCaps_(),
  // メニューの背景の床は使わない（menuFigure の「正答回数の図」に置き換え）。床の表示・育ちの設定欄は置かない
  defaults: {},
  settings: [],
  floorPattern: 'factor720', floorColor: 'amethyst',
  /** メニューの背景の図形の代わりに、モードの左へ「正答回数の数の図」（素因数で入れ子にした円）を出す。
   *  正答回数＝モードごとの本番の正答 × 育ちの倍率（小数点以下切り捨て）の合計。10000で止める */
  menuFigure: 'factor',
  tips: '図あり・図なしは別モード（5・6・11・13・17・18が図なし。5・6は旧「図なし」の記録を引き継ぐ）で記録します。公開は図ありのモードの設定に従います。初打鍵は最初の素数を選ぶまでの時間で、分解全体の想起時間ではありません。完成時間には素数キーの選択・縦スクロール・複数回の入力が含まれます。型は素因数の個数（重複を含む）です。',
  fmtAnswer: function (type, vals) { return vals.filter(function(v){ return Number(v) > 0; }).join(' × '); },
  gen: function (rand, mode) {
    var pool = factorPool_(mode);
    return factorItem_(pool[Math.floor(rand() * pool.length)], mode);
  },
  // 同じ問題は一巡するまで再出題しない。rand は署名されたシード由来。
  queue: function (rand, mode, count) {
    var out = [], last = 0;
    while (out.length < count) {
      var bag = factorPool_(mode).slice();
      for (var i = bag.length - 1; i > 0; i--) {
        var j = Math.floor(rand() * (i + 1)), v = bag[i]; bag[i] = bag[j]; bag[j] = v;
      }
      if (bag[0] === last) { var t = bag[0]; bag[0] = bag[1]; bag[1] = t; }
      for (var k = 0; k < bag.length && out.length < count; k++) out.push(factorItem_(bag[k], mode));
      last = bag[bag.length - 1];
    }
    return out;
  }
};
// UNIT の宣言より前に評価されるよう、変数ではなく関数で持つ
function factorModes_() { return [1, 2, 3, 4, 7, 8, 11, 5, 13, 6, 17, 18]; }
/** 図なしのモードを、出題範囲の元になる図ありのモードに写す */
function factorBase_(mode) { return { 11: 1, 5: 2, 13: 3, 6: 4, 17: 7, 18: 8 }[mode] || Number(mode); }
function factorPrimes_(max) {
  var out = [];
  for (var n = 2; n <= max; n++) {
    var ok = true;
    for (var d = 2; d * d <= n; d++) if (n % d === 0) { ok = false; break; }
    if (ok) out.push(n);
  }
  return out;
}
function factorParts_(n) {
  var out = [];
  for (var p = 2; p * p <= n; p++) while (n % p === 0) { out.push(p); n /= p; }
  if (n > 1) out.push(n);
  return out;
}
function factorPool_(mode) {
  var base = factorBase_(mode);
  var max = {1:16, 2:81, 3:360, 4:360, 7:1024, 8:1024}[base], maxP = {3:13, 4:97, 7:13, 8:97}[base] || 0;
  if (!max) throw new Error('不正なモード');
  var out = [], kuku = base === 2;
  for (var n = 4; n <= max; n++) {
    var parts = factorParts_(n);
    if (parts.length < 2) continue;
    if (maxP && parts[parts.length - 1] > maxP) continue;   // 大きな素数を因数に持つ数は出さない
    if (kuku) {
      var inTable = false;
      for (var a = 1; a <= 9; a++) if (n % a === 0 && n / a <= 9) { inTable = true; break; }
      if (!inTable) continue;
    }
    out.push(n);
  }
  return out;
}
function factorItem_(n, mode) {
  var parts = factorParts_(n), f = [], ans = {};
  parts.forEach(function(p, i){ var key = 'p' + i; f.push(key); ans[key] = p; });
  return { t: 'm' + mode + 'p' + Math.min(6, parts.length), q: [String(n)], f: f, ans: ans, tag: String(n) };
}
function factorCaps_() {
  var out = {};
  factorModes_().forEach(function (m) { out[m] = {}; for (var i = 0; i < 10; i++) out[m]['p' + i] = 3; });
  return out;
}

function factorTypes_() {
  var out = {}, names = { 1: '16まで', 2: '九九まで', 3: '360まで(素数〜13)', 4: '360まで(素数〜97)', 7: '1024まで(素数〜13)', 8: '1024まで(素数〜97)' };
  // 実際に出題される型だけを宣言する（出ない型を宣言すると教師画面に「宣言だけ残っている」注意が出る）
  factorModes_().forEach(function (m) { factorPool_(m).forEach(function(n){ var p=Math.min(6,factorParts_(n).length); var b=factorBase_(m); out['m'+m+'p'+p]=names[b]+(b!==m?'（図なし）':'')+'・'+p+(p===6?'個以上':'個')+'の素因数'; }); });
  return out;
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['factor'];

// ===== apps/grade2/hiku/Unit.gs =====
/**
 * ひきざん あんざんTA。中身は2けたの筆算で、画面も筆算の形に並べる。
 * 児童には暗算の練習として出す。答えは一の位から打つ（f の順＝打つ順。画面の並びは rows の '_0' '_1'）。
 *
 * 頭の中で位ごとに引くやり方は、くり下がりで「大きい数から小さい数を引く」誤り（52−37=25）を
 * 生みやすいと報告されている（Beishuizen 1993, JRME 24(4)）。誤答明細でこの形が出ていないかを見る。
 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['hiku'] = {
  id: 'hiku',
  grade: 2,                 // 学習指導要領 2年 A(2) 2位数の加法の逆の減法。置き場 apps/grade2/ と一致させる
  title: '暗算(ひき算) タイムアタック！',
  shortTitle: 'ひき算',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '暗算(ひき算) 設定・分析',

  /**
   * 教師が調整する設定。最初のメニューの背景に敷く「成長する図形」。このサイトはくり下がりの三角（三角のマスごとに m−j の筆算。くり下がるマスが第二の色）。
   * 本番の正答を「標準の分数」に直して積み、無地 → 輪郭 → 学年の色 → 第二の色 と育つ。表示だけで、出題にも採点にも関わらない。
   */
  defaults: { limit_sec: 60, floor_on: 1, floor_per_answer: 0.75 },
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）',
      min: 0.05, max: 10, step: 0.05 }
  ],
  /** 床の図形と第二の色（台帳は design リポジトリの growing-figures/COLORS.md） */
  floorPattern: 'borrow',
  floorColor: 'garnet',

  // 筆算の形の答えを、右（一の位）から打つか左から打つか、児童がすうじキーせっていで選べる（index.html の COLDIR）
  colDir: true,
  units: {},
  modes: [
    { id: 1, name: '1けたの くりさがり', desc: '16−9' },
    { id: 2, name: 'くりさがり なし', desc: '87−52（筆算の形）',
      needs: { mode: 1, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 3, name: 'くりさがり', desc: '52−37',
      needs: { mode: 2, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 4, name: 'こたえが 1けた・0の ある かず', desc: '52−47 ／ 60−24',
      needs: { mode: 3, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 5, name: 'ぜんぶ いり', desc: '1〜4 を同じ割合で',
      needs: { mode: 4, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true }
  ],
  types: { K: '1けた くりさがり', D: 'くりさがりなし', E: 'くりさがり', F: 'こたえ1けた・0のある数' },

  // 1けたは答えが必ず1けた（1〜9）。2けたは十・一の欄が毎回2つ
  digitCap: { K: { '': 1 }, D: { '一': 1, '十': 1 }, E: { '一': 1, '十': 1 }, F: { '一': 1, '十': 1 } },

  tips: '型Eと型Fの誤答を見てください。52−38 なら、「大きい数から小さい数を引く」は 26、' +
    '「くりさがりを忘れる（十の位を1へらさない）」は 24 になります（正しくは 14）。<br>' +
    '型K（1けた）が遅い児童は、2けたより先に1けたを練習させてください。<br>' +
    '初打鍵までの時間は「一の位を出すまで」の時間です。',

  fmtAnswer: function (type, vals) {
    if (type === 'K') return vals.join('');
    return String(Number(vals[1] || 0) * 10 + Number(vals[0] || 0));
  },

  gen: function (rand, mode) {
    var t = mode === 5 ? pick_(rand, ['K', 'D', 'E', 'F']) : ['', 'K', 'D', 'E', 'F'][mode];
    if (!t) throw new Error('ひきざん: モードが不正です');
    if (t === 'K') {          // 10〜18 − 1けた で、一の位からは引けないもの
      var x = ri_(rand, 0, 8), y = ri_(rand, x + 1, 9);
      return { t: 'K', q: [String(10 + x), '-', String(y)], f: [''], ans: { '': 10 + x - y }, tag: 'K' + (10 + x) + '-' + y };
    }
    var a1, a0, b1, b0;
    if (t === 'D') {          // 一の位はそのまま引ける。十の位は ひく数より大きい（答えは2けた）
      a0 = ri_(rand, 0, 9); b0 = ri_(rand, 0, a0);
      a1 = ri_(rand, 2, 9); b1 = ri_(rand, 1, a1 - 1);
    } else if (t === 'E') {   // くりさがり。ひかれる数の一の位は0でなく、答えは2けた
      a0 = ri_(rand, 1, 8); b0 = ri_(rand, a0 + 1, 9);
      a1 = ri_(rand, 3, 9); b1 = ri_(rand, 1, a1 - 2);
    } else if (rand() < 0.5) { // F：答えが1けた（52−47 ／ 58−52）
      a1 = ri_(rand, 2, 9);
      if (rand() < 0.5) { a0 = ri_(rand, 0, 8); b0 = ri_(rand, a0 + 1, 9); b1 = a1 - 1; }
      else { a0 = ri_(rand, 1, 9); b0 = ri_(rand, 0, a0 - 1); b1 = a1; }
    } else {                  // F：ひかれる数の一の位が0（60−24）。答えは2けた
      a0 = 0; b0 = ri_(rand, 1, 9);
      a1 = ri_(rand, 3, 9); b1 = ri_(rand, 1, a1 - 2);
    }
    var a = a1 * 10 + a0, b = b1 * 10 + b0, d = a - b;
    return {
      t: t, q: [String(a), '-', String(b)],
      rows: [['', String(a1), String(a0)], ['-', String(b1), String(b0)], ['', '_1', '_0']],
      col: true,
      f: ['一', '十'], ans: { '一': d % 10, '十': Math.floor(d / 10) },
      tag: t + a + '-' + b
    };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['hiku'];

// ===== apps/grade3/kakehissan/Unit.gs =====
/**
 * かけ算の筆算(1けた) タイムアタック。3年「1けたをかけるかけ算の筆算」（11時間）。
 * (何十・何百)×(1位数)、(2位数)×(1位数)、(3位数)×(1位数) を筆算の形に並べて出す。
 *
 * 答えは筆算と同じく一の位から打つ（f の順＝打つ順。画面の並びは rows の '_0' '_1' … が決める）。
 * colDir: true なので、児童が「すうじキーせってい」で左から打つ（ふつうの数の順）にも切り替えられる。
 *
 * 欄の数は型で固定する（2けた×1けた は百・十・一の3欄、3けた×1けた と 何百×1けた は千・百・十・一の4欄）。
 * 実際の答えの桁数で欄を減らすと、欄の数が答えの大きさのヒントになる（docs/ADD_UNIT.md 3章）。
 * 上の位が 0 の欄は空けたまま「こたえあわせ」でよい（空欄は 0 とみなす。Core の match_）。
 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['kakehissan'] = {
  id: 'kakehissan',
  grade: 3,                 // 学習指導要領 3年 A(3) 2位数や3位数に1位数をかける乗法。置き場 apps/grade3/ と一致させる
  title: 'かけ算の筆算(1けた) タイムアタック！',
  shortTitle: 'かけ筆算',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: 'かけ算の筆算(1けた) 設定・分析',

  defaults: { limit_sec: 60, floor_on: 1, floor_per_answer: 0.75 },
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）',
      min: 0.05, max: 10, step: 0.05 }
  ],
  /** 床の図形と第二の色（台帳は design リポジトリの growing-figures/COLORS.md。3年の他サイトと図形を変える） */
  floorPattern: 'kake1',   // かけ算の渦（1けた・腕1本）。2けたをかけるサイトは kake2（腕2本）で一組
  floorColor: 'amethyst',

  // 筆算の形の答えを、右（一の位）から打つか左から打つか、児童がすうじキーせっていで選べる（index.html の COLDIR）
  colDir: true,
  units: {},
  modes: [
    { id: 1, name: 'なんじゅう・なんびゃく', desc: '20×3 ／ 300×4（第1時。筆算でなく ふつうの式）',
      help: 'うったら こたえあわせ', enterKey: true },
    { id: 2, name: '2けた くりあがり なし', desc: '12×4（第2・3時）',
      needs: { mode: 1, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 3, name: '2けた くりあがり', desc: '24×3 ／ 32×4 ／ 43×6（第4〜6時）',
      needs: { mode: 2, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 4, name: '3けた', desc: '212×3 ／ 387×4 ／ 406×7（第8・9時）',
      needs: { mode: 3, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 5, name: 'ぜんぶ いり', desc: '1〜4 を同じ割合で',
      needs: { mode: 4, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    // 暗算（教科書の「暗算」の小単元）。2けた×1けたを ふつうの式で出し、答えは200まで。
    // 200 にする理由：百の位が0か1に収まり、「何十×□」と「ばら×□」の和をとる最後のたし算が軽い。
    // 100 だと ×6〜×9 が各2〜6通りしか残らず九九の段が偏る。300 では百の位が2になり頭の中で持つ数が増える。
    { id: 6, name: 'あんざん', desc: '12×4 ／ 24×8（2けた×1けた、こたえは200まで。ふつうの式）',
      needs: { mode: 3, tries: 3 }, help: 'うったら こたえあわせ', enterKey: true }
  ],
  types: {
    N: '何十×1けた', M: '何百×1けた',
    A: '2けた くりあがりなし', B: '一の位から くりあがり', C: '百の位へ くりあがり', D: 'くりあがり2回',
    E: '3けた くりあがりなし', F: '3けた くりあがり', G: '3けた 空位（十の位が0）',
    H: 'あんざん くりあがりなし', I: 'あんざん 一の位から くりあがり', J: 'あんざん 百の位へ くりあがり'
  },

  // 欄は各1けた。欄の数は型で決まり、答えの大きさでは変わらない
  digitCap: {
    N: { '': 3 },                     // 何十×1けた はふつうの式。答えは最大 90×9=810 の3けた
    A: { '一': 1, '十': 1, '百': 1 }, B: { '一': 1, '十': 1, '百': 1 },
    C: { '一': 1, '十': 1, '百': 1 }, D: { '一': 1, '十': 1, '百': 1 },
    M: { '': 4 },                     // 何百×1けた。最大 900×9=8100 の4けた
    E: { '一': 1, '十': 1, '百': 1, '千': 1 }, F: { '一': 1, '十': 1, '百': 1, '千': 1 },
    G: { '一': 1, '十': 1, '百': 1, '千': 1 },
    H: { '': 3 }, I: { '': 3 }, J: { '': 3 }   // あんざん。答えは200までの3けた
  },

  tips: '型B〜D・F・Gの誤答を見てください。24×3 なら、「くりあがりを たし忘れる」は 62、' +
    '「くりあがりの数を先に たしてから かける」（(2+1)×3）は 92 になります（正しくは 72）。<br>' +
    '406×7 で 322 は「空位の0を飛ばして 46×7 と計算した」誤りです（指導書は 282 も誤答例に挙げています）。<br>' +
    '型N・Mが遅い児童は九九の想起から遅い可能性があります。九九TAの記録と合わせて見てください。<br>' +
    '初打鍵までの時間は、右から打つ設定では「一の位を出すまで」、左から打つ設定では「いちばん上の位を出すまで」の時間です（同じ児童でも設定で意味が変わります）。',

  // 誤答明細は欄の順（一/十/百/千）で届く。教師には普通の数で見せる
  fmtAnswer: function (type, vals) {
    if (type === 'N' || type === 'M' || type === 'H' || type === 'I' || type === 'J') return vals.join('');
    var s = 0;
    for (var i = vals.length - 1; i >= 0; i--) s = s * 10 + Number(vals[i] || 0);
    return String(s);
  },

  gen: function (rand, mode) {
    if (mode === 6) return kakeAnzan_(rand);
    var pools = { 1: ['N', 'M'], 2: ['A'], 3: ['B', 'C', 'D'], 4: ['E', 'F', 'G'] };
    var t;
    if (mode === 5) {
      // モード1〜4を同じ割合で選び、その中で型を選ぶ
      t = pick_(rand, pools[pick_(rand, [1, 2, 3, 4])]);
    } else if (pools[mode]) {
      t = pick_(rand, pools[mode]);
    } else {
      throw new Error('かけ算の筆算: モードが不正です');
    }

    var b = ri_(rand, 2, 9), d;   // d：かけられる数の位（d[0]=一の位）
    if (t === 'N') d = [0, ri_(rand, 1, 9)];
    else if (t === 'M') d = [0, 0, ri_(rand, 1, 9)];
    else {
      // 条件を満たすまで引き直す（どの型も満たす組が多く、数回で当たる）
      for (var guard = 0; guard < 500; guard++) {
        b = ri_(rand, 2, 9);
        if (t === 'A' || t === 'B' || t === 'C' || t === 'D') d = [ri_(rand, 1, 9), ri_(rand, 1, 9)];
        else if (t === 'G') d = [ri_(rand, 1, 9), 0, ri_(rand, 1, 9)];
        else d = [ri_(rand, 1, 9), ri_(rand, 1, 9), ri_(rand, 1, 9)];
        if (kakeKind_(d, b) === t) break;
      }
      if (kakeKind_(d, b) !== t) throw new Error('かけ算の筆算: 型 ' + t + ' の問題が作れません');
    }

    if (t === 'N' || t === 'M') {
      // 第1時は「10や100のいくつ分」で九九に帰着させる。筆算の形にせず、ふつうの式で出す
      var a0 = d[d.length - 1] * Math.pow(10, d.length - 1);
      return { t: t, q: [String(a0), '×', String(b)], f: [''], ans: { '': a0 * b }, tag: t + a0 + 'x' + b };
    }
    var a = 0;
    for (var i = d.length - 1; i >= 0; i--) a = a * 10 + d[i];
    var p = a * b;
    var n = (t === 'N' || t === 'A' || t === 'B' || t === 'C' || t === 'D') ? 3 : 4;   // 答えの欄の数
    var keys = ['一', '十', '百', '千'].slice(0, n), ans = {};
    keys.forEach(function (k, j) { ans[k] = Math.floor(p / Math.pow(10, j)) % 10; });

    // 升目は左から [演算子, (千,) 百, 十, 一]。かけられる数・かける数・答えを位でそろえる
    var row1 = [''], row2 = ['×'], row3 = [''];
    for (var c = n - 1; c >= 0; c--) {
      row1.push(c < d.length ? String(d[c]) : '');
      row2.push(c === 0 ? String(b) : '');
      row3.push('_' + c);
    }
    return {
      t: t, q: [String(a), '×', String(b)],
      rows: [row1, row2, row3],
      col: true,
      f: keys, ans: ans,
      tag: t + a + 'x' + b
    };
  }
};

/** かけられる数の位 d（一の位から）とかける数 b から、型を決める（gen の棄却法と検査で使う） */
function kakeKind_(d, b) {
  var c = 0, carries = [];
  for (var i = 0; i < d.length; i++) {
    var v = d[i] * b + c;
    carries.push(v >= 10);
    c = Math.floor(v / 10);
  }
  var any = carries.some(function (x) { return x; });
  if (d.length === 2) {
    if (!carries[0] && !carries[1]) return 'A';
    if (carries[0] && !carries[1]) return 'B';
    if (!carries[0] && carries[1]) return 'C';
    return 'D';
  }
  if (d[1] === 0) return any ? 'G' : 'E0';   // 空位でくりあがり無しは出さない
  return any ? 'F' : 'E';
}

/**
 * あんざん（モード6）。かける数を2〜9から等確率で選び、その段で答えが200以下になる
 * かけられる数（11〜99、何十は除く。何十はモード1）から等確率で選ぶ。
 * 先に積≦200の組全体から選ぶと ×2 が3分の1を占めるため、段を先に決める。
 */
var KAKE_ANZAN_MAX = 200;
function kakeAnzan_(rand) {
  var b = ri_(rand, 2, 9), cand = [];
  for (var a = 11; a * b <= KAKE_ANZAN_MAX && a <= 99; a++) if (a % 10) cand.push(a);
  var a1 = pick_(rand, cand), p = a1 * b;
  var k = kakeKind_([a1 % 10, Math.floor(a1 / 10)], b);   // A/B/C/D
  var t = k === 'A' ? 'H' : (k === 'C' ? 'J' : 'I');      // D（2回）も一の位からのくりあがりとして I に入れる
  return { t: t, q: [String(a1), '×', String(b)], f: [''], ans: { '': p }, tag: t + a1 + 'x' + b };
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['kakehissan'];

// ===== apps/grade3/kuku/Unit.gs =====
/**
 * Unit.gs — 九九・わり算
 *
 * Core.gs が期待する形に合わせるだけ。共通の仕組みには触れない。
 */

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['kuku'] = {
  id: 'kuku',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '九九表タイムアタック！',
  shortTitle: '九九表',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '九九トレーニング 設定・分析',

  /** 答えが整数1つなので単位は出ない */
  units: {},

  /** どのモードを児童に見せるかは、教師がクラスごとに指定する（class_config） */
  modes: [
    { id: 1, name: 'かけ算 9×9',  desc: '2×6 のような九九' },
    { id: 2, name: 'かけ算 9×16', desc: '9×14 まで広げる' },
    { id: 3, name: 'わり算 9×9',  desc: '48÷6 のようなわり切れるわり算' },
    { id: 4, name: 'わり算 9×16', desc: '126÷9 まで広げる' }
  ],

  /** 分析の軸。段ごとに見る */
  types: {
    x1: '1の段', x2: '2の段', x3: '3の段', x4: '4の段', x5: '5の段',
    x6: '6の段', x7: '7の段', x8: '8の段', x9: '9の段'
  },

  tips:
    '<b>weak_child</b>：児童ごと・段ごとの平均想起時間(秒)。同じ学年の児童の平均より標準偏差1つ分以上遅いと赤。<br>' +
    '九九は既習なので正答率では差が出ない。差が出るのは想起の速さ。<br><br>' +
    '・同じ段がかけ算・わり算の両方で赤 → 想起そのものが未定着<br>' +
    '・わり算だけ赤 → 逆算への変換が課題<br>' +
    '・全段が均等に赤 → 打鍵速度か閾値設定を疑う（下の桁数差は補正済み）<br>' +
    '・誤答計だけ突出 → 当てずっぽう連打を疑い、log の ms を確認',

  /**
   * 自動確定に使う桁数（欄キーは '' 固定）。
   * モードごとに答えが取りうる最大桁数を宣言する。この問題の答え(ans)は
   * 一切参照しない — 参照すると「早く確定する／しない」が桁数のヒントになる
   * （docs/ARCHITECTURE.md「自動判定と情報漏れ」参照）。
   *
   * 積は1〜144と桁数が問題ごとにバラつくため、以前は答えの桁数をそのまま
   * 見て確定させていた。1桁の答え（1×1〜9×9の28%）は1打で確定し、
   * 2〜3桁の答えは2〜3打かかる。これは「その段の想起が遅い」のではなく
   * 「積が大きい段は入力に打鍵が余計にかかる」だけの差で、
   * 主指標である所要msに段ごとの下駄を履かせていた。
   * 宣言する桁数を「そのモードの最大値」に固定し、全問題を同じ確定タイミング
   * で揃えることでこの下駄を消す。
   *   モード1 かけ算9×9：積は最大81 → 2桁
   *   モード2 かけ算9×16：積は最大144 → 3桁
   *   モード3 わり算9×9：商は割る数と同じ1〜9 → 常に1桁（構造的に均一）
   *   モード4 わり算9×16：商は1〜16 → 2桁
   */
  /**
   * 教師が調整する設定。最初のメニューの背景に敷く「成長する図形」。このサイトは八角の星（8回対称：正方形と45°の菱形）。色1＝正方形、色2＝菱形。
   * 本番の正答を「標準の分数」（そのモードの1分あたり平均正答で割った値）に直して積み、無地 → 輪郭 → 学年の色 → 第二の色 と
   * 画面全体を覆うたびに次の層へ進む。表示だけに効き、出題にも採点にも関わらない。
   */
  defaults: {
    floor_on: 1,
    floor_per_answer: 0.75
  },
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）。0.75 なら、1分20問の速さでおよそ6,000問（約5時間の練習）で全部そろう',
      min: 0.05, max: 10, step: 0.05 }
  ],

  /** 床の第二の色。サイトごとに変える（台帳は design リポジトリの growing-figures/COLORS.md） */
  floorPattern: 'octagon',
  floorColor: 'amethyst',

  digitCap: {
    1: { '': 2 },
    2: { '': 3 },
    3: { '': 1 },
    4: { '': 2 }
  },

  /** 1問作る。答えは整数1つなので欄は1つ、単位ラベルは空 */
  gen: function (rand, mode) {
    var maxB = (mode === 2 || mode === 4) ? 16 : 9;
    var div  = (mode >= 3);
    var a = ri_(rand, 1, 9);
    var b = ri_(rand, 1, maxB);
    if (div) {
      return { t: 'x' + a, q: [String(a * b), '÷', String(a)],
               f: [''], ans: { '': b }, tag: (a * b) + '/' + a };
    }
    return { t: 'x' + a, q: [String(a), '×', String(b)],
             f: [''], ans: { '': a * b }, tag: a + 'x' + b };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['kuku'];

// ===== apps/grade3/length/Unit.gs =====
/**
 * Unit.gs — 長さのたんい（km と m、まきじゃく）
 * 3年「長さ」第1〜3時に対応する。
 */

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['length'] = {
  id: 'length',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: '長さのたんい タイムアタック！',
  shortTitle: '長さ',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '長さのたんい 設定・分析',

  defaults: {
    // まきじゃくの見た目。表示だけで、出題（span・at の値域）には触らない。
    // 教室のプロジェクタや端末の画面サイズに合わせて担任が調整するための値。
    ruler_width:  100,   // 画面幅に対する横幅(%)
    ruler_tape:   128,   // テープの太さ(px)
    ruler_font:    44,   // 目盛りの数字の大きさ(px)
    ruler_offset:   0,   // 上下位置の調整(px)。+で下がる
    // 最初のメニューの背景に敷く「成長する図形」（九九と同じ仕組み。docs/ARCHITECTURE.md「背景の床」）
    floor_on: 1,
    floor_per_answer: 0.75
  },

  /**
   * 教師画面に出す単元固有の設定欄。Core も teacher.html もキーの意味を知らず、
   * ここでの宣言だけを見て欄を描く（九九の教師画面にこの欄は出ない）。
   * 表示範囲(span)を入れていないのは、span が出題側の at の値域と結合していて、
   * 教師が変えると矢印が窓の外に出るため。変えるなら gen の作り直しが要る。
   */
  settings: [
    { key: 'ruler_width',  label: 'まきじゃくの横幅',
      note: '画面幅に対する%。50〜100', min: 50, max: 100, step: 1 },
    { key: 'ruler_tape',   label: 'テープの太さ',
      note: 'px。60〜200。太いほど目盛りが読みやすい', min: 60, max: 200, step: 4 },
    { key: 'ruler_font',   label: '目盛りの数字の大きさ',
      note: 'px。24〜72', min: 24, max: 72, step: 2 },
    { key: 'ruler_offset', label: '上下の位置',
      note: 'px。+で下、−で上に動く。−60〜120', min: -60, max: 120, step: 4 },
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）。0.75 なら、1分20問の速さでおよそ3,200問で全部そろう',
      min: 0.05, max: 10, step: 0.05 }
  ],

  /**
   * 床の図形と第二の色。このサイトは巻き尺の渦（一定幅の帯が渦を巻き、1目盛りずつ区切る。10目盛りごとに色が替わる）。
   * 台帳は design リポジトリの growing-figures/COLORS.md
   */
  floorPattern: 'tape',
  floorColor: 'amethyst',

  /** 出題に出る単位と、その表示色（空文字は既定のグレー） */
  units: { km: '#F1B1E4', m: '', cm: '#8A6CE5' },

  modes: [
    { id: 1, name: 'かんさん きほん',   desc: '3km=□m ／ 7000m=□km' },
    { id: 2, name: 'かんさん ぜんぶ',   desc: '1200m=□km□m もあり' },
    { id: 3, name: 'けいさん たしざん', desc: '1km700m + 600m' },
    { id: 4, name: 'けいさん ひきざん', desc: '2km100m − 1km700m' },
    { id: 5, name: 'めもり きほん', wide: true,     desc: 'まきじゃく 1mまで' },
    { id: 6, name: 'めもり ぜんぶ', wide: true,     desc: 'まきじゃく 1mより長い',
      help: 'Enter で こたえあわせ' }   // 答えの桁数が 1〜3 と変わり自動確定できない
  ],

  types: {
    C: 'km→m', D: 'm→km', A: 'm→km m', B: 'km m→m',
    E: 'たしざん', F: 'ひきざん', G: 'めもり(1m以内)', H: 'めもり(1m超)'
  },

  /**
   * 自動確定に使う桁数（宣言のみ。この問題の答え(ans)は参照しない）。
   * 問題型ごとに宣言する。モードキーだと「かんさん ぜんぶ」で
   * A の m（km m の下位、3桁）と B・C の m（合計、4桁）が同じ m キーで衝突する。
   * A〜F は以前は未宣言で、実際の答えの桁数で確定していた（＝桁数がヒントとして漏れ、
   * 打鍵数の差が所要msに乗っていた）。値は gen の値域設計から一意に決まる。
   */
  digitCap: {
    C: { m: 4 },            // k*1000（k=1〜9） → 1000〜9000
    D: { km: 1 },           // k（1〜9）
    A: { km: 1, m: 3 },     // km=1〜9、m=100〜900（100の倍数）
    B: { m: 4 },            // k*1000+m（m=50〜900） → 1050〜9900
    E: { km: 1, m: 3 },     // 繰り上がり後も km=1〜9、m部は0を避けた100〜900
    F: { km: 1, m: 3 },     // km=0〜4（0も1桁）、m部は100〜900
    G: { cm: 2 },           // めもり：10〜78cm の範囲内なので常に2桁
    H: { m: 1, cm: 3 }      // めもり：at=101〜260cm なので m は常に1桁。cm欄だけで「187」と答える書き方も認めるため cm は3桁固定
  },

  tips:
    '<b>weak_child</b>：児童ごと・問題型ごとの平均想起時間(秒)＝出題から<b>最初のキーを押すまで</b>。<br>' +
    '打鍵の時間を含まないので、答えの桁数が違う型どうしを並べて比べてよい' +
    '（km→m は4桁、m→km は1桁なので、送信までの時間で比べると桁数の差がそのまま乗る）。<br>' +
    '・km→m と m→km だけ遅い → 1000倍の関係そのものが未定着<br>' +
    '・m→km m が遅い → 位取りで分ける操作につまずいている<br>' +
    '・たしざんよりひきざんが極端に遅い → 繰り下がりが課題<br>' +
    '・平均は基準内なのに<b>ゆらぎ</b>が大きい → 覚えている時と数えている時が混ざっている。' +
    '平均だけを見ていると素通りする層で、必要なのは手続きの練習ではなく想起の練習<br><br>' +
    '<b>weak_class</b> の下段が<b>よくある誤答の一覧</b>。' +
    '1200m を「12km 0m」とする<b>1000倍のずれ</b>や、' +
    '3km50m を「350」とする<b>位取りの崩れ</b>が、実際の答えとして見える。',

  /** めもりは合計で判定する（1m87cm も 187 も正解にする） */
  byTotal: function (item) { return item.t === 'G' || item.t === 'H'; },
  /** 合計判定に使う換算率（cm 換算）。関数ではなく宣言にしてあるのは、
   *  同じ値を児童画面にも渡して、index.html が単位名を決め打ちしないで済むようにするため */
  scale: { m: 100, cm: 1 },

  /** weak_class / mistakes で「1/200」を「1km200m」のように表示するための単位マップ */
  fieldsByType: {
    C: ['m'], D: ['km'], A: ['km', 'm'], B: ['m'],
    E: ['km', 'm'], F: ['km', 'm'], G: ['cm'], H: ['m', 'cm']
  },

  gen: function (rand, mode) {
    var pool;
    if (mode === 1) pool = ['C', 'D'];
    else if (mode === 2) pool = ['A', 'B', 'C', 'D'];
    else if (mode === 3) pool = ['E'];
    else if (mode === 4) pool = ['F'];
    else if (mode === 5) pool = ['G'];
    else pool = ['H'];
    return this.item(rand, pick_(rand, pool));
  },

  item: function (rand, type) {
    var k, m, m2, sum, a, b, res;

    if (type === 'C') {                        // 3km = □m
      k = ri_(rand, 1, 9);
      return { t: 'C', q: [String(k), 'km'], f: ['m'], ans: { m: k * 1000 }, tag: k + 'km' };
    }
    if (type === 'D') {                        // 7000m = □km
      k = ri_(rand, 1, 9);
      return { t: 'D', q: [String(k * 1000), 'm'], f: ['km'], ans: { km: k }, tag: (k * 1000) + 'm' };
    }
    if (type === 'A') {                        // 1200m = □km□m（m部は3桁固定＝桁数が漏れない）
      k = ri_(rand, 1, 9); m = ri_(rand, 1, 9) * 100;
      return { t: 'A', q: [String(k * 1000 + m), 'm'], f: ['km', 'm'],
               ans: { km: k, m: m }, tag: (k * 1000 + m) + 'm' };
    }
    if (type === 'B') {                        // 1km500m = □m（答えは常に4桁）
      k = ri_(rand, 1, 9);
      m = pick_(rand, [50, 100, 200, 300, 400, 500, 600, 700, 800, 900]);
      return { t: 'B', q: [String(k), 'km', String(m), 'm'], f: ['m'],
               ans: { m: k * 1000 + m }, tag: k + 'km' + m + 'm' };
    }
    if (type === 'E') {                        // 1km700m + 600m = □km□m
      k = ri_(rand, 1, 8); m = ri_(rand, 1, 9) * 100; m2 = ri_(rand, 1, 9) * 100;
      sum = k * 1000 + m + m2;
      if (sum % 1000 === 0) { m2 += 100; sum += 100; }      // m部が0になるのを避ける
      return { t: 'E', q: [String(k), 'km', String(m), 'm', '+', String(m2), 'm'],
               f: ['km', 'm'], ans: { km: Math.floor(sum / 1000), m: sum % 1000 },
               tag: k + 'km' + m + 'm+' + m2 + 'm' };
    }
    if (type === 'G') {                        // まきじゃく 1m以内
      // 窓を 85cm に狭めて1cmあたりの表示幅を稼ぐ（読みやすさを範囲より優先）。
      // 10〜78cm に限るのは、1桁の答えを混ぜると桁数が定まらず自動確定できなくなるため。
      var g = ri_(rand, 10, 78);
      return { t: 'G', ruler: { from: 0, span: 85, at: g },
               q: [], f: ['cm'], ans: { cm: g }, tag: g + 'cm' };
    }
    if (type === 'H') {                        // まきじゃく 1m超
      // 答えを先に決めてから窓を合わせる。窓を先に決めると答えが1m台に偏る。
      // at は 101cm 以上に限る。モード名が「1mより長い」である以上、
      // 1m未満（40〜99cm）が出るのはモードの説明と出題内容が食い違う不具合。
      var span = 90;
      var at = ri_(rand, 101, 260);
      var lo = Math.max(0, at - (span - 10)), hi = Math.max(0, at - 10);
      var from = Math.round(ri_(rand, lo, hi) / 10) * 10;
      if (from > at - 6) from = Math.max(0, from - 10);
      return { t: 'H', ruler: { from: from, span: span, at: at },
               q: [], f: ['m', 'cm'],
               ans: { m: Math.floor(at / 100), cm: at % 100 }, tag: at + 'cm' };
    }

    // F: ひきざん。答えを先に決めてから引く数を作る。
    // 引かれる数を先に決めると、答えの km 部が 0〜1 に偏る。
    // res(答えのm部)は100〜4900、b(引く数)は1100〜4900なので a=res+bは常に1200〜9800。
    // 桁あふれ・繰り上がりは値域の設計自体で構造的に起きない（到達しない補正は置かない）。
    res = ri_(rand, 0, 4) * 1000 + ri_(rand, 1, 9) * 100;
    b = ri_(rand, 1, 4) * 1000 + ri_(rand, 1, 9) * 100;
    a = res + b;

    var qa = (a % 1000 === 0) ? [String(a / 1000), 'km']
           : [String(Math.floor(a / 1000)), 'km', String(a % 1000), 'm'];
    var qb = (b % 1000 === 0) ? [String(b / 1000), 'km']
           : [String(Math.floor(b / 1000)), 'km', String(b % 1000), 'm'];
    return { t: 'F', q: qa.concat(['-'], qb), f: ['km', 'm'],
             ans: { km: Math.floor((a - b) / 1000), m: (a - b) % 1000 },
             tag: a + '-' + b };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['length'];

// ===== apps/grade3/operation-choice/Unit.gs =====
/**
 * 文の手がかりと演算を分けて見られるよう、c/i を半数ずつ混ぜる。
 * 式は演算だけを選ばせ、数の計算は求めない。
 */
var OC_INK = '#FFFFFF';
var OC_SUB = '#C9D1E8';
var OC_LINE = '#8C93AC';
var OC_MARK = ['①', '②', '③', '④'];
var OC_OPS = ['+', '−', '×', '÷'];

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['operation-choice'] = {
  id: 'operation-choice',
  grade: 3,
  title: 'なに算？ タイムアタック！',
  shortTitle: 'なに算',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '演算決定（なに算？） 設定・分析',
  units: {},
  modes: [
    { id: 1, name: 'えらぶ', desc: '文を読んで ＋−×÷ を選ぶ' },
    { id: 2, name: 'しきを えらぶ', desc: '文とテープ図から式を選ぶ', needs: { mode: 1, tries: 3 } },
    { id: 3, name: 'ふたつの しき', desc: '2つの式で解く問題の、1つ目か2つ目の式を選ぶ', needs: { mode: 2, tries: 3 } }
  ],
  types: {
    A: 'たし算',
    B: 'ひき算',
    C: 'かけ算',
    D: 'わり算（等分）',
    E: 'わり算（包含）',
    S: '2つの式'
  },
  digitCap: {
    1: { '': 1 },
    2: { '': 1 },
    3: { '': 1 }
  },
  tips: 'tag の c は「全部で→たし算」「のこり→ひき算」などの言葉の手がかりどおりに解ける文、i は手がかりと逆になる文。i だけで誤る児童は、言葉だけで演算を決めている可能性がある。D（等分）と E（包含）はどちらもわり算。E だけ誤る児童は「いくつ分」を求める場面をかけ算・ひき算と取り違えている。S は2つの式で解く問題で、s1＝はじめの式、s2＝つぎの式。倍の場面（倍ならかける）は「何倍でしょう」TAで扱う。',
  gen: function (rand, mode) {
    if (mode === 1) return ocOp_(rand);
    if (mode === 2) return ocExpr_(rand);
    if (mode === 3) return ocTwo_(rand);
    throw new Error('mode ' + mode);
  }
};

function ocEsc_(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function ocText_(x, y, text, size, anchor, color, useAccent) {
  return '<text x="' + x + '" y="' + y + '" font-size="' + size + '" text-anchor="' + (anchor || 'start') +
    '" dominant-baseline="middle" fill="' + (color || OC_INK) + '"' +
    (useAccent ? ' style="fill:var(--acc)"' : '') + '>' + ocEsc_(text) + '</text>';
}

function ocSvg_(body, height) {
  return '<svg viewBox="0 0 1040 ' + (height + 16) +
    '" xmlns="http://www.w3.org/2000/svg" lang="ja" ' +
    'font-family="system-ui,-apple-system,\'Noto Sans JP\',\'Hiragino Sans\',sans-serif" font-weight="800">' +
    body + '</svg>';
}

function ocPickBox_(x, y, w, h, i, label, size, centeredLabel) {
  return '<g data-pick="' + (i + 1) + '">' +
    '<rect class="pkb" x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
    '" rx="6" fill="#000" fill-opacity="0" stroke="' + OC_LINE + '" stroke-width="3"/>' +
    ocText_(x + 24, y + h / 2, OC_MARK[i], 32, 'start', '#35D0A5', true) +
    ocText_(centeredLabel ? x + w / 2 : x + w / 2 + 24, y + h / 2, label, size, 'middle', OC_INK) +
    '</g>';
}

function ocOperatorChoices_(y) {
  var body = '', x;
  for (var i = 0; i < 4; i++) {
    x = 35 + i * 250;
    body += ocPickBox_(x, y, 220, 96, i, OC_OPS[i], 48, true);
  }
  return body;
}

function ocExprChoices_(choices, y) {
  var body = '', xs = [70, 540], ys = [y, y + 104];
  for (var i = 0; i < 4; i++) {
    body += ocPickBox_(xs[i % 2], ys[Math.floor(i / 2)], 430, 88, i, choices[i], 36, false);
  }
  return body;
}

function ocLines_(lines, size) {
  var body = '', y = 56;
  lines.forEach(function (line) {
    body += ocText_(42, y, line, size);
    y += 48;
  });
  return { body: body, lastY: y - 48 };
}

function ocFormula_(x, y, op) {
  var b = Math.max(x, y), s = Math.min(x, y);
  if (op === '+') return b + '+' + s;
  if (op === '−') return b + '−' + s;
  if (op === '×') return b + '×' + s;
  return b + '÷' + s;
}

function ocValues_(x, y) {
  var b = Math.max(x, y), s = Math.min(x, y);
  return [b + s, b - s, b * s, b / s];
}

function ocValidPair_(x, y, op) {
  if (x === y) return false;
  var answer = OC_OPS.indexOf(op), values = ocValues_(x, y), correct = values[answer];
  for (var i = 0; i < values.length; i++) {
    if (i !== answer && Math.abs(values[i] - correct) < 1e-9) return false;
  }
  return true;
}

function ocTypeOp_(type) {
  return type === 'A' ? '+' : type === 'B' ? '−' : type === 'C' ? '×' : '÷';
}

function ocTemplate_(rand) {
  var type = pick_(rand, ['A', 'B', 'C', 'D']);
  if (type === 'D' && rand() < 0.5) type = 'E';
  return { type: type, n: ri_(rand, 1, 4), op: ocTypeOp_(type) };
}

function ocScene_(rand, type, n) {
  var id = type + n, a, b, m, k, q, d, count, total, scene;
  for (var attempt = 0; attempt < 50; attempt++) {
    scene = { type: type, n: n, id: id, cue: n <= 2 ? 'c' : 'i', op: ocTypeOp_(type) };
    if (type === 'A') {
      if (n === 1) { a = ri_(rand, 12, 48); b = ri_(rand, 11, 39); }
      else if (n === 2) { a = ri_(rand, 12, 38); b = ri_(rand, 5, 19); }
      else if (n === 3) { a = ri_(rand, 12, 40); b = ri_(rand, 5, 19); }
      else { a = ri_(rand, 12, 40); b = ri_(rand, 11, 29); }
      scene.a = a; scene.b = b; scene.x = a; scene.y = b;
      if (n === 1) scene.lines = ['赤い花が ' + a + '本、白い花が ' + b + '本 あります。', '花は 全部で 何本？'];
      if (n === 2) scene.lines = ['子どもが ' + a + '人 います。' + b + '人 来ました。', '子どもは 何人に なりましたか？'];
      if (n === 3) scene.lines = ['赤い紙は ' + a + 'まい です。', '赤い紙は 青い紙より ' + b + 'まい 少ないです。', '青い紙は 何まい？'];
      if (n === 4) scene.lines = ['シールを ' + b + 'まい 使ったので、', 'のこりが ' + a + 'まいに なりました。', 'はじめに 何まい ありましたか？'];
    } else if (type === 'B') {
      if (n === 1) { a = ri_(rand, 35, 80); b = ri_(rand, 11, a - 6); }
      else if (n === 2) { a = ri_(rand, 25, 48); b = ri_(rand, 11, a - 6); }
      else if (n === 3) { a = ri_(rand, 30, 60); b = ri_(rand, 11, a - 6); }
      else { a = ri_(rand, 25, 48); b = ri_(rand, 5, 19); }
      scene.a = a; scene.b = b; scene.x = a; scene.y = b;
      if (n === 1) scene.lines = ['シールが ' + a + 'まい あります。' + b + 'まい 使いました。', 'のこりは 何まい？'];
      if (n === 2) scene.lines = ['赤い花が ' + a + '本、白い花が ' + b + '本 あります。', 'ちがいは 何本？'];
      if (n === 3) scene.lines = ['花が 全部で ' + a + '本 あります。', 'そのうち 赤い花は ' + b + '本です。', '白い花は 何本？'];
      if (n === 4) scene.lines = ['青い紙は ' + a + 'まい です。', '青い紙は 赤い紙より ' + b + 'まい 多いです。', '赤い紙は 何まい？'];
    } else if (type === 'C') {
      m = ri_(rand, 3, 9); k = ri_(rand, 2, m - 1);
      scene.m = m; scene.k = k; scene.x = m; scene.y = k;
      if (n === 1) scene.lines = ['1箱に えんぴつが ' + m + '本ずつ 入っています。', k + '箱では 全部で 何本？'];
      if (n === 2) scene.lines = ['1人に 紙を ' + m + 'まいずつ 配ります。', k + '人に 配ると、何まい いりますか？'];
      if (n === 3) scene.lines = ['えんぴつを 1人に ' + m + '本ずつ 分けたら、', 'ちょうど ' + k + '人に 分けられました。', 'えんぴつは 何本 ありましたか？'];
      if (n === 4) scene.lines = ['あめを ' + k + '人で 同じ数ずつ 分けたら、', '1人分が ' + m + 'こに なりました。', 'あめは 何こ ありましたか？'];
    } else if (type === 'D') {
      q = ri_(rand, 2, 9); d = ri_(rand, 2, 9); total = q * d;
      scene.q = q; scene.d = d; scene.nTotal = total; scene.x = total; scene.y = d;
      if (n === 1) scene.lines = ['えんぴつ ' + total + '本を ' + d + '人に 同じ数ずつ 分けます。', '1人分は 何本？'];
      if (n === 2) scene.lines = ['あめが ' + total + 'こ あります。', d + '人で 同じ数ずつ 分けると、1人 何こ？'];
      if (n === 3) scene.lines = [d + '人に 同じ数ずつ 配ったら、', '全部で ' + total + 'まい いりました。', '1人 何まいずつ 配りましたか？'];
      if (n === 4) scene.lines = ['えんぴつが 全部で ' + total + '本 あります。', d + '箱に 同じ数ずつ 入れると、1箱 何本？'];
    } else {
      m = ri_(rand, 2, 9); q = ri_(rand, 2, 9); total = m * q;
      scene.m = m; scene.q = q; scene.nTotal = total; scene.x = total; scene.y = m;
      if (n === 1) scene.lines = ['えんぴつ ' + total + '本を 1人に ' + m + '本ずつ 分けます。', '何人に 分けられますか？'];
      if (n === 2) scene.lines = ['あめ ' + total + 'こを ' + m + 'こずつ ふくろに 分けます。', 'ふくろは 何まい いりますか？'];
      if (n === 3) scene.lines = ['1箱に ' + m + 'こずつ 入れたら、', '全部で ' + total + 'こ 入りました。', '箱は いくつ ありますか？'];
      if (n === 4) scene.lines = ['1人に ' + m + 'まいずつ 配ったら、', '全部で ' + total + 'まい いりました。', '何人に 配りましたか？'];
    }
    if (ocValidPair_(scene.x, scene.y, scene.op)) return scene;
  }
  throw new Error('50回で数を決められません: ' + id);
}

function ocTapeRect_(x, y, w, h, dash) {
  return '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h +
    '" fill="none" stroke="' + OC_LINE + '" stroke-width="3"' +
    (dash ? ' stroke-dasharray="8 6"' : '') + '/>';
}

function ocTapeLine_(x1, y1, x2, y2) {
  return '<line x1="' + x1 + '" y1="' + y1 + '" x2="' + x2 + '" y2="' + y2 +
    '" stroke="' + OC_LINE + '" stroke-width="3"/>';
}

function ocBracket_(y0, whole) {
  var y = y0 + 30;
  return ocText_(520, y0 + 14, whole, 28, 'middle') +
    ocTapeLine_(130, y, 910, y) + ocTapeLine_(130, y, 130, y0 + 44) + ocTapeLine_(910, y, 910, y0 + 44);
}

function ocTapeLabel_(x, y, label) {
  return ocText_(x, y, label, 28, 'middle', OC_INK);
}

function ocPw_(y0, whole, parts) {
  var y = y0 + 56, body = ocBracket_(y0, whole) + ocTapeRect_(130, y, 780, 56);
  body += ocTapeLine_(600, y, 600, y + 56);
  body += ocTapeLabel_(365, y + 28, parts[0]) + ocTapeLabel_(755, y + 28, parts[1]);
  return { body: body, bottom: y + 56 };
}

function ocCmp_(y0, top, bottom, diff) {
  var body = ocTapeRect_(130, y0 + 20, 780, 50);
  body += ocTapeLabel_(520, y0 + 45, top);
  body += ocTapeRect_(130, y0 + 96, 470, 50);
  body += ocTapeRect_(600, y0 + 96, 310, 50, true);
  body += ocTapeLabel_(365, y0 + 121, bottom) + ocTapeLabel_(755, y0 + 121, diff);
  return { body: body, bottom: y0 + 146 };
}

function ocEq_(y0, cell, count, whole, divisions) {
  var y = y0 + 56, body = ocBracket_(y0, whole) + ocTapeRect_(130, y, 780, 56);
  var parts = divisions === 'unknown' ? 5 : divisions, width = 780 / parts;
  for (var i = 1; i < parts; i++) body += ocTapeLine_(130 + width * i, y, 130 + width * i, y + 56);
  body += ocTapeLabel_(130 + width / 2, y + 28, cell);
  if (divisions === 'unknown') body += ocText_(130 + width * 3.5, y + 28, '…', 28, 'middle', OC_INK);
  var countY = y0 + 56 + 56 + 30;
  body += ocText_(520, countY, count, 26, 'middle', OC_SUB);
  return { body: body, bottom: countY + 14 };
}

function ocExpressionList_(x, y) {
  var b = Math.max(x, y), s = Math.min(x, y);
  return [b + '+' + s, b + '−' + s, b + '×' + s, b + '÷' + s];
}

function ocDiagram_(scene, y0) {
  var type = scene.type, n = scene.n;
  if (type === 'A' && n === 1) return ocPw_(y0, '？本', ['赤 ' + scene.a + '本', '白 ' + scene.b + '本']);
  if (type === 'A' && n === 2) return ocPw_(y0, '？人', ['はじめ ' + scene.a + '人', '来た ' + scene.b + '人']);
  if (type === 'A' && n === 3) return ocCmp_(y0, '青 ？まい', '赤 ' + scene.a + 'まい', scene.b + 'まい');
  if (type === 'A') return ocPw_(y0, '？まい', ['使った ' + scene.b + 'まい', 'のこり ' + scene.a + 'まい']);
  if (type === 'B' && n === 1) return ocPw_(y0, scene.a + 'まい', ['使った ' + scene.b + 'まい', 'のこり ？まい']);
  if (type === 'B' && n === 2) return ocCmp_(y0, '赤 ' + scene.a + '本', '白 ' + scene.b + '本', '？本');
  if (type === 'B' && n === 3) return ocPw_(y0, scene.a + '本', ['赤 ' + scene.b + '本', '白 ？本']);
  if (type === 'B') return ocCmp_(y0, '青 ' + scene.a + 'まい', '赤 ？まい', scene.b + 'まい');
  if (type === 'C') {
    var cCount = n === 1 ? scene.k + '箱分' : scene.k + '人分';
    return ocEq_(y0, scene.m + (n === 2 ? 'まい' : n === 4 ? 'こ' : '本'),
      cCount,
      '？' + (n === 2 ? 'まい' : n === 4 ? 'こ' : '本'), scene.k);
  }
  if (type === 'D') {
    var dCell = n === 2 ? '？こ' : n === 3 ? '？まい' : '？本';
    var dWhole = scene.nTotal + (n === 2 ? 'こ' : n === 3 ? 'まい' : '本');
    var dCount = scene.d + (n === 4 ? '箱分' : '人分');
    return ocEq_(y0, dCell, dCount, dWhole, scene.d);
  }
  var eCell = scene.m + (n === 2 ? 'こ' : n === 3 ? 'こ' : n === 4 ? 'まい' : '本');
  var eWhole = scene.nTotal + (n === 2 || n === 3 ? 'こ' : n === 4 ? 'まい' : '本');
  var eCount = n === 1 ? '？人分' : n === 2 ? '？ふくろ分' : n === 3 ? '？箱分' : '？人分';
  return ocEq_(y0, eCell, eCount, eWhole, 'unknown');
}

function ocItem_(type, question, answer, tag, body, bottom) {
  return {
    t: type,
    q: [question],
    f: [''],
    ans: { '': answer },
    tag: tag,
    fig: ocSvg_(body, bottom)
  };
}

function ocOp_(rand) {
  var selected = ocTemplate_(rand), scene = ocScene_(rand, selected.type, selected.n);
  var lines = ocLines_(scene.lines, 34), y = lines.lastY + 52;
  return ocItem_(scene.type, 'なに算？', OC_OPS.indexOf(scene.op) + 1, 'op ' + scene.id + scene.cue,
    lines.body + ocOperatorChoices_(y), y + 96);
}

function ocExpr_(rand) {
  var selected = ocTemplate_(rand), scene = ocScene_(rand, selected.type, selected.n);
  var lines = ocLines_(scene.lines, 32), y0 = lines.lastY + 30, diagram = ocDiagram_(scene, y0);
  var choicesY = diagram.bottom + 32, body = lines.body + diagram.body;
  var expressions = ocExpressionList_(scene.x, scene.y);
  return ocItem_(scene.type, 'あう しきは？', OC_OPS.indexOf(scene.op) + 1, 'ex ' + scene.id + scene.cue,
    body + ocExprChoices_(expressions, choicesY), choicesY + 104 + 88);
}

function ocTwoValues_(rand, type) {
  var m, k, r, g, d, q, a, b, n, x1, y1, op1, x2, y2, op2, lines, first;
  for (var attempt = 0; attempt < 50; attempt++) {
    if (type === 'T1' || type === 'T2') {
      m = ri_(rand, 4, 9); k = ri_(rand, 2, m - 1); r = m * k;
      g = type === 'T1' ? ri_(rand, 2, Math.min(9, r - 2)) : ri_(rand, 2, 9);
      x1 = m; y1 = k; op1 = '×'; x2 = r; y2 = g; op2 = type === 'T1' ? '−' : '+';
      lines = type === 'T1'
        ? ['1ふくろに クッキーが ' + m + 'まい 入っています。', k + 'ふくろ 買って、' + g + 'まい 食べました。', 'のこりは 何まい？']
        : ['えんぴつが ' + m + '本ずつ 入った 箱が ' + k + '箱と、', 'ばらの えんぴつが ' + g + '本 あります。', 'えんぴつは 全部で 何本？'];
      first = ocFormula_(m, k, '×');
    } else if (type === 'T3') {
      d = ri_(rand, 2, 9); q = ri_(rand, 2, 9); r = d * q;
      if (r < 6) continue;
      a = ri_(rand, 2, r - 2); b = r - a;
      x1 = a; y1 = b; op1 = '+'; x2 = r; y2 = d; op2 = '÷';
      lines = ['赤い花が ' + a + '本、白い花が ' + b + '本 あります。', '全部の 花を ' + d + '人で 同じ数ずつ 分けると、', '1人 何本？'];
      first = ocFormula_(a, b, '+');
    } else {
      m = ri_(rand, 2, 9); q = ri_(rand, 2, 9); r = m * q;
      g = ri_(rand, 2, 9); n = r + g;
      x1 = n; y1 = g; op1 = '−'; x2 = r; y2 = m; op2 = '÷';
      lines = ['あめが ' + n + 'こ あります。' + g + 'こ 食べて、', 'のこりを ' + m + 'こずつ ふくろに 入れます。', 'ふくろは 何まい いりますか？'];
      first = ocFormula_(n, g, '−');
    }
    if (ocValidPair_(x1, y1, op1) && ocValidPair_(x2, y2, op2)) {
      return { type: type, m: m, k: k, r: r, g: g, d: d, q: q, a: a, b: b, n: n,
        x1: x1, y1: y1, op1: op1, x2: x2, y2: y2, op2: op2, lines: lines, first: first };
    }
  }
  throw new Error('50回で数を決められません: ' + type);
}

function ocTwo_(rand) {
  var type = 'T' + ri_(rand, 1, 4), scene = ocTwoValues_(rand, type);
  var step = rand() < 0.5 ? 1 : 2;
  var x = step === 1 ? scene.x1 : scene.x2;
  var y = step === 1 ? scene.y1 : scene.y2;
  var op = step === 1 ? scene.op1 : scene.op2;
  var lines = ocLines_(scene.lines, 32), body = lines.body;
  var lastY = lines.lastY;
  if (step === 2) {
    body += ocText_(42, lastY + 48, 'はじめの しき　' + scene.first + '＝' + scene.r, 32, 'start', OC_SUB);
    lastY += 48;
  }
  var choicesY = lastY + 40, expressions = ocExpressionList_(x, y);
  return ocItem_('S', step === 1 ? 'はじめの しきは？' : 'つぎの しきは？',
    OC_OPS.indexOf(op) + 1, 'S ' + type + ' s' + step,
    body + ocExprChoices_(expressions, choicesY), choicesY + 104 + 88);
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['operation-choice'];

// ===== apps/grade3/review3/Unit.gs =====
/**
 * Unit.gs — 3年生タイムアタック（既習単元の完全ランダム / にがてランダム）
 *
 * 同学年の非review単元を Core.gs が UNIT_DEFS から自動検出して束ねるため、
 * 新しい3年単元を追加してもこのファイルを変える必要はない。
 * どの単元・モードを「既習」とするかは教師画面（review_learned）でクラスごとに設定する（既定はすべて OFF）。
 */

var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['review3'] = {
  id: 'review3',
  grade: 3,
  title: '3年生 タイムアタック！',
  titleRuby: ['3', ['年生', 'ねんせい']],
  teacherTitle: '3年生TA 設定・分析',
  isReview: true,

  defaults: {
    limit_sec: 180,
    floor_on: 0,   // 背景の床は使わない（段ボールの廊下の背景を描く）
    floor_per_answer: 0.75
  },

  units: {},
  digitCap: { review_fallback: { '': 2 } },   // 契約検査の1問ぶん（児童に出る問題は、元の単元の宣言を使う）
  scale: {},
  glyph: {},
  slotColor: {},

  modes: [
    { id: 1, name: 'ぜんぶランダム', desc: 'ならった もんだいを ごちゃまぜに 3ぷん！' },
    { id: 2, name: 'にがてランダム', desc: 'にがてな もんだいを ちゅうしんに 3ぷん！' }
  ],

  /** 動的に同学年の既習単元の型を使う。単体ロード時・契約検査用の最小定義 */
  types: {
    review_fallback: '3年生TA'
  },

  tips:
    '<b>3年生TA</b>：同じ学年の既習単元から完全ランダム（モード1）または苦手中心（モード2）で出題します。<br>' +
    '・新しい単元が追加されると、「既習の単元・モード」の表に自動で並びます（既定はOFF）。<br>' +
    '・1問ごとに元の単元のスキル（<code>math/&lt;単元&gt;/&lt;型&gt;</code>）として学習BASEに記録されます。<br>' +
    '・むせいげんは記録しません（本だなの成績にも入りません）。',

  /**
   * 出題の正本は Core.gs の reviewGenFromCtx_（isReview の単元はそちらを通る）。
   * これは契約検査と単体読込用の決まった1問で、児童には出ない。
   * 単元ごとに配ったプロジェクトでは同学年の単元が無いので、3年生TAは出題しない（まとめた版 dist/multi でだけ動く）。
   */
  gen: function (rand, mode) {
    var a = 2 + Math.floor(rand() * 8);
    var b = 2 + Math.floor(rand() * 8);
    return {
      q: [a, '×', b, '=', { f: '' }],
      f: [''],
      ans: { '': a * b },
      t: 'review_fallback',
      tag: 'fb:' + a + 'x' + b
    };
  }
};

// 単元が1つだけのプロジェクト用
var UNIT = UNIT_DEFS['review3'];

// ===== apps/grade2/tasu/Unit.gs =====
/**
 * たしざん あんざんTA。中身は2けたの筆算で、画面も筆算の形に並べる。
 * 児童には暗算の練習として出す。「頭の中で筆算をすればよい」という意図で、
 * 答えは一の位から打つ（f の順＝打つ順。画面の並びは rows の '_0' '_1' '_2' が決める）。
 * 一の位を先に打てば画面に残るので、頭に持つのはくり上がりの1と十の位だけで済む。
 */
// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['tasu'] = {
  id: 'tasu',
  grade: 2,                 // 学習指導要領 2年 A(2) 2位数の加法。置き場 apps/grade2/ と一致させる
  title: '暗算(たし算) タイムアタック！',
  shortTitle: 'たし算',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '暗算(たし算) 設定・分析',

  /**
   * 教師が調整する設定。最初のメニューの背景に敷く「成長する図形」。このサイトはくり上がりの六角（六角のマスごとに k＋(n−k) の筆算。くり上がるマスが第二の色）。
   * 本番の正答を「標準の分数」に直して積み、無地 → 輪郭 → 学年の色 → 第二の色 と育つ。表示だけで、出題にも採点にも関わらない。
   */
  defaults: { limit_sec: 60, floor_on: 1, floor_per_answer: 0.75 },
  settings: [
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）',
      min: 0.05, max: 10, step: 0.05 }
  ],
  /** 床の図形と第二の色（台帳は design リポジトリの growing-figures/COLORS.md） */
  floorPattern: 'carry',
  floorColor: 'topaz',

  // 筆算の形の答えを、右（一の位）から打つか左から打つか、児童がすうじキーせっていで選べる（index.html の COLDIR）
  colDir: true,
  units: {},
  modes: [
    { id: 1, name: '1けたの くりあがり', desc: '9+7' },
    { id: 2, name: 'くりあがり なし', desc: '34+52（筆算の形）',
      needs: { mode: 1, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 3, name: 'くりあがり', desc: '47+38',
      needs: { mode: 2, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 4, name: '百を こえる', desc: '67+58 ／ 75+30',
      needs: { mode: 3, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true },
    { id: 5, name: 'ぜんぶ いり', desc: '1〜4 を同じ割合で',
      needs: { mode: 4, tries: 3 }, help: 'いちの くらいから うとう', enterKey: true }
  ],
  types: { K: '1けた くりあがり', A: 'くりあがりなし', B: 'くりあがり', C: '百をこえる' },

  // 1けたは答えが必ず2けた（10〜18）。2けたは百・十・一の欄が毎回3つあり、各1けた。
  // 欄の数が型の中で変わらないので、確定の早さから答えの大きさは漏れない
  digitCap: { K: { '': 2 }, A: { '一': 1, '十': 1, '百': 1 }, B: { '一': 1, '十': 1, '百': 1 }, C: { '一': 1, '十': 1, '百': 1 } },

  tips: '型Bと型Cの誤答を見てください。「くりあがりを忘れる」（47+38=75）は十の位が1小さく、' +
    '「一の位に2けたを書く」は打てない形なので、十の位の欄の誤りとして出ます。<br>' +
    '型K（1けた）が遅い児童は、2けたの遅さの多くがそこから来ている可能性があります。2けたより先に1けたを練習させてください。<br>' +
    '初打鍵までの時間は「一の位を出すまで」の時間です。',

  // 誤答明細は欄の順（一/十/百）で届く。教師には普通の数で見せる
  fmtAnswer: function (type, vals) {
    if (type === 'K') return vals.join('');
    return String(Number(vals[2] || 0) * 100 + Number(vals[1] || 0) * 10 + Number(vals[0] || 0));
  },

  gen: function (rand, mode) {
    var t = mode === 5 ? pick_(rand, ['K', 'A', 'B', 'C']) : ['', 'K', 'A', 'B', 'C'][mode];
    if (!t) throw new Error('たしざん: モードが不正です');
    if (t === 'K') {
      var x = ri_(rand, 1, 9), y = ri_(rand, 10 - x, 9);
      return { t: 'K', q: [String(x), '+', String(y)], f: [''], ans: { '': x + y }, tag: 'K' + x + '+' + y };
    }
    var a1, a0, b1, b0;
    if (t === 'A') {          // 一の位も十の位も10未満。一の位の0（30+45）も出す
      a0 = ri_(rand, 0, 9); b0 = ri_(rand, 0, 9 - a0);
      a1 = ri_(rand, 1, 8); b1 = ri_(rand, 1, 9 - a1);
    } else if (t === 'B') {   // 一の位でくり上がり、和は99まで
      a0 = ri_(rand, 1, 9); b0 = ri_(rand, 10 - a0, 9);
      a1 = ri_(rand, 1, 7); b1 = ri_(rand, 1, 8 - a1);
    } else if (rand() < 0.5) { // C：十の位だけでくり上がる（75+30）
      a0 = ri_(rand, 0, 9); b0 = ri_(rand, 0, 9 - a0);
      a1 = ri_(rand, 1, 9); b1 = ri_(rand, Math.max(1, 10 - a1), 9);
    } else {                  // C：一の位と十の位の両方でくり上がる（67+58）
      a0 = ri_(rand, 1, 9); b0 = ri_(rand, 10 - a0, 9);
      a1 = ri_(rand, 1, 9); b1 = ri_(rand, Math.max(1, 9 - a1), 9);
    }
    var a = a1 * 10 + a0, b = b1 * 10 + b0, s = a + b;
    return {
      t: t, q: [String(a), '+', String(b)],
      // 左から [演算子, 百, 十, 一]。答えの段は百・十・一の順に見せ、一の位から打つ
      rows: [['', '', String(a1), String(a0)], ['+', '', String(b1), String(b0)], ['', '_2', '_1', '_0']],
      col: true,
      f: ['一', '十', '百'], ans: { '一': s % 10, '十': Math.floor(s / 10) % 10, '百': Math.floor(s / 100) },
      tag: t + a + '+' + b
    };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['tasu'];

// ===== apps/grade5/volume/Unit.gs =====
/**
 * Unit.gs — 体積（5年）
 *
 * モードは前提スキルの依存順。型の混在（ランダム出題）は最後の「ぜんぶ」だけ。
 *
 *   ① つみき      積んだ 1cm³ の立方体の数（図を見て数える）
 *   ② こうしき    直方体・立方体の体積／体積から辺の長さを逆に出す
 *   ③ たんい      m³・cm³・L・mL の関係（4択）
 *   ④ ふくごう    L字・凹字の立体（分けて足す／大きく取って引く）
 *   ⑤ ようせき    板の厚さを引いて内のりから容積（cm³／L）
 *   ⑥ ぜんぶ      ①〜⑤を混ぜる
 *
 * 数値はすべて整数（小数×小数は体積の単元の後で習うため）。
 *
 * 誤答から読める誤概念（mistakes シートの「もんだい」＝tag と「こたえた値」で読む）
 *   M1 見える立方体だけを数える（Battista & Clements 1996）
 *      → A の答えが tag の「みえる」の数と一致する
 *   M2 m³⇄cm³ を長さ・面積の倍率で換える（1m³=100cm³ / 10000cm³）
 *      → ③の4択。誤りの選択肢は誤概念ごとに1つ。並びは tag に残す
 *   M3 体積を縦×横で止める（面積との混同）
 *      → B・C の答えが tag の2辺の積と一致する
 *   M4 複合図形で重なりを2回足す／高さを取り違える → F・G の tag の寸法と照合
 *   M5 容積に外のりを使う → H・I の答えが外のりの積と一致する
 *
 * 答えの桁数は型ごとに固定する（docs/ADD_UNIT.md 3章）。
 *   A 2桁 / B・F・G・H 3桁（cm³） / C 2桁（cm） / 4択 1桁 / I 1桁（L）
 */

var VO_MARK = ['①', '②', '③', '④'];
var VO_LINE = '#8C93AC';    // 立体の辺
var VO_INK = '#FFFFFF';     // 強調する線
var VO_LABEL = '#C9D1E8';   // 長さの字
var VO_DIM = '#D4D454';     // 引き出し線（5年の進みの色）。へこみの内側の辺と長さの字をつなぐ
// 正面・上面・側面。重ね描きで奥の面を隠すので、半透明にせず背景 #101728 と混ぜた不透明色にする
var VO_FACE = ['#282E3E', '#454A57', '#1A2031'];

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['volume'] = {
  id: 'volume',
  grade: 5,
  title: '体積 タイムアタック！',
  shortTitle: '体積',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: '体積 設定・分析',

  units: { 'cm³': '', cm: '', 'こ': '', L: '' },

  modes: [
    { id: 1, name: 'つみき', desc: '1cm³の立方体は何こ？（見えない所も）' },
    { id: 2, name: 'こうしき', desc: '直方体・立方体の体積／体積から辺', needs: { mode: 1, tries: 3 } },
    { id: 3, name: 'たんい', desc: '1m³=□cm³ などを4つからえらぶ', needs: { mode: 2, tries: 3 } },
    { id: 4, name: 'ふくごう', desc: 'L字・へこんだ形の体積', needs: { mode: 3, tries: 3 } },
    { id: 5, name: 'ようせき', desc: '板の厚さをひいて入れ物の容積', needs: { mode: 4, tries: 3 } },
    { id: 6, name: 'ぜんぶ', desc: '①〜⑤をまぜて出す', needs: { mode: 5, tries: 3 } }
  ],

  types: {
    A: 'つみき',
    B: '直方体', C: '立方体', D: '体積→辺',
    E: 'm³→cm³', J: 'L⇄cm³', K: 'mL→cm³', N: 'm³→L',
    F: 'L字', G: 'へこみ',
    H: '容積 cm³', I: '容積 L'
  },

  digitCap: {
    A: { 'こ': 2 },
    B: { 'cm³': 3 }, C: { 'cm³': 3 }, D: { cm: 2 },
    E: { '': 1 }, J: { '': 1 }, K: { '': 1 }, N: { '': 1 },
    F: { 'cm³': 3 }, G: { 'cm³': 3 },
    H: { 'cm³': 3 }, I: { L: 1 }
  },

  tips: 'つみき（A）で答えが tag の「みえる」の数なら、見えている立方体だけを数えている。' +
        '直方体・立方体（B・C）で答えが2辺の積なら、高さをかけ忘れている（面積との混同）。' +
        'たんい（E・J・K・N）は tag に選択肢の並びが残る。「こたえた値」が3なら③を選んだ、と読む。' +
        '1m³=100cm³ や 10000cm³ を選ぶのは、長さや面積の倍率で換えている。' +
        '容積（H・I）で答えが外のりの積に近いなら、板の厚さを引いていない。',

  gen: function (rand, mode) {
    switch (mode) {
      case 1: return voBlocks_(rand);
      case 2: var k = rand(); return k < 0.45 ? voCuboid_(rand) : k < 0.7 ? voCube_(rand) : voInverse_(rand);
      case 3: return voUnit_(rand);
      case 4: return rand() < 0.5 ? voLshape_(rand) : voNotch_(rand);
      case 5: return rand() < 0.6 ? voCapacity_(rand) : voLiter_(rand);
      case 6: return UNIT_DEFS['volume'].gen(rand, ri_(rand, 1, 5));   // 全単元をまとめた時も自分の gen を呼ぶ
    }
    throw new Error('mode ' + mode);
  }
};

/* ============================================================
 *  図の部品（SVG 文字列）
 *  立体は斜投影：奥行き z を右上へ 0.5 倍・30°で倒す
 * ============================================================ */

function voR_(x) { return Math.round(x); }

/** rand で並べ替える（Math.random を使うとサーバーの再採点と食い違う） */
function voShuffle_(rand, arr) {
  var a = arr.slice();
  for (var i = a.length - 1; i > 0; i--) {
    var j = Math.floor(rand() * (i + 1));
    var t = a[i]; a[i] = a[j]; a[j] = t;
  }
  return a;
}

/** 図の座標系。s＝1cm あたりの画素、(ox, oy)＝原点（左下手前）の画面位置 */
function voView_(w, h, d, maxPx, topPad) {
  var kx = 0.5 * Math.cos(Math.PI / 6), ky = 0.5 * Math.sin(Math.PI / 6);
  var s = Math.min(maxPx / (w + d * kx), maxPx * 0.8 / (h + d * ky));
  var pad = 120;
  // topPad：図の上に足す余白。画面の左上（右手用は右上）に「せいかい」の数が重なるので、
  // 図の上の外に字を出す図（へこみ）はその高さぶん下げる
  var W = (w + d * kx) * s + pad * 2, H = (h + d * ky) * s + pad * 2 + (topPad || 0);
  return {
    s: s, kx: kx, ky: ky, W: W, H: H,
    p: function (x, y, z) { return [pad + (x + z * kx) * s, H - pad - (y + z * ky) * s]; }
  };
}

function voSvg_(w, h, body) {
  return '<svg viewBox="0 0 ' + voR_(w) + ' ' + voR_(h) + '" xmlns="http://www.w3.org/2000/svg" ' +
         'font-family="sans-serif" font-weight="800">' + body + '</svg>';
}
function voPts_(pts) { return pts.map(function (p) { return voR_(p[0]) + ',' + voR_(p[1]); }).join(' '); }
function voPoly_(pts, fill, stroke, width) {
  return '<polygon points="' + voPts_(pts) + '" fill="' + fill + '" stroke="' + (stroke || VO_LINE) +
         '" stroke-width="' + (width || 4) + '" stroke-linejoin="round"/>';
}
function voText_(x, y, s, size, cls) {
  return '<text' + (cls ? ' class="' + cls + '"' : '') + ' x="' + voR_(x) + '" y="' + voR_(y) + '" font-size="' + (size || 30) +
         '" fill="' + VO_LABEL + '" text-anchor="middle" dominant-baseline="middle">' + s + '</text>';
}

/**
 * 正面の多角形 poly（[x,y] の列、反時計回り）を奥行き d だけ押し出した立体。
 * 上か右を向く面だけを描き、最後に正面を重ねる。
 * 上向きの面と右向きの面は画面上で重ならない。上向きどうしは高いほうが手前、右向きどうしは右のほうが手前。
 */
function voPrism_(v, poly, d) {
  var faces = [], n = poly.length;
  for (var i = 0; i < n; i++) {
    var a = poly[i], b = poly[(i + 1) % n];
    var nx = b[1] - a[1], ny = a[0] - b[0];   // 反時計回りの外向き法線
    if (nx <= 0 && ny <= 0) continue;
    // 手前ほど x・y が大きい。面の中心の (x·kx + y·ky) が小さい（奥の）面から描く
    faces.push({ up: ny > 0, at: ((a[0] + b[0]) / 2) * v.kx + ((a[1] + b[1]) / 2) * v.ky,
                 pts: [v.p(a[0], a[1], 0), v.p(b[0], b[1], 0), v.p(b[0], b[1], d), v.p(a[0], a[1], d)] });
  }
  // へこんだ形では、へこみの底や壁が手前の柱の奥に隠れる。奥の面から描いて上書きさせる
  faces.sort(function (p, q) { return p.at - q.at; });
  var body = faces.map(function (f) { return voPoly_(f.pts, f.up ? VO_FACE[1] : VO_FACE[2]); }).join('');
  return body + voPoly_(poly.map(function (q) { return v.p(q[0], q[1], 0); }), VO_FACE[0]);
}

/**
 * 長さの字だけを、辺 p→q の中点から図の外向き o（画面の単位ベクトル）へ dist 離して書く。
 * 外周の辺は字の位置だけで対応が分かるので、線は引かない（線を足すと図の辺と混ざる）。
 */
function voDim_(p, q, o, dist, str) {
  // 横へ出す字は字の幅ぶん、斜め（奥行き）はその中間だけ離す
  var k = Math.abs(o[0]) > 0.7 ? 34 : o[0] !== 0 ? 26 : 12;
  return voText_((p[0] + q[0]) / 2 + o[0] * (dist + k), (p[1] + q[1]) / 2 + o[1] * (dist + k), str, 30);
}

function voCurve_(a, c, b) {
  return '<path d="M' + voR_(a[0]) + ' ' + voR_(a[1]) + ' Q' + voR_(c[0]) + ' ' + voR_(c[1]) + ' ' +
         voR_(b[0]) + ' ' + voR_(b[1]) + '" fill="none" stroke="' + VO_DIM +
         '" stroke-width="4" stroke-linecap="round"/>';
}

/**
 * へこみの深さ（縦の内側の辺 p→q）。中点から左上へ斜めに引き出し、図の上の外（y＝topY）に字を書く。
 * 縦に引き出すと、引き出し線そのものが長さ（辺）に見える。
 */
function voLeadUp_(p, q, topY, str) {
  var m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2];
  var end = [m[0] - Math.max(60, (m[1] - topY) * 0.45), topY];
  return voCurve_(m, [end[0] + 12, m[1] - (m[1] - topY) * 0.25], end) + voText_(end[0], end[1] - 24, str, 30);
}

/** へこみの幅（横の内側の辺 p→q）。例外として図の中、辺のすぐ下に短い引き出し線つきで書く */
function voLeadDown_(p, q, str) {
  var m = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], end = [m[0] + 16, m[1] + 34];
  return voCurve_(m, [m[0], m[1] + 28], end) + voText_(end[0] + 42, end[1], str, 30);
}

/** 奥行きの辺（右下）に対する外向き：辺の向き (cos30°, -sin30°) に垂直で下向き */
var VO_OUT_D = [0.5, 0.866];

/** 直方体 w×h×d の図と、たて（奥行き）・よこ・高さの3辺の長さ。labels は {w,h,d} の表示文字（空なら書かない） */
function voBoxFig_(w, h, d, labels, extra) {
  var v = voView_(w, h, d, 380);
  var body = voPrism_(v, [[0, 0], [w, 0], [w, h], [0, h]], d);
  if (labels.w) body += voDim_(v.p(0, 0, 0), v.p(w, 0, 0), [0, 1], 16, labels.w);
  if (labels.h) body += voDim_(v.p(0, 0, 0), v.p(0, h, 0), [-1, 0], 16, labels.h);
  if (labels.d) body += voDim_(v.p(w, 0, 0), v.p(w, 0, d), VO_OUT_D, 16, labels.d);
  return voSvg_(v.W, v.H, body + (extra ? extra(v) : ''));
}

/* ============================================================
 *  ① つみき
 * ============================================================ */

/** a×b×c に積んだ立方体の、見えている数（手前・上・右の3面） */
function voVisible_(a, b, c) { return a * b * c - (a - 1) * (b - 1) * (c - 1); }

function voBlocks_(rand) {
  var a, b, c;
  do { a = ri_(rand, 2, 5); b = ri_(rand, 2, 4); c = ri_(rand, 2, 4); } while (a * b * c < 10 || a * b * c > 99);
  var v = voView_(a, c, b, 360), body = voPrism_(v, [[0, 0], [a, 0], [a, c], [0, c]], b), grid = '';
  function ln(p, q) { grid += 'M' + voR_(p[0]) + ' ' + voR_(p[1]) + 'L' + voR_(q[0]) + ' ' + voR_(q[1]); }
  var i;
  for (i = 1; i < a; i++) { ln(v.p(i, 0, 0), v.p(i, c, 0)); ln(v.p(i, c, 0), v.p(i, c, b)); }
  for (i = 1; i < c; i++) { ln(v.p(0, i, 0), v.p(a, i, 0)); ln(v.p(a, i, 0), v.p(a, i, b)); }
  for (i = 1; i < b; i++) { ln(v.p(0, c, i), v.p(a, c, i)); ln(v.p(a, 0, i), v.p(a, c, i)); }
  body += '<path d="' + grid + '" stroke="' + VO_LINE + '" stroke-width="3" fill="none"/>';
  return {
    t: 'A', q: ['1cm³の つみきは', 'なんこ？'], f: ['こ'], ans: { 'こ': a * b * c },
    tag: 'A:' + a + 'x' + b + 'x' + c + ' みえる' + voVisible_(a, b, c),
    fig: voSvg_(v.W, v.H, body)
  };
}

/* ============================================================
 *  ② こうしき
 * ============================================================ */

function voCuboid_(rand) {
  var w, h, d;
  do { w = ri_(rand, 3, 12); h = ri_(rand, 2, 10); d = ri_(rand, 2, 9); }
  while (w * h * d < 100 || w * h * d > 999 || w === h || h === d || w === d);
  return {
    t: 'B', q: ['たいせきは'], f: ['cm³'], ans: { 'cm³': w * h * d },
    tag: 'B:よこ' + w + ' たて' + d + ' たかさ' + h,
    fig: voBoxFig_(w, h, d, { w: w + 'cm', h: h + 'cm', d: d + 'cm' })
  };
}

function voCube_(rand) {
  var e = ri_(rand, 5, 9);
  return {
    t: 'C', q: ['りっぽうたいの', 'たいせきは'], f: ['cm³'], ans: { 'cm³': e * e * e },
    tag: 'C:1ぺん' + e,
    fig: voBoxFig_(e, e, e, { w: e + 'cm' })
  };
}

/** 体積と2辺から残りの1辺。答えは 10〜30cm の2桁 */
function voInverse_(rand) {
  var x = ri_(rand, 10, 30), a = ri_(rand, 2, 9), b = ri_(rand, 2, 9), which = ri_(rand, 0, 2);
  // よこ・たて・たかさ の順。which の位置が求める辺
  var dims = which === 0 ? [x, a, b] : which === 1 ? [a, x, b] : [a, b, x];
  var V = a * b * x, lab = { w: dims[0] + 'cm', d: dims[1] + 'cm', h: dims[2] + 'cm' };
  var key = ['w', 'd', 'h'][which];
  lab[key] = '？';
  return {
    t: 'D', q: ['たいせき ' + V + 'cm³', '？は'], f: ['cm'], ans: { cm: x },
    tag: 'D:' + V + ' ' + a + 'x' + b,
    fig: voBoxFig_(dims[0], dims[2], dims[1], lab)
  };
}

/* ============================================================
 *  ③ たんい（4択）
 *  誤りの選択肢は誤概念ごとに1つ。並びは tag に残す
 * ============================================================ */

function voUnit_(rand) {
  var n = ri_(rand, 2, 9), k = ri_(rand, 0, 6), t, ask, right, wrong;
  switch (k) {
    case 0: t = 'E'; ask = ['1m³は', 'なんcm³？']; right = 1000000; wrong = [100, 10000, 1000]; break;
    case 1: t = 'E'; ask = [n + 'm³は', 'なんcm³？']; right = n * 1000000; wrong = [n * 100, n * 10000, n * 1000]; break;
    case 2: t = 'J'; ask = ['1Lは', 'なんcm³？']; right = 1000; wrong = [10, 100, 10000]; break;
    case 3: t = 'J'; ask = [n * 1000 + 'cm³は', 'なんL？']; right = n; wrong = [n * 10, n * 100, n * 1000]; break;
    case 4: t = 'K'; ask = ['1mLは', 'なんcm³？']; right = 1; wrong = [10, 100, 1000]; break;
    case 5: t = 'K'; ask = [n * 100 + 'mLは', 'なんcm³？']; right = n * 100; wrong = [n, n * 10, n * 1000]; break;
    default: t = 'N'; ask = ['1m³は', 'なんL？']; right = 1000; wrong = [10, 100, 1000000]; break;
  }
  var order = voShuffle_(rand, [right].concat(wrong));
  // 2×2 に並べる。横1列だと図が横長になり、数字が小さく縮む
  var W = 360, H = 140, body = '';
  order.forEach(function (val, i) {
    var x = (i % 2) * W, y = Math.floor(i / 2) * H;
    body += '<g data-pick="' + (i + 1) + '">' +
            '<rect class="pkb" x="' + (x + 20) + '" y="' + (y + 20) + '" width="' + (W - 40) + '" height="' + (H - 40) +
            '" rx="6" fill="#000" fill-opacity="0" stroke="' + VO_LINE + '" stroke-width="3"/>' +
            voText_(x + 64, y + H / 2, VO_MARK[i], 40) +
            voText_(x + W / 2 + 24, y + H / 2, String(val), 48, 'pkv') + '</g>';
  });
  return {
    t: t, q: ask, f: [''], ans: { '': order.indexOf(right) + 1 },
    tag: t + ':' + ask[0] + ' ' + order.join('-'),
    fig: voSvg_(W * 2, H * 2, body)
  };
}

/* ============================================================
 *  ④ ふくごう
 * ============================================================ */

/** L字：左が高い。分けて足す／大きく取って引く、の2通りで出せる */
function voLshape_(rand) {
  var W, H, w2, h1, d, V;
  do {
    W = ri_(rand, 6, 12); H = ri_(rand, 5, 10); w2 = ri_(rand, 2, W - 3); h1 = ri_(rand, 2, H - 3); d = ri_(rand, 2, 6);
    V = d * (w2 * H + (W - w2) * h1);
  } while (V < 100 || V > 999);
  var poly = [[0, 0], [W, 0], [W, h1], [w2, h1], [w2, H], [0, H]];
  var v = voView_(W, H, d, 380), body = voPrism_(v, poly, d);
  var top = d * v.ky * v.s;   // 上面が正面より上へはみ出す高さ
  body += voDim_(v.p(0, 0, 0), v.p(W, 0, 0), [0, 1], 16, W + 'cm') +
          voDim_(v.p(0, 0, 0), v.p(0, H, 0), [-1, 0], 16, H + 'cm') +
          voDim_(v.p(0, H, 0), v.p(w2, H, 0), [0, -1], top + 16, w2 + 'cm') +
          voDim_(v.p(W, 0, d), v.p(W, h1, d), [1, 0], 16, h1 + 'cm') +
          voDim_(v.p(W, 0, 0), v.p(W, 0, d), VO_OUT_D, 16, d + 'cm');
  return {
    t: 'F', q: ['たいせきは'], f: ['cm³'], ans: { 'cm³': V },
    tag: 'F:よこ' + W + ' たかさ' + H + ' うえ' + w2 + ' だん' + h1 + ' おく' + d,
    fig: voSvg_(v.W, v.H, body)
  };
}

/** 凹字：上のまん中をへこませた形。大きく取って引くのが近道 */
function voNotch_(rand) {
  var W, H, n, m, x0, d, V;
  do {
    W = ri_(rand, 7, 12); H = ri_(rand, 4, 9); n = ri_(rand, 2, W - 4); m = ri_(rand, 2, H - 2);
    x0 = ri_(rand, 2, W - n - 2); d = ri_(rand, 2, 6);
    V = d * (W * H - n * m);
  } while (V < 100 || V > 999);
  var poly = [[0, 0], [W, 0], [W, H], [x0 + n, H], [x0 + n, H - m], [x0, H - m], [x0, H], [0, H]];
  var v = voView_(W, H, d, 380, 90), body = voPrism_(v, poly, d);
  // へこみの幅と深さは図の内側の辺なので、引き出し線（学年の色）で示す。
  // 深さは左の壁の中点から左上へ斜めに図の外へ、幅は底の辺のすぐ下（図の中）へ
  var topY = v.p(0, H, d)[1] - 16;
  body += voDim_(v.p(0, 0, 0), v.p(W, 0, 0), [0, 1], 16, W + 'cm') +
          voDim_(v.p(0, 0, 0), v.p(0, H, 0), [-1, 0], 16, H + 'cm') +
          voLeadDown_(v.p(x0, H - m, 0), v.p(x0 + n, H - m, 0), n + 'cm') +
          voLeadUp_(v.p(x0, H - m, 0), v.p(x0, H, 0), topY, m + 'cm') +
          voDim_(v.p(W, 0, 0), v.p(W, 0, d), VO_OUT_D, 16, d + 'cm');
  return {
    t: 'G', q: ['たいせきは'], f: ['cm³'], ans: { 'cm³': V },
    tag: 'G:よこ' + W + ' たかさ' + H + ' へこみ' + n + 'x' + m + ' おく' + d,
    fig: voSvg_(v.W, v.H, body)
  };
}

/* ============================================================
 *  ⑤ ようせき（厚さ1cmの板で作った、ふたの無い入れ物）
 * ============================================================ */

/** 外のり w×h×d の箱。上の口に内のりの縁を描き、「あつさ1cm」と書く */
function voTubFig_(w, h, d) {
  return voBoxFig_(w, h, d, { w: w + 'cm', h: h + 'cm', d: d + 'cm' }, function (v) {
    var rim = [v.p(1, h, 1), v.p(w - 1, h, 1), v.p(w - 1, h, d - 1), v.p(1, h, d - 1)];
    return voPoly_(rim, 'rgba(0,0,0,.35)', VO_INK, 3) +
           voText_(v.W / 2, 28, 'いたの あつさ 1cm', 28);
  });
}

function voCapacity_(rand) {
  var a, b, c;   // 内のり（よこ・たて・深さ）
  do { a = ri_(rand, 4, 12); b = ri_(rand, 3, 10); c = ri_(rand, 3, 10); } while (a * b * c < 100 || a * b * c > 999);
  var w = a + 2, d = b + 2, h = c + 1;
  return {
    t: 'H', q: ['ようせきは'], f: ['cm³'], ans: { 'cm³': a * b * c },
    tag: 'H:そと' + w + 'x' + d + 'x' + h + ' そとのせき' + w * d * h,
    fig: voTubFig_(w, h, d)
  };
}

/** 内のりの積が 1000 の倍数（1〜9L）になる組 */
var VO_LITER_ = (function () {
  var s = [5, 10, 15, 20, 25, 30, 40], out = [];
  s.forEach(function (a) { s.forEach(function (b) { s.forEach(function (c) {
    var p = a * b * c;
    if (p % 1000 === 0 && p / 1000 >= 1 && p / 1000 <= 9) out.push([a, b, c]);
  }); }); });
  return out;
})();

function voLiter_(rand) {
  var t = pick_(rand, VO_LITER_), a = t[0], b = t[1], c = t[2];
  var w = a + 2, d = b + 2, h = c + 1;
  return {
    t: 'I', q: ['ようせきは', 'なんL？'], f: ['L'], ans: { L: a * b * c / 1000 },
    tag: 'I:そと' + w + 'x' + d + 'x' + h,
    fig: voTubFig_(w, h, d)
  };
}

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['volume'];

// ===== apps/grade3/weight/Unit.gs =====
/**
 * Unit.gs — おもさ（g・kg の換算、たし算・ひき算）
 * 3年「重さ」に対応する。
 */

// 単元の登録。1つの GAS に全単元をまとめても名前がぶつからないよう、UNIT_DEFS['<id>'] に置く。
// 下の行（ファイルの最後）で、単元が1つだけのプロジェクトでは UNIT にもなる（今までの設置と同じに動く）。
var UNIT_DEFS = UNIT_DEFS || {};
UNIT_DEFS['weight'] = {
  id: 'weight',
  grade: 3,                 // 学年（1〜6）。置き場 apps/grade3/ と一致させる（tests/contract が照合する）
  title: 'おもさ タイムアタック！',
  shortTitle: 'おもさ',   // 復習TAの格子に出す名前（4文字まで）
  teacherTitle: 'おもさ 設定・分析',

  defaults: {
    dial_size: 64,      // はかりの文字盤・拡大窓の大きさの上限（画面の高さに対する%）
    // 最初のメニューの背景に敷く「成長する図形」（九九と同じ仕組み。docs/ARCHITECTURE.md「背景の床」）
    floor_on: 1,
    floor_per_answer: 0.75
  },

  /** 表示だけの設定。出題（dial の max / step / at）には触れない */
  settings: [
    { key: 'dial_size', label: 'はかりの大きさ',
      note: '画面の高さに対する%の上限。20〜70。既定では画面の空き高さのほうが先に効くので、'
          + '小さくしたいときだけ下げる。既存の設定が44のままだと図が縮むので64に上げる',
      min: 20, max: 70, step: 2 },
    { key: 'floor_on', label: 'メニューの背景の図形', type: 'onoff',
      note: '正答を重ねるほど育つ模様。表示しないと無地になる' },
    { key: 'floor_per_answer', label: '1正答あたりの図形の育ち',
      note: '1分に20問解ける速さの問題を1問正解したときに増えるタイルの枚数。解きにくい問題（1分で解ける数が少ない）ほど1問で多く育つ（速さはこのサイトの記録から自動で出す）。0.75 なら、1分20問の速さでおよそ6,600問で全部そろう',
      min: 0.05, max: 10, step: 0.05 }
  ],

  /**
   * 床の図形と第二の色。このサイトは円弧の曼荼羅（正方形のマスに四分円の弧、4回対称）。
   * 台帳は design リポジトリの growing-figures/COLORS.md
   */
  floorPattern: 'mandala',
  floorColor: 'amethyst',

  /** 出題に出る単位と、その表示色（空文字は既定のグレー） */
  units: { kg: '#F1B1E4', g: '' },

  modes: [
    { id: 1, name: 'かんさん きほん',   desc: '3kg=□g ／ 5000g=□kg' },
    { id: 2, name: 'かんさん ぜんぶ',   desc: '1200g=□kg□g もあり' },
    { id: 3, name: 'けいさん たしざん', desc: '1kg300g + 500g' },
    { id: 4, name: 'けいさん ひきざん', desc: '2kg100g − 1kg700g' },
    { id: 5, name: 'めもり きほん', wide: true,     desc: '1kgのはかり（1目もり5g）' },
    { id: 6, name: 'めもり ぜんぶ', wide: true,     desc: '2kgのはかり（1目もり10g）' }
  ],

  types: {
    C: 'kg→g', D: 'g→kg', A: 'g→kg g', B: 'kg g→g',
    E: 'たしざん', F: 'ひきざん',
    G: 'めもり 1kg', H: 'めもり 2kg'
  },

  /**
   * 自動確定に使う桁数（宣言のみ。この問題の答え(ans)は参照しない）。
   * 問題型ごとに宣言する。モードキーにすると「かんさん ぜんぶ」で
   * A の g（kg g の下位、3桁）と B・C の g（合計、4桁）が同じ g キーで衝突し、
   * どちらかが必ず壊れる。型キーならこの衝突は起きない。
   * 値は gen の値域設計から一意に決まる（下の item を参照）。
   */
  digitCap: {
    C: { g: 4 },            // k*1000（k=1〜9） → 1000〜9000 で常に4桁
    D: { kg: 1 },           // k（1〜9） → 常に1桁
    A: { kg: 1, g: 3 },     // kg=1〜9、g=100〜900（100の倍数）
    B: { g: 4 },            // k*1000+m（m=100〜900） → 1100〜9900 で常に4桁
    E: { kg: 1, g: 3 },     // 繰り上がり後も kg=1〜9、g部は0を避けた100〜900
    F: { kg: 1, g: 3 },     // kg=0〜4（0も1桁）、g部は100〜900
    G: { g: 3 },            // 1kgのはかり：100〜980g に限るので常に3桁
    H: { kg: 1, g: 3 }      // 2kgのはかり：kg=1、g部は110〜990
  },

  tips:
    '<b>weak_child</b>：児童ごと・問題型ごとの平均想起時間(秒)＝出題から<b>最初のキーを押すまで</b>。<br>' +
    '打鍵の時間を含まないので、答えの桁数が違う型どうしを並べて比べてよい' +
    '（kg→g は4桁、g→kg は1桁なので、送信までの時間で比べると桁数の差がそのまま乗る）。<br>' +
    '・kg→g と g→kg だけ遅い → 1000倍の関係そのものが未定着<br>' +
    '・g→kg g が遅い → 位取りで分ける操作につまずいている<br>' +
    '・たしざんよりひきざんが極端に遅い → 繰り下がりが課題<br>' +
    '・平均は基準内なのに<b>ゆらぎ</b>が大きい → 覚えている時と数えている時が混ざっている。' +
    '平均だけを見ていると素通りする層で、必要なのは手続きの練習ではなく想起の練習<br><br>' +
    '<b>weak_class</b> の下段が<b>よくある誤答の一覧</b>。' +
    '1200g を「12kg 0g」とする<b>1000倍のずれ</b>や、' +
    '3kg50g を「350」とする<b>位取りの崩れ</b>が、実際の答えとして見える。',

  /** めもりは合計で判定する（1kg500g も 1500 も正解にする） */
  byTotal: function (item) { return item.t === 'G' || item.t === 'H'; },
  /** 合計判定に使う換算率（g 換算）。児童画面にもそのまま渡る */
  scale: { kg: 1000, g: 1 },

  /** weak_class / mistakes で「1/200」を「1kg200g」のように単位つきで表示するための単位マップ */
  fieldsByType: {
    C: ['g'], D: ['kg'], A: ['kg', 'g'], B: ['g'],
    E: ['kg', 'g'], F: ['kg', 'g'],
    G: ['g'], H: ['kg', 'g']
  },

  gen: function (rand, mode) {
    var pool;
    if (mode === 1) pool = ['C', 'D'];
    else if (mode === 2) pool = ['A', 'B', 'C', 'D'];
    else if (mode === 3) pool = ['E'];
    else if (mode === 4) pool = ['F'];
    else if (mode === 5) pool = ['G'];
    else pool = ['H'];
    return this.item(rand, pick_(rand, pool));
  },

  item: function (rand, type) {
    var k, m, m2, sum, a, b, res;

    if (type === 'C') {                        // 3kg = □g
      k = ri_(rand, 1, 9);
      return { t: 'C', q: [String(k), 'kg'], f: ['g'], ans: { g: k * 1000 }, tag: k + 'kg' };
    }
    if (type === 'D') {                        // 5000g = □kg
      k = ri_(rand, 1, 9);
      return { t: 'D', q: [String(k * 1000), 'g'], f: ['kg'], ans: { kg: k }, tag: (k * 1000) + 'g' };
    }
    if (type === 'A') {                        // 1200g = □kg□g（g部は3桁固定＝桁数が漏れない）
      k = ri_(rand, 1, 9); m = ri_(rand, 1, 9) * 100;
      return { t: 'A', q: [String(k * 1000 + m), 'g'], f: ['kg', 'g'],
               ans: { kg: k, g: m }, tag: (k * 1000 + m) + 'g' };
    }
    if (type === 'B') {                        // 1kg500g = □g（答えは常に4桁）
      k = ri_(rand, 1, 9);
      m = pick_(rand, [100, 200, 300, 400, 500, 600, 700, 800, 900]);
      return { t: 'B', q: [String(k), 'kg', String(m), 'g'], f: ['g'],
               ans: { g: k * 1000 + m }, tag: k + 'kg' + m + 'g' };
    }
    if (type === 'G') {                        // 1kgのはかり。1目もり5g、100gごとに数字
      // 100〜980g に限るのは、1〜2桁の答えを混ぜると桁数が定まらず自動確定できないため。
      // 教科書のはかりに合わせて、1目もりは5g（0gと100gの間に20目もり）。
      var g1 = ri_(rand, 20, 196) * 5;
      return { t: 'G',
               dial: { max: 1000, step: 5, label: 100, at: g1,
                       unit: 'g', big: 1000, bigUnit: 'kg' },
               q: [], f: ['g'], ans: { g: g1 }, tag: g1 + 'g' };
    }
    if (type === 'H') {                        // 2kgのはかり。1目もり10g、200gごとに数字
      // 1kgを超えた位置だけを出し「何kg何g」で答えさせる。kg欄は常に1になるが、
      // 2kgのはかりで1kg超を読めば必ずそうなる（教科書の問題も 1kg200g / 1kg500g）。
      // 答えの桁数を揃えるため g部は110〜990に限る。
      var g2 = ri_(rand, 11, 99) * 10;
      return { t: 'H',
               dial: { max: 2000, step: 10, label: 200, at: 1000 + g2,
                       unit: 'g', big: 1000, bigUnit: 'kg' },
               q: [], f: ['kg', 'g'], ans: { kg: 1, g: g2 }, tag: (1000 + g2) + 'g' };
    }
    if (type === 'E') {                        // 1kg300g + 500g = □kg□g
      k = ri_(rand, 1, 8); m = ri_(rand, 1, 9) * 100; m2 = ri_(rand, 1, 9) * 100;
      sum = k * 1000 + m + m2;
      if (sum % 1000 === 0) { m2 += 100; sum += 100; }      // g部が0になるのを避ける
      return { t: 'E', q: [String(k), 'kg', String(m), 'g', '+', String(m2), 'g'],
               f: ['kg', 'g'], ans: { kg: Math.floor(sum / 1000), g: sum % 1000 },
               tag: k + 'kg' + m + 'g+' + m2 + 'g' };
    }

    // F: ひきざん。答えを先に決めてから引く数を作る。
    // 引かれる数を先に決めると、答えの kg 部が 0〜1 に偏る。
    // res(答えのg部)は100〜4900、b(引く数)は1100〜4900なので a=res+bは常に1200〜9800。
    // 桁あふれ・繰り上がりは値域の設計自体で構造的に起きない（到達しない補正は置かない）。
    res = ri_(rand, 0, 4) * 1000 + ri_(rand, 1, 9) * 100;
    b = ri_(rand, 1, 4) * 1000 + ri_(rand, 1, 9) * 100;
    a = res + b;

    var qa = (a % 1000 === 0) ? [String(a / 1000), 'kg']
           : [String(Math.floor(a / 1000)), 'kg', String(a % 1000), 'g'];
    var qb = (b % 1000 === 0) ? [String(b / 1000), 'kg']
           : [String(Math.floor(b / 1000)), 'kg', String(b % 1000), 'g'];
    return { t: 'F', q: qa.concat(['-'], qb), f: ['kg', 'g'],
             ans: { kg: Math.floor((a - b) / 1000), g: (a - b) % 1000 },
             tag: a + '-' + b };
  }
};

// 単元が1つだけのプロジェクト・テスト・プレビューでは、この単元が UNIT になる。
// 全単元をまとめたプロジェクトでは、呼び出しごとに Core が UNIT を差し替える。
var UNIT = UNIT || UNIT_DEFS['weight'];

return {
  "doGet": (typeof doGet === 'function' ? doGet : undefined),
  "apiCall": (typeof apiCall === 'function' ? apiCall : undefined),
  "setup": (typeof setup === 'function' ? setup : undefined),
  "nightly": (typeof nightlyAggregateAll === 'function' ? nightlyAggregateAll : undefined),
  "daily": (typeof resetDailyAll === 'function' ? resetDailyAll : undefined),
  "rollover": (typeof rolloverRosterAll === 'function' ? rolloverRosterAll : undefined),
  "continueAll": (typeof continueAll === 'function' ? continueAll : undefined),
  "sessionSources": (typeof lbSessionSources_ === 'function' ? lbSessionSources_ : undefined),
  "writeForUnit": (typeof lbWriteForUnit_ === 'function' ? lbWriteForUnit_ : undefined),
  "legacySources": (typeof lbLegacySources_ === 'function' ? lbLegacySources_ : undefined),
  "legacySessions": (typeof lbLegacySessions_ === 'function' ? lbLegacySessions_ : undefined),
  "filesLazy": (typeof lbFilesLazy_ === 'function' ? lbFilesLazy_ : undefined)
};
})(); } catch (e) { console.error("アプリ tamath を読み込めません: " + (e && e.message || e)); return { broken: String(e && e.message || e) }; } })();

// ===== アプリ kanzi（sankisuguya-create/kanzi@655f37a） =====
LB_MODULES["kanzi"] = (function () { try { return (function () {
var LB_APP_REPO = "sankisuguya-create/kanzi";
var LB_APP_COMMIT = "655f37a0929d60ccc8376ab43f68825fded539cc";
var LB_RESOLVE_ = function (n) { return /^[A-Za-z][A-Za-z0-9]*$/.test(n) ? eval('typeof ' + n + " === 'function' ? " + n + ' : undefined') : undefined; };
// --- gas/Scheduler.js ---
// 自動生成（tools/build-gas.mjs）。正本は src/scheduler.js
// 出題の計算（純粋関数のみ。画面・保存に依存しない）。設計書 §3・§8 の実装。
// ブラウザでは window.Sched、Node（テスト）と GAS サーバーでは module.exports / グローバル Sched として使う。
(function (root) {
  'use strict';

  // 箱ごとの次回までの日数。かくの箱0（未習）は翌日。設計書 D6（仮の値）
  var INTERVALS = [1, 1, 2, 4, 7, 15];
  var LIMIT = { read: 20, write: 5 }; // 1日の「おすすめ」上限（I5）
  var WRITE_UNLOCK_BOX = 3; // よむがこの箱に達したら かく の「おすすめ」に入れる（D4）
  var MAX_BOX = 5;
  var BASE = Date.UTC(2020, 0, 1);

  // 端末の現地日付を 2020-01-01 からの日数に
  function day(date) {
    var d = date || new Date();
    return Math.floor((Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) - BASE) / 86400000);
  }

  // 進捗1件 = [box, due, reps, last, miss]（last = 最後に答えた時刻 ms。端末間の統合に使う。miss = まちがえた回数）
  // sel: 児童が選んだ漢字 { 字: [1=選んでいる|0=外した, 時刻] }（時刻の新しい方で統合）
  // done: 最後まで終えた回 { 開始時刻: 問題数 }（全モードの学習集計。途中でやめた回は入らない）
  // old: [境目の時刻, 回数, 問題数] … 境目より前に終えた回の合計（サーバーが compact でまとめる。done が際限なく増えないように）
  // bunkai: ぶんかいの問題ごとの記録 { 問題id: [答えた回数, まちがい回数, 最後に答えた時刻, 最後にまちがえた時刻, 役割まちがい累計, 係り先まちがい累計] }
  // setsumei: せつめい文の くみたて（§27）の文章ごとの記録 { 文章id: [答えた回数, まちがい回数, 最後に答えた時刻, 最後にまちがえた時刻, ①段落番号まちがい累計, ②切れ目まちがい累計, ③文さがしまちがい累計] }
  // tp: れんしゅうプリント（漢字テストの練習）の丸つけの記録 { 丸つけした時刻: [点(0〜100), 問題数] または [点, 問題数, 1]（ヒントあり） }（先生画面の 直近2週間の平均点）
  function newProgress() {
    return { v: 2, read: {}, write: {}, sel: {}, done: {}, old: [0, 0, 0], bunkai: {}, setsumei: {}, tp: {} };
  }
  function norm(p) {
    p = p || newProgress();
    p.read = p.read || {}; p.write = p.write || {}; p.sel = p.sel || {}; p.done = p.done || {}; p.bunkai = p.bunkai || {}; p.setsumei = p.setsumei || {}; p.tp = p.tp || {};
    p.old = Array.isArray(p.old) && p.old.length === 3 ? p.old : [0, 0, 0];
    return p;
  }

  function clone(e) { return e ? e.slice() : e; }

  // よむの採点。戻り値は取り消し用の記録
  function answerRead(p, c, ok, today, now) {
    var before = clone(p.read[c]);
    var beforeW = p.write[c] ? p.write[c].slice() : null;
    var e = p.read[c] || [1, today, 0, 0, 0];
    var box = ok ? Math.min(e[0] + 1, MAX_BOX) : 1;
    p.read[c] = [box, today + INTERVALS[box], e[2] + 1, now || 0, (e[4] || 0) + (ok ? 0 : 1)];
    if (box >= WRITE_UNLOCK_BOX && !p.write[c]) p.write[c] = [0, today + INTERVALS[0], 0, now || 0, 0];
    return { kind: 'read', c: c, before: before, beforeW: beforeW };
  }

  // かくの結果。箱0（未習）は成功で箱1、失敗なら箱0のまま。箱1以上は失敗で箱1
  function answerWrite(p, c, ok, today, now) {
    var before = clone(p.write[c]);
    var e = p.write[c] || [0, today, 0, 0, 0];
    var box = ok ? Math.min(e[0] + 1, MAX_BOX) : (e[0] === 0 ? 0 : 1);
    p.write[c] = [box, today + INTERVALS[box], e[2] + 1, now || 0, (e[4] || 0) + (ok ? 0 : 1)];
    return { kind: 'write', c: c, before: before };
  }

  // ぶんかいの採点。ok は正誤、errs はまちがいの内訳 { role: 役割まちがい数, link: 係り先まちがい数 }（先生集計用の累計）
  function answerBunkai(p, pid, ok, errs, now) {
    var before = clone(p.bunkai[pid]);
    var e = p.bunkai[pid] || [0, 0, 0, 0, 0, 0];
    p.bunkai[pid] = [e[0] + 1, e[1] + (ok ? 0 : 1), now || 0, ok ? e[3] : (now || 0),
      e[4] + (errs && errs.role || 0), e[5] + (errs && errs.link || 0)];
    return { kind: 'bunkai', pid: pid, before: before };
  }

  // せつめい文の採点。errs = [①, ②, ③] の まちがい数（先生集計用の累計）
  function answerSetsumei(p, id, ok, errs, now) {
    p.setsumei = p.setsumei || {};
    var before = clone(p.setsumei[id]);
    var e = p.setsumei[id] || [0, 0, 0, 0, 0, 0, 0];
    errs = errs || [];
    p.setsumei[id] = [e[0] + 1, e[1] + (ok ? 0 : 1), now || 0, ok ? e[3] : (now || 0), e[4] + (errs[0] || 0), e[5] + (errs[1] || 0), e[6] + (errs[2] || 0)];
    return { kind: 'setsumei', id: id, before: before };
  }

  function answeredToday(tbl, today) {
    var n = 0;
    for (var c in tbl) if (tbl[c][2] > 0 && tbl[c][3] && day(new Date(tbl[c][3])) === today) n++;
    return n;
  }

  // 「おすすめ」: 期限が来たカード。期限切れが古い順、同じ日なら教科書順。上限で切る（I5）
  function dueList(p, today, order) {
    var idx = {};
    for (var i = 0; i < order.length; i++) idx[order.charAt(i)] = i;
    function pick(tbl, limit) {
      var out = [];
      for (var c in tbl) if (tbl[c][1] <= today && c in idx) out.push(c);
      out.sort(function (a, b) { return (tbl[a][1] - tbl[b][1]) || (idx[a] - idx[b]); });
      return { list: out.slice(0, limit), total: out.length };
    }
    // 今日すでに答えた分は上限から引く（1日の上限。答えた字は期限が明日以降になるので二重には数えない）
    var r = pick(p.read, Math.max(0, LIMIT.read - answeredToday(p.read, today)));
    var w = pick(p.write, Math.max(0, LIMIT.write - answeredToday(p.write, today)));
    return { read: r.list, write: w.list, readTotal: r.total, writeTotal: w.total };
  }

  // ---- 選んだ漢字
  function isSel(p, c) { return !!(p.sel[c] && p.sel[c][0]); }
  function setSel(p, c, on, now) { p.sel[c] = [on ? 1 : 0, now || 0]; }
  function selected(p, order) {
    var out = [];
    for (var i = 0; i < order.length; i++) if (isSel(p, order.charAt(i))) out.push(order.charAt(i));
    return out;
  }

  // ぶんかいは1回5問（利用者の指定）。まだ答えたことがない問題から（問題集は易→難の並び）、
  // 全部に答えたあとは 最後に答えた時刻の古い順に回す
  var BUNKAI_PER_SESSION = 5;
  function bunkaiPick(list, p) {
    var rest = [], done = [];
    for (var i = 0; i < list.length; i++) {
      var e = p.bunkai && p.bunkai[list[i].id];
      (e && e[0] > 0 ? done : rest).push(list[i]);
    }
    done.sort(function (a, b) { return (p.bunkai[a.id][2] || 0) - (p.bunkai[b.id][2] || 0); });
    return rest.concat(done).slice(0, BUNKAI_PER_SESSION);
  }

  // せつめい文は1回1文章（利用者の指定）。まだ答えていない文章を並び（易→難）どおりに、全部答えたら最後に答えた時刻の古い順
  function setsumeiPick(list, p) {
    var tbl = p.setsumei || {}, rest = [], done = [];
    for (var i = 0; i < list.length; i++) (tbl[list[i].id] && tbl[list[i].id][0] > 0 ? done : rest).push(list[i]);
    done.sort(function (a, b) { return (tbl[a.id][2] || 0) - (tbl[b.id][2] || 0); });
    return rest.concat(done).slice(0, 1);
  }

  // まちがいの多い字（児童個人）: 答えたことがあり、まちがいが1回以上ある字を、累積まちがい率 e[4]/e[2] の高い順に
  // 「まちがいの多い字」は2系統ある（design.md §13）。こちらは児童個人の累積まちがい率。学級の集計は classMissTop
  function missList(p, kind, order) {
    var tbl = kind === 'write' ? p.write : p.read, out = [];
    for (var i = 0; i < order.length; i++) {
      var c = order.charAt(i), e = tbl[c];
      if (e && e[2] > 0 && (e[4] || 0) > 0) out.push({ c: c, r: e[4] / e[2], m: e[4] });
    }
    out.sort(function (a, b) { return (b.r - a.r) || (b.m - a.m); });
    return out.map(function (x) { return x.c; });
  }

  // まちがいの多い字（学級の集計。先生・おためし・過年度データで共通の唯一の実装）:
  // perChar = { 字: [答えた人数, 最後の答えがまちがい（よむ箱1）の人数] } → 割合の高い順の上位。
  // 児童個人の missList（累積まちがい率）とは別の指標なので、同じ「まちがいの多い字」でも結果は違うことに注意
  // opts: { minStudents=3 （答えた人数の下限）, minRate=0 （割合の下限）, chars=対象の字（文字列|配列。無ければ全部）, top=10 （0なら全部） }
  function classMissTop(perChar, opts) {
    opts = opts || {};
    var minS = opts.minStudents === undefined ? 3 : opts.minStudents;
    var minR = opts.minRate || 0, out = [], i, c;
    var chars = opts.chars === undefined || opts.chars === null ? null : (typeof opts.chars === 'string' ? Array.from(opts.chars) : opts.chars);
    function add(ch) {
      var v = perChar[ch];
      if (v && v[0] >= minS && v[1] > 0 && v[1] / v[0] >= minR) out.push({ c: ch, s: v[0], b: v[1], r: v[1] / v[0] });
    }
    if (chars) for (i = 0; i < chars.length; i++) add(chars[i]);
    else for (c in perChar) add(c);
    // 割合 → まちがいの人数 → 字（決定的な並びにするため、同率は人数が多い方・さらに字順で決める）
    out.sort(function (a, b) { return (b.r - a.r) || (b.b - a.b) || (a.c < b.c ? -1 : a.c > b.c ? 1 : 0); });
    var top = opts.top === undefined ? 10 : opts.top;
    return top ? out.slice(0, top) : out;
  }

  // 全モードの学習量。木の成長は forestActivity で別に計算する。
  function activity(p) {
    var n = p.old ? p.old[2] : 0;
    for (var k in p.done) n += p.done[k];
    return n;
  }
  // 新しいカード・モード不明の回は学習集計には残し、森には加算しない。ぶんかいは 'b'（葉はカードと同じ色）
  function forestMode(kind) { return ({ read: 'r', write: 'w', bunkai: 'b', setsumei: 'b' })[kind] || 'x'; }
  // 27本ごとに次の森。速度は森ごとに3/4倍。CAPは1画面分であり成長の上限ではない。
  var FOREST_TREES = 27, FOREST_STEP = 36, FOREST_CAP = FOREST_TREES * FOREST_STEP;
  var FOREST_COLORS = 'prwk';
  function emptyForest() { return { legacy: 0, completed: [], log: '', fraction: 0 }; }
  function copyForest(s) { return { legacy: s.legacy, completed: s.completed.map(function (c) { return c.slice(); }), log: s.log, fraction: s.fraction }; }
  // 完成した森は4色の個数だけ保存。問題ごとの文字列や画像を積み上げない。
  function closeForest(s) {
    var counts = [0, 0, 0, 0];
    for (var i = 0; i < s.log.length; i++) counts[FOREST_COLORS.indexOf(s.log[i])]++;
    s.completed.push(counts); s.log = '';
  }
  function growForest(s, count, mode) {
    count = Number(count);
    if (!Number.isFinite(count) || count <= 0) return;
    if (/^[PRWKYB]$/.test(mode)) {
      // 移行前の木はカード分も含めて残す。ただし旧版の上限を超える過去分は復活させない。
      count = Math.min(Math.floor(count), FOREST_CAP - s.legacy);
      s.legacy += count;
      mode = mode.toLowerCase().replace('y', 'k');
    } else if (!/^[rwb]$/.test(mode)) return;
    if (mode === 'b') mode = 'k'; // ぶんかいの葉はカードと同じ色（保存データは4色のまま）
    while (count > 0) {
      var rate = Math.pow(0.75, s.completed.length);
      var needed = (FOREST_CAP - s.log.length - s.fraction) / rate;
      var used = Math.min(count, needed);
      var amount = s.fraction + used * rate;
      var whole = Math.min(FOREST_CAP - s.log.length, Math.floor(amount + 1e-9));
      s.log += mode.repeat(whole);
      s.fraction = Math.max(0, amount - whole);
      count = Math.max(0, count - used);
      if (s.log.length === FOREST_CAP) { closeForest(s); s.fraction = 0; }
      else break;
    }
  }
  function validArchive(s) {
    return s && Number.isInteger(s.legacy) && s.legacy >= 0 && s.legacy <= FOREST_CAP &&
      typeof s.log === 'string' && s.log.length < FOREST_CAP && /^[prwkb]*$/.test(s.log) &&
      Number.isFinite(s.fraction) && s.fraction >= 0 && s.fraction < 1 &&
      Array.isArray(s.completed) && s.completed.every(function (c) {
        return Array.isArray(c) && c.length === 4 && c.every(function (n) { return Number.isInteger(n) && n >= 0; }) &&
          c.reduce(function (a, b) { return a + b; }, 0) === FOREST_CAP;
      });
  }
  // 旧RLEは972字までしか展開しない（大きな過去記録も描画量に比例させない）。
  function legacyLog(f, n) {
    var s = '', match, re = /([prwky])(\d+)/g;
    if (typeof f.rle === 'string') {
      while (s.length < n && (match = re.exec(f.rle))) s += match[1].repeat(Math.min(Number(match[2]), n - s.length));
    } else s = String(f.base || '').slice(0, n).replace(/[^prwky]/g, 'p');
    return (s + 'p'.repeat(Math.max(0, n - s.length))).replace(/y/g, 'k');
  }
  function forestState(p) {
    var f = p.forest || {};
    if (f.v === 2 && validArchive(f.archive)) return f;
    var archive = emptyForest(), modes = {};
    var base = legacyLog(f, Math.min(p.old ? p.old[2] : 0, FOREST_CAP));
    archive.legacy = base.length; archive.log = base;
    if (base.length === FOREST_CAP) closeForest(archive);
    sessionKeys(p).forEach(function (d) {
      var m = (f.modes || {})[d];
      modes[d] = /^[rwkyb]$/.test(m) ? m.toUpperCase() : 'P';
    });
    return { v: 2, archive: archive, modes: modes };
  }
  function sessionKeys(p) { return Object.keys(p.done || {}).sort(function (a, b) { return Number(a) - Number(b); }); }
  function knownForestMode(mode) { return /^[rwxbPRWKYB]$/.test(mode); }
  function forestGrowth(p) {
    var f = forestState(p), s = copyForest(f.archive), modes = f.modes || {};
    sessionKeys(p).forEach(function (d) {
      growForest(s, p.done[d], modes[d]);
    });
    return s;
  }
  function forestActivity(p) {
    var s = forestGrowth(p);
    return s.completed.length * FOREST_CAP + s.log.length + s.fraction;
  }
  function forestRegionLog(s, region) {
    if (region === s.completed.length) return s.log;
    var counts = s.completed[region];
    return counts ? counts.map(function (n, i) { return FOREST_COLORS[i].repeat(n); }).join('') : '';
  }
  function forestLog(p) {
    var s = forestGrowth(p);
    return forestRegionLog(s, s.log.length || s.fraction || !s.completed.length ? s.completed.length : s.completed.length - 1);
  }
  // 境目より前の回を old にまとめる（何回呼んでも同じ結果。境目は前に進むだけ）
  function compact(p, before) {
    norm(p);
    if (!(before > p.old[0])) return p;
    var f = forestState(p), modes = Object.assign({}, f.modes), archive = copyForest(f.archive);
    var o = [before, p.old[1], p.old[2]];
    sessionKeys(p).forEach(function (d) {
      if (Number(d) < before) {
        growForest(archive, p.done[d], modes[d]);
        o[1]++; o[2] += p.done[d];
        delete modes[d]; delete p.done[d];
      }
    });
    p.forest = { v: 2, archive: archive, modes: modes };
    p.old = o;
    for (var t in p.tp) if (Number(t) < before) delete p.tp[t]; // れんしゅうプリントの点は 古い分を捨てる（見るのは直近2週間）
    return p;
  }
  // まとめる境目: 3か月前の月の1日（その時点の現地時刻）
  function compactBefore(now) { return new Date(now.getFullYear(), now.getMonth() - 3, 1).getTime(); }
  function finishSession(p, startedAt, count, kind) {
    if (count > 0) {
      // 先に移行して既存の回と新しい回を区別する。再送や圧縮済みの回は変更しない。
      if (Number(startedAt) < p.old[0] || Object.prototype.hasOwnProperty.call(p.done, String(startedAt))) return;
      var f = forestState(p);
      p.done[String(startedAt)] = count;
      p.forest = { v: 2, archive: copyForest(f.archive), modes: Object.assign({}, f.modes) };
      p.forest.modes[String(startedAt)] = forestMode(kind);
    }
  }

  // ---- 児童画面のボタンのオン・オフ（学級ごと。先生がおためし画面で切り替える）
  // 持つのはオフにしたボタンのキーだけ。m.＝メニューのボタン、s.＝「どの字で やる？」の選び方（読む・書く・カードで共通）
  // 先生画面・児童画面・GAS サーバーが同じ一覧を使う（ここが唯一の定義）
  var GATE_KEYS = ['m.browse', 'm.read', 'm.write', 'm.fk', 'm.fy', 'm.test', 'm.seen', 'm.other', 'o.bunkai', 'o.setsumei', 'o.sakubun', 'o.report', 'o.kumi', 's.test', 's.due', 's.sel', 's.rnd', 's.miss', 't.p50', 't.p10', 't.hint', 't.paper', 't.juku'];
  // 配列・「,」区切りの文字列のどちらでも受け、知らないキー・重なりを除いて GATE_KEYS の順に並べる
  function normGates(v) {
    var list = Array.isArray(v) ? v.map(String) : String(v || '').split(',');
    return GATE_KEYS.filter(function (k) { return list.indexOf(k) >= 0; });
  }

  // ぶんかいの自作問題（設定 bunkai:<学級> に JSON で保存）。形の違うものを除き、係り先番号などを整えて返す。
  // 問題は { id, segs: [{ t: 文節の字（{字|よみ}はルビ）, r: 主|述|修|接|独, m: 係り先番号（修飾語のみ。0=なし） }] }
  // data-src/bunkai.txt の正本と同じ約束を満たすものだけが通る（tools/build-bunkai.mjs と同じ検査）。
  function normBunkai(v) {
    var list = v;
    if (typeof v === 'string') { try { list = JSON.parse(v); } catch (e) { return []; } }
    if (!Array.isArray(list)) return [];
    var ROLE = { '主': 1, '述': 1, '修': 1, '接': 1, '独': 1 }, out = [], seen = {};
    list.forEach(function (p) {
      if (out.length >= 50) return;
      if (!p || typeof p !== 'object' || typeof p.id !== 'string' || !/^[bc][0-9a-z]{1,12}$/i.test(p.id) || seen[p.id]) return;
      var segs = Array.isArray(p.segs) ? p.segs : [];
      if (segs.length < 2 || segs.length > 8) return;
      var clean = [], bad = false, jutu = 0, shugo = 0;
      segs.forEach(function (s) {
        if (bad) return;
        if (!s || typeof s.t !== 'string' || !s.t || s.t.length > 30 || !ROLE[s.r]) { bad = true; return; }
        var m = s.m | 0;
        if (s.r === '修') { if (m < 1 || m > segs.length) { bad = true; return; } }
        else if (m) { bad = true; return; }
        if (s.r === '述') jutu++;
        if (s.r === '主') shugo++;
        clean.push({ t: s.t, r: s.r, m: s.r === '修' ? m : 0 });
      });
      if (bad || jutu !== 1 || shugo > 1) return;
      clean.forEach(function (s, i) {
        if (s.m && (s.m === i + 1 || '主述修'.indexOf(clean[s.m - 1].r) < 0)) bad = true;
      });
      if (bad) return;
      seen[p.id] = 1;
      out.push({ id: p.id, segs: clean });
    });
    return out;
  }

  // ---- 漢字テストの範囲（学級ごとに複数、児童に見せるのは1つ）
  // { active: 見せているテストの id（見せない時は null）, list: [{ id, label, chars }] }
  // 旧形式 { label, chars } は1個だけのテストとして読む（見せていたので active も復元する）
  function normTests(v) {
    var out = { active: null, list: [] };
    if (v && typeof v === 'object') {
      var list = Array.isArray(v.list) ? v.list : (typeof v.chars === 'string' && v.chars ? [{ id: 't1', label: v.label, chars: v.chars }] : []);
      var seen = {};
      list.forEach(function (t, i) {
        if (!t || typeof t !== 'object') return;
        var id = String(t.id || 't' + (i + 1)).slice(0, 24);
        if (seen[id]) return;
        seen[id] = true;
        // okuri: そのテストで 送りがなを問う字（れんしゅうプリントの送りがなの問題は この字だけから出す）。範囲の字の中だけ
        var chars = String(t.chars || ''), okuri = Array.from(String(t.okuri || '')).filter(function (c, k, a) { return chars.indexOf(c) >= 0 && a.indexOf(c) === k; }).join('');
        out.list.push({ id: id, label: String(t.label || '').slice(0, 40), chars: chars, okuri: okuri });
      });
      var active = v.active !== undefined ? v.active : (out.list.length === 1 && !Array.isArray(v.list) ? out.list[0].id : null);
      if (out.list.some(function (t) { return t.id === active; })) out.active = String(active);
    }
    return out;
  }
  // 児童に見せるテスト（旧来の { label, chars } の形で返す）
  function activeTest(tests) {
    var t = normTests(tests), hit = t.list.filter(function (x) { return x.id === t.active; })[0];
    return hit && hit.chars ? { label: hit.label, chars: hit.chars, okuri: hit.okuri || '' } : null;
  }

  // おぼえた字 = よむが箱3以上（chars を渡すとその中だけ数える）
  function learned(p, chars) {
    var n = 0;
    if (chars) { for (var i = 0; i < chars.length; i++) if (p.read[chars[i]] && p.read[chars[i]][0] >= WRITE_UNLOCK_BOX) n++; return n; }
    for (var c in p.read) if (p.read[c][0] >= WRITE_UNLOCK_BOX) n++;
    return n;
  }

  // 2つの進捗を統合（字ごとに最後に答えた方。選択は時刻の新しい方。終えた回は和集合）
  function merge(a, b) {
    a = norm(a); b = norm(b);
    var out = newProgress();
    ['read', 'write', 'sel'].forEach(function (k) {
      var ta = a[k], tb = b[k], c, t = k === 'sel' ? 1 : 3;
      for (c in ta) out[k][c] = ta[c].slice();
      for (c in tb) {
        var x = out[k][c], y = tb[c];
        if (!x || y[t] > x[t] || (k !== 'sel' && y[t] === x[t] && y[2] > x[2])) out[k][c] = y.slice();
      }
    });
    // ぶんかいは「最後に答えた時刻」の新しい方（同じなら回数の多い方）で採る
    for (var pid in a.bunkai) out.bunkai[pid] = a.bunkai[pid].slice();
    for (var pb in b.bunkai) {
      var bx = out.bunkai[pb], by = b.bunkai[pb];
      if (!bx || by[2] > bx[2] || (by[2] === bx[2] && by[0] > bx[0])) out.bunkai[pb] = by.slice();
    }
    for (var sa in a.setsumei || {}) out.setsumei[sa] = a.setsumei[sa].slice();
    for (var sb in b.setsumei || {}) {
      var sx = out.setsumei[sb], sy = b.setsumei[sb];
      if (!sx || sy[2] > sx[2] || (sy[2] === sx[2] && sy[0] > sx[0])) out.setsumei[sb] = sy.slice();
    }
    var t;
    for (t in a.tp) out.tp[t] = a.tp[t].slice();
    for (t in b.tp) out.tp[t] = b.tp[t].slice();
    // まとめた合計は境目の新しい方（同じなら回数の多い方）。境目より前の回は、その合計に入っているので捨てる
    var o = b.old[0] > a.old[0] || (b.old[0] === a.old[0] && b.old[1] > a.old[1]) ? b.old : a.old, d;
    out.old = o.slice();
    for (d in a.done) if (Number(d) >= o[0]) out.done[d] = a.done[d];
    for (d in b.done) if (Number(d) >= o[0]) out.done[d] = b.done[d];
    out.forest = mergeForest(a, b, out, o === b.old ? b : a);
    return out;
  }

  // 色だけの統合。完了回と集計境界の採用ルールは merge 側で決める。
  function mergeForest(a, b, out, archiveSource) {
    var fa = forestState(a), fb = forestState(b), modes = {}, d;
    for (d in out.done) {
      // 同じ回の再送は一度だけ。旧クライアントに色がなくても既存の色を残す。
      var ma = (fa.modes || {})[d], mb = (fb.modes || {})[d];
      // 更新前から開いていた画面で新たに完了した回も、読む・書くだけを加算する。
      if (a.forest?.v === 2 && b.forest?.v !== 2 && !knownForestMode(ma)) mb = /^[RWB]$/.test(mb) ? mb.toLowerCase() : 'x';
      if (b.forest?.v === 2 && a.forest?.v !== 2 && !knownForestMode(mb)) ma = /^[RWB]$/.test(ma) ? ma.toLowerCase() : 'x';
      // 新旧クライアントが同じ回を返してもv2の対象・対象外の区別を優先する。
      if (a.forest?.v === 2 && b.forest?.v !== 2 && knownForestMode(ma)) modes[d] = ma;
      else modes[d] = knownForestMode(mb) ? mb : knownForestMode(ma) ? ma : 'x';
    }
    var archived = archiveSource;
    if (a.old.every(function (v, i) { return v === b.old[i]; })) {
      // 旧クライアントが同じ集計値だけ返した場合、色のある控えを優先。
      if (a.forest?.v === 2 && b.forest?.v !== 2) archived = a;
      else if (b.forest?.v === 2 && a.forest?.v !== 2) archived = b;
      else {
        var ba = fa.archive, bb = fb.archive;
        var known = function (s) { return s.completed.reduce(function (n, c) { return n + c[1] + c[2] + c[3] + (c[4] || 0); }, 0) + s.log.replace(/p/g, '').length; };
        archived = known(bb) > known(ba) ? b : a;
      }
    }
    return { v: 2, archive: copyForest(forestState(archived).archive), modes: modes };
  }

  // 字エントリ1件が形を保っているか: [箱, 期限, 回数, 最後の時刻, まちがい回数] の5要素の数値で、
  // 箱が範囲内（lo=読む1〜・書く0〜 MAX_BOX）、期限・回数・時刻・まちがい回数が非負
  function checkEntry(e, lo) {
    return Array.isArray(e) && e.length === 5 && e.every(function (x) { return Number.isFinite(x); }) &&
      e[0] >= lo && e[0] <= MAX_BOX && e[1] >= 0 && e[2] >= 0 && e[3] >= 0 && e[4] >= 0;
  }
  // 不変条件の検査（I3）。違反の説明の配列を返す（空なら健全）
  function check(p) {
    var bad = [], c;
    for (c in p.read) if (!checkEntry(p.read[c], 1)) bad.push('read ' + c);
    for (c in p.write) if (!checkEntry(p.write[c], 0)) bad.push('write ' + c);
    for (c in p.bunkai) {
      var e = p.bunkai[c];
      if (!(Array.isArray(e) && e.length === 6 && e.every(function (x) { return Number.isFinite(x) && x >= 0; }))) bad.push('bunkai ' + c);
    }
    for (c in p.setsumei || {}) {
      var se = p.setsumei[c];
      if (!(Array.isArray(se) && se.length === 7 && se.every(function (x) { return Number.isFinite(x) && x >= 0; }))) bad.push('setsumei ' + c);
    }
    for (c in p.tp || {}) {
      var te = p.tp[c];
      if (!(Array.isArray(te) && (te.length === 2 || (te.length === 3 && te[2] === 1)) && te[0] >= 0 && te[0] <= 100 && te[1] > 0)) bad.push('tp ' + c);
    }
    if (p.v !== undefined && p.v !== 2) bad.push('v');
    return bad;
  }

  // れんしゅうプリントの丸つけを記録する
  // hint: ヒントモード（2画目までを先に書いた形）で丸つけした回。平均点には入れず、回数だけ別に数える
  function addTprint(p, now, score, n, hint) { norm(p); p.tp[String(now)] = hint ? [score, n, 1] : [score, n]; }
  // 直近 days 日の れんしゅうプリントの平均点 { avg: ヒントなしの平均点（整数。なければ null）, n: ヒントなしの回数, hint: ヒントありの回数 }。1回もなければ null
  function tprintAvg(p, now, days) {
    var from = now - days * 86400000, sum = 0, n = 0, h = 0;
    for (var t in (p && p.tp) || {}) if (Number(t) >= from && Number(t) <= now + 86400000) { if (p.tp[t][2]) h++; else { sum += p.tp[t][0]; n++; } }
    return n || h ? { avg: n ? Math.round(sum / n) : null, n: n, hint: h } : null;
  }

  var api = {
    INTERVALS: INTERVALS, LIMIT: LIMIT, WRITE_UNLOCK_BOX: WRITE_UNLOCK_BOX, MAX_BOX: MAX_BOX,
    day: day, newProgress: newProgress, norm: norm, answerRead: answerRead, answerWrite: answerWrite, answerBunkai: answerBunkai, answerSetsumei: answerSetsumei,
    dueList: dueList, isSel: isSel, setSel: setSel, selected: selected, missList: missList, classMissTop: classMissTop,
    FOREST_TREES: FOREST_TREES, FOREST_STEP: FOREST_STEP, FOREST_CAP: FOREST_CAP,
    activity: activity, forestLog: forestLog, forestGrowth: forestGrowth, forestActivity: forestActivity, forestRegionLog: forestRegionLog,
    compact: compact, addTprint: addTprint, tprintAvg: tprintAvg, compactBefore: compactBefore, finishSession: finishSession, learned: learned, merge: merge, check: check, checkEntry: checkEntry,
    normTests: normTests, activeTest: activeTest, GATE_KEYS: GATE_KEYS, normGates: normGates, normBunkai: normBunkai, bunkaiPick: bunkaiPick, setsumeiPick: setsumeiPick
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Sched = api;
})(typeof globalThis !== 'undefined' ? globalThis : this);

// GAS 版ずれ検知の版（tools/build-gas.mjs が埋め込む）
Sched.VER = "a152d13";

// --- gas/Genko.js ---
// 自動生成（tools/build-gas.mjs）。正本は src/genko.js（作文の形をそろえる normWork をサーバーでも使う）
// 説明文を書く（設計書 §28）の共通部品：原稿用紙の組み方・見なおしの判定・テンプレート・お手本。
// 画面は app.js の sakubun*()、検査は tests/genko.test.mjs。DOM に触れない（ブラウザ・Node 共通）
//
// 原稿用紙の決まり（一般的な書き方。docs/features/setsumei-writing.md に出典）:
//   400字づめ（1行20マス×20行）。右の行から書き、左へ進む。1マスに1字。改行（段落）は次の行から。
//   「、」「。」「」」などは行の頭に書かない → 前の行の最後のマスに、字といっしょに入れる（hang）
//   「「」などは行の最後のマスに書かない → 次の行へ送る
//   小さい「ゃゅょっ」も1マス（画面で右上に寄せる）
//   1行目＝題名（上を3マスあける）、2行目＝名前（下につめ、いちばん下は1マスあける）、本文は3行目から
(function (root) {
  'use strict';
  var Z = '　', ROWS = 20, COLS = 20;
  var HANG = '、。，．」』）〕】！？';
  var OPEN = '「『（〔【';
  var SMALL = 'ぁぃぅぇぉっゃゅょゎァィゥェォッャュョヮヵヶ';

  // 半角の英数字・記号・空白を全角に（マス目をそろえる。1字下げを半角空白で入れても判定できるように）
  function toZen(s) {
    return String(s).replace(/[!-~]/g, function (c) { return String.fromCharCode(c.charCodeAt(0) + 0xFEE0); }).replace(/ /g, Z).replace(/\r/g, '');
  }

  // 文字ごとに（行 col, マス row）を決める。src の改行1つ＝段落の区切り。
  // 返す: { cells: [{ col, row, c, i, hang?, small? }], pos: [i → { col, row, after? }]（i は src の文字番号、末尾 = src.length）, cols }
  // pos はカーソルの位置（その字の前）。after は「そのマスの後ろ」（行の最後のマスの下）
  function layout(src) {
    src = String(src || '');
    var cells = [], pos = new Array(src.length + 1), col = 0, row = 0, i = 0;
    var lines = src.split('\n');
    for (var li = 0; li < lines.length; li++) {
      var line = lines[li];
      row = 0;
      for (var k = 0; k < line.length; k++, i++) {
        var c = line[k];
        if (row >= ROWS) {
          if (HANG.indexOf(c) >= 0 && k > 0) { cells.push({ col: col, row: ROWS - 1, c: c, i: i, hang: true }); pos[i] = { col: col, row: ROWS - 1, after: true }; continue; }
          col++; row = 0;
        }
        if (OPEN.indexOf(c) >= 0 && row === ROWS - 1) { col++; row = 0; }
        var cell = { col: col, row: row, c: c, i: i };
        if (SMALL.indexOf(c) >= 0) cell.small = true;
        cells.push(cell); pos[i] = { col: col, row: row }; row++;
      }
      pos[i] = row >= ROWS ? { col: col, row: ROWS - 1, after: true } : { col: col, row: row };
      i++; col++;
    }
    return { cells: cells, pos: pos, cols: Math.max(col, 1) };
  }
  function pages(cols) { return Math.max(1, Math.ceil(cols / COLS)); }

  // 名前の行: 下につめて、いちばん下は1マスあける
  function nameLine(name) { name = toZen(name || ''); return Z.repeat(Math.max(0, COLS - 1 - name.length)) + name + Z; }

  // テンプレート（利用者の指定: 穴は【食材】だけ。中は段落の枠＝空の行）
  function template(name) {
    return [Z + Z + Z + 'すがたをかえる【食材】', nameLine(name),
      Z + '【食材】には、いろいろな食べ方のくふうがあります。', '', '', '',
      Z + 'このように、【食材】は、くふうされて、いろいろなすがたになって食べられているのです。'].join('\n');
  }
  function blank(name) { return [Z + Z + Z, nameLine(name), Z].join('\n'); }

  // ---- レポートを書く（設計書 §30。横書き・利用者の指定）。組み方（layout）は縦書きと同じで、画面と印刷で向きだけを変える。
  //   はじめから見出し「１．調べたきっかけや理由／２．調べ方／３．調べて分かったこと／４．まとめ」と〈使った本〉が入っている。
  //   見出しの行・〈使った本〉から後の行は、1マスあけの判定をしない
  var REPORT_HEADS = ['１．調べたきっかけや理由', '２．調べ方', '３．調べて分かったこと', '４．まとめ'];
  var BOOK = '〈使った本〉';
  function isReport(w) { return !!w && (w === 'report' || w.mode === 'report'); }
  function reportTemplate(name) {
    var ls = [Z + Z + Z + '【　　　　　】のくふう', nameLine(name)];
    REPORT_HEADS.forEach(function (h) { ls.push('', h, Z); }); // 見出しの直前は1行あける（利用者の指定）
    ls.push(BOOK, Z);
    return ls.join('\n');
  }
  function isHead(line) { return /^[１-９1-9][．.]/.test(String(line || '')); }
  function isSub(line) { return /^[（(][１-９1-9][）)]/.test(String(line || '')); } // （１）などの小見出し（1マスあけを問わない）

  // ---- 作文例。練習（ふでばこ）は「レポートを組み立てる」、本番（社会「西宮の酒づくり」・地域教材の事実だけ）は「レポートを書く」のヒント（§30）
  //   見出しごとに 2〜3 つ。組み合わせは自由（３に合わない４も えらべる: 違和感に気づかせるため。利用者の指定）。
  //   【 】＝ヒント3で本文に入れた時に穴になる所（自分のことばに かえる）。（１）で始まる行は小見出し（1マスあけない）
  // 練習（ふでばこの道具）: 自分の道具を見れば すぐ調べられる題材。事実は一般に知られた製品のくふうだけ（出典は docs/features/report-writing.md）
  var REPORT_FUDE = { id: 'fude', topic: 'ふでばこの道具（練習）', title: 'ふでばこの道具のくふう', parts: [
    [{ id: '1a', label: 'えんぴつの形に気づいた', lines: ['毎日使っている【えんぴつ】をよく見ると、六角形になっていました。なぜまるくないのだろうと、ふしぎに思いました。そこで、ふでばこの道具のくふうについて調べることにしました。'] },
     { id: '1b', label: '友だちとくらべた', lines: ['【友だち】とふでばこの中の道具をくらべていたら、形や色がいろいろあることに気づきました。どれにも、何かわけがあるのかなと思いました。そこで、ふでばこの道具のくふうについて調べることにしました。'] },
     { id: '1c', label: '新しいふでばこ', lines: ['【三年生になって】、新しいふでばこを買ってもらいました。中の道具を一つずつ見ていると、小さなあなや切りこみがあることに気づきました。そこで、ふでばこの道具のくふうについて調べることにしました。'] }],
    [{ id: '2a', label: '自分の道具を見た', lines: ['自分のふでばこの道具を、一つずつよく見ました。また、【友だちの道具】ともくらべました。'] },
     { id: '2b', label: '本で調べた', lines: ['自分の道具をよく見てから、文ぼう具の本で、そのわけを調べました。'] },
     { id: '2c', label: '人に聞いた', lines: ['自分の道具をよく見てから、【家の人】や先生に、そのわけを聞きました。'] }],
    [{ id: '3a', label: '書く・消すくふう', lines: ['（１）えんぴつの形',
        'えんぴつは、六角形になっています。六角形だと、つくえの上でころがりにくく、三本の指で持ちやすいそうです。',
        '（２）消しゴムのケース',
        '消しゴムの紙のケースには、【角に切りこみ】があります。本には、ケースのはしで消しゴムがおれにくくなるようにしていると書いてありました。'] },
     { id: '3b', label: '正しく使うくふう', lines: ['（１）じょうぎの目もり',
        'じょうぎの０の目もりは、はしから少しはなれた所にあります。はしがすりへっても、正しく長さをはかれるようにしているそうです。',
        '（２）はさみの持つ所',
        'はさみの持つ所は、【二つのあなの大きさ】がちがいます。小さいあなに親ゆび、大きいあなにほかのゆびを入れると、力を入れやすいそうです。'] },
     { id: '3c', label: 'あんぜんのくふう', lines: ['（１）キャップのあな',
        'ペンのキャップには、小さなあながあいています。先生に聞くと、「まちがえてのみこんでしまっても、いきができるようにするためです。」と教えてくれました。',
        '（２）はさみの先',
        '子ども用のはさみは、【刃の先がまるく】なっています。人にささったり、けがをしたりしにくいようにしているそうです。'] }],
    [{ id: '4a', label: '書きやすさ', lines: ['いつも使っているえんぴつや消しゴムにも、書きやすく、使いやすくするくふうがあることが分かりました。とくに、【えんぴつが六角形なのにわけがあったこと】に、おどろきました。こんど、【ほかの文ぼう具】のくふうも見つけたいと思います。'] },
     { id: '4b', label: '使う人のことを考えて', lines: ['ふでばこの道具は、使う人がまちがえずに使えるように考えてつくられていることが分かりました。とくに、【じょうぎの０の目もりの場所】に、おどろきました。こんど、【家にある道具】も、よく見てみたいと思います。'] },
     { id: '4c', label: 'あんぜん', lines: ['ふでばこの道具には、使う人がけがをしないためのくふうがあることが分かりました。とくに、【キャップの小さなあな】に、おどろきました。こんど、【教室にあるほかの物】のあんぜんのくふうも、さがしてみたいと思います。'] }]] };
  var REPORT_EXAMPLES = { id: 'sake', topic: '西宮の酒づくり（本番）', title: '西宮の酒づくりのくふう', parts: [
    [{ id: '1a', label: '社会の学習で知った', lines: ['社会の学習で、西宮には日本酒をつくる工場が多いことを知りました。なぜ西宮で【酒づくりがさかんなのか】、ふしぎに思いました。そこで、酒づくりのくふうについて調べることにしました。'] },
     { id: '1b', label: '酒ミュージアムで見た', lines: ['【家ぞくと】酒ミュージアムに行き、むかしの酒づくりで使った大きなたるを見ました。今はどのように酒をつくっているのか、気になりました。そこで、酒づくりのくふうについて調べることにしました。'] },
     { id: '1c', label: '近くの酒工場', lines: ['【わたしの家の近く】には、酒工場があります。いつも【大きなタンク】を見ながら、中で何をしているのだろうと思っていました。そこで、酒づくりのくふうについて調べることにしました。'] }],
    [{ id: '2a', label: '本で調べた', lines: ['地いきの学習の本を読んで、西宮の酒づくりについて調べました。また、本にのっている酒工場の方や杜氏の方の話を読みました。'] },
     { id: '2b', label: 'ミュージアムを見学した', lines: ['酒ミュージアムを見学して、むかしの酒づくりの道具を見ました。それから、地いきの学習の本で、今の酒工場のようすを調べました。'] },
     { id: '2c', label: '人に聞いた', lines: ['地いきの学習の本で調べてから、【家の人】に酒づくりについて話を聞きました。'] }],
    [{ id: '3a', label: '水と米のくふう', lines: ['（１）水のくふう',
        '本には、「酒づくりにとって、水はいちばん大切なものです。」と書いてありました。西宮では、宮水という水を、海がん近くのいどからくみあげて使っています。【わき出る量や水のせいしつがかわらないように】、いつも気をつけているそうです。',
        '（２）米のくふう',
        '西宮の酒工場では、山田錦という、酒づくりにてきした米を使っています。この米は、【近くの六甲山の北側あたり】でたくさんつくられて、西宮にはこばれてくるそうです。'] },
     { id: '3b', label: '人と工場のくふう', lines: ['（１）人のぎじゅつ',
        '西宮の酒は、杜氏を中心とした蔵人たちがつくっています。杜氏は、蔵の中で酒づくりのけいけんが一番ある人しかできません。杜氏の方は、「酒づくりで問題が起きたときに、蔵人から相談されたら解決の方法を教えています。」とおっしゃっていました。',
        '（２）工場のくふう',
        '今は、ほとんど機械で酒をつくっています。びんにつめる機械は、【１時間に数千本】の酒をびんづめできるそうです。また、工場で働いている人は、【工場の中のそうじ】に一番時間をかけているそうです。'] },
     { id: '3c', label: 'これからのくふう', lines: ['（１）多くの人にのんでもらうくふう',
        '酒工場の方は、日本酒をあまりのまなかった人にものんでもらえるように、【入れ物の色や形】をくふうしたり、ユニークな商品の名前を考えたりしているそうです。',
        '（２）新しいものをつくるくふう',
        '酒工場では、お酒を原料にした【けしょう品】や、日本酒とほかのざいりょうをまぜた新しいお酒もつくっているそうです。さいきんは、外国への輸出もふえていると書いてありました。'] }],
    [{ id: '4a', label: '水・米・人のひみつ', lines: ['西宮の酒づくりには、よい水、よい米、すぐれたぎじゅつをもつ人という、いくつものひみつがあることが分かりました。とくに、【水の量やせいしつがかわらないように気をつけていること】に、おどろきました。こんど、【宮水のいど】を見に行きたいと思います。'] },
     { id: '4b', label: 'のんでもらうくふう', lines: ['酒をつくる人たちは、おいしい酒をつくるだけでなく、多くの人にのんでもらうためのくふうもしていることが分かりました。とくに、【入れ物の色や形まで考えていること】に、おどろきました。こんど、【店で酒のびん】を見るときは、どんなくふうがあるか、さがしてみたいと思います。'] },
     { id: '4c', label: 'むかしと今', lines: ['むかしは人の手で、今は機械で酒をつくっていますが、どちらも人のぎじゅつや気くばりが大切だと分かりました。とくに、【そうじに一番時間をかけていること】に、おどろきました。こんど、【酒ミュージアム】に行って、むかしの道具を見てみたいと思います。'] }]] };
  // ---- レポートを組み立てる（§30。練習「ふでばこの道具」の作文例で、見出しごとに えらんで組み合わせ、合うかを判定する）
  // sel: [1の番号, 2の番号, 3の番号, 4の番号]（0＝ア 1＝イ 2＝ウ）。返す: 合わない所 [{ parts: [見出しの番号…], msg }]（空なら合う）
  //   ４↔３: まとめは ３の くふうの話でないと合わない（ア↔ア・イ↔イ・ウ↔ウ）
  //   ２↔３: ３アは「本には」→ ２は本で調べた（イ）。３ウは「先生に聞くと」→ ２は人に聞いた（ウ）
  //   １↔３: １アは「えんぴつ」がきっかけ → ３にえんぴつ（ア）。１ウは「あなや切りこみ」→ ３ア（切りこみ）か３ウ（あな）
  var KUMI_3 = ['書く・消すくふう', '正しく使うくふう', 'あんぜんのくふう'];
  function kumiCheck(sel) {
    var a = sel[0], b = sel[1], c = sel[2], d = sel[3], out = [];
    if (d !== c) out.push({ parts: [2, 3], msg: 'まとめは「' + KUMI_3[d] + '」の話なのに、３で書いたのは「' + KUMI_3[c] + '」です' });
    if (c === 0 && b !== 1) out.push({ parts: [1, 2], msg: '３に「本には…書いてありました」とあるのに、２の調べ方に 本が 出てきません' });
    if (c === 2 && b !== 2) out.push({ parts: [1, 2], msg: '３に「先生に聞くと」とあるのに、２の調べ方に 人に聞いたことが 出てきません' });
    if (a === 0 && c !== 0) out.push({ parts: [0, 2], msg: 'えんぴつの形が きっかけなのに、３に えんぴつの話が ありません' });
    if (a === 2 && c === 1) out.push({ parts: [0, 2], msg: 'あなや切りこみに 気づいたのが きっかけなのに、３に その話が ありません' });
    return out;
  }
  function kumiText(sel, set) {
    set = set || REPORT_FUDE;
    var ls = [Z + Z + Z + set.title, nameLine('')];
    REPORT_HEADS.forEach(function (h, i) { ls.push('', h); ls = ls.concat(sel[i] >= 0 ? exLines(set.parts[i][sel[i]], false) : [Z + '（まだ えらんでいない）']); });
    return ls.join('\n');
  }
  // 問題: 半分くらいは合う組み合わせ（rnd は 0〜1 を返す関数。検査で決まった値を渡せる）
  function kumiProblem(rnd) {
    rnd = rnd || Math.random;
    var all = []; for (var i = 0; i < 81; i++) all.push([Math.floor(i / 27), Math.floor(i / 9) % 3, Math.floor(i / 3) % 3, i % 3]);
    var ok = all.filter(function (x) { return !kumiCheck(x).length; }), ng = all.filter(function (x) { return kumiCheck(x).length; });
    var list = rnd() < 0.5 ? ok : ng;
    return list[Math.floor(rnd() * list.length)].slice();
  }
  var REPORT_SETS = [REPORT_FUDE, REPORT_EXAMPLES];
  function exLines(ex, holes) { // 本文に入れる行（段落は1マスあけ。小見出しはそのまま）
    return ex.lines.map(function (l) { if (!holes) l = l.replace(/[【】]/g, ''); return isSub(l) ? l : Z + l; });
  }
  // 写す段階の見本（各見出しの1つ目。４ａは３ａに合う）
  function reportCopyModel(name, set) {
    set = set || REPORT_FUDE;
    var ls = [Z + Z + Z + set.title, nameLine(name || '')];
    REPORT_HEADS.forEach(function (h, i) { ls.push('', h); ls = ls.concat(exLines(set.parts[i][0], false)); });
    ls.push(BOOK, Z);
    return ls.join('\n');
  }
  // 見出し hi（0〜3）の下の本文を lines に入れかえる。見出しの行と直前の空き行はそのまま（headSig は変わらない）。見出しがなければ null
  function setSection(text, hi, lines) {
    var ls = String(text || '').split('\n'), h = ls.indexOf(REPORT_HEADS[hi]);
    if (h < 0) return null;
    var j = h + 1;
    while (j < ls.length && !isHead(ls[j]) && ls[j] !== BOOK) j++;
    var end = j; if (j < ls.length && isHead(ls[j]) && ls[j - 1] === '' && j - 1 > h) end = j - 1; // 次の見出しの前の空き行は残す
    return ls.slice(0, h + 1).concat(lines, ls.slice(end)).join('\n');
  }
  // 見出しの行は書きかえられない（利用者の指定）。見出しの行の並びと、直前の空き行を1つの文字列にして、変わったかどうかを比べる
  // （もとの作品に空き行がなくても、その作品の形のまま守る）
  function headSig(text) {
    var ls = String(text || '').split('\n'), out = [];
    ls.forEach(function (l, i) { if (REPORT_HEADS.indexOf(l) >= 0 || (isHead(l) && i >= 2)) out.push((i > 0 && ls[i - 1] === '' ? '_' : '') + l); });
    return out.join('|');
  }
  // お手本（自作。テスト・教科書の文はうつさない。事実の出典は docs/features/report-writing.md）
  var REPORT_SAMPLE = [Z + Z + Z + '図書館の本のならべ方のくふう', nameLine('高木　北子'),
    '', REPORT_HEADS[0],
    Z + 'わたしは、本を読むのがすきで、よく市の図書館に行きます。たくさんの本があるのに、読みたい本がすぐに見つかるのはなぜだろうと思いました。そこで、本のならべ方のくふうについて、調べることにしました。',
    '', REPORT_HEADS[1],
    Z + '図書館についての本を読んでから、市の図書館を見学しました。また、司書の方に話をうかがいました。',
    '', REPORT_HEADS[2],
    Z + '本には、せなかに番号のついたラベルがはってあります。本で調べると、本は、なかみによって０から９の番号に分けられていると書いてありました。',
    Z + '司書の方は、「絵本は、小さい子が自分で取り出せるように、ひくいたなにならべています。」とおっしゃっていました。',
    '', REPORT_HEADS[3],
    Z + '図書館の本は、ただならんでいるのではなく、だれでもさがしやすいように、くふうしてならべられていることが分かりました。こんど図書館に行くときは、ラベルの番号を見て本をさがしたいと思います。',
    BOOK, 'れい　山本花子「図書館のひみつ」〇〇書店、２０２４年、１２ページ'].join('\n');

  // お手本（自作。教科書の文はうつさない: 設計書 §27 と同じ方針。事実の出典は docs/features/setsumei-writing.md）
  var SAMPLE = [Z + Z + Z + 'すがたをかえる葉っぱ', nameLine('高木　北子'),
    Z + '茶の葉には、いろいろな飲み方のくふうがあります。',
    Z + 'まず、つんだ葉をすぐにむして、もんでからかわかすくふうがあります。すぐにねつをくわえると、葉の色が緑のままのこり、緑茶になります。',
    Z + '次に、葉をしばらくおいておくくふうがあります。もんだ葉をおいておくと、色がだんだん茶色にかわっていきます。とちゅうでねつをくわえるとウーロン茶に、さいごまでかえるとこう茶になります。',
    Z + 'さらに、こなにして飲むくふうもあります。おおいをかけて日光をさえぎってそだてた葉を、もまずにむしてかわかし、石うすでひくと、まっ茶になります。',
    Z + 'このように、茶の葉は、くふうされて、いろいろなすがたになって飲まれているのです。'].join('\n');

  function bare(s) { return String(s || '').replace(/[　 ]/g, ''); }
  // 本文の何番目の段落か（line は改行で数えた番号。原稿用紙の「行」とは違うので、児童・先生には段落の番号で言う）
  function paraNo(text, line) { var ls = String(text || '').split('\n'), n = 0; for (var i = 2; i <= line && i < ls.length; i++) if (bare(ls[i])) n++; return n; }
  // 見なおし（要件2）: [{ line, msg }]（line は 0 から。-1 は文章全体）。空の配列なら だいじょうぶ
  //   題名がない・上をあけていない／名前がない／段落のはじめを1マスあけていない／【】の穴が残っている
  function check(text, mode) {
    var lines = String(text || '').split('\n'), out = [], rep = mode === 'report', book = false;
    var t = lines[0] || '', n = lines[1] || '';
    if (!bare(t) || /。/.test(t)) out.push({ line: 0, msg: '1行目に 題名を 書こう', tag: '題名' });
    else if (t.indexOf(Z + Z) !== 0) out.push({ line: 0, msg: '題名は 上を 3マス あけて 書こう', tag: '上を あける' });
    if (!bare(n) || /。/.test(n)) out.push({ line: 1, msg: '2行目に 名前を 書こう', tag: '名前' });
    for (var i = 2; i < lines.length; i++) {
      if (rep && bare(lines[i]) === bare(BOOK)) book = true;
      if (rep && (book || isHead(lines[i]) || isSub(lines[i]))) continue;
      if (bare(lines[i]) && lines[i][0] !== Z) out.push({ line: i, msg: paraNo(text, i) + '番目の 段落：はじめを 1マス あけよう', tag: '1マス あける' });
    }
    if (rep) lines.forEach(function (l, i) { // 見出しの下に まだ何も書いていない
      if (!isHead(l)) return;
      for (var j = i + 1; j < lines.length && !isHead(lines[j]) && bare(lines[j]) !== bare(BOOK); j++) if (bare(lines[j])) return;
      out.push({ line: i, msg: '「' + bare(l).replace(/^[１-９1-9][．.]/, '') + '」を 書こう', tag: '中みを 書く' });
    });
    if (/【[^】]*】/.test(text)) out.push({ line: -1, msg: '【　】の あなを うめよう', tag: 'あな' });
    return out;
  }
  // 題名（一覧に出す名前）
  function title(text) { return bare(String(text || '').split('\n')[0]) || '（題名なし）'; }
  function count(text) { return bare(String(text || '').split('\n').slice(2).join('')).length; } // 本文の字数（題名・名前を除く）
  function paragraphs(text) { return String(text || '').split('\n').slice(2).filter(function (l) { return bare(l); }).length; }

  // 作品の形をそろえる（保存・受け取りの両方で使う）
  var MAX_CHARS = 4000; // 原稿用紙10枚。セルの上限（5万字）に十分届かない
  function normWork(w) {
    w = w || {};
    var o = { id: String(w.id || '').slice(0, 40), text: toZen(String(w.text || '')).slice(0, MAX_CHARS), mode: w.mode === 'free' || w.mode === 'report' ? w.mode : 'tpl', show: !!w.show, updated: Number(w.updated) || 0 };
    o.comments = {};
    if (w.comments && typeof w.comments === 'object') for (var k in w.comments) {
      var c = w.comments[k], line = Number(k);
      if (!(line >= 0 && line < 400) || !c) continue;
      var t = typeof c === 'string' ? c : c.t;
      if (t) o.comments[line] = { t: String(t).slice(0, 200), read: !!(c && c.read), at: Number(c && c.at) || 0 };
    }
    o.fixes = normFixes(w.fixes);
    return o;
  }
  // 段落の順番を入れかえる（line は改行で数えた番号。2行目＝題名・名前の後から）。dir: -1＝前へ（右へ）、+1＝後ろへ（左へ）
  // 返す: { text, map: { もとの行: 新しい行 } }（先生のコメントの付け先を合わせるため）。動かせない時は null
  function moveParagraph(text, line, dir) {
    var ls = String(text || '').split('\n'), to = line + dir;
    if (line < 2 || to < 2 || line >= ls.length || to >= ls.length) return null;
    var t = ls[line]; ls[line] = ls[to]; ls[to] = t;
    var map = {}; map[line] = to; map[to] = line;
    return { text: ls.join('\n'), map: map };
  }
  // コメントの付け先を map で移す（map にない行はそのまま）
  function remapComments(comments, map) {
    var out = {};
    Object.keys(comments || {}).forEach(function (k) { var n = map && (k in map) ? map[k] : Number(k); out[n] = comments[k]; });
    return out;
  }
  // 2つの map を続けて当てた結果（a のあとに b）
  function composeMap(a, b) {
    var res = {}, at = {}, k;
    a = a || {}; b = b || {};
    for (k in a) { var c = Number(a[k]); at[c] = true; res[k] = (c in b) ? Number(b[c]) : c; } // 動いたことのある行
    for (k in b) if (!(k in a) && !at[k]) res[k] = Number(b[k]);                               // まだ動いていない行（もとの位置にいる）
    for (k in res) if (res[k] === Number(k)) delete res[k];
    return res;
  }
  // 先生の修正案（§28 の2回目。W2）: { id, line, start, from, to, at }
  //   line＝改行で数えた段落の番号、start＝その段落の中の何字目（0から）、from＝もとの字、to＝なおした字（空なら消す）。
  //   児童が書きかえても あてはまる所を探せるよう、位置と もとの字の両方を持つ
  function normFixes(list) {
    var out = [];
    (Array.isArray(list) ? list : []).forEach(function (f) {
      if (!f || out.length >= 100) return;
      var line = Number(f.line), start = Number(f.start), from = String(f.from || '').slice(0, 100), to = toZen(String(f.to == null ? '' : f.to)).replace(/\n/g, '').slice(0, 100);
      if (!(line >= 0 && line < 400) || !(start >= 0 && start < 4000) || !from || from === to) return;
      out.push({ id: String(f.id || '').slice(0, 20) || ('f' + out.length), line: line, start: start, from: from, to: to, at: Number(f.at) || 0 });
    });
    return out;
  }
  // 修正案があてはまる所: { at（本文の中の字の番号）, len }。もとの字が見つからなければ null（児童が書きかえた）
  function fixLocate(text, f) {
    var ls = String(text || '').split('\n');
    if (f.line >= ls.length) return null;
    var l = ls[f.line], base = 0, k;
    for (k = 0; k < f.line; k++) base += ls[k].length + 1;
    if (l.substr(f.start, f.from.length) === f.from) return { at: base + f.start, len: f.from.length };
    var best = -1, bd = 1e9, i = l.indexOf(f.from);
    while (i >= 0) { if (Math.abs(i - f.start) < bd) { bd = Math.abs(i - f.start); best = i; } i = l.indexOf(f.from, i + 1); }
    return best >= 0 ? { at: base + best, len: f.from.length } : null;
  }
  // 修正案を当てた本文（あてはまらなければ null）
  function applyFix(text, f) {
    var p = fixLocate(text, f);
    return p ? String(text).slice(0, p.at) + f.to + String(text).slice(p.at + p.len) : null;
  }
  // 段落の入れかえに合わせて、修正案の段落の番号も移す
  function remapFixes(fixes, map) {
    return (fixes || []).map(function (f) { var o = {}; for (var k in f) o[k] = f[k]; if (map && (f.line in map)) o.line = Number(map[f.line]); return o; });
  }
  function newId() { return 'w' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); }

  var Genko = { Z: Z, ROWS: ROWS, COLS: COLS, HANG: HANG, OPEN: OPEN, SMALL: SMALL, MAX_CHARS: MAX_CHARS,
    toZen: toZen, layout: layout, REPORT_HEADS: REPORT_HEADS, BOOK: BOOK, isReport: isReport, reportTemplate: reportTemplate, REPORT_SAMPLE: REPORT_SAMPLE, isHead: isHead, headSig: headSig, isSub: isSub, REPORT_EXAMPLES: REPORT_EXAMPLES, kumiCheck: kumiCheck, kumiText: kumiText, kumiProblem: kumiProblem, REPORT_SETS: REPORT_SETS, REPORT_FUDE: REPORT_FUDE, exLines: exLines, reportCopyModel: reportCopyModel, setSection: setSection, pages: pages, nameLine: nameLine, template: template, blank: blank, SAMPLE: SAMPLE,
    check: check, paraNo: paraNo, moveParagraph: moveParagraph, remapComments: remapComments, normFixes: normFixes, fixLocate: fixLocate, applyFix: applyFix, remapFixes: remapFixes, composeMap: composeMap, title: title, count: count, paragraphs: paragraphs, normWork: normWork, newId: newId };
  if (typeof module !== 'undefined' && module.exports) module.exports = Genko; else root.Genko = Genko;
})(typeof globalThis !== "undefined" ? globalThis : this);

// --- gas/Code.js ---
// 漢字の森 GASサーバー（設計書 §7）。スプレッドシートにバインドして使う。
// シート: 名簿[メール, 学年, 組, 番号, 名前]（児童）／ 教師[メール, 学年, 組]（担当。1人で複数行可。組が空なら その学年の全学級）
//         進捗[メール, read, write, meta, 更新] ／ 設定[キー, 値] ／ 名簿YYYY・進捗YYYY（年度末に「残す」でできる過年度データ）
// 学級のキーは「学年-組」（例 3-1）。設定のキー: grades:<学級>（見せる学年 "1,2,3"）／ pointer:<学級>:<学年>（授業の進度）／ order:<学年>（出題順）
//   ／ gates:<学級>（児童画面でオフにしたボタン "m.write,s.rnd"。Sched.GATE_KEYS）／ sakuShare:<学級>（説明文を書く の読み合い "1"）
//         作文[作品, メール, 学級, 本文, 型, 見せる, コメント, 更新]（説明文を書く §28。1作品＝1行）・作文YYYY（過年度）
// 児童への応答には本人の進捗以外を含めない（不変条件 I7）。先生は担当学級のものだけ読み書きできる。
var STUDENT_RE = /@kyoiku\.edu\.nishi\.or\.jp$/;
var TEACHER_RE = /@edu\.nishi\.or\.jp$/;
// 学年ごとの字数（各学年の字の割り振りに使う）。正本は src/data.js の配当データ。tests/data.test.mjs で照合する
var GRADE_LEN = { 1: 80, 2: 160, 3: 200, 4: 202, 5: 193, 6: 191 };

function doGet() {
  if (inBase_()) return lbPage_();
  return HtmlService.createHtmlOutputFromFile('Index')
    .setTitle('漢字の森')
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// ---- 学習BASE の中で動く時（learning-base の tools/bundle.cjs が、このファイルを関数に包んで LB_APP_COMMIT などを渡す）。
// 単体の GAS（このスプレッドシートに付けたもの）では今まで通り。約束は learning-base の docs/add-app.md
function inBase_() { return typeof LB_APP_COMMIT !== 'undefined'; }
// データのスプレッドシート：単体では付いているもの。学習BASE の中では、BASEシートの台帳 app_sheets の kanzi の行（learning-base src/server/Stores.gs）。
// 台帳に無ければ前の形のスクリプトのプロパティ KANZI_SS_ID を読み、台帳に写す
var SS_ = null;
function kanziSheetId_(peek) {
  if (typeof LbStores !== 'undefined') return LbStores.id('kanzi', '', { legacyProp: 'KANZI_SS_ID', peek: !!peek });
  return String(PropertiesService.getScriptProperties().getProperty('KANZI_SS_ID') || '').trim();
}
function ss_() {
  if (SS_) return SS_;
  if (!inBase_()) return (SS_ = SpreadsheetApp.getActiveSpreadsheet());
  var id = kanziSheetId_(false);
  if (!id) throw new Error('漢字の森のデータの場所が決まっていません（BASEシートの app_sheets に、アプリ「kanzi」・単元は空・スプレッドシートに漢字の森の URL の行を足してください）');
  return (SS_ = SpreadsheetApp.openById(id));
}
function lbReady_() { try { return !!kanziSheetId_(true); } catch (e) { return false; } }
// 一時保存：学習BASE の中では全アプリで1つの置き場を使うので、名前の頭に kanzi: を付ける
function cache_() {
  var c = CacheService.getScriptCache();
  if (!inBase_()) return c;
  return { get: function (k) { return c.get('kanzi:' + k); }, put: function (k, v, t) { return c.put('kanzi:' + k, v, t); }, remove: function (k) { return c.remove('kanzi:' + k); } };
}
// 画面：枠（dist/shell.html。tools/build-gas.mjs が作る）だけを返し、プログラム（src/*.js。約130万字）は jsDelivr から版（コミット）で固定して読む。
// 2回目からはブラウザに保存した分を使う。画面からの呼び出しは、学習BASE の lbCall('app:kanzi', 名前, 引数) を通す
function lbPage_() {
  var base = 'https://cdn.jsdelivr.net/gh/' + LB_APP_REPO + '@' + LB_APP_COMMIT + '/';
  var shim = '<script>window.LB_GAS=function(fn,args){return new Promise(function(ok,ng){google.script.run.withSuccessHandler(ok).withFailureHandler(ng).lbCall("app:kanzi",fn,args);});};' +
    'function kanziLoadFail(){var a=document.getElementById("app");if(a&&!window.kanziFailed){window.kanziFailed=1;a.innerHTML="<p>いま ひらけません。すこし まってから、ひらきなおしてね。</p>";}}<\/script>';
  var html = String(LB_FILES['kanzi/shell'])
    .replace('__KANZI_VER__', String(Sched.VER || '').replace(/[^\w.\-]/g, ''))
    .replace('<!--LB_SHIM-->', shim)
    .replace(/<script src="(src\/[\w.\-\/]+)"><\/script>/g, function (m, f) { return '<script src="' + base + f + '" onerror="kanziLoadFail()"><\/script>'; });
  return HtmlService.createHtmlOutput(html).setTitle('漢字の森').addMetaTag('viewport', 'width=device-width, initial-scale=1');
}
// ---- 名簿を学習BASE に切り替える（所有者だけ）。切り替える前に照らし合わせ、食い違いが0件の時だけ切り替えられる
function owner_() {
  if (!inBase_()) throw new Error('スプレッドシートの所有者が、学習BASE の中で使えます');
  var a = String(Session.getActiveUser().getEmail() || '').toLowerCase(), e = String(Session.getEffectiveUser().getEmail() || '').toLowerCase();
  if (!a || a !== e) throw new Error('スプレッドシートの所有者が、学習BASE の中で使えます');
}
// 返す：{ using, ok, kanziOnly: [{klass,no,name}], classMoved: [{klass→base}], orphanSettings: [キー], baseOnlyClasses: [学級] }
function api_lbRosterCheck() {
  owner_(); begin_();
  var mine = rosterFromSheet_(), base = rosterFromBase_(), byMail = {};
  base.forEach(function (x) { byMail[x.email] = x; });
  var kanziOnly = [], moved = [];
  mine.forEach(function (x) {
    var b = byMail[x.email];
    if (!b) kanziOnly.push({ klass: x.klass, no: x.no, name: x.name });
    else if (b.klass !== x.klass) moved.push({ klass: x.klass, base: b.klass, no: x.no, name: x.name });
  });
  var baseK = {}; base.forEach(function (x) { baseK[x.klass] = true; });
  var mineK = {}; mine.forEach(function (x) { mineK[x.klass] = true; });
  var orphan = Object.keys(settings_()).filter(function (k) {
    var m = /^(?:grades|pointer|gates|bunkai|write|sakuShare|test):([^:]+)/.exec(k); return m && !baseK[m[1]];
  });
  return { using: baseRoster_() ? 'base' : 'sheet', ok: !kanziOnly.length && !moved.length && !orphan.length,
    kanziOnly: kanziOnly, classMoved: moved, orphanSettings: orphan, baseOnlyClasses: Object.keys(baseK).filter(function (k) { return !mineK[k]; }).sort() };
}
function api_lbRosterUse(on) {
  owner_();
  var p = PropertiesService.getScriptProperties();
  if (!on) { p.deleteProperty('KANZI_ROSTER'); return api_lbRosterCheck(); }
  var c = api_lbRosterCheck();
  if (!c.ok) throw new Error('食い違いが残っているので切り替えられません（漢字の森だけにいる児童 ' + c.kanziOnly.length + '人・学級が違う児童 ' + c.classMoved.length + '人・学級の無い設定 ' + c.orphanSettings.length + '件）');
  p.setProperty('KANZI_ROSTER', 'base');
  return api_lbRosterCheck();
}

// 画面から呼べる関数（ここに無いものは呼べない）。api_ を足したらここにも足す（tests/gas.test.mjs が照らし合わせる）
function lbApi_(name, args) {
  var API = { api_archiveAnonymize: api_archiveAnonymize, api_archiveSave: api_archiveSave, api_archiveView: api_archiveView, api_archiveYears: api_archiveYears, api_bunkai: api_bunkai, api_gates: api_gates, api_init: api_init, api_lbRosterCheck: api_lbRosterCheck, api_lbRosterUse: api_lbRosterUse, api_sakuComment: api_sakuComment, api_sakuDelete: api_sakuDelete, api_sakuFix: api_sakuFix, api_sakuFixDel: api_sakuFixDel, api_sakuFriends: api_sakuFriends, api_sakuMine: api_sakuMine, api_sakuRead: api_sakuRead, api_sakuSave: api_sakuSave, api_sakuShare: api_sakuShare, api_sakuTeacher: api_sakuTeacher, api_sakuTeacherDelete: api_sakuTeacherDelete, api_save: api_save, api_setBunkai: api_setBunkai, api_setGates: api_setGates, api_setGrades: api_setGrades, api_setOrder: api_setOrder, api_setPointer: api_setPointer, api_setTests: api_setTests, api_setWriteLevel: api_setWriteLevel, api_teacherView: api_teacherView };
  if (!Object.prototype.hasOwnProperty.call(API, String(name))) throw new Error('呼べない関数です: ' + name);
  return API[name].apply(null, Array.isArray(args) ? args : []);
}

// 初回だけエディタから実行する: シートと見出しを作る
function setup() {
  sheet_('名簿', ['メール', '学年', '組', '番号', '名前']);
  sheet_('教師', ['メール', '学年', '組']);
  sheet_('進捗', ['メール', 'read', 'write', 'meta', '更新']);
  sheet_('設定', ['キー', '値']);
  sakuSheet_();
}

// 1回の実行（google.script.run の1呼び出し）の中だけで使う読み込みの控え。
// シートの読み書きは1回ごとに通信が入って遅いので、同じシート・名簿・設定は1回だけ読む。各 api_ の最初に begin_() で空にする
var MEMO_ = {};
function begin_() { MEMO_ = {}; return me_(); }
function memo_(k, f) { return k in MEMO_ ? MEMO_[k] : (MEMO_[k] = f()); }

function sheet_(name, header) {
  return memo_('sheet:' + name, function () {
    var ss = ss_();
    var sh = ss.getSheetByName(name);
    if (!sh) {
      sh = ss.insertSheet(name);
      sh.getRange(1, 1, 1, header.length).setValues([header]).setFontWeight('bold');
      sh.setFrozenRows(1);
    }
    return sh;
  });
}
function progressSheet_() { return sheet_('進捗', ['メール', 'read', 'write', 'meta', '更新']); }
function settingsSheet_() { return sheet_('設定', ['キー', '値']); }

function me_() {
  var email = String(Session.getActiveUser().getEmail() || '').toLowerCase();
  if (!email) throw new Error('アカウントを確認できません（公開設定を「ドメイン内」にし、学校アカウントで開いてください）');
  if (baseRoster_()) { var bm = Base.me(); return { email: email, role: bm.role === 'teacher' ? 'teacher' : STUDENT_RE.test(email) ? 'student' : 'unknown' }; }
  var role = STUDENT_RE.test(email) ? 'student' : TEACHER_RE.test(email) ? 'teacher' : 'unknown';
  return { email: email, role: role };
}

function findRow_(sh, key) {
  var hit = sh.getRange('A:A').createTextFinder(key).matchEntireCell(true).findNext();
  return hit ? hit.getRow() : 0;
}
// 設定シートを1回で全部読む: { キー: { row, value } }（同じキーが2行あれば上の行）
function settings_() {
  return memo_('settings', function () {
    var sh = settingsSheet_(), n = sh.getLastRow() - 1, out = {};
    if (n > 0) sh.getRange(2, 1, n, 2).getValues().forEach(function (r, i) {
      var k = String(r[0]);
      if (k && !(k in out)) out[k] = { row: i + 2, value: r[1] };
    });
    return out;
  });
}
function setting_(key) { var e = settings_()[key]; return e ? e.value : ''; }
// 設定の書き込みはスクリプトロックで順番にする（先生が複数画面・複数人で同時に変えた時に古い値で上書きしない）
function setSetting_(key, value, after) {
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    var sh = settingsSheet_();
    delete MEMO_.settings; // ロックの中では必ず新しく読む（この実行がロック前に読んだ控えを使い回すと、同時保存で同じキーを二重に足す）
    var all = settings_(), e = all[key];
    if (e) sh.getRange(e.row, 2).setValue(value); else sh.appendRow([key, value]);
    all[key] = { row: e ? e.row : sh.getLastRow(), value: value }; // この実行のあとの読み取りにも新しい値を返す
    if (after) after(); // キャッシュの上書きなど、シートと同じ順番で行う処理はロックの中で（api_setGates）
  } finally {
    lock.releaseLock();
  }
}

// 見出しの名前で列を探して読む（列の順番が変わっても、旧版の[メール, 組]の名簿でも読める）
function table_(name, header) {
  var sh = sheet_(name, header), n = sh.getLastRow() - 1, w = sh.getLastColumn();
  if (n < 1 || w < 1) return [];
  var head = sh.getRange(1, 1, 1, w).getValues()[0].map(String), rows = sh.getRange(2, 1, n, w).getValues();
  return rows.map(function (r) { var o = {}; head.forEach(function (h, i) { o[h] = r[i]; }); return o; });
}
function klassKey_(grade, cls) {
  grade = String(grade === undefined ? '' : grade).trim(); cls = String(cls === undefined ? '' : cls).trim();
  return grade && cls ? grade + '-' + cls : cls; // 学年の列が無い旧版の名簿は、組の値をそのままキーにする
}
// 児童の名簿: [{ email, grade, klass, no, name }]
// 名簿と担当の出どころ：学習BASE の中で、所有者が切り替えた後（スクリプトのプロパティ KANZI_ROSTER が base）は学習BASE の名簿と担当。
// それまでは今まで通り、このスプレッドシートの「名簿」「教師」。切り替える前に api_lbRosterCheck で照らし合わせる
function baseRoster_() { return inBase_() && String(PropertiesService.getScriptProperties().getProperty('KANZI_ROSTER') || '') === 'base'; }
function rosterFromBase_(year) {   // year を渡すと、その年度の名簿（学習BASE の roster_<年度>。無ければ空）
  return (year ? Base.roster(year) : Base.roster()).filter(function (r) { return r.mail && r.name; }).map(function (r) {
    return { email: String(r.mail).toLowerCase(), grade: Number(r.grade) || 0, klass: Base.classKey(r.grade, r.cls), no: r.no || '', name: r.name };
  });
}
function rosterFromSheet_() {
  return table_('名簿', ['メール', '学年', '組', '番号', '名前']).map(function (o) {
    var email = String(o['メール'] || '').trim().toLowerCase();
    var klass = klassKey_(o['学年'], o['組']);
    var g = Number(o['学年']) || Number((klass.match(/^([1-6])/) || [])[1]) || 0;
    return { email: email, grade: g, klass: klass, no: o['番号'] === '' ? '' : o['番号'], name: String(o['名前'] || '') };
  }).filter(function (x) { return x.email && x.klass; });
}
function roster_() {
  if (baseRoster_()) return memo_('roster', rosterFromBase_);
  return memo_('roster', function () { return table_('名簿', ['メール', '学年', '組', '番号', '名前']).map(function (o) {
    var email = String(o['メール'] || '').trim().toLowerCase();
    var klass = klassKey_(o['学年'], o['組']);
    var g = Number(o['学年']) || Number((klass.match(/^([1-6])/) || [])[1]) || 0;
    return { email: email, grade: g, klass: klass, no: o['番号'] === '' ? '' : o['番号'], name: String(o['名前'] || '') };
  }).filter(function (x) { return x.email && x.klass; }); });
}
function classOf_(email) {
  var r = roster_().filter(function (x) { return x.email === email; })[0];
  return r ? r.klass : '';
}
// 先生の担当学級（「教師」シート）。組が空の行は、その学年の名簿にある全学級
function teacherClasses_(email) {
  return memo_('classes:' + email, function () { return teacherClasses0_(email); });
}
function teacherClasses0_(email) {
  var all = {}, out = {};
  if (baseRoster_()) {   // 学習BASE の決まり：教師ドメインの先生は全学級（決定 2026-11-11。作文も含む）
    roster_().forEach(function (x) { all[x.klass] = x.grade; });
    return Object.keys(all).filter(function (k) { var i = k.indexOf('-'); return Base.canSeeClass(email, Number(k.slice(0, i)), k.slice(i + 1)); }).sort();
  }
  roster_().forEach(function (x) { all[x.klass] = x.grade; });
  table_('教師', ['メール', '学年', '組']).forEach(function (o) {
    if (String(o['メール'] || '').trim().toLowerCase() !== email) return;
    var g = String(o['学年'] === undefined ? '' : o['学年']).trim(), c = String(o['組'] === undefined ? '' : o['組']).trim();
    if (c) out[klassKey_(g, c)] = true;
    else if (g) for (var k in all) if (String(all[k]) === g) out[k] = true;
  });
  return Object.keys(out).sort();
}
function requireClass_(klass) {
  var me = requireTeacher_();
  if (teacherClasses_(me.email).indexOf(String(klass)) < 0) throw new Error(klass + ' はあなたの担当学級ではありません（「教師」シートを確認してください）');
  return me;
}
// 担当学級が1つ以上ある先生だけ（過年度データなど 学級を指定しない先生系APIの入口）
function requireAssigned_() {
  var me = requireTeacher_();
  if (!teacherClasses_(me.email).length) throw new Error('担当の学級がありません（「教師」シートを確認してください）');
  return me;
}

// 見せる学年（h＝ひらがな・k＝カタカナ・1〜6年）。未設定なら組名の先頭の数字（例: 3-1 → 3年）、それもなければ3年
function tabList_(list) {
  var seen = {};
  return (list || []).map(function (g) { g = String(g).trim(); return g === 'h' || g === 'k' ? g : Number(g); })
    .filter(function (g) { var ok = (g === 'h' || g === 'k' || (g >= 1 && g <= 6)) && !seen[g]; seen[g] = true; return ok; });
}
function grades_(klass) {
  var list = tabList_(String(setting_('grades:' + klass) || '').split(','));
  if (list.some(function (g) { return typeof g === 'number'; })) return list;
  var m = String(klass).match(/^\s*([1-6])/); // 学級キー「学年-組」の学年
  return [m ? Number(m[1]) : 3];
}
function pointers_(klass) {
  var out = {};
  for (var g = 1; g <= 6; g++) { var v = Number(setting_('pointer:' + klass + ':' + g)) || 0; if (v) out[g] = v; }
  return out;
}
// 漢字テストの範囲（設定のキー test:<学級>）。テストごとに複数管理し、児童に見せるのは1つ。
// { active: id|null, list: [{ id, label, chars }] }。旧形式 { label, chars } も読める（見せている1個のテストとして）
function tests_(klass) {
  try { return Sched.normTests(JSON.parse(setting_('test:' + klass) || 'null')); } catch (e) { return Sched.normTests(null); }
}
function orders_() {
  var out = {};
  for (var g = 1; g <= 6; g++) { var v = validOrder_(g, setting_('order:' + g)); if (v) out[g] = v; }
  return out;
}
function validOrder_(g, s) {
  s = String(s || '');
  var a = Array.from(s);
  return a.length === GRADE_LEN[g] && new Set(a).size === a.length ? s : '';
}

function loadProgress_(email) {
  var sh = progressSheet_();
  var r = findRow_(sh, email);
  if (!r) return { row: 0, p: Sched.newProgress() };
  var v = sh.getRange(r, 2, 1, 3).getValues()[0];
  var p = parseProgress_(v[0], v[1], v[2]), forest = loadForest_(sh, r);
  if (forest) p.forest = forest;
  return { row: r, p: p };
}
// 森の保存領域だけを扱う。A〜E列の形式は先生の集計も使っているため固定。
var FOREST_COLUMN_ = 6;
var FOREST_CHUNK_SIZE_ = 40000;
function loadForest_(sh, row) {
  var count = sh.getLastColumn() - FOREST_COLUMN_ + 1;
  if (count <= 0) return null;
  var raw = sh.getRange(row, FOREST_COLUMN_, 1, count).getValues()[0].join('');
  // 壊れていても（列を消した・手で書きかえた等）開けなくならないようにする。失うのは葉の色だけ（成長量は D列の done・old）
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}
// 形の違う字エントリを取り除く（api_save で統合する前の下ごしらえ）。
// まちがい回数の無い旧形式（4要素の数値）は 0 で補って残す。それ以外の不正（非数値・範囲外・負）は字単位で落とす
function dropBadEntries_(tbl, lo) {
  for (var c in tbl) {
    var e = tbl[c];
    if (Array.isArray(e) && e.length === 4 && e.every(function (x) { return Number.isFinite(x); })) tbl[c] = e.concat(0);
    if (!Sched.checkEntry(tbl[c], lo)) delete tbl[c];
  }
}
function writeProgress_(sh, rowNumber, row, forest) {
  var json = JSON.stringify(forest), chunks = [];
  for (var i = 0; i < json.length; i += FOREST_CHUNK_SIZE_) chunks.push(json.slice(i, i + FOREST_CHUNK_SIZE_));
  var last = sh.getLastColumn(), width = Math.max(FOREST_COLUMN_ - 1 + chunks.length, last);
  // 列を足すのは、今ある列より多く要る時だけ（見出しもその時だけ書く。毎回の保存でシートへの書き込みを増やさない）
  if (FOREST_COLUMN_ - 1 + chunks.length > last) {
    var maxColumns = sh.getMaxColumns();
    if (width > maxColumns) sh.insertColumnsAfter(maxColumns, width - maxColumns);
    sh.getRange(1, FOREST_COLUMN_, 1, chunks.length).setValues([chunks.map(function (_, j) { return '森' + (j + 1); })]);
  }
  row = row.concat(chunks);
  // 短くなった時も以前の末尾が残らないよう、使用済みの列まで空にする。
  while (row.length < width) row.push('');
  if (rowNumber) sh.getRange(rowNumber, 1, 1, width).setValues([row]); else sh.appendRow(row);
}
// 進捗の行（read, write, meta の文字列）を読む。壊れた欄は空として扱う（1欄の破損で全部を失わない）
function parseProgress_(read, write, meta) {
  var p = Sched.newProgress();
  try { p.read = JSON.parse(read || '{}'); } catch (e) {}
  try { p.write = JSON.parse(write || '{}'); } catch (e) {}
  try { var m = JSON.parse(meta || '{}'); p.sel = m.sel || {}; p.done = m.done || {}; if (m.old) p.old = m.old; if (m.bunkai) p.bunkai = m.bunkai; if (m.setsumei) p.setsumei = m.setsumei; if (m.tp) p.tp = m.tp; } catch (e) {} // 旧版の行（D列が日付）は無視
  return Sched.norm(p);
}

function api_init() {
  var me = begin_(), orders = orders_(), ver = Sched.VER || '';
  if (me.role === 'student') {
    var klass = classOf_(me.email);
    // 名簿にいない児童は どの学級の児童ページにも対応しない（学級なしを返し、画面は案内だけを出す。進捗・学級設定は読まない）
    if (!klass) return { role: 'student', email: me.email, klass: '', orders: orders, ver: ver };
    return { role: 'student', email: me.email, klass: klass, name: (roster_().filter(function (x) { return x.email === me.email; })[0] || {}).name || '', progress: loadProgress_(me.email).p, grades: grades_(klass), pointers: pointers_(klass), orders: orders, test: Sched.activeTest(tests_(klass)), writeLevel: writeLevel_(klass), gates: gates_(klass), ver: ver };
  }
  if (me.role === 'teacher') return { role: 'teacher', email: me.email, classes: teacherClasses_(me.email), orders: orders, ver: ver };
  return { role: 'unknown', email: me.email, ver: ver };
}

// 児童の進捗を受け取り、保存済みのものと統合して返す。
// 終えた回（done）は1回ごとに増えるので、3か月より前の月の分は合計（old）にまとめて、セルの上限（5万字）に届かないようにする
function api_save(json) {
  var me = begin_();
  if (me.role !== 'student') throw new Error('児童のアカウントではありません');
  // 名簿にいない児童の進捗は どの学級の先生にも届かないので受け取らない
  if (!classOf_(me.email)) throw new Error('名簿に あなたが 入っていません（先生に いってください）');
  var incoming = Sched.norm(JSON.parse(json));
  // 形の違う字エントリは字単位で直す（旧形式は補完）・落としてから統合する。
  // 全体を拒否すると、一部だけ壊れた端末の進捗が永遠に保存できなくなる
  dropBadEntries_(incoming.read, 1); dropBadEntries_(incoming.write, 0);
  // れんしゅうプリントの点も 形の違う回だけ落とす（[点 0〜100, 問題数]）
  Object.keys(incoming.tp).forEach(function (t) { var e = incoming.tp[t]; if (!(isFinite(Number(t)) && Array.isArray(e) && (e.length === 2 || (e.length === 3 && e[2] === 1)) && e[0] >= 0 && e[0] <= 100 && e[1] > 0)) delete incoming.tp[t]; });
  // 同じ児童の2台からの同時保存だけを順番にする（別の児童の行は独立。appendRow は1回で行を足すので競合しない）。
  // ユーザー単位のロックにして、学級の30人が同時に終えても互いを待たせない
  var lock = LockService.getUserLock();
  lock.waitLock(20000);
  try {
    var cur = loadProgress_(me.email);
    var m = Sched.compact(Sched.merge(cur.p, incoming), Sched.compactBefore(new Date()));
    var row = [me.email, JSON.stringify(m.read), JSON.stringify(m.write), JSON.stringify({ sel: m.sel, done: m.done, old: m.old, bunkai: m.bunkai, setsumei: m.setsumei, tp: m.tp }), new Date()];
    if (row[1].length >= 50000 || row[2].length >= 50000 || row[3].length >= 50000) throw new Error('進捗が大きすぎます'); // I6
    writeProgress_(progressSheet_(), cur.row, row, m.forest);
    return JSON.stringify(m);
  } finally {
    lock.releaseLock();
  }
}

function requireTeacher_() {
  var me = begin_();
  if (me.role !== 'teacher') throw new Error('先生のアカウントではありません');
  return me;
}

// 先生画面に要るものを1回の通信で返す（担当学級だけ）:
// { grades, pointers, test, students: [{ no, name, last, sessions, items, learned, miss }], stats: { students, perChar: { 字: [よむで答えた人数, 最後の答えがまちがい（箱1）の人数] } } }
// 進捗シートは1回だけ読む。字ごとの集計には児童名を含めない
function api_teacherView(klass) {
  requireClass_(klass);
  klass = String(klass);
  var kids = roster_().filter(function (x) { return x.klass === klass; });
  var rows = {}, sh = progressSheet_(), m = sh.getLastRow() - 1;
  if (m > 0) sh.getRange(2, 1, m, 4).getValues().forEach(function (r) { rows[String(r[0]).toLowerCase()] = r; });
  var per = {}, perP = {}, perS = {};
  var students = kids.map(function (k) {
    var r = rows[k.email], out = { no: k.no, name: k.name || k.email.split('@')[0], last: 0, sessions: 0, items: 0, learned: 0, miss: [], tp: null };
    if (!r) return out;
    var p = parseProgress_(r[1], r[2], r[3]), miss = [], c, d;
    // ぶんかい: 問題ごとに [答えた人数, 最後の答えがまちがいの人数, 役割まちがいの累計, 係り先まちがいの累計]
    for (var pid in p.bunkai) {
      var be = p.bunkai[pid];
      if (!(be[0] > 0)) continue;
      var bp = perP[pid] || (perP[pid] = [0, 0, 0, 0]);
      bp[0]++;
      if (be[3] > 0) bp[1]++;
      bp[2] += be[4] || 0; bp[3] += be[5] || 0;
    }
    // せつめい文: 文章ごとに [答えた人数, 最後の答えがまちがいの人数, ①まちがい累計, ②まちがい累計, ③まちがい累計]
    for (var sid in p.setsumei) {
      var se = p.setsumei[sid];
      if (!(se[0] > 0)) continue;
      var sp = perS[sid] || (perS[sid] = [0, 0, 0, 0, 0]);
      sp[0]++;
      if (se[3] > 0 && se[3] >= se[2]) sp[1]++;
      sp[2] += se[4] || 0; sp[3] += se[5] || 0; sp[4] += se[6] || 0;
    }
    [p.read, p.write].forEach(function (t) { for (c in t) { if (t[c][3] > out.last) out.last = t[c][3]; } });
    for (c in p.read) {
      var e = p.read[c];
      if (e[0] >= Sched.WRITE_UNLOCK_BOX) out.learned++;
      if (e[2] > 0) {
        var v = per[c] || (per[c] = [0, 0]);
        v[0]++;
        if (e[0] === 1) v[1]++;
        if ((e[4] || 0) > 0) miss.push({ c: c, r: e[4] / e[2] });
      }
    }
    for (c in p.write) if (p.write[c][2] > 0 && (p.write[c][4] || 0) > 0) miss.push({ c: c, r: p.write[c][4] / p.write[c][2] });
    out.tp = Sched.tprintAvg(p, Date.now(), 14); // れんしゅうプリントの 直近2週間の平均点
    out.sessions = p.old[1]; out.items = p.old[2];
    for (d in p.done) { out.sessions++; out.items += p.done[d]; if (Number(d) > out.last) out.last = Number(d); }
    var seen = {};
    out.miss = miss.sort(function (a, b) { return b.r - a.r; }).map(function (x) { return x.c; }).filter(function (x) { return seen[x] ? false : (seen[x] = true); }).slice(0, 3);
    return out;
  }).sort(function (a, b) { return (Number(a.no) || 999) - (Number(b.no) || 999); });
  var tests = tests_(klass);
  return { grades: grades_(klass), pointers: pointers_(klass), tests: tests, test: Sched.activeTest(tests), writeLevel: writeLevel_(klass), gates: gates_(klass), students: students, bunkai: bunkai_(klass), stats: { students: kids.length, perChar: per, perProblem: perP, perText: perS } };
}

function api_setGrades(klass, list) {
  requireClass_(klass);
  list = tabList_(list);
  if (!list.some(function (g) { return typeof g === 'number'; })) throw new Error('1年〜6年から1つ以上えらんでください');
  setSetting_('grades:' + klass, list.join(','));
  return list;
}
function validChars_(s) {
  var seen = {};
  return Array.from(String(s || '')).filter(function (c) { return /[\u4e00-\u9fff]/.test(c) && !seen[c] && (seen[c] = true); }).slice(0, 300).join('');
}
// テスト範囲の一式 { active, list: [{ id, label, chars }] } をまるごと保存（先生の編集は押すたびに全体を送る）
function api_setTests(klass, json) {
  requireClass_(klass);
  var t = Sched.normTests(JSON.parse(json || 'null'));
  t.list.forEach(function (x) { x.chars = validChars_(x.chars); x.okuri = Array.from(validChars_(x.okuri)).filter(function (c) { return x.chars.indexOf(c) >= 0; }).join(''); });
  if (!t.list.some(function (x) { return x.id === t.active; })) t.active = null;
  var v = t.list.length ? t : null;
  setSetting_('test:' + klass, v ? JSON.stringify(v) : '');
  return v || t; // 消えた時も { active: null, list: [] } を返して画面の状態とそろえる
}
// 書く問題の判定の強さ（設定のキー write:<学級>）: '' ＝ふつう、'easy' ＝やさしい
function writeLevel_(klass) { return String(setting_('write:' + klass)) === 'easy' ? 'easy' : ''; }
function api_setWriteLevel(klass, level) {
  requireClass_(klass);
  level = level === 'easy' ? 'easy' : '';
  setSetting_('write:' + klass, level);
  return level;
}
function api_setPointer(klass, grade, n) {
  requireClass_(klass);
  grade = Number(grade);
  n = Math.max(0, Math.min(GRADE_LEN[grade] || 0, Math.floor(Number(n) || 0)));
  setSetting_('pointer:' + klass + ':' + grade, n);
  return n;
}
function api_setOrder(grade, s) {
  var me = requireTeacher_();
  // 出題順は学年で共通。その学年の学級を担当している先生だけが変えられる
  if (!teacherClasses_(me.email).some(function (k) { return grades_(k).indexOf(Number(grade)) >= 0 || String(k).charAt(0) === String(grade); }))
    throw new Error(grade + '年の学級を担当していないので、出題順は変えられません');
  var v = validOrder_(Number(grade), s);
  if (!v) throw new Error(grade + '年の字がちょうど1回ずつ入っていません');
  setSetting_('order:' + grade, v);
  return v;
}

// ---- 過年度データ（年度末に いまの「名簿」「進捗」を写して残す。児童名は集計に出さない）
// 過年度のシート名は「名簿2025」「進捗2025」（名前＋4桁の年度）
function sheetByName_(name) { return ss_().getSheetByName(name); }
function archYear_(year) {
  year = String(year || '');
  if (!/^\d{4}$/.test(year)) throw new Error('年度は4桁の数字で入れてください（例: 2025）');
  return year;
}
// 残した年度ごとのシートの有無: { '2025': { roster: true, progress: true } }
function archSheets_() {
  var out = {};
  ss_().getSheets().forEach(function (s) {
    var m = /^(名簿|進捗)(\d{4})$/.exec(s.getName());
    if (m) (out[m[2]] = out[m[2]] || {})[m[1] === '名簿' ? 'roster' : 'progress'] = true;
  });
  return out;
}
// 過年度データでメールが残っている行の数（名簿・進捗の両方のA列）。0 なら消去済み。
// 途中で止まった時は 残っている行数が返るので、画面で続きを実行できる（済んだ行はメールが無いので自然に飛ばされる）
function archAnonRemaining_(year) {
  var n = 0;
  ['名簿', '進捗', '作文'].forEach(function (name) {
    var sh = sheetByName_(name + year);
    if (!sh) return;
    var m = sh.getLastRow() - 1, col = archCol_(sh, 'メール', true);
    if (m <= 0) return;
    sh.getRange(2, col, m, 1).getValues().forEach(function (r) { if (String(r[0]).indexOf('@') >= 0) n++; });
  });
  return n;
}
// 過年度シートの列を見出しの名前で探す（1から数えた列番号。無ければ 0）。
// 名簿は列の順を入れ替えても読める作りなので（table_）、消去も列の位置で決め打ちしない。
// メールの列が見つからない時は、消したことにせず止める（消し残しを「消した」と記録しないため）
function archCol_(sh, name, required) {
  var w = sh.getLastColumn(), i = w > 0 ? sh.getRange(1, 1, 1, w).getValues()[0].map(function (h) { return String(h).trim(); }).indexOf(name) : -1;
  if (i < 0 && required) throw new Error(sh.getName() + ' に「' + name + '」の列が見つかりません。1行目の見出しを確認してください');
  return i + 1;
}
function archAnonymized_(year) { return archAnonRemaining_(year) === 0; }
// 「まとめて消す」の確定語（画面は api_archiveView の anonWord を受け取って出し、サーバーでも照合する）
function archAnonWord_(year) { return String(year); }
// 見出しの名前で列を探して読む（過年度のシート用。シートを新しく作らない読み取り専用）
function rowsOf_(sh, header) {
  var n = sh.getLastRow() - 1, w = sh.getLastColumn();
  if (n <= 0 || w <= 0) return [];
  var vals = sh.getRange(1, 1, n + 1, w).getValues(), head = vals[0].map(String);
  return vals.slice(1).map(function (r) { var o = {}; header.forEach(function (h) { var i = head.indexOf(h); o[h] = i >= 0 ? r[i] : ''; }); return o; });
}
// その年度の名簿にある学級の一覧（年度集計の絞り込みと「まとめて消す」の担当判定に使う）
function archClasses_(rs) {
  var set = {};
  if (rs) rowsOf_(rs, ['学年', '組']).forEach(function (o) {
    var k = klassKey_(Number(o['学年']), String(o['組']));
    if (k) set[k] = true;
  });
  return Object.keys(set);
}
// 残した年度の一覧: [{ year, anonymized }]
function api_archiveYears() {
  requireAssigned_();
  var arch = archSheets_(), out = [];
  for (var y in arch) if (arch[y].roster) out.push({ year: y, anonymized: archAnonymized_(y) });
  return out.sort(function (a, b) { return a.year < b.year ? -1 : 1; });
}
// 今年度を 過年度として残す: 「名簿」「進捗」を 名前に年度を付けて複写（いまのシートはそのまま残る）
function api_archiveSave(year) {
  requireAssigned_();
  year = archYear_(year);
  var ss = ss_();
  if (ss.getSheetByName('名簿' + year) || ss.getSheetByName('進捗' + year)) throw new Error(year + '年度は すでに残してあります');
  if (baseRoster_()) {   // 名簿は学習BASE のもの：その年度の名簿を 名簿YYYY に書く（このスプレッドシートの「名簿」は古いので写さない）
    var rows = [['メール', '学年', '組', '番号', '名前']].concat(archRoster_(year).map(function (x) { var i = x.klass.indexOf('-'); return [x.email, x.grade, x.klass.slice(i + 1), x.no, x.name]; }));
    var rd = ss.insertSheet('名簿' + year); rd.getRange(1, 1, rows.length, 5).setValues(rows); rd.setFrozenRows(1);
  }
  ['名簿', '進捗', '作文'].forEach(function (name) {
    if (name === '名簿' && baseRoster_()) return;
    var sh = ss.getSheetByName(name);
    if (!sh) return; // 作文は 説明文を書く を使っていない学校には無い
    var dst = ss.insertSheet(name + year), n = sh.getLastRow(), w = sh.getLastColumn();
    if (n > 0 && w > 0) dst.getRange(1, 1, n, w).setValues(sh.getRange(1, 1, n, w).getValues());
    dst.setFrozenRows(1);
  });
  return year;
}
// 残す年度の名簿（学習BASE の名簿を使う時）。4月に名簿が入れ替わった後は、いまの名簿ではなく 学習BASE が残した前の年度の名簿から写す。
// 前の年度の名簿が見つからない時は、新しい組で残してしまわないように止める（同じ年度は1回しか残せないため）
function archRoster_(year) {
  if (Number(year) === Base.fy()) return roster_();
  var list = rosterFromBase_(Number(year));
  if (!list.length) throw new Error(year + '年度の名簿が 学習BASE に見つからないので、残していません。校務盤で 新しい名簿を配ってから、もう一度押してください（配ってすぐは、読めるまで長くて6時間かかります）');
  return list;
}
// 過年度の集計: クラスごとに 人数・おぼえた字の合計・まちがいのおおかった字（上位10字。児童名は出さない）
// 返すのは その先生の担当学級だけ（クラス担任は他クラスのデータに干渉できない）。
// canAnonymize は「まとめて消す」を使えるか — その年度の名簿にある全学級を担当する先生だけ
function api_archiveView(year) {
  var me = requireAssigned_();
  year = archYear_(year);
  var rs = sheetByName_('名簿' + year), ps = sheetByName_('進捗' + year);
  if (!rs) throw new Error(year + '年度のデータは ありません');
  var rosterRaw = rowsOf_(rs, ['メール', '学年', '組']);
  var roster = rosterRaw.map(function (o) {
    return { email: String(o['メール']).toLowerCase(), klass: klassKey_(Number(o['学年']), String(o['組'])), grade: Number(o['学年']) || 0 };
  }).filter(function (x) { return x.email && x.klass; });
  var rows = {};
  if (ps) { var m = ps.getLastRow() - 1; if (m > 0) ps.getRange(2, 1, m, 4).getValues().forEach(function (r) { rows[String(r[0]).toLowerCase()] = r; }); }
  // メールが残っている行数（名簿・進捗の両方）。読んだデータから数えるのでシートの読み直しはしない
  var remaining = rosterRaw.filter(function (o) { return String(o['メール']).indexOf('@') >= 0; }).length +
    Object.keys(rows).filter(function (k) { return k.indexOf('@') >= 0; }).length;
  var classes = {};
  roster.forEach(function (k) {
    var cl = classes[k.klass] || (classes[k.klass] = { grade: k.grade, students: 0, learned: 0, perChar: {} });
    cl.students++;
    var r = rows[k.email];
    if (!r) return;
    var p = parseProgress_(r[1], r[2], r[3]), c;
    for (c in p.read) {
      var e = p.read[c];
      if (e[0] >= Sched.WRITE_UNLOCK_BOX) cl.learned++;
      if (e[2] > 0) { var v = cl.perChar[c] || (cl.perChar[c] = [0, 0]); v[0]++; if (e[0] === 1) v[1]++; }
    }
  });
  var anonLog = null;
  try { var l = setting_('archLog:' + year); if (l) anonLog = JSON.parse(l); } catch (e) {}
  var own = teacherClasses_(me.email), archKlasses = archClasses_(rs);
  return { year: year, anonymized: remaining === 0, remaining: remaining, anonWord: archAnonWord_(year), anonLog: anonLog,
    canAnonymize: archKlasses.every(function (k) { return own.indexOf(k) >= 0; }),
    classes: Object.keys(classes).map(function (k) {
    var cl = classes[k];
    // 学級まちがい判定は Sched.classMissTop（3人以上が答え・最後の答えがまちがいの人がいる字を割合順に上位10件）
    var missTop = Sched.classMissTop(cl.perChar, { top: 10 });
    return { klass: k, grade: cl.grade, students: cl.students, learned: cl.learned, missTop: missTop };
  }).filter(function (x) { return own.indexOf(x.klass) >= 0; }).sort(function (a, b) { return a.grade - b.grade || (a.klass < b.klass ? -1 : 1); }) };
}
// 過年度の個人情報をまとめて消す: メール → 児童001・002…、名前 → 空。学年・組・番号・答えの記録は残るので集計は見られる。
// 誤操作を防ぐため、画面が受け取った確定語（anonWord＝年度名）を confirmWord としてサーバーでも照合する。
// メール→番号の対応は一時シート「照合YYYY」に残し、途中で止まった時の再実行は同じ番号で続きを消す（全部消えたら対応表ごと消す。
// 対応表にはメールが残るので、消し残しには出来ない）。消し終わったら実行記録を設定シートに残す（個人情報は入れない）
function api_archiveAnonymize(year, confirmWord) {
  var me = requireAssigned_();
  year = archYear_(year);
  if (String(confirmWord || '') !== archAnonWord_(year)) throw new Error('消す年度の名前が違います。画面の案内どおりに入れてください');
  // 一括で全学級の個人情報を消す操作なので、その年度の名簿にある全学級を担当する先生だけ（クラス担任は他クラスのデータを消せない）
  var mine = teacherClasses_(me.email);
  var rest = archClasses_(sheetByName_('名簿' + year)).filter(function (k) { return mine.indexOf(k) < 0; });
  if (rest.length) throw new Error(year + '年度の 全学級を 担当する先生だけが まとめて消せます（あなたの担当外: ' + rest.join('・') + '）');
  // 同じ年度を同時に消さない（後続が空の照合表を読んで別番号を付け直すと、名簿と進捗の結合が壊れる）
  var lock = LockService.getScriptLock();
  lock.waitLock(20000);
  try {
    return anonymize_(year, me);
  } finally {
    lock.releaseLock();
  }
}
function anonymize_(year, me) {
  var ss = ss_();
  var rs = sheetByName_('名簿' + year), ps = sheetByName_('進捗' + year);
  if (!rs && !ps && !sheetByName_('作文' + year)) throw new Error(year + '年度のデータは ありません');
  var mapName = '照合' + year, ms = sheetByName_(mapName) || ss.insertSheet(mapName);
  var ids = {}, m0 = ms.getLastRow(), added = [];
  if (m0 > 0) ms.getRange(1, 1, m0, 2).getValues().forEach(function (r) { var k = String(r[0]); if (k && !(k in ids)) ids[k] = String(r[1]); });
  var n = Object.keys(ids).length;
  function anon(v) {
    v = String(v);
    if (v.indexOf('@') < 0) return v; // 消えた行（児童NNN）や空は飛ばす — 再実行で自然に続きになる
    if (!(v in ids)) { n++; ids[v] = '児童' + ('00' + n).slice(-3); added.push([v, ids[v]]); }
    return ids[v];
  }
  // 先に全メールの番号を確定して照合表に保存してから、名簿・進捗を書き換える。
  // 書き換えの途中で止まっても、照合表が残っていれば再実行で同じ番号が付く（名簿と進捗の結合がずれない）
  // 列は見出しの名前で探す（名簿の列の順が違っても、メール・名前を確実に消す）。メールの列が無ければ何も書き換えずに止める
  var ec = rs ? archCol_(rs, 'メール', true) : 0, nc = rs ? archCol_(rs, '名前', false) : 0, ec2 = ps ? archCol_(ps, 'メール', true) : 0;
  var mails = null, names = null, m = 0;
  if (rs) {
    m = rs.getLastRow() - 1;
    if (m > 0) { mails = rs.getRange(2, ec, m, 1).getValues(); if (nc) names = rs.getRange(2, nc, m, 1).getValues(); }
  }
  var vals2 = null, m2 = 0;
  if (ps) {
    m2 = ps.getLastRow() - 1;
    if (m2 > 0) vals2 = ps.getRange(2, ec2, m2, 1).getValues();
  }
  var ws = sheetByName_('作文' + year), wm = null, wt = null, wec = 0, wtc = 0, m3 = 0;
  if (ws) {
    wec = archCol_(ws, 'メール', true); wtc = archCol_(ws, '本文', false); m3 = ws.getLastRow() - 1;
    if (m3 > 0) { wm = ws.getRange(2, wec, m3, 1).getValues(); if (wtc) wt = ws.getRange(2, wtc, m3, 1).getValues(); }
  }
  if (mails) mails.forEach(function (r) { anon(r[0]); });
  if (vals2) vals2.forEach(function (r) { anon(r[0]); });
  if (wm) wm.forEach(function (r) { anon(r[0]); });
  if (added.length) ms.getRange(m0 + 1, 1, added.length, 2).setValues(added);
  if (mails) {
    // 名前は、メールが残っている行（まだ消していない行）だけ空にする
    mails.forEach(function (r, i) { if (String(r[0]).indexOf('@') >= 0) { r[0] = anon(r[0]); if (names) names[i][0] = ''; } });
    if (names) rs.getRange(2, nc, m, 1).setValues(names);
    rs.getRange(2, ec, m, 1).setValues(mails);
  }
  if (vals2) {
    vals2.forEach(function (r) { r[0] = anon(r[0]); });
    ps.getRange(2, ec2, m2, 1).setValues(vals2);
  }
  // 作文（説明文を書く）: メールを同じ番号に、本文の2行目（原稿用紙の決まりで名前を書く行）を空に。
  // 本文のほかの場所やコメントに書いた名前は見分けられないので消えない（画面と設計書 §28 に書く）
  if (wm) {
    wm.forEach(function (r, i) {
      if (String(r[0]).indexOf('@') < 0) return;
      r[0] = anon(r[0]);
      if (wt) { var ls = String(wt[i][0]).split('\n'); if (ls.length > 1) ls[1] = ''; wt[i][0] = ls.join('\n'); }
    });
    if (wt) ws.getRange(2, wtc, m3, 1).setValues(wt);
    ws.getRange(2, wec, m3, 1).setValues(wm);
  }
  var remaining = archAnonRemaining_(year);
  if (remaining === 0) {
    ss.deleteSheet(ms); // 対応表は個人情報を含むため残せない
    setSetting_('archLog:' + year, JSON.stringify({ year: year, at: new Date().toISOString(), count: n, by: me.email }));
  }
  return { remaining: remaining };
}

// 児童画面のボタンのオン・オフ（設定のキー gates:<学級>。オフにしたボタンのキーを「,」で並べる）。
// 授業中に先生が切り替えたものを、開いたままの児童画面へ届けるため、児童はメニューを出すたびと30秒ごとに api_gates を呼ぶ。
// 30人分の呼び出しでシートを読まないよう、学級の値と児童の学級を CacheService に置く（先生が保存した時はすぐ上書き）
var GATE_CACHE_SEC_ = 600;
function gates_(klass) { return Sched.normGates(setting_('gates:' + klass)); }
function api_setGates(klass, list) {
  requireClass_(klass);
  list = Sched.normGates(list);
  setSetting_('gates:' + klass, list.join(','), function () {
    // キャッシュの上書きもシート更新と同じ順番で（ロックの外に置くと、同時保存でキャッシュだけ逆順に残る）
    cache_().put('gates:' + klass, list.join(','), GATE_CACHE_SEC_);
  });
  return list;
}
function api_gates() {
  var me = begin_();
  if (me.role !== 'student') throw new Error('児童のアカウントではありません');
  var cache = cache_(), kk = 'klass:' + me.email, klass = cache.get(kk);
  if (klass === null) { klass = classOf_(me.email); if (!klass) return []; cache.put(kk, klass, GATE_CACHE_SEC_); }
  var v = cache.get('gates:' + klass);
  if (v === null) { v = gates_(klass).join(','); cache.put('gates:' + klass, v, GATE_CACHE_SEC_); }
  return Sched.normGates(v);
}

// ぶんかいの自作問題（学級ごと）。届け方はゲートと同じ: 設定シートの bunkai:<学級> にJSONで保存し、児童はキャッシュ経由で読む
function bunkai_(klass) { return Sched.normBunkai(setting_('bunkai:' + klass)); }
function api_setBunkai(klass, json) {
  requireClass_(klass);
  var v = Sched.normBunkai(JSON.parse(json || 'null'));
  setSetting_('bunkai:' + klass, v ? JSON.stringify(v) : '', function () {
    cache_().put('bunkai:' + klass, v ? JSON.stringify(v) : '', GATE_CACHE_SEC_);
  });
  return v;
}
function api_bunkai() {
  var me = begin_();
  if (me.role !== 'student') throw new Error('児童のアカウントではありません');
  var cache = cache_(), kk = 'klass:' + me.email, klass = cache.get(kk);
  if (klass === null) { klass = classOf_(me.email); if (!klass) return []; cache.put(kk, klass, GATE_CACHE_SEC_); }
  var v = cache.get('bunkai:' + klass);
  if (v === null) { v = JSON.stringify(bunkai_(klass)); cache.put('bunkai:' + klass, v, GATE_CACHE_SEC_); }
  return Sched.normBunkai(v ? JSON.parse(v) : null);
}

// ---- 説明文を書く（設計書 §28）。シート「作文」に 1作品＝1行。
// 児童が書く列（学級・本文・型・見せる・更新）と 先生が書く列（コメント）を分け、保存は自分の列だけを書く
// （同じ行を児童と先生が同時に書いても、相手の列を古い値で上書きしない: 要件 W5）。行は消さない（型を del にする）。
// 児童が読めるのは自分の作品と、先生が「読み合う」を開いている間の 同じ学級の「見せる」作品の本文だけ（§1 の例外・§28）。
var SAKU_HEAD_ = ['作品', 'メール', '学級', '本文', '型', '見せる', 'コメント', '更新', 'なおし'];
var SAKU_COL_ = { id: 1, email: 2, klass: 3, text: 4, mode: 5, show: 6, comments: 7, updated: 8, fixes: 9 };
// なおし（先生の修正案）の列は後から足した。前の版で作ったシートには見出しを足す
function sakuSheet_() {
  var sh = sheet_('作文', SAKU_HEAD_);
  return memo_('sakuHead', function () {
    if (sh.getLastColumn() < SAKU_HEAD_.length) sh.getRange(1, SAKU_COL_.fixes).setValue('なおし');
    return sh;
  });
}
// 消した作品（型 del）も含めた全行。消した行は { id, email, row, del: true } だけ（本文などは消してある）
function sakuAll_() {
  return memo_('saku', function () {
    var sh = sakuSheet_(), n = sh.getLastRow() - 1, out = [];
    if (n < 1) return out;
    sh.getRange(2, 1, n, SAKU_HEAD_.length).getValues().forEach(function (r, i) {
      if (!r[0]) return;
      if (String(r[4]) === 'del') { out.push({ id: String(r[0]), email: String(r[1]).toLowerCase(), row: i + 2, del: true }); return; }
      var cm = {}, fx = []; try { cm = JSON.parse(r[6] || '{}') || {}; } catch (e) {} try { fx = JSON.parse(r[8] || '[]') || []; } catch (e) {}
      var w = Genko.normWork({ id: r[0], text: r[3], mode: r[4], show: r[5] === true || String(r[5]) === '1' || String(r[5]).toUpperCase() === 'TRUE', comments: cm, fixes: fx, updated: r[7] instanceof Date ? r[7].getTime() : r[7] });
      w.row = i + 2; w.email = String(r[1]).toLowerCase();
      // 学級はいまの名簿から決める（名簿にいなければ列の値）。列の値は、スプレッドシートが "3-1" を日付（3月1日）に読みかえていることがあるので戻す
      w.klass = classOf_(w.email) || sakuKlassCell_(r[2]);
      out.push(w);
    });
    return out;
  });
}
function sakuRows_() { return sakuAll_().filter(function (w) { return !w.del; }); }
// 作品を消す: 行は残し（行番号がずれると同時に書いている人の行を取り違えるため）、型を del にして 本文・コメント・なおし を空にする
function sakuErase_(row) { sakuSheet_().getRange(row, SAKU_COL_.text, 1, 6).setValues([['', 'del', false, '', new Date(), '']]); }
// 学級の列の値を "学年-組" に戻す（日付に読みかえられた値・先頭の ' を直す）
function sakuKlassCell_(v) {
  if (v instanceof Date) return (v.getMonth() + 1) + '-' + v.getDate();
  return String(v).replace(/^'/, '');
}
// 学級を書く時は先頭に ' を付けて文字として入れる（付けないと "3-1" が日付になり、先生画面・友だちの文から作品が消えた: 2026-11）
function sakuKlassText_(klass) { return "'" + klass; }
function sakuOut_(w) { var o = Genko.normWork(w); return o; } // 行番号・メールを外して返す
function sakuShare_(klass) { return String(setting_('sakuShare:' + klass)) === '1'; }
function sakuStudent_() {
  var me = begin_();
  if (me.role !== 'student') throw new Error('児童のアカウントではありません');
  var klass = classOf_(me.email);
  if (!klass) throw new Error('名簿に あなたが 入っていません（先生に いってください）');
  me.klass = klass;
  return me;
}
// 児童: 自分の作品の一覧と、読み合いが開いているか
function api_sakuMine() {
  var me = sakuStudent_();
  var all = sakuAll_().filter(function (w) { return w.email === me.email; });
  // deleted: 消した作品の番号（端末に残っている控えを捨てさせる。先生が消した作品が 控えから送り直されて戻らないように）
  return JSON.stringify({ share: sakuShare_(me.klass), works: all.filter(function (w) { return !w.del; }).map(sakuOut_), deleted: all.filter(function (w) { return w.del; }).map(function (w) { return w.id; }) });
}
// 児童: 作品を保存（新しい作品は行を足す）。見せる作品は1人1つ（利用者の指定）なので、見せるにしたら自分のほかの作品を外す
function api_sakuSave(json) {
  var raw = JSON.parse(json || '{}'), me = sakuStudent_(), w = Genko.normWork(raw);
  // 段落の順番を入れかえた時は、先生のコメントの付け先も同じように移す（{ もとの行: 新しい行 }。コメントの列はロックの中で読み直して書く）
  var remap = null;
  if (raw.remap && typeof raw.remap === 'object') { remap = {}; for (var rk in raw.remap) { var a = Number(rk), b = Number(raw.remap[rk]); if (a >= 2 && a < 400 && b >= 2 && b < 400) remap[a] = b; } }
  if (!/^w[0-9a-z]{4,30}$/.test(w.id)) throw new Error('作品の番号が正しくありません');
  var lock = LockService.getScriptLock(); // 先生のコメントの書き込みと同じ行を扱うので、学級をまたいだスクリプトロックで順番にする
  lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var sh = sakuSheet_(), rows = sakuRows_(), mine = rows.filter(function (x) { return x.email === me.email; });
    var gone = sakuAll_().filter(function (x) { return x.del && x.id === w.id; })[0];
    if (gone) { if (gone.email !== me.email) throw new Error('ほかの人の作品は 書きかえられません'); return JSON.stringify({ id: w.id, deleted: true }); } // 消した作品は戻さない
    var cur = rows.filter(function (x) { return x.id === w.id; })[0];
    if (cur && cur.email !== me.email) throw new Error('ほかの人の作品は 書きかえられません');
    if (!cur && mine.length >= 30) throw new Error('作品は 30こまでです');
    var now = new Date();
    if (cur) sh.getRange(cur.row, SAKU_COL_.klass, 1, 4).setValues([[sakuKlassText_(me.klass), w.text, w.mode, w.show]]);
    else sh.appendRow([w.id, me.email, sakuKlassText_(me.klass), w.text, w.mode, w.show, '{}', now, '[]']);
    if (cur) sh.getRange(cur.row, SAKU_COL_.updated).setValue(now);
    if (cur && remap && Object.keys(cur.comments).length) { cur.comments = Genko.remapComments(cur.comments, remap); sh.getRange(cur.row, SAKU_COL_.comments).setValue(JSON.stringify(cur.comments)); }
    // 先生の修正案: 段落の入れかえに合わせて移し、児童が「なおす」「そのまま」で済ませたもの（fixDone）を外す（なおしの列だけを書く）
    if (cur && cur.fixes.length && (remap || (Array.isArray(raw.fixDone) && raw.fixDone.length))) {
      var done = (raw.fixDone || []).map(String);
      cur.fixes = Genko.remapFixes(cur.fixes, remap).filter(function (f) { return done.indexOf(f.id) < 0; });
      sh.getRange(cur.row, SAKU_COL_.fixes).setValue(JSON.stringify(cur.fixes));
    }
    if (w.show) mine.forEach(function (x) { if (x.id !== w.id && x.show && Genko.isReport(x) === Genko.isReport(w)) sh.getRange(x.row, SAKU_COL_.show).setValue(false); });
    w.updated = now.getTime(); w.fixes = cur ? cur.fixes : []; if (cur) w.comments = cur.comments;
    return JSON.stringify(sakuOut_(w));
  } finally { lock.releaseLock(); }
}
// 児童: 作品を消す（行は残し、型を del にする）
function api_sakuDelete(id) {
  var me = sakuStudent_();
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.email === me.email; })[0];
    if (cur) sakuErase_(cur.row);
    return true;
  } finally { lock.releaseLock(); }
}
// 児童: 先生のコメントを「よんだ」にする（コメントの列だけを書く）
function api_sakuRead(id, line) {
  var me = sakuStudent_();
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.email === me.email; })[0];
    if (!cur || !cur.comments[line]) return false;
    cur.comments[line].read = true;
    sakuSheet_().getRange(cur.row, SAKU_COL_.comments).setValue(JSON.stringify(cur.comments));
    return true;
  } finally { lock.releaseLock(); }
}
// 児童: 友だちの文（先生が開いている間だけ。同じ学級の「見せる」作品の本文だけ。コメント・字数・メールは返さない）
function api_sakuFriends() {
  var me = sakuStudent_();
  if (!sakuShare_(me.klass)) return JSON.stringify({ share: false, works: [] });
  var no = {}; roster_().forEach(function (x) { no[x.email] = Number(x.no) || 999; });
  var list = sakuRows_().filter(function (w) { return w.klass === me.klass && w.show && w.email !== me.email && w.email in no && classOf_(w.email) === me.klass; })
    .sort(function (a, b) { return no[a.email] - no[b.email]; })
    .map(function (w) { return { id: w.id, text: w.text, mode: Genko.isReport(w) ? 'report' : '' }; });
  return JSON.stringify({ share: true, works: list });
}
// 先生: 担当学級の作品の一覧（児童ごと。名簿の番号順）と、読み合いが開いているか
function api_sakuTeacher(klass) {
  requireClass_(klass);
  var kids = roster_().filter(function (x) { return x.klass === klass; }).sort(function (a, b) { return (Number(a.no) || 999) - (Number(b.no) || 999); });
  var by = {}; sakuRows_().forEach(function (w) { if (w.klass === klass) (by[w.email] = by[w.email] || []).push(sakuOut_(w)); });
  return JSON.stringify({ share: sakuShare_(klass), students: kids.map(function (k) { return { no: k.no, name: k.name, works: (by[k.email] || []).sort(function (a, b) { return b.updated - a.updated; }) }; }) });
}
// 先生: 段落（行番号）ごとのコメントを付ける・消す（text が空なら消す）。担当学級の作品だけ
function api_sakuComment(klass, id, line, text) {
  requireClass_(klass);
  line = Number(line);
  if (!(line >= 0 && line < 400)) throw new Error('段落の番号が正しくありません');
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.klass === klass; })[0];
    if (!cur) throw new Error('作品が見つかりません');
    text = String(text || '').trim().slice(0, 200);
    if (text) cur.comments[line] = { t: text, read: false, at: Date.now() }; else delete cur.comments[line];
    sakuSheet_().getRange(cur.row, SAKU_COL_.comments).setValue(JSON.stringify(cur.comments));
    return JSON.stringify(cur.comments);
  } finally { lock.releaseLock(); }
}
// 先生: 読み合いを開く・閉じる（学級ごと。設定のキー sakuShare:<学級>）
function api_sakuShare(klass, on) {
  requireClass_(klass);
  setSetting_('sakuShare:' + klass, on ? '1' : '');
  return !!on;
}
// 先生: 修正案を足す（{ line, start, from, to }）。もとの字が いまの本文に無ければ足さない
function api_sakuFix(klass, id, json) {
  requireClass_(klass);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.klass === klass; })[0];
    if (!cur) throw new Error('作品が見つかりません');
    var f = Genko.normFixes([JSON.parse(json || '{}')])[0];
    if (!f) throw new Error('なおす字が正しくありません');
    if (!Genko.fixLocate(cur.text, f)) throw new Error('児童が文を書きかえたので、もう一度 えらんでください');
    if (cur.fixes.length >= 100) throw new Error('修正案は 100こまでです');
    f.id = 'f' + Date.now().toString(36) + Math.floor(Math.random() * 1296).toString(36); f.at = Date.now();
    cur.fixes.push(f);
    sakuSheet_().getRange(cur.row, SAKU_COL_.fixes).setValue(JSON.stringify(cur.fixes));
    return JSON.stringify(cur.fixes);
  } finally { lock.releaseLock(); }
}
// 先生: 修正案を取り消す
function api_sakuFixDel(klass, id, fixId) {
  requireClass_(klass);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.klass === klass; })[0];
    if (!cur) throw new Error('作品が見つかりません');
    cur.fixes = cur.fixes.filter(function (f) { return f.id !== String(fixId); });
    sakuSheet_().getRange(cur.row, SAKU_COL_.fixes).setValue(JSON.stringify(cur.fixes));
    return JSON.stringify(cur.fixes);
  } finally { lock.releaseLock(); }
}
// 先生: 担当学級の作品を消す（本文・コメント・なおし も消す。もとに戻せない）
function api_sakuTeacherDelete(klass, id) {
  requireClass_(klass);
  var lock = LockService.getScriptLock(); lock.waitLock(20000);
  try {
    delete MEMO_.saku;
    var cur = sakuRows_().filter(function (x) { return x.id === String(id) && x.klass === klass; })[0];
    if (!cur) throw new Error('作品が見つかりません');
    sakuErase_(cur.row);
    return true;
  } finally { lock.releaseLock(); }
}

return {
  "doGet": (typeof doGet === 'function' ? doGet : undefined),
  "apiCall": (typeof lbApi_ === 'function' ? lbApi_ : undefined),
  "setup": (typeof setup === 'function' ? setup : undefined),
  "ready": (typeof lbReady_ === 'function' ? lbReady_ : undefined)
};
})(); } catch (e) { console.error("アプリ kanzi を読み込めません: " + (e && e.message || e)); return { broken: String(e && e.message || e) }; } })();

// ===== アプリ taiiku（sankisuguya-create/taiiku@67a4abf） =====
LB_MODULES["taiiku"] = (function () { try { return (function () {
var LB_APP_REPO = "sankisuguya-create/taiiku";
var LB_APP_COMMIT = "67a4abff0654dc5ea7db91723a6e29814b4465de";
var LB_RESOLVE_ = function (n) { return /^[A-Za-z][A-Za-z0-9]*$/.test(n) ? eval('typeof ' + n + " === 'function' ? " + n + ' : undefined') : undefined; };
// --- server/Taiiku.js ---
// 体育のページ（学習BASE の中で動く）。learning-base の tools/bundle.cjs がこのファイルを関数に包み、
// apps.lock.json の files（taiiku/board）を LB_FILES に入れて渡す。動きのページは、枠だけを返して中身を jsDelivr から読む（taiikuShell_）。約束は learning-base の docs/add-app.md。
//   …/exec?app=taiiku                         ラインポートボールの作戦ボード
//   …/exec?app=taiiku&page=board              同じ
//   …/exec?app=taiiku&page=vault&tech=daijou  動きの教材（跳び箱の台上前転）。tech は技（省くとページの最初の技）
//   …/exec?app=taiiku&page=longrope           大なわ 八の字とび（場面・速さはページの中で選ぶ。phase などの指定は使わない）
//   さらに phase・speed・view・loop・ui で場面と表示の段階を指定できる（lib/scene.js。学習BASE の「いまの学習」の場面が使う）
// 単元・動きごとの表示／非表示は、学習BASE の目録（catalog/pages.json）の1ページ＝1つの動きとし、先生の画面の「公開」で切り替える。
// 名簿・記録は使わない（作戦の保存は、その端末のブラウザの中だけ）。
var TAIIKU_PAGES = {
  board:     { file: 'taiiku/board',     title: 'ラインポートボール 作戦ボード' },
  vault:     { file: 'taiiku/vault',     title: '跳び箱の動き',   techs: ['kaikyaku', 'kakaekomi', 'daijou'] },
  roll:      { file: 'taiiku/roll',      title: 'マットの動き',   techs: ['sit', 'tuck', 'zenten', 'koten'] },
  cartwheel: { file: 'taiiku/cartwheel', title: '側方倒立回転の動き' },
  chestpass: { file: 'taiiku/chestpass', title: 'チェストパスの動き' },
  jumprope:  { file: 'taiiku/jumprope',  title: '縄跳びの動き',   techs: ['mae', 'kake', 'kick', 'kousa', 'aya', 'niju', 'sanju'] },
  longrope:  { file: 'taiiku/longrope',  title: '大なわ 八の字とび', techs: ['jumper', 'turner'] }
};

function doGet(e) {
  var p = (e && e.parameter) || {};
  var key = String(p.page || 'board');
  var pg = TAIIKU_PAGES.hasOwnProperty(key) ? TAIIKU_PAGES[key] : TAIIKU_PAGES.board;
  if (key !== 'board' && TAIIKU_PAGES.hasOwnProperty(key) && typeof LB_APP_COMMIT !== 'undefined') return taiikuShell_(key, pg, taiikuScene_(pg, p));
  if (typeof LB_LOADER !== 'undefined' && LB_LOADER && typeof LB_LOADER.files === 'function') LB_LOADER.files('taiiku'); // 作戦ボードだけ、学習BASE の配布物から読む
  var html = (typeof LB_FILES !== 'undefined' && LB_FILES[pg.file]) || '';
  if (!html) return HtmlService.createHtmlOutput('<p>いまは ひらけません。</p>').setTitle(pg.title);
  html = String(html);
  var sc = taiikuScene_(pg, p); // 場面と表示の段階（lib/scene.js がページの中で使う）
  if (sc) html = '<script>window.__SCENE=' + JSON.stringify(sc).replace(/</g, '\\u003c') + ';<\/script>' + html;
  return HtmlService.createHtmlOutput(html)
    .setTitle(pg.title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

/** 学習BASE に「画面のファイルは先に読まなくてよい」と伝える（apps.lock.json の exports の filesLazy） */
function taiikuFilesLazy_() { return true; }

// 動きのページ：小さな枠だけを返し、中身（app/pages/<名前>.html。人形のデータを含み1枚24〜38万字）は端末のブラウザが jsDelivr から版（コミット）で固定して読む。
// 2回目からは端末に保存した分を使う。1つ目の配信網が5秒返らない時は、次の配信網を試す。
// 学習BASE が枠に足したプログラム（提出など）は、置き換えた後の文書に付け直す（tail）。
// 提出のお知らせ（web/submit.js）は LB_SUBMIT が立っていると動かない作りなので、枠の間は止めておき、置き換えた後で1回だけ動かす
function taiikuShell_(key, pg, sc) {
  var path = '/gh/' + LB_APP_REPO + '@' + LB_APP_COMMIT + '/app/pages/' + key + '.html';
  var run = function (path, sc) {
    window.LB_SUBMIT = 1;
    var hosts = ['cdn', 'fastly', 'gcore'];
    function get(i) {
      if (i >= hosts.length) return Promise.reject(new Error('all'));
      var c = new AbortController(), t = setTimeout(function () { c.abort(); }, 5000);
      return fetch('https://' + hosts[i] + '.jsdelivr.net' + path, { signal: c.signal }).then(function (r) { if (!r.ok) throw new Error(r.status); return r.text(); })
        .then(function (h) { clearTimeout(t); return h; }, function () { clearTimeout(t); return get(i + 1); });
    }
    var ready = new Promise(function (ok) { if (document.readyState !== 'loading') ok(); else document.addEventListener('DOMContentLoaded', ok); });
    Promise.all([get(0), ready]).then(function (a) {
      var tail = [].slice.call(document.querySelectorAll('script[src]')).map(function (s) { return s.outerHTML; }).join('');
      if (sc) window.__SCENE = sc;
      window.LB_SUBMIT = 0;
      document.open(); document.write(a[0] + tail); document.close();
    }).catch(function () { var d = document.getElementById('tkMsg'); if (d) d.textContent = 'いま ひらけません。すこし まってから、ページを ひらきなおしてね。'; });
  };
  var html = '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"></head><body>' +
    '<div id="tkMsg" style="font-family:\'BIZ UDPGothic\',\'Noto Sans CJK JP\',sans-serif;font-size:20px;padding:24px">よみこみ中…</div>' +
    '<script>(' + String(run) + ')(' + JSON.stringify(path) + ',' + JSON.stringify(sc).replace(/</g, '\\u003c') + ');<\/script></body></html>';
  return HtmlService.createHtmlOutput(html).setTitle(pg.title).addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

// URL の指定のうち、決まった形のものだけを通す（それ以外は捨てる）
//   tech 技・phase 局面（0〜9）・speed vslow/slow/normal・view 見る向きのボタンの名前・loop 1・ui kid/kiosk
function taiikuScene_(pg, p) {
  var o = {}, n = 0;
  if (pg.techs && pg.techs.indexOf(String(p.tech || '')) >= 0) { o.tech = String(p.tech); n++; }
  if (/^[0-9]$/.test(String(p.phase || ''))) { o.phase = Number(p.phase); n++; }
  if (/^(vslow|slow|normal)$/.test(String(p.speed || ''))) { o.speed = String(p.speed); n++; }
  if (/^[^<>&"']{1,12}$/.test(String(p.view || ''))) { o.view = String(p.view); n++; }
  if (String(p.loop || '') === '1') { o.loop = 1; n++; }
  if (/^(kid|kiosk)$/.test(String(p.ui || ''))) { o.ui = String(p.ui); n++; }
  return n ? o : null;
}

return {
  "doGet": (typeof doGet === 'function' ? doGet : undefined),
  "filesLazy": (typeof taiikuFilesLazy_ === 'function' ? taiikuFilesLazy_ : undefined)
};
})(); } catch (e) { console.error("アプリ taiiku を読み込めません: " + (e && e.message || e)); return { broken: String(e && e.message || e) }; } })();

// ===== src/server/Platform.gs =====
/**
 * Platform.gs — 学習BASE の入口の振り分け（読み込み係 Loader.gs が jsDelivr から取ってきて実行する）
 *
 * 正本は learning-base。dist/server.js の最後に入る（共通部品と各アプリの後）。
 *
 * URL
 *   …/exec                        学習BASE のホーム（web/home.js）
 *   …/exec?app=tamath&unit=kuku   算数タイムアタック（アプリの doGet に渡す）
 *   …/exec?unit=kuku              同上（今までの算数TA の URL との互換）
 *   …/exec?doc=<id>               教材・授業ページ（目録の kind: page）。page= はアプリが使う（算数TA の教師画面 page=teacher）ので使わない
 *   &as=<学習者ID>                教師が児童の代わりに取り組む（アプリの対応は段階C）
 *
 * アプリ（LB_MODULES）は、各アプリのサーバー側のコードを関数の中に包んだもの（tools/bundle.cjs が作る）。
 * 包むので、アプリの関数（doGet・apiCall など）は大域に出ず、読み込み係の入口を上書きしない。
 */
var LB_JOB_START = 0;   // 夜・朝の処理を始めた時刻（教科の処理が残り時間を決めるのに使う）
var LbPlatform = (function () {
  /** 学習BASE の画面から呼べる関数（lbCall の mod・name）。ここに無いものは呼べない。表の中身は各窓口が持つ（LbHome.API） */
  var API = { home: LbHome.API };
  /**
   * タブアイコン（web/icons/favicon/*.png。学習BASE と同じ版の jsDelivr）。GAS の setFaviconUrl は URL の末尾が .png などでないと受け付けない。
   * 付けられなくてもページは返す（アイコンが出ないだけ）
   */
  var FAVICON = { tamath: 'tamath', kanzi: 'kanzi', 'taiiku/longrope': 'longrope' };   // 'アプリ/page' はそのページだけのアイコン（大なわ＝🕺）
  function withIcon(out, app, page) {
    if (page && FAVICON.hasOwnProperty(app + '/' + page)) app = app + '/' + page;
    try {
      if (out && typeof out.setFaviconUrl === 'function' && typeof LB_LOADER !== 'undefined')
        out.setFaviconUrl('https://cdn.jsdelivr.net/gh/' + LB_LOADER.repo + '@' + LB_LOADER.ver() + '/web/icons/favicon/' + (FAVICON[app] || 'base') + '.png');
    } catch (e) { console.error('タブアイコンを付けられません: ' + (e && e.message || e)); }
    return out;
  }
  function roleNow() { try { return Base.me().role; } catch (e) { return '-'; } }

  /**
   * アプリ（教科）を、要る時だけ読み込む。新しい読み込み係（LB_LOADER.app がある）は dist/app-<id>.js をその時に取ってくる。
   * 古い読み込み係は dist/server.js で全アプリを最初に読み込んでいるので、そのまま使う
   */
  function appIds() { return typeof LB_APP_IDS !== 'undefined' ? LB_APP_IDS.slice() : Object.keys(LB_MODULES); }
  function appMod(id) {
    if (appIds().indexOf(String(id)) < 0) return null;
    if (!LB_MODULES[id] && typeof LB_LOADER !== 'undefined' && typeof LB_LOADER.app === 'function') {
      try { LB_LOADER.app(id); } catch (e) { LB_MODULES[id] = { broken: String(e && e.message || e) }; console.error('アプリ ' + id + ' を取ってこられません: ' + (e && e.message || e)); }
    }
    return LB_MODULES[id] || null;
  }
  function eachApp(fn) { appIds().forEach(function (k) { var m = appMod(k); if (m) fn(k, m); }); }

  function doGet(e) {
    var p = (e && e.parameter) || {};
    var app = p.app || (p.unit ? 'tamath' : '');
    var mv = LbMove.moved();
    if (mv) return movedPage(mv);
    if (p.doc && !app) return docPage(p.doc);
    if (app) {
      var t0 = Date.now(), m = appMod(app), t1 = Date.now();
      if (!m) return message('アプリが見つかりません: ' + app);
      if (m.broken) { LbTelemetry.count(roleNow(), LbTelemetry.err(app + '.load', m.broken)); return message('いまは ひらけません。すこし まってから、ひらきなおしてね'); }
      if (typeof m.filesLazy !== 'function') LB_LOADER.files(app);   // そのアプリの画面のファイルを読む（LB_FILES）。要る時だけ読むアプリ（filesLazy）は先に読まない
      try {
        var out = withIcon(m.doGet(e), app, String(p.page || '')), t2 = Date.now();
        // 速さ（どこに時間がかかるか）：アプリのコードを読む・ページを作る（GAS の中だけ。起動と通信は入らない）。usage に区分ごとの回数で。役割は調べない（名簿を読む往復を増やさない）
        try { LbTelemetry.count('-', ['page:' + app + ':読込:' + LbTelemetry.bucketOf('page', t1 - t0), 'page:' + app + ':作成:' + LbTelemetry.bucketOf('page', t2 - t1)]); } catch (eT) {}
        return p.page === 'teacher' ? out : LbSubmit.attach(out);
      } catch (err) { LbTelemetry.count(roleNow(), LbTelemetry.err(app + '.doGet', err)); throw err; }
    }
    return homePage();
  }

  function call(mod, name, args) {
    // 'app:<id>'：アプリの画面からの呼び出し（アプリの apiCall(名前, 引数) へ。呼べる関数はアプリが表で決める）。算数TA は今までの入口（Loader の apiCall）
    var am = /^app:([a-z][a-z0-9-]*)$/.exec(String(mod));
    if (am) {
      var m = appMod(am[1]);
      if (m && m.broken) throw new Error('いまは つかえません（' + am[1] + ' を読み込めません）');
      if (!m || typeof m.apiCall !== 'function') throw new Error('アプリが見つかりません: ' + am[1]);
      try { return m.apiCall(String(name), Array.isArray(args) ? args : []); }
      catch (e) { LbTelemetry.count(roleNow(), LbTelemetry.err(am[1] + '.' + String(name).slice(0, 40), e)); throw e; }
    }
    var api = API[String(mod)];
    if (!api || !Object.prototype.hasOwnProperty.call(api, String(name))) throw new Error('呼べない関数です: ' + mod + '.' + name);
    try { return api[name].apply(null, Array.isArray(args) ? args : []); }
    catch (e) { LbTelemetry.count(roleNow(), LbTelemetry.err(mod + '.' + name, e)); throw e; }
  }
  function appApi(app, unit, name, args) {
    var m = appMod(app);
    if (m && m.broken) throw new Error('いまは つかえません（' + app + ' を読み込めません）');
    if (!m || !m.apiCall) throw new Error('アプリが見つかりません: ' + app);
    try { return m.apiCall(unit, name, args); }
    catch (e) { LbTelemetry.count(roleNow(), LbTelemetry.err(app + '.' + String(name).slice(0, 40), e)); throw e; }
  }

  /** 自動実行：各アプリの夜・朝の処理。1つのアプリが失敗しても他は続ける */
  function each(job) {
    var errs = [];
    eachApp(function (k, m) {
      if (typeof m[job] !== 'function') return;
      try { m[job](); } catch (e) { errs.push(k + ': ' + (e && e.message || e)); console.error(job + ' ' + k + ' 失敗: ' + (e && e.message || e)); }
    });
    return errs;
  }
  /**
   * 過去の記録を1回だけ集計に取り込む（アプリが legacySources・legacySessions を持つ時）。
   * 記録先ごとに「済み」の印を置き、新しい形の記録が始まった時刻より前の分だけを足す（二重に数えない）。
   * 印はスプレッドシートごと。台帳（app_sheets）の URL を差し替えたら、新しい方の過去の記録も取り込む
   * （2026-12：空のシートの時に付いた印のせいで、差し替えた後の過去の記録が入らなかった）
   */
  function legacy() {
    var hub = Base.hub(), fy = Base.fy(), errs = [], t0 = Date.now();
    past = { rows: 0, noRoster: 0, noType: 0, oldYear: 0 };
    var fs = hub.getSheetByName('facts_' + fy), hadFacts = !!fs && fs.getLastRow() > 1;   // 集計が空なら、前の印があっても何も入っていない
    eachApp(function (k, m) {
      if (typeof m.legacySources !== 'function' || typeof m.legacySessions !== 'function') return;
      var srcs = []; try { srcs = m.legacySources(); } catch (e) { errs.push(k + ': ' + e.message); return; }
      var ss = {}; try { (m.sessionSources ? m.sessionSources() : []).forEach(function (s) { ss[s.key] = s.ss; }); } catch (e) {}
      srcs.forEach(function (src) {
        if (!ss[src.key]) return;   // 開けない記録先には印を付けない
        // legacy2：前の印（legacy）は、アプリが記録を読まずに「済み」にしていたことがあるので、済みとは見なさない
        var tail = '|' + src.key + '|' + fy, id = ss[src.key].getId(), flag = 'legacy2' + tail + '|' + id;
        if (LbFacts.marked(hub, flag)) return;
        if (Date.now() - t0 > 100 * 1000) return;   // 残りの記録先は次の回に（済みの印は記録先ごと）
        try {
          // 前に、この単元の別のシート（または同じシート）で取り込みを済ませているかもしれない
          var ids = LbFacts.markedIds(hub, ['legacy' + tail, 'legacy2' + tail]), again = hadFacts && ids.length > 0;
          if (!hadFacts || (ids.some(function (x) { return x; }) && ids.indexOf(id) < 0)) LbFacts.resetCursor(hub, src.key + '|sessions_' + fy);
          var list = m.legacySessions(src.unit, LbFacts.firstSessionTs(ss[src.key], fy) || new Date()), st = list.stat;
          // 前にも取り込んでいたら、まだ集計に無い 児童×技能×週 だけを足す（同じ記録を二重に足さない）
          var n = LbFacts.mergeSessions(hub, fy, list, again);
          if (st) { past.rows += st.rows; past.noRoster += st.noRoster; past.noType += st.noType; }
          past.oldYear += list.filter(function (s) { return Base.fyOf(s.ts) !== fy; }).length;
          if (st && st.noRoster && !n) return;           // 1人も名簿と合わない：名簿を直した後に入るよう、印を付けない
          LbFacts.mark(hub, flag);
          console.log('過去の記録を取り込んだ：' + src.key + '（' + n + ' 行）');
        } catch (e) { errs.push(src.key + ': ' + e.message); }
      });
    });
    return errs;
  }

  /** 今週の3件を計算してハブに置く */
  function alerts() {
    try {
      var hub = Base.hub(), fy = Base.fy();
      var today = LbSheets.day();
      var by = LbAlerts.refresh(hub, fy, Base.roster(), LbCatalog.readAll(hub), today);   // 所有者が変えた閾値（rules シート）で
      console.log('今週の3件：' + Object.keys(by).reduce(function (t, c) { return t + by[c].length; }, 0) + ' 件（初めて出た ' + LbTuning.logAlerts(hub, by, today) + ' 件）');
      return [];
    } catch (e) { console.error('今週の3件 失敗: ' + e.message); return ['alerts: ' + e.message]; }
  }

  /**
   * 月曜の朝：学級の担当の先生（teachers シート）と所有者に「今週の3件」の件数を知らせる。
   * 児童の名前はメールに書かない（名前は学習BASE の画面の中だけ）。
   * 所有者には、直近7日の失敗の件数も1行（今週の3件が無い週でも、失敗があれば送る）
   */
  function weekly() {
    var hub = Base.hub(), url = '';
    try { url = ScriptApp.getService().getUrl() || ''; } catch (e) {}
    var owner = ''; try { owner = Session.getEffectiveUser().getEmail(); } catch (e) {}
    var ne = 0; try { ne = LbTelemetry.errorCount(hub); } catch (e) {}
    var errLine = ne ? '直近7日の失敗：' + ne + ' 件。学習BASE の一番下「失敗と速さを見る・書き出す」で確かめてください。' : '';
    var sh = hub.getSheetByName('now3');
    var count = {};
    var done = LbAlerts.decidedKeys(hub);
    if (sh && sh.getLastRow() >= 2) sh.getRange(2, 1, sh.getLastRow() - 1, 4).getValues().forEach(function (r) {
      var cls = LbSheets.clsCell(r[0]);
      if (done[r[2]]) return;
      var c = count[cls] || (count[cls] = {}); c[r[3]] = (c[r[3]] || 0) + 1;
    });
    var classes = Object.keys(count);
    if (!classes.length) {
      if (!errLine || !owner) return 0;
      MailApp.sendEmail({ to: owner, subject: '学習BASE：失敗の件数', body: errLine + '\n' + url });
      return 1;
    }
    var to = {};
    function addTo(mail, cls) { if (mail) (to[mail] = to[mail] || []).push(cls); }
    classes.forEach(function (cls) {
      var i = cls.indexOf('-'), g = Number(cls.slice(0, i)), c = cls.slice(i + 1);
      Base.teachers().forEach(function (t) { if (t.scopes.some(function (s) { return !s.grade || (s.grade === g && (!s.cls || s.cls === c)); })) addTo(t.mail, cls); });
      addTo(owner, cls);
    });
    var name = LbAlerts.KIND_NAME, sent = 0;
    Object.keys(to).forEach(function (mail) {
      var lines = to[mail].filter(function (v, i, a) { return a.indexOf(v) === i; }).sort().map(function (cls) {
        var c = count[cls], i = cls.indexOf('-');
        return cls.slice(0, i) + '年' + cls.slice(i + 1) + '組：' + Object.keys(c).map(function (k) { return name[k] + ' ' + c[k]; }).join('・');
      });
      MailApp.sendEmail({ to: mail, subject: '学習BASE：今週の3件', body: '今週、目を向けるとよい相手がいます。\n\n' + lines.join('\n') +
        '\n\n学習BASE（先生の画面の一番上）で確かめてください。\n' + url + (mail === owner && errLine ? '\n\n（所有者へ）' + errLine : '') + '\n\n（このメールには児童の名前を書いていません）' });
      sent++;
    });
    return sent;
  }

  /** 期間が終わった指示の結果を出す（本番の記録＝集計から） */
  function directives() {
    try {
      var hub = Base.hub();
      console.log('指示の結果：' + LbDirectives.evaluate(hub, LbFacts.read(hub, Base.fy()), Base.roster(), LbSheets.day()) + ' 件');
      return [];
    } catch (e) { console.error('指示の結果 失敗: ' + e.message); return ['directives: ' + e.message]; }
  }

  /** 前日までの使われ方を usage シートへ（1日×区分×出来事で1行） */
  function usage() {
    try { console.log('使われ方：' + LbTelemetry.flush(Base.hub()) + ' 行'); return []; }
    catch (e) { console.error('使われ方 失敗: ' + e.message); return ['usage: ' + e.message]; }
  }

  /** 全アプリの新しい形の記録を「児童×技能×週」に足す（ハブの facts_<年度>）。時間切れなら残りは次の夜 */
  function facts(budgetMs) {
    var sources = [], at = Date.now();
    eachApp(function (k, m) {
      if (typeof m.sessionSources === 'function') { try { sources = sources.concat(m.sessionSources()); } catch (e) { console.error(k + ' の記録先: ' + e.message); } }
    });
    lastFacts = { read: 0, more: false, sources: sources.length };
    if (!sources.length) return [];
    try {
      var r = LbFacts.ingest(Base.hub(), sources, { budgetMs: budgetMs });
      lastFacts.read = r.read; lastFacts.more = r.more;
      // 集計がどの時刻までの記録を含むか（算数TA の本だなが、これより後の回を控えから足す）
      if (!r.more) PropertiesService.getScriptProperties().setProperty('LB_FACTS_AT', String(at));
      console.log('集計：' + r.read + ' 行' + (r.more ? '（続きは次回）' : '')); return []; }
    catch (e) { console.error('集計 失敗: ' + e.message); return ['facts: ' + e.message]; }
  }

  var past = null, lastFacts = null, BUSY = 'LB_FACTS_BUSY';
  /**
   * 過去の記録の取り込み＋集計。同時に2つ走ると同じ記録を二重に足すので、印を置いて1つだけにする。
   * （スクリプトのロックを持ち続けると、その間 児童の記録が書けない。ロックは印を置く一瞬だけ）
   */
  function factsJob(budgetMs) {
    var P = PropertiesService.getScriptProperties(), lock = LockService.getScriptLock();
    lock.waitLock(10000);
    try {
      if (Date.now() - (Number(P.getProperty(BUSY)) || 0) < 7 * 60 * 1000) return { busy: true, errs: [] };   // 1回の実行は最長6分。止まって残った印は7分で無効
      P.setProperty(BUSY, String(Date.now()));
    } finally { lock.releaseLock(); }
    try {
      var errs = legacy().concat(facts(budgetMs));
      return { errs: errs, read: lastFacts.read, more: lastFacts.more, sources: lastFacts.sources, past: past };
    } finally { P.deleteProperty(BUSY); }
  }
  /** 先生が押した時に、今すぐ集計する */
  function refreshFacts() { return factsJob(150 * 1000); }
  /**
   * 夜の処理。集計を先に行う：教科ごとの夜の処理（算数TA は最長4分半）の後に置くと、
   * 1回の実行の上限（6分）で止められて、集計まで届かないことがある
   */
  function nightly() {
    LB_JOB_START = Date.now();
    var e = [];
    try { e = factsJob(100 * 1000).errs; } catch (x) { e = ['facts: ' + (x && x.message || x)]; console.error(e[0]); }
    e = e.concat(directives(), alerts(), usage());
    return e.concat(each('nightly'));
  }
  /** 朝の処理。夜に集計しきれなかった分があれば、先に続きを行う */
  function daily() {
    LB_JOB_START = Date.now();
    var e = [];
    try { e = factsJob(100 * 1000).errs; } catch (x) { e = ['facts: ' + (x && x.message || x)]; console.error(e[0]); }
    return e.concat(each('daily'));
  }

  function setup() {
    var pre = [];
    try { var tk = LbMove.take(); if (tk) pre.push(tk); } catch (e) { pre.push('移転の取り込み：× ' + e.message); }
    try {   // 先生の担当（開いた時の学級・支援員の見られる学級）。無ければ見出しだけ置く。直した分は保存（6時間）を消してすぐ反映
      var tsh = LbSheets.sheet(Base.hub(), 'teachers', ['メール', '姓', '名', 'せい', 'めい', '学年', '組'], []);
      Base.clearCache();
      pre.push('先生の担当 teachers：' + Math.max(tsh.getLastRow() - 1, 0) + ' 行');
    } catch (e) { pre.push('先生の担当 teachers：× ' + e.message); }
    try { var lh = LbStores.linkFromHub(); if (lh) pre.push(lh); } catch (e) { pre.push('ハブから単元のシートをつなぐ：× ' + e.message); }
    try { LbStores.forget(); LbStores.ensure(); pre.push('台帳 app_sheets：前の形から写した ' + LbStores.syncLegacy() + ' 件・登録 ' + LbStores.list().length + ' 件'); } catch (e) { pre.push('台帳 app_sheets：× ' + e.message); }
    try { var hw = LbSubmit.check(); if (hw) pre.push(hw); } catch (e) { pre.push('宿題チェック：× ' + e.message); }
    try { var po = LbMove.pointOld(); if (po) pre.push(po); } catch (e) { pre.push('旧URL の案内：× ' + e.message); }
    return pre.concat(appIds().map(function (k) {
      var m = appMod(k) || { broken: '見つかりません' };
      if (m.broken) return k + '：× 読み込めません（' + m.broken + '）';
      if (typeof m.setup !== 'function') return k + '：準備は要らない';
      try { return k + '：' + m.setup(); } catch (e) { return k + '：× ' + e.message; }
    })).join('\n');
  }

  /** 学習BASE のホーム。画面のプログラムは jsDelivr から（読み込み係と同じ版） */
  function homePage() {
    var base = 'https://cdn.jsdelivr.net/gh/' + LB_LOADER.repo + '@' + LB_LOADER.ver() + '/web/';
    var url = '';
    try { url = ScriptApp.getService().getUrl() || ''; } catch (e) {}
    // ホームの情報をページの枠に入れて返す（画面からもう一度 GAS を呼ぶ往復 1.6〜4.0 秒を無くす）。失敗したら画面が今まで通り頼む
    var boot = null;
    try { boot = LbHome.boot({}); } catch (e) { console.error('ホームの情報を枠に入れられません: ' + (e && e.message || e)); }
    var html = '<!DOCTYPE html><html lang="ja"><head><base target="_top"><meta charset="utf-8">' +
      '<link rel="stylesheet" href="' + base + 'home.css">' +
      // ページの目録は、画面のプログラムと同時に取り始める（ホームの情報を待たない）
      (boot && /^https:\/\/cdn\.jsdelivr\.net\/[\w@.\/-]+$/.test(String(boot.pagesUrl)) ? '<link rel="preload" href="' + boot.pagesUrl + '" as="fetch" crossorigin="anonymous">' : '') +
      '</head><body style="margin:0;background:#E9EDF2">' +
      '<style>.ldots{display:inline-block;width:1.6em;text-align:left}.ldots::after{content:\'\';animation:ldots 1.2s steps(1,end) infinite}@keyframes ldots{0%{content:\'\'}25%{content:\'.\'}50%{content:\'..\'}75%{content:\'...\'}}@media (prefers-reduced-motion:reduce){.ldots::after{animation:none;content:\'...\'}}</style>' + // 待ちの点（home.css の版が古くても回るよう枠に直接書く）
      '<main id="lb" class="lb"><div class="lb-msg">よみこみ中<span class="ldots" aria-hidden="true"></span></div></main>' +
      '<script>' + platformScript(url) + (boot ? 'window.LB_BOOT=' + safeJson(boot) + ';' : '') + '<\/script>' +
      '<script src="' + base + 'pages.js" onerror="lbLoadFail()"><\/script>' +
      '<script src="' + base + 'home.js" onerror="lbLoadFail()"><\/script></body></html>';
    var page = withIcon(HtmlService.createHtmlOutput(html).setTitle('学習BASE').addMetaTag('viewport', 'width=device-width, initial-scale=1'), '');
    // 先生は、画面で学級を替えられるので、開いた学級によらず部品を足す
    return boot && (boot.submit || boot.role === 'teacher') ? LbSubmit.attach(page, true, boot.role === 'teacher') : page;
  }
  /**
   * 教材・授業ページ（目録の kind: page）。1ファイルで完結した HTML（外部と通信しない道具など）を、目録に書いた版で開く。
   * GAS は外部と通信しない（UrlFetchApp に頼らない）。端末のブラウザが目録とページを jsDelivr から読み、この枠の中身をそのページに置き換える。
   * 開けるのは利用者の公開リポジトリの .html だけ（目録は PR で直すので、ここでは形だけを確かめる）。記録・名簿には触れない
   */
  function docPage(id) {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(String(id))) return message('このページは ありません');
    var cat = '';
    try { cat = LbHome.pagesUrl(); } catch (e) { return message('いまは ひらけません（目録の版が決まりません）'); }
    var html = '<!DOCTYPE html><html lang="ja"><head><meta charset="utf-8"></head><body style="margin:0;background:#FBF9F4">' +
      '<div id="lbdoc" lang="ja" style="font-family:\'BIZ UDPGothic\',\'Noto Sans CJK JP\',sans-serif;font-size:20px;padding:24px">よみこみ中…</div>' +
      '<script>(' + DOC_LOADER + ')(' + safeJson(cat) + ',' + safeJson(String(id)) + ',' + safeJson(LbSubmit.on() ? LbSubmit.tag() : '') + ');<\/script></body></html>';
    return withIcon(HtmlService.createHtmlOutput(html).setTitle('学習BASE').addMetaTag('viewport', 'width=device-width, initial-scale=1'), '');
  }
  /** 教材ページの枠で動く（ブラウザ）。目録 → ページの src → jsDelivr（版で固定）→ この文書をそのページに置き換える */
  var DOC_LOADER = 'function(cat,id,tail){' +
    'function fail(t){var d=document.getElementById("lbdoc");if(d)d.textContent=t;try{google.script.run.lbCall("home","report",["docfail"]);}catch(e){}}' +
    'function get(u,j){return fetch(u).then(function(r){if(!r.ok)throw new Error(r.status);return j?r.json():r.text();});}' +
    'get(cat,1).then(function(c){' +
      'var p=(c.pages||[]).filter(function(x){return x.id===id&&x.kind==="page";})[0],s=p&&p.src||{};' +
      'if(!p)throw new Error("none");' +
      'if(!/^sankisuguya-create\\/[\\w.-]+$/.test(s.repo||"")||!/^[\\w-]+(\\/[\\w-]+)*\\.html$/.test(s.path||"")||!/^[0-9a-f]{7,40}$|^v[\\w.-]+$/.test(String(s.ver||"")))throw new Error("src");' +
      'return get("https://cdn.jsdelivr.net/gh/"+s.repo+"@"+s.ver+"/"+s.path);' +
    '}).then(function(h){document.open();document.write(h+tail);document.close();})' +
    '.catch(function(e){fail(e&&e.message==="none"?"このページは ありません":"いま ひらけません。すこし まってから、ページを ひらきなおしてね。");});}';
  /** <script> の中に置く JSON（名前などに </script> や行区切りの文字があっても、そこで終わらないように） */
  function safeJson(o) { return JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029'); }
  /** 画面の Platform 層（本番）：google.script.run.lbCall を Promise にする */
  function platformScript(baseUrl) {
    return 'window.LB_PLATFORM={baseUrl:' + JSON.stringify(baseUrl) + ',' +
      'call:function(name){var a=Array.prototype.slice.call(arguments,1);' +
      'var fn=String(name).replace(/^home(.)/,function(m,c){return c.toLowerCase();});' +   // homeSetNow → setNow（LbHome.API の名前）
      'return new Promise(function(ok,ng){google.script.run.withSuccessHandler(ok).withFailureHandler(ng).lbCall("home",fn,a);});},' +
      'app:function(mod,name,a){return new Promise(function(ok,ng){google.script.run.withSuccessHandler(ok).withFailureHandler(ng).lbCall(mod,name,a);});},' +   // アプリの窓口（lbCall('app:<id>')）
      'fetchJson:function(u){return fetch(u).then(function(r){if(!r.ok)throw new Error("目録 "+r.status);return r.json();});},' +
      'open:function(u,nt){window.open(u,nt?"_blank":"_top");}};' +
      'function lbLoadFail(){if(window.lbFailed)return;window.lbFailed=1;try{google.script.run.lbCall("home","report",["loadfail"]);}catch(e){}var m=document.getElementById("lb");if(m)m.innerHTML=\'<div class="lb-msg" style="padding:24px;font-size:20px">いま ひらけません。すこし まってから、ページを ひらきなおしてね。</div>\';}';
  }
  /** 旧GAS（移転した後）の URL を開いた人へ。新しい URL があればリンクを出す */
  function movedPage(mv) {
    var url = /^https:\/\/script\.google\.com\/[\w\/.\-]+\/exec$/.test(String(mv.url || '')) ? mv.url : '';
    return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width, initial-scale=1"><base target="_top"><div lang="ja" style="font-family:\'BIZ UDPGothic\',\'Noto Sans CJK JP\',sans-serif;font-size:20px;padding:24px;line-height:1.8">' +
      '学習BASE は あたらしい ばしょに ひっこしました。<br>' +
      (url ? '<a href="' + url + '" style="display:inline-block;margin-top:12px;padding:12px 20px;border-radius:10px;background:#1f6f5c;color:#fff;text-decoration:none">あたらしい 学習BASE を ひらく</a>' +
        '<br><small style="color:#616870">（先生へ：ブックマーク・Classroom のリンクを、この新しい URL に差し替えてください）</small>'
        : '先生に あたらしい URL を きいてね。') + '</div>').setTitle('学習BASE');   // 旧GAS：タブアイコンは付けない（前の版のまま）
  }
  function message(text) {
    return HtmlService.createHtmlOutput('<meta name="viewport" content="width=device-width, initial-scale=1"><div lang="ja" style="font-family:\'BIZ UDPGothic\',\'Noto Sans CJK JP\',sans-serif;font-size:20px;padding:24px">' +
      String(text).replace(/[<>&]/g, '') + '</div>').setTitle('学習BASE');   // 案内だけのページ
  }

  /** アプリが使える状態か（{ id: true/false }）。ready を持たないアプリは使える扱い。読み込めなかったアプリは false */
  function appsReady() {
    // ホームを開くたびに呼ぶので、アプリを読み込まずに決める：準備に要るプロパティ（apps.lock.json の readyProp → LB_APP_READY）が入っていれば使える
    var out = {}, need = typeof LB_APP_READY !== 'undefined' ? LB_APP_READY : {};
    appIds().forEach(function (k) {
      var m = LB_MODULES[k];
      if (m && m.broken) { out[k] = false; return; }
      // 準備ができている＝台帳 app_sheets にそのアプリの行がある（台帳に無ければ前の形のプロパティ）
      try { out[k] = need[k] ? !!LbStores.id(k, '', { legacyProp: need[k], peek: true }) : (m && typeof m.ready === 'function' ? !!m.ready() : true); } catch (e) { out[k] = false; }
    });
    return out;
  }

  /** 自動実行：移転した後の旧GAS では何もしない（新しい GAS が同じ記録を扱うので、二重に処理しない） */
  function job(fn) { return function () { if (LbMove.moved()) { console.log('移転ずみの旧GAS なので処理しません'); return []; } return fn(); }; }

  return { appsReady: appsReady, doGet: doGet, call: call, appApi: appApi, setup: setup,
    refreshFacts: refreshFacts, nightly: job(nightly),
    weekly: job(weekly), daily: job(daily),
    rollover: job(function () { return each('rollover'); }), continueAll: job(function () { return each('continueAll'); }) };
})();
