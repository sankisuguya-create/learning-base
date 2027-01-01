// submit.js の見本のための GAS の代わり（架空のデータ）。?s=yet|late|few|near|lots|done|none|many ・ ?empty=1 ・ ?slow=ミリ秒 ・ ?err=1
(function () {
  var q = new URLSearchParams(location.search), s = q.get('s') || 'yet', D = function (n) { return new Date(Date.now() + 9 * 3600e3 + n * 864e5).toISOString().slice(0, 10); };
  var L = [['漢字ドリル', 'h', 0, 1], ['計算ドリル', 'h', 0, 0], ['連絡帳', 'h', 0, 1], ['保健カード', 'f', -3, 0], ['読書カード', 'f', 2, 1], ['社会のプリント', 'f', 3, 0], ['懇談の希望', 'f', -1, 1]];
  if (s === 'few') L.forEach(function (x, i) { x[3] = i ? 0 : 1; }); if (s === 'near') L.forEach(function (x, i) { x[3] = i === 5 ? 0 : 1; });
  if (s === 'late') { L[1][4] = 1; L[2][3] = 0; L.unshift(['計算ドリル', 'h', -2, 0]); }   // 忘・前の日の分
  if (s === 'lots') { L.forEach(function (x) { x[3] = 0; }); for (var j = 1; j < 6; j++) L.push(['プリント ' + j, 'f', j, 0]); }
  if (s === 'many') for (var i = 1; i < 6; i++) L.push(['とても長い名前の提出物で字があふれないかを見る ' + i, 'f', i, i % 2]);
  var todo = s === 'done' ? [] : [{ id: 'demotodo1', n: '音読を 3回', d: D(1), ok: false }, { id: 'demotodo2', n: '図書の本を かえす', d: '', ok: true }];
  if (s === 'many') for (i = 0; i < 9; i++) todo.push({ id: 'manytodo' + i, n: 'やることの長い名前を二十字まで書く' + i, d: '', ok: false });
  var v = s === 'none' ? null : { t: D(0), name: 'はなこ', list: q.get('empty') ? [] : L.map(function (x) { return { n: x[0], k: x[1], d: D(x[2]), left: x[2], ok: s === 'done' || !!x[3], fg: x[4] }; }), todo: todo };
  window.CALLS = 0; window.LB_SUBMIT_DEMO = v;
  function make(ok, ng) { return { withSuccessHandler: function (f) { return make(f, ng); }, withFailureHandler: function (g) { return make(ok, g); }, lbCall: function (m, f, a) {
    window.CALLS++;
    if (f === 'submitTodo') (window.SENT = window.SENT || []).push(a);
    setTimeout(function () { if (window.FAIL || q.get('err')) ng(new Error('x')); else ok(f === 'submitTodo' ? [] : v); }, Number(q.get('slow')) || 50);
  } }; }
  window.google = { script: { run: make() } };
})();
