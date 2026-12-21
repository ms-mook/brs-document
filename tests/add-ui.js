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

  let pg = await page({ width: 1280, height: 900 });
  await pg.goto(base + '/admin'); await pg.fill('#lname', 'มุก'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('.kpi');
  await pg.click('a[href="#add"]'); await pg.waitForSelector('#aType button');
  check((await pg.textContent('#aPrefix'))==='FM-CL-05-' && await pg.inputValue('#aNo')==='076', 'next number FM-076');
  await pg.click('[data-at="WI"]'); check(await pg.inputValue('#aNo')==='015', 'WI next 015: '+await pg.inputValue('#aNo'));
  await pg.click('[data-at="FM"]');
  await pg.fill('#aNo','034'); check((await pg.textContent('#aNoMsg')).includes('มีแล้ว'),'taken warning');
  await pg.fill('#aNo','076'); await pg.fill('#aName','แบบบันทึกอุณหภูมิตู้เย็น');
  await pg.fill('#aRefIn','WI-CL-05-007-01'); await pg.press('#aRefIn','Enter');
  check((await pg.textContent('#aRefs')).includes('WI-CL-05-007-01'),'ref chip added');
  await shot(pg,'20-add-empty',{fullPage:true});
  await pg.click('#aSave'); check((await pg.textContent('#aMsg')).includes('ไม่ครบ'),'blocks incomplete');
  await pg.fill('#aAuthor','ผู้ทดสอบ'); await pg.press('#aAuthor','Tab');
  await pg.setInputFiles('#aPdf',{name:'scan.pdf',mimeType:'application/pdf',buffer:await mkpdf('new',1)});
  await shot(pg,'21-add-filled',{fullPage:true});
  await pg.click('#aSave'); await pg.waitForSelector('dialog[open]'); await shot(pg,'22-add-confirm');
  await pg.click('#dlgYes'); await pg.waitForSelector('#aMsg .msg.ok',{timeout:10000});
  check((await pg.textContent('#aMsg')).includes('FM-CL-05-076-00'),'saved via UI');
  check(await pg.inputValue('#aNo')==='077','next number advanced');
  check((await pg.textContent('#aRecent')).includes('FM-CL-05-076-00'),'recent list updated');
  await pg.check('input[name=aSt][value="รอขึ้นทะเบียน"]'); await pg.fill('#aName','จองไว้'); await pg.fill('#aAuthor','ผู้ทดสอบ'); await pg.press('#aAuthor','Tab');
  await pg.setInputFiles('#aPdf',{name:'p.pdf',mimeType:'application/pdf',buffer:await mkpdf('p',1)});
  await pg.click('#aSave'); await pg.waitForSelector('dialog[open]'); await pg.click('#dlgYes'); await pg.waitForSelector('#aMsg .msg.ok',{timeout:10000});
  await pg.click('a[href="#review"]'); await pg.waitForSelector('[data-reg="FM-CL-05-077"]');
  await pg.click('[data-reg="FM-CL-05-077"]'); await pg.waitForSelector('dialog[open]'); await pg.click('#dlgYes');
  await pg.waitForFunction(()=>!document.querySelector('[data-reg="FM-CL-05-077"]'),null,{timeout:10000});
  check(true,'register from review tab');
  await pg.close();
  pg = await page({ width: 390, height: 844 });
  await pg.goto(base + '/admin#add'); await pg.fill('#lname', 'm'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('#aType button');
  await shot(pg,'23-add-mobile',{fullPage:true});
  const sw = await pg.evaluate(() => document.documentElement.scrollWidth); check(sw <= 390, 'add tab no overflow mobile ' + sw);
  await browser.close(); srv.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'ALL OK');
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
