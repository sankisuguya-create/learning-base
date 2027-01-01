/**
 * home.js — 学習BASE のホーム（学習BASE → 教科 → ページ）
 *
 * 正本は learning-base。jsDelivr から読み込む画面のプログラム。
 * サーバーとのやりとりは window.LB_PLATFORM に任せる（本番は GAS、見本は web/demo.html の模擬）。
 *   LB_PLATFORM.call(home＋名前, 引数…) → Promise … サーバーの LbHome.API の同じ名前（例：homeSetNow → setNow）（呼べるのは Home.gs の API の表にあるものだけ）
 *   LB_PLATFORM.fetchJson(url)       → Promise   … ページの目録（jsDelivr）
 *   LB_PLATFORM.open(url, newTab)               … ページを開く（newTab：別のタブ。学習BASE のタブは残る）
 *   LB_PLATFORM.baseUrl                         … 学習BASE の URL（…/exec）
 *
 * 児童の画面：いまの学習（教師が選んだ最大3件）を最上部に大きく、その下に教科。教科を押すと単元ごとのページ。
 * 教師の画面：同じ画面の上に帯（学級・先生モード・代わりに取り組む）。先生モードでは、児童が見るカードの上で
 *   公開（✓ みせる／✕ かくす）と いまの学習（★）を押して切り替える。押すたびに保存し、保存したら知らせる。
 *   撮影用：配置はそのまま、児童の名前と数字を見本に差し替える（画面を撮って使い勝手を相談する時。学習状態を写さない）。
 *   先生モードの時だけ、下に「学習BASE への気づき」（教室で画面を映しても児童の目に入らないように）。所有者には「閾値を見直す」（学校の中だけ）と「失敗と速さを見る・書き出す」（観察では見えないもの）。
 * 記録（Telemetry.gs）：画面の JavaScript の失敗はその場で送る。往復の時間・端末のメモリ・始めるまで（経路と時間）・行き止まりは
 *   この端末に覚えておき、次にホームを開く時の呼び出しに乗せて送る（ページを開く瞬間に送ると、移動で途切れるため）。
 */
(function () {
  'use strict';
  document.documentElement.lang = 'ja';
  var P = window.LB_PLATFORM;
  if (!window.LbPages) throw new Error('pages.js（Pages.gs の写し）を先に読み込んでください');
  var root = document.getElementById('lb');
  /* 画面の JavaScript の失敗を送る（1回の表示で3件まで。送れなくても何もしない） */
  var jsErrs = 0;
  function reportJs(msg) {
    if (jsErrs++ >= 3) return;
    try { P.call('homeReport', 'jserror', String(msg || '').replace(/https?:\/\/\S+/g, '').slice(0, 200)).catch(function () {}); } catch (e) {}
  }
  window.addEventListener('error', function (e) { reportJs((e && e.message) || 'error'); });
  window.addEventListener('unhandledrejection', function (e) { reportJs('promise: ' + ((e && e.reason && e.reason.message) || (e && e.reason) || '')); });
  var S = { boot: null, cat: null, view: 'home', subject: null, edit: false, as: null, grade: 0, busy: false, shot: false, fb: '', exp: null, tune: null, linkEdit: '', mv: false, sel: '', palette: false, typo: false, dirKey: '', dirDays: 14, dirShow: false, readyAt: 0, started: false, opened: false };
  /** この端末だけの覚え（前回の往復の時間）。使えない時（シークレットなど）は覚えないだけ */
  function store(k, v) {
    try { if (v === undefined) return localStorage.getItem(k); localStorage.setItem(k, String(v)); } catch (e) { return null; }
    return null;
  }

  /* ---------- 教科の絵（線だけ。色では見分けない） ---------- */
  var ICONS = {
    kokugo: '<path d="M12 6h18l6 6v30H12z"/><path d="M30 6v6h6M18 20h12M18 26h12M18 32h8"/>',
    shakai: '<circle cx="24" cy="24" r="16"/><path d="M8 24h32M24 8c-6 6-6 26 0 32M24 8c6 6 6 26 0 32"/>',
    sansu: '<path d="M8 14h12M14 8v12M28 14h12M9.5 29.5l9 9M18.5 29.5l-9 9M28 31h12M28 37h12"/>',   // ＋ − × ＝ を田の字に（同じ大きさ・同じすき間）
    rika: '<path d="M19 6h10M21 6v12L10 38a3 3 0 003 4h22a3 3 0 003-4L27 18V6"/><path d="M15 30h18"/>',
    seikatsu: '<path d="M24 42V22M24 24c0-8-6-12-14-12 0 8 6 12 14 12zM24 28c0-8 6-12 14-12 0 8-6 12-14 12z"/>',
    ongaku: '<path d="M18 36V10l20-4v26"/><circle cx="13" cy="36" r="5"/><circle cx="33" cy="32" r="5"/>',
    zuko: '<path d="M24 8a16 16 0 100 32c3 0 3-4 1-6s0-6 4-6h5a6 6 0 006-6c0-8-7-14-16-14z"/><circle cx="16" cy="22" r="2.5"/><circle cx="22" cy="15" r="2.5"/><circle cx="31" cy="16" r="2.5"/>',
    katei: '<path d="M10 22h28v14a6 6 0 01-6 6H16a6 6 0 01-6-6zM6 22h36M18 14c0-3 2-3 2-6M26 14c0-3 2-3 2-6"/>',
    taiiku: '<circle cx="24" cy="24" r="16"/><path d="M14 12c6 6 6 18 0 24M34 12c-6 6-6 18 0 24"/>',
    gaikokugo: '<path d="M8 36l7-24 7 24M11 28h8M28 12h6a5 5 0 010 10h-6zM28 22h7a6 6 0 010 12h-7z"/>',
    dotoku: '<path d="M24 40S8 30 8 19a8 8 0 0116-2 8 8 0 0116 2c0 11-16 21-16 21z"/>',
    sogo: '<circle cx="21" cy="21" r="11"/><path d="M29 29l11 11"/>',
    other: '<circle cx="12" cy="24" r="3"/><circle cx="24" cy="24" r="3"/><circle cx="36" cy="24" r="3"/>'
  };
  function icon(id, cls) {
    return '<svg class="' + (cls || 'lb-ico') + '" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[id] || ICONS.other) + '</svg>';
  }
  /**
   * タイルの色（算数TA のハブ apps/hub/Code.gs の COLORS と同じ30色）。どのページを何色にするかは、
   * 先生が選んだもの（学級ごとの色 → 学習BASE のデータの pages → 移る間は算数TA の links）（児童が見慣れた色のまま探せる）。色だけで見分けさせない（題を必ず出す）
   */
  /** アイコン（web/icons/）の置き場：この home.js と同じ版の jsDelivr（見本ではこのフォルダ） */
  var ICON_BASE = (function () { var c = document.currentScript; return c && c.src ? c.src.replace(/[^\/]*$/, '') + 'icons/' : 'icons/'; })();
  /**
   * 右下に固定するテレビ。どのページでも同じ位置で、画面だけがページに替わる（メニュー＝学習BASE、教科のページ＝その教科）。
   * root の外に1つだけ置く（render で作り直さない＝画像を読み直さない）。押しても何も起きない飾り
   */
  var TV = null;
  function tv() {
    var src = ICON_BASE + (S.view === 'subject' && S.subject ? 'subjects/' + S.subject + '.svg' : 'adopted/base-app.svg');
    if (!TV) { TV = document.createElement('img'); TV.className = 'lb-tv'; TV.alt = ''; TV.setAttribute('aria-hidden', 'true'); document.body.appendChild(TV); }
    if (TV.getAttribute('src') !== src) TV.setAttribute('src', src);
    TV.style.display = S.boot && S.boot.role === 'teacher' && (S.edit || S.shot) ? 'none' : '';   // 先生モードの下の帯と重ねない
  }
  var TILE = window.LbPages.TILE_COLORS;   // 30色（Pages.gs の1か所）
  var COLOR_JA = { mint: 'ミント', blue: 'あお', amber: 'こはく', red: 'あか', purple: 'むらさき', gray: 'はいいろ', lavender: 'ラベンダー', olive: 'オリーブ',
    wine: 'ワイン', cyan: 'シアン', rose: 'ローズ', teal: 'ふかみどり', brown: 'ちゃいろ', peach: 'もも', lime: 'ライム', aqua: 'みずいろ', plum: 'プラム',
    periwinkle: 'あおむらさき', ochre: 'おうど', sky: 'そらいろ', orchid: 'うすむらさき', peacock: 'くじゃく', green: 'みどり', pink: 'ピンク',
    mustard: 'からし', leaf: 'わかば', apricot: 'あんず', coral: 'さんご', turquoise: 'ターコイズ', cobalt: 'コバルト' };
  /** ページの設定（学習BASE のデータの pages。移る間は算数TA の links も。ページの params.unit・linkId・id の順で探す） */
  function hubLink(p) {
    var L = (S.boot && S.boot.links) || {};
    return L[(p.params && p.params.unit) || ''] || L[p.linkId || ''] || L[p.id] || null;
  }
  /** タイルの色：先生が学級で選んだ色 → ハブの links の色 → 目録の色 → ミント */
  function colorKey(p) { var h = hubLink(p), c = (settings().colors || {})[p.id]; return (c && TILE[c]) ? c : (h && TILE[h.color]) ? h.color : (TILE[p.color] ? p.color : 'mint'); }
  function tileColor(p) { return TILE[colorKey(p)]; }
  /** 先生が学級で選んだもの：''＝教科の色のまま（飾りなし）／'none'＝いろなし（白い地）／色の名前＝左端に帯 */
  function pickOf(p) { var c = (settings().colors || {})[p.id]; return c === 'none' || TILE[c] ? c : ''; }
  /** 単元ボタンの文字（先生が学級で決めたもの）：{ size: ''|'s'|'l'|'xl', br: [何文字目の後ろで改行] } */
  function textStyle(p) { var s = (settings().styles || {})[p.id]; return s ? { size: s.size || '', br: s.br || [] } : { size: '', br: [] }; }
  /** 学級の一括の大きさ（先生モードで決める。決めていなければ小） */
  function allSize() { var s = (settings().styles || {})['*']; return (s && s.size) || 's'; }
  /** そのページで使う大きさ：ページで決めたもの → 学級の一括 */
  function sizeOf(p) { return textStyle(p).size || allSize(); }
  var TEXT_SIZE_JA = { '': '一括', s: '小', m: '自動', l: '大', xl: '特大' };   // 自動＝枠に収まる大きさを選ぶ（今まで通り）
  /** 題に改行を入れて HTML にする（文字は1つずつ数える：サロゲートペアも1文字） */
  function brTitle(t, br) {
    var ch = Array.from(String(t)), out = '';
    ch.forEach(function (c, i) { out += esc(c); if (br.indexOf(i + 1) >= 0 && i < ch.length - 1) out += '<br>'; });
    return out;
  }
  var PLAY = '<svg class="lb-btn-ico" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z" fill="currentColor"/></svg>';

  /* ---------- 文字（学年で読み方を変える） ---------- */
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function subjectInfo(id) { return (S.boot.subjects || []).filter(function (s) { return s.id === id; })[0] || { id: id, label: id, ruby: '', low: id }; }
  /** 教科名：1・2年はひらがな、3・4年はふりがな付き、5・6年は漢字だけ */
  function subjectName(s) {
    if (S.grade <= 2) return esc(s.low);
    if (S.grade <= 4) return '<ruby class="lb-rb">' + esc(s.label) + '<rt>' + esc(s.ruby) + '</rt></ruby>';
    return esc(s.label);
  }
  /** ページの題：1・2年は読み（ひらがな）を主に、3年は上に小さく読み、4年以上は題だけ */
  function pageTitle(p) {
    if (S.grade <= 2 && p.ruby) return '<span class="lb-title">' + esc(p.ruby) + '</span>';
    if (S.grade === 3 && p.ruby && p.ruby !== p.title) return '<span class="lb-title"><span class="lb-reading">' + esc(p.ruby) + '</span>' + esc(p.title) + '</span>';
    return '<span class="lb-title">' + esc(p.title) + '</span>';
  }
  /** 教科のタイルに出すページの題（1・2年は読み） */
  function directTitle(p) { return esc(S.grade <= 2 && p.ruby ? p.ruby : p.title); }
  function kindLabel(p) { return p.kind === 'app' ? (S.grade <= 2 ? 'れんしゅう' : '練習') : (S.grade <= 2 ? 'きょうざい' : '教材'); }

  /* ---------- 表示 ---------- */
  function settings() { return S.boot.settings || { publish: {}, now: [] }; }
  function home() { return LbPagesView.home(S.cat, S.grade, settings(), S.boot.today); }
  function isOn(p) { return LbPagesView.isOn(p, settings()); }
  function nowScene(id) { var n = (settings().now || []).filter(function (x) { return x.page === id && LbPagesView.inPeriod(x, S.boot.today); })[0]; return n && n.scene || ''; }
  function nowList(fn) { return (settings().now || []).filter(function (n) { return LbPagesView.inPeriod(n, S.boot.today); }).map(function (n) { return { page: n.page, scene: n.scene || '' }; }); }
  function nowIds() { return (settings().now || []).filter(function (n) { return LbPagesView.inPeriod(n, S.boot.today); }).map(function (n) { return n.page; }); }
  // LbPagesView は下で window.LbPages を指す（関数の中でだけ使うので、宣言の位置は問題にならない）

  function render() {
    if (!S.boot) { root.innerHTML = '<div class="lb-msg">よみこみ中<span class="ldots" aria-hidden="true"></span></div>'; return; }
    if (S.boot.message && S.boot.role !== 'teacher') { root.innerHTML = top() + '<div class="lb-msg">' + esc(S.boot.message) + '</div>'; return; }
    if (!S.cat) { root.innerHTML = top() + '<div class="lb-msg">よみこみ中<span class="ldots" aria-hidden="true"></span></div>'; return; }
    root.classList.toggle('lb-edit', !!S.edit);
    root.classList.toggle('lb-docked', S.boot.role === 'teacher' && (S.edit || S.shot));   // 下の帯の分だけ、ページの下に余白（上の部分は動かない）
    root.innerHTML = top() + teacherBar() + (S.view === 'subject' ? subjectView() : S.view === 'tuning' ? tuningView() : homeView()) + dock();
    tv();
    if (S.view === 'subject') {
      loadMincho(Array.prototype.map.call(root.querySelectorAll('.lb-mincho'), function (e) { return e.textContent; }).join(''));
      fitTiles();
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(fitTiles);
      if (S.focusDrag) { var fd = root.querySelector('.lb-drag[data-drag="' + S.focusDrag + '"]'); if (fd) fd.focus(); }
    }
  }
  function top() {
    var who = '';
    if (S.boot.role === 'child') who = esc(S.boot.learner.mei || S.boot.learner.name) + ' さん';
    if (S.boot.role === 'teacher') who = '先生';
    return '<header class="lb-top"><h1 class="lb-brand">学習BASE</h1><span class="lb-who">' + who + '</span><span class="lb-spacer"></span></header>';
  }
  function teacherBar() {
    if (S.boot.role !== 'teacher') return '';
    var opts = (S.boot.classes || []).map(function (c) {
      return '<option value="' + esc(c.key) + '"' + (c.key === S.boot.classKey ? ' selected' : '') + '>' + esc(c.grade + '年' + c.cls + '組') + '</option>';
    }).join('');
    var mem = '<option value="">（先生として見る）</option>' + members().map(function (m) {
      return '<option value="' + esc(m.lid) + '"' + (S.as && S.as.lid === m.lid ? ' selected' : '') + '>' + esc(m.no + ' ' + m.name + (m.provisional ? '（メールなし）' : '')) + '</option>';
    }).join('');
    var as = S.as ? '<div class="lb-as" role="status"><strong>代わりに取り組む：</strong>' + esc(S.as.name) + '　の記録になります <button class="lb-link" data-act="as-clear">やめる</button></div>' : '';
    return '<div class="lb-tbar"><label>学級 <select id="lb-class" aria-label="学級">' + opts + '</select></label>' +
      sw('edit', '先生モード', S.edit) + sw('shot', '撮影用', S.shot) +
      (canActAs() ? '<label>代わりに取り組む <select id="lb-as" aria-label="代わりに取り組む児童">' + mem + '</select></label>' : '') +
      (S.boot.submit ? '<label>提出物を見る <select id="lb-see" aria-label="提出物を見る児童"' + (S.shot ? ' disabled' : '') + '><option value="">児童を選ぶ</option>' + (S.boot.members || []).map(function (m) { return '<option value="' + esc(m.lid) + '">' + esc((S.shot ? '' : m.no + ' ' + m.name)) + '</option>'; }).join('') + '</select></label>' : '') + '</div>' + as;
  }
  /**
   * 下の帯（先生モード・撮影用の間だけ。画面の下に固定するので、出しても消しても上の部分は動かない）。
   * 先生モード：教科の中でタイルを押して選ぶ → ここで みせる／いまの学習／色。⠿ をつかむと並べかえ
   */
  function dock() {
    if (S.boot.role !== 'teacher' || (!S.edit && !S.shot)) return '';
    var html = '<div class="lb-dock" role="region" aria-label="先生の操作">';
    if (S.shot) html += '<div class="lb-dock-row"><span class="lb-dock-tag shot">撮影用</span><span class="lb-dock-text">児童の名前と数字は見本です（ページは開きません・押しても記録しません）</span>' +
      '<button class="lb-link" data-act="shot">もどす</button></div>';
    if (S.edit) {
      var p = S.sel ? pageById(S.sel) : null;
      if (p && S.view === 'subject') {
        var on = isOn(p), star = nowIds().indexOf(p.id) >= 0, c = tileColor(p);
        if (S.palette) {
          var pk = pickOf(p);
          html += '<div class="lb-palette" role="radiogroup" aria-label="タイルの色">' +
            '<button class="lb-pal lb-pal-word" role="radio" aria-checked="' + (pk === '') + '" data-act="color-reset" data-subject="' + esc(p.subject) + '">教科の色</button>' +
            '<button class="lb-pal lb-pal-word is-none" role="radio" aria-checked="' + (pk === 'none') + '" data-act="color" data-color="none">いろなし</button>' +
            Object.keys(TILE).map(function (k) {
            return '<button class="lb-pal" role="radio" aria-checked="' + (pk === k) + '" aria-label="' + esc(COLOR_JA[k] || k) + '" title="' + esc(COLOR_JA[k] || k) + '" data-act="color" data-color="' + k + '" style="background:' + TILE[k][0] + '"></button>';
          }).join('') + '</div>';
        }
        if (S.typo) {
          var ts = textStyle(p), chars = Array.from(p.title);
          html += '<div class="lb-typo" role="group" aria-label="文字の大きさと改行"><span class="lb-typo-h">大きさ</span>' + ['', 's', 'm', 'l', 'xl'].map(function (k) {
            return '<button class="lb-chip" data-tier="std" role="radio" aria-checked="' + (ts.size === k) + '" data-act="tsize" data-size="' + k + '">' + TEXT_SIZE_JA[k] + (k ? '' : '（' + TEXT_SIZE_JA[allSize()] + '）') + '</button>';
          }).join('') + '<span class="lb-typo-h">改行</span><span class="lb-brpick">' + chars.map(function (c, i) {
            if (i === chars.length - 1) return '<span class="lb-brch">' + esc(c) + '</span>';
            var on = ts.br.indexOf(i + 1) >= 0;
            return '<span class="lb-brch">' + esc(c) + '</span><button class="lb-brgap' + (on ? ' on' : '') + '" data-tier="small" aria-pressed="' + on + '" aria-label="' + esc(c) + ' の後ろで改行" data-act="tbr" data-at="' + (i + 1) + '">' + (on ? '↵' : '') + '</button>';
          }).join('') + '</span>' + (ts.size || ts.br.length ? '<button class="lb-link" data-tier="small" data-act="treset">もとにもどす</button>' : '') + '</div>';
        }
        html += '<div class="lb-dock-row"><span class="lb-dock-tag">先生モード</span><span class="lb-dock-title"><span class="lb-chipcolor' + (pickOf(p) === 'none' ? ' is-none' : pickOf(p) ? '' : ' is-subject') + '" data-subject="' + esc(p.subject) + '"' + (pickOf(p) && pickOf(p) !== 'none' ? ' style="background:' + c[0] + '"' : '') + '></span>' + esc(p.title) + '</span>' +
          sw('sel-pub', 'みせる', on) + sw('sel-now', 'いまの学習', star) + sw('sel-row', '前で改行', !!(settings().rows || {})[p.id]) +
          '<button class="lb-dock-btn" data-tier="std" data-act="sel-color" aria-expanded="' + !!S.palette + '">色をえらぶ</button>' +
          '<button class="lb-dock-btn" data-tier="std" data-act="sel-typo" aria-expanded="' + !!S.typo + '">文字</button>' +
          '<button class="lb-link" data-tier="small" data-act="sel-close">閉じる</button></div>';
        if (star && Array.isArray(p.scenes) && p.scenes.length) { // いまの学習の場面：どこから・どう開くか（目録の候補から選ぶ）
          var cur = nowScene(p.id);
          html += '<div class="lb-typo" role="radiogroup" aria-label="いまの学習の場面"><span class="lb-typo-h">場面</span>' +
            [{ id: '', label: '最初から' }].concat(p.scenes).map(function (c) {
              return '<button class="lb-chip" data-tier="std" role="radio" aria-checked="' + (cur === c.id) + '" data-act="scene" data-scene="' + esc(c.id) + '">' + esc(c.label) + '</button>';
            }).join('') + '</div>';
        }
      } else {
        if (S.view === 'subject') {   // 単元ボタンの文字の大きさを一括で（この学級のすべての単元。単元ごとに決めたものが先）
          html += '<div class="lb-typo" role="group" aria-label="単元の文字の大きさ（一括）"><span class="lb-typo-h">単元の文字（一括）</span>' + ['s', 'm', 'l', 'xl'].map(function (k) {
            return '<button class="lb-chip" data-tier="std" role="radio" aria-checked="' + (allSize() === k) + '" data-act="tsize-all" data-size="' + k + '">' + TEXT_SIZE_JA[k] + '</button>';
          }).join('') + '</div>';
        }
        var off = S.cat ? S.cat.pages.filter(function (q) { return q.grades.indexOf(S.grade) >= 0 && !isOn(q); }).length : 0;
        var ord = S.view === 'subject' && ((settings().order || {})[S.subject] || []).length;
        html += '<div class="lb-dock-row"><span class="lb-dock-tag">先生モード</span><span class="lb-dock-text">' +
          (S.view === 'subject' ? 'タイルを押すと、みせる・いまの学習・色を変えられます。⠿ をつかむと並べかえ。' : '教科を開くと、ページごとに変えられます。押しても ページは開きません。') +
          '</span><span class="lb-dock-count">かくしている ' + off + '件・いまの学習 ' + nowIds().length + '／3件</span>' +
          (off ? '<button class="lb-link" data-act="reset">ぜんぶ みせる に もどす</button>' : '') +
          (ord ? '<button class="lb-link" data-act="order-reset">もとの並びに もどす</button>' : '') + '</div>';
      }
    }
    return html + '</div>';
  }
  /**
   * スイッチ（2値の切り替え。ui-layout：押した瞬間に反映）。つまみの位置と「オン／オフ」の文字で状態を示す（色だけにしない）
   */
  function sw(act, label, on) {
    return '<button class="lb-switch" data-tier="std" role="switch" aria-checked="' + !!on + '" data-act="' + act + '"><span class="lb-sw-track" aria-hidden="true"><span class="lb-sw-knob"></span></span>' +
      '<span class="lb-sw-label">' + esc(label) + '</span><span class="lb-sw-state" aria-hidden="true">' + (on ? 'オン' : 'オフ') + '</span></button>';
  }
  /**
   * 代わりに取り組む（児童の記録にする）に対応しているページ（目録の actAs: true）が1つでもある時だけ、欄を出す。
   * 対応していないページを「〇〇の記録になります」と言って開くと、実際には記録されず、気づかないまま記録が欠けるため
   */
  /**
   * 撮影用の見本（配置を相談するための画面写真に、児童の学習状態を写さない）。名前・数字は架空
   */
  var SAMPLE = {
    members: [{ lid: 'sample1', no: 1, name: '見本 あおい' }, { lid: 'sample2', no: 2, name: '見本 かいと' }, { lid: 'sample3', no: 3, name: '見本 さくら' }],
    now3: [
      { key: 's1', kind: 'drop', canDirect: true, app: '算数', skill: '見本の技能A', names: ['見本 あおい'], text: '正答率 90% → 60%・時間 1.5秒 → 2.0秒（今週 12問・前の4週と比べて）' },
      { key: 's2', kind: 'klass', app: '算数', skill: '見本の技能B', names: ['見本 かいと', '見本 さくら', '見本 ゆうま'], text: '取り組んだ 10人のうち 6人が正答率70%未満（直近2週）' },
      { key: 's3', kind: 'stall', canDirect: true, app: '算数', skill: '見本の技能C', names: ['見本 さくら'], text: '正答率 65% → 66%・時間 3.0秒 → 3.0秒（前の4週 30問 → 直近4週 28問）' }]
  };
  SAMPLE.results = [{ id: 'sr', app: '算数', skill: '見本の技能D', from: '2026-11-02', to: '2026-11-15', names: ['見本 りく'],
    text: '正答率 62% → 80%・時間 2.8秒 → 2.2秒（同じ学年のほかの児童 20人は正答率 +4ポイント）。本番の記録で、前の4週と期間中を比べた目安です' }];
  SAMPLE.directives = [{ id: 'sd', app: '算数', skill: '見本の技能E', to: '2026-11-24', show: false, names: ['見本 みお'] }];
  function members() { return S.shot ? SAMPLE.members : (S.boot.members || []); }
  function canActAs() { return !!(S.cat && S.cat.pages.some(function (p) { return p.actAs === true; })); }
  /** 先生モードでタイルに重ねる状態の印（押すものではない。タイルの大きさは変えない） */
  /**
   * 「用語確認」への近道（先生だけ・先生モードでも撮影用でもない時）。毎時間の定例を、児童の画面を通らずに1回で開く。
   * 目録で terms: true のアプリのページだけ（算数TA の教師画面の「ようご」タブ）
   */
  function termLink(p) {
    if (!p.terms || p.kind !== 'app' || S.boot.role !== 'teacher' || S.edit || S.shot || appWaiting(p)) return '';
    return '<button class="lb-term" data-tier="small" data-act="term" data-id="' + esc(p.id) + '" aria-label="用語確認：' + esc(p.title) + '">用語確認 ›</button>';
  }
  function badges(p) {
    if (!S.edit) return '';
    var b = [];
    if (!isOn(p)) b.push('<span class="lb-badge-s off">かくしている</span>');
    if (nowIds().indexOf(p.id) >= 0) b.push('<span class="lb-badge-s now">★ いまの学習</span>');
    return b.length ? '<span class="lb-badges" aria-hidden="true">' + b.join('') + '</span>' : '';
  }
  /**
   * 今週の3件（先生だけ）。いまの学習より上に置く：先生がこの画面で最初にすることは「次に手を打つ相手を知る」だから。
   * 種類は記号と語で示す（色だけで伝えない）。押すと判断の記録が残り、その項目は消える
   */
  /**
   * 今週の3件（先生だけ）。いまの学習より上に置く：先生がこの画面で最初にすることは「次に手を打つ相手を知る」だから。
   * 種類は記号と語で示す（色だけで伝えない）。押すと判断の記録が残り、その項目は消える。
   * 指示を受け取れるアプリの項目には「手を打つ」：期間（1週間／2週間）と、児童に「★ おすすめ」を見せるかを選んで指示する。
   * 期間が終わった指示の結果も、ここに並べる（同じ「次に目を向けるもの」なので）
   */
  function now3View() {
    if (S.boot.role !== 'teacher') return '';
    var list = S.shot ? SAMPLE.now3.map(function (a) { var o = {}; for (var k in a) o[k] = a[k]; o.label = kindLabel(a.kind); return o; }) : (S.boot.now3 || []);
    var res = S.shot ? SAMPLE.results : (S.boot.results || []);
    var html = '<h2 class="lb-h">今週の3件</h2>';
    if (!list.length && !res.length) return html + '<div class="lb-nownone">今週は ありません（毎晩、記録から計算します）</div>' + directivesView();
    return html + '<div class="lb-alerts">' + res.map(resultCard).join('') + list.map(function (a) {
      return '<div class="lb-alert" data-kind="' + esc(a.kind) + '"><div class="lb-alert-head"><span class="lb-alert-kind">' + esc(a.label) + '</span>' +
        '<span class="lb-alert-skill">' + esc(a.app) + '・' + esc(a.skill) + '</span></div>' +
        '<div class="lb-alert-who">' + a.names.map(esc).join('、') + '</div><div class="lb-alert-text">' + esc(a.text) + '</div>' +
        (S.dirKey === a.key ? directForm(a) :
          (a.canDirect ? '<div class="lb-alert-direct"><button class="lb-dbtn" data-act="direct-open" data-key="' + esc(a.key) + '">手を打つ（練習に多めに出す）</button></div>' : '') +
          '<div class="lb-alert-acts"><button class="lb-abtn" data-tier="main" data-act="decide" data-how="changed" data-key="' + esc(a.key) + '">判断が変わった</button>' +
          '<button class="lb-abtn sub" data-tier="small" data-act="decide" data-how="seen" data-key="' + esc(a.key) + '">見た</button></div>') + '</div>';
    }).join('') + '</div>' + directivesView();
  }
  /** 手を打つ：期間と「おすすめを見せる」を選んで指示する（カードの中で開く） */
  function directForm(a) {
    var seg = [7, 14].map(function (d) {
      return '<button class="lb-seg" role="radio" data-act="direct-days" data-days="' + d + '" aria-checked="' + (S.dirDays === d) + '">' + (d === 7 ? '1週間' : '2週間') + '</button>';
    }).join('');
    return '<div class="lb-dform"><p class="lb-dnote">練習の「ぜんぶ」で、この技能の問題を半分まぜます（本番の出題は変えません）。期間が終わったら、本番の記録で結果を出します。</p>' +
      '<div class="lb-drow lb-segs" role="radiogroup" aria-label="期間">' + seg + '</div>' +
      '<div class="lb-drow">' + sw('direct-show', '★ おすすめを見せる', S.dirShow) +
      '<span class="lb-dhint">' + (S.dirShow ? '児童の練習の画面に「★ おすすめ」が出ます' : '児童には見えません（出題だけ変わります）') + '</span></div>' +
      '<div class="lb-alert-acts"><button class="lb-abtn" data-tier="main" data-act="direct" data-key="' + esc(a.key) + '">指示する</button>' +
      '<button class="lb-abtn sub" data-tier="small" data-act="direct-cancel">やめる</button></div></div>';
  }
  /** 指示の結果のカード */
  function resultCard(r) {
    return '<div class="lb-alert" data-kind="result"><div class="lb-alert-head"><span class="lb-alert-kind">◆ 指示の結果</span>' +
      '<span class="lb-alert-skill">' + esc(r.app) + '・' + esc(r.skill) + '（' + esc(r.from.slice(5)) + '〜' + esc(r.to.slice(5)) + '）</span></div>' +
      '<div class="lb-alert-who">' + r.names.map(esc).join('、') + '</div><div class="lb-alert-text">' + esc(r.text) + '</div>' +
      '<div class="lb-alert-acts"><button class="lb-abtn" data-tier="main" data-act="result" data-again="14" data-id="' + esc(r.id) + '">2週間 続ける</button>' +
      '<button class="lb-abtn sub" data-tier="small" data-act="result" data-again="" data-id="' + esc(r.id) + '">見た</button></div></div>';
  }
  /** いま効いている指示（やめられる） */
  function directivesView() {
    var list = S.shot ? SAMPLE.directives : (S.boot.directives || []);
    if (!list.length) return '';
    return '<h3 class="lb-h">手を打っている（' + list.length + '件）</h3><ul class="lb-dlist">' + list.map(function (d) {
      return '<li><span class="lb-dwho">' + d.names.map(esc).join('、') + '</span><span class="lb-dwhat">' + esc(d.app) + '・' + esc(d.skill) + '　' +
        esc(d.to.slice(5)) + ' まで' + (d.show ? '・★おすすめを見せている' : '') + '</span>' +
        '<button class="lb-link" data-act="direct-end" data-id="' + esc(d.id) + '">やめる</button></li>';
    }).join('') + '</ul>';
  }
  /**
   * 転入・転出（先生モードの時だけ。ふだんは閉じておく：年に数回の操作）。転出した児童は、翌日から一覧に出ず、記録もしない。
   * 名簿の行と記録は残るので、日付を取り消せば戻る
   */
  function movesView() {
    if (S.boot.role !== 'teacher' || !S.edit || S.shot || !S.boot.classKey) return '';
    var list = S.boot.moves || [], md = function (d) { return Number(d.slice(5, 7)) + '月' + Number(d.slice(8)) + '日'; };
    var html = '<section class="lb-fb"><h2 class="lb-h">転入・転出</h2>';
    if (!S.mv) return html + '<button class="lb-link" data-act="mv">転入・転出を入れる' + (list.length ? '（いま ' + list.length + '人）' : '') + '</button></section>';
    var out = {}, d0 = S.boot.today || '';
    list.forEach(function (r) { if (r.out) out[r.lid] = true; });
    html += '<div class="lb-mvrow"><label>転出する児童<select id="lb-mvkid"><option value="">えらぶ</option>' + (S.boot.members || []).filter(function (r) { return !out[r.lid]; }).map(function (r) {
        return '<option value="' + esc(r.lid) + '">' + r.no + '番 ' + esc(r.name) + '</option>'; }).join('') + '</select></label>' +
      '<label>最後に登校する日<input type="date" id="lb-mvout" value="' + esc(d0) + '"></label><button class="lb-abtn" data-act="mv-out">転出にする</button></div>' +
      '<div class="lb-mvrow"><label>番号<input id="lb-mvno" class="lb-mvno" inputmode="numeric" maxlength="2"></label><label>姓<input id="lb-mvsei" maxlength="20"></label><label>名<input id="lb-mvmei" maxlength="20"></label>' +
      '<label>メール（後でもよい）<input id="lb-mvmail" class="lb-mvmail"></label><label>最初に登校した日<input type="date" id="lb-mvin" value="' + esc(d0) + '"></label><button class="lb-abtn" data-act="mv-in">転入を足す</button></div>';
    if (list.length) html += '<ul class="lb-dlist">' + list.map(function (r) {
      var row = function (k, t) { return '<li><span class="lb-dwho">' + r.no + '番 ' + esc(r.name) + '</span><span class="lb-dwhat">' + t + '</span><button class="lb-link" data-act="mv-undo" data-id="' + esc(r.lid) + '" data-kind="' + k + '">日付を取り消す</button></li>'; };
      return (r.out ? row('out', '最後に登校する日 ' + md(r.out) + (r.here ? '' : '（転出）')) : '') + (r['in'] ? row('in', '最初に登校した日 ' + md(r['in'])) : '');
    }).join('') + '</ul>';
    return html + '<p class="lb-fbnote">転出した児童は、翌日から一覧に出ず、開いても おためしになります。記録は消えません。校務盤から名簿を配った時も、ここに入ります。</p><button class="lb-link" data-act="mv">閉じる</button></section>';
  }
  function saveMoves(args, msg) {
    if (S.busy) return;
    S.busy = true;
    P.call.apply(null, args).then(function (r) { S.busy = false; S.boot.moves = r.moves; S.boot.members = r.members; if (S.as && !r.members.some(function (m) { return m.lid === S.as.lid; })) S.as = null; render(); toast(msg); })
      .catch(function (e) { S.busy = false; toast('保存できませんでした：' + (e && e.message || e)); });
  }
  /**
   * 学習BASE への気づき（先生）。先生モードの時だけ、ホームの一番下に出す：毎日使う物の邪魔をせず、
   * 先生の画面を教室で映した時にも児童の目に入らない。所有者の道具（閾値・書き出し・漢字の森の名簿）も同じ欄にあるので一緒に隠れる
   */
  function feedbackView() {
    if (S.boot.role !== 'teacher' || !S.edit) return '';
    return '<section class="lb-fb"><h2 class="lb-h">学習BASE への気づき</h2>' +
      '<p class="lb-fbnote">使いにくい所・分かりにくい所・ほしい機能を短く。学習BASE を直すのに使います。児童の学習のようすは書かないでください（名前が入っていたら記号に置き換えて書き出します）。</p>' +
      '<textarea id="lb-fbtext" rows="3" maxlength="1000" aria-label="学習BASE への気づき" placeholder="例：1年の算数の画面で、九九を探そうとして、どこを押せばよいか迷っていた（2人）">' + esc(S.fb) + '</textarea>' +
      '<div class="lb-fbacts"><button class="lb-abtn" data-act="fb">気づきを送る</button></div>' +
      (S.boot.owner && !S.shot ? '<div class="lb-fbowner">所有者だけ：<button class="lb-link" data-act="tune">閾値を見直す（学校の中だけ）</button>' +
        '<button class="lb-link" data-act="export">失敗と速さを見る・書き出す</button>' +
        (((S.boot.apps || {}).kanzi) ? '<button class="lb-link" data-act="kroster">漢字の森の名簿</button>' : '') + '</div>' + krosterView() : '') + '</section>';
  }
  /**
   * 漢字の森の名簿を学習BASE に切り替える（所有者だけ）。照らし合わせて、食い違いが0件の時だけ切り替えられる。元にも戻せる
   */
  function krosterView() {
    var k = S.kr;
    if (!k) return '';
    var html = '<div class="lb-export" aria-label="漢字の森の名簿"><div class="lb-exphead"><h2 class="lb-h">漢字の森の名簿</h2><button class="lb-link" data-act="kroster-close">閉じる</button></div>';
    if (k.busy) return html + '<p>照らし合わせています…</p></div>';
    if (k.error) return html + '<p class="lb-expng">' + esc(k.error) + '</p></div>';
    var row = function (x) { return esc(x.klass + ' ' + (x.no || '') + '番 ' + (x.name || '')) + (x.base ? ' → 学習BASE では ' + esc(x.base) : ''); };
    html += '<p>いま使っている名簿：<strong>' + (k.using === 'base' ? '学習BASE の名簿と担当' : '漢字の森のシート（名簿・教師）') + '</strong></p>';
    if (k.using !== 'base') {
      html += '<ul class="lb-expnotes">' +
        '<li>漢字の森だけにいる児童：' + k.kanziOnly.length + '人' + (k.kanziOnly.length ? '（' + k.kanziOnly.slice(0, 20).map(row).join('、') + '）→ 学習BASE の名簿に足す' : '') + '</li>' +
        '<li>学級が違う児童：' + k.classMoved.length + '人' + (k.classMoved.length ? '（' + k.classMoved.slice(0, 20).map(row).join('、') + '）→ どちらかを直す' : '') + '</li>' +
        '<li>学習BASE の名簿に無い学級の設定：' + k.orphanSettings.length + '件' + (k.orphanSettings.length ? '（' + k.orphanSettings.slice(0, 20).map(esc).join('、') + '）→ 学級の書き方を揃えるか、漢字の森の「設定」シートから消す' : '') + '</li></ul>';
      html += k.ok ? '<p>食い違いはありません。切り替えると、漢字の森は学習BASE の名簿と担当を使います（教師ドメインの先生は全学級・作文も）。</p>' +
        '<div class="lb-fbacts"><button class="lb-abtn" data-act="kroster-use">切り替える</button></div>'
        : '<p class="lb-expng">食い違いを直してから、もう一度照らし合わせてください。</p><div class="lb-fbacts"><button class="lb-abtn" data-act="kroster">照らし合わせ直す</button></div>';
    } else html += '<div class="lb-fbacts"><button class="lb-abtn sub lb-wide" data-act="kroster-back">漢字の森のシートに戻す</button></div>';
    return html + '</div>';
  }
  /** 改善用の書き出しの結果。機械の確かめで止めた時は、文を出さずに理由だけ */
  function exportView() {
    var x = S.exp;
    if (!x) return '';
    var html = '<section class="lb-export" aria-label="失敗と速さ"><div class="lb-exphead"><h2 class="lb-h">失敗と速さ</h2><button class="lb-link" data-act="export-close">閉じる</button></div>';
    if (x.busy) return html + '<p>作っています…</p></section>';
    if (!x.ok) return html + '<p class="lb-expng">書き出しを止めました：' + esc((x.problems || []).join('／') || x.error || '') + '</p></section>';
    html += '<p class="lb-fbnote">観察では見えないもの（失敗・実機の速さ・始めるまで）と気づきです。児童の学習状態は入れていません。名前・メール・学習者ID が無いことを機械で確かめました。「目で確かめる」がある時は、読んでから使ってください。改善の相談は、これに「どの画面で・何をしようとして・何が起きたか」の観察を添えると確かです。</p>';
    if ((x.notes || []).length) html += '<ul class="lb-expnotes">' + x.notes.map(function (n) { return '<li>目で確かめる：' + esc(n) + '</li>'; }).join('') + '</ul>';
    return html + '<textarea id="lb-exptext" rows="12" readonly aria-label="書き出した文">' + esc(x.text) + '</textarea>' +
      '<div class="lb-fbacts"><button class="lb-abtn" data-act="export-copy">コピーする</button></div></section>';
  }
  /* ---------- 閾値を見直す（所有者だけ・学校の中だけ） ---------- */
  /** 今週の3件の種類の名前（サーバーの Alerts.gs の1か所から、先生の起動の情報で届く） */
  function kindName(k) { return k === 'all' ? '全体' : (((S.boot.kinds || {}).names || {})[k] || k); }
  function kindLabel(k) { return (((S.boot.kinds || {}).labels || {})[k] || kindName(k)); }
  function shown(v, sc) { return Math.round(v * (sc || 1) * 1000) / 1000; }
  function table(head, rows) {
    return '<div class="lb-tablewrap"><table class="lb-table"><thead><tr>' + head.map(function (h) { return '<th>' + esc(h) + '</th>'; }).join('') + '</tr></thead><tbody>' +
      rows.map(function (r) { return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>'; }).join('') + '</tbody></table></div>';
  }
  function countsLine(c) { return ['drop', 'klass', 'stall'].map(function (k) { return kindName(k) + ' ' + c[k]; }).join('・') + '（候補のある学級 ' + c.classes + '）'; }
  function tuningView() {
    var T = S.tune, html = '<div class="lb-tune"><div class="lb-shead"><button class="lb-back" data-act="back">← もどる</button><h2>閾値を見直す</h2></div>' +
      '<p class="lb-fbnote">この画面の数は児童の学習状態です。学校の外（改善用の書き出し・Claude）には出しません。値を変えて「この値で数える」で件数を見てから保存してください。保存した値は今夜の計算から効きます。</p>';
    if (!T || T.busy) return html + '<div class="lb-msg">数えています…</div></div>';
    if (T.error) return html + '<p class="lb-expng">' + esc(T.error) + '</p></div>';
    html += '<p class="lb-tcount"><strong>今週の候補</strong>（学級ごとの' + shown(T.spec.filter(function (x) { return x.path === 'max'; })[0].value) + '件に切る前・判断済みも含む）：' + esc(countsLine(T.counts)) + '</p>';
    if (T.tried) html += '<p class="lb-tcount lb-tried"><strong>入れた値なら</strong>：' + esc(countsLine(T.tried)) + '</p>';
    var groups = ['drop', 'klass', 'stall', 'all'];
    html += '<div class="lb-rules">' + groups.map(function (g) {
      return '<fieldset class="lb-rgroup"><legend>' + esc(kindName(g)) + '</legend>' + T.spec.filter(function (x) { return x.kind === g; }).map(function (x) {
        return '<label class="lb-rule"><span class="lb-rlabel">' + esc(x.label) + '</span><span class="lb-rinput"><input type="number" inputmode="decimal" step="any" data-path="' + esc(x.path) +
          '" data-scale="' + x.scale + '" value="' + draftShown(T, x) + '" min="' + shown(x.min, x.scale) + '" max="' + shown(x.max, x.scale) + '"><span class="lb-runit">' + esc(x.unit) + '</span></span>' +
          '<span class="lb-rdef">初期値 ' + shown(x.def, x.scale) + (x.changed ? '・<strong>変えている</strong>' : '') + '</span></label>';
      }).join('') + '</fieldset>';
    }).join('') + '</div>';
    html += '<div class="lb-fbacts"><button class="lb-abtn lb-wide" data-act="rule-try">この値で数える</button><button class="lb-abtn sub lb-wide" data-act="rule-save">保存する</button>' +
      '<button class="lb-abtn sub lb-wide" data-act="rule-save-now">保存して今すぐ計算し直す</button></div>' +
      '<div class="lb-fbowner"><button class="lb-link" data-act="rule-reset">すべて初期値にもどす</button></div>';
    html += '<h3 class="lb-h">1つずつ変えたら（今週の候補の数）</h3>' + table(['項目', 'いま', '試す値', kindName('drop'), kindName('klass'), kindName('stall'), '候補のある学級'],
      T.sens.map(function (r) { return [r.label, shown(r.now, r.scale) + r.unit, shown(r.value, r.scale) + r.unit, r.drop, r.klass, r.stall, r.classes]; }));
    var D = T.dist.hist;
    html += '<h3 class="lb-h">規則が見ている値の散らばり（児童の数・5人未満は伏せる）</h3><div class="lb-dists">' +
      [[kindName('drop') + '：正答率の下がり幅（ポイント）', D.dropAcc], [kindName('drop') + '：時間の伸び', D.dropTime], [kindName('stall') + '：正答率の伸び（ポイント）', D.stallAcc],
        [kindName('stall') + '：時間の比', D.stallTime], [kindName('klass') + '：低い児童の割合（学級×技能のまとまりの数）', D.klassShare]].map(function (d) {
        return '<div><h4>' + esc(d[0]) + '</h4>' + table(['区間', '数'], d[1]) + '</div>';
      }).join('') + '</div>';
    html += '<h3 class="lb-h">画面に出した今週の3件と先生の反応（直近8週）</h3>' + (T.perf.length ? table(['週', '種類', '出た', '判断が変わった', '見た', '押されていない'],
      T.perf.map(function (r) { return [r.week, kindName(r.kind), r.fired, r.changed, r.seen, r.open]; })) : '<p class="lb-nownone">まだ記録がありません</p>');
    return html + '</div>';
  }
  /** 入れかけの値（「この値で数える」で描き直しても消さない）。無ければ保存してある値 */
  function draftShown(T, x) {
    var d = T.draft && Object.prototype.hasOwnProperty.call(T.draft, x.path) ? T.draft[x.path] : x.value;
    return d === '' ? '' : shown(d, x.scale);
  }
  /** 画面の入力 → { 項目: 元の値 }（空は ''＝初期値にもどす） */
  function ruleValues() {
    var o = {};
    Array.prototype.forEach.call(root.querySelectorAll('.lb-rule input'), function (el) {
      var v = el.value.trim(), sc = Number(el.getAttribute('data-scale')) || 1;
      o[el.getAttribute('data-path')] = v === '' ? '' : Math.round(Number(v) / sc * 100000) / 100000;
    });
    return o;
  }
  function loadTuning() {
    S.tune = { busy: true }; render();
    P.call('homeTuning').then(function (t) { S.tune = t; render(); }).catch(function (e) { S.tune = { error: '開けませんでした：' + (e && e.message || e) }; render(); });
  }

  function homeView() {
    var h = home(), html = exportView() + now3View();
    html += '<h2 class="lb-h">' + (S.grade <= 2 ? 'いまの がくしゅう' : 'いまの学習') + '</h2>';
    if (h.now.length) {
      html += '<div class="lb-now">' + h.now.map(function (p) {
        var s = subjectInfo(p.subject);
        // カード全体が1つのボタン（どこを押しても開く）。地は白→その教科の淡い色
        var sc = sceneOf(p, p.scene);
        return '<button class="lb-nowcard" data-act="open" data-id="' + esc(p.id) + '" data-scene="' + esc(p.scene || '') + '" data-subject="' + esc(p.subject) + '"><span class="lb-badge">' + icon(p.subject) + '</span>' +
          '<span><span class="lb-sub">' + subjectName(s) + '</span><br>' + pageTitle(p) + (sc ? '<br><span class="lb-sub">' + esc(sc.label) + '</span>' : '') + '</span></button>';
      }).join('') + '</div>';
    } else html += '<div class="lb-nownone">' + (S.boot.role === 'teacher' ? '先生モードで ★ を押すと、ここに出ます（3件まで）' : 'きょうは ありません') + '</div>';
    html += '<h2 class="lb-h">' + (S.grade <= 2 ? 'きょうか' : '教科') + '</h2>';
    var subs = h.subjects;
    if (S.edit) {   // 先生モードでは、かくしたページしかない教科も出す（戻せるように）
      var all = LbPagesView.home(S.cat, S.grade, { publish: allOn(), now: [] }, S.boot.today).subjects;
      subs = all.map(function (s) { var v = h.subjects.filter(function (x) { return x.id === s.id; })[0]; return v || { id: s.id, label: s.label, ruby: s.ruby, low: s.low, count: 0, hidden: true }; });
    }
    html += '<div class="lb-subjects">' + subs.map(function (s) {
      // ページが1つだけの教科は、タイルがそのページを直接開く（教科名の下に題と ▶）。先生モードでは切り替えのため教科の画面へ
      if (s.only && !S.edit) {
        return '<button class="lb-tile is-direct" data-act="open" data-subject="' + esc(s.id) + '" data-id="' + esc(s.only.id) + '">' + icon(s.id) +
          '<span class="lb-name">' + subjectName(s) + '</span><span class="lb-direct">▶ ' + directTitle(s.only) + '</span></button>';
      }
      return '<button class="lb-tile' + (s.hidden ? ' is-off' : '') + '" data-act="subject" data-subject="' + esc(s.id) + '" data-id="' + esc(s.id) + '">' + icon(s.id) +
        '<span class="lb-name">' + subjectName(s) + '</span><span class="lb-count">' + s.count + (S.grade <= 2 ? ' こ' : '件') + '</span></button>';
    }).join('') + '</div>';
    // 提出の面（web/submit.js）を開く。場所は初めから取っておき、後から割り込ませない
    // 先生が「代わりに取り組む」で児童を選んでいる間も、児童と同じ条件・同じ場所に出す（開くのは見るだけの面）
    if (S.boot.role === 'child' ? S.boot.submit : S.as && !S.shot && S.boot.submitKid) html += '<button class="lb-submit" data-act="submit">' + (S.grade <= 2 ? 'ていしゅつぶつを 見る' : '<span class="lb-rb"><ruby>提出物<rt>ていしゅつぶつ</rt></ruby></span>を 見る') + '</button>';
    return html + movesView() + feedbackView();
  }
  function allOn() { var o = {}; (S.cat.pages || []).forEach(function (p) { o[p.id] = true; }); return o; }
  /**
   * 教科の中。算数TA のハブの児童用ページ（apps/hub/links.html）と同じ作り：紙の地に、色の大きなタイル（高さ固定）、
   * 題は明朝で2行まで（収まらなければ字を縮める）、右端に補足（ハブの links の subtitle）。
   */
  function subjectView() {
    var s = subjectInfo(S.subject);
    var units = S.edit ? LbPagesView.home(S.cat, S.grade, { publish: allOn(), now: [] }, S.boot.today).bySubject[S.subject] : home().bySubject[S.subject];
    var html = '<div class="lb-paper"><div class="lb-shead" data-subject="' + esc(S.subject) + '"><button class="lb-back" data-act="back">← もどる</button>' +
      icon(S.subject) + '<h2 class="lb-mincho">' + subjectName(s) + '</h2></div>';
    var pages = [], ord = (settings().order || {})[S.subject] || [];
    (units || []).forEach(function (u) { pages = pages.concat(u.pages); });
    pages = LbPagesView.sortByOrder(pages, ord);                    // 先生が並べた順（学級ごと）。無ければ目録の順
    if (!pages.length) return html + '<div class="lb-msg">いまは ありません</div></div>';
    html += linkPanel(pages);
    var rows = settings().rows || {};
    html += '<div class="lb-hgrid" data-subject="' + esc(S.subject) + '">' + pages.map(function (p, i) {
      var c = tileColor(p), pk = pickOf(p), picked = !!pk && pk !== 'none', h = hubLink(p), sub = (h && h.subtitle) || '', title = S.grade <= 2 && p.ruby ? p.ruby : p.title;
      var st = textStyle(p), tHtml = brTitle(title, title === p.title ? st.br : []);   // 改行の位置は題（漢字）の文字数で決める。ふりがなで出す学年には使わない
      var sel = S.edit && S.sel === p.id;
      return (i && rows[p.id] ? '<div class="lb-rowbr" aria-hidden="true">' + (S.edit ? '<span>改行</span>' : '') + '</div>' : '') +   // 先生が決めた改行：ここから次の行
        '<div class="lb-cell' + (sel ? ' is-sel' : '') + '" data-id="' + esc(p.id) + '"><button class="lb-htile' + (isOn(p) ? '' : ' is-off') + (pk === 'none' ? ' is-plain' : '') + '" data-tier="main" data-act="open" data-id="' + esc(p.id) + '"' +
        (S.edit ? ' aria-pressed="' + sel + '"' : '') + (picked ? ' style="--pick:' + c[0] + '"' : '') + '>' +   // 地は教科の淡い色。先生が色を選んだページだけ左端に帯
        '<span class="t' + (sizeOf(p) !== 'm' ? ' sz-' + sizeOf(p) : '') + (tHtml.indexOf('<br>') >= 0 ? ' has-br' : '') + '">' + tHtml + '</span>' + (sub ? '<span class="s">' + esc(sub) + '</span>' : '') +
        '</button>' + termLink(p) + (S.edit ? '<button class="lb-drag" data-tier="small" data-drag="' + esc(p.id) + '" aria-label="並べかえ：' + esc(title) + '（つかんで動かす・矢印キーでも動く）">' + GRIP + '</button>' : '') + badges(p) + '</div>';
    }).join('') + '</div></div>';
    return html;
  }
  /**
   * 開く先（別の GAS のページ：漢字の森・といボードなど）の URL を入れる（先生モード・所有者だけ）。
   * URL は学習BASE のデータの pages シートに入る（公開の目録には書かない）。URL がまだ無いページは児童には出さない
   */
  function linkPanel(pages) {
    var links = pages.filter(function (p) { return p.kind === 'link' || appWaiting(p); });
    if (!S.edit || !S.boot.owner || !links.length) return '';
    return '<div class="lb-linkpanel"><h3 class="lb-h">開く先（所有者だけ）</h3>' + links.map(function (p) {
      var h = hubLink(p), has = !!(h && h.url);
      if (S.linkEdit === p.id) {
        return '<div class="lb-linkrow"><label class="lb-linklabel">「' + esc(p.title) + '」の URL（Apps Script のウェブアプリの URL。…/exec で終わる）' +
          '<input id="lb-linkurl" type="url" inputmode="url" value="' + esc(has ? h.url : '') + '" placeholder="https://script.google.com/…/exec"></label>' +
          '<div class="lb-fbacts"><button class="lb-abtn" data-tier="main" data-act="link-save" data-id="' + esc(p.id) + '">保存する</button>' +
          '<button class="lb-abtn sub" data-tier="small" data-act="link-cancel">やめる</button></div></div>';
      }
      return '<div class="lb-linkrow"><span class="lb-linkname">' + esc(p.title) + '</span><span class="lb-linkstate">' + (has ? '設定ずみ' : 'まだ（児童には出ていません）') + '</span>' +
        '<button class="lb-link" data-act="link-edit" data-id="' + esc(p.id) + '">' + (has ? 'URL を変える' : 'URL を入れる') + '</button></div>';
    }).join('') + '</div>';
  }
  var GRIP = '<svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><g fill="currentColor"><circle cx="9" cy="6" r="1.8"/><circle cx="15" cy="6" r="1.8"/><circle cx="9" cy="12" r="1.8"/><circle cx="15" cy="12" r="1.8"/><circle cx="9" cy="18" r="1.8"/><circle cx="15" cy="18" r="1.8"/></g></svg>';
  /** 題を2行に収める（ハブと同じ段の大きさを上から試す。実際の描画の高さで判定する） */
  var STEPS = [2.35, 2.0, 1.7, 1.45, 1.25, 1.1];
  function fitTiles() {
    var list = root.querySelectorAll('.lb-htile .t');
    for (var i = 0; i < list.length; i++) {
      var el = list[i], tile = el.parentNode, cs = getComputedStyle(tile);
      if (/\bsz-/.test(el.className)) { el.style.fontSize = ''; el.style.letterSpacing = ''; continue; }   // 先生が大きさを選んだ題は、その大きさのまま
      var avail = tile.clientHeight - parseFloat(cs.paddingTop) - parseFloat(cs.paddingBottom);
      for (var k = 0; k < STEPS.length; k++) {
        el.style.fontSize = STEPS[k] + 'rem';
        el.style.letterSpacing = STEPS[k] >= 1.7 ? '.07em' : '.03em';
        if (el.scrollHeight <= el.clientHeight + 1 && el.offsetHeight <= avail + 1) break;
      }
    }
  }
  /** 明朝は題に使う字だけを読む（日本語の明朝は全体だと数MB。LTE 機で遅れる。ハブと同じ） */
  var minchoLoaded = {};
  function loadMincho(text) {
    var u = Array.from(new Set(String(text).replace(/\s/g, '').split(''))).filter(function (ch) { return !minchoLoaded[ch]; });
    if (!u.length) return;
    u.forEach(function (ch) { minchoLoaded[ch] = true; });
    var l = document.createElement('link'); l.rel = 'stylesheet';
    l.href = 'https://fonts.googleapis.com/css2?family=Zen+Old+Mincho:wght@900&display=swap&text=' + encodeURIComponent(u.join(''));
    document.head.appendChild(l);
  }

  /* ---------- 操作 ---------- */
  /** アプリのページだが、学習BASE の中でまだ準備ができていない（その間は、目録の linkId の開く先を開く） */
  function appWaiting(p) { return p.kind === 'app' && ((S.boot && S.boot.apps) || {})[p.app] === false; }
  function pageById(id) { return S.cat.pages.filter(function (p) { return p.id === id; })[0]; }
  function sceneOf(p, id) { return id && Array.isArray(p.scenes) ? p.scenes.filter(function (c) { return c.id === id; })[0] || null : null; }
  function urlFor(p, sceneId) {
    if (p.kind === 'link' || appWaiting(p)) { var h = hubLink(p); return h && h.url ? h.url : ''; }
    var q = [];
    if (p.kind === 'app') { q.push('app=' + encodeURIComponent(p.app)); var prm = {}, sc = sceneOf(p, sceneId), k; for (k in (p.params || {})) prm[k] = p.params[k]; if (sc) for (k in sc.params) prm[k] = sc.params[k]; // 場面（いまの学習で先生が選んだ開き方）はページの params に重ねる
      for (k in prm) q.push(encodeURIComponent(k) + '=' + encodeURIComponent(prm[k])); }
    else q.push('doc=' + encodeURIComponent(p.id));   // page= はアプリが使う（算数TA の教師画面）
    if (S.as) q.push('as=' + encodeURIComponent(S.as.lid));
    return P.baseUrl + (P.baseUrl.indexOf('?') >= 0 ? '&' : '?') + q.join('&');
  }
  function toast(msg) {
    var t = document.createElement('div'); t.className = 'lb-toast'; t.setAttribute('role', 'status'); t.textContent = msg;
    document.body.appendChild(t); setTimeout(function () { t.remove(); }, 1800);
  }
  function save(fn, args, msg) {
    return P.call.apply(null, [fn].concat(args)).then(function (st) { S.boot.settings = st; render(); toast(msg); })
      .catch(function (e) { toast('保存できませんでした：' + (e && e.message || e)); });
  }

  /* ---------- ブラウザの「戻る」（端末の戻る操作も同じ）：教科・閾値の画面からは、学習BASE の外ではなくホームへ戻す ----------
   * 画面を開く時に履歴を1段だけ積む。「← もどる」も履歴を戻して同じ道を通す（履歴が余ると、次の「戻る」が空振りする）。
   * 本番は GAS の枠（iframe）の中だが、枠の中で積んだ履歴もブラウザの「戻る」の対象になる。URL は変えない。
   * 履歴が使えない時は、今までどおり「← もどる」だけでホームへ戻る。 */
  function histView() { try { return (history.state && history.state.lbView) || ''; } catch (e) { return ''; } }
  var leaving = false;                                               // 「← もどる」で履歴を戻している途中（知らせが届くまでの一瞬）
  function histPush(view, id) {
    if (leaving) return;                                             // 知らせが届いた時に積む（popstate の中）
    try { history[histView() ? 'replaceState' : 'pushState']({ lbView: view, id: id || '' }, ''); } catch (e) {}
  }
  function histBack() {
    goHome();                                                        // 画面は待たずに切り替え、履歴は後から合わせる
    if (histView() && !leaving) { leaving = true; history.back(); }
  }
  function goHome() {
    if (S.view === 'home') return;
    S.sel = ''; S.palette = false; S.typo = false;
    if (S.view === 'subject' && !S.opened && !S.edit) store('lb-dead', (Number(store('lb-dead')) || 0) + 1);   // 行き止まり：教科に入って何も開かずに戻った
    S.view = 'home'; render();
  }
  window.addEventListener('popstate', function (e) {
    var st = e.state || {};
    if (leaving) { leaving = false; if (S.view !== 'home') histPush(S.view, S.subject); return; }   // もう次の画面を開いていたら、その分を積む
    if (st.lbView === 'subject' && st.id) {                          // 「進む」で教科へ
      S.view = 'subject'; S.subject = st.id; S.opened = false; S.sel = ''; S.palette = false; S.typo = false; render(); return;
    }
    if (st.lbView === 'tuning' && S.boot && S.boot.owner) { S.view = 'tuning'; S.exp = null; loadTuning(); return; }
    goHome();
  });
  if (histView()) { try { history.replaceState(null, ''); } catch (e) {} }   // 読み直した時はホームから始まるので、前の印を消す

  root.addEventListener('click', function (ev) {
    var b = ev.target.closest('[data-act]');
    if (!b) return;
    var act = b.getAttribute('data-act'), id = b.getAttribute('data-id');
    if (act === 'submit') { window.LB_SUBMIT_WANT = S.as ? { classKey: S.boot.classKey, lid: S.as.lid, name: S.as.name } : 1; window.dispatchEvent(new Event('lb-submit-open')); return; }   // 部品がまだ来ていなければ、来た時に開く
    if (act === 'subject') { S.view = 'subject'; S.subject = id; S.opened = false; S.sel = ''; S.palette = false; S.typo = false; histPush('subject', id); render(); window.scrollTo(0, 0); return; }
    if (act === 'back') { histBack(); return; }
    if (act === 'edit') { S.edit = !S.edit; S.sel = ''; S.palette = false; S.typo = false; render(); return; }
    if (act === 'sel-close') { S.sel = ''; S.palette = false; S.typo = false; render(); return; }
    if (act === 'sel-color') { S.palette = !S.palette; S.typo = false; render(); return; }
    if (act === 'sel-typo') { S.typo = !S.typo; S.palette = false; render(); return; }
    if (act === 'tsize-all') {
      var stA = settings(), sz = b.getAttribute('data-size');
      stA.styles = stA.styles || {}; if (sz === 's') delete stA.styles['*']; else stA.styles['*'] = { size: sz, br: [] };
      render();
      save('homeSetStyle', [S.boot.classKey, '*', sz === 's' ? '' : sz, []], '単元の文字を「' + TEXT_SIZE_JA[sz] + '」にしました（単元ごとに決めたものはそのまま）');
      return;
    }
    if (act === 'tsize' || act === 'tbr' || act === 'treset') {         // 単元ボタンの文字：押すたびに画面に返して保存
      var pidT = S.sel, stT = settings(), cur = textStyle(pageById(pidT)), size = cur.size, br = cur.br.slice();
      if (act === 'tsize') size = b.getAttribute('data-size') || '';
      if (act === 'tbr') { var at = Number(b.getAttribute('data-at')), k = br.indexOf(at); if (k >= 0) br.splice(k, 1); else if (br.length < 3) br.push(at); else { toast('改行は3か所までです'); return; } br.sort(function (x, y) { return x - y; }); }
      if (act === 'treset') { size = ''; br = []; }
      stT.styles = stT.styles || {}; if (size || br.length) stT.styles[pidT] = { size: size, br: br }; else delete stT.styles[pidT];
      render();
      save('homeSetStyle', [S.boot.classKey, pidT, size, br], act === 'treset' ? '文字を もとに もどしました' : '文字を 変えました');
      return;
    }
    if (act === 'sel-pub') { act = 'pub'; id = S.sel; }
    if (act === 'sel-now') { act = 'now'; id = S.sel; }
    if (act === 'sel-row') {                                         // ボタンの並び：このページの前で行を改める
      var stR = settings(), pidR = S.sel, onR = !(stR.rows || {})[pidR];
      stR.rows = stR.rows || {}; if (onR) stR.rows[pidR] = true; else delete stR.rows[pidR];
      render();
      save('homeSetRowBreak', [S.boot.classKey, pidR, onR], onR ? 'この前で 改行しました' : '改行を やめました');
      return;
    }
    if (act === 'color' || act === 'color-reset') {
      var col = act === 'color' ? b.getAttribute('data-color') : '', st = settings(), pid = S.sel;
      st.colors = st.colors || {}; if (col) st.colors[pid] = col; else delete st.colors[pid];
      render();                                                     // すぐ画面に返す
      save('homeSetColor', [S.boot.classKey, pid, col], col === 'none' ? 'いろなし に しました' : col ? '色を「' + (COLOR_JA[col] || col) + '」にしました' : '教科の色に もどしました');
      return;
    }
    if (act === 'order-reset') { saveOrder([]); return; }
    if (act === 'link-edit') { S.linkEdit = id; render(); var li = document.getElementById('lb-linkurl'); if (li) li.focus(); return; }
    if (act === 'link-cancel') { S.linkEdit = ''; render(); return; }
    if (act === 'link-save') {
      var pgl = pageById(id), url = (document.getElementById('lb-linkurl') || {}).value || '';
      P.call('homeSetLink', pgl.linkId, url.trim(), pgl.title).then(function (links) {
        S.boot.links = links; S.linkEdit = ''; render(); toast(url.trim() ? '開く先を保存しました' : '開く先を消しました（児童には出なくなります）');
      }).catch(function (e) { toast('保存できませんでした：' + (e && e.message || e)); });
      return;
    }
    if (act === 'shot') { S.shot = !S.shot; S.as = null; S.exp = null; if (S.view === 'tuning') histBack(); render(); return; }
    if (act === 'kroster' || act === 'kroster-use' || act === 'kroster-back') {
      S.kr = { busy: true }; render();
      var kc = act === 'kroster' ? ['app:kanzi', 'api_lbRosterCheck', []] : ['app:kanzi', 'api_lbRosterUse', [act === 'kroster-use']];
      P.app(kc[0], kc[1], kc[2]).then(function (r) { S.kr = r; render(); if (act !== 'kroster') toast(act === 'kroster-use' ? '漢字の森を学習BASE の名簿に切り替えました' : '漢字の森のシートに戻しました'); })
        .catch(function (e) { S.kr = { error: String(e && e.message || e) }; render(); });
      return;
    }
    if (act === 'mv') { S.mv = !S.mv; render(); return; }
    if (act === 'mv-out' || act === 'mv-in' || act === 'mv-undo') {
      var val = function (k) { return ((document.getElementById('lb-mv' + k) || {}).value || '').trim(); }, ck = S.boot.classKey;
      if (act === 'mv-undo') { saveMoves(['homeSaveMove', ck, id, b.getAttribute('data-kind'), ''], '取り消しました'); return; }
      if (act === 'mv-out') { if (!val('kid')) { toast('転出する児童をえらんでください'); return; } saveMoves(['homeSaveMove', ck, val('kid'), 'out', val('out')], '転出を入れました'); return; }
      saveMoves(['homeAddLearner', ck, { no: val('no'), sei: val('sei'), mei: val('mei'), mail: val('mail'), date: val('in') }], '名簿に足しました'); return;
    }
    if (act === 'kroster-close') { S.kr = null; render(); return; }
    if (act === 'tune') { S.view = 'tuning'; histPush('tuning'); S.exp = null; window.scrollTo(0, 0); loadTuning(); return; }
    if (act === 'rule-try') {
      var vals = ruleValues();
      P.call('homeTryRules', vals).then(function (r) {
        if (r.bad && r.bad.length) { toast('使えない値があります（範囲の外）'); return; }
        S.tune.tried = r.tried; S.tune.draft = vals; render();
      }).catch(function (e) { toast('数えられませんでした：' + (e && e.message || e)); });
      return;
    }
    if (act === 'rule-save' || act === 'rule-save-now' || act === 'rule-reset') {
      var v2 = ruleValues(), now = act === 'rule-save-now';
      if (act === 'rule-reset') Object.keys(v2).forEach(function (k) { v2[k] = ''; });
      S.tune = { busy: true }; render();
      P.call('homeSaveRules', v2, now).then(function (t) { S.tune = t; render(); toast(now ? '保存して、今週の3件を計算し直しました' : act === 'rule-reset' ? '初期値にもどしました（今夜から）' : '保存しました（今夜の計算から効きます）'); })
        .catch(function (e) { toast('保存できませんでした：' + (e && e.message || e)); loadTuning(); });
      return;
    }
    if (act === 'fb') {
      var text = (document.getElementById('lb-fbtext') || {}).value || '';
      if (!text.trim()) { toast('気づきを書いてから送ってください'); return; }
      P.call('homeFeedback', S.boot.classKey || '', 'home', text).then(function () { S.fb = ''; render(); toast('気づきを送りました。ありがとうございます'); })
        .catch(function (e) { toast('送れませんでした：' + (e && e.message || e)); });
      return;
    }
    if (act === 'export') {
      S.exp = { busy: true }; render(); window.scrollTo(0, 0);
      P.call('homeExport').then(function (r) { S.exp = r; render(); })
        .catch(function (e) { S.exp = { ok: false, error: String(e && e.message || e) }; render(); });
      return;
    }
    if (act === 'export-close') { S.exp = null; render(); return; }
    if (act === 'export-copy') {
      var ta = document.getElementById('lb-exptext');
      var done = function () { toast('コピーしました'); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(ta.value).then(done, function () { ta.select(); document.execCommand('copy'); done(); });
      else { ta.select(); document.execCommand('copy'); done(); }
      return;
    }
    if (act === 'as-clear') { S.as = null; render(); return; }
    if (act === 'direct-open') { S.dirKey = b.getAttribute('data-key'); S.dirDays = 14; S.dirShow = false; render(); return; }
    if (act === 'direct-cancel') { S.dirKey = ''; render(); return; }
    if (act === 'direct-days') { S.dirDays = Number(b.getAttribute('data-days')); render(); return; }
    if (act === 'direct-show') { S.dirShow = !S.dirShow; render(); return; }
    if (act === 'direct' || act === 'direct-end' || act === 'result') {
      if (S.shot) { toast('撮影用の表示では記録しません'); return; }
      var call = act === 'direct' ? ['homeDirect', S.boot.classKey, b.getAttribute('data-key'), S.dirDays, S.dirShow]
        : act === 'direct-end' ? ['homeEndDirective', S.boot.classKey, b.getAttribute('data-id')]
        : ['homeSeeResult', S.boot.classKey, b.getAttribute('data-id'), Number(b.getAttribute('data-again')) || 0];
      var msg = act === 'direct' ? '指示しました（' + (S.dirDays === 7 ? '1週間' : '2週間') + '。練習に多めに出ます）' : act === 'direct-end' ? '指示をやめました'
        : (b.getAttribute('data-again') ? '同じ指示を2週間 続けます' : '「見た」を記録しました');
      P.call.apply(null, call).then(function (r) {
        S.boot.now3 = r.now3; S.boot.directives = r.directives; S.boot.results = r.results; S.dirKey = ''; render(); toast(msg);
      }).catch(function (e) { toast('できませんでした：' + (e && e.message || e)); });
      return;
    }
    if (act === 'decide') {
      if (S.shot) { toast('撮影用の表示では記録しません'); return; }
      var key = b.getAttribute('data-key'), how = b.getAttribute('data-how');
      P.call('homeDecide', S.boot.classKey, key, how, '').then(function (list) {
        S.boot.now3 = list; render(); toast(how === 'changed' ? '「判断が変わった」を記録しました' : '「見た」を記録しました');
      }).catch(function (e) { toast('記録できませんでした：' + (e && e.message || e)); });
      return;
    }
    if (act === 'reset') { save('homeResetPublish', [S.boot.classKey], 'ぜんぶ みせる に もどしました'); return; }
    if (act === 'pub') {
      var p = pageById(id), on = !isOn(p);
      S.boot.settings.publish[id] = on; render();                     // すぐ画面に返す
      save('homeSetPublish', [S.boot.classKey, id, on], (on ? 'みせる' : 'かくす') + ' にしました（児童の画面には次に開いた時に出ます）');
      return;
    }
    if (act === 'now') {
      var cur = nowIds(), list;
      if (cur.indexOf(id) >= 0) list = cur.filter(function (x) { return x !== id; });
      else if (cur.length >= 3) { toast('いまの学習は3件までです。どれかの ★ を外してください'); return; }
      else list = cur.concat([id]);
      save('homeSetNow', [S.boot.classKey, list.map(function (x) { return { page: x, scene: nowScene(x) }; })], 'いまの学習を ' + list.length + '件 にしました');
      return;
    }
    if (act === 'scene') {
      var scId = b.getAttribute('data-scene') || '', scList = nowList().map(function (n) { return n.page === S.sel ? { page: n.page, scene: scId } : n; });
      save('homeSetNow', [S.boot.classKey, scList], scId ? 'いまの学習の場面を「' + ((sceneOf(pageById(S.sel), scId) || {}).label || '') + '」にしました' : 'いまの学習を 最初から にしました');
      return;
    }
    if (act === 'term') {                                          // 教師画面の「ようご」タブ（代わりに取り組む as= は付けない）
      var tp = pageById(id), tq = ['app=' + encodeURIComponent(tp.app)];
      for (var tk in (tp.params || {})) tq.push(encodeURIComponent(tk) + '=' + encodeURIComponent(tp.params[tk]));
      tq.push('page=teacher', 'tab=term');
      go(P.baseUrl + (P.baseUrl.indexOf('?') >= 0 ? '&' : '?') + tq.join('&'));
      return;
    }
    if (act === 'open') {
      if (S.edit) {                                                 // 先生モードでは開かない。教科の中では、押したタイルを選ぶ（下の帯で変える）
        if (S.view === 'subject' && b.classList.contains('lb-htile')) { S.sel = S.sel === id ? '' : id; S.palette = false; S.typo = false; render(); }
        return;
      }
      if (S.shot) { toast('撮影用の表示では開きません'); return; }                                           // 先生モードでは開かない（切り替えの押し間違いで遷移しない）
      var pg = pageById(id);
      if ((pg.kind === 'link' || appWaiting(pg)) && !urlFor(pg)) {
        toast(S.boot.role !== 'teacher' ? 'まだ ひらけません。せんせいに つたえてね'
          : S.boot.owner ? '先生モードで この教科を開き、「開く先」に URL を入れてください' : '開く先の URL がまだありません。所有者に設定を頼んでください');
        return;
      }
      if (S.as && pg.actAs !== true) { toast('このページは まだ 代わりに取り組めません（' + S.as.name + ' の記録になりません）'); return; }
      S.opened = true;
      if (!S.started && S.readyAt) {      // 始めるまで：ホームが出てから最初に開くまでの時間と経路（次に開いた時に送る）
        S.started = true;
        store('lb-start', JSON.stringify({ path: b.classList.contains('lb-nowcard') ? 'now' : b.classList.contains('lb-htile') ? 'subject' : 'tile', ms: Date.now() - S.readyAt }));
      }
      go(urlFor(pg, b.getAttribute('data-scene') || ''));
    }
  });
  /* ---------- 並べかえ（先生モード・教科の中）：⠿ をつかんで動かす（タッチ・ペン・マウス）。矢印キーでも動く ---------- */
  function cellIds() { return Array.prototype.map.call(root.querySelectorAll('.lb-hgrid .lb-cell'), function (c) { return c.getAttribute('data-id'); }); }
  function saveOrder(ids) {
    var sub = S.subject, st = settings();
    st.order = st.order || {};
    if (ids.length) st.order[sub] = ids; else delete st.order[sub];
    render();                                                       // すぐ画面に返す（保存は後ろで）
    save('homeSetOrder', [S.boot.classKey, sub, ids], ids.length ? '並びを保存しました（児童の画面には次に開いた時に出ます）' : 'もとの並びに もどしました');
  }
  var drag = null;
  root.addEventListener('pointerdown', function (ev) {
    var h = ev.target.closest('.lb-drag');
    if (!h || !S.edit) return;
    ev.preventDefault();
    var cell = h.closest('.lb-cell');
    drag = { cell: cell, before: cellIds().join(',') };
    cell.classList.add('lb-dragging');
    try { h.setPointerCapture(ev.pointerId); } catch (e) {}
  });
  root.addEventListener('pointermove', function (ev) {
    if (!drag) return;
    ev.preventDefault();
    var el = document.elementFromPoint(ev.clientX, ev.clientY), over = el && el.closest('.lb-hgrid .lb-cell');
    if (!over || over === drag.cell) return;
    var cells = Array.prototype.slice.call(over.parentNode.children), from = cells.indexOf(drag.cell), to = cells.indexOf(over);
    over.parentNode.insertBefore(drag.cell, from < to ? over.nextSibling : over);   // 動かした方向の先に入れる（その場で見えるように）
  });
  function endDrag() {
    if (!drag) return;
    drag.cell.classList.remove('lb-dragging');
    var ids = cellIds(), changed = ids.join(',') !== drag.before;
    drag = null;
    if (changed) saveOrder(ids);
  }
  root.addEventListener('pointerup', endDrag);
  root.addEventListener('pointercancel', endDrag);
  root.addEventListener('keydown', function (ev) {
    var h = ev.target.closest && ev.target.closest('.lb-drag');
    if (!h || !S.edit) return;
    var k = ev.key, d = (k === 'ArrowLeft' || k === 'ArrowUp') ? -1 : (k === 'ArrowRight' || k === 'ArrowDown') ? 1 : 0;
    if (!d) return;
    ev.preventDefault();
    var ids = cellIds(), id = h.getAttribute('data-drag'), i = ids.indexOf(id), j = i + d;
    if (j < 0 || j >= ids.length) return;
    ids.splice(i, 1); ids.splice(j, 0, id);
    S.focusDrag = id;                                               // 描き直した後も同じつまみに戻す
    saveOrder(ids);
  });

  root.addEventListener('input', function (ev) { if (ev.target.id === 'lb-fbtext') S.fb = ev.target.value; });   // 書きかけを描き直しで消さない
  root.addEventListener('change', function (ev) {
    if (ev.target.id === 'lb-class') { load({ classKey: ev.target.value }); return; }
    if (ev.target.id === 'lb-see') {   // 児童の提出の面を、見るだけで開く（web/submit.js）。選んだ後は元に戻し、同じ児童をもう一度選べるようにする
      var see = (S.boot.members || []).filter(function (m) { return m.lid === ev.target.value; })[0];
      ev.target.value = '';
      if (see) { window.LB_SUBMIT_WANT = { classKey: S.boot.classKey, lid: see.lid, name: see.name }; window.dispatchEvent(new Event('lb-submit-open')); }
      return;
    }
    if (ev.target.id === 'lb-as') {
      var lid = ev.target.value;
      S.as = lid ? members().filter(function (m) { return m.lid === lid; })[0] || null : null;
      render();
    }
  });

  /** 児童・おためしには、開く先の URL がまだ無いページ（kind: link）を出さない（押しても開かないタイルを見せない） */
  function visibleCat(c, b) {
    if (b.role === 'teacher') return c;
    var L = b.links || {}, out = {}; for (var k in c) out[k] = c[k];
    out.pages = (c.pages || []).filter(function (p) {
      if (p.kind !== 'link' && !(p.kind === 'app' && (b.apps || {})[p.app] === false)) return true;
      var h = L[p.linkId || ''] || L[p.id]; return !!(h && h.url);
    });
    return out;
  }
  function gradeOf(b) {
    if (b.role === 'child') return Number(b.learner.grade);
    if (b.role === 'teacher' && b.classKey) return Number(String(b.classKey).split('-')[0]);
    return 0;
  }
  function load(opt) {
    S.boot = S.boot && opt ? S.boot : null; render();
    var keepEdit = S.edit, t0 = Date.now(), o = {};
    for (var k in (opt || {})) o[k] = opt[k];
    o.lastMs = Number(store('lb-rt')) || 0;          // 前回分の記録を送る（呼び出しは増やさない）
    o.mem = navigator.deviceMemory || 0;
    try { o.start = JSON.parse(store('lb-start') || 'null') || undefined; } catch (e) { o.start = undefined; }
    o.dead = Number(store('lb-dead')) || 0;
    var stage = 'boot', embedded = !opt && window.LB_BOOT;
    // 初めて開いた時は、サーバーがページの枠に入れたホームの情報を使う（GAS の往復を1回減らす）。前回分の記録は表示の後に送る
    var got = embedded ? Promise.resolve(window.LB_BOOT) : P.call('homeBoot', o);
    window.LB_BOOT = null;
    return got.then(function (b) {
      if (!embedded) { store('lb-rt', Date.now() - t0); store('lb-start', ''); store('lb-dead', 0); }   // 送った分は消す
      S.boot = b; S.grade = gradeOf(b); S.as = null; S.edit = keepEdit && b.role === 'teacher';
      if (!b.settings) b.settings = { publish: {}, now: [] };
      render();
      stage = 'cat';
      return S.cat || P.fetchJson(b.pagesUrl).then(function (c) { S.cat = visibleCat(c, b); });
    }).then(function () {
      if (!S.readyAt) S.readyAt = Date.now();
      render();
      if (embedded) {                                               // 開いてから使えるまでの時間（ページを開き始めてから）を次に送る
        P.call('homeBeat', o).then(function () { store('lb-start', ''); store('lb-dead', 0); }).catch(function () {});
        store('lb-rt', Math.round(performance.now()));
      }
      idle(preloadMincho);
    }).catch(function (e) {
      try { P.call('homeReport', stage === 'cat' ? 'catfail' : 'bootfail').catch(function () {}); } catch (x) {}
      root.innerHTML = '<div class="lb-msg">よみこめませんでした。ページを ひらきなおしてね（' + esc(e && e.message || e) + '）</div>';
    });
  }

  /** 手が空いた時に（表示を遅らせない） */
  function idle(fn) { if (window.requestIdleCallback) requestIdleCallback(fn, { timeout: 3000 }); else setTimeout(fn, 800); }
  /** この学年の、教科の中のタイルの題に使う明朝の文字を、先に読んでおく（教科を開いた時に待たせない） */
  function preloadMincho() {
    if (!S.cat) return;
    loadMincho(S.cat.pages.filter(function (p) { return p.grades.indexOf(S.grade) >= 0; }).map(function (p) {
      var s = subjectInfo(p.subject); return (S.grade <= 2 && p.ruby ? p.ruby : p.title) + s.label + s.low;
    }).join(''));
  }
  /** ページを開く：押した瞬間に「ひらいています…」を出す（次のページが出るまで画面が変わらないと、押せたか分からない） */
  function go(url) {
    var d = document.createElement('div');
    d.className = 'lb-opening'; d.setAttribute('role', 'status');
    d.innerHTML = '<div class="lb-opening-box">' + (S.grade && S.grade <= 2 ? 'ひらいているよ…' : 'ひらいています…') + '</div>';
    document.body.appendChild(d);
    setTimeout(function () { d.remove(); }, 1500);                  // 別のタブで開くので、学習BASE のタブはすぐ元に戻す
    P.open(url, true);
  }
  window.addEventListener('pageshow', function (e) {                // 戻るボタンで戻った時（前の画面が残っている）は消す
    Array.prototype.forEach.call(document.querySelectorAll('.lb-opening'), function (el) { el.remove(); });
  });

  /* ---------- 目録の判定：サーバーと同じ Pages.gs を web/pages.js として読み込んで使う（規則を1か所に） ---------- */
  var LbPagesView = window.LbPages;
  window.LbHomeView = { state: S, judge: LbPagesView };   // 検査用

  var rt;
  window.addEventListener('resize', function () { clearTimeout(rt); rt = setTimeout(fitTiles, 120); });
  load();
})();
