// dist/app-taiiku.js — 教科 taiiku のサーバーのコード（tools/bundle.cjs が作る。直接直さない）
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
