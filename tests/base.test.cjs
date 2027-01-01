// node tests/base.test.cjs
const assert = require('assert');
const { load } = require('./gas-mock.cjs');
let n = 0;
const J = x => JSON.stringify(x);
const same = (a, b) => assert.strictEqual(JSON.stringify(a), JSON.stringify(b));   // vm の別世界の配列も比べられるように
function t(name, fn) { fn(); n++; console.log('ok', name); }

const NEW_ROSTER = [
  ['メール', '学年', '組', '番号', '姓', '名', 'せい', 'めい'],
  ['12345678@kyoiku.edu.nishi.or.jp', 3, 1, 5, '田中', 'はなこ', 'たなか', 'はなこ'],
  ['22222222@kyoiku.edu.nishi.or.jp', 3, '2組', 1, '佐藤', '空', 'さとう', 'そら'],
  ['33333333@kyoiku.edu.nishi.or.jp', 3, '１', 2, '', '', '', ''],          // 名前なし
];
// 他の検査が名簿に学習者IDを書き足すので、まっさらな写しを先に取っておく
const PRISTINE_DATA = JSON.stringify(NEW_ROSTER);
const PRISTINE = () => JSON.parse(PRISTINE_DATA);
const OLD_ROSTER = [
  ['email', '学年', '組', '番号', '氏名'],
  ['12345678@KYOIKU.edu.nishi.or.jp', 3, 1, 5, '田中　はなこ'],
  ['email', '学年', '組', '番号', '氏名'],                                    // 縦積みで混ざった見出し
  ['44444444@kyoiku.edu.nishi.or.jp', 3, 1, 6, 'ジョン'],
  ['12345678@kyoiku.edu.nishi.or.jp', 3, 1, 5, '重複'],
];
const TEACHERS = [
  ['メール', '姓', '名', 'せい', 'めい', '学年', '組'],
  ['na@edu.nishi.or.jp', '西', '先生', 'にし', 'せんせい', 3, 1],
  ['na@edu.nishi.or.jp', '西', '先生', 'にし', 'せんせい', 4, ''],
  ['shien@example.jp', '支援', '員', '', '', '', ''],
  ['kocho@edu.nishi.or.jp', '', '', '', '', 0, ''],
];

t('年度：3/31 と 4/1 の境目（JST）', () => {
  const { Base } = load();
  assert.strictEqual(Base.fyOf(new Date('2027-03-31T23:59:00+09:00')), 2026);
  assert.strictEqual(Base.fyOf(new Date('2027-04-01T00:00:00+09:00')), 2027);
  assert.strictEqual(Base.fyOf(new Date('2027-03-31T15:30:00Z')), 2027);   // UTC では3月でも JST は4/1
  assert.strictEqual(Base.fyOf(0), 0);
  assert.strictEqual(Base.fy(), 2026);
});

t('ドメインは完全一致（児童は教師ドメインのサブドメイン）', () => {
  const { Base } = load();
  assert.strictEqual(Base.isTeacherDomain('a@kyoiku.edu.nishi.or.jp'), false);
  assert.strictEqual(Base.isTeacherDomain('a@edu.nishi.or.jp'), true);
  assert.strictEqual(Base.isTeacherDomain('a@EDU.nishi.or.jp'), true);
  assert.strictEqual(Base.isChildDomain('a@kyoiku.edu.nishi.or.jp'), true);
});

t('新形式の名簿：姓名・ふりがな・組の表記ゆれ', () => {
  const { Base } = load({ active: { roster: NEW_ROSTER } });
  const r = Base.roster();
  assert.strictEqual(r.length, 3);
  same(
    { name: r[0].name, sei: r[0].sei, seiKana: r[0].seiKana, cls: r[0].cls }, { name: '田中 はなこ', sei: '田中', seiKana: 'たなか', cls: '1' });
  assert.strictEqual(r[1].cls, '2');
  assert.strictEqual(r[2].cls, '1');
  assert.strictEqual(r[2].name, '');
});

t('旧形式の名簿（算数TAハブ）：氏名を分け、見出しの混入と重複を捨てる', () => {
  const { Base } = load({ active: { roster: OLD_ROSTER } });
  const r = Base.roster();
  assert.strictEqual(r.length, 2);
  assert.strictEqual(r[0].mail, '12345678@kyoiku.edu.nishi.or.jp');
  same([r[0].sei, r[0].mei, r[0].name], ['田中', 'はなこ', '田中 はなこ']);
  same([r[1].sei, r[1].mei, r[1].name], ['ジョン', '', 'ジョン']);
});

t('重複：先の行に名前が無く後の行にあれば後の行', () => {
  const { Base } = load();
  const r = Base._readRoster([['メール', '姓'], ['a@x.jp', ''], ['a@x.jp', '後']]);
  assert.strictEqual(r.length, 1); assert.strictEqual(r[0].sei, '後');
});

t('役割：児童・名前なし児童はおためし・教師ドメイン・別ドメインの支援員・メールなし', () => {
  const sheets = { roster: NEW_ROSTER, teachers: TEACHERS };
  let m = load({ user: '12345678@kyoiku.edu.nishi.or.jp', active: sheets }).Base.me();
  assert.strictEqual(m.role, 'child'); assert.strictEqual(m.child.no, 5);
  assert.strictEqual(load({ user: '33333333@kyoiku.edu.nishi.or.jp', active: sheets }).Base.me().role, 'guest');
  assert.strictEqual(load({ user: '99999999@kyoiku.edu.nishi.or.jp', active: sheets }).Base.me().role, 'guest');
  m = load({ user: 'nobody@edu.nishi.or.jp', active: sheets }).Base.me();
  assert.strictEqual(m.role, 'teacher'); same(m.teacher.scopes, []);
  assert.strictEqual(load({ user: 'shien@example.jp', active: sheets }).Base.me().role, 'teacher');
  assert.strictEqual(load({ user: '', active: sheets }).Base.me().role, 'none');
});

t('担当（既定）：教師ドメインは全学級、別ドメインは担当だけ、児童は不可', () => {
  const { Base } = load({ active: { roster: NEW_ROSTER, teachers: TEACHERS }, owner: 'owner@edu.nishi.or.jp' });
  assert.strictEqual(Base.canSeeClass('na@edu.nishi.or.jp', 3, 2), true);
  assert.strictEqual(Base.canSeeClass('nobody@edu.nishi.or.jp', 3, 1), true);
  assert.strictEqual(Base.canSeeClass('12345678@kyoiku.edu.nishi.or.jp', 3, 1), false);
  assert.strictEqual(Base.canSeeClass('shien@example.jp', 1, 1), true);
  const t2 = load({ active: { teachers: [['メール', '学年', '組'], ['sub@example.jp', 3, 1]] } }).Base;
  assert.strictEqual(t2.canSeeClass('sub@example.jp', 3, 1), true);
  assert.strictEqual(t2.canSeeClass('sub@example.jp', 3, 2), false);
  assert.strictEqual(t2.canSeeClass('other@example.jp', 3, 1), false);
});

t('担当（STRICT_SCOPE=true）：学級・学年全体・全校・載っていない教師・所有者', () => {
  const env = load({ active: { roster: NEW_ROSTER, teachers: TEACHERS }, owner: 'owner@edu.nishi.or.jp', strict: true });
  const Base = env.Base;
  assert.strictEqual(Base.canSeeClass('na@edu.nishi.or.jp', 3, '1組'), true);
  assert.strictEqual(Base.canSeeClass('na@edu.nishi.or.jp', 3, 2), false);
  assert.strictEqual(Base.canSeeClass('na@edu.nishi.or.jp', 4, 3), true);
  assert.strictEqual(Base.canSeeClass('kocho@edu.nishi.or.jp', 6, 2), true);
  assert.strictEqual(Base.canSeeClass('shien@example.jp', 1, 1), true);       // 学年も空＝全校
  assert.strictEqual(Base.canSeeClass('nobody@edu.nishi.or.jp', 3, 1), false);
  assert.strictEqual(Base.canSeeClass('owner@edu.nishi.or.jp', 1, 1), true);
});

t('ハブ：HUB_ID があれば開き、名簿は保存分から読む（2回目は開かない）', () => {
  const { Base, calls } = load({ props: { HUB_ID: 'HUBxxxxxxxxxxxxxxxxxxxxx' }, byId: { HUBxxxxxxxxxxxxxxxxxxxxx: { roster: NEW_ROSTER } } });
  Base.roster(); Base.roster(); Base.child('12345678@kyoiku.edu.nishi.or.jp');
  assert.strictEqual(calls.openById, 1);
});

t('保存：100KB を越える名簿も分けて保存し、そのまま戻る', () => {
  const big = [['メール', '学年', '組', '番号', '姓', '名']];
  for (let i = 0; i < 2000; i++) big.push([`${10000000 + i}@kyoiku.edu.nishi.or.jp`, 1 + (i % 6), 1 + (i % 4), i % 35, '長い名字'.repeat(5), '名前'.repeat(5)]);
  const env = load({ props: { HUB_ID: 'HUBxxxxxxxxxxxxxxxxxxxxx' }, byId: { HUBxxxxxxxxxxxxxxxxxxxxx: { roster: big } } });
  const a = env.Base.roster();
  const parts = Number(env.store['base:roster:2026']);
  assert.ok(parts >= 2, 'parts=' + parts);
  Object.keys(env.store).forEach(k => assert.ok(Buffer.byteLength(env.store[k]) <= 100 * 1000, k + ' が100KBを越える'));
  const b = env.Base.roster();
  same(b, a); assert.strictEqual(env.calls.openById, 1);
  env.Base.clearCache();
  assert.strictEqual(Object.keys(env.store).length, 0);
});

t('過去年度：roster_<年度> が無ければ空、現在年度の名簿が無ければ止める', () => {
  const { Base } = load({ active: { roster: NEW_ROSTER, roster_2025: OLD_ROSTER } });
  assert.strictEqual(Base.roster(2025).length, 2);
  same(Base.roster(2024), []);
  assert.throws(() => load({ active: {} }).Base.roster(), /名簿のシート/);
});

t('setHub：URL から ID を取り出し、開けなければ止める', () => {
  const env = load({ byId: { '1AbCdEfGhIjKlMnOpQrStUvWxYz012345': { roster: NEW_ROSTER } } });
  env.Base.setHub('https://docs.google.com/spreadsheets/d/1AbCdEfGhIjKlMnOpQrStUvWxYz012345/edit#gid=0');
  assert.strictEqual(env.props.HUB_ID, '1AbCdEfGhIjKlMnOpQrStUvWxYz012345');
  assert.throws(() => env.Base.setHub('1ZZZZZZZZZZZZZZZZZZZZZZZZZZZ'), /開けません/);
  assert.throws(() => env.Base.setHub('abc'), /URLかID/);
});

t('エディタ用の関数は所有者だけ（画面から呼ばれてもハブを付け替えられない）', () => {
  const id = '1AbCdEfGhIjKlMnOpQrStUvWxYz012345';
  const kid = load({ user: '12345678@kyoiku.edu.nishi.or.jp', byId: { [id]: { roster: NEW_ROSTER } } });
  assert.throws(() => kid.ctx.baseSetHub(id), /所有者/);
  assert.throws(() => kid.ctx.baseClearCache(), /所有者/);
  assert.strictEqual(kid.props.HUB_ID, undefined);
  const own = load({ user: 'owner@edu.nishi.or.jp', byId: { [id]: { roster: NEW_ROSTER } } });
  own.ctx.baseSetHub(id);
  assert.strictEqual(own.props.HUB_ID, id);
});

t('名簿にない人：保存分を使わずに1回だけ読み直す（転入生）。10分以内は読み直さない', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx';
  const rows = NEW_ROSTER.map(r => r.slice());
  const env = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows } } });
  assert.strictEqual(env.Base.child('55555555@kyoiku.edu.nishi.or.jp'), null);   // まだいない
  const opened = env.calls.openById;
  rows.push(['55555555@kyoiku.edu.nishi.or.jp', 3, 1, 9, '転入', '花']);         // 名簿に足す
  assert.strictEqual(env.Base.child('55555555@kyoiku.edu.nishi.or.jp'), null, '10分以内は読み直さない');
  assert.strictEqual(env.calls.openById, opened);
  delete env.store['base:roster-reload'];                                        // 10分たった
  assert.strictEqual(env.Base.child('55555555@kyoiku.edu.nishi.or.jp').name, '転入 花');
  assert.strictEqual(env.Base.child('12345678@kyoiku.edu.nishi.or.jp').name, '田中 はなこ', '名簿にいる人は保存分から');
});

t('学習者ID：列が無ければ作って書き足す。乱数で、名前・メール・番号から導けない（同じ名簿でも作るたびに違う）', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx';
  const rows1 = PRISTINE(), rows2 = PRISTINE();
  const a = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows1 } } }).Base.roster();
  const b = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows2 } } }).Base.roster();
  assert.strictEqual(rows1[0][8], '学習者ID', '見出しを足す');
  a.forEach(r => assert.ok(/^L[a-z2-9]{10}$/.test(r.lid) && !/[01oli]/.test(r.lid.slice(1)), r.lid));
  assert.strictEqual(new Set(a.map(r => r.lid)).size, a.length);
  assert.notStrictEqual(J(a.map(r => r.lid)), J(b.map(r => r.lid)), '同じ名簿でも ID は毎回違う（情報から導けない）');
  a.forEach(r => { assert.ok(!r.lid.includes(r.mail.split('@')[0])); });
  assert.strictEqual(rows1[1][8], a[0].lid, '名簿のシートに書き戻す');
});

t('学習者ID：前の年度の名簿に同じメールがあれば引き継ぐ。書き足した後は変わらない', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx';
  const prev = [['メール', '学年', '組', '番号', '姓', '名', '学習者ID'], ['12345678@kyoiku.edu.nishi.or.jp', 2, 1, 5, '田中', 'はなこ', 'Lprevious22']];
  const rows = PRISTINE();
  const env = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows, roster_2025: prev } } });
  assert.strictEqual(env.Base.child('12345678@kyoiku.edu.nishi.or.jp').lid, 'Lprevious22');
  const again = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows } } }).Base.roster();
  assert.strictEqual(again[0].lid, 'Lprevious22', '2回目は書き足さない（同じ ID のまま）');
});

t('メールの無い転入生：名前と学年があれば名簿に載り、学習者IDが付く。後でメールを足しても同じ ID', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx';
  const rows = PRISTINE().concat([['', 3, 1, 30, '転入', '太郎', 'てんにゅう', 'たろう']]);
  const env = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows } } });
  const r = env.Base.roster().find(x => x.name === '転入 太郎');
  assert.ok(r && r.provisional && r.lid && r.mail === '');
  assert.strictEqual(env.Base.learner(r.lid).name, '転入 太郎');
  assert.strictEqual(env.Base.child(''), null, 'メールの無い児童はメールでは引けない');
  assert.ok(env.Base.members(3, 1).some(x => x.lid === r.lid), '学級の一覧に出る');
  rows[rows.length - 1][0] = '77777777@kyoiku.edu.nishi.or.jp';                 // 1か月後にメールが付く
  const later = load({ props: { HUB_ID: id }, byId: { [id]: { roster: rows } } }).Base;
  assert.strictEqual(later.child('77777777@kyoiku.edu.nishi.or.jp').lid, r.lid, '記録がつながる');
});

t('代わりに取り組む：教師が担当の学級の児童だけ。児童・担当外は止める', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx';
  const rows = PRISTINE().concat([['', 3, 1, 30, '転入', '太郎']]);
  const teachers = [['メール', '学年', '組'], ['sub@example.jp', 3, 2]];
  const t1 = load({ user: 'na@edu.nishi.or.jp', props: { HUB_ID: id }, byId: { [id]: { roster: rows, teachers } } });
  const kid = t1.Base.roster().find(x => x.name === '転入 太郎');
  const r = t1.Base.actAs(kid.lid);
  assert.strictEqual(r.learner.lid, kid.lid); assert.strictEqual(r.by, 'na@edu.nishi.or.jp');
  const sub = load({ user: 'sub@example.jp', props: { HUB_ID: id }, byId: { [id]: { roster: rows, teachers } } });
  assert.throws(() => sub.Base.actAs(kid.lid), /担当していない/);
  const child = load({ user: '12345678@kyoiku.edu.nishi.or.jp', props: { HUB_ID: id }, byId: { [id]: { roster: rows, teachers } } });
  assert.throws(() => child.Base.actAs(kid.lid), /教師だけ/);
  assert.throws(() => t1.Base.actAs('Lnobody'), /名簿にいない/);
});

t('転出・転入：日付は今年度だけ効く。きょう学校にいる児童だけが roster・child・members。learner は転出した児童も引ける', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx', kid = '12345678@kyoiku.edu.nishi.or.jp', at = (inn, out, now) => {
    const rows = PRISTINE().map((r, i) => r.concat(i ? ['', ''] : ['最初に登校した日', '最後に登校する日'])), row = rows.find(r => r[0] === kid), w = rows[0].length;
    row[w - 2] = inn; row[w - 1] = out;
    return load({ user: kid, now: new Date(now || '2026-11-05T09:00:00+09:00'), props: { HUB_ID: id }, byId: { [id]: { roster: rows } } }).Base;
  };
  const here = B => [!!B.child(kid), B.roster().some(r => r.mail === kid), B.me().role];
  const all = at('', '');
  const n = all.roster().length;
  assert.deepEqual(here(all), [true, true, 'child']);
  assert.deepEqual(here(at('', '2026-11-05')), [true, true, 'child'], '最後の日は、まだいる');
  const gone = at('', new Date('2026-11-04T00:00:00+09:00'));                 // シートの日付は Date で来る
  assert.deepEqual(here(gone), [false, false, 'guest'], '翌日から おためし（記録しない）');
  assert.strictEqual(gone.everyone().length, n); assert.strictEqual(gone.roster().length, n - 1);
  const lid = gone.everyone().find(r => r.mail === kid).lid;
  assert.strictEqual(gone.learner(lid).name, all.roster().find(r => r.mail === kid).name, '過去の記録の名前は引ける');
  assert.ok(!gone.members(3, 1).some(r => r.lid === lid));
  assert.deepEqual(here(at('2026-11-06', '')), [false, false, 'guest'], '転入の日の前'); assert.deepEqual(here(at('2026/11/5', '')), [true, true, 'child']);
  assert.deepEqual(here(at('', '2026-03-20')), [true, true, 'child'], '前の年度の日付は効かない');
});

t('転出・転入を書く：列が無ければ右に足す。取り消すと戻る。番号・メールの重なり、年度の外の日付、数式の名簿は断る', () => {
  const id = 'HUBxxxxxxxxxxxxxxxxxxxxx', kid = '12345678@kyoiku.edu.nishi.or.jp', rows = PRISTINE();
  const { Base } = load({ user: 'na@edu.nishi.or.jp', props: { HUB_ID: id }, byId: { [id]: { roster: rows } } });
  const r = Base.child(kid), n = Base.roster().length;
  Base.setMove(r.lid, 'out', '2026-11-04');
  assert.ok(rows[0].includes('最後に登校する日') && rows[0].includes('最初に登校した日') && rows[0].includes('学習者ID'));
  assert.strictEqual(Base.child(kid), null, 'すぐ効く（保存分を捨てる）'); assert.strictEqual(Base.roster().length, n - 1);
  assert.throws(() => Base.setMove(r.lid, 'in', '2026-11-05'), /より前/); assert.throws(() => Base.setMove(r.lid, 'out', '2027-04-01'), /今年度/); assert.throws(() => Base.setMove('', 'out', '2026-11-04'), /名簿にいない/);
  Base.setMove(r.lid, 'out', ''); assert.strictEqual(Base.child(kid).lid, r.lid);
  const len = rows.length;
  Base.addLearner({ grade: 3, cls: '1', no: '３１', sei: '=てん', mei: 'にゅう', mail: '', date: '2026-11-05' });
  const added = Base.members(3, 1).find(x => x.no === 31);
  assert.strictEqual(added.name, 'てん にゅう'); assert.ok(added.lid); assert.strictEqual(rows.length, len + 1);
  assert.throws(() => Base.addLearner({ grade: 3, cls: '1組', no: 31, sei: 'あ', date: '2026-11-05' }), /もう名簿/);
  assert.throws(() => Base.addLearner({ grade: 3, cls: '1', no: 32, sei: 'あ', mail: kid, date: '2026-11-05' }), /同じメール/);
  assert.strictEqual(rows.length, len + 1);
});

t('組の正規化', () => {
  const { Base } = load();
  assert.strictEqual(Base.normCls('１組'), '1');
  assert.strictEqual(Base.normCls(' 01 '), '1');
  assert.strictEqual(Base.normCls('A'), 'A');
  assert.strictEqual(Base.classKey('3', '2組'), '3-2');
});

t('校務盤との約束：台帳 app_sheets の見出しは、links.json と同じ（校務盤が列の場所で読む）', () => {
  const read = f => require('fs').readFileSync(require('path').join(__dirname, '..', f), 'utf8'), m = /SHEET = 'app_sheets', HEAD = (\[[^\]]+\])/.exec(read('src/server/Stores.gs'));
  assert.deepStrictEqual(JSON.parse(m[1].replace(/'/g, '"')), JSON.parse(read('links.json'))._sheets.app_sheets);
});
/* 校務盤（homeroom-tools/apps/homeroom-hub）は、名簿を見出しの名前で直接読み書きする。links.json の _sheets は、その約束 */
t('校務盤との約束：links.json の見出しの名簿を、全部の列とも読める', () => {
  const head = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, '../links.json'), 'utf8'))._sheets.roster;
  const src = require('fs').readFileSync(require('path').join(__dirname, '../src/server/Base.gs'), 'utf8').match(/var ROSTER_HEAD = (\{[\s\S]*?\n  \});/)[1], real = require('vm').runInNewContext('(' + src + ')');
  const known = Object.values(real).map(a => a[0]), lost = head.filter(h => known.indexOf(h) < 0);
  assert.strictEqual(lost.join(), '', '名簿の見出しが変わっています。先に校務盤を両方の形に対応させてから直してください');
});
t('校務盤との約束：グループ分けが読む集計（facts_<年度>）と目録（catalog）の見出しが、本物にある', () => {
  const fs = require('fs'), path = require('path'), at = f => path.join(__dirname, '..', f), want = JSON.parse(fs.readFileSync(at('links.json'), 'utf8'))._sheets;
  const head = f => eval(fs.readFileSync(at('src/server/' + f), 'utf8').match(/var HEAD = (\[.*?\]);/)[1]);
  const facts = head('Facts.gs'); assert.strictEqual(want.facts.filter(h => facts.indexOf(h) < 0).join(), '', '集計の見出しが変わっています。先に校務盤（src/server/mate.gs）を両方の形に対応させてから直してください');
  assert.deepStrictEqual(head('Catalog.gs').slice(0, 5), want.catalog, '目録は、列の場所で読まれています');
});

console.log(`\n${n} 件 すべて通過`);
