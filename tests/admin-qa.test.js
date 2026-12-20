// QA ผู้คุมเอกสาร: edge cases ของ backend (soft checks - รายงานทุกข้อ ไม่หยุดที่ข้อแรก)
const vm = require('vm'), fs = require('fs'), path = require('path');
const { makeEnv } = require('./gas-mock');
const master0 = JSON.parse(fs.readFileSync(path.join(__dirname, 'master-fixture.json'), 'utf8'));
const GAS = ['Code.gs', 'AdminApi.gs', 'Setup.gs'].map(f => fs.readFileSync(path.join(__dirname, '../gas', f), 'utf8'));
let pass = 0, fail = 0; const fails = [];
const check = (c, m) => { if (c) pass++; else { fail++; fails.push(m); } console.log((c ? 'ok   ' : 'FAIL ') + m); };

function boot(mutate) {
  const master = JSON.parse(JSON.stringify(master0));
  if (mutate) mutate(master);
  const env = makeEnv({ master, config: [['รายการ', 'ค่า', ''], ['REVIEW_WARN_DAYS', '30', '']] });
  const dc = env.folder('BRS.Document control', env.root); env.props.DC_FOLDER_ID = dc.id; env.props.ADMIN_PASSWORD = 'pw';
  const old = env.folder('FM 2569', env.root); env.sheets.Config.data.push(['FOLDER_FM', old.id, '']);
  // นับจำนวนการเรียก service (ประมาณเวลา Apps Script)
  const calls = { sheet: 0, drive: 0 };
  const wrap = (o, k) => { for (const key of Object.keys(o)) if (typeof o[key] === 'function') { const fn = o[key]; o[key] = (...a) => { calls[k]++; return fn(...a); }; } };
  const ctx = vm.createContext(env.ctx);
  GAS.forEach(s => vm.runInContext(s, ctx));
  ctx.setup();
  const cfg = () => Object.fromEntries(env.sheets.Config.data.map(r => [r[0], r[1]]));
  const inbox = env.folders[cfg().INBOX_FOLDER_ID];
  const post = b => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).content);
  const T = post({ action: 'login', name: 'qa', password: 'pw' }).data.token;
  const P = (a, b) => post(Object.assign({ action: a, token: T }, b || {}));
  const M = () => env.sheets.MasterList.data; const H = M()[0]; const col = h => H.indexOf(h);
  const rowsOf = base => M().filter(r => r[col('รหัสเอกสาร')] === base);
  const rowOf = base => rowsOf(base)[0];
  const drop = name => env.file(name, Buffer.from('%PDF ' + name), 'application/pdf', inbox);
  const preview = () => P('inboxPreview').data.items;
  // instrument Sheet range + Drive
  const origRange = env.sheets.MasterList.getRange;
  ['MasterList', 'Config'].forEach(n => { const s = env.sheets[n]; const g = s.getRange, d = s.getDataRange; s.getRange = (...a) => { calls.sheet++; return g(...a); }; s.getDataRange = (...a) => { calls.sheet++; return d(...a); }; });
  const D = env.ctx.DriveApp; const gf = D.getFileById, gfo = D.getFolderById;
  D.getFileById = id => { calls.drive++; const f = gf(id); return f; }; D.getFolderById = id => { calls.drive++; return gfo(id); };
  return { env, ctx, post, P, T, M, H, col, rowOf, rowsOf, drop, preview, cfg, inbox, calls, old };
}
const byName = (items, prefix) => items.find(x => x.fileName.startsWith(prefix) || x.fileName.trim().startsWith(prefix));

// ---------- 1. ชื่อไฟล์แปลก ----------
{
  const b = boot();
  b.drop('  FM-CL-05-077-00 แบบฟอร์มเว้นวรรคหน้า.pdf');
  b.drop('FM-CL-05-078-00 สองนามสกุล.pdf.pdf');
  b.drop('fm-cl-05-079-00 ตัวเล็ก.pdf');
  b.drop('FM-CL-05-080-00.pdf');
  b.drop('FM-CL-05-081–00 ขีดยาว.pdf');
  b.drop('FM-CL-05-082-00_ขีดล่าง.PDF');
  const pv = b.preview();
  const lead = pv.find(x => x.code === 'FM-CL-05-077-00');
  check(lead && lead.action === 'new' && lead.name === 'แบบฟอร์มเว้นวรรคหน้า', 'leading spaces: name parsed = "' + (lead && lead.name) + '"');
  const dbl = pv.find(x => x.code === 'FM-CL-05-078-00');
  check(dbl && dbl.name === 'สองนามสกุล', 'double .pdf.pdf name = "' + (dbl && dbl.name) + '"');
  const low = byName(pv, 'fm-cl');
  check(low && low.action !== 'error', 'lowercase code accepted (actual: ' + (low && low.action + ' ' + low.error) + ')');
  const noT = pv.find(x => x.code === 'FM-CL-05-080-00');
  check(noT && noT.action === 'error' && /ชื่อเอกสาร/.test(noT.error), 'new doc w/o title -> error (clear msg)');
  const en = byName(pv, 'FM-CL-05-081');
  check(en && en.action === 'error', 'en-dash rev rejected: ' + (en && en.error));
  const us = pv.find(x => x.code === 'FM-CL-05-082-00');
  check(us && us.name === 'ขีดล่าง', 'underscore/uppercase .PDF ok');
  // existing doc no title: review
  const b2 = boot(); b2.drop('WI-CL-05-001-01.pdf');
  check(b2.preview()[0].action === 'review', 'existing doc file without title -> review');
  // upload API sanitises
  const up = b.P('upload', { fileName: '  FM-CL-05-083-00 a/b:c.pdf', b64: Buffer.from('%PDF').toString('base64') });
  check(up.ok && up.data.fileName === 'FM-CL-05-083-00 a b c.pdf', 'upload sanitised name ' + JSON.stringify(up.data));
}

// ---------- 2. Rev ว่าง / Rev กระโดด / Rev ย้อน / แถวซ้ำ ----------
{
  const b = boot(m => {
    const H = m[0];
    const r = m.find(x => x[2] === 'WI-CL-05-002'); r[H.indexOf('Rev')] = '';
    // แถวซ้ำรหัสเดียวกัน (เช่นคัดลอกแถวผิด) ทั้งคู่ใช้งาน
    const r3 = m.find(x => x[2] === 'WI-CL-05-003'); const dup = r3.slice(); dup[H.indexOf('Rev')] = '02'; dup[H.indexOf('เลขที่เอกสาร')] = 'WI-CL-05-003-02'; m.push(dup);
  });
  b.drop('WI-CL-05-002-01 rev ว่าง.pdf');
  b.drop('WI-CL-05-004-03 กระโดด.pdf');
  b.drop('WI-CL-05-005-00 ย้อน.pdf');
  b.drop('WI-CL-05-003-02 แถวซ้ำ.pdf');
  const pv = b.preview();
  const e = pv.find(x => x.base === 'WI-CL-05-002');
  check(e.action !== 'error', 'empty Rev cell + file rev 01 -> handled (actual ' + e.action + ': ' + e.error + ')');
  check(pv.find(x => x.base === 'WI-CL-05-004').action === 'error', 'rev jump 01->03 flagged');
  check(pv.find(x => x.base === 'WI-CL-05-005').action === 'error', 'rev backwards flagged');
  const d = pv.find(x => x.base === 'WI-CL-05-003');
  check(d.action === 'error' || d.curRev === '02', 'duplicate base rows: preview compares with row Rev ' + d.curRev + ' -> ' + d.action);
  const c = b.P('inboxCommit', { start: '31/01/2570', fileIds: [d.fileId] }).data;
  const rows = b.rowsOf('WI-CL-05-003');
  check(!rows.some(r => r[b.col('File ID')] === d.fileId && r[b.col('ประวัติการแก้ไข/ทบทวน')].includes('02 เป็น 02')),
    'duplicate rows: preview action "' + d.action + '" (vs row1 Rev 01) but commit wrote to row with Rev ' + rows.map(r => r[b.col('Rev')] + '/' + (r[b.col('File ID')] ? 'file' : '-')).join(','));
  // empty rev with file 00
  const b3 = boot(m => { const H = m[0]; m.find(x => x[2] === 'WI-CL-05-002')[H.indexOf('Rev')] = ''; });
  b3.drop('WI-CL-05-002-00 x.pdf');
  const p3 = b3.preview()[0];
  check(p3.action === 'register' || p3.action === 'review', 'empty Rev + file 00 treated as ' + p3.action + ' (hist would say "แก้ไข Rev  เป็น 00")');
}

// ---------- 3. นำเข้าซ้ำ / commit ซ้ำ / อัปไฟล์เดิมซ้ำ ----------
{
  const b = boot();
  const f = b.drop('WI-CL-05-001-01 ทบทวน.pdf');
  const c1 = b.P('inboxCommit', { start: '31/01/2570', fileIds: [f.id] }).data;
  const c2 = b.P('inboxCommit', { start: '31/01/2570', fileIds: [f.id] }).data;
  check(c1.done.length === 1 && c2.done.length === 0, 'double commit same file -> second does nothing');
  check(b.env.sheets.History.data.length === 2, 'history only 1 row after double commit');
  // อัปโหลดฉบับเดิมซ้ำอีกครั้ง (คนละไฟล์ ชื่อเดียวกัน) ในวันเดียวกัน
  const f2 = b.drop('WI-CL-05-001-01 ทบทวน.pdf');
  const p = b.preview().find(x => x.fileId === f2.id);
  check(!!p.warn, 'same-rev re-upload right after review is warned (' + p.warn + ')');
  // ไฟล์ที่เลือกแต่กลายเป็น error ตอน commit ถูกข้ามเงียบๆ
  const b2 = boot();
  const a = b2.drop('WI-CL-05-001-01 a.pdf');
  b2.drop('WI-CL-05-001-01 a (1).pdf');
  const r = b2.P('inboxCommit', { start: '31/01/2570', fileIds: [a.id] }).data;
  check(r.failed.length === 1, 'picked item that became error is reported in failed (done ' + r.done.length + ', failed ' + r.failed.length + ')');
}

// ---------- 4. รอยกเลิก รับ Rev ใหม่ / ยกเลิกแล้วอัปใหม่ / ยกเลิกเอกสารรอขึ้นทะเบียน ----------
{
  const b = boot();
  check(b.P('cancel', { code: 'WI-CL-05-001', date: '01/01/2600' }).data.status === 'รอยกเลิก', 'future cancel -> รอยกเลิก');
  const f = b.drop('WI-CL-05-001-02 ฉบับแก้.pdf');
  const p = b.preview()[0];
  check(p.action === 'error' || /ยกเลิก/.test(p.error || ''), 'รอยกเลิก doc receiving new Rev is warned (actual ' + p.action + ')');
  b.P('inboxCommit', { start: '31/01/2570', fileIds: [f.id] });
  const r = b.rowOf('WI-CL-05-001');
  check(r[b.col('สถานะ')] === 'รอยกเลิก', 'pending cancellation kept after revise (actual status ' + r[b.col('สถานะ')] + ', cancel date "' + r[b.col('วันที่ยกเลิก (พ.ศ.)')] + '")');
  // ยกเลิกแล้ว อัปใหม่
  const b2 = boot();
  b2.P('cancel', { code: 'WI-CL-05-002', date: '01/01/2569' });
  b2.drop('WI-CL-05-002-02 นำกลับมาใช้.pdf');
  const p2 = b2.preview()[0];
  check(p2.action === 'error', 'cancelled then re-upload -> error "' + p2.error + '" (no reinstate path)');
  // ยกเลิกเอกสารสถานะรอขึ้นทะเบียน (วันที่อนาคต) -> โผล่หน้าผู้ใช้
  const pendBase = b2.M().find(r => r[b2.col('สถานะ')] === 'รอขึ้นทะเบียน')[b2.col('รหัสเอกสาร')];
  const before = b2.post({ action: 'list' }).data.docs.some(d => d.base === pendBase);
  b2.P('cancel', { code: pendBase, date: '01/01/2600' });
  const after = b2.post({ action: 'list' }).data.docs.some(d => d.base === pendBase);
  check(!(after && !before), 'cancelling a รอขึ้นทะเบียน doc with future date must not publish it (before ' + before + ', after ' + after + ')');
  // หมายเหตุเดิมถูกเขียนทับ
  const b3 = boot(m => { const H = m[0]; m.find(x => x[2] === 'WI-CL-05-003')[H.indexOf('หมายเหตุ')] = 'หมายเหตุเดิมสำคัญ'; });
  b3.P('cancel', { code: 'WI-CL-05-003', date: '01/01/2569', reason: 'รวมเอกสาร' });
  check(b3.rowOf('WI-CL-05-003')[b3.col('หมายเหตุ')].includes('หมายเหตุเดิม'), 'cancel reason keeps existing note (actual "' + b3.rowOf('WI-CL-05-003')[b3.col('หมายเหตุ')] + '")');
}

// ---------- 5. วันที่ ----------
{
  const b = boot();
  const due = s => b.ctx.dueFrom_(s);
  check(due('29/02/2571') === '28/02/2572', '29/02/2571 (2028 leap) -> due 28/02/2572: ' + due('29/02/2571'));
  check(b.ctx.parseBE_('29/02/2572') === null, '29/02/2572 (2029 not leap) rejected');
  check(due('01/03/2570') === '29/02/2571', '01/03/2570 -> 29/02/2571: ' + due('01/03/2570'));
  check(due('01/01/2570') === '31/12/2570', '01/01 -> 31/12 same year');
  const f1 = b.drop('WI-CL-05-001-01 a.pdf'), f2 = b.drop('WI-CL-05-002-01 b.pdf'), f3 = b.drop('WI-CL-05-003-01 c.pdf');
  ['31/02/2570', '2570-01-31', '31-01-2570', '31/1/70', 'abc'].forEach(v =>
    check(b.P('inboxCommit', { start: '31/01/2570', starts: { [f1.id]: v }, fileIds: [f1.id] }).error === 'BAD_DATE', 'per-row override "' + v + '" -> BAD_DATE'));
  check(b.M().slice(1).every(r => r[b.col('File ID')] === '' || true) && b.env.sheets.History.data.length === 1, 'rejected batch wrote nothing');
  const r = b.P('inboxCommit', { start: '31/01/2570', starts: { [f2.id]: '31/01/2027', [f3.id]: '1/2/2570' }, fileIds: [f1.id, f2.id, f3.id] }).data;
  const s2 = b.rowOf('WI-CL-05-002')[b.col('วันที่เริ่มใช้ (พ.ศ.)')], d2 = b.rowOf('WI-CL-05-002')[b.col('วันครบกำหนดทบทวน (พ.ศ.)')];
  check(/25\d\d$/.test(s2), 'CE year override normalised to BE (stored start "' + s2 + '", due "' + d2 + '")');
  const s3 = b.rowOf('WI-CL-05-003')[b.col('วันที่เริ่มใช้ (พ.ศ.)')];
  check(r === undefined || s3 !== '1/2/2570', 'CE override rejects whole batch, nothing stored unnormalised (stored "' + s3 + '")');
  check(b.P('inboxCommit', { start: '31/01/2507', fileIds: [] }).error === 'BAD_DATE', 'implausible year 2507 (typo) rejected');
  check(b.P('cancel', { code: 'WI-CL-05-004', date: '31/02/2570' }).error === 'MISSING_FIELDS', 'cancel invalid date rejected');
}

// ---------- 6. ประวัติในทะเบียนถูกเขียนทับ ----------
{
  const b = boot();
  const before = b.rowOf('WI-CL-05-001')[b.col('ประวัติการแก้ไข/ทบทวน')] || b.M().slice(1).find(r => r[b.col('ประวัติการแก้ไข/ทบทวน')])[b.col('ประวัติการแก้ไข/ทบทวน')];
  const tgt = b.M().slice(1).find(r => r[b.col('ประวัติการแก้ไข/ทบทวน')] && r[b.col('สถานะ')] === 'ใช้งาน');
  const base = tgt[b.col('รหัสเอกสาร')], oldHist = tgt[b.col('ประวัติการแก้ไข/ทบทวน')];
  const f = b.drop(tgt[b.col('เลขที่เอกสาร')] + ' x.pdf');
  b.P('inboxCommit', { start: '31/01/2570', fileIds: [f.id] });
  const nh = b.rowOf(base)[b.col('ประวัติการแก้ไข/ทบทวน')];
  check(nh.includes(oldHist), 'MasterList history column keeps previous text ("' + oldHist + '" -> "' + nh + '")');
}

// ---------- 7. ความปลอดภัยล็อกอิน ----------
{
  const b = boot();
  let lockedOut = false;
  for (let i = 0; i < 30; i++) { const r = b.post({ action: 'login', name: 'attacker' + i, password: 'guess' + i }); if (r.error === 'TOO_MANY_ATTEMPTS') lockedOut = true; }
  check(lockedOut, 'brute force rotating usernames is rate-limited (30 guesses, locked=' + lockedOut + ')');
  b.post({ action: 'login', name: '=IMAGE("https://evil.example/x")', password: 'x' });
  const logRow = b.env.sheets.Log.data.find(r => String(r[1]).startsWith('='));
  check(!logRow, 'login name starting with "=" not written raw to Log via appendRow (formula injection)');
  const lr = b.post({ action: 'login', name: 'x'.repeat(5000), password: 'pw' });
  check(!lr.ok || lr.data.name.length <= 100, 'very long login name accepted (len ' + (lr.ok && lr.data.name.length) + ')');
  // token expiry
  delete b.env.cache['tok_' + b.T];
  check(b.P('adminData').error === 'UNAUTHORIZED', 'expired token -> UNAUTHORIZED');
  // ข้อมูลรั่วใน SERVER_ERROR (public)
  const b2 = boot(m => { const H = m[0]; const r = m.find(x => x[2] === 'WI-CL-05-001'); r[H.indexOf('File ID')] = 'deleted-file-xyz'; });
  const pe = b2.post({ action: 'pdf', code: 'WI-CL-05-001' });
  check(!pe.detail, 'public pdf error does not leak internal detail (detail="' + pe.detail + '")');
}

// ---------- 8. XSS / formula ในชื่อเอกสาร ----------
{
  const b = boot();
  b.drop('FM-CL-05-090-00 <img src=x onerror=alert(1)> "q" \'s.pdf');
  b.drop('FM-CL-05-091-00 =HYPERLINK("http://evil","x").pdf');
  const pv = b.preview();
  b.P('inboxCommit', { start: '31/01/2570', fileIds: pv.map(x => x.fileId) });
  const r = b.rowOf('FM-CL-05-090');
  check(r && r[b.col('ชื่อเอกสาร')].includes('<img'), 'html name stored as text (escaped in UI – see e2e)');
  check(b.rowOf('FM-CL-05-091') && b.rowOf('FM-CL-05-091')[b.col('ชื่อเอกสาร')].startsWith('=HYPERLINK'), 'name starting "=" stored (new rows formatted @ text)');
}

// ---------- 9. Batch 100+ ไฟล์: จำนวนการเรียก service ----------
{
  const b = boot();
  const H = b.H; const act = b.M().slice(1).filter(r => r[b.col('สถานะ')] === 'ใช้งาน').slice(0, 100);
  // ให้ทุกแถวมีไฟล์เดิมใน FM 2569
  act.forEach(r => { const f = b.env.file(r[b.col('เลขที่เอกสาร')] + ' old.pdf', Buffer.from('%PDF'), 'application/pdf', b.old); r[b.col('File ID')] = f.id; });
  act.forEach(r => b.drop(r[b.col('เลขที่เอกสาร')] + ' ทบทวน 2570.pdf'));
  b.calls.sheet = 0; b.calls.drive = 0;
  const t0 = Date.now();
  const pv = b.preview();
  const pvCalls = { ...b.calls };
  b.calls.sheet = 0; b.calls.drive = 0;
  const res = b.P('inboxCommit', { start: '31/01/2570', fileIds: pv.map(x => x.fileId) }).data;
  const ms = Date.now() - t0;
  check(res.done.length === act.length && res.failed.length === 0, act.length + '-file commit: done ' + res.done.length + ' failed ' + res.failed.length + ' (' + ms + ' ms in mock)');
  const perItem = (b.calls.sheet + b.calls.drive) / 100;
  console.log('   service calls: preview sheet=' + pvCalls.sheet + ' drive=' + pvCalls.drive + '; commit sheet=' + b.calls.sheet + ' drive=' + b.calls.drive + ' (~' + perItem.toFixed(1) + '/file, excl. per-file moveTo/getFolders/Utilities)');
  // ประมาณเวลา GAS จริง: ~80ms/เรียก Sheet, ~150ms/เรียก Drive (+moveTo/getFoldersByName ~3 ต่อไฟล์)
  const est = (b.calls.sheet * 0.08 + (b.calls.drive + 100 * 4) * 0.15);
  console.log('   estimated real Apps Script time for 100 files ≈ ' + Math.round(est) + ' s; 168 files ≈ ' + Math.round(est * 1.68) + ' s (limit 360 s)');
  check(est * 1.68 < 300, 'estimated 168-file import under 6-min limit');
  check(b.env.sheets.History.data.length === act.length + 1, 'history rows = files');
  const obs = Object.values(b.env.folders).filter(f => f.name === '2570');
  check(obs.length === 1, 'single Obsolete/2570 folder created (got ' + obs.length + ')');
}

// ---------- 10. moveTo ไม่ได้ (ไฟล์ไม่ใช่ของเรา) ----------
{
  const b = boot();
  const r = b.M().find(x => x[2] === 'WI-CL-05-001');
  const old = b.env.file('WI-CL-05-001-01 old.pdf', Buffer.from('%PDF'), 'application/pdf', b.old);
  old.moveTo = () => { throw new Error('Access denied: DriveApp.'); };
  r[b.col('File ID')] = old.id;
  const f = b.drop('WI-CL-05-001-01 ใหม่.pdf');
  const res = b.P('inboxCommit', { start: '31/01/2570', fileIds: [f.id] }).data;
  const h = b.env.sheets.History.data[1] || [];
  check(res.failed.length > 0 || /Obsolete|ย้าย/.test(h.join(' ')), 'old file not movable (not owner) is reported (done ' + res.done.length + ', failed ' + res.failed.length + ', old file still in legacy folder: ' + (old.parent === b.old.id) + ')');
  // ไฟล์ใหม่ที่ย้ายไม่ได้
  const b2 = boot();
  const g = b2.drop('WI-CL-05-002-01 คนอื่นเป็นเจ้าของ.pdf'); g.moveTo = () => { throw new Error('Access denied: DriveApp.'); };
  const r2 = b2.P('inboxCommit', { start: '31/01/2570', fileIds: [g.id] }).data;
  check(r2.failed.length === 1 && b2.rowOf('WI-CL-05-002')[b2.col('File ID')] === '', 'new file not movable -> failed, row untouched');
  // writeRow ล้มหลัง moveTo แล้ว -> ไฟล์ค้างใน Current ไม่อยู่ในทะเบียน
  const b3 = boot();
  const h3 = b3.drop('WI-CL-05-003-01 x.pdf');
  const s = b3.env.sheets.History; const orig = s.getLastRow; s.getLastRow = () => { throw new Error('Service Spreadsheets timed out'); };
  const r3 = b3.P('inboxCommit', { start: '31/01/2570', fileIds: [h3.id] }).data;
  s.getLastRow = orig;
  const row3 = b3.rowOf('WI-CL-05-003');
  check(!(r3.failed.length === 1 && row3[b3.col('File ID')] === h3.id),
    'partial failure is atomic (failed ' + r3.failed.length + ', row updated=' + (row3[b3.col('File ID')] === h3.id) + ', history rows=' + (s.data.length - 1) + ', file left inbox=' + (h3.parent !== b3.cfg().INBOX_FOLDER_ID) + ')');
}

// ---------- 11. ประวัติ ----------
{
  const b = boot();
  for (let i = 0; i < 1200; i++) b.env.sheets.History.data.push(['01/01/2570 10:00', 'WI-CL-05-' + String(i % 999).padStart(3, '0') + '-01', 'ทบทวน', '01', '01', '', '', '', 'x', '']);
  const r = b.P('history', { limit: 1000 }).data.rows;
  check(r.length === 1000 && r[0][1] === 'WI-CL-05-200-01', 'history limit 1000 newest first');
  check(b.P('history', { limit: 99999 }).data.rows.length === 1200, 'history cap 2000');
  check(b.P('history', { limit: 'abc' }).data.rows.length >= 0, 'history bad limit -> ' + b.P('history', { limit: 'abc' }).ok + ' ' + (b.P('history', { limit: 'abc' }).error || ''));
}

// ---------- 12. scan กับไฟล์ตัวเล็ก/เว้นวรรค ----------
{
  const b = boot();
  b.env.file(' WI-CL-05-001-01 นำหน้าเว้นวรรค.pdf', Buffer.from('%PDF'), 'application/pdf', b.old);
  b.env.file('wi-cl-05-002-01 ตัวเล็ก.pdf', Buffer.from('%PDF'), 'application/pdf', b.old);
  const s = b.P('scan', { apply: false }).data;
  check(s.matched.some(x => x.code === 'WI-CL-05-001-01'), 'scan: leading space matched');
  check(s.matched.some(x => x.code === 'WI-CL-05-002-01'), 'scan: lowercase filename matched');
}

console.log(`\nadmin-qa: ${pass} passed, ${fail} failed`);
fails.forEach(f => console.log(' - ' + f));
