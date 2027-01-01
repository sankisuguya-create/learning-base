// node tests/submit.test.cjs — 宿題チェックの記録から、本人の分だけを返す（src/server/Submit.gs）。データは架空
const assert = require('assert'), { loadPure } = require('./lb-load.cjs');
const T = '2026-12-21', ME = '00000002@kyoiku.edu.nishi.or.jp';
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };
function sheets(over) {
  return Object.assign({
    名簿: [['メールアドレス', '学年', '組', '番号', '氏名'], ['00000001@kyoiku.edu.nishi.or.jp', 3, 1, 1, 'あ'], [ME, 3, 1, 2, 'い'], ['', 3, 1, 3, 'う'], ['00000004@kyoiku.edu.nishi.or.jp', 3, 1, 4, 'え']],
    日の品目: [['日付', '枠', '名前'], ['2026-12-10', 1, '漢字ドリル'], ['2026-12-18', 1, '漢字ドリル'], ['2026-12-18', 2, '計算ドリル'], ['2026-12-21', 1, '漢字ドリル'], ['2026-12-21', 2, '計算ドリル'], ['2026-12-22', 1, '漢字ドリル']],
    記録: [['日付', '番号'], ['2026-12-10', 1, '○ 8:01'], ['2026-12-10', 3, '○'], ['2026-12-10', 4, '○'],
      ['2026-12-18', 1, '○ 8:01', '○ 8:01'], ['2026-12-18', 2, '○ 8:01', '忘'], ['2026-12-18', 3, '○', '○'], ['2026-12-21', 1, '○ 8:01', ''], ['2026-12-21', 2, '*○', ''], ['2026-12-21', 3, '○', '○']],
    未チェック: [['日付']], 欠席: [['日付', '番号']], 免除: [['開始日', '終了日', '番号', '枠', 'メモ']],
    一回の提出物: [['ID'], ['a', '保健カード', '2026-12-18', '', '2026-12-01', '', '', '1,3', ''], ['b', '読書カード', '2026-12-24', '', '2026-12-01', '', '', '1,2', ''], ['c', '裏方', '2026-12-18', '', '2026-12-01', '2026-12-19', '', '1', ''],
      ['d', '古い', '2026-12-13', '', '2026-12-01', '', '', '1', ''], ['e', 'ぎりぎり', '2026-12-14', '', '2026-12-01', '', '', '1', ''], ['f', '対象外', '2026-12-24', '', '2026-12-01', '', '', '1', '2'], ['g', '去年度', '', '', '2026-03-01', '', '', '', ''], ['h', '〆切なし', '', '', '2026-12-01', '', '', '', '']]
  }, over || {});
}
let reads = 0, hub = null; const { makeSS } = require('./sheet-mock.cjs');
function world(sh, who, list) {
  const store = world.store = {}; reads = 0; hub = hub || makeSS('hub');
  const ss = { getSheetByName: k => sh[k] && { getLastRow: () => sh[k].length, getRange: (r, c, nr, nc) => (reads++, { getValues: () => Array.from({ length: nr }, (_, i) => Array.from({ length: nc }, (_, j) => (sh[k][r - 1 + i] || [])[c - 1 + j] ?? '')) }) } };
  return loadPure(['Submit.gs'], {
    CacheService: { getScriptCache: () => ({ get: k => store[k] ?? null, put: (k, v) => { store[k] = v; } }) }, SpreadsheetApp: { openById: () => ss }, LockService: { getScriptLock: () => ({ waitLock() {}, releaseLock() {} }) },
    LbStores: { ofApp: () => list || [{ app: 'homework', unit: '', id: 'X'.repeat(30) }] },
    Base: { me: () => who || { role: 'child', email: ME, child: { grade: 3, cls: '1', no: 2, mei: 'はなこ', lid: 'L2' } }, hub: () => hub, classKey: (g, c) => g + '-' + c },
    Utilities: { formatDate: d => (d.getTime() > Date.now() - 5000 ? T : new Date(d.getTime() + 9 * 3600e3).toISOString().slice(0, 10)) }, PropertiesService: { getScriptProperties: () => ({ getProperty: k => world.props[k] ?? null, setProperty: (k, v) => { world.props[k] = v; } }) }, LB_LOADER: { repo: 'x/y', ver: () => 'v1' }
  }).LbSubmit;
}
world.props = {};
const names = r => Array.from(r.list).map(x => x.n + (x.ok ? '○' : '−') + (x.left == null ? '' : x.left));
t('宿題は、まだの分を日ごとに全部と、一番新しい日の分。〆切から7日まで。裏方・対象外・昨年度は出さない', () => {
  assert.deepStrictEqual(names(world(sheets()).submitMine()), ['計算ドリル−-3', '漢字ドリル○0', '保健カード−-3', '読書カード○3', 'ぎりぎり−-7', '〆切なし−']);
});
t('裏方へ移った物は、出した児童にだけ3日残る。まだの児童・対象外の児童には出ない', () => {
  const see = (end, ok, na) => names(world(sheets({ 一回の提出物: [['ID'], ['a', '漢字の直し', '2026-12-22', '', '2026-12-17', end, '', ok, na]] })).submitMine()).filter(x => x.startsWith('漢字の'));
  assert.deepStrictEqual(see('2026-12-18', '2', '1,3,4'), ['漢字の直し○1']); assert.deepStrictEqual(see('2026-12-17', '2', '1,3,4'), []);
  assert.deepStrictEqual(see('2026-12-20', '1', '3,4'), []); assert.deepStrictEqual(see('', '', '2,3,4'), []); assert.deepStrictEqual(see('', '', '1,3,4'), ['漢字の直し−1']);
});
t('「忘」の印は、その日のその宿題だけに付く。前の分を出したら、その行は消える', () => {
  const fg = s => Array.from(world(s).submitMine().list).filter(x => x.fg).map(x => x.n + x.d);
  const mark = (s, d, i, v) => { s.記録.find(r => r[0] === d && r[1] === 2)[i] = v; return s; };
  assert.deepStrictEqual(fg(sheets()), ['計算ドリル2026-12-18']);
  assert.deepStrictEqual(fg(mark(sheets(), '2026-12-21', 3, '*忘 8:10')), ['計算ドリル2026-12-18', '計算ドリル2026-12-21']);
  const calc = s => names(world(s).submitMine()).filter(x => x.startsWith('計算')), two = () => mark(sheets(), '2026-12-21', 3, '△');
  assert.deepStrictEqual(calc(two()), ['計算ドリル−-3', '計算ドリル−0'], 'まだの分は日ごとに1行');
  const s = mark(two(), '2026-12-18', 3, '○ 8:20'); assert.deepStrictEqual(fg(s), []); assert.deepStrictEqual(calc(s), ['計算ドリル−0']);
});
t('学級の半分にチェックが付くまで、その日の宿題は「まだ」にしない', () => {
  const s = sheets(); s.記録 = s.記録.filter(r => r[0] !== '2026-12-21').concat([['2026-12-21', 1, '○', '○']]);
  assert.ok(names(world(s).submitMine()).includes('漢字ドリル○-3'));
});
t('欠席・免除・チェックできなかった日・転入の前は出さない', () => {
  const calc = s => names(world(s).submitMine()).some(x => x.startsWith('計算'));
  assert.ok(calc(sheets()));
  const rest = sheets(); rest.記録.find(r => r[0] === '2026-12-18' && r[1] === 2)[3] = '休'; assert.ok(!calc(rest));
  assert.ok(!calc(sheets({ 免除: [[''], ['', '', 2, 2, '']] })));
  assert.ok(!calc(sheets({ 未チェック: [[''], [new Date('2026-12-18T00:00:00+09:00')]] })));
  assert.ok(!names(world(sheets(), { role: 'child', email: ME, child: { grade: 3, cls: '1', no: 2, moveIn: '2026-12-19' } }).submitMine()).some(x => x.startsWith('計算')));
});
t('本人の分だけ：引数で番号を渡しても無視し、返す中に番号・メール・ほかの児童の名前が無い', () => {
  const r = world(sheets()).submitMine(4), j = JSON.stringify(r);
  assert.ok(r.list.some(x => x.ok)); assert.ok(!/00000|"no"|"na"|"kids"|"fg":\[/.test(j), j);
});
t('先生・名簿にいない児童・登録なしには null。メールの無い行は、学年・組・番号が同じ時だけ当てる', () => {
  const kid = (o, e) => ({ role: 'child', email: e || 'z@z', child: Object.assign({ grade: 3, cls: '1', no: 9 }, o) });
  assert.strictEqual(world(sheets(), { role: 'teacher' }).submitMine(), null);
  assert.strictEqual(world(sheets(), kid({ no: 4 })).submitMine(), null, '番号だけ同じで、メールが違う児童には出さない');
  assert.strictEqual(world(sheets(), kid({ no: 3, cls: '2' })).submitMine(), null);
  assert.ok(world(sheets(), kid({ no: 3 })).submitMine());
  assert.strictEqual(world(sheets(), null, []).submitMine(), null);
});
t('学級で1回だけ読む：2人目は一時保存から', () => { const L = world(sheets()); L.submitMine(); const a = reads; assert.ok(a <= 7, String(a)); L.submitMine(); assert.strictEqual(reads, a); });
t('登録が無ければページに何も足さない。あれば版を固定した1行だけ', () => {
  const out = () => { const o = { h: '', append(x) { o.h += x; return o; } }; return o; };
  assert.strictEqual(world(sheets(), null, []).attach(out()).h, '');
  assert.match(world(sheets()).attach(out()).h, /^<script async charset="utf-8" src="https:\/\/cdn\.jsdelivr\.net\/gh\/x\/y@v1\/web\/submit\.js"><\/script>$/);
});
t('ホームのボタンは、宿題チェックの名簿にある学級だけ。シートは開かずに決める', () => {
  world.props = {}; const L = world(sheets()); assert.ok(L.onFor('5-2'), '一度も読んでいなければ出す'); L.submitMine(); const a = reads; assert.ok(L.onFor('3-1') && !L.onFor('5-2')); assert.strictEqual(reads, a);
  assert.ok(!world(sheets(), null, []).onFor('3-1')); const W = world(sheets(), null, [{ unit: '5-2', id: 'Y' }]); assert.ok(W.onFor('5-2') && !W.onFor('3-1'));
});
t('やること：足す・できた・戻す・けす。書いた字は日付や数式に化けない。送り直しても1件', () => {
  hub = null; const L = world(sheets()), v = () => Array.from(L.submitMine().todo).map(x => x.n + '|' + x.d + '|' + x.ok), id = 'abcd12345';
  L.submitTodo('add', { id, n: ' 3-1 ', d: '2026-12-22' }); L.submitTodo('add', { id, n: '3-1', d: '2026-12-22' });
  assert.deepStrictEqual(v(), ['3-1|2026-12-22|false']); assert.strictEqual(hub.sheets.child_todo.v[1][1], '3-1');
  L.submitTodo('add', { id: 'efgh12345', n: '=1+1', d: '2020-01-01' }); assert.deepStrictEqual(v()[1], '1+1||false', '式にしない・昔の日は無し');
  L.submitTodo('done', { id }); assert.ok(v()[0].endsWith('true')); L.submitTodo('undo', { id }); assert.ok(v()[0].endsWith('false'));
  L.submitTodo('del', { id }); assert.strictEqual(v().length, 1); world.store = {};
  assert.throws(() => L.submitTodo('add', { id: 'zzzz12345', n: '  ' })); assert.throws(() => L.submitTodo('drop', { id }));
});
t('やること：ほかの児童の物は見えず、変えられない。先生からは書けない。1人20件まで。古い物は次に書いた時に消える', () => {
  hub = null; const me = world(sheets()), kid = { role: 'child', email: '00000001@kyoiku.edu.nishi.or.jp', child: { grade: 3, cls: '1', no: 1, lid: 'L1' } };
  me.submitTodo('add', { id: 'mine12345', n: 'ひみつ' }); const other = world(sheets(), kid);
  assert.strictEqual(other.submitMine().todo.length, 0); ['done', 'del', 'add'].forEach(op => assert.throws(() => other.submitTodo(op, { id: 'mine12345', n: 'x' })));
  assert.throws(() => world(sheets(), { role: 'teacher' }).submitTodo('add', { id: 'aaaa12345', n: 'x' }));
  hub.sheets.child_todo.v.push(['old123456', '3-1', 1, 'L1', 'ふるい', '2026-12-10', '2026-12-01', ''], ['old223456', '3-1', 1, 'L1', 'すんだ', '', '2026-12-01', '2026-12-12']);
  for (let i = 0; i < 20; i++) other.submitTodo('add', { id: 'many' + (10000 + i), n: 'や' + i }); assert.throws(() => other.submitTodo('add', { id: 'many99999', n: 'x' }), /いっぱい/);
  assert.ok(!JSON.stringify(hub.sheets.child_todo.v).includes('ふるい') && !JSON.stringify(hub.sheets.child_todo.v).includes('すんだ')); assert.ok(JSON.stringify(hub.sheets.child_todo.v).includes('ひみつ'));
});
t('先生が見る：その児童の面と同じ中身。出せない時は理由。先生が見ても何も書かない', () => {
  hub = null; world(sheets()).submitTodo('add', { id: 'look12345', n: '音読', d: '' }); const was = JSON.stringify(hub.sheets.child_todo.v), c = { grade: 3, cls: '1', no: 2, mei: 'はなこ', lid: 'L2', mail: ME };
  const L = world(sheets(), { role: 'teacher' }), r = L.see(c); assert.strictEqual(JSON.stringify(r), JSON.stringify(world(sheets()).submitMine())); assert.strictEqual(r.todo.length, 1); assert.strictEqual(JSON.stringify(hub.sheets.child_todo.v), was);
  assert.match(L.see(Object.assign({}, c, { mail: 'x@x' })).why, /名簿に見つかりません/); assert.match(world(sheets(), { role: 'teacher' }, []).see(c).why, /homework の行/);
  assert.match(world({ get 名簿() { throw new Error('x'); } }, { role: 'teacher' }).see(c).why, /開けません/);
});
console.log(n + ' 件 ok');
