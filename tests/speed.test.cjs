// node tests/speed.test.cjs — ホームを開く1回で、GAS のサービスを何回往復するかを数える（秒は手元で測れないので回数で見る）
//   node tests/speed.test.cjs --count  数だけ出す（直す前後を比べる）
// 決まり：-/principles/gas-concurrency.md。上限を越えたら、足した処理が往復を増やしている
const assert = require('assert'), fs = require('fs'), path = require('path'), vm = require('vm'), crypto = require('crypto');
const { makeSS } = require('./sheet-mock.cjs');
const S = path.join(__dirname, '..', 'src', 'server');
const FILES = ['Sheets.gs', 'Base.gs', 'Stores.gs', 'Move.gs', 'Pseudo.gs', 'Catalog.gs', 'LbSession.gs', 'Facts.gs', 'Alerts.gs', 'Directives.gs', 'Telemetry.gs', 'Tuning.gs', 'Export.gs', 'Pages.gs', 'Home.gs'];
const CODE = FILES.map(f => fs.readFileSync(path.join(S, f), 'utf8')).join('\n') + '\n;this.LbHome=LbHome;this.LbPages=LbPages;this.Base=Base;this.LbDirectives=LbDirectives;';
const TEACHER = 'sensei@edu.nishi.or.jp', KID = 'k3-1-5@kyoiku.edu.nishi.or.jp';
let n = 0; const t = (name, fn) => { fn(); n++; console.log('ok', name); };

/** 全校（6学年×3学級×30人）の BASEシート */
function school() {
  const W = { hub: makeSS('hub'), cache: {}, props: {}, c: {} }, h = W.hub, put = (name, rows) => rows.forEach(r => (h.sheets[name] || h.insertSheet(name)).v.push(r));
  const kids = [];
  for (let g = 1; g <= 6; g++) for (let c = 1; c <= 3; c++) for (let i = 1; i <= 30; i++) kids.push([`k${g}-${c}-${i}@kyoiku.edu.nishi.or.jp`, g, c, i, '姓' + i, '名' + i, `L${g}${c}${i}`]);
  put('roster', [['メール', '学年', '組', '番号', '姓', '名', '学習者ID'], ...kids]);
  put('teachers', [['メール', '姓', '名', '学年', '組'], [TEACHER, '田中', '先生', 3, 1]]);
  put('links', [['id', 'title', 'sub', 'url', 'x', 'color'], ['kuku', '', '', 'https://script.google.com/macros/s/a/exec', '', 'mint']]);
  put('pages', [['キー', 'URL', '色', '補足', '更新'], ['toi-board', 'https://script.google.com/macros/s/b/exec', '', '', '']]);
  put('class_pages', [['学級', 'ページ', '公開', '更新', '教師'], ['3-1', 'kanzi', false, '', '']]);
  put('now_learning', [['学級', 'ページ', '順', 'から', 'まで', '更新', '教師', '場面'], ['3-1', 'tamath-kuku', 1, '', '', '', '', '']]);
  for (const s of ['class_order', 'class_colors', 'class_styles', 'class_rows']) put(s, [['学級', 'ページ', 'x', 'x', 'x'], ['3-1', 'kanzi', s === 'class_order' ? 'kanzi' : s === 'class_colors' ? 'mint' : 'l', '', '']]);
  const cat = { app: 'tamath', title: '算数TA', version: 1, skills: [{ key: 'math/7', label: '7の段' }], directives: ['weight'] };
  put('catalog', [['app', 'version', 'title', 'updated', 'json'], ['tamath', 1, '算数TA', '', JSON.stringify(cat)]]);
  put('now3', [['学級', '順', 'key', 'kind', 'lids', 'app', 'skill', 'ev', 'week'], ...[1, 2, 3].map(i => ['3-1', i, 'k' + i, 'klass', Array.from({ length: 8 }, (_, j) => 'L31' + (j + i)).join(','), 'tamath', 'math/7', '{}', '2026-11-02'])]);
  return W;
}
/** 1回の実行（新しい文脈。一時保存・プロパティ・シートは残る） */
function run(W, user) {
  const c = W.c = { cache: 0, bytes: 0, props: 0, sheet: 0 }, hub = Object.create(W.hub);
  hub.getSheetByName = name => {
    const sh = W.hub.getSheetByName(name); if (!sh) return null;
    const o = Object.create(sh), read = v => { c.sheet++; if (W.onRead) W.onRead(name); return v; };
    o.getDataRange = () => { const r = sh.getDataRange(); return Object.assign({}, r, { getValues: () => read(r.getValues()) }); };
    o.getRange = (...a) => { const r = sh.getRange(...a), g = r.getValues; if (g) r.getValues = () => read(g()); return r; };
    return o;
  };
  hub.getOwner = () => ({ getEmail: () => 'owner@edu.nishi.or.jp' });
  const store = W.cache, got = v => { c.cache++; c.bytes += Buffer.byteLength(JSON.stringify(v) || ''); return v; };
  const ctx = {
    console: { log() {}, error(m) { throw new Error('失敗が起きた: ' + m); } },
    Session: { getActiveUser: () => ({ getEmail: () => user }), getEffectiveUser: () => ({ getEmail: () => 'owner@edu.nishi.or.jp' }), getScriptTimeZone: () => 'Asia/Tokyo' },
    CacheService: { getScriptCache: () => ({ get: k => got(k in store ? store[k] : null), put: (k, v) => { c.cache++; store[k] = String(v); }, remove: k => { c.cache++; delete store[k]; },
      getAll: ks => { const o = {}; ks.forEach(k => { if (k in store) o[k] = store[k]; }); return got(o); }, putAll: m => { c.cache++; Object.assign(store, m); }, removeAll: ks => { c.cache++; ks.forEach(k => delete store[k]); } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => { c.props++; return k in W.props ? W.props[k] : null; }, setProperty: (k, v) => { c.props++; W.props[k] = v; }, getProperties: () => ({ ...W.props }) }) },
    LockService: { getScriptLock: () => ({ waitLock() {}, tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: { getActiveSpreadsheet: () => hub, openById: () => hub },
    LB_LOADER: { repo: 'sankisuguya-create/learning-base', ver: () => 'abc1234' },
    Utilities: { getUuid: () => crypto.randomUUID(), formatDate: (d, tz, f) => { const s = new Date(d.getTime() + 9 * 3600e3).toISOString(); return f === 'yyyy' ? s.slice(0, 4) : f === 'M' ? String(+s.slice(5, 7)) : s.slice(0, 10); } }
  };
  vm.createContext(ctx); vm.runInContext(CODE, ctx);
  return ctx;
}
const boot = (W, user) => { const o = run(W, user).LbHome.API.boot({}); return JSON.parse(JSON.stringify(o)); };
const show = (label, c) => console.log(label.padEnd(14), 'シートを読む', String(c.sheet).padStart(3), '／一時保存の往復', String(c.cache).padStart(4), '／一時保存から読む量', String(Math.round(c.bytes / 1024)).padStart(6) + 'KB', '／プロパティ', c.props);

if (process.argv.includes('--count')) {
  const W = school(); boot(W, TEACHER); show('先生（初回）', W.c); boot(W, TEACHER); show('先生（2回目）', W.c);
  boot(W, KID); show('児童（学級の1人目）', W.c); boot(W, KID); show('児童（2人目から）', W.c);
  process.exit(0);
}

t('先生のホーム：名簿は1回の実行で1度だけ読む（直す前：一時保存と64往復・約3.4MB、シート11枚）', () => {
  const W = school(), first = boot(W, TEACHER), second = boot(W, TEACHER);
  assert.ok(W.c.cache <= 4, '一時保存の往復 ' + W.c.cache);
  assert.ok(W.c.bytes < 200 * 1024, '読む量 ' + W.c.bytes);
  assert.ok(W.c.sheet <= 3, 'シート ' + W.c.sheet);
  assert.deepStrictEqual(second, first, '控えから返しても中身は同じ');
  assert.strictEqual(first.members.length, 30); assert.strictEqual(first.now3.length, 3); assert.strictEqual(first.now3[0].names[0], '姓1 名1');
  assert.strictEqual(first.settings.publish.kanzi, false); assert.ok(first.links['toi-board'].url && first.links.kuku.color === 'mint');
});
t('児童のホーム：2人目からはシートを読まない（直す前：1人ずつ8枚）', () => {
  const W = school(), a = boot(W, KID), b = boot(W, 'k3-1-6@kyoiku.edu.nishi.or.jp');
  assert.strictEqual(W.c.sheet, 0); assert.ok(W.c.cache <= 4, String(W.c.cache));
  assert.deepStrictEqual(b.settings, a.settings); assert.strictEqual(b.learner.name, '姓6 名6');
  assert.notStrictEqual(JSON.stringify(boot(W, 'k4-2-1@kyoiku.edu.nishi.or.jp').settings), JSON.stringify(a.settings), '別の学級の設定は混ざらない');
});
t('先生が画面で変えた設定は、次に開いた児童からすぐ届く（控えの5分を待たない）', () => {
  const W = school(); boot(W, KID);
  run(W, TEACHER).LbHome.API.setPublish('3-1', 'kanzi', true);
  assert.strictEqual(boot(W, KID).settings.publish.kanzi, true);
  run(W, TEACHER).LbHome.API.setNow('3-1', [{ page: 'kanzi' }]);
  assert.strictEqual(boot(W, KID).settings.now[0].page, 'kanzi');
  run(W, TEACHER).LbHome.API.setColor('3-1', 'kanzi', 'blue');
  assert.strictEqual(boot(W, KID).settings.colors.kanzi, 'blue');
  run(W, 'owner@edu.nishi.or.jp').LbHome.API.setLink('toi-board', 'https://script.google.com/macros/s/new/exec');
  assert.match(boot(W, KID).links['toi-board'].url, /new/);
});
t('児童がシートを読んでいる間に先生が変えても、古い内容の控えは残らない', () => {
  const W = school(); let done = false;
  W.onRead = name => { if (name !== 'class_rows' || done) return; done = true; const c = W.c; run(W, TEACHER).LbHome.API.setPublish('3-1', 'kanzi', true); W.c = c; };
  assert.strictEqual(boot(W, KID).settings.publish.kanzi, false, 'この児童は変わる前に読んだ');
  assert.ok(done);
  assert.strictEqual(boot(W, KID).settings.publish.kanzi, true);
});
t('シートを手で直した時：保存を消せば（lbReload・lbSetup）すぐ届く', () => {
  const W = school(); boot(W, KID);
  W.hub.sheets.class_pages.v[1][2] = true;
  run(W, 'owner@edu.nishi.or.jp').Base.clearCache();
  assert.strictEqual(boot(W, KID).settings.publish.kanzi, true);
});
t('転入・転出を入れた直後は、同じ実行の中でも新しい名簿を返す', () => {
  const W = school(), api = run(W, TEACHER).LbHome.API; api.boot({});
  const r = api.addLearner('3-1', { no: 31, sei: '転入', mei: '生', date: new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 10) });
  assert.ok(r.members.some(x => x.name === '転入 生') || r.moves.some(x => x.name === '転入 生'));
});
console.log('speed ' + n + ' 件 ok');
