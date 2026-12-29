const vm = require('vm'), fs = require('fs'), path = require('path'), http = require('http');
const { chromium } = require('playwright');
const { PDFDocument, StandardFonts, rgb } = require('pdf-lib');
const { makeEnv } = require('./gas-mock');
const WEB = path.join(__dirname, '../web'), OUT = path.join(__dirname, 'shots');
fs.mkdirSync(OUT, { recursive: true });
const errors = [];

(async () => {
  // ---- backend จำลอง ----
  const master = JSON.parse(fs.readFileSync(path.resolve(__dirname, process.env.MASTER || 'master-fixture.json'), 'utf8'));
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
      if (u.includes('fonts.googleapis')) { const F = path.join(__dirname, 'node_modules/@fontsource/sarabun/files/'); const face = (sub, w, r) => `@font-face{font-family:Sarabun;font-weight:${w};src:url(data:font/woff2;base64,${fs.readFileSync(F + 'sarabun-' + sub + '-' + w + '-normal.woff2').toString('base64')});unicode-range:${r}}`;
        return route.fulfill({ contentType: 'text/css', body: [400, 600].map(w => face('thai', w, 'U+0E01-0E5B,U+200C-200D,U+25CC') + face('latin', w, 'U+0000-00FF,U+2000-206F')).join('') }); }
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

  let pg = await page({ width: 1440, height: 1000 });
  await pg.addInitScript(() => { window.print = () => { window.__printed = document.title; }; });
  await pg.goto(base + '/admin'); await pg.fill('#lname', 'm'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('.kpi');
  const unit = await pg.evaluate(() => { const c = o => MasterPDF.classify(Object.assign({ t: 'FM', rev: '01', start: '31/01/2570', changed: '', hist: '' }, o)); return {
    reviewed: c({ hist: 'ทบทวนแล้ว ไม่มีการแก้ไข (31/01/2570) / มีการแก้ไข' }), revised: c({ hist: 'แก้ไข Rev 00 เป็น 01 (31/01/2570) / ทบทวนแล้ว ไม่มีการแก้ไข' }),
    neu: c({ rev: '00', hist: 'เริ่มใช้เอกสารครั้งแรก (31/01/2570)' }), nextYear: c({ rev: '00', hist: 'ทบทวนแล้ว ไม่มีการแก้ไข (31/01/2571) / เริ่มใช้เอกสารครั้งแรก' }),
    oldRound: c({ t: 'WI', rev: '00', hist: 'เพิ่มใหม่รอบ ต.ค.68' }), wiBlank: c({ t: 'WI', rev: '00' }), changed: c({ hist: 'ทบทวนแล้ว ไม่มีการแก้ไข', changed: '31/01/2570' }) }; });
  check(JSON.stringify(unit) === JSON.stringify({ reviewed: 'normal', revised: 'revised', neu: 'new', nextYear: 'normal', oldRound: 'normal', wiBlank: 'normal', changed: 'revised' }), 'colour rules ' + JSON.stringify(unit));
  await pg.click('a[href="#masterlist"]'); await pg.waitForSelector('#mlPrev .ml-page');
  for (const t of ['WI', 'CF', 'SD', 'FM', 'ALL']) {
    await pg.click(`[data-mt="${t}"]`); await pg.waitForTimeout(500);
    const r = await pg.evaluate(() => { const ps = [...document.querySelectorAll('#mlPrev .ml-page')]; return { info: document.getElementById('mInfo').textContent, rows: ps.reduce((a, p) => a + p.querySelectorAll('tbody tr').length, 0), over: ps.filter(p => p.querySelector('table').offsetHeight > p.querySelector('.ml-body').clientHeight + 1).length, nw: ps.flatMap(p => [...p.querySelectorAll('td.nw')]).filter(c => c.scrollWidth > c.clientWidth + 1).length, heads: ps.filter(p => p.querySelector('thead') && p.querySelector('.ml-head')).length === ps.length }; });
    check(r.info.startsWith(r.rows + ' ฉบับ') && !r.over && !r.nw && r.heads, t + ' ' + JSON.stringify(r));
    await pg.click('#mExport'); await pg.waitForFunction(() => window.__printed);
    console.log('   title', await pg.evaluate(() => window.__printed));
    await pg.pdf({ path: path.join(OUT, 'ml-' + t + '.pdf'), printBackground: true, preferCSSPageSize: true });
    await pg.evaluate(() => { window.__printed = ''; window.dispatchEvent(new Event('afterprint')); });
    check(await pg.evaluate(() => !document.getElementById('mlPrint') && !document.body.classList.contains('ml-printing')), t + ' cleaned after print');
  }
  await pg.click('[data-mt="CF"]'); await pg.waitForTimeout(400);
  await pg.fill('#mDate', '31/13/2570'); await pg.press('#mDate', 'Tab'); check((await pg.textContent('#mMsg')).length > 3, 'bad date rejected');
  await pg.fill('#mDate', '31/01/2570'); await pg.press('#mDate', 'Tab'); await pg.waitForTimeout(400); check((await pg.textContent('#mlPrev')).includes('31 มกราคม 2570'), 'review date applied');
  await pg.evaluate(() => document.querySelectorAll('details.ml-sec').forEach(d => d.open = true));
  await pg.selectOption('[data-mk^="CF-CL-05-010-04"]', 'revised'); await pg.waitForTimeout(500);
  check(await pg.evaluate(() => [...document.querySelectorAll('#mlPrev tr')].some(r => r.textContent.includes('CF-CL-05-010-04') && r.querySelector('.nw .r')?.textContent === '04')), 'manual colour override');
  await pg.evaluate(() => document.querySelectorAll('details.ml-sec').forEach(d => d.open = false));
  await shot(pg, '50-masterlist', { fullPage: false }); await pg.close();
  pg = await page({ width: 390, height: 844 });
  await pg.goto(base + '/admin#masterlist'); await pg.fill('#lname', 'm'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('#mlPrev .ml-page'); await pg.waitForTimeout(400);
  const sw = await pg.evaluate(() => document.documentElement.scrollWidth); check(sw <= 390, 'mobile overflow ' + sw); await shot(pg, '51-masterlist-phone', { fullPage: true }); await pg.close();
  await browser.close(); srv.close();
  console.log(errors.length ? 'ERRORS:\n' + errors.join('\n') : 'ALL OK');
  process.exit(errors.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
