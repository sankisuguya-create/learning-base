// node tests/submit-ui.check.cjs — 提出の面とお知らせ（web/submit.js）をブラウザで動かす
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path'), assert = require('assert');
const R = path.join(__dirname, '..', 'web'), CAT = path.join(__dirname, '..', 'catalog'), SH = process.env.SHOT;
(async () => {
  const srv = http.createServer((q, r) => { try { const u = new URL(q.url, 'http://x').pathname, f = u.startsWith('/catalog/') ? path.join(CAT, path.basename(u)) : path.join(R, path.basename(u)); r.setHeader('content-type', f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : f.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8'); r.end(fs.readFileSync(f)); } catch (e) { r.statusCode = 404; r.end(); } }).listen(0);
  const U = `http://localhost:${srv.address().port}/submit-demo.html`, b = await chromium.launch(), errs = [];
  const fresh = async (q, init) => { const c = await b.newContext({ viewport: { width: 1366, height: 768 } }), p = await c.newPage(); p.on('pageerror', e => errs.push(String(e))); if (init) await p.addInitScript(init); await p.goto(U + q); await p.waitForTimeout(350); return p; };
  const vis = (p, s) => p.locator('#lb-submit ' + s).isVisible(), shot = async (p, n) => { if (SH) { await p.waitForTimeout(600); await p.screenshot({ path: `${SH}/${n}.png` }); } };

  let p = await fresh('?s=yet');
  assert.ok(await vis(p, '#w'), '初めは開く'); for (const b of await p.locator('#lb-submit #w button').all()) assert.strictEqual(await b.evaluate(e => getComputedStyle(e).opacity), '1', 'お知らせのボタンが全部見える'); await shot(p, 's1');
  await p.click('#lb-submit [data-a=fold]'); assert.ok(!(await vis(p, '#w')) && await vis(p, '#t'), '閉じるとつまみ'); await shot(p, 's2');
  await p.reload(); await p.waitForTimeout(350); assert.ok(!(await vis(p, '#w')) && await vis(p, '#t'), 'すぐ開き直しても、自分からは開かない');
  assert.strictEqual(await p.evaluate(() => window.CALLS), 0, '5分以内は聞き直さない');
  const back = h => p.evaluate(h => { const o = JSON.parse(localStorage.getItem('lbhw-open')); o.at -= h * 3600e3; localStorage.setItem('lbhw-open', JSON.stringify(o)); }, h);
  await back(4); await p.reload(); await p.waitForTimeout(350); assert.ok(await vis(p, '#w'), '3時間より後は2回目が開く');
  await back(4); await p.reload(); await p.waitForTimeout(350); assert.ok(!(await vis(p, '#w')), '3回目は開かない');
  // 面：マスの場所が、できた・戻す・けす・足す・つぎ のどれでも動かず、スクロールも要らない
  const S = s => p.locator('#lb-submit #s ' + s), sent = () => p.evaluate(() => (window.SENT || []).map(a => a[0] + ':' + (a[1].n || '')));
  const spots = () => p.evaluate(() => { const r = document.querySelector('#lb-submit').shadowRoot.getElementById('s'); return [...r.querySelectorAll('.sheet,header,.bk,.pic,.rt,.room,.col,.col h2,.ft,.add,.pg,.c')].map(e => { const b = e.getBoundingClientRect(); return (e.className || e.tagName) .toString().replace(/ (ok|new|gone|up|zero)/g, '') + ':' + [b.x, b.y, b.width, b.height].map(Math.round); }); });
  const still = async (was, why) => { await p.waitForTimeout(550); const now = await spots(); assert.deepStrictEqual(now.slice(0, 0).concat(was.filter(x => !now.includes(x))), [], why); };
  const noScroll = async why => assert.ok(await p.evaluate(() => { const s = document.querySelector('#lb-submit').shadowRoot.getElementById('s'); return s.scrollHeight <= s.clientHeight && s.scrollWidth <= s.clientWidth && [...s.querySelectorAll('.col ul,.c,.mn,.fm')].every(e => e.scrollHeight <= e.clientHeight + 1); }), 'はみ出し：' + why);
  for (const [w, h] of [[1366, 768], [1366, 600], [1366, 540], [768, 1200]]) {
    for (const q of ['?s=yet&home=1', '?s=many&home=1', '?s=done&home=1']) {
      p = await fresh(q); await p.setViewportSize({ width: w, height: h }); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); await p.waitForTimeout(500);
      await noScroll(q + w + 'x' + h); await S('[data-a=new]').click(); await p.waitForTimeout(50); await noScroll('足す欄 ' + q + w + 'x' + h);
    }
  }
  p = await fresh('?s=yet&home=1'); await p.click('#lb-submit [data-a=sheet]'); await p.waitForTimeout(500); await shot(p, 's3'); let at = await spots();
  assert.strictEqual(await S('.c').count(), 9); assert.strictEqual(await S('.c.ok').count(), 5);
  const rt = () => S('.rt').innerText().then(x => x.replace(/\s+/g, ' ')); assert.strictEqual(await rt(), 'あと 3こ'); assert.strictEqual(await S('.bx:not(.off)').count(), 3, '机の上は、まだの物の数（自分のやることは数えない）');
  await S('[data-a=done]').first().click(); assert.strictEqual(await rt(), 'あと 3こ', '自分のやることでは変わらない'); await still(at, 'できた'); assert.strictEqual(await S('.c.ok').count(), 6);
  await S('[data-id=demotodo1][data-a=undo]').click(); await still(at, '戻す');
  await S('[data-id=demotodo1][data-a=del]').click(); await still(at.filter(x => !/^[xc]/.test(x)), 'けす'); assert.strictEqual(await S('.gone').count(), 1); await shot(p, 's8');
  await S('[data-a=back2]').click(); await still(at, 'けした物を戻す');
  await S('[data-a=new]').click(); await still(at.filter(x => !/^c t/.test(x)), '足す欄'); for (const b of await S('.fm button').all()) assert.strictEqual(await b.evaluate(e => getComputedStyle(e).opacity), '1', '足す欄のボタンが全部見える'); await S('#n').fill('<b>そうじ</b>'); await S('.fm [data-v="1"]').click(); assert.strictEqual(await S('#n').inputValue(), '<b>そうじ</b>', '日を選んでも、書いた字が残る'); await shot(p, 's6');
  await S('#n').press('Enter'); await still(at, '足した後'); assert.strictEqual(await S('.c.t').count(), 3); assert.strictEqual(await rt(), 'あと 3こ', '自分のやることを足しても変わらない'); assert.strictEqual(await S('strong b').count(), 0, 'タグにならない');
  assert.deepStrictEqual(await sent(), ['done:音読を 3回', 'undo:音読を 3回', 'del:音読を 3回', 'add:音読を 3回', 'add:<b>そうじ</b>']);
  await p.evaluate(() => { window.FAIL = 1; }); await S('[data-id=demotodo1][data-a=done]').click(); assert.strictEqual(await S('.c.ok').count(), 6, '先に変わる');
  await p.waitForFunction(() => /ほぞん/.test(document.querySelector('#lb-submit').shadowRoot.querySelector('.err').textContent), null, { timeout: 9000 }); assert.strictEqual(await S('.c.ok').count(), 5, '届かなければ元に戻る'); await still(at, '失敗の知らせ');
  await p.keyboard.press('Escape'); assert.ok(!(await vis(p, '#s')) && await vis(p, '#t'), 'もどると元の画面');
  p = await fresh('?s=many&home=1'); await p.setViewportSize({ width: 1366, height: 600 }); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); await p.waitForTimeout(500); await shot(p, 's9');
  const n1 = await S('.c.f').count(); at = (await spots()).filter(x => !/^c/.test(x)); await S('.pg[data-id=f]').click(); await still(at, 'つぎ'); assert.ok(n1 >= 3 && await S('.c.f').count() >= 1);
  // ホームの下のボタン：部品が届く前に押しても開く。読めない時は、そう出す
  p = await fresh('?s=yet&home=1&slow=900', () => { window.LB_SUBMIT_WANT = 1; }); assert.match(await S('.msg').innerText(), /よみこみ中/); await p.waitForTimeout(1000); assert.strictEqual(await S('.c').count(), 9);
  p = await fresh('?s=none&home=1', () => { window.LB_SUBMIT_WANT = 1; }); assert.match(await S('.msg').innerText(), /見られません/);
  p = await fresh('?s=yet&err=1', () => { window.LB_SUBMIT_WANT = 1; }); assert.match(await S('.msg').innerText(), /いま 見られません/);
  { const c = await b.newContext({ viewport: { width: 1366, height: 768 } }); p = await c.newPage(); p.on('pageerror', e => errs.push(String(e))); await p.goto(U.replace('submit-demo', 'demo') + '?role=child3&submit=1&s=done'); await p.waitForTimeout(700);
    await p.locator('[data-act=submit]').scrollIntoViewIfNeeded(); await shot(p, 's10'); await p.click('[data-act=submit]'); await p.waitForTimeout(500); assert.ok(await vis(p, '.clean'), 'ホームの下のボタンで開く'); }
  // 先生のホーム：帯で児童を選ぶと、見るだけの面が開く。足す・できた・すてる が無く、端末に何も残らず、お知らせも出ない
  { const open = async q => { const c = await b.newContext({ viewport: { width: 1366, height: 768 } }); p = await c.newPage(); p.on('pageerror', e => errs.push(String(e))); await p.goto(U.replace('submit-demo', 'demo') + '?role=teacher&submit=1' + q); await p.waitForTimeout(700); };
    await open(''); assert.ok(!(await vis(p, '#w')) && !(await vis(p, '#t')) && !(await vis(p, '#s'))); await shot(p, 't1');
    const pick = async i => { const v = await p.locator('#lb-see option').nth(i).getAttribute('value'); await p.selectOption('#lb-see', v); await p.waitForTimeout(400); return v; };
    const v = await pick(1); assert.deepStrictEqual(await p.evaluate(() => window.SEEN), [v]); assert.strictEqual(await S('.c').count(), 9); await noScroll('先生'); await shot(p, 't2');
    assert.strictEqual(await S('[data-a=new],[data-a=done],[data-a=undo],[data-a=del],.new').count(), 0, '書きこむ物が無い'); assert.match(await S('.t .ft').innerText(), /見るだけ/);
    await S('[data-a=sort][data-v="1"]').click(); await S('[data-a=back]').click(); assert.ok(!(await vis(p, '#s')) && !(await vis(p, '#t')));
    await pick(1); assert.ok(await vis(p, '#s'), '同じ児童をもう一度選べる'); assert.strictEqual(await p.evaluate(() => window.CALLS), 0); assert.strictEqual(await p.evaluate(() => Object.keys(localStorage).filter(k => /^lbhw/.test(k)).length), 0);
    await S('[data-a=back]').click(); assert.strictEqual(await p.locator('.lb-submit').count(), 0, '先生として見ている時は下のボタンなし');
    await p.selectOption('#lb-as', v); await p.locator('.lb-submit').scrollIntoViewIfNeeded(); await shot(p, 't4'); await p.click('.lb-submit'); await p.waitForTimeout(400); assert.strictEqual(await S('.c').count(), 9, '代わりに取り組む間は、児童と同じボタンから開く'); assert.strictEqual(await S('[data-a=new]').count(), 0);
    await S('[data-a=back]').click(); const ys = await p.$$eval('.lb-tbar select,.lb-tbar .lb-switch', l => l.map(e => { const b = e.getBoundingClientRect(); return [b.top, b.height].join(); })); assert.ok(ys.length === 4 && ys.every(y => y === ys[0]), '帯は1行で、高さがそろう：' + ys.join(' '));
    await open('&s=none'); await pick(1); assert.match(await S('.msg').innerText(), /名簿に見つかりません/); await shot(p, 't3'); }
  p = await fresh('?s=yet&key=1'); await p.click('#lb-submit [data-a=fold]'); assert.ok(!(await vis(p, '#t')), 'アプリの押す所に重なる時は隠れる');
  p = await fresh('?s=yet', () => addEventListener('DOMContentLoaded', () => dispatchEvent(new Event('pointerdown')))); assert.ok(!(await vis(p, '#w')), '触り始めた後は開かない');
  p = await fresh('?s=done'); assert.ok(!(await vis(p, '#t')) && !(await vis(p, '#w')), 'アプリでは、まだが無ければ何も出さない');
  p = await fresh('?s=done&home=1'); assert.ok(!(await vis(p, '#t')), '全部終わったら、つまみは出さない（ホームにはボタンがある）'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); assert.ok(await vis(p, '.clean'), '机の上が空になる'); assert.strictEqual(await S('.bx:not(.off)').count(), 0); assert.strictEqual(await S('.gl').count() + '|' + await S('.dk').count(), '1|0', '全部出したら机につやが出て、暗くない'); assert.match(await S('.rt.zero').innerText(), /あと\s*0\s*こ/); assert.ok(!/から|ぜんぶ/.test(await S('.pic').textContent()), '言葉は出さない'); await p.waitForTimeout(500); await shot(p, 's4');
  p = await fresh('?s=yet&home=1'); await p.setViewportSize({ width: 390, height: 844 }); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); await p.waitForTimeout(500);
  assert.deepStrictEqual(await p.evaluate(() => { const s = document.querySelector('#lb-submit').shadowRoot.getElementById('s'), bad = []; for (const c of s.querySelectorAll('.c')) { const b = c.getBoundingClientRect(); for (const e of c.querySelectorAll('.nt,strong')) if (e.getBoundingClientRect().bottom > b.bottom + 3) bad.push(e.textContent); } for (const f of s.querySelectorAll('.ft')) { const t = f.querySelector('.tell'), g = f.querySelector('.pg'); if (t && g && t.textContent) { const r = document.createRange(); r.selectNodeContents(t); if (r.getBoundingClientRect().right > g.getBoundingClientRect().left) bad.push('つぎ'); } } return bad; }), [], '縦の狭い画面でも、赤ペンが次の行に、注意書きが「つぎ」に重ならない');
  p = await fresh('?s=late&home=1'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); assert.deepStrictEqual(await S('.c.h .nt').allInnerTexts(), ['2日 すぎたよ', '次の日 出す', '', ''], '前の日の分は別の行。忘は「次の日 出す」。今日の宿題には書かない'); await shot(p, 's15');
  const seq = k => S('.c.' + k + ' strong').evaluateAll(l => l.map(e => (e.closest('.c').classList.contains('ok') ? '○' : '') + (e.closest('.c').querySelector('.hi b') || { textContent: '' }).textContent + e.textContent.replace(/[ぁ-ん]+/g, '').slice(0, 4)).join(' ')), first = await seq('f');
  assert.match(first, /^[^○]+ [^○]+ ○\S+ ○\S+$/, 'はじめは、まだの物が上：' + first); at = await spots();
  await S('[data-a=sort][data-v="0"]').click(); assert.match(await seq('f'), /^○\S+ ○\S+ [^○]+$/, 'もう一度押すと、できた物が上'); await still(at, '並べ替え');
  await S('[data-a=sort][data-v="1"]').click(); const up = (await seq('f')).split(' '); assert.ok(/保健/.test(up[0]) && /社会/.test(up[3]), '日にちが早い順：' + up);
  await S('[data-a=sort][data-v="1"]').click(); assert.strictEqual((await seq('f')).split(' ').reverse().join(), up.join(), '日にちがおそい順'); await S('[data-a=sort][data-v="0"]').click(); assert.strictEqual(await seq('f'), first);
  p = await fresh('?s=few&home=1'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); assert.match(await S('.rt').innerText(), /あと\s*6\s*こ/); const d6 = Number(await S('.dk').getAttribute('opacity')); assert.ok(d6 > 0 && !(await S('.gl').count())); await shot(p, 's11');
  p = await fresh('?s=lots&home=1'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); await p.waitForTimeout(500); assert.strictEqual(await S('.bx').count(), 12, 'まだの物は全部、机の上に出す'); assert.ok(Number(await S('.dk').getAttribute('opacity')) > d6, '多いほど暗い'); await shot(p, 's13'); await p.setViewportSize({ width: 1366, height: 540 }); await p.waitForTimeout(600); assert.ok(await p.evaluate(() => { const r = document.querySelector('#lb-submit').shadowRoot, t = r.querySelector('.room').getBoundingClientRect().top; return [...r.querySelectorAll('.bx')].every(e => e.getBoundingClientRect().top >= t); }), '低い画面でも、絵からはみ出さない'); await shot(p, 's14');
  p = await fresh('?s=near&home=1'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); assert.match(await S('.rt').innerText(), /あと\s*1\s*こ/); await p.waitForTimeout(500); await shot(p, 's12');
  p = await fresh('?s=yet&empty=1&home=1'); await p.evaluate(() => dispatchEvent(new Event('lb-submit-open'))); assert.strictEqual((await S('.rt').innerText()).trim(), '', '集める物が無い日は、数を出さない');
  p = await fresh('?s=none&home=1'); assert.ok(!(await vis(p, '#t')) && !(await vis(p, '#w')), '名簿にいない・先生には出さない');
  assert.deepStrictEqual(errs, []); await b.close(); srv.close(); console.log('submit ui ok');
})().catch(e => { console.error(e); process.exit(1); });
