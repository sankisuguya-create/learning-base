'use strict';
/** アプリ a のファイル f が、取り込む版のどこにあるか。無ければ a.was（置き場が変わる前の場所）を見る。has(f)＝その版にあるか */
function pick(a, f, has) {
  if (has(f)) return f;
  const old = (a.was || {})[f];
  if (old && has(old)) return old;
  throw new Error(`${a.repo || ''}@${a.commit || ''} に ${f} がありません（apps.lock.json の置き場を確かめる）`);
}
module.exports = { pick };
