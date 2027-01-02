// dist/app-taiiku.js — 教科 taiiku のサーバーのコード（tools/bundle.cjs が作る。直接直さない）
// ===== アプリ taiiku（sankisuguya-create/taiiku@08338a3） =====
LB_MODULES["taiiku"] = (function () { try { return (function () {
var LB_APP_REPO = "sankisuguya-create/taiiku";
var LB_APP_COMMIT = "08338a35adb097055ecb8024d3d43c2b289bda5d";
var LB_RESOLVE_ = function (n) { return /^[A-Za-z][A-Za-z0-9]*$/.test(n) ? eval('typeof ' + n + " === 'function' ? " + n + ' : undefined') : undefined; };
// --- server/Taiiku.js ---
// 体育のページ（学習BASE の中で動く）。learning-base の tools/bundle.cjs がこのファイルを関数に包み、
// apps.lock.json の files（taiiku/board・taiiku/vault など）を LB_FILES に入れて渡す。約束は learning-base の docs/add-app.md。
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
  roll:      { file: 'taiiku/roll',      title: 'マットの動き',   techs: ['sit', 'tuck', 'zenten'] },
  cartwheel: { file: 'taiiku/cartwheel', title: '側方倒立回転の動き' },
  chestpass: { file: 'taiiku/chestpass', title: 'チェストパスの動き' },
  jumprope:  { file: 'taiiku/jumprope',  title: '縄跳びの動き',   techs: ['mae', 'kake', 'kick', 'kousa', 'aya', 'niju'] },
  longrope:  { file: 'taiiku/longrope',  title: '大なわ 八の字とび', techs: ['jumper', 'turner'] }
};

function doGet(e) {
  var p = (e && e.parameter) || {};
  var key = String(p.page || 'board');
  var pg = TAIIKU_PAGES.hasOwnProperty(key) ? TAIIKU_PAGES[key] : TAIIKU_PAGES.board;
  var html = (typeof LB_FILES !== 'undefined' && LB_FILES[pg.file]) || '';
  if (!html) return HtmlService.createHtmlOutput('<p>いまは ひらけません。</p>').setTitle(pg.title);
  html = String(html);
  var sc = taiikuScene_(pg, p); // 場面と表示の段階（lib/scene.js がページの中で使う）
  if (sc) html = '<script>window.__SCENE=' + JSON.stringify(sc).replace(/</g, '\\u003c') + ';<\/script>' + html;
  return HtmlService.createHtmlOutput(html)
    .setTitle(pg.title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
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
  "doGet": (typeof doGet === 'function' ? doGet : undefined)
};
})(); } catch (e) { console.error("アプリ taiiku を読み込めません: " + (e && e.message || e)); return { broken: String(e && e.message || e) }; } })();
