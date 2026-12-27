'use strict';
// アプリのファイルの置き場が変わっても、置き場が変わる前の版・後の版のどちらも取り込める（apps.lock.json の was）
const assert = require('assert');
const { pick } = require('../tools/lock-path.cjs');
const a = { was: { 'gas/Core.gs': 'dist/multi/Core.gs' } };
assert.strictEqual(pick(a, 'gas/Core.gs', f => f === 'gas/Core.gs'), 'gas/Core.gs', '新しい置き場にあれば、そちら');
assert.strictEqual(pick(a, 'gas/Core.gs', f => f === 'dist/multi/Core.gs'), 'dist/multi/Core.gs', '前の版では、前の置き場');
assert.throws(() => pick(a, 'gas/Core.gs', () => false), /gas\/Core\.gs/);
assert.throws(() => pick({}, 'gas/x.gs', () => false), /gas\/x\.gs/);
console.log('moved-paths: ok');
