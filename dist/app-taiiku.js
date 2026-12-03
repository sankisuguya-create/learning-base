// dist/app-taiiku.js — 教科 taiiku のサーバーのコード（tools/bundle.cjs が作る。直接直さない）
// ===== アプリ taiiku（sankisuguya-create/taiiku@7ed6e4a） =====
LB_MODULES["taiiku"] = (function () { try { return (function () {
var LB_APP_REPO = "sankisuguya-create/taiiku";
var LB_APP_COMMIT = "7ed6e4adb4352e066875647bb014aa32aa67e066";
var LB_RESOLVE_ = function (n) { return /^[A-Za-z][A-Za-z0-9]*$/.test(n) ? eval('typeof ' + n + " === 'function' ? " + n + ' : undefined') : undefined; };
// --- gas/Taiiku.js ---
// 体育のページ（学習BASE の中で動く）。learning-base の tools/bundle.cjs がこのファイルを関数に包み、
// apps.lock.json の files（taiiku/board・taiiku/vault など）を LB_FILES に入れて渡す。約束は learning-base の docs/add-app.md。
//   …/exec?app=taiiku                         ラインポートボールの作戦ボード
//   …/exec?app=taiiku&page=board              同じ
//   …/exec?app=taiiku&page=vault&tech=daijou  動きの教材（跳び箱の台上前転）。tech は技（省くとページの最初の技）
// 単元・動きごとの表示／非表示は、学習BASE の目録（catalog/pages.json）の1ページ＝1つの動きとし、先生の画面の「公開」で切り替える。
// 名簿・記録は使わない（作戦の保存は、その端末のブラウザの中だけ）。
var TAIIKU_PAGES = {
  board:     { file: 'taiiku/board',     title: 'ラインポートボール 作戦ボード' },
  vault:     { file: 'taiiku/vault',     title: '跳び箱の動き',   techs: ['kaikyaku', 'kakaekomi', 'daijou'] },
  roll:      { file: 'taiiku/roll',      title: 'マットの動き',   techs: ['sit', 'tuck', 'zenten'] },
  cartwheel: { file: 'taiiku/cartwheel', title: '側方倒立回転の動き' },
  chestpass: { file: 'taiiku/chestpass', title: 'チェストパスの動き' },
  jumprope:  { file: 'taiiku/jumprope',  title: '縄跳びの動き',   techs: ['mae', 'kake', 'kick', 'kousa', 'aya', 'niju'] }
};

function doGet(e) {
  var p = (e && e.parameter) || {};
  var key = String(p.page || 'board');
  var pg = TAIIKU_PAGES.hasOwnProperty(key) ? TAIIKU_PAGES[key] : TAIIKU_PAGES.board;
  var html = (typeof LB_FILES !== 'undefined' && LB_FILES[pg.file]) || '';
  if (!html) return HtmlService.createHtmlOutput('<p>いまは ひらけません。</p>').setTitle(pg.title);
  html = String(html);
  var tech = String(p.tech || '');
  if (pg.techs && pg.techs.indexOf(tech) >= 0) html += taiikuPickTech_(tech); // 目録の1ページ＝1つの技：その技で開き、技の切り替えボタンは隠す
  return HtmlService.createHtmlOutput(html)
    .setTitle(pg.title)
    .addMetaTag('viewport', 'width=device-width, initial-scale=1');
}

function taiikuPickTech_(tech) {
  return '<style>#techs{display:none}</style><script>(function(){var n=0,iv=setInterval(function(){var b=document.getElementById("tech-' + tech +
    '");if(b){b.click();clearInterval(iv);}else if(++n>100){clearInterval(iv);}},100);})();<\/script>';
}

return {
  "doGet": (typeof doGet === 'function' ? doGet : undefined)
};
})(); } catch (e) { console.error("アプリ taiiku を読み込めません: " + (e && e.message || e)); return { broken: String(e && e.message || e) }; } })();
