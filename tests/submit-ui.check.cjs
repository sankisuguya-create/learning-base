// node tests/submit-ui.check.cjs — 提出の面とお知らせ（web/submit.js）をブラウザで動かす
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.join(__dirname, '..', 'web'), SH = process.env.SHOT;
(async () => {
  const srv = http.createServer((q, r) => { try { const f = path.join(R, path.basename(new URL(q.url, 'http://x').pathname)); r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : 'text/html; charset=utf-8'); r.end(fs.readFileSync(f)); } catch (e) { r.statusCode = 404; r.end(); } }).listen(0);
  const U = `http://localhost:${srv.address().port}/submit-demo.html`, b = await chromium.launch(), errs = [];
  const fresh = async (q, init) => { const c = await b.newContext({ viewport: { width: 1366, height: 768 } }), p = await c.newPage(); p.on('pageerror', e => errs.push(String(e))); if (init) await p.addInitScript(init); await p.goto(U + q); await p.waitForTimeout(350); return p; };
  const vis = (p, s) => p.locator('#lb-submit ' + s).isVisible(), shot = async (p, n) => { if (SH) { await p.waitForTimeout(600); await p.screenshot({ path: `${SH}/${n}.png` }); } };

  let p = await fresh('?s=yet');
  assert.ok(await vis(p, '#w'), '初めは開く'); await shot(p, 's1');
  await p.click('#lb-submit [data-a=fold]'); assert.ok(!(await vis(p, '#w')) && await vis(p, '#t'), '閉じるとつまみ'); await shot(p, 's2');
  await p.reload(); await p.waitForTimeout(350); assert.ok(!(await vis(p, '#w')) && await vis(p, '#t'), 'すぐ開き直しても、自分からは開かない');
  assert.strictEqual(await p.evaluate(() => window.CALLS), 0, '5分以内は聞き直さない');
  const back = h => p.evaluate(h => { const o = JSON.parse(localStorage.getItem('lbhw-open')); o.at -= h * 3600e3; localStorage.setItem('lbhw-open', JSON.stringify(o)); }, h);
  await back(4); await p.reload(); await p.waitForTimeout(350); assert.ok(await vis(p, '#w'), '3時間より後は2回目が開く');
  await back(4); await p.reload(); await p.waitForTimeout(350); assert.ok(!(await vis(p, '#w')), '3回目は開かない');
  await p.click('#lb-submit #t'); await p.click('#lb-submit [data-a=sheet]'); assert.ok(await vis(p, '#s')); await shot(p, 's3');
  assert.strictEqual(await p.locator('#lb-submit .yet li').count(), 4); assert.strictEqual(await p.locator('#lb-submit .in').count(), 6);
  await p.keyboard.press('Escape'); assert.ok(!(await vis(p, '#s')) && await vis(p, '#t'), 'もどると元の画面');

  p = await fresh('?s=yet&key=1'); await p.click('#lb-submit [data-a=fold]'); assert.ok(!(await vis(p, '#t')), 'アプリの押す所に重なる時は隠れる');
  p = await fresh('?s=yet', () => addEventListener('DOMContentLoaded', () => dispatchEvent(new Event('pointerdown')))); assert.ok(!(await vis(p, '#w')), '触り始めた後は開かない');
  p = await fresh('?s=done'); assert.ok(!(await vis(p, '#t')) && !(await vis(p, '#w')), 'アプリでは、まだが無ければ何も出さない');
  p = await fresh('?s=done&home=1'); assert.ok(await vis(p, '#t'), 'ホームには入口が残る'); await p.click('#lb-submit #t'); assert.ok(await vis(p, '.clean'), '光る床の絵'); assert.strictEqual(await p.locator('#lb-submit .yet').count(), 0); await shot(p, 's4');
  // やることを足す・できた・戻す・けす・届かない時
  p = await fresh('?s=yet&home=1'); if (await vis(p, '#w')) await p.click('#lb-submit [data-a=sheet]');
  const S = s => p.locator('#lb-submit ' + s), sent = () => p.evaluate(() => (window.SENT || []).map(a => a[0] + ':' + (a[1].n || '')));
  await S('[data-a=new]').click(); await S('#n').fill('<b>そうじ</b>'); await S('[data-v="1"]').click(); assert.strictEqual(await S('#n').inputValue(), '<b>そうじ</b>', '日を選んでも、書いた字が残る'); await shot(p, 's6');
  await S('#n').press('Enter'); assert.strictEqual(await S('.yet li').count(), 5); assert.strictEqual(await S('.yet strong b').count(), 0, 'タグにならない'); await p.waitForTimeout(100);
  assert.deepStrictEqual(await sent(), ['add:<b>そうじ</b>']);
  await S('[data-a=done]').first().click(); assert.strictEqual(await S('.yet li').count(), 4); assert.strictEqual(await S('.in').count(), 7); await shot(p, 's7');
  await S('[data-a=undo]').first().click(); assert.strictEqual(await S('.in').count(), 6);
  await S('[data-a=del]').first().click(); await p.waitForTimeout(300); assert.strictEqual((await sent()).length, 4);
  await p.evaluate(() => { window.FAIL = 1; }); const n0 = await S('.yet li').count(); await S('[data-a=done]').first().click(); assert.strictEqual(await S('.yet li').count(), n0 - 1, '先に変わる');
  await S('.err').waitFor({ timeout: 9000 }); assert.strictEqual(await S('.yet li').count(), n0, '届かなければ元に戻る');
  p = await fresh('?s=done&home=1&empty=1'); assert.ok(await vis(p, '#t'), '記録が無くても、ホームからやることを足せる');
  p = await fresh('?s=none&home=1'); assert.strictEqual(await p.locator('#lb-submit').count(), 0, '登録が無い・先生には出さない');
  assert.deepStrictEqual(errs, []); await b.close(); srv.close(); console.log('submit ui ok');
})().catch(e => { console.error(e); process.exit(1); });
