// node tests/bump-pages.test.cjs — 目録の教材ページの版を、元のリポジトリの main に合わせて上げる（tools/bump-pages.cjs）
const assert = require('assert');
const fs = require('fs'), path = require('path');
const { bumpPages } = require('../tools/bump-pages.cjs');
let n = 0; const tests = [];
const t = (name, fn) => tests.push([name, fn]);

const A = 'a'.repeat(40), B = 'b'.repeat(40);
const page = (id, src) => ({ id, subject: 'kokugo', grades: [3], title: id, kind: 'page', src: Object.assign({ repo: 'sankisuguya-create/x', path: 'p/index.html' }, src) });
// files[ver][path] = 中身。heads[repo] = main の先頭
const io = (heads, files, calls = []) => ({
  head: async repo => { calls.push('head ' + repo); return heads[repo]; },
  file: async (repo, ver, p) => { calls.push('file ' + ver.slice(0, 1)); return (files[ver] || {})[p] ?? null; }
});

t('ページのファイルが変わっていれば、main の先頭に上げる', async () => {
  const cat = { pages: [page('a', { ver: A })] };
  const r = await bumpPages(cat, io({ 'sankisuguya-create/x': B }, { [A]: { 'p/index.html': '1' }, [B]: { 'p/index.html': '2' } }));
  assert.strictEqual(cat.pages[0].src.ver, B);
  assert.deepStrictEqual(r.changed, ['a: aaaaaaa → bbbbbbb']);
});
t('main が進んでも、そのページのファイルが同じなら上げない（ほかのファイルだけの変更）', async () => {
  const cat = { pages: [page('a', { ver: A })] };
  const r = await bumpPages(cat, io({ 'sankisuguya-create/x': B }, { [A]: { 'p/index.html': '1' }, [B]: { 'p/index.html': '1' } }));
  assert.strictEqual(cat.pages[0].src.ver, A);
  assert.deepStrictEqual(r.changed, []);
});
t('main が今の版と同じなら、ファイルを読みに行かない', async () => {
  const calls = [];
  const cat = { pages: [page('a', { ver: A })] };
  await bumpPages(cat, io({ 'sankisuguya-create/x': A }, {}, calls));
  assert.deepStrictEqual(calls, ['head sankisuguya-create/x']);
});
t('follow: false・タグで固定・kind: app／link は触らない', async () => {
  const cat = { pages: [page('f', { ver: A, follow: false }), page('tag', { ver: 'v2026.1.0' }), page('short', { ver: 'aaaaaaa' }),
    { id: 'app', kind: 'app', app: 'tamath' }, { id: 'ln', kind: 'link', linkId: 'x' }] };
  const calls = [];
  const r = await bumpPages(cat, io({ 'sankisuguya-create/x': B }, {}, calls));
  assert.deepStrictEqual(calls, []);
  assert.deepStrictEqual(r.changed, []);
  assert.strictEqual(cat.pages[0].src.ver, A);
});
t('main にファイルが無い（消えた・動いた）時は上げずに警告', async () => {
  const cat = { pages: [page('gone', { ver: A })] };
  const r = await bumpPages(cat, io({ 'sankisuguya-create/x': B }, { [A]: { 'p/index.html': '1' } }));
  assert.strictEqual(cat.pages[0].src.ver, A);
  assert.match(r.warnings[0], /gone: .* の main に p\/index.html がありません/);
});
t('main の版が取れない時は止める（黙って飛ばさない）', async () => {
  const cat = { pages: [page('a', { ver: A })] };
  await assert.rejects(bumpPages(cat, io({}, {})), /main の版が取れません/);
});
t('リポジトリの目録は、書き戻しても形が変わらない（差分が版の行だけになる）', async () => {
  const text = fs.readFileSync(path.resolve(__dirname, '../catalog/pages.json'), 'utf8');
  assert.strictEqual(JSON.stringify(JSON.parse(text), null, 1) + '\n', text);
});

(async () => {
  for (const [name, fn] of tests) { await fn(); n++; console.log('ok', name); }
  console.log('bump-pages', n, '件 ok');
})().catch(e => { console.error(e); process.exit(1); });
