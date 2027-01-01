/* submit.js — 児童が自分の提出の様子を見る面と、端のお知らせ（学習BASE のホーム・教科のアプリ・教材ページに共通）。
   src/server/Submit.gs が、宿題チェックの登録がある時だけページの終わりに足す。児童でない・名簿にいない時は何も出さない。
   ・ページが開き終わってから、1回だけ聞く。5分以内に聞いた内容があれば、それを使う（アプリを渡り歩いても増えない）
   ・お知らせが自分から開くのは1日2回まで・3時間以上あけて・まだ何も触っていない時だけ（問題を解いている間は開かない）。あとは「まだ」のつまみ
   ・つまみの下に、そのアプリの押せる物がある時は、つまみを隠す
   ・画像・外部の部品（書体のほか）・動き続ける演出は使わない。見た目はアプリの CSS と混ざらない（Shadow DOM）
   寸法は学習BASE の児童の画面と同じ（押す所56px・余白8px）。見本は submit-demo.html */
(function () {
  if (window.LB_SUBMIT || !document.documentElement.attachShadow) return;
  window.LB_SUBMIT = 1;
  var HOME = !!window.LB_HOME, touched = false, D = null, host, root, seenAt = 0;
  var SEE = !!window.LB_SUBMIT_SEE, MEM = {};   // SEE＝先生が見るだけ。この端末に何も残さず、書きこまず、お知らせも出さない
  function get(k) { if (SEE) return MEM[k] || null; try { return JSON.parse(localStorage.getItem(k) || 'null'); } catch (e) { return null; } }
  function set(k, v) { if (SEE) { MEM[k] = v; return true; } try { localStorage.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; } }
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
    'header{grid-column:1/-1;display:grid;grid-template-columns:auto auto 1fr 120px 144px;align-items:center;gap:16px}h1{font-size:28px;line-height:1.6}header span{color:var(--sub);font-size:16px}.err{color:#c0330a;text-align:center}' +
    '.bk{height:56px;border:1px solid var(--edge);border-radius:16px;background:#fff}.msg{grid-column:1/-1;align-self:center;text-align:center;font-size:20px}' +
    'h2{font-size:18px;line-height:24px;color:var(--ink)}' +
    '.pic{min-height:0;border-radius:16px;overflow:hidden;background:#f1f4f7;display:grid;grid-template-rows:104px minmax(0,1fr)}.room{display:block;width:100%;height:100%;min-height:0;font-family:inherit}' +
    '.rt{display:grid;grid-template-columns:72px 100px;gap:12px;justify-content:center;align-items:center}.rt div{text-align:right}.rt b{display:block;font-size:52px;line-height:56px;white-space:nowrap;font-variant-numeric:tabular-nums}.rt small{font-size:26px}.rt i{display:block;font-style:normal;font-size:15px;line-height:20px;color:var(--sub)}.rt.zero b{color:var(--green)}' +
    '.viz{display:block;width:100%}' +
    '.col{position:relative;min-height:0;padding:8px 12px 12px;border-radius:16px;background:#e6eaee;display:grid;grid-template-rows:24px minmax(0,1fr) 56px;gap:8px}' +
    '.col ul{display:grid;grid-template-rows:repeat(var(--rows),minmax(0,1fr));gap:8px;min-height:0}.ft{display:grid;grid-template-columns:1fr 96px;gap:8px;align-items:center}' +
    /* マス。地の色＝種類（毎日は白・1回きりは薄い黄色・自分は薄い青。見出しの語と二重） */
    '.c{--b:#fff;--p:#f8f9fa;display:grid;grid-template-columns:minmax(0,1fr);min-height:0;border-radius:12px;background:var(--b);box-shadow:0 0 0 1px #aeb7c0,0 4px 0 #9aa5b0}.c.f{--b:#fdf0a8;--p:#fefae2}.c.t{--b:#cfe6fa;--p:#e9f4fd}' +
    '.col .c.t{grid-template-columns:minmax(0,1fr) 57px}.nt{color:#474e55}' +
    '.mn{min-width:0;min-height:0;display:grid;grid-template-columns:48px minmax(0,1fr);gap:12px;align-items:center;padding:0 8px;border:0;border-radius:12px;background:none;text-align:left}' +
    '.tx{display:block;min-width:0}strong{display:block;font-size:19px;line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}strong.l{font-size:15px;line-height:1.25;white-space:normal;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2}.nt{display:block;font-size:14px;line-height:1.3;white-space:nowrap}' +
    '.day{height:48px;width:48px;border:2px solid var(--ink);border-radius:8px;background:#fff;text-align:center;line-height:1;overflow:hidden;display:grid;grid-template-rows:17px 1fr;align-items:center}' +
    '.day small{height:100%;font-size:12px;line-height:15px;border-bottom:2px solid var(--ink)}.day b{font-size:20px}.day.now{background:#ffb74a}.day.one{grid-template-rows:1fr}.day.one b{font-size:17px}' +
    '.k{transform-box:fill-box;transform-origin:center}.up .clean .k{animation:kira .45s ease-out both}.off{opacity:0;animation:off .45s ease-in}@keyframes off{0%{transform:none;opacity:1}to{transform:translateY(-150px);opacity:0}}.in{animation:in .45s ease-out .1s both}@keyframes in{from{transform:translateY(34px);opacity:0}to{transform:none}}.up .gl{animation:gl .45s ease-out both}@keyframes gl{from{opacity:0}}@keyframes kira{0%{transform:scale(0);opacity:0}70%{transform:scale(1.25);opacity:1}to{transform:none}}' +
    '@media(prefers-reduced-motion:reduce){.new,.off,.in,.up .gl,.up .clean .k,#s .new strong::after{animation:none!important}.ldots::after{animation:none;content:"..."}}' +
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
    /* 面の3つの列は、ノートのページ。1つの物に罫線2本。終わった物は横線で消し、まだの物の期限は赤ペンで書く */
    '#s{--f:"Klee One","BIZ UDPGothic",sans-serif;--r:rgba(70,120,170,.38)}' +
    '#s .col{--pg:#fff;padding:20px 12px 12px;border-radius:4px 4px 12px 12px;box-shadow:0 1px 0 #aeb7c0,0 3px 10px rgba(30,40,50,.16);background:radial-gradient(circle at 12px 9px,#6b7680 0 3.500px,transparent 4px) 0 0/24px 18px repeat-x,linear-gradient(90deg,transparent 68px,#a3abb3 68px 70px,transparent 70px),var(--pg)}' +
    '#s .col.f{--pg:#fdf3b8}#s .col.t{--pg:#d9ebfb}#s .col h2{padding-left:68px;font-family:var(--f);line-height:24px}' +
    '#s .col ul{gap:0;margin:0 -12px;background:linear-gradient(transparent calc(100% - 1.500px),var(--r) 0) 0 0/100% calc(100%/(var(--rows)*2))}' +
    '#s .c,#s .c.ok,#s .col .c.gone{background:none;box-shadow:none;border-radius:0;position:relative}' +
    '#s .mn{position:relative;grid-template-columns:56px minmax(0,1fr);gap:16px;padding:0 8px 0 8px;align-items:stretch;height:100%;width:100%;font-family:var(--f);border-radius:0}#s .t .mn{padding-right:0}' +
    '#s .tx{display:flex;flex-wrap:wrap;align-items:flex-end;align-content:flex-start;column-gap:8px}#s .tx::before{content:"";width:0;height:50%;margin-right:-8px}' +
    '#s strong{position:relative;font-size:21px;font-weight:600;line-height:1.250;overflow:visible;max-width:100%}#s strong.l{font-size:15px;line-height:1.150}#s .c.ok strong{color:var(--ink);font-weight:600}' +
    '#s .nt{display:flex;align-items:flex-end;height:50%;font-size:17px;font-weight:600;line-height:1.500;color:#c4281c!important;transform:rotate(-2deg);transform-origin:0 100%}' +
    '#s .hi{position:relative;height:50%;display:grid;place-items:end center;font-size:18px;font-weight:600;line-height:1.300;white-space:nowrap}' +
    '#s .hi svg{position:absolute;left:-2px;right:0;bottom:-3px;width:60px;height:34px;fill:none;stroke:#c4281c;stroke-width:2.200;stroke-linecap:round}' +
    '#s .hi .tk{left:12px;width:32px;height:32px;bottom:0;stroke:var(--green);stroke-width:3.500}#s .tell{padding-left:68px;white-space:nowrap}#s .t .ft{grid-template-columns:1fr 96px}#s .add{background:#fff}' +
    '.hk{fill:none;stroke:#59626b;stroke-width:2;stroke-linecap:round;stroke-linejoin:round;width:26px;height:26px;display:block;margin:auto}' +
    '#s .so{display:grid;grid-template-columns:1fr 1fr;gap:8px}.so button{height:56px;padding:0;border:1px solid var(--edge);border-radius:12px;background:#fff}.so [aria-pressed=true]{background:#d7e8f8;border:2px solid var(--blue)}' +
    '.so [aria-pressed=true] .hk{stroke:var(--blue)}#s .gone .mn{padding:0 8px!important}#s .gone .hi .hk{position:static;width:26px;height:26px;stroke:#59626b}#s .ft,#s .t .ft{grid-template-columns:minmax(0,1fr) 96px}' +
    '#s .col{grid-template-columns:minmax(0,1fr)}#s .x .hk{transform:translateY(-55%)}#s .x{border:0;padding:0;background:none;font-family:var(--f);font-size:15px;align-self:stretch}#s button.mn:active{background:rgba(15,94,168,.12)}' +
    '#s .gone .mn{grid-template-columns:56px minmax(0,1fr)}' +
    '#s .ok strong::after{content:"";position:absolute;left:-6px;right:-8px;bottom:.34em;height:8px;transform-origin:0 50%;background:url("data:image/svg+xml,%3Csvg xmlns=\'http://www.w3.org/2000/svg\' viewBox=\'0 0 200 8\' preserveAspectRatio=\'none\'%3E%3Cpath d=\'M1 5C30 2 55 5.500 90 3.500S160 5.500 199 3\' fill=\'none\' stroke=\'%23838c94\' stroke-width=\'2.200\' stroke-linecap=\'round\' vector-effect=\'non-scaling-stroke\'/%3E%3C/svg%3E") 0 0/100% 100%}' +
    '#s .ok strong.l{text-decoration:line-through 2px #838c94}#s .ok strong.l::after{content:none}#s .ok strong{color:#5a636b!important}#s .new strong::after{animation:sen .32s ease-out both}@keyframes sen{from{transform:scaleX(0)}}' +
    /* 縦の画面：3つの列を縦に積む */
    '@media(max-width:900px){.sheet{grid-template:56px 56px repeat(3,minmax(0,1fr))/minmax(0,1fr);height:max(var(--h),1056px);padding:16px;gap:12px}.pic{grid-template-rows:56px}.room{display:none}.fm{top:auto;height:388px;z-index:1}.rt div{display:flex;align-items:center;gap:8px}.rt{grid-template-columns:48px 150px}.rt b{font-size:36px}header{gap:8px}#s header{grid-template-columns:auto 1fr 120px 96px}#s header>span{display:none}#s .ft{grid-template-columns:1fr 84px}#s .h .tell{font-size:13px}}';

  /* あと何こ：残りの数と、全部の中の割合（リング）を、0へ減らしていく。まだの物は自分の机に散らばり、出すと教卓のレターケース（毎日・1回きりの2段）に重なる。
     数えるのは毎日の物と1回きりの物だけ（自分のやることは入れない。入れると、足すほど割合が動く） */
  var PH = 300;
  function rate() {
    var l = D.list, n = l.length, r = l.filter(function (d) { return !d.ok; }).length;
    return { n: n, r: r };
  }
  function dial(f) {
    var C = 2 * Math.PI * 28;   // 0の時は、輪の外側と内側の輪郭だけの二重円
    return '<svg class="viz" viewBox="0 0 72 72">' + (f ? '<circle cx="36" cy="36" r="28" fill="none" stroke="#d5dbe1" stroke-width="13"/><circle cx="36" cy="36" r="28" fill="none" stroke="#c8741a" stroke-width="13" stroke-dasharray="' + C * f + ' ' + C + '" transform="rotate(-90 36 36)"/>'
      : '<g fill="none" stroke="#1b7a3d" stroke-width="3"><circle cx="36" cy="36" r="33"/><circle cx="36" cy="36" r="23"/></g>') + '</svg>';
  }
  /* 毎日の物はノート。色は名前で決める：[表紙, 背, 名前の札] */
  function skin(d) { return /計算/.test(d.n) ? ['#b9dcf7', '#2f6fa8', '#fff'] : /連絡帳/.test(d.n) ? ['#c4e8c2', '#3d8a4b', '#fff'] : /漢字/.test(d.n) ? ['#f9c6c1', '#c0473d', '#fff'] : ['#fff', '#8a949e', '#e6eaee']; }
  var AT = [[.5, .55, 14], [.2, .3, -24], [.8, .32, 33], [.24, .8, 21], [.78, .8, -17], [.5, .16, -48], [.5, .95, 68], [.14, .56, 52], [.87, .56, -62], [.36, .45, -9], [.66, .62, 41], [.34, .98, -33], [.68, .1, 12], [.16, .08, 39], [.86, .98, 27]];
  function book(d, x, y, a, z, go, wide) {
    var bg = d.k === 'h' ? '#fff' : '#fdf0a8', L = '#8794a1', s;
    if (d.k === 'h') {
      var c = skin(d);
      s = '<rect x="-28" y="-36" width="56" height="72" rx="3" fill="' + c[0] + '" stroke="#59626b" stroke-width="2"/><path fill="' + c[1] + '" d="M-27-32q0-3 3-3h7v70h-7q-3 0-3-3z"/><rect x="-10" y="-24" width="30" height="16" rx="2" fill="' + c[2] + '" stroke="#59626b" stroke-width="1"/><path stroke="#59626b" stroke-width="1.500" d="M-5-16h20"/>';
    } else if (wide) s = '<path fill="' + bg + '" stroke="#59626b" stroke-width="2" stroke-linejoin="round" d="M-42-29h84v58h-84z"/><path fill="none" stroke="' + L + '" stroke-width="1.500" d="M10-20h24M-34-20h26M-34-8h30v28h-30zM6-8h28M6 2h28M6 12h18"/>';
    else s = '<path fill="' + bg + '" stroke="#59626b" stroke-width="2" stroke-linejoin="round" d="M-29-39h58v78h-58z"/><path fill="none" stroke="' + L + '" stroke-width="1.500" d="M2-30h20M-21-30h14M-21-18h42M-21-8h42M-21 2h28M-21 12h18v18h-18zM5 12h16v18h-16z"/>';
    return '<g class="bx' + (go ? ' off' : '') + '"><g transform="translate(' + x.toFixed(1) + ' ' + y.toFixed(1) + ') rotate(' + a + ') scale(' + z + ')"><path fill="#3b2408" opacity=".2" d="' + (wide ? 'M-39-26h84v58h-84z' : 'M-26-36h58v78h-58z') + '"/>' + s + '</g></g>';
  }
  function room(q, was) {
    var left = D.list.filter(function (d) { return !d.ok; }), done = D.list.filter(function (d) { return d.ok; }), out = done.filter(function (d) { return was.indexOf(key(d)) < 0; });
    /* 教卓も児童机も、同じ斜め上から見る。全体は写さず、教卓は左右、児童机は左右と手前が画面の外へ続く */
    var Y = function (f) { return Math.round(PH * f); }, s = '', full = q.n && !q.r;
    var cf = Y(.03), cb = Y(.27), tb = Y(.155), tf = Y(.305), tp = Y(.4), dt = Y(.5), db = PH, z = Math.max(.62, Math.min(1.08, (db - dt) / 245));
    s += '<path fill="#e9e1d3" d="M0 0h200v' + PH + 'H0z"/><path fill="none" stroke="#d8cdb9" stroke-width="1.500" d="M46 0 34 ' + PH + 'M82 0 78 ' + PH + 'M118 0l4 ' + PH + 'M154 0l12 ' + PH + '"/>';
    /* 教卓：灰色のスチール机 */
    s += '<path fill="#3a4148" opacity=".16" d="M-5 ' + tp + 'h210v7H-5z"/><path fill="#87919b" stroke="#59626b" stroke-width="2" d="M-5 ' + tf + 'h210v' + (tp - tf) + 'H-5z"/><path fill="none" stroke="#737d87" stroke-width="1.500" d="M-5 ' + (tf + 13) + 'h210M-5 ' + (tp - 8) + 'h210"/>' +
      '<path fill="#b9c1c9" stroke="#59626b" stroke-width="2" d="M-5 ' + tb + 'h210v' + (tf - tb) + 'H-5z"/><path fill="#d3d9de" stroke="#59626b" stroke-width="1.500" d="M-5 ' + tf + 'h210v5H-5z"/>';
    /* レターケース：毎日の物と1回きりの物の2段。出すたびに紙が1枚ずつ重なる */
    var th = (cb - cf - 6) / 2, lh = th > 40 ? 18 : 13;
    s += '<path fill="#3a4148" opacity=".2" d="M42 ' + (cb - 6) + 'h124l4 12H42z"/><path fill="#fff" stroke="#59626b" stroke-width="2" stroke-linejoin="round" d="M42 ' + (cf - Y(.022)) + 'h116l4 ' + Y(.022) + 'H38z"/><path fill="#eef1f4" stroke="#59626b" stroke-width="2" stroke-linejoin="round" d="M38 ' + cf + 'h124v' + (cb - cf) + 'H38z"/>';
    ['h', 'f'].forEach(function (k, r) {
      var top = cf + 4 + r * th, h = th - 3, L = done.filter(function (d) { return d.k === k; }), t = Math.min(k === 'h' ? 9 : 6, (h - lh - 6) / Math.max(1, D.list.filter(function (d) { return d.k === k; }).length));
      s += '<path fill="#5d6771" d="M43 ' + top + 'h114v' + h + 'H43z"/><path fill="#454e57" d="M43 ' + top + 'h114v5H43z"/>';
      L.forEach(function (d, i) {
        var y = top + h - lh - (i + 1) * t, c = k === 'h' ? skin(d) : ['#f8e17a'];
        s += '<g class="' + (out.indexOf(d) >= 0 ? 'in' : '') + '"><rect x="49" y="' + y + '" width="102" height="' + t + '" rx="' + (k === 'h' ? 1.500 : 0) + '" fill="' + c[0] + '" stroke="#59626b" stroke-width=".8"/>' +
          (k === 'h' ? '<path fill="' + c[1] + '" d="M49.500 ' + (y + .4) + 'h9v' + (t - .8) + 'h-9z"/>' + (t > 5 ? '<path fill="' + (c[0] === '#fff' ? '#dfe5ea' : '#fff') + '" d="M59 ' + (y + t * .38) + 'h91v' + t * .24 + 'H59z"/>' : '') : '') + '</g>';
      });
      s += '<path fill="#dfe5ea" stroke="#59626b" stroke-width="1.500" d="M43 ' + (top + h - lh) + 'h114v' + lh + 'H43z"/><rect x="68" y="' + (top + h - lh + 2) + '" width="64" height="' + (lh - 4) + '" rx="2" fill="' + (k === 'h' ? '#fff' : '#fdf0a8') + '"/><text x="100" y="' + (top + h - lh / 2 + (lh > 14 ? 4.3 : 3.500)) + '" text-anchor="middle" font-size="' + (lh > 14 ? 12 : 9.500) + '" font-weight="700" fill="#1a1a1a">' + (k === 'h' ? '毎日' : '1回きり') + '</text>';
    });
    /* 児童机：木の天板（左右も手前も画面の外へ続く）。全部出したら、つやが出る */
    s += '<path fill="#e2b87c" stroke="#59626b" stroke-width="2" d="M-5 ' + dt + 'h210v' + (PH - dt + 5) + 'H-5z"/><path stroke="#f0d2a2" stroke-width="3" d="M-5 ' + (dt + 3) + 'h210"/>' +
      '<path fill="none" stroke="#d3a566" stroke-width="1.500" d="M-5 ' + (dt + 36) + 'q100-7 210 0M-5 ' + (dt + (db - dt) * .5) + 'q110 8 210 0M-5 ' + (dt + (db - dt) * .8) + 'q100-7 210 0"/>';
    if (full) {
      var g = PH - dt, sl = function (x, w, o) { return '<path fill="#fff" opacity="' + o + '" d="M' + x + ' ' + (dt + 1) + 'h' + w + 'l-' + g * .55 + ' ' + g + 'h-' + w + 'z"/>'; };
      s += '<g class="gl"><path fill="#fff3d6" opacity=".16" d="M-5 ' + (dt + 1) + 'h210v' + g + 'H-5z"/>' + sl(120, 38, .2) + sl(170, 9, .2) + '</g>';
    }
    /* 手前：散らばったプリント（上の物から片づく） */
    var y0 = dt + 18 + 32 * z, yh = db - 4 - 38 * z - y0;
    left.sort(function (a, b) { return (a.k === 'h') - (b.k === 'h'); });   // ノートはプリントの上に重ねる（色が見えるように）
    left.concat(out).forEach(function (d, i) {
      var a = AT[i % AT.length], g = Math.floor(i / AT.length);
      s += book(d, 56 + (a[0] + g * .05) * 104, y0 + Math.min(1, a[1] + g * .06) * yh, a[2] + g * 25, z, i >= left.length, d.k === 'f' && i % 5 === 1);
    });
    var star = function (x, y, z) { return '<path class="k" d="m' + x + ' ' + (y - z) + ' ' + z * .28 + ' ' + z * .72 + ' ' + z * .72 + ' ' + z * .28 + '-' + z * .72 + ' ' + z * .28 + '-' + z * .28 + ' ' + z * .72 + '-' + z * .28 + '-' + z * .72 + '-' + z * .72 + '-' + z * .28 + ' ' + z * .72 + '-' + z * .28 + 'z"/>'; };
    if (full) s += '<g fill="#fff" stroke="#0f5ea8" stroke-width="2.5" stroke-linejoin="round">' + star(58, dt + (db - dt) * .42, 14) + star(136, dt + (db - dt) * .55, 18) + star(84, dt + (db - dt) * .8, 11) + '</g>';
    /* まだの物が多いほど、少しずつ暗くする（2こまでは暗くしない） */
    var dim = Math.min(.3, Math.max(0, q.r - 2) * .04);
    if (dim) s += '<path class="dk" fill="#1c2733" opacity="' + dim.toFixed(2) + '" d="M0 0h200v' + PH + 'H0z"/>';
    return '<svg class="room' + (full ? ' clean' : '') + '" viewBox="0 0 200 ' + PH + '" aria-hidden="true">' + s + '</svg>';
  }
  function goal(was) {
    var q = rate(), out = D.list.filter(function (d) { return d.ok && was.indexOf(key(d)) < 0; }).length;
    return '<div class="pic' + (out ? ' up' : '') + '"><div class="rt' + (q.n && !q.r ? ' zero' : '') + '"' + (q.n ? ' role="img" aria-label="' + q.n + 'この うち、あと ' + q.r + 'こ">' + dial(q.r / q.n) + '<div><i>あと</i><b>' + q.r + '<small>こ</small></b></div>' : '>') + '</div>' + room(q, was) + '</div>';
  }
  var NAME = { h: '毎日の もの', f: '1回きりの もの', t: '自分の やること' };

  /* 先生の記録（list）と、自分で足した物（todo）を1つの並びにする */
  function days(d) { return d ? Math.round((Date.parse(d) - Date.parse(D.t)) / 864e5) : null; }
  function own(x) { return { k: 't', id: x.id, n: x.n, d: x.d, left: days(x.d), ok: x.ok }; }
  function all() { return D.list.concat((D.todo || []).map(own)); }
  function near(a, b) { return (a.left == null ? 999 : a.left) - (b.left == null ? 999 : b.left); }
  function yet() { return all().filter(function (d) { return !d.ok; }).sort(near); }
  /* アプリの端に出す分：日にちの無い・まだ先の自分のやることは、端では知らせない */
  function warn() { return yet().filter(function (d) { return d.k !== 't' || (d.left != null && d.left <= 0); }); }
  /* 面の小さな絵：ごみ箱・もどす・並べ方（まだが上／できたが上・日にちが早い順／おそい順）。赤い丸＝今日・過ぎた物 */
  var SORT = 0, UP = 0, HK = '<svg class="hk" viewBox="0 0 24 24" aria-hidden="true"><path d="';
  var GOMI = HK + 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/></svg>', MODO = HK + 'M9 5 4 10l5 5M4 10h10a5 5 0 0 1 0 10h-3"/></svg>';
  var CAL = 'M2 6h12v13H2zM2 10h12M5.500 4v3M10.500 4v3M19.500 6v13', HI_D = HK + CAL + 'M17 16.500l2.500 2.500 2.500-2.500"/></svg>', HI_U = HK + CAL + 'M17 8.500 19.500 6 22 8.500"/></svg>';
  var OK_D = HK + 'M3 3.500h7v7H3zM14 7h7M3 17l2.500 3 5-6M14 17h7"/></svg>', OK_U = HK + 'M3 6l2.500 3 5-6M14 7h7M3 13.500h7v7H3zM14 17h7"/></svg>';
  var MARU = '<svg viewBox="0 0 60 34"><path d="M34 3C12 2 3 9 4 18s14 14 30 12 24-9 22-17S42 3 26 5"/></svg>';
  function hi(d) {
    if (d.ok) return '<span class="hi"><svg class="tk" viewBox="0 0 24 24" aria-hidden="true"><path d="m5 12.500 4.500 4.500L19 7.500"/></svg></span>';
    return '<span class="hi">' + (d.left != null && d.left <= 0 ? MARU : '') + '<b>' + (d.left == null ? '' : d.left === 0 ? '今日' : Number(d.d.slice(5, 7)) + '/' + Number(d.d.slice(8, 10))) + '</b></span>';
  }
  function day(d) {
    if (d.left == null) return '<span class="day one" aria-hidden="true"><b>—</b></span>';
    if (d.left === 0) return '<span class="day one now"><b>今日</b></span>';
    return '<span class="day' + (d.left < 0 ? ' now' : '') + '"><small>' + Number(d.d.slice(5, 7)) + '月</small><b>' + Number(d.d.slice(8, 10)) + '</b></span>';
  }
  function note(d) {
    if (d.ok) return '';   // 印と横線で分かる
    if (d.left == null) return d.k === 't' ? 'いつでも' : 'いつまでかは 先生に 聞いてね';
    if (d.left < 0) return -d.left + '日 すぎたよ';
    if (d.left === 0) return d.k !== 'h' ? '今日まで' : d.fg ? '次の日 出す' : '';   // 「忘」はその日だけ。次の日からは「1日 すぎたよ」
    return d.left === 1 ? 'あしたまで' : 'あと ' + d.left + '日';
  }
  /* 長い名前は字を小さくして2行に収める（マスの大きさは変えない） */
  function text(d) { var l = d.n.length > (d.k === 't' ? 9 : 11); return '<span class="tx"><strong' + (l ? ' class="l"' : '') + '>' + (l ? esc(d.n) : R(d.n)) + '</strong><span class="nt">' + note(d) + '</span></span>'; }
  function key(d) { return d.k === 't' ? 't|' + d.id : d.k + '|' + d.n + '|' + (d.k === 'h' ? d.d : d.m || ''); }
  function $(i) { return root.getElementById(i); }

  /* ---------- 面：マスの場所は、開いている間は変えない ----------
     1つの物は、まだでも終わっても同じマス。けした物のマスも、閉じるまで「もどす」として残す。
     マスの数は、開いた時の画面の高さから決める（スクロールしない）。入りきらない分は「つぎ」。
     並べ直すのは、開いた時と並べ方のボタンを押した時だけ（はじめは、まだの物が上。同じボタンをもう一度押すと上下が入れ替わる） */
  var ORD = null, PG = { h: 0, f: 0, t: 0 }, GONE = {}, ROWS = 5, F = null, ERR = '';
  function measure() {
    var H = window.innerHeight, wide = window.innerWidth > 900;
    ROWS = wide ? Math.max(3, Math.min(6, Math.floor((H - 236) / 72))) : Math.max(2, Math.min(6, Math.floor(((H - 208) / 3 - 128) / 80)));
    PH = Math.min(H - 16, 760) - 2 - 32 - 56 - 16 - 104;   // 部屋の絵の高さ＝面から、枠・見出し・数字の分を引いた残り
    $('s').style.setProperty('--rows', ROWS); $('s').style.setProperty('--h', (wide ? Math.min(H - 16, 760) : H - 16) + 'px');
  }
  function arrange() {
    ORD = { h: [], f: [], t: [] }; PG = { h: 0, f: 0, t: 0 }; GONE = {};
    all().forEach(function (d) { ORD[d.k].push(d); });
    var was = get('lbhw-ok') || [], at = function (d) { var i = was.indexOf(key(d)); return i < 0 ? 1e4 : i; };   // できた順＝この端末で✓を初めて見た順
    for (var k in ORD) ORD[k] = ORD[k].sort(function (a, b) {
      if (SORT) return near(a, b) * (UP ? -1 : 1);
      return ((a.ok ? 1 : 0) - (b.ok ? 1 : 0)) * (UP ? -1 : 1) || (a.ok ? at(b) - at(a) : near(a, b));
    }).map(key);
  }
  function card(d, fresh) {
    if (d.gone) return '<li class="c t gone"><button class="mn" data-a="back2" data-id="' + d.id + '" aria-label="' + esc(d.n) + 'を もどす"><span class="hi">' + MODO + '</span><span class="tx"><strong class="l">' + esc(d.n) + '</strong></span></button></li>';
    var cls = 'c ' + d.k + (d.ok ? ' ok' : '') + (d.ok && fresh ? ' new' : '');
    if (d.k !== 't' || SEE) return '<li class="' + cls + '"><div class="mn">' + hi(d) + text(d) + '</div></li>';
    return '<li class="' + cls + '"><button class="mn" data-tier="main" data-a="' + (d.ok ? 'undo' : 'done') + '" data-id="' + d.id + '" aria-pressed="' + d.ok + '">' + hi(d) + text(d) + '</button><button class="x" data-tier="small" data-a="del" data-id="' + d.id + '" aria-label="' + esc(d.n) + 'を すてる">' + GOMI + '</button></li>';
  }
  function col(k, map, was) {
    var o = ORD[k], n = Math.max(1, Math.ceil(o.length / ROWS)), foot = '<span class="tell">' + (k === 'h' ? '出したのに まだなら、<br>先生に 言ってね。' : '') + '</span>';
    if (PG[k] >= n) PG[k] = 0;
    if (k === 't' && SEE) foot = '<span class="tell" data-reader="teacher">見るだけです</span>';
    else if (k === 't') foot = '<button class="add" data-a="new"' + (D.todo && D.todo.length < 20 ? '' : ' disabled') + '>＋ 足す</button>';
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
    $('s').innerHTML = '<main class="sheet"><header><h1>' + R('提出') + '</h1><span>' + (D && D.name ? esc(D.name) + ' さん' : '') + '</span><p class="err" role="alert">' + msg + '</p>' + (D ? '<div class="so" role="group" aria-label="ならべかた">' + [0, 1].map(function (v) { var on = SORT === v, u = on && UP; return '<button data-a="sort" data-v="' + v + '" aria-pressed="' + on + '" aria-label="' + (v ? (u ? '日にちが おそい じゅん' : '日にちが はやい じゅん') : u ? 'できた ものが 上' : 'まだの ものが 上') + '">' + (v ? (u ? HI_U : HI_D) : u ? OK_U : OK_D) + '</button>'; }).join('') + '</div>' : '<span></span>') + '<button class="bk" data-a="back">もどる</button></header>' + body + '</main>';
  }
  function draw() {
    var map = {}, was = get('lbhw-ok') || [], list = all(), fo = root.activeElement, fk = fo && fo.getAttribute && [fo.getAttribute('data-a'), fo.getAttribute('data-id')];
    list.forEach(function (d) { map[key(d)] = d; });
    for (var g in GONE) if (!map['t|' + g]) map['t|' + g] = { k: 't', id: g, n: GONE[g].n, gone: 1 };
    list.forEach(function (d) { if (ORD[d.k].indexOf(key(d)) < 0) ORD[d.k].push(key(d)); });
    for (var k in ORD) ORD[k] = ORD[k].filter(function (q) { return map[q]; });
    frame(ERR, goal(was) + ['h', 'f', 't'].map(function (k) { return col(k, map, was); }).join(''));
    var oks = list.filter(function (d) { return d.ok; }).map(key);
    set('lbhw-ok', was.filter(function (q) { return oks.indexOf(q) >= 0; }).concat(oks.filter(function (q) { return was.indexOf(q) < 0; }).reverse()));   // 同時に見た物は、次に開いても並びが変わらないように逆に控える
    if (fk && fk[1]) Array.prototype.some.call(root.querySelectorAll('#s [data-id="' + fk[1] + '"]'), function (b) { if ((b.className === 'x') === (fk[0] === 'del')) { b.focus({ preventScroll: true }); return true; } });
  }
  /* 手書きふうの字（Klee One・OFL）。面を開いた時だけ、使う字の分だけ読む。届かなければ、いつもの字のまま */
  function pen() {
    if (document.getElementById('lbhw-font')) return;
    var l = document.createElement('link'); l.id = 'lbhw-font'; l.rel = 'stylesheet'; l.href = 'https://cdn.jsdelivr.net/npm/@fontsource/klee-one@6.0.1/600.css';
    document.head.appendChild(l);
  }
  /* 先生：選んだ児童の面を、見るだけで開く。つづけて選んだ時は、後の児童だけを出す */
  var TURN = 0;
  function see(w) {
    var my = ++TURN, say = function (m) { D = null; frame('', '<p class="msg" data-reader="teacher">' + esc(w.name) + '：' + m + '</p>'); };
    pen(); $('s').hidden = false; measure(); F = null; ERR = '';
    say('読み込み中<span class="ldots" aria-hidden="true"></span>'); $('s').focus({ preventScroll: true });
    window.LB_PLATFORM.call('homeSubmitSee', w.classKey, w.lid).then(function (v) {
      if (my !== TURN) return;
      if (!v || !v.list) return say(esc(v && v.why || '見られません。'));
      D = v; D.name = w.name; MEM = {}; set('lbhw-ok', all().filter(function (d) { return d.ok; }).map(key));   // 済んだ物の線を引く動きは出さない
      arrange(); draw();
    }, function () { if (my === TURN) say('読めませんでした。閉じてから、もう一度選んでください。'); });
  }
  function sheet() {
    if (SEE) { if (window.LB_SUBMIT_WANT && window.LB_SUBMIT_WANT.lid) see(window.LB_SUBMIT_WANT); return; }
    pen();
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
    if (SEE && a !== 'sort' && a !== 'page') return;
    keep();
    if (a === 'sort') { var v = Number(b.getAttribute('data-v')); if (v === SORT) UP = UP ? 0 : 1; else { SORT = v; UP = 0; } arrange(); draw(); }
    else if (a === 'page') { PG[id]++; draw(); }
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
  function fold() { WANT = false; TURN++; $('w').hidden = true; $('s').hidden = true; F = null; place(); }
  /* つまみ：まだの物がある時だけ。下にアプリの押せる物があれば隠す */
  function place() {
    if (SEE || !$('w').hidden || !$('s').hidden) return;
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
  function later() { mount(); if (window.LB_SUBMIT_WANT) sheet(); if (!SEE) setTimeout(ask, window.LB_SUBMIT_WAIT != null ? window.LB_SUBMIT_WAIT : HOME ? 300 : 1500 + Math.random() * 2500); }
  if (document.readyState === 'complete') later(); else window.addEventListener('load', later);
})();
