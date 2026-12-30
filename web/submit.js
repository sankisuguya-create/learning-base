/* submit.js — 児童が自分の提出の様子を見る面と、端のお知らせ（学習BASE のホーム・教科のアプリ・教材ページに共通）。
   src/server/Submit.gs が、宿題チェックの登録がある時だけページの終わりに足す。児童でない・名簿にいない時は何も出さない。
   ・ページが開き終わってから、1回だけ聞く。5分以内に聞いた内容があれば、それを使う（アプリを渡り歩いても増えない）
   ・お知らせが自分から開くのは1日2回まで・3時間以上あけて・まだ何も触っていない時だけ（問題を解いている間は開かない）。あとは「まだ」のつまみ
   ・つまみの下に、そのアプリの押せる物がある時は、つまみを隠す
   ・画像・外部の部品・動き続ける演出は使わない。見た目はアプリの CSS と混ざらない（Shadow DOM）
   寸法は学習BASE の児童の画面と同じ（押す所56px・余白8px）。見本は submit-demo.html */
(function () {
  if (window.LB_SUBMIT || !document.documentElement.attachShadow) return;
  window.LB_SUBMIT = 1;
  var HOME = !!window.LB_HOME, touched = false, D = null, host, root, seenAt = 0;
  function get(k) { try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function set(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
  function touch() { touched = true; }
  ['pointerdown', 'keydown'].forEach(function (n) { window.addEventListener(n, touch, { capture: true, passive: true, once: true }); });

  /* 先生が付けた名前の漢字に、よく使う語だけふりがなを付ける（長い語から先に当てる） */
  var RUBY = { 連絡帳: 'れんらくちょう', 音読: 'おんどく', 漢字: 'かんじ', 計算: 'けいさん', 宿題: 'しゅくだい', 保健: 'ほけん', 健康: 'けんこう', 調査: 'ちょうさ', 読書: 'どくしょ', 社会: 'しゃかい', 理科: 'りか',
    国語: 'こくご', 算数: 'さんすう', 図工: 'ずこう', 音楽: 'おんがく', 体育: 'たいいく', 道徳: 'どうとく', 総合: 'そうごう', 懇談: 'こんだん', 希望: 'きぼう', 参加: 'さんか', 日記: 'にっき', 作文: 'さくぶん', 感想: 'かんそう',
    自主: 'じしゅ', 学習: 'がくしゅう', 練習: 'れんしゅう', 冬休: 'ふゆやす', 夏休: 'なつやす', 春休: 'はるやす', 遠足: 'えんそく', 提出: 'ていしゅつ', 用紙: 'ようし', 申込書: 'もうしこみしょ', 同意書: 'どういしょ', 新聞: 'しんぶん', 習字: 'しゅうじ', 書写: 'しょしゃ', 工作: 'こうさく', 観察: 'かんさつ', 記録: 'きろく', 検査: 'けんさ', 視力: 'しりょく', 歯科: 'しか', 水泳: 'すいえい', 雑巾: 'ぞうきん' };
  var RE = new RegExp(Object.keys(RUBY).sort(function (a, b) { return b.length - a.length; }).join('|'), 'g');
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return '&#' + c.charCodeAt(0) + ';'; }); }
  function R(s) { return esc(s).replace(RE, function (w) { return '<ruby>' + w + '<rt>' + RUBY[w] + '</rt></ruby>'; }); }

  var CSS = '*{box-sizing:border-box}[hidden]{display:none!important}' +
    ':host{all:initial;--ink:#1a1a1a;--sub:#5a626a;--line:#c9ced4;--edge:#a9b8c8;--blue:#0f5ea8;--sun:#fbe3b4}' +
    '.all{color:var(--ink);font:18px/1.4 "BIZ UDPGothic","Yu Gothic UI","Yu Gothic","Meiryo","Noto Sans CJK JP","Hiragino Kaku Gothic ProN","IPAGothic",sans-serif;text-align:left}' +
    'button{font:inherit;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}button:focus-visible{outline:3px solid var(--blue);outline-offset:2px}' +
    'h1,h2,p,ul{margin:0;padding:0}ul{list-style:none}rt{font-size:.5em;font-weight:400;color:var(--sub)}strong{overflow-wrap:anywhere}' +
    /* 面 */
    '#s{position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#e9edf2;padding:24px 16px}' +
    '.sheet{width:min(1136px,100%);min-height:min(620px,100%);margin:0 auto;padding:32px 40px 40px;background:#fff;border:1px solid var(--edge);border-radius:32px;display:grid;grid-template:auto 1fr/minmax(0,5fr) minmax(0,6fr);gap:24px 56px}' +
    'header{grid-column:1/-1;display:grid;grid-template-columns:auto 1fr 144px;align-items:center;gap:16px}h1{font-size:28px;line-height:1.6}header span{color:var(--sub);font-size:16px}' +
    '.bk{height:56px;border:1px solid var(--edge);border-radius:16px;background:#fff}' +
    'h2{font-size:18px;color:var(--sub);margin-bottom:16px}' +
    /* 左：まだの物の札。暦の紙に、いつまでか */
    '.yet{display:grid;gap:16px}.yet li{display:grid;grid-template-columns:72px 1fr;align-items:center;gap:24px;min-height:104px;padding:16px;border:1px solid var(--line);border-bottom:4px solid #a9b2bb;border-radius:16px;background:#fff}' +
    '.yet strong{display:block;font-size:24px;line-height:1.5}.yet p{color:var(--sub)}' +
    '.day{height:72px;border:2px solid var(--ink);border-radius:8px;text-align:center;line-height:1;overflow:hidden;display:grid;grid-template-rows:24px 1fr;align-items:center}' +
    '.day small{height:100%;font-size:14px;line-height:24px;border-bottom:2px solid var(--ink)}.day b{font-size:30px}' +
    '.day.now{background:var(--sun)}.day.one{grid-template-rows:1fr}.day.one b{font-size:24px}' +
    /* 右：箱。まだの物はくぼみ、出した物は収まって地と同じ高さ */
    '.box{align-self:start;padding:24px;border-radius:24px;background:#f1f4f7;border:1px solid #d5dbe1}.box ul{display:grid;grid-template-columns:1fr 1fr;gap:16px}' +
    '.box li{min-height:80px;border-radius:16px;background:#dfe5eb;box-shadow:inset 0 4px 0 #c3ccd5}' +
    '.box .in{display:grid;background:none;box-shadow:none}.fit{border-radius:16px;background:#f6f8fa;border:1px solid var(--line);color:var(--sub);display:flex;align-items:center;gap:12px;padding:8px 16px;overflow-wrap:anywhere}' +
    '.fit svg{flex:none;width:24px;height:24px;fill:none;stroke:var(--blue);stroke-width:3;stroke-linecap:round;stroke-linejoin:round}' +
    '.new .fit{animation:fit .45s cubic-bezier(.3,.7,.3,1) both}@keyframes fit{0%{transform:translateY(-24px) scale(1.05);opacity:0}60%{transform:translateY(4px);opacity:1}to{transform:none}}' +
    '@media(prefers-reduced-motion:reduce){.new .fit{animation:none}}' +
    '.full{background:none;border-color:var(--line)}.full .fit{background:none}' +
    '.done{align-self:center;font-size:32px;font-weight:700;line-height:1.6}.done small{display:block;font-size:18px;font-weight:400;color:var(--sub)}' +
    '.tell{margin-top:24px;font-size:16px;color:var(--sub)}' +
    /* お知らせとつまみ */
    '#w{position:fixed;left:16px;bottom:16px;z-index:2147482000;width:min(344px,calc(100vw - 32px));padding:16px;background:#fff;border:1px solid var(--edge);border-bottom-width:4px;border-radius:24px}' +
    '#w h2{margin:0 0 8px 8px}#w li{display:grid;grid-template-columns:56px 1fr;gap:16px;align-items:center;padding:8px}#w strong{display:block;font-size:20px}#w .day{height:56px;grid-template-rows:20px 1fr}#w .day small{font-size:13px;line-height:20px}#w .day b{font-size:22px}#w .day.one{grid-template-rows:1fr}#w .day.one b{font-size:18px}' +
    '#w .rest{padding:8px;color:var(--sub);font-size:16px}.bt{display:grid;grid-template-columns:1fr 1fr;gap:8px;margin-top:8px}.bt button{height:56px;border:0;border-radius:16px;background:#eef2f6}.bt .go{background:var(--blue);color:#fff;font-weight:700}' +
    '#t{position:fixed;left:0;bottom:16px;z-index:40;width:56px;height:88px;padding:0;border:1px solid var(--edge);border-left:0;border-radius:0 16px 16px 0;background:#fff;font-size:16px;font-weight:700;line-height:1.4}' +
    '#t i{display:block;width:24px;height:16px;margin:0 auto 8px;border-radius:4px;background:var(--sun);border:2px solid var(--ink)}#t.ok i{background:none;border-color:var(--sub)}' +
    'button:active{background:#d7e8f8}.bt .go:active{background:#0a4680}' +
    '@media(max-width:760px){.sheet{grid-template:none/minmax(0,1fr);padding:24px 16px;border-radius:24px}header{grid-template-columns:auto 1fr 96px}.box{padding:16px}.box ul{gap:8px}.fit{padding:8px;gap:8px;font-size:16px}.yet li{gap:16px}}';

  var TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>';
  function yet() { return D.list.filter(function (d) { return !d.ok; }).sort(function (a, b) { return (a.left == null ? 999 : a.left) - (b.left == null ? 999 : b.left); }); }
  function day(d) {
    if (d.left == null) return '<div class="day one" aria-hidden="true"><b>—</b></div>';
    if (d.left === 0) return '<div class="day one now"><b>今日</b></div>';
    return '<div class="day' + (d.left < 0 ? ' now' : '') + '"><small>' + Number(d.d.slice(5, 7)) + '月</small><b>' + Number(d.d.slice(8, 10)) + '</b></div>';
  }
  function note(d) {
    if (d.left == null) return 'いつまでかは 先生に 聞いてね';
    if (d.left < 0) return -d.left + '日 すぎたよ' + (d.c > 1 ? '（' + d.c + '日ぶん）' : '');
    if (d.left === 0) return d.k === 'h' ? '今日の ' + R('宿題') : '今日まで';
    return d.left === 1 ? 'あしたまで' : 'あと ' + d.left + '日';
  }
  function row(d) { return '<li>' + day(d) + '<div><strong>' + R(d.n) + '</strong><p>' + note(d) + '</p></div></li>'; }
  function key(d) { return d.k + '|' + d.n + '|' + (d.k === 'h' ? d.d : d.m || ''); }
  function $(i) { return root.getElementById(i); }

  function sheet() {
    var y = yet(), was = get('lbhw-ok') || [], ok = D.list.filter(function (d) { return d.ok; });
    $('s').innerHTML = '<main class="sheet"><header><h1>' + R('提出') + '</h1><span>' + (D.name ? esc(D.name) + ' さん' : '') + '</span><button class="bk" data-a="back">もどる</button></header>' +
      (y.length ? '<section><h2>まだの もの</h2><ul class="yet">' + y.map(row).join('') + '</ul><p class="tell">出したのに ここに あったら、先生に 言ってね。</p></section>'
        : '<p class="done">ぜんぶ 出したよ<small>くぼみが ぴったり うまったよ。</small></p>') +
      '<section class="box' + (y.length ? '' : ' full') + '"><h2>出した もの</h2><ul>' + D.list.map(function (d) {
        return d.ok ? '<li class="in' + (was.indexOf(key(d)) < 0 ? ' new' : '') + '"><div class="fit">' + TICK + '<span>' + R(d.n) + '</span></div></li>' : '<li aria-hidden="true"></li>';
      }).join('') + '</ul></section></main>';
    set('lbhw-ok', ok.map(key));
    $('w').hidden = true; $('t').hidden = true; $('s').hidden = false;
    root.querySelector('.bk').focus({ preventScroll: true });
  }
  function note2() {
    var y = yet();
    $('w').innerHTML = '<h2>まだの もの</h2><ul>' + y.slice(0, 2).map(row).join('') + '</ul>' + (y.length > 2 ? '<p class="rest">ほかに ' + (y.length - 2) + 'つ</p>' : '') +
      '<div class="bt"><button data-a="fold">とじる</button><button class="go" data-a="sheet">ぜんぶ 見る</button></div>';
    $('w').hidden = false; $('t').hidden = true;
  }
  function fold() { $('w').hidden = true; $('s').hidden = true; place(); }
  /* つまみ：下にアプリの押せる物があれば隠す */
  function place() {
    if (!$('w').hidden || !$('s').hidden) return;
    var t = $('t'), n = yet().length;
    if (!n && !(HOME && D.list.length)) { t.hidden = true; return; }
    t.className = n ? '' : 'ok'; t.innerHTML = '<i></i>' + (n ? 'まだ' : '提出'); t.setAttribute('aria-label', n ? 'まだの ものを 見る' : '提出の ようすを 見る');
    t.hidden = true;
    var h = innerHeight, hit = [[4, 24], [28, 24], [52, 24], [4, 60], [28, 60], [52, 60], [4, 100], [28, 100], [52, 100]].some(function (p) {
      var e = document.elementFromPoint(p[0], h - p[1]);
      return e && e !== host && !!e.closest('button,a,input,select,textarea,canvas,[role=button],[onclick]');
    });
    t.hidden = hit;
  }

  function start(v) {
    if (!v || !v.list || !v.list.length) return;
    D = v;
    host = document.createElement('div'); host.id = 'lb-submit'; host.setAttribute('lang', 'ja'); root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style><div class="all"><div id="s" role="dialog" aria-label="提出" hidden></div><section id="w" aria-label="まだの もの" hidden></section><button id="t" data-a="open" hidden></button></div>';
    document.body.appendChild(host);
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button'), a = b && b.getAttribute('data-a');
      if (a === 'sheet') sheet(); else if (a === 'fold' || a === 'back') fold(); else if (a === 'open') { if (yet().length && !HOME) note2(); else sheet(); }
    });
    /* 中で押した・打った物を、アプリに渡さない */
    ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown', 'keyup'].forEach(function (n) {
      host.addEventListener(n, function (e) { if (n === 'keydown' && e.key === 'Escape') fold(); e.stopPropagation(); }, { passive: true });
    });
    document.addEventListener('click', function () { clearTimeout(seenAt); seenAt = setTimeout(place, 250); }, true);
    window.addEventListener('resize', place);
    var o = get('lbhw-open') || {}, now = Date.now();
    if (o.t !== v.t) o = { t: v.t, n: 0, at: 0 };
    if (yet().length && !touched && !document.hidden && o.n < 2 && now - o.at > 3 * 3600e3 && set('lbhw-open', { t: v.t, n: o.n + 1, at: now })) note2(); else place();
  }

  function ask() {
    var c = get('lbhw'), d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    if (c && Date.now() - c.at < 3e5 && c.d === d) return start(c.v);
    try {
      google.script.run.withSuccessHandler(function (v) { set('lbhw', { at: Date.now(), d: d, v: v }); start(v); }).withFailureHandler(function () { /* 出さないだけ。アプリは止めない */ }).lbCall('home', 'submitMine', []);
    } catch (e) { /* GAS の外 */ }
  }
  /* ページが開き終わってから。アプリでは、全員が同時に聞かないよう少しばらす */
  function later() { setTimeout(ask, window.LB_SUBMIT_WAIT != null ? window.LB_SUBMIT_WAIT : HOME ? 300 : 1500 + Math.random() * 2500); }
  if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
})();
