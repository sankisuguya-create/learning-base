// 画面の確かめ（Playwright。npm run ui）：見本ページを開き、エラー・中国語フォント・入れ子のボタンが無いこと、先生モードの切り替えが保存されることを見る
const { chromium } = require('playwright'), http = require('http'), fs = require('fs'), path = require('path');
const root = path.join(__dirname, '..');
const srv = http.createServer((q, r) => { const f = path.join(root, decodeURIComponent(q.url.split('?')[0])); fs.readFile(f, (e, d) => { r.writeHead(e ? 404 : 200, { 'Content-Type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : f.endsWith('.json') ? 'application/json' : 'text/html; charset=utf-8' }); r.end(d); }); }).listen(0);
(async () => {
  const port = srv.address().port, b = await chromium.launch(), fails = [];
  const CN = /WenQuanYi|SimSun|YaHei|PingFang|CJK SC|CJK TC|Heiti/;
  for (const role of ['child3', 'child1', 'teacher', 'guest']) {
    const p = await b.newPage({ viewport: { width: 1366, height: 768 } });
    const errs = []; p.on('pageerror', e => errs.push(e.message));
    await p.goto(`http://localhost:${port}/web/demo.html?role=${role}`); await p.waitForTimeout(700);
    if (errs.length) fails.push(role + ': ' + errs.join(' / '));
    if (await p.locator('button button').count()) fails.push(role + ': ボタンの中にボタン');
    const cdp = await p.context().newCDPSession(p); await cdp.send('DOM.enable'); await cdp.send('CSS.enable');
    const doc = await cdp.send('DOM.getDocument'); const q = await cdp.send('DOM.querySelectorAll', { nodeId: doc.root.nodeId, selector: '.lb h1,.lb-name,.lb-title' });
    for (const id of q.nodeIds) { const f = await cdp.send('CSS.getPlatformFontsForNode', { nodeId: id }); f.fonts.forEach(x => { if (CN.test(x.familyName)) fails.push(role + ': 中国語フォント ' + x.familyName); }); }
    if (role === 'child3' && (await p.locator('.lb-nowcard').count()) !== 2) fails.push('child3: いまの学習が2件でない');
    if (role === 'child3') {   // 国語はページが1つ（漢字の森）：タイルが直接開く
      const t = p.locator('.lb-tile[data-subject=kokugo]');
      if ((await t.getAttribute('data-act')) !== 'open' || (await t.getAttribute('data-id')) !== 'kanzi') fails.push('child3: 1つだけの教科のタイルが直接開かない');
      if ((await p.locator('.lb-tile[data-subject=sansu]').getAttribute('data-act')) !== 'subject') fails.push('child3: 算数のタイルが教科の画面へ行かない');
      // 総合（といボード）：タイルが直接開く。開く先はハブの links の url
      const tb = p.locator('.lb-tile[data-subject=sogo]');
      if ((await tb.getAttribute('data-id')) !== 'toi-board') fails.push('child3: 総合のタイルがといボードを開かない');
      let opened = ''; await p.exposeFunction('lbOpened', u => { opened = u; });
      await p.evaluate(() => { window.LB_PLATFORM.open = u => window.lbOpened(u); });
      await tb.click(); await p.waitForTimeout(200);
      if (opened !== 'https://example.com/toi-board') fails.push('child3: といボードの URL が違う: ' + opened);
      // 算数の中：単元のタイルは教科の淡い色（算数＝水色。メニューの教科タイルと同じ作り）
      await p.click('[data-act=subject][data-id=sansu]'); await p.waitForTimeout(200);
      const bg = await p.$eval('.lb-htile[data-id=tamath-kuku]', e => getComputedStyle(e).backgroundColor);
      if (bg !== 'rgb(215, 237, 249)') fails.push('child3: 九九のタイルが算数の淡い色でない: ' + bg);
      // 右下のテレビ：教科のページでは画面がその教科
      if (!/subjects\/sansu\.svg$/.test(await p.getAttribute('.lb-tv', 'src'))) fails.push('child3: 算数のページでテレビの画面が算数でない');
      const tvBox = await p.$eval('.lb-tv', e => { const r = e.getBoundingClientRect(); return getComputedStyle(e).position + ':' + Math.round(innerWidth - r.right) + ',' + Math.round(innerHeight - r.bottom); });
      if (tvBox !== 'fixed:28,16') fails.push('child3: テレビが右下に固定されていない: ' + tvBox);
    }
    if (role === 'teacher') {   // 今週の3件：先生の画面の一番上。押すと消える
      if ((await p.locator('.lb-alert:not([data-kind=result])').count()) !== 3) fails.push('teacher: 今週の3件が3件でない');
      const first = await p.locator('.lb h2').first().textContent();
      if (first !== '今週の3件') fails.push('teacher: 今週の3件が一番上にない: ' + first);
      await p.click('.lb-alert [data-act=decide][data-how=changed]'); await p.waitForTimeout(400);
      if ((await p.locator('.lb-alert:not([data-kind=result])').count()) !== 2) fails.push('teacher: 判断が変わった を押しても消えない');
      await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('lb-demo') || '{}'); delete s.now3; localStorage.setItem('lb-demo', JSON.stringify(s)); });
      await p.goto(p.url()); await p.waitForTimeout(600);
    }
    if (role === 'teacher') {   // 手を打つ（指示）：期間とおすすめを選んで指示 → カードが消え「手を打っている」に出る。結果のカード・やめる
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
      if (!(await p.locator('.lb-alert[data-kind=result]').count())) fails.push('teacher: 指示の結果のカードが出ない');
      if ((await p.locator('[data-act=direct-open]').count()) !== 2) fails.push('teacher: 手を打つ が指示を受け取れる項目だけに出ない');
      await p.click('[data-act=direct-open]');
      if ((await p.locator('.lb-seg[aria-checked=true]').textContent()) !== '2週間') fails.push('teacher: 期間の既定が2週間でない');
      if ((await p.locator('[data-act=direct-show]').getAttribute('aria-checked')) !== 'false') fails.push('teacher: おすすめの既定が「見せない」でない');
      await p.click('[data-act=direct-days][data-days="7"]'); await p.click('[data-act=direct-show]');
      await p.click('[data-act=direct]'); await p.waitForTimeout(400);
      const dirs = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-demo') || '{}').dirs || []);
      if (dirs.length !== 1 || dirs[0].show !== true) fails.push('teacher: 指示が保存されない／おすすめが渡らない: ' + JSON.stringify(dirs));
      if ((await p.locator('.lb-alert:not([data-kind=result])').count()) !== 2) fails.push('teacher: 指示した項目が消えない');
      if (!/★おすすめを見せている/.test(await p.locator('.lb-dlist').textContent())) fails.push('teacher: 手を打っている に出ない');
      await p.click('[data-act=direct-end]'); await p.waitForTimeout(300);
      if (await p.locator('.lb-dlist').count()) fails.push('teacher: 指示をやめられない');
      await p.click('[data-act=result][data-again=""]'); await p.waitForTimeout(300);
      if (await p.locator('.lb-alert[data-kind=result]').count()) fails.push('teacher: 結果の「見た」で消えない');
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
    }
    if (role === 'teacher') {   // 撮影用・気づき・閾値を見直す・改善用の書き出し
      await p.click('.lb-tbar [data-act=shot]'); await p.waitForTimeout(100);
      const who = await p.locator('.lb-alert:not([data-kind=result]) .lb-alert-who').first().textContent();
      if (!/^見本/.test(who)) fails.push('teacher: 撮影用で見本の名前にならない: ' + who);
      if ((await p.locator('.lb-alert:not([data-kind=result]) .lb-alert-kind').first().textContent()) !== '▼ 急に崩れた') fails.push('teacher: 撮影用の種類の名前が出ない');
      if (/いとう|あおき/.test(await p.locator('#lb').textContent())) fails.push('teacher: 撮影用に実際の名前が残る');
      if (!(await p.locator('.lb-dock-tag.shot').count())) fails.push('teacher: 撮影用の表示だと分からない');
      if (await p.locator('[data-act=tune], [data-act=export]').count()) fails.push('teacher: 撮影用に所有者の欄が出る');
      let opened2 = ''; await p.exposeFunction('lbOpened3', u => { opened2 = u; });
      await p.evaluate(() => { window.LB_PLATFORM.open = u => window.lbOpened3(u); });
      await p.click('.lb-nowcard'); await p.waitForTimeout(100);
      if (opened2) fails.push('teacher: 撮影用でページが開いた');
      await p.click('[data-act=decide][data-how=changed]'); await p.waitForTimeout(300);
      const kept = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-demo') || '{}').now3);
      if (kept && kept.length !== 2) fails.push('teacher: 撮影用で判断が記録された');
      await p.click('.lb-tbar [data-act=shot]'); await p.waitForTimeout(100);
      if (!/いとう|あおき/.test(await p.locator('.lb-alert:not([data-kind=result]) .lb-alert-who').first().textContent())) fails.push('teacher: 撮影用を戻せない');
      if (await p.locator('.lb-fb').count()) fails.push('teacher: 先生モードでないのに気づきの欄が出る');
      await p.click('.lb-tbar [data-act=edit]'); await p.waitForTimeout(100);
      if (!(await p.locator('.lb-fb').count())) fails.push('teacher: 先生モードで気づきの欄が出ない');
      // 転入・転出：ふだんは閉じている。転出を入れると一覧に出て、取り消せる
      if (await p.locator('#lb-mvkid').count()) fails.push('teacher: 転入・転出が開いたまま');
      await p.click('[data-act=mv]'); await p.selectOption('#lb-mvkid', 'La');
      const h = await p.$$eval('.lb-mvrow input,.lb-mvrow select,.lb-mvrow button', a => a.map(e => e.getBoundingClientRect().height)); if (Math.min(...h) < 48) fails.push('teacher: 転入・転出の押す所が 48px より小さい: ' + h.join('|'));
      if (process.env.SHOT_MV) await p.locator('.lb-fb').first().screenshot({ path: process.env.SHOT_MV });
      await p.click('[data-act=mv-out]'); await p.waitForTimeout(300);
      if (!/あおき そら/.test((await p.locator('.lb-fb .lb-dlist').first().textContent().catch(() => '')) || '')) fails.push('teacher: 転出が一覧に出ない');
      if (process.env.SHOT_MV) await p.locator('.lb-fb').first().screenshot({ path: process.env.SHOT_MV.replace('.png', '2.png') });
      await p.click('[data-act=mv-undo]'); await p.waitForTimeout(300);
      if (await p.locator('[data-act=mv-undo]').count()) fails.push('teacher: 転出を取り消せない');
      await p.click('[data-act=mv] >> nth=0'); await p.waitForTimeout(100);
      await p.fill('#lb-fbtext', '九九のタイルが小さい');
      await p.click('.lb-tbar [data-act=shot]'); await p.click('.lb-tbar [data-act=shot]');     // 描き直しても書きかけが残る
      if ((await p.inputValue('#lb-fbtext')) !== '九九のタイルが小さい') fails.push('teacher: 描き直しで気づきの書きかけが消える');
      await p.click('[data-act=fb]'); await p.waitForTimeout(400);
      const fb = await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo') || '{}').fb || []).map(x => x.t).join());
      if (fb !== '九九のタイルが小さい') fails.push('teacher: 気づきが送られない: ' + fb);
      await p.click('[data-act=export]'); await p.waitForTimeout(400);
      if (!/失敗と速さ/.test(await p.inputValue('#lb-exptext'))) fails.push('teacher: 書き出しの文が出ない');
      await p.click('[data-act=export-close]');
      // 閾値を見直す：値を変えて数える → 入れた値なら の行。保存すると「変えている」
      await p.click('[data-act=tune]'); await p.waitForTimeout(400);
      if ((await p.locator('.lb-rule input').count()) < 10) fails.push('teacher: 閾値の項目が出ない');
      if ((await p.inputValue('[data-path="drop.accDrop"]')) !== '15') fails.push('teacher: 下がり幅がポイントで出ない');
      await p.fill('[data-path="drop.accDrop"]', '10'); await p.click('[data-act=rule-try]'); await p.waitForTimeout(400);
      if (!(await p.locator('.lb-tried').count())) fails.push('teacher: 入れた値で数えた結果が出ない');
      if ((await p.inputValue('[data-path="drop.accDrop"]')) !== '10') fails.push('teacher: 数えた後に入れた値が消える');
      await p.click('[data-act=rule-save]'); await p.waitForTimeout(400);
      const saved2 = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-demo') || '{}').rules || {});
      if (saved2['drop.accDrop'] !== 0.1) fails.push('teacher: 閾値が元の値（0.1）で保存されない: ' + JSON.stringify(saved2));
      if (!/変えている/.test(await p.locator('.lb-rule').first().textContent())) fails.push('teacher: 変えている印が出ない');
      await p.click('[data-act=back]');
      await p.click('.lb-tbar [data-act=edit]'); await p.waitForTimeout(100);   // 先生モードを戻す
      if (await p.locator('.lb-fb').count()) fails.push('teacher: 先生モードを切っても気づきの欄が残る');
      await p.evaluate(() => { const s = JSON.parse(localStorage.getItem('lb-demo') || '{}'); delete s.fb; delete s.rules; localStorage.setItem('lb-demo', JSON.stringify(s)); });
    }
    if (role === 'child3') {   // ブラウザの「戻る」：教科からホームへ（学習BASE の外へ出ない）。「← もどる」の後に空振りの履歴を残さない
      // 本番と同じく、別の origin の枠（iframe）の中でも確かめる
      const page = `http://localhost:${port}/web/demo.html?role=child3`;
      for (const framed of [false, true]) {
        const n = 'child3 戻る' + (framed ? '（枠の中）' : '') + ': ', h = await b.newPage({ viewport: { width: 1366, height: 768 } });
        await h.goto(`http://localhost:${port}/README.md`);
        if (framed) {
          const out = http.createServer((q, r) => { r.writeHead(200, { 'Content-Type': 'text/html' }); r.end(`<iframe src="${page}" style="width:1300px;height:700px" sandbox="allow-scripts allow-same-origin allow-popups"></iframe>`); }).listen(0, '127.0.0.1');
          await new Promise(ok => out.once('listening', ok)); out.unref();
          await h.goto(`http://127.0.0.1:${out.address().port}/`);
        } else await h.goto(page);
        const outer = h.url(), f = () => framed ? h.frames()[1] : h.mainFrame(), sub = () => f().locator('.lb-shead').count();
        const enter = async () => { await f().click('[data-act=subject][data-id=sansu]'); await h.waitForTimeout(150); };
        const step = async js => { await h.evaluate(js).catch(() => {}); await h.waitForTimeout(400); };   // 外側の履歴を動かす（ブラウザのボタンと同じ）
        await f().waitForSelector('[data-act=subject]'); await enter();
        if (!await sub()) fails.push(n + '教科が開かない');
        await step('history.back()');
        if (h.url() !== outer || await sub() || !await f().locator('.lb-tile').count()) fails.push(n + '教科から戻るとホームにならない');
        await step('history.forward()'); if (!await sub()) fails.push(n + '「進む」で教科に戻らない');
        for (let i = 0; i < 3; i++) { await f().click('[data-act=back]'); await enter(); }   // 出入りをくり返しても1段だけ
        await f().evaluate(() => { document.querySelector('[data-act=back]').click(); document.querySelector('[data-act=subject][data-id=sansu]').click(); });   // 続けて押す
        await h.waitForTimeout(300); if (!await sub()) fails.push(n + '続けて押すと教科が閉じる');
        await step('history.back()'); if (h.url() !== outer || await sub()) fails.push(n + '出入りの後、戻るでホームにならない');
        await enter(); await f().click('[data-act=back]'); await h.waitForTimeout(300);
        await step('history.back()'); if (h.url() === outer) fails.push(n + '「← もどる」の後に空振りの履歴が残る');
        await h.close();
      }
    }
    if (role === 'child3') {   // 記録：行き止まり・始めるまで（経路）を覚え、次に開いた時に送って消す。画面の JavaScript の失敗を送る
      await p.evaluate(() => localStorage.clear()); await p.goto(`http://localhost:${port}/web/demo.html?role=child3`); await p.waitForTimeout(700);
      await p.evaluate(() => { window.LB_PLATFORM.open = () => {}; });
      await p.click('[data-act=subject][data-id=sansu]'); await p.click('[data-act=back]');
      if (await p.evaluate(() => localStorage.getItem('lb-dead')) !== '1') fails.push('child3: 行き止まりを覚えない');
      await p.click('.lb-nowcard'); await p.waitForTimeout(100);
      const st = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-start') || 'null'));
      if (!st || st.path !== 'now' || !(st.ms >= 0)) fails.push('child3: 始めるまでを覚えない: ' + JSON.stringify(st));
      await p.reload(); await p.waitForTimeout(700);
      const sent = await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo') || '{}').boots || []).pop());
      if (!sent || !sent.start || sent.start.path !== 'now' || sent.dead !== 1) fails.push('child3: 前回分が次に開いた時に送られない: ' + JSON.stringify(sent));
      if (await p.evaluate(() => localStorage.getItem('lb-dead')) !== '0') fails.push('child3: 送った分が消えない');
      await p.evaluate(() => setTimeout(() => { throw new Error('見本の失敗'); }, 0)); await p.waitForTimeout(400);
      const rep = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-demo') || '{}').reports || []);
      if (!rep.some(r => r[0] === 'jserror' && /見本の失敗/.test(r[1]))) fails.push('child3: 画面の失敗が送られない: ' + JSON.stringify(rep));
      await p.evaluate(() => localStorage.clear());
    }
    if (role === 'child3' && (await p.locator('.lb-fb, [data-act=shot], [data-act=export], [data-act=tune]').count())) fails.push('child3: 児童に先生の欄が出る');
    if (role === 'child3' && await p.locator('.lb-alert:not([data-kind=result])').count()) fails.push('child3: 児童に今週の3件が出る');
    if (role === 'teacher') {   // 算数は代わりに取り組むに対応：欄が出て、選んで開くと &as=<学習者ID>。対応していないページ（といボード）は開かない
      if (!(await p.locator('#lb-as').count())) fails.push('teacher: 「代わりに取り組む」が出ない');
      let opened = ''; await p.exposeFunction('lbOpened2', u => { opened = u; });
      await p.evaluate(() => { window.LB_PLATFORM.open = u => window.lbOpened2(u); });
      await p.selectOption('#lb-as', 'Lc');
      await p.click('[data-act=subject][data-id=sansu]'); await p.click('[data-act=open][data-id=tamath-kuku]'); await p.waitForTimeout(200);
      if (!/app=tamath&unit=kuku&as=Lc$/.test(opened)) fails.push('teacher: 代わりに取り組む時の URL が違う: ' + opened);
      opened = '';
      await p.click('[data-act=back]'); await p.click('.lb-tile[data-subject=sogo]'); await p.waitForTimeout(200);
      if (opened) fails.push('teacher: 代わりに取り組むに対応していないページが開いた');
      await p.goto(p.url()); await p.waitForTimeout(600);
    }
    if (role === 'teacher') {   // 開く先（漢字の森・といボード）：所有者は先生モードで URL を入れられる。URL が無いページは児童に出さない
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
      await p.click('[data-act=edit]'); await p.click('[data-act=subject][data-id=kokugo]'); await p.waitForTimeout(200);
      if (!/設定ずみ/.test(await p.locator('.lb-linkpanel').textContent())) fails.push('teacher: 開く先の欄が出ない');
      await p.click('[data-act=link-edit][data-id=kanzi]'); await p.fill('#lb-linkurl', '');
      await p.click('[data-act=link-save]'); await p.waitForTimeout(300);
      if (!/まだ/.test(await p.locator('.lb-linkpanel').textContent())) fails.push('teacher: URL を消しても「まだ」にならない');
      const kidTiles = await p.goto(`http://localhost:${port}/web/demo.html?role=child3`).then(() => p.waitForTimeout(600)).then(() => p.locator('.lb-tile[data-subject=kokugo]').count());
      if (kidTiles) fails.push('child3: 開く先の URL が無い漢字の森が児童に出る');
      await p.goto(`http://localhost:${port}/web/demo.html?role=teacher`); await p.waitForTimeout(600);
      await p.click('[data-act=edit]'); await p.click('[data-act=subject][data-id=kokugo]');
      await p.click('[data-act=link-edit][data-id=kanzi]'); await p.fill('#lb-linkurl', 'https://script.google.com/a/macros/edu.nishi.or.jp/s/AKfy123/exec'); await p.click('[data-act=link-save]'); await p.waitForTimeout(300);
      const kid2 = await p.goto(`http://localhost:${port}/web/demo.html?role=child3`).then(() => p.waitForTimeout(600)).then(() => p.locator('.lb-tile[data-subject=kokugo]').getAttribute('data-id'));
      if (kid2 !== 'kanzi') fails.push('child3: URL を入れた漢字の森が児童に出ない');
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.goto(`http://localhost:${port}/web/demo.html?role=teacher`); await p.waitForTimeout(600);
    }
    if (role === 'child3') {   // 国語（漢字の森）：準備の前は開く先のリンク、準備ができたら学習BASE の中のアプリを開く
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
      let o1 = ''; await p.exposeFunction('lbOpenK', u => { o1 = u; });
      await p.evaluate(() => { window.LB_PLATFORM.open = u => window.lbOpenK(u); });
      await p.click('.lb-tile[data-subject=kokugo]'); await p.waitForTimeout(200);
      if (o1 !== 'https://example.com/kanzi') fails.push('child3: 準備の前の漢字の森がリンクを開かない: ' + o1);
      await p.evaluate(() => localStorage.setItem('lb-demo', JSON.stringify({ kanziReady: true }))); await p.reload(); await p.waitForTimeout(700);
      await p.evaluate(() => { window.LB_PLATFORM.open = u => window.lbOpenK(u); });
      await p.click('.lb-tile[data-subject=kokugo]'); await p.waitForTimeout(200);
      if (!/[?&]app=kanzi$/.test(o1)) fails.push('child3: 準備ができた漢字の森が学習BASE の中で開かない: ' + o1);
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
    }
    if (role === 'teacher') {   // 漢字の森の名簿（所有者）：照らし合わせ → 切り替え → 戻す
      await p.evaluate(() => localStorage.setItem('lb-demo', JSON.stringify({ kanziReady: true }))); await p.reload(); await p.waitForTimeout(700);
      await p.click('.lb-tbar [data-act=edit]'); await p.waitForTimeout(100);
      await p.click('[data-act=kroster]'); await p.waitForTimeout(300);
      if (!/漢字の森のシート/.test(await p.locator('.lb-export').textContent())) fails.push('teacher: 漢字の森の名簿の照らし合わせが出ない');
      await p.click('[data-act=kroster-use]'); await p.waitForTimeout(300);
      if (!/学習BASE の名簿と担当/.test(await p.locator('.lb-export').textContent())) fails.push('teacher: 切り替えた後の表示にならない');
      await p.click('[data-act=kroster-back]'); await p.waitForTimeout(300);
      if (!/漢字の森のシート/.test(await p.locator('.lb-export').textContent())) fails.push('teacher: 戻せない');
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
    }
    if (role === 'child3') {   // 開くのを速く：枠に入れたホームの情報を使う（homeBoot を呼ばない）。記録は表示の後に送る。開く時は「ひらいています…」
      await p.evaluate(() => localStorage.setItem('lb-rt', '3000'));
      await p.goto(`http://localhost:${port}/web/demo.html?role=child3&embed=1`);
      await p.waitForFunction(() => (JSON.parse(localStorage.getItem('lb-demo') || '{}').beats || []).length && document.querySelector('link[href*="Zen+Old+Mincho"]'), null, { timeout: 5000 }).catch(() => {});
      const calls = await p.evaluate(() => window.LB_CALLS || []);
      if (calls.includes('homeBoot')) fails.push('child3: 枠にホームの情報があるのに homeBoot を呼ぶ');
      if (!calls.includes('homeBeat')) fails.push('child3: 前回分の記録を表示の後に送らない');
      const beat = await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo') || '{}').beats || []).pop());
      if (!beat || beat.lastMs !== 3000) fails.push('child3: 送る記録に前回の時間が無い: ' + JSON.stringify(beat));
      if (!(await p.locator('.lb-nowcard').count())) fails.push('child3: 枠の情報で表示できない');
      if (!(Number(await p.evaluate(() => localStorage.getItem('lb-rt'))) > 0)) fails.push('child3: 開いてから使えるまでの時間を覚えない');
      await p.evaluate(() => { window.LB_PLATFORM.open = () => {}; });
      await p.click('.lb-nowcard'); await p.waitForTimeout(100);
      if (!/ひらいて/.test(await p.locator('.lb-opening').textContent())) fails.push('child3: 開く時に「ひらいています」が出ない');
      await p.evaluate(() => document.querySelectorAll('.lb-opening').forEach(e => e.remove()));
      const links = await p.evaluate(() => Array.from(document.querySelectorAll('link[href*="Zen+Old+Mincho"]')).map(l => decodeURIComponent(l.href)).join(''));
      if (!/九/.test(links) || !/算/.test(links)) fails.push('child3: 教科の題の明朝を先に読んでいない');   // 文字は1回ずつ並ぶ
      await p.evaluate(() => localStorage.removeItem('lb-demo'));
    }
    if (role === 'teacher') {   // 先生モードのオン／オフで、上の部分（帯・見出し・カード・タイル）が1px も動かない
      await p.evaluate(() => localStorage.removeItem('lb-demo')); await p.reload(); await p.waitForTimeout(700);
      const pos = async sel => JSON.stringify(await p.$$eval(sel, es => es.map(e => { const r = e.getBoundingClientRect(); return [r.x, r.y + scrollY, r.width, r.height].map(Math.round); })));   // ページの中の位置（押す時にスクロールしても比べられる）
      const A = '.lb-tbar, .lb-h:not(.lb-fb .lb-h), .lb-nowcard, .lb-tile, .lb-alert';   // 気づきの欄は先生モードの時だけ一番下に足される（上の部分は動かない）
      const h0 = await pos(A); await p.click('[data-act=edit]'); const h1 = await pos(A);
      if (h0 !== h1) fails.push('teacher: 先生モードでホームが動く');
      await p.click('[data-act=subject][data-id=sansu]'); await p.waitForTimeout(200);
      const s1 = await pos('.lb-shead, .lb-htile'); await p.click('.lb-tbar [data-act=edit]'); await p.waitForTimeout(100); const s0 = await pos('.lb-shead, .lb-htile');
      if (s0 !== s1) fails.push('teacher: 先生モードで教科の画面のタイルが動く');
      await p.click('.lb-tbar [data-act=shot]'); const s2 = await pos('.lb-shead, .lb-htile');
      if (s0 !== s2) fails.push('teacher: 撮影用で教科の画面のタイルが動く');
      await p.click('.lb-dock [data-act=shot]'); await p.click('[data-act=back]');
    }
    if (role === 'teacher') {   // 先生モード：スイッチ（オン／オフの文字）と帯。教科の中で ⠿ をドラッグ・矢印キーで並べかえ → 保存 → 児童も同じ順
      const sw = p.locator('[data-act=edit]');
      if ((await sw.getAttribute('role')) !== 'switch' || !/オフ/.test(await sw.textContent())) fails.push('teacher: 先生モードがオフと分かるスイッチでない');
      await sw.click();
      if ((await p.locator('[data-act=edit]').getAttribute('aria-checked')) !== 'true' || !/オン/.test(await p.locator('[data-act=edit]').textContent())) fails.push('teacher: 先生モードがオンと分からない');
      if (!(await p.locator('.lb-dock').count())) fails.push('teacher: 先生モードの下の帯が出ない');
      await p.click('[data-act=subject][data-id=sansu]'); await p.waitForTimeout(200);
      const ids0 = await p.$$eval('.lb-hgrid .lb-cell', cs => cs.map(c => c.dataset.id));
      const a0 = await p.locator('.lb-drag').nth(0).boundingBox(), t2 = await p.locator('.lb-hgrid .lb-cell').nth(2).boundingBox();
      await p.mouse.move(a0.x + 24, a0.y + 24); await p.mouse.down();
      await p.mouse.move(t2.x + t2.width / 2, t2.y + t2.height / 2, { steps: 8 }); await p.mouse.up(); await p.waitForTimeout(400);
      const ids1 = await p.$$eval('.lb-hgrid .lb-cell', cs => cs.map(c => c.dataset.id));
      if (ids1[2] !== ids0[0] || ids1[0] !== ids0[1]) fails.push('teacher: ドラッグで並ばない: ' + ids0.slice(0, 3) + ' → ' + ids1.slice(0, 3));
      const saved0 = await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo'))['3-1'].order || {}).sansu || []);
      if (saved0.join() !== ids1.join()) fails.push('teacher: 並びが保存されない');
      await p.locator('.lb-drag[data-drag="' + ids0[0] + '"]').focus(); await p.keyboard.press('ArrowLeft'); await p.waitForTimeout(300);
      const ids2 = await p.$$eval('.lb-hgrid .lb-cell', cs => cs.map(c => c.dataset.id));
      if (ids2[1] !== ids0[0]) fails.push('teacher: 矢印キーで動かない: ' + ids2.slice(0, 3));
      if ((await p.evaluate(() => document.activeElement && document.activeElement.dataset.drag)) !== ids0[0]) fails.push('teacher: 動かした後につまみに戻らない');
      const kidIds = await p.goto(`http://localhost:${port}/web/demo.html?role=child3`).then(() => p.waitForTimeout(600)).then(() => p.click('[data-act=subject][data-id=sansu]'))
        .then(() => p.$$eval('.lb-hgrid .lb-htile', cs => cs.map(c => c.dataset.id)));
      if (kidIds.slice(0, 3).join() !== ids2.slice(0, 3).join()) fails.push('teacher: 児童の画面が先生の並びにならない: ' + kidIds.slice(0, 3));
      if (await p.locator('.lb-drag').count()) fails.push('child3: 児童に並べかえのつまみが出る');
      await p.goto(`http://localhost:${port}/web/demo.html?role=teacher`); await p.waitForTimeout(600);
      await p.click('[data-act=edit]'); await p.click('[data-act=subject][data-id=sansu]'); await p.click('[data-act=order-reset]'); await p.waitForTimeout(300);
      if ((await p.$$eval('.lb-hgrid .lb-cell', cs => cs.map(c => c.dataset.id))).join() !== ids0.join()) fails.push('teacher: もとの並びに戻らない');
      await p.click('[data-act=back]'); await p.click('[data-act=edit]');
    }
    if (role === 'teacher') {
      await p.click('[data-act=edit]'); await p.click('[data-act=subject][data-id=sansu]');
      await p.click('.lb-htile[data-id=tamath-kuku]');                                         // 選ぶ → 下の帯で「みせる」を切る
      if ((await p.locator('.lb-cell.is-sel').getAttribute('data-id')) !== 'tamath-kuku') fails.push('teacher: 先生モードでタイルを押しても選ばれない');
      await p.click('.lb-dock [data-act=sel-pub]'); await p.waitForTimeout(400);
      if (!/かくしている/.test(await p.locator('.lb-cell[data-id=tamath-kuku] .lb-badges').textContent())) fails.push('teacher: かくしたタイルに印が出ない');
      // 文字：選んで「文字」→ 大きさ「大」・1文字目の後ろで改行（九｜九）→ タイルに出て学級ごとに保存。もとにもどせる
      await p.click('[data-act=sel-typo]'); await p.click('.lb-chip[data-size=l]'); await p.click('.lb-brgap[data-at="1"]'); await p.waitForTimeout(400);
      const ty = await p.$eval('.lb-htile[data-id=tamath-kuku] .t', e => e.className + '|' + e.innerHTML);
      if (!/sz-l/.test(ty) || !/<br>/.test(ty)) fails.push('teacher: 文字の大きさ・改行がタイルに出ない: ' + ty);
      const tySaved = await p.evaluate(() => JSON.stringify((JSON.parse(localStorage.getItem('lb-demo'))['3-1'].styles || {})['tamath-kuku']));
      if (tySaved !== '{"size":"l","br":[1]}') fails.push('teacher: 文字が保存されない: ' + tySaved);
      await p.click('[data-act=treset]'); await p.waitForTimeout(300);
      if (/<br>|sz-l/.test(await p.$eval('.lb-htile[data-id=tamath-kuku] .t', e => e.className + e.innerHTML))) fails.push('teacher: 文字をもとにもどせない');
      if (!/sz-s/.test(await p.$eval('.lb-htile[data-id=tamath-kuku] .t', e => e.className))) fails.push('teacher: 単元の文字の既定が小でない');
      // 一括：タイルを選んでいない時の「単元の文字（一括）」で特大 → 全部の単元が特大。単元ごとに決めたものが先
      await p.click('[data-act=sel-close]'); await p.click('.lb-chip[data-act=tsize-all][data-size=xl]'); await p.waitForTimeout(300);
      const allXl = await p.$$eval('.lb-htile .t', es => es.every(e => /sz-xl/.test(e.className)));
      if (!allXl) fails.push('teacher: 一括の大きさが全部の単元に効かない');
      await p.click('.lb-chip[data-act=tsize-all][data-size=s]'); await p.waitForTimeout(300);
      await p.click('.lb-htile[data-id=tamath-kuku]');
      // 改行：3つめのタイルを選んで「この前で改行」→ そのタイルから次の行。取り消せる
      { const ids = await p.$$eval('.lb-hgrid .lb-cell', es => es.map(e => e.getAttribute('data-id'))), third = ids[2];
        await p.click('.lb-htile[data-id=' + third + ']'); await p.click('.lb-dock [data-act=sel-row]'); await p.waitForTimeout(400);
        const y = await p.$$eval('.lb-hgrid .lb-cell', es => es.slice(0, 3).map(e => Math.round(e.getBoundingClientRect().top)));
        if (!(y[2] > y[1] && y[0] === y[1])) fails.push('teacher: 改行したタイルが次の行にならない: ' + y.join(','));
        if (!(await p.$('.lb-hgrid .lb-rowbr'))) fails.push('teacher: 改行の区切りが出ない');
        if (process.env.SHOT2) await p.screenshot({ path: process.env.SHOT2 });
        if (!(await p.evaluate(t => !!((JSON.parse(localStorage.getItem('lb-demo'))['3-1'].rows || {})[t]), third))) fails.push('teacher: 改行が保存されない');
        await p.click('.lb-dock [data-act=sel-row]'); await p.waitForTimeout(400);
        if (await p.$('.lb-hgrid .lb-rowbr')) fails.push('teacher: 改行を取り消せない');
        await p.click('.lb-htile[data-id=tamath-kuku]'); }
      // 色：選んで「色をえらぶ」→ 色を押す → タイルの色が変わり、学級ごとに保存。もとの色に戻せる
      await p.click('[data-act=sel-color]'); await p.click('.lb-pal[data-color=wine]'); await p.waitForTimeout(400);
      const bgw = await p.$eval('.lb-htile[data-id=tamath-kuku]', e => e.style.getPropertyValue('--pick'));   // 先生が選んだ色は左端の帯
      if (!/#900D2A/i.test(bgw)) fails.push('teacher: 選んだ色が左端の帯にならない: ' + bgw);
      const colSaved = await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo'))['3-1'].colors || {})['tamath-kuku']);
      if (colSaved !== 'wine') fails.push('teacher: 色が保存されない: ' + colSaved);
      // いろなし（白い地・帯なし）→ 教科の色（飾りなし・保存しない）
      await p.click('.lb-pal[data-color=none]'); await p.waitForTimeout(400);
      const plain = await p.$eval('.lb-htile[data-id=tamath-kuku]', e => [e.classList.contains('is-plain'), getComputedStyle(e).backgroundColor, e.style.getPropertyValue('--pick')]);
      if (!plain[0] || plain[1] !== 'rgb(255, 255, 255)' || plain[2]) fails.push('teacher: いろなし が白い地にならない: ' + plain.join('|'));
      if (await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo'))['3-1'].colors || {})['tamath-kuku']) !== 'none') fails.push('teacher: いろなし が保存されない');
      if (process.env.SHOT) await p.screenshot({ path: process.env.SHOT });
      await p.click('.lb-palette [data-act=color-reset]'); await p.waitForTimeout(400);
      const subj = await p.$eval('.lb-htile[data-id=tamath-kuku]', e => [e.classList.contains('is-plain'), e.style.getPropertyValue('--pick')]);
      if (subj[0] || subj[1]) fails.push('teacher: 教科の色 で飾りが消えない: ' + subj.join('|'));
      if ((await p.evaluate(() => (JSON.parse(localStorage.getItem('lb-demo'))['3-1'].colors || {})['tamath-kuku'])) !== undefined) fails.push('teacher: 教科の色 で保存が消えない');
      await p.click('.lb-pal[data-color=wine]'); await p.waitForTimeout(300);   // 以下の検査は wine の前提
      const saved = await p.evaluate(() => JSON.parse(localStorage.getItem('lb-demo'))['3-1'].publish['tamath-kuku']);
      if (saved !== false) fails.push('teacher: 公開の切り替えが保存されない');
      const nowColor = await p.goto(`http://localhost:${port}/web/demo.html?role=child3`).then(() => p.waitForTimeout(600)).then(() => p.$eval('.lb-nowcard .lb-title', e => getComputedStyle(e).color));
      if (nowColor !== 'rgb(26, 26, 26)') fails.push('いまの学習の文字が黒でない（地は白→教科の淡い色）: ' + nowColor);
      if (await p.locator('.lb-nowcard .lb-go').count()) fails.push('いまの学習に「はじめる」が残っている');
      if (await p.locator('[data-act=open][data-id=tamath-kuku]').count()) fails.push('かくしたページが児童に見える');
      await p.evaluate(() => localStorage.removeItem('lb-demo'));
    }
    await p.close();
  }
  await b.close(); srv.close();
  if (fails.length) { console.error(fails.join('\n')); process.exit(1); }
  console.log('ui ok');
})();
