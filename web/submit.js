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
    ':host{all:initial;--ink:#1a1a1a;--sub:#5a626a;--line:#c9ced4;--edge:#a9b8c8;--blue:#0f5ea8;--green:#1b7a3d;--sun:#fbe3b4}' +
    '.all{color:var(--ink);font:18px/1.4 "BIZ UDPGothic","Yu Gothic UI","Yu Gothic","Meiryo","Noto Sans CJK JP","Hiragino Kaku Gothic ProN","IPAGothic",sans-serif;text-align:left}' +
    'button{font:inherit;color:inherit;cursor:pointer;-webkit-tap-highlight-color:transparent}button:focus-visible{outline:3px solid var(--blue);outline-offset:2px}' +
    'h1,h2,p,ul{margin:0;padding:0}ul{list-style:none}rt{font-size:.5em;font-weight:400;color:var(--sub)}' +
    '.ldots{display:inline-block;width:1.6em}.ldots::after{content:"";animation:ldots 1.2s steps(1,end) infinite}@keyframes ldots{0%{content:""}25%{content:"."}50%{content:".."}75%{content:"..."}}' +
    /* 面：達成率・毎日・1回きり・自分の4列。高さは開いた時に決め、中身では変わらない */
    '#s{outline:0;position:fixed;inset:0;z-index:2147483000;overflow:auto;background:#e9edf2;padding:8px 16px}' +
    '.sheet{width:min(1334px,100%);height:var(--h);margin:0 auto;padding:16px 24px;background:#fff;border:1px solid var(--edge);border-radius:24px;display:grid;grid-template:56px minmax(0,1fr)/200px repeat(3,minmax(0,1fr));gap:16px}' +
    'header{grid-column:1/-1;display:grid;grid-template-columns:auto auto 1fr 144px;align-items:center;gap:16px}h1{font-size:28px;line-height:1.6}header span{color:var(--sub);font-size:16px}.err{color:#c0330a;text-align:center}' +
    '.bk{height:56px;border:1px solid var(--edge);border-radius:16px;background:#fff}.msg{grid-column:1/-1;align-self:center;text-align:center;font-size:20px}' +
    'h2{font-size:18px;line-height:24px;color:var(--ink)}' +
    '.pic{min-height:0;border-radius:16px;overflow:hidden;background:#f1f4f7;display:grid;grid-template-rows:104px minmax(0,1fr)}.room{display:block;width:100%;height:100%;min-height:0;font-family:inherit}' +
    '.rt{display:grid;grid-template-rows:60px 32px;padding-top:8px;text-align:center}.rt b{font-size:52px;line-height:60px;font-variant-numeric:tabular-nums}.rt small{font-size:26px}.rt span{justify-self:center;min-width:168px;line-height:32px;border-radius:16px;font-size:17px;font-weight:700}.rt.near span{background:var(--sun)}.rt.full b{color:var(--green)}.rt.full span{background:var(--green);color:#fff}' +
    '.col{position:relative;min-height:0;padding:8px 12px 12px;border-radius:16px;background:#e6eaee;display:grid;grid-template-rows:24px minmax(0,1fr) 56px;gap:8px}' +
    '.col ul{display:grid;grid-template-rows:repeat(var(--rows),minmax(0,1fr));gap:8px;min-height:0}.ft{display:grid;grid-template-columns:1fr 96px;gap:8px;align-items:center}' +
    /* マス。地の色＝種類（毎日は白・1回きりはピンク・自分は薄い青。見出しの語と二重）。浮く＝まだ、平ら＝終わった */
    '.c{--b:#fff;--p:#f8f9fa;display:grid;grid-template-columns:minmax(0,1fr);min-height:0;border-radius:12px;background:var(--b);box-shadow:0 0 0 1px #aeb7c0,0 4px 0 #9aa5b0}.c.f{--b:#fbd3e0;--p:#fcebf1}.c.t{--b:#cfe6fa;--p:#e9f4fd}' +
    '.col .c.t{grid-template-columns:minmax(0,1fr) 57px}.c.ok{background:var(--p);box-shadow:0 0 0 1px var(--line)}.c.ok strong,.nt{color:var(--sub)}.c.ok strong{font-weight:400}.c:not(.ok) .nt{color:#474e55}' +
    '.mn{min-width:0;min-height:0;display:grid;grid-template-columns:48px minmax(0,1fr);gap:12px;align-items:center;padding:0 8px;border:0;border-radius:12px;background:none;text-align:left}' +
    '.x{border:0;border-left:1px solid rgba(26,26,26,.14);border-radius:0 12px 12px 0;background:none;font-size:15px;color:#474e55;padding:0}' +
    '.col .c.gone{grid-template-columns:minmax(0,1fr);background:none;box-shadow:inset 0 0 0 1px #aeb7c0}.gone .mn{grid-template-columns:minmax(0,1fr);padding:0 16px}.gone strong{color:var(--sub);font-weight:400}' +
    '.tx{display:block;min-width:0}strong{display:block;font-size:19px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}strong.l{font-size:15px;line-height:1.25;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}.nt{display:block;font-size:14px;line-height:1.3;white-space:nowrap}' +
    '.day{height:48px;width:48px;border:2px solid var(--ink);border-radius:8px;background:#fff;text-align:center;line-height:1;overflow:hidden;display:grid;grid-template-rows:17px 1fr;align-items:center}' +
    '.day small{height:100%;font-size:12px;line-height:15px;border-bottom:2px solid var(--ink)}.day b{font-size:20px}.day.now{background:var(--sun)}.day.one{grid-template-rows:1fr}.day.one b{font-size:17px}' +
    '.day.ok{display:grid;grid-template-rows:1fr;place-items:center;border-color:transparent;background:none}.day svg{width:36px;height:36px;fill:none;stroke:var(--green);stroke-width:3.5;stroke-linecap:round;stroke-linejoin:round}' +
    '.new{animation:fit .4s cubic-bezier(.3,.7,.3,1) both}@keyframes fit{0%{transform:translateY(-6px) scale(1.03)}55%{transform:translateY(3px) scale(.98)}to{transform:none}}' +
    '.k{transform-box:fill-box;transform-origin:center}.clean.up .k{animation:kira .45s ease-out both}.go{opacity:0;animation:go .45s ease-in}@keyframes go{0%{transform:none;opacity:1}30%{transform:translateY(-12px);opacity:1}to{transform:translate(150px,-12px);opacity:0}}.up .dk{animation:dk .5s ease-out}@keyframes dk{from{opacity:var(--from)}}@keyframes kira{0%{transform:scale(0);opacity:0}70%{transform:scale(1.25);opacity:1}to{transform:none}}' +
    '@media(prefers-reduced-motion:reduce){.new,.go,.up .dk,.clean.up .k{animation:none}.ldots::after{animation:none;content:"..."}}' +
    '.tell{font-size:14px;color:#474e55}.add,.pg,.fm button,.two button{height:56px;padding:0;border:1px solid var(--edge);border-radius:12px;background:#fff}.add{font-weight:700;color:var(--blue)}.add:disabled{color:var(--sub);background:none}.pg{font-size:16px}' +
    /* 足す欄は、自分の列の上に重ねる（ほかの物を押しのけない） */
    '.fm{position:absolute;inset:0;padding:8px 12px 12px;border-radius:16px;background:#fff;box-shadow:inset 0 0 0 2px var(--blue);display:grid;align-content:start;gap:8px;overflow:auto}.fm input{width:100%;height:56px;padding:0 16px;border:2px solid var(--sub);border-radius:8px;background:#fff;color:var(--ink);font:inherit;font-size:20px}.fm input:focus{outline:3px solid var(--blue);outline-offset:1px}' +
    '.lab{font-size:15px;line-height:20px;color:var(--sub)}.seg{display:grid;grid-template-columns:repeat(4,1fr);gap:8px}.fm .seg [aria-pressed=true]{background:#d7e8f8;border:2px solid var(--blue);font-weight:700}.two{display:grid;grid-template-columns:1fr 1fr;gap:8px}.two .go{background:var(--blue);border-color:var(--blue);color:#fff;font-weight:700}' +
    /* お知らせとつまみ。お知らせの大きさは、件数で変わらない */
    '#w{position:fixed;left:16px;bottom:16px;z-index:2147482000;width:min(344px,calc(100vw - 32px));padding:16px;background:#fff;border:1px solid var(--edge);border-bottom-width:4px;border-radius:24px}' +
    '#w ul{display:grid;grid-template-rows:64px 64px;gap:12px;margin:8px 0 12px}.rest{height:24px;color:var(--sub);font-size:16px}#w .two{margin-top:8px}' +
    '#t{position:fixed;left:0;bottom:16px;z-index:40;width:56px;height:88px;padding:0;border:1px solid var(--edge);border-left:0;border-radius:0 16px 16px 0;background:#fff;font-size:16px;font-weight:700;line-height:1.4}' +
    '#t i{display:block;width:24px;height:16px;margin:0 auto 8px;border-radius:4px;background:var(--sun);border:2px solid var(--ink)}' +
    'button:active{background:#d7e8f8}.two .go:active{background:#0a4680}' +
    /* 縦の画面：3つの列を縦に積む */
    '@media(max-width:900px){.sheet{grid-template:56px 56px repeat(3,minmax(0,1fr))/minmax(0,1fr);height:max(var(--h),900px);padding:16px;gap:12px}.pic{grid-template-rows:56px}.room{display:none}.fm{top:auto;height:388px;z-index:1}.rt{grid-template:56px/auto auto;gap:16px;justify-content:center;align-items:center;padding:0}.rt b{font-size:36px}header{grid-template-columns:auto auto 1fr 96px;gap:8px}}';

  /* 達成率：まだの物1つ＝段ボール1つ。出すと運び出され、空になれば100%。箱は窓の前に積むので、多いほど日差しがさえぎられて部屋が暗い。
     数えるのは毎日の物と1回きりの物だけ（自分のやることは入れない。入れると、足すほど率が下がる）。見せる箱は9こまで、残りは「＋3」。
     言葉は、前半は出した数・後半は残りの数（小さい方の数を見せると続けやすい。Koo & Fishbach 2012）。率は切り捨てて、全部出すまで100にしない */
  var PH = 300, MAX = 9;
  function rate() {
    var l = D.list, n = l.length, k = l.filter(function (d) { return d.ok; }).length, r = n - k;
    return { n: n, k: k, r: r, p: n ? Math.floor(k / n * 100) : 0, near: r > 0 && k >= r, say: !n ? '' : !r ? 'からっぽ！' : k >= r ? 'あと ' + r + 'つで 100%' : k ? k + 'つ 出した' : 'まず 1つ' };
  }
  function box(i, u, base, d, go, dim) {
    var w = 61, x = 132 - i % 3 * 62 - [0, 4, 1][Math.floor(i / 3)], y = base - (Math.floor(i / 3) + 1) * u, at = 'x="' + x + '" y="' + y + '" width="' + w + '" height="' + u + '" rx="3"';
    return '<g class="bx' + (go ? ' go' : '') + '"><rect ' + at + ' fill="#d9a866"/><path fill="#c08c48" d="M' + (x + w - 9) + ' ' + y + 'h9v' + u + 'h-9z"/><path fill="#e8c08a" d="M' + x + ' ' + (y + 1) + 'h' + w + 'v6h-' + w + 'z"/>' +
      '<path fill="' + (d.k === 'h' ? '#fff' : '#f7b3c8') + '" d="M' + (x + w / 2 - 6) + ' ' + y + 'h12v' + u * .55 + 'h-12z"/><rect ' + at + ' fill="#1b2638" opacity="' + dim * .55 + '"/><rect ' + at + ' fill="none" stroke="#5a360c" stroke-width="2"/></g>';
  }
  function dark(r) { return r ? Math.min(.62, .1 + r * .058) : 0; }
  function room(q, was) {
    var left = D.list.filter(function (d) { return !d.ok; }), gone = D.list.filter(function (d) { return d.ok && was.indexOf(key(d)) < 0; }), pile = left.slice(0, MAX), out = gone.slice(0, MAX - pile.length);
    var base = PH - 12, u = Math.round(Math.max(48, Math.min(76, PH * .148))), fl = base - Math.round(u * 1.4), wb = fl - 12, wt = base - Math.round(u * 2.95), wh = wb - wt, dk = dark(q.r), s = '';
    var star = function (x, y, z) { return '<path class="k" d="m' + x + ' ' + (y - z) + ' ' + z * .28 + ' ' + z * .72 + ' ' + z * .72 + ' ' + z * .28 + '-' + z * .72 + ' ' + z * .28 + '-' + z * .28 + ' ' + z * .72 + '-' + z * .28 + '-' + z * .72 + '-' + z * .72 + '-' + z * .28 + ' ' + z * .72 + '-' + z * .28 + 'z"/>'; };
    s += '<path fill="#f3ead8" d="M0 0h200v' + fl + 'H0z"/><path fill="#d9b98c" d="M0 ' + fl + 'h200v' + (PH - fl) + 'H0z"/><path fill="#c2a06f" d="M0 ' + fl + 'h200v5H0z"/>' +
      '<path fill="#ffe58a" opacity="' + Math.max(0, .5 - q.r * .07) + '" d="M58 ' + wt + 'h94l36 ' + (PH - wt) + 'H22z"/>' +
      '<g transform="translate(0 ' + (base - 380) + ')"><ellipse cx="100" cy="350" rx="86" ry="24" fill="#5b9bd1"/><ellipse cx="100" cy="350" rx="70" ry="17" fill="none" stroke="#fff" stroke-width="3"/>' +
      '<g fill="#5a5148"><path d="M70 346q0-34 36-34 34 0 34 34z"/><circle cx="76" cy="328" r="18"/><path d="m61 319 1-17 13 9zM78 311l12-9 2 17z"/><path fill="none" stroke="#5a5148" stroke-width="8" stroke-linecap="round" d="M138 342q22 0 16-18"/></g><path fill="none" stroke="#fff" stroke-width="2" stroke-linecap="round" d="M65 328q4 4 8 0M80 328q4 4 8 0"/></g>' +
      '<g transform="translate(-6 ' + (fl - 290) + ')"><path fill="#c0683a" d="M18 268h32l-5 36H23z"/><path fill="#3c8f4e" d="M34 268q-26-14-20-46 18 10 20 34 2-32 20-42 6 38-20 54z"/></g>' +
      /* 日差し → 猫 → 暗さ → 窓 → 箱 の順に重ねる。窓だけは明るいまま（光のもと） */
      '<path class="dk" style="--from:' + dark(q.r + out.length) + ';opacity:' + dk + '" fill="#1b2638" d="M0 0h200v' + PH + 'H0z"/>' +
      '<g stroke="#8a5a1c" stroke-width="5"><path fill="#bfe3fa" d="M58 ' + wt + 'h94v' + wh + 'H58z"/><path fill="none" d="M105 ' + wt + 'v' + wh + 'M58 ' + (wt + wh / 2) + 'h94"/></g><circle cx="129" cy="' + (wt + wh * .27) + '" r="' + Math.min(12, wh * .15) + '" fill="#ffcf33"/>';
    pile.concat(out).forEach(function (d, i) { s += box(i, u, base, d, i >= pile.length, dk); });
    if (q.r > MAX) s += '<g><rect x="70" y="' + (base - u * 3 - 34) + '" width="60" height="28" rx="14" fill="#fff"/><text x="100" y="' + (base - u * 3 - 14) + '" text-anchor="middle" font-size="16" font-weight="700" fill="#1a1a1a">＋' + (q.r - MAX) + '</text></g>';
    if (q.n && !q.r) s += '<g fill="#fff" stroke="#0f5ea8" stroke-width="2.5" stroke-linejoin="round">' + star(28, wt - 6, 13) + star(176, wt + 14, 16) + star(174, fl - 6, 11) + '</g>';
    return '<svg class="room' + (q.n && !q.r ? ' clean' : '') + (out.length ? ' up' : '') + '" viewBox="0 0 200 ' + PH + '" aria-hidden="true">' + s + '</svg>';
  }
  function goal(was) {
    var q = rate();
    return '<div class="pic"><div class="rt' + (q.near ? ' near' : q.n && !q.r ? ' full' : '') + '" role="img" aria-label="' + (q.n ? q.n + 'この うち ' + q.k + 'こ 出した。' + q.p + 'パーセント' : '') + '"><b>' + (q.n ? q.p + '<small>%</small>' : '') + '</b><span>' + q.say + '</span></div>' + room(q, was) + '</div>';
  }
  var TICK = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg>';
  var NAME = { h: '毎日の もの', f: '1回きりの もの', t: '自分の やること' };

  /* 先生の記録（list）と、自分で足した物（todo）を1つの並びにする */
  function days(d) { return d ? Math.round((Date.parse(d) - Date.parse(D.t)) / 864e5) : null; }
  function own(x) { return { k: 't', id: x.id, n: x.n, d: x.d, left: days(x.d), ok: x.ok, c: 1 }; }
  function all() { return D.list.concat((D.todo || []).map(own)); }
  function near(a, b) { return (a.left == null ? 999 : a.left) - (b.left == null ? 999 : b.left); }
  function yet() { return all().filter(function (d) { return !d.ok; }).sort(near); }
  /* アプリの端に出す分：日にちの無い・まだ先の自分のやることは、端では知らせない */
  function warn() { return yet().filter(function (d) { return d.k !== 't' || (d.left != null && d.left <= 0); }); }
  function day(d) {
    if (d.ok) return '<span class="day ok">' + TICK + '</span>';
    if (d.left == null) return '<span class="day one" aria-hidden="true"><b>—</b></span>';
    if (d.left === 0) return '<span class="day one now"><b>今日</b></span>';
    return '<span class="day' + (d.left < 0 ? ' now' : '') + '"><small>' + Number(d.d.slice(5, 7)) + '月</small><b>' + Number(d.d.slice(8, 10)) + '</b></span>';
  }
  function note(d) {
    if (d.ok) return d.k === 't' ? 'できた' : '出した';
    if (d.left == null) return d.k === 't' ? 'いつでも' : 'いつまでかは 先生に 聞いてね';
    if (d.left < 0) return -d.left + '日 すぎたよ' + (d.c > 1 ? '（' + d.c + '日ぶん）' : '');
    if (d.left === 0) return d.k === 'h' ? '今日の 宿題' : '今日まで';
    return d.left === 1 ? 'あしたまで' : 'あと ' + d.left + '日';
  }
  /* 長い名前は字を小さくして2行に収める（マスの大きさは変えない） */
  function text(d) { var l = d.n.length > (d.k === 't' ? 9 : 11); return '<span class="tx"><strong' + (l ? ' class="l"' : '') + '>' + (l ? esc(d.n) : R(d.n)) + '</strong><span class="nt">' + note(d) + '</span></span>'; }
  function key(d) { return d.k === 't' ? 't|' + d.id : d.k + '|' + d.n + '|' + (d.k === 'h' ? d.d : d.m || ''); }
  function $(i) { return root.getElementById(i); }

  /* ---------- 面：マスの場所は、開いている間は変えない ----------
     1つの物は、まだでも終わっても同じマス。けした物のマスも、閉じるまで「もどす」として残す。
     マスの数は、開いた時の画面の高さから決める（スクロールしない）。入りきらない分は「つぎ」。その時だけ、まだの物を先に並べる */
  var ORD = null, PG = { h: 0, f: 0, t: 0 }, GONE = {}, ROWS = 5, F = null, ERR = '';
  function measure() {
    var H = window.innerHeight, wide = window.innerWidth > 900;
    ROWS = wide ? Math.max(3, Math.min(6, Math.floor((H - 236) / 72))) : Math.max(2, Math.min(6, Math.floor(((H - 172) / 3 - 128) / 72)));
    PH = Math.min(H - 16, 760) - 2 - 32 - 56 - 16 - 104;   // 部屋の絵の高さ＝面から、枠・見出し・数字の分を引いた残り
    $('s').style.setProperty('--rows', ROWS); $('s').style.setProperty('--h', (wide ? Math.min(H - 16, 760) : H - 16) + 'px');
  }
  function arrange() {
    ORD = { h: [], f: [], t: [] }; PG = { h: 0, f: 0, t: 0 }; GONE = {};
    all().forEach(function (d) { ORD[d.k].push(d); });
    for (var k in ORD) { if (ORD[k].length > ROWS) ORD[k].sort(function (a, b) { return (a.ok ? 1 : 0) - (b.ok ? 1 : 0) || near(a, b); }); ORD[k] = ORD[k].map(key); }
  }
  function card(d, fresh) {
    if (d.gone) return '<li class="c t gone"><button class="mn" data-a="back2" data-id="' + d.id + '"><span class="tx"><strong class="l">' + esc(d.n) + '</strong><span class="nt">けしたよ。おすと もどる</span></span></button></li>';
    var cls = 'c ' + d.k + (d.ok ? ' ok' : '') + (d.ok && fresh ? ' new' : '');
    if (d.k !== 't') return '<li class="' + cls + '"><div class="mn">' + day(d) + text(d) + '</div></li>';
    return '<li class="' + cls + '"><button class="mn" data-tier="main" data-a="' + (d.ok ? 'undo' : 'done') + '" data-id="' + d.id + '" aria-pressed="' + d.ok + '">' + day(d) + text(d) + '</button><button class="x" data-tier="small" data-a="del" data-id="' + d.id + '" aria-label="' + esc(d.n) + 'を けす">けす</button></li>';
  }
  function col(k, map, was) {
    var o = ORD[k], n = Math.max(1, Math.ceil(o.length / ROWS)), foot = '<span class="tell">' + (k === 'h' ? '出したのに まだなら、<br>先生に 言ってね。' : '') + '</span>';
    if (PG[k] >= n) PG[k] = 0;
    if (k === 't') foot = '<button class="add" data-a="new"' + (D.todo && D.todo.length < 20 ? '' : ' disabled') + '>＋ 足す</button>';
    return '<section class="col ' + k + '"><h2>' + NAME[k] + '</h2><ul>' + o.slice(PG[k] * ROWS, PG[k] * ROWS + ROWS).map(function (q) { return card(map[q], was.indexOf(q) < 0); }).join('') + '</ul>' +
      '<div class="ft">' + foot + '<button class="pg" data-a="page" data-id="' + k + '"' + (n > 1 ? '' : ' style="visibility:hidden"') + '>つぎ ' + (PG[k] + 1) + '/' + n + '</button></div>' + (k === 't' && F ? form() : '') + '</section>';
  }
  function form() {
    return '<div class="fm"><p class="lab">やること</p><input id="n" maxlength="20" autocomplete="off" aria-label="やること" value="' + esc(F.n) + '">' +
      '<p class="lab">いつまで</p><div class="seg" role="group" aria-label="いつまで">' + [['none', 'なし'], ['0', '今日'], ['1', 'あした'], ['day', '日にち']].map(function (x) { return '<button data-a="when" data-v="' + x[0] + '" aria-pressed="' + (F.w === x[0]) + '">' + x[1] + '</button>'; }).join('') + '</div>' +
      '<input id="d" type="date" aria-label="日にち" min="' + D.t + '" value="' + esc(F.d) + '"' + (F.w === 'day' ? '' : ' style="visibility:hidden"') + '>' +
      '<div class="two"><button data-a="stop">やめる</button><button class="go" data-a="add">足す</button></div><p class="lab">先生も 見られます。</p></div>';
  }
  function frame(msg, body) {
    $('s').innerHTML = '<main class="sheet"><header><h1>' + R('提出') + '</h1><span>' + (D && D.name ? esc(D.name) + ' さん' : '') + '</span><p class="err" role="alert">' + msg + '</p><button class="bk" data-a="back">もどる</button></header>' + body + '</main>';
  }
  function draw() {
    var map = {}, was = get('lbhw-ok') || [], list = all(), fo = root.activeElement, fk = fo && fo.getAttribute && [fo.getAttribute('data-a'), fo.getAttribute('data-id')];
    list.forEach(function (d) { map[key(d)] = d; });
    for (var g in GONE) if (!map['t|' + g]) map['t|' + g] = { k: 't', id: g, n: GONE[g].n, gone: 1 };
    list.forEach(function (d) { if (ORD[d.k].indexOf(key(d)) < 0) ORD[d.k].push(key(d)); });
    for (var k in ORD) ORD[k] = ORD[k].filter(function (q) { return map[q]; });
    frame(ERR, goal(was) + ['h', 'f', 't'].map(function (k) { return col(k, map, was); }).join(''));
    set('lbhw-ok', list.filter(function (d) { return d.ok; }).map(key));
    if (fk && fk[1]) Array.prototype.some.call(root.querySelectorAll('#s [data-id="' + fk[1] + '"]'), function (b) { if ((b.className === 'x') === (fk[0] === 'del')) { b.focus({ preventScroll: true }); return true; } });
  }
  function sheet() {
    WANT = false; $('w').hidden = true; $('t').hidden = true; $('s').hidden = false;
    measure();
    if (!D) { WANT = STATE !== 'none'; frame('', '<p class="msg">' + (WANT ? 'よみこみ中<span class="ldots" aria-hidden="true"></span>' : 'いまは 見られません。') + '</p>'); if (STATE === 'fail') ask(); }
    else { arrange(); F = null; ERR = ''; draw(); }
    $('s').focus({ preventScroll: true });
  }

  function keep() { if (F && $('n')) { F.n = $('n').value; F.d = $('d').value; } }
  function redraw() { if (!$('s').hidden && D) { keep(); draw(); } }
  /* 先に画面を変えてから送る。届かなければ2回まで送り直し、だめなら元に戻して知らせる（同じ ID なので二重にならない） */
  var line = Promise.resolve();
  function save() { set('lbhw', { at: Date.now(), d: D.t, v: D }); }
  function put(id, o) { var i = D.todo.map(function (x) { return x.id; }).indexOf(id); if (i >= 0) { if (o) D.todo[i] = o; else D.todo.splice(i, 1); } else if (o) D.todo.push(o); }
  function send(op, x, before) {
    ERR = '';
    if (op === 'del') { GONE[x.id] = x; put(x.id, null); } else { delete GONE[x.id]; put(x.id, { id: x.id, n: x.n, d: x.d, ok: op === 'done' }); }
    save(); draw();
    function once(left) {
      return new Promise(function (ok, ng) { google.script.run.withSuccessHandler(ok).withFailureHandler(ng).lbCall('home', 'submitTodo', [op, { id: x.id, n: x.n, d: x.d }]); })
        .catch(function (e) { if (!left) throw e; return new Promise(function (r) { setTimeout(r, 1500 + Math.random() * 1500); }).then(function () { return once(left - 1); }); });
    }
    line = line.then(function () { return once(2); }).catch(function () { put(x.id, before); delete GONE[x.id]; ERR = 'ほぞん できませんでした。もう一度 おしてね。'; save(); redraw(); });
  }
  function act(a, b) {
    var id = b.getAttribute('data-id'), o = (D.todo || []).filter(function (x) { return x.id === id; })[0];
    keep();
    if (a === 'page') { PG[id]++; draw(); }
    else if (a === 'new') { F = { n: '', w: 'none', d: '' }; ERR = ''; draw(); $('n').focus({ preventScroll: true }); }
    else if (a === 'stop') { F = null; draw(); }
    else if (a === 'when') { F.w = b.getAttribute('data-v'); draw(); }
    else if (a === 'add') {
      var n = F.n.replace(/\s+/g, ' ').trim(), d = F.w === 'none' ? '' : F.w === 'day' ? F.d : new Date(Date.parse(D.t) + Number(F.w) * 864e5).toISOString().slice(0, 10);
      if (!n) { $('n').focus(); return; }
      if (F.w === 'day' && !d) { $('d').focus(); return; }
      F = null; PG.t = Math.floor(ORD.t.length / ROWS);   // 足した物のあるページを見せる
      send('add', { id: (Date.now().toString(36) + Math.random().toString(36).slice(2, 10) + '0000').slice(0, 16), n: n, d: d }, null);
    } else if (a === 'back2' && GONE[id]) send('add', GONE[id], null);
    else if (o) send(a, { id: id, n: o.n, d: o.d }, { id: id, n: o.n, d: o.d, ok: o.ok });
  }

  function news() {
    var y = warn();
    $('w').innerHTML = '<h2>まだの もの</h2><ul>' + y.slice(0, 2).map(function (d) { return '<li class="c ' + d.k + '"><div class="mn">' + day(d) + text(d) + '</div></li>'; }).join('') + '</ul><p class="rest">' + (y.length > 2 ? 'ほかに ' + (y.length - 2) + 'つ' : '') + '</p>' +
      '<div class="two"><button data-a="fold">とじる</button><button class="go" data-a="sheet">ぜんぶ 見る</button></div>';
    $('w').hidden = false; $('t').hidden = true;
  }
  function fold() { WANT = false; $('w').hidden = true; $('s').hidden = true; F = null; place(); }
  /* つまみ：まだの物がある時だけ。下にアプリの押せる物があれば隠す */
  function place() {
    if (!$('w').hidden || !$('s').hidden) return;
    var t = $('t'); t.hidden = true;
    if (!D || !(HOME ? yet() : warn()).length) return;
    var h = innerHeight;
    t.hidden = [[4, 24], [28, 24], [52, 24], [4, 60], [28, 60], [52, 60], [4, 100], [28, 100], [52, 100]].some(function (p) {
      var e = document.elementFromPoint(p[0], h - p[1]);
      return e && e !== host && !!e.closest('button,a,input,select,textarea,canvas,[role=button],[onclick]');
    });
  }

  function mount() {
    host = document.createElement('div'); host.id = 'lb-submit'; host.setAttribute('lang', 'ja'); root = host.attachShadow({ mode: 'open' });
    root.innerHTML = '<style>' + CSS + '</style><div class="all"><div id="s" role="dialog" aria-label="提出" tabindex="-1" hidden></div><section id="w" aria-label="まだの もの" hidden></section><button id="t" data-a="open" aria-label="まだの ものを 見る" hidden><i></i>まだ</button></div>';
    document.body.appendChild(host);
    root.addEventListener('click', function (e) {
      var b = e.target.closest('button'), a = b && b.getAttribute('data-a');
      if (a === 'sheet') sheet(); else if (a === 'fold' || a === 'back') fold(); else if (a === 'open') { if (HOME) sheet(); else news(); }
      else if (a) act(a, b);
    });
    /* 中で押した・打った物を、アプリに渡さない */
    ['pointerdown', 'mousedown', 'touchstart', 'click', 'keydown', 'keyup'].forEach(function (n) {
      host.addEventListener(n, function (e) { if (n === 'keydown' && e.key === 'Escape') fold(); if (n === 'keydown' && e.key === 'Enter' && !e.isComposing && root.activeElement && root.activeElement.id === 'n') act('add', root.activeElement); e.stopPropagation(); }, { passive: true });
    });
    document.addEventListener('click', function () { clearTimeout(seenAt); seenAt = setTimeout(place, 250); }, true);
    /* 文字を打つ間（画面のキーボードで高さが変わる）は、組み直さない */
    window.addEventListener('resize', function () { if ($('s').hidden) place(); else if (!F && D) { var r = ROWS; measure(); if (r !== ROWS) { arrange(); draw(); } } });
    window.addEventListener('lb-submit-open', sheet);   // ホームの下のボタン
  }
  var STATE = 'wait', WANT = false;
  function start(v) {
    STATE = v && v.list ? 'ok' : 'none';
    if (STATE === 'none') { if (WANT) sheet(); return; }
    D = v;
    if (WANT) return sheet();
    var o = get('lbhw-open') || {}, now = Date.now();
    if (o.t !== v.t) o = { t: v.t, n: 0, at: 0 };
    if (warn().length && !touched && !document.hidden && o.n < 2 && now - o.at > 3 * 3600e3 && set('lbhw-open', { t: v.t, n: o.n + 1, at: now })) news(); else place();
  }
  function ask() {
    var c = get('lbhw'), d = new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10);
    STATE = 'wait';
    if (c && Date.now() - c.at < 3e5 && c.d === d) return start(c.v);
    function ng() { STATE = 'fail'; if (WANT) { WANT = false; frame('', '<p class="msg">いま 見られません。すこし まってから、もう一度 ひらいてね。</p>'); } }   // 自分から開いた時だけ知らせる。アプリは止めない
    try { google.script.run.withSuccessHandler(function (v) { set('lbhw', { at: Date.now(), d: d, v: v }); start(v); }).withFailureHandler(ng).lbCall('home', 'submitMine', []); }
    catch (e) { ng(); }
  }
  /* ページが開き終わってから。アプリでは、全員が同時に聞かないよう少しばらす */
  function later() { mount(); if (window.LB_SUBMIT_WANT) sheet(); setTimeout(ask, window.LB_SUBMIT_WAIT != null ? window.LB_SUBMIT_WAIT : HOME ? 300 : 1500 + Math.random() * 2500); }
  if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
})();
