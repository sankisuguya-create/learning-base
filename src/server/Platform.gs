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
