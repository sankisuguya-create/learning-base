'use strict';
// 目録の教材ページ（kind: page）の版を、元のリポジトリの main に合わせて上げる。
// 「教科の版を上げる」（.github/workflows/update-apps.yml）が apps.lock.json と一緒に呼ぶ。マージは人が押す。
//   node tools/bump-pages.cjs   … catalog/pages.json を書き換え、変わったページを1行で出す（GITHUB_OUTPUT があれば pages=… も書く）
// 上げる条件（すべて満たす時だけ）：
//   - src.ver がコミット番号（40字）。タグ（v…）で固定したページは、人が選んだ版なので上げない
//   - src.follow が false でない（上げたくないページは src に "follow": false と書く）
//   - main の先頭が今の版と違い、しかも そのページのファイルの中身が変わっている（ほかのファイルだけの変更では上げない）
//   - main の先頭にそのファイルがある（消えた・動いた時は上げずに警告を出す）
const fs = require('fs'), path = require('path');
const CATALOG = path.resolve(__dirname, '..', 'catalog/pages.json');

// io：{ head(repo, branch) → コミット番号, file(repo, ver, path) → 中身（無ければ null） }
async function bumpPages(catalog, io) {
  const changed = [], warnings = [];
  for (const p of catalog.pages || []) {
    const s = p.kind === 'page' && p.src;
    if (!s || s.follow === false || !/^[0-9a-f]{40}$/.test(String(s.ver || ''))) continue;
    const head = await io.head(s.repo, s.branch || 'main');
    if (!/^[0-9a-f]{40}$/.test(String(head || ''))) throw new Error(`${p.id}: ${s.repo} の main の版が取れません`);
    if (head === s.ver) continue;
    const [now, next] = await Promise.all([io.file(s.repo, s.ver, s.path), io.file(s.repo, head, s.path)]);
    if (next == null) { warnings.push(`${p.id}: ${s.repo} の main に ${s.path} がありません（版は上げない）`); continue; }
    if (now === next) continue;
    changed.push(`${p.id}: ${s.ver.slice(0, 7)} → ${head.slice(0, 7)}`);
    s.ver = head;
  }
  return { changed, warnings };
}

async function main() {
  const { execSync } = require('child_process');
  const io = {
    head: (repo, branch) => execSync(`git ls-remote https://github.com/${repo}.git refs/heads/${branch}`, { encoding: 'utf8' }).split('\t')[0],
    file: async (repo, ver, p) => {
      const r = await fetch(`https://raw.githubusercontent.com/${repo}/${ver}/${p}`);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`${repo}@${ver.slice(0, 7)}/${p} を取れません（${r.status}）`);
      return r.text();
    }
  };
  const cat = JSON.parse(fs.readFileSync(CATALOG, 'utf8'));
  const { changed, warnings } = await bumpPages(cat, io);
  warnings.forEach(w => console.log('::warning::' + w));
  if (changed.length) fs.writeFileSync(CATALOG, JSON.stringify(cat, null, 1) + '\n');
  console.log(changed.length ? changed.join(' / ') : '教材ページの版は変わりません');
  if (process.env.GITHUB_OUTPUT) fs.appendFileSync(process.env.GITHUB_OUTPUT, 'pages=' + changed.join(' / ') + '\n');
}

if (require.main === module) main().catch(e => { console.error(e.message); process.exit(1); });
module.exports = { bumpPages };
