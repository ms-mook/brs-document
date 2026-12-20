// QA หน้า Admin ด้วย Playwright + backend จำลอง
const vm = require('vm'), fs = require('fs'), path = require('path'), http = require('http'), { execFileSync } = require('child_process');
const { chromium } = require('playwright');
const { makeEnv } = require('./gas-mock');
const WEB = path.join(__dirname, '../web'), OUT = path.join(__dirname, 'shots-qa');
fs.mkdirSync(OUT, { recursive: true });
let pass = 0; const fails = [];
const check = (c, m) => { if (c) { pass++; console.log('ok   ' + m); } else { fails.push(m); console.log('FAIL ' + m); } };

(async () => {
  const master = JSON.parse(fs.readFileSync(path.join(__dirname, 'master-fixture.json'), 'utf8'));
  const H = master[0];
  // ชื่อเอกสารอันตราย + เอกสารครบกำหนด
  const x = master.find(r => r[2] === 'WI-CL-05-001');
  x[H.indexOf('ชื่อเอกสาร')] = '<img src=x onerror="window.__xss=1"> "คำพูด" & \'เดี่ยว\'';
  x[H.indexOf('สิ่งที่ต้องตรวจสอบ')] = '<script>window.__xss=2</script>';
  const env = makeEnv({ master, config: [['รายการ', 'ค่า', ''], ['REVIEW_WARN_DAYS', '60', '']] });
  const dc = env.folder('BRS.Document control', env.root); env.props.DC_FOLDER_ID = dc.id; env.props.ADMIN_PASSWORD = 'pw';
  const ctx = vm.createContext(env.ctx);
  ['Code.gs', 'AdminApi.gs', 'Setup.gs'].forEach(f => vm.runInContext(fs.readFileSync(path.join(__dirname, '../gas', f), 'utf8'), ctx));
  ctx.setup();
  const cfg = Object.fromEntries(env.sheets.Config.data.map(r => [r[0], r[1]]));
  const inbox = env.folders[cfg.INBOX_FOLDER_ID];
  const pdf = Buffer.from('%PDF-1.4 x');
  env.file('FM-CL-05-095-00 <b onmouseover=alert(1)>ฟอร์ม "ใหม่"</b>.pdf', pdf, 'application/pdf', inbox);
  env.file('WI-CL-05-002-01 ทบทวน.pdf', pdf, 'application/pdf', inbox);
  env.file('WI-CL-05-003-01 ทบทวน.pdf', pdf, 'application/pdf', inbox);

  const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p === '/') p = '/index.html'; if (p === '/admin') p = '/admin.html';
    const f = path.join(WEB, p);
    if (!f.startsWith(WEB) || !fs.existsSync(f)) { res.writeHead(404); return res.end('nf'); }
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' }); fs.createReadStream(f).pipe(res);
  }).listen(0);
  const base = 'http://127.0.0.1:' + srv.address().port;
  const browser = await chromium.launch();
  const pageErrors = [];
  async function page(vp) {
    const c = await browser.newContext({ viewport: vp, acceptDownloads: true });
    const pg = await c.newPage();
    pg.on('pageerror', e => pageErrors.push(e.message));
    pg.on('dialog', d => { pageErrors.push('native dialog: ' + d.message()); d.dismiss(); });
    await pg.route('**/*', async route => {
      const u = route.request().url();
      if (u.includes('fonts.g')) return route.abort();
      if (u.includes('cdnjs.cloudflare.com/ajax/libs/xlsx')) return route.fulfill({ path: path.join(__dirname, 'node_modules/xlsx/dist/xlsx.full.min.js'), contentType: 'text/javascript' });
      if (u.endsWith('/config.js')) return route.fulfill({ contentType: 'text/javascript', body: `window.DC_CONFIG={API_URL:'https://api.test/exec'}` });
      if (u.startsWith('https://api.test/')) {
        const req = route.request();
        const out = req.method() === 'POST' ? ctx.doPost({ postData: { contents: req.postData() } }) : ctx.doGet({ parameter: Object.fromEntries(new URL(u).searchParams) });
        return route.fulfill({ contentType: 'application/json', body: out.content });
      }
      return route.continue();
    });
    return pg;
  }
  const login = async pg => { await pg.goto(base + '/admin.html'); await pg.fill('#lname', 'QA ผู้คุม'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('.kpi'); };

  // ---- desktop ----
  let pg = await page({ width: 1280, height: 900 });
  await login(pg);
  check(await pg.evaluate(() => !window.__xss), 'XSS: name/check with html not executed in review');
  check((await pg.textContent('#checkList')).includes('<script>'), 'XSS: check-notes shown as literal text');
  // session: reload keeps session (sessionStorage)
  await pg.reload(); await pg.waitForSelector('.kpi');
  check(await pg.isVisible('#app'), 'reload keeps session');
  // token expiry -> back to login
  for (const k of Object.keys(env.cache)) if (k.startsWith('tok_')) delete env.cache[k];
  await pg.click('#reload'); await pg.waitForSelector('#loginBox:not([hidden])', { timeout: 3000 }).catch(() => {});
  check(await pg.isVisible('#loginForm') && (await pg.textContent('#lmsg')).includes('หมดเวลา'), 'expired token -> login screen with message');
  await pg.fill('#lname', 'QA'); await pg.fill('#lpass', 'pw'); await pg.click('#loginForm button'); await pg.waitForSelector('.kpi');
  // import tab
  await pg.click('a[href="#import"]'); await pg.fill('#startDate', '31/01/2570'); await pg.click('#checkInbox'); await pg.waitForSelector('#commit');
  check(await pg.evaluate(() => !window.__xss) && (await pg.textContent('#prev')).includes('<b onmouseover'), 'XSS: inbox file name escaped');
  // frontend accepts 31/02 (parseBE no rollover check)
  await pg.fill('#startDate', '31/02/2570');
  const hint = await pg.textContent('#dueHint');
  check(!/ครบกำหนดทบทวน/.test(hint), 'invalid 31/02/2570 flagged in due hint (actual "' + hint + '")');
  await pg.fill('#startDate', '31/01/2570');
  // per-row override invalid -> blocked before dialog
  await pg.fill('.own >> nth=0', '31/13/2570'); await pg.click('#commit');
  check(!(await pg.isVisible('dialog[open]')) && (await pg.textContent('#commitMsg')).includes('รูปแบบวันที่'), 'bad per-row date blocked in UI');
  if (await pg.isVisible('dialog[open]')) { await pg.click('#dlgYes'); await pg.waitForTimeout(300); console.log('   backend answer:', await pg.textContent('#commitMsg')); }
  await pg.fill('.own >> nth=0', '');
  // keyboard: dialog Escape cancels, focus inside
  await pg.click('#commit'); await pg.waitForSelector('dialog[open]');
  const focused = await pg.evaluate(() => document.activeElement && document.activeElement.id);
  check(['dlgNo', 'dlgYes'].includes(focused), 'dialog focus moved inside (focused #' + focused + ')');
  await pg.keyboard.press('Escape');
  check(!(await pg.isVisible('dialog[open]')) && env.sheets.History.data.length === 1, 'Escape cancels without committing');
  await pg.click('#commit'); await pg.waitForSelector('dialog[open]');
  await pg.keyboard.press('Tab'); const f2 = await pg.evaluate(() => document.activeElement.id);
  await pg.keyboard.press('Enter'); await pg.waitForSelector('#importResult .msg', { timeout: 5000 }).catch(() => {});
  check((await pg.textContent('#importResult')).includes('สำเร็จ 3'), 'keyboard Tab(' + f2 + ')+Enter confirms commit');
  // drop zone keyboard reachable?
  let reach = false;
  await pg.focus('#startDate');
  for (let i = 0; i < 6; i++) { await pg.keyboard.press('Shift+Tab'); if (await pg.evaluate(() => document.activeElement.id === 'drop' || document.activeElement.id === 'files')) reach = true; }
  check(reach, 'upload drop zone reachable by keyboard');
  // history search
  await pg.click('a[href="#history"]'); await pg.waitForSelector('#histOut table');
  await pg.fill('#hq', 'wi-cl-05-002');
  const hrows = await pg.locator('#histOut tbody tr').count();
  check(hrows === 1, 'history search lowercase code -> 1 row (got ' + hrows + ')');
  await pg.fill('#hq', 'เอกสารใหม่'); check(await pg.locator('#histOut tbody tr').count() === 1, 'history search by Thai action');
  check(await pg.evaluate(() => !window.__xss), 'XSS: history escaped');
  // cancel dialog wording
  await pg.click('a[href="#cancel"]'); await pg.fill('#cCode', 'wi-cl-05-004'); await pg.fill('#cDate', '01/01/2600');
  check((await pg.textContent('#cName')).includes('WI-CL-05-004'), 'cancel lowercase code lookup');
  await pg.click('#cancelForm button'); await pg.waitForSelector('dialog[open]');
  const btns = [await pg.textContent('#dlgNo'), await pg.textContent('#dlgYes')];
  check(btns[0] !== 'ยกเลิก', 'cancel-document dialog: abort button not labelled "ยกเลิก" (ambiguous) – labels: ' + btns.join(' / '));
  await pg.click('#dlgYes'); await pg.waitForSelector('#cMsg .msg');
  // excel export
  await pg.click('a[href="#review"]');
  const dl = pg.waitForEvent('download'); await pg.click('#exportBtn'); const d = await dl;
  const xp = path.join(OUT, 'qa-export.xlsx'); await d.saveAs(xp);
  const py = execFileSync('python3', ['-I', '-c', `
import openpyxl,json,sys
wb=openpyxl.load_workbook(sys.argv[1])
out={'sheets':wb.sheetnames}
ws=wb['ทั้งหมด'];rows=list(ws.iter_rows(values_only=True))
out['head']=list(rows[0]);out['n']=len(rows)-1
out['xss']=[r[4] for r in rows if r[2]=='WI-CL-05-001']
out['types']={s:wb[s].max_row-1 for s in wb.sheetnames}
out['statuses']=sorted(set(r[8] for r in rows[1:]))
out['revtype']=sorted(set(type(r[3]).__name__ for r in rows[1:]))
print(json.dumps(out,ensure_ascii=False))`, xp]).toString();
  const X = JSON.parse(py); console.log('   excel:', JSON.stringify(X));
  check(X.sheets[0] === 'ทั้งหมด' && X.n === 169, 'excel: all rows (' + X.n + ')');
  check(X.xss[0] && X.xss[0].startsWith('<img'), 'excel: Thai/html text preserved as text');
  check(X.revtype.every(t => t === 'str'), 'excel: Rev kept as text (leading zero) ' + X.revtype);
  check(['ผู้จัดทำ', 'ผู้ทบทวน', 'ผู้อนุมัติ'].every(h => X.head.includes(h)), 'excel master list includes ผู้จัดทำ/ผู้ทบทวน/ผู้อนุมัติ');
  check(X.head.includes('File ID') || X.head.includes('ลิงก์ไฟล์'), 'excel includes file link');
  await pg.close();

  // ---- mobile 390 ----
  pg = await page({ width: 390, height: 844 });
  await login(pg);
  for (const t of ['review', 'import', 'scan', 'cancel', 'history']) {
    await pg.click(`a[href="#${t}"]`).catch(async () => { await pg.evaluate(h => location.hash = h, t); });
    if (t === 'import') { await pg.click('#checkInbox'); await pg.waitForTimeout(150); }
    if (t === 'scan') { await pg.click('#scanBtn'); await pg.waitForSelector('#scanOut h3'); }
    if (t === 'history') await pg.waitForSelector('#histOut table');
    await pg.waitForTimeout(100);
    const sw = await pg.evaluate(() => document.documentElement.scrollWidth);
    check(sw <= 390, 'mobile ' + t + ' no overflow (' + sw + ')');
    await pg.screenshot({ path: path.join(OUT, 'm-' + t + '.png'), fullPage: false });
  }
  await pg.evaluate(() => location.hash = 'review'); await pg.waitForTimeout(100);
  const labels = await pg.evaluate(() => [...document.querySelectorAll('#dueList td, #checkList td')].slice(0, 6).map(td => td.getAttribute('data-l')));
  check(labels.length && labels.every(Boolean), 'mobile stacked tables have data-l labels (got ' + JSON.stringify(labels) + ')');
  const navOk = await pg.evaluate(() => { const n = document.querySelector('#tabs'); return n.scrollWidth > n.clientWidth ? 'scrolls' : 'fits'; });
  console.log('   mobile nav:', navOk);
  await pg.close();

  await browser.close(); srv.close();
  check(!pageErrors.length, 'no page errors: ' + pageErrors.join(' | '));
  console.log(`\ne2e-admin-qa: ${pass} passed, ${fails.length} failed`); fails.forEach(f => console.log(' - ' + f));
})().catch(e => { console.error(e); process.exit(1); });
