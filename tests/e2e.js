const vm = require('vm'), fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { makeEnv } = require('./gas-mock');
const WEB = path.join(__dirname, '../web'), OUT = path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];

(async () => {
  // ---- backend จำลอง ----
  const master = JSON.parse(fs.readFileSync(path.join(__dirname, 'master-fixture.json'), 'utf8'));
  const env = makeEnv({ master, config: [['รายการ', 'ค่า', ''], ['REVIEW_WARN_DAYS', '60', '']] });
  const dc = env.folder('BRS.Document control', env.root); env.props.DC_FOLDER_ID = dc.id; env.props.ADMIN_PASSWORD = 'pw';
  const old = env.folder('WI 2569', env.root); env.sheets.Config.data.push(['FOLDER_WI', old.id, '']);
  async function mkpdf(title, pages) {
    const d = await PDFDocument.create(); const f = await d.embedFont(StandardFonts.Helvetica);
    for (let i = 1; i <= pages; i++) { const p = d.addPage([595, 842]); p.drawText(title, { x: 60, y: 760, size: 22, font: f, color: rgb(0.1, 0.2, 0.3) });
      p.drawText('Page ' + i + ' - sample procedure text', { x: 60, y: 720, size: 12, font: f }); p.drawRectangle({ x: 60, y: 400, width: 475, height: 280, borderColor: rgb(.6, .6, .6), borderWidth: 1 }); }
    return Buffer.from(await d.save());
  }
  env.file('WI-CL-05-005-01 การเจาะเลือด.pdf', await mkpdf('WI-CL-05-005-01 Blood collection', 2), 'application/pdf', old);
  env.file('WI-CL-05-001-01 คิว.pdf', await mkpdf('WI-CL-05-001-01 Queue system', 1), 'application/pdf', old);
  const ctx = vm.createContext(env.ctx);
  ['Code.gs', 'AdminApi.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, '../gas', f), 'utf8'), ctx));
  ctx.setup();
  ctx.adminScan_({ apply: true }, 'test');
  const cfg = Object.fromEntries(env.sheets.Config.data.map(r => [r[0], r[1]]));
  // เอกสารเปลี่ยน Rev ล่าสุด (ป้ายแก้ไขใหม่) และไฟล์ใน Inbox
  const H = env.sheets.MasterList.data[0];
  const r34 = env.sheets.MasterList.data.find(r => r[2] === 'FM-CL-05-034');
  const t = new Date(); r34[H.indexOf('วันที่เปลี่ยน Rev ล่าสุด')] = `${String(t.getDate()).padStart(2, '0')}/${String(t.getMonth() + 1).padStart(2, '0')}/${t.getFullYear() + 543}`;
  const inbox = env.folders[cfg.INBOX_FOLDER_ID];
  env.file('WI-CL-05-003-01 การตรวจสอบเอกสาร.pdf', await mkpdf('x', 1), 'application/pdf', inbox);
  env.file('WI-CL-05-004-01 ระบบเตรียมหลอด.pdf', await mkpdf('x', 1), 'application/pdf', inbox);
  env.file('FM-CL-05-076-00 แบบบันทึกใหม่.pdf', await mkpdf('x', 1), 'application/pdf', inbox);
  env.file('scan001.pdf', await mkpdf('x', 1), 'application/pdf', inbox);

  // ---- static server แบบ Cloudflare Pages (_redirects) ----
  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.startsWith('/d/')) p = '/viewer.html'; if (p === '/') p = '/index.html'; if (p === '/admin') p = '/admin.html';
    const f = path.join(WEB, p);
    if (!f.startsWith(WEB) || !fs.existsSync(f)) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;

  const browser = await chromium.launch();
  async function page(vp, api = true) {
    const ctxb = await browser.newContext({ viewport: vp, deviceScaleFactor: 1 });
    const pg = await ctxb.newPage();
    pg.on('pageerror', e => errors.push(e.message));
    pg.on('console', m => { if (m.type() === 'error' && !/ERR_FAILED|Failed to load resource/.test(m.text())) errors.push('console: ' + m.text()); });
    await pg.route('**/*', async route => {
      const u = route.request().url();
      if (u.includes('fonts.g')) return route.abort();
      if (u.includes('cdnjs.cloudflare.com/ajax/libs/pdf.js')) return route.fulfill({ path: path.join(__dirname, 'node_modules/pdfjs-dist/build/' + (u.includes('worker') ? 'pdf.worker.min.js' : 'pdf.min.js')), contentType: 'text/javascript' });
      if (u.includes('cdnjs.cloudflare.com/ajax/libs/xlsx')) return route.fulfill({ path: path.join(__dirname, 'node_modules/xlsx/dist/xlsx.full.min.js'), contentType: 'text/javascript' });
      if (u.endsWith('/config.js')) return route.fulfill({ contentType: 'text/javascript', body: `window.DC_CONFIG={API_URL:${api ? "'https://api.test/exec'" : "''"},UNIT_NAME:'หน่วยเจาะเลือดเก็บสิ่งส่งตรวจและ POCT',DEPT_NAME:'งานห้องปฏิบัติการเวชศาสตร์ชันสูตร'}` });
      if (u.startsWith('https://api.test/')) {
        const req = route.request(); let out;
        if (req.method() === 'POST') out = ctx.doPost({ postData: { contents: req.postData() } });
        else out = ctx.doGet({ parameter: Object.fromEntries(new URL(u).searchParams) });
        return route.fulfill({ contentType: 'application/json', body: out.content, headers: { 'Access-Control-Allow-Origin': '*' } });
      }
      return route.continue();
    });
    return pg;
  }
  const shot = (pg, n, o) => pg.screenshot(Object.assign({ path: path.join(OUT, n + '.png') }, o || {}));
  const check = (c, m) => { if (!c) { errors.push('FAIL: ' + m); console.log('FAIL', m); } else console.log('ok', m); };

  // หน้าผู้ใช้
  let pg = await page({ width: 1280, height: 900 });
  await pg.goto(base + '/'); await pg.waitForSelector('.doc');
  check(await pg.textContent('#total') === '100', 'total 100');
  await shot(pg, '01-index-desktop');
  await pg.fill('#q', 'เสมหะ'); await pg.waitForTimeout(100);
  check((await pg.textContent('#cnt')).startsWith('พบ '), 'search count ' + await pg.textContent('#cnt'));
  await pg.fill('#q', ''); await pg.click('.tile[data-t="WI"]');
  await pg.click('#d-WI-CL-05-005 > button');
  check(await pg.isVisible('#d-WI-CL-05-005 .det'), 'detail opens');
  check(await pg.locator('#d-WI-CL-05-005 a.btn.pri').count() === 1, 'open button when file linked');
  await shot(pg, '02-index-detail');
  check(await pg.locator('#newOnly').isVisible(), 'new badge filter visible');
  await pg.click('#d-WI-CL-05-005 a.btn.pri'); await pg.waitForURL('**/d/WI-CL-05-005');
  await pg.waitForSelector('.page canvas'); await pg.waitForFunction(() => !document.getElementById('print').disabled);
  check(await pg.locator('.page').count() === 2, 'viewer renders 2 pages');
  await shot(pg, '03-viewer');
  await pg.emulateMedia({ media: 'print' }); await shot(pg, '04-viewer-print', { fullPage: true }); await pg.emulateMedia({ media: 'screen' });
  await pg.goto(base + '/d/FM-CL-05-006'); await pg.waitForSelector('.msg.bad');
  check((await pg.textContent('.msg.bad')).includes('ไม่พบ'), 'cancelled doc message');
  await pg.close();

  pg = await page({ width: 390, height: 844 });
  await pg.goto(base + '/'); await pg.waitForSelector('.doc'); await shot(pg, '05-index-mobile');
  const sw = await pg.evaluate(() => document.documentElement.scrollWidth); check(sw <= 390, 'no horizontal overflow mobile ' + sw);
  await pg.close();

  pg = await page({ width: 1280, height: 900 }, false);
  await pg.goto(base + '/'); await pg.waitForSelector('.doc');
  check((await pg.textContent('#foot')).includes('ข้อมูลตัวอย่าง'), 'demo mode works');
  await pg.close();

  // Admin
  pg = await page({ width: 1280, height: 900 });
  await pg.goto(base + '/admin.html'); await pg.waitForSelector('#loginForm');
  await pg.fill('#lname', 'Document control'); await pg.fill('#lpass', 'bad'); await pg.click('#loginForm button');
  await pg.waitForSelector('#lmsg .msg.bad'); check((await pg.textContent('#lmsg')).includes('ไม่ถูกต้อง'), 'bad login msg');
  await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button');
  await pg.waitForSelector('.kpi'); await pg.waitForTimeout(200);
  await shot(pg, '06-admin-review', { fullPage: false });
  await pg.click('a[href="#scan"]'); await pg.click('#scanBtn'); await pg.waitForSelector('#scanOut h3');
  await pg.click('a[href="#import"]'); await pg.fill('#startDate', '31/01/2570'); await pg.click('#checkInbox'); await pg.waitForSelector('#commit');
  await shot(pg, '07-admin-import', { fullPage: true });
  await pg.click('#commit'); await pg.waitForSelector('dialog[open]'); await shot(pg, '08-admin-confirm');
  await pg.click('#dlgYes'); await pg.waitForSelector('#importResult .msg', { timeout: 10000 });
  check((await pg.textContent('#importResult')).includes('สำเร็จ 3'), 'commit 3 via UI');
  const dl = pg.waitForEvent('download'); await pg.click('a[href="#review"]'); await pg.click('#exportBtn'); const d = await dl;
  await d.saveAs(path.join(OUT, 'export.xlsx')); check(fs.statSync(path.join(OUT, 'export.xlsx')).size > 5000, 'excel exported');
  await pg.click('a[href="#history"]'); await pg.waitForSelector('#histOut table'); await shot(pg, '09-admin-history');
  await pg.close();
  pg = await page({ width: 390, height: 844 });
  await pg.goto(base + '/admin.html'); await pg.fill('#lname', 'm'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('.kpi');
  await shot(pg, '10-admin-mobile', { fullPage: false });
  const sw2 = await pg.evaluate(() => document.documentElement.scrollWidth); check(sw2 <= 390, 'admin no overflow mobile ' + sw2);
  await browser.close(); srv.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'ALL OK');
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
