/**
 * Facts.gs — 全アプリのセッションを「児童 × 技能 × 週」に集計する（計算の方法はここに1つだけ）
 *
 * 正本は learning-base。アプリは集計の計算を書かない。セッションを書けば、ここが毎晩まとめる。
 *
 * 集計の行（ハブの facts_<年度>）：
 *   週（月曜の日付）| 学習者ID | 学年 | 組 | 番号 | アプリ | 技能 | 件数 | 正答 | 時間のある件数 | 対数時間の和 | 二乗和 | 誤答の型 | セッション数
 * 状態（未着手・練習中・到達）は、目録の基準で、直近の数週をまとめて判定する（state）。
 *
 * 日ごとの集計（ハブの facts_days_<年度>）：同じ形で、1列目が週の月曜ではなくその日の日付。直近 KEEP_DAYS 日だけ持つ。
 *   今週の3件が「直近7日」と「その前の28日」などを曜日に関係なく比べるため（Alerts.gs）。週の集計はそのまま残す。
 */
var LbFacts = (function () {
  var HEAD = ['week', 'lid', 'grade', 'cls', 'no', 'app', 'skill', 'n', 'ok', 'tn', 'sl', 'sl2', 'mis', 'sess'];
  var CURSOR_SHEET = 'facts_cursor', CURSOR_HEAD = ['app', 'sheet', 'row', 'updated'];
  var BATCH = 5000, BUDGET_MS = 240 * 1000;
  var DAY = 86400000;
  var DAYS_PREFIX = 'facts_days_', KEEP_DAYS = 70;   // 伸びが止まった（4週＋4週＝56日）に足りる幅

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
  /** その時刻の日付（日本時間）。'YYYY-MM-DD' */
  function dayOf(ts) {
    var ms = ts instanceof Date ? ts.getTime() : new Date(ts).getTime();
    if (!isFinite(ms)) return '';
    var d = new Date(ms + 9 * 3600000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate());
  }
  /** 日付 a から b までの日数（b − a） */
  function daysBetween(a, b) {
    var p = a.split('-'), q = b.split('-');
    return Math.round((Date.UTC(+q[0], +q[1] - 1, +q[2]) - Date.UTC(+p[0], +p[1] - 1, +p[2])) / DAY);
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

  /** セッション（LbSession.fromRow の形）を集計に足す。acc は { キー: 行 }。byDay なら日ごと（1列目が日付） */
  function addSession(acc, s, byDay) {
    var week = byDay ? dayOf(s.ts) : weekOf(s.ts);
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
      var week = r[0] instanceof Date ? dayOf(r[0]) : String(r[0]);   // 文字の書式なので日付に化けない。化けていた時もその日のまま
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
    var cur = readCursor(hubSs), add = {}, addDay = {}, read = 0, more = false, touched = {};
    var since = dayOf(new Date(start - KEEP_DAYS * DAY));
    var skipCtx = opts.excludeContexts || ['practice'];
    sources.forEach(function (src) {
      LbSession.sheetNames(src.ss, fy).forEach(function (name) {
        if (more) return;
        var sh = src.ss.getSheetByName(name), last = sh.getLastRow(), ck = (src.key || src.app) + '|' + name, dk = 'days:' + ck;
        // 日ごとの位置は別に覚える（日ごとの集計を足した時、それまでの行も読み直して直近 KEEP_DAYS 日分を作るため）
        var wFrom = Math.max(2, (cur[ck] || 1) + 1), dFrom = Math.max(2, (cur[dk] || 1) + 1), from = Math.min(wFrom, dFrom);
        while (from <= last) {
          if (Date.now() - start > budget) { more = true; break; }
          var n = Math.min(BATCH, last - from + 1);
          var nh = LbSession.COL.items;                                              // 問題の欄は読まない
          var head = sh.getRange(from, 1, n, nh).getValues();
          var sk = sh.getRange(from, LbSession.COL.skills + 1, n, 1).getValues();
          for (var i = 0; i < n; i++) {
            var s = LbSession.fromRow(head[i].concat(['', sk[i][0], '']));
            if (!s.lid || skipCtx.indexOf(s.context) >= 0) continue;
            if (from + i >= wFrom) addSession(add, s);
            if (from + i >= dFrom && dayOf(s.ts) >= since) addSession(addDay, s, true);
          }
          read += n; from += n; cur[ck] = Math.max(cur[ck] || 1, from - 1); cur[dk] = from - 1; touched[ck] = true;
        }
      });
    });
    if (read) {
      var name = 'facts_' + fy, sh = hubSs.getSheetByName(name) || hubSs.insertSheet(name);
      var old = sh.getLastRow() > 1 ? fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues()) : {};
      writeFacts(sh, merge(old, add));
      writeDays(hubSs, fy, addDay);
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
    var dsh = hubSs.getSheetByName(DAYS_PREFIX + fy);
    if (dsh) dsh.clearContents();
    var cur = readCursor(hubSs);
    sources.forEach(function (src) { LbSession.sheetNames(src.ss, fy).forEach(function (n) { var ck = (src.key || src.app) + '|' + n; delete cur[ck]; delete cur['days:' + ck]; }); });
    writeCursor(hubSs, cur, true);
    return ingest(hubSs, sources, opts);
  }

  /**
   * セッションの形（{ ts, lid, grade, cls, no, app, context, skills }）の配列を集計に足す。
   * 過去の記録（アプリの log など、新しい形の記録が無い頃の分）の取り込みに使う。練習（practice）は足さない
   */
  function mergeSessions(hubSs, fy, sessions) {
    var add = {}, addDay = {}, since = dayOf(new Date(Date.now() - KEEP_DAYS * DAY));
    (sessions || []).forEach(function (s) {
      if (!s.lid || s.context === 'practice' || Base.fyOf(s.ts) !== fy) return;
      addSession(add, s);
      if (dayOf(s.ts) >= since) addSession(addDay, s, true);
    });
    if (!Object.keys(add).length) return 0;
    var name = 'facts_' + fy, sh = hubSs.getSheetByName(name) || hubSs.insertSheet(name);
    var old = sh.getLastRow() > 1 ? fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues()) : {};
    writeFacts(sh, merge(old, add));
    writeDays(hubSs, fy, addDay);
    return Object.keys(add).length;
  }
  /** 読んだ位置の表に「済み」の印を置く・見る（過去の記録を1回だけ取り込むため） */
  function marked(hubSs, key) { return !!readCursor(hubSs)[key]; }
  function mark(hubSs, key) { var c = readCursor(hubSs); c[key] = 1; writeCursor(hubSs, c); }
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

  /**
   * 日ごとの集計を読む。今週の3件が使う。年度の替わり目（4月）でも直近 KEEP_DAYS 日が切れないよう、前の年度の分も合わせる。
   * today：'YYYY-MM-DD'（省略時は今日）。返す：{ キー: 行 }（行の week は日付）
   */
  function readDays(hubSs, fy, today) {
    var since = addDays(today || dayOf(new Date()), -KEEP_DAYS), out = {};
    [fy - 1, fy].forEach(function (y) {
      var sh = hubSs.getSheetByName(DAYS_PREFIX + y);
      if (!sh || sh.getLastRow() < 2) return;
      var acc = fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues());
      for (var k in acc) if (acc[k].week >= since) out[k] = acc[k];   // 1日は1つの年度にしか入らないので重ならない
    });
    return out;
  }
  function addDays(day, k) { var p = day.split('-'), m = new Date(Date.UTC(+p[0], +p[1] - 1, +p[2]) + k * DAY); return m.getUTCFullYear() + '-' + pad(m.getUTCMonth() + 1) + '-' + pad(m.getUTCDate()); }
  /** 日ごとの集計に足して書く。直近 KEEP_DAYS 日より古い行は消す */
  function writeDays(hubSs, fy, add) {
    var name = DAYS_PREFIX + fy, sh = hubSs.getSheetByName(name);
    if (!sh && !Object.keys(add).length) return;
    sh = sh || hubSs.insertSheet(name);
    var old = sh.getLastRow() > 1 ? fromRows(sh.getRange(2, 1, sh.getLastRow() - 1, HEAD.length).getValues()) : {};
    var all = merge(old, add), since = dayOf(new Date(Date.now() - KEEP_DAYS * DAY)), keep = {};
    for (var k in all) if (all[k].week >= since) keep[k] = all[k];
    writeFacts(sh, keep);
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
    dayOf: dayOf, daysBetween: daysBetween, addDays: addDays, readDays: readDays, KEEP_DAYS: KEEP_DAYS,
    mergeSessions: mergeSessions, marked: marked, mark: mark, firstSessionTs: firstSessionTs };
})();
