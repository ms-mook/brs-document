const vm = require('vm'), fs = require('fs'), path = require('path'), assert = require('assert');
const { makeEnv } = require('./gas-mock');
const master = JSON.parse(fs.readFileSync(path.join(__dirname, 'master-fixture.json'), 'utf8'));
const GAS = ['Code.gs', 'AdminApi.gs', 'Setup.gs'].map(f => [f, fs.readFileSync(path.join(__dirname, '../gas', f), 'utf8')]);
let passed = 0; const ok = (c, m) => { assert.ok(c, m); passed++; };

function boot(order) {
  const env = makeEnv({ master, config: [['รายการ', 'ค่า', 'คำอธิบาย'], ['REVIEW_WARN_DAYS', '30', '']] });
  const dc = env.folder('BRS.Document control', env.root);
  const old = {}; ['WI', 'SD', 'CF', 'FM'].forEach(t => { old[t] = env.folder(t + ' 2569', env.root); });
  env.props.DC_FOLDER_ID = dc.id;
  env.sheets.Config.data.push(['FOLDER_WI', old.WI.id, ''], ['FOLDER_SD', old.SD.id, ''], ['FOLDER_CF', old.CF.id, ''], ['FOLDER_FM', old.FM.id, '']);
  const pdf = n => Buffer.from('%PDF-1.4 ' + n);
  // ไฟล์เดิมชุด 2569
  env.file('WI-CL-05-001-01 การใช้งานระบบคิว.pdf', pdf(1), 'application/pdf', old.WI);
  env.file('WI-CL-05-002-01 การลงทะเบียน.pdf', pdf(2), 'application/pdf', old.WI);
  env.file('FM-CL-05-034-03 แบบบันทึกการเจาะเลือดตามรอบเวลา.pdf', pdf(3), 'application/pdf', old.FM);
  env.file('FM-CL-05-034-02 ฉบับเก่า.pdf', pdf(4), 'application/pdf', old.FM);
  env.file('SD-CL-05-001-02 คู่มือคิว.docx', pdf(5), 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', old.SD);
  const ctx = vm.createContext(env.ctx);
  order.forEach(([f, src]) => vm.runInContext(src, ctx, { filename: f }));
  const get = p => JSON.parse(ctx.doGet({ parameter: p }).content);
  const post = b => JSON.parse(ctx.doPost({ postData: { contents: JSON.stringify(b) } }).content);
  return { env, ctx, get, post, dc, old };
}

function run(order, label) {
  const { env, ctx, get, post, dc } = boot(order);
  const M = () => env.sheets.MasterList.data;
  const H = M()[0]; const col = h => H.indexOf(h);
  const rowOf = base => M().find(r => r[col('รหัสเอกสาร')] === base);

  // setup
  ctx.setup();
  ok(env.sheets.History && env.sheets.History.data[0][0] === 'เวลา', 'History sheet');
  ok(M()[0].includes('วันที่เปลี่ยน Rev ล่าสุด'), 'CHANGED column added');
  const cfg = Object.fromEntries(env.sheets.Config.data.map(r => [r[0], r[1]]));
  ['CURRENT_FOLDER_ID', 'OBSOLETE_FOLDER_ID', 'SOURCE_FOLDER_ID', 'INBOX_FOLDER_ID'].forEach(k => ok(env.folders[cfg[k]], k));
  ok(env.folders[cfg.CURRENT_FOLDER_ID].parent === dc.id, 'Current under DC');
  ctx.setup(); // รันซ้ำไม่สร้างซ้ำ
  ok(Object.values(env.folders).filter(f => f.name === 'Inbox').length === 1, 'setup idempotent');
  let lines = ctx.checkSetup();
  ok(lines.some(l => l.startsWith('❌') && l.includes('ADMIN_PASSWORD')), 'check warns password');

  // public list
  let r = get({ action: 'list' });
  ok(r.ok && r.data.docs.length === 100 && r.data.pending === 11, 'list 100 public docs, 11 pending: ' + (r.data && r.data.docs.length));
  ok(r.data.docs.every(d => ['ใช้งาน', 'รอยกเลิก'].includes(d.st)), 'only public statuses');
  ok(!JSON.stringify(r).includes('ผู้จัดทำ'), 'no internal fields');
  ok(get({ action: 'pdf', code: 'WI-CL-05-001' }).error === 'NO_FILE', 'pdf before scan -> NO_FILE');
  ok(get({ action: 'pdf', code: 'FM-CL-05-006' }).error === 'NOT_FOUND', 'cancelled doc not served');
  ok(get({ action: 'nope' }).error === 'BAD_ACTION', 'bad action');

  // auth
  ok(post({ action: 'adminData' }).error === 'UNAUTHORIZED', 'admin without token');
  ok(post({ action: 'login', name: 'มุก', password: 'x' }).error === 'ADMIN_PASSWORD_NOT_SET', 'no password set');
  env.props.ADMIN_PASSWORD = 'secret-123';
  ok(post({ action: 'login', name: 'มุก', password: 'wrong' }).error === 'BAD_LOGIN', 'bad login');
  for (let i = 0; i < 4; i++) post({ action: 'login', name: 'มุก', password: 'wrong' });
  ok(post({ action: 'login', name: 'มุก', password: 'secret-123' }).error === 'TOO_MANY_ATTEMPTS', 'rate limit');
  const lr = post({ action: 'login', name: 'Document control', password: 'secret-123' });
  ok(lr.ok && lr.data.token, 'login ok');
  const T = lr.data.token;
  ok(!JSON.stringify(lr).includes('secret-123'), 'password not echoed');
  ok(post({ action: 'adminData', token: 'fake' }).error === 'UNAUTHORIZED', 'fake token');
  const ad = post({ action: 'adminData', token: T });
  ok(ad.ok && ad.data.docs.length === 168 && ad.data.inboxCount === 0, 'adminData all rows');

  // scan
  let sc = post({ action: 'scan', token: T, apply: false }).data;
  ok(sc.matched.length === 3 && sc.scanned === 4, 'scan dry: matched ' + sc.matched.length + ' scanned ' + sc.scanned);
  ok(sc.unmatchedFiles.some(f => f.code === 'FM-CL-05-034-02'), 'old rev file reported');
  ok(!rowOf('WI-CL-05-001')[col('File ID')], 'dry run did not write');
  sc = post({ action: 'scan', token: T, apply: true }).data;
  ok(rowOf('WI-CL-05-001')[col('File ID')], 'scan applied');
  const oldWI1 = rowOf('WI-CL-05-001')[col('File ID')];
  const pd = get({ action: 'pdf', code: 'wi-cl-05-001' });
  ok(pd.ok && Buffer.from(pd.data.b64, 'base64').toString().startsWith('%PDF') && pd.data.rev === '01', 'pdf served by base code');
  ok(get({ action: 'list' }).data.docs.find(d => d.base === 'WI-CL-05-001').hasFile, 'list cache cleared after scan');

  // upload + inbox
  const up = (name, txt) => post({ action: 'upload', token: T, fileName: name, b64: Buffer.from('%PDF ' + txt).toString('base64') });
  ok(up('notes.txt', 'x').error === 'PDF_ONLY', 'pdf only');
  [['WI-CL-05-001-01 การใช้งานระบบคิว 2570.pdf', 'review'], ['FM-CL-05-034-04 แบบบันทึกการเจาะเลือดตามรอบเวลา.pdf', 'revise'],
   ['FM-CL-05-076-00 แบบบันทึกใหม่ทดสอบ.pdf', 'new'], ['SD-CL-05-040-00 ขั้นตอนการเจาะเลือดผู้ป่วยคลินิกวัณโรค.pdf', 'register'],
   ['WI-CL-05-002-03 ข้าม rev.pdf', 'skip'], ['เอกสารไม่มีรหัส.pdf', 'noname'], ['FM-CL-05-006-02 ยกเลิกแล้ว.pdf', 'cancelled'],
   ['CF-CL-05-032-00 dup1.pdf', 'd1'], ['CF-CL-05-032-01 dup2.pdf', 'd2']].forEach(([n, t]) => ok(up(n, t).ok, 'upload ' + n));
  const pv = post({ action: 'inboxPreview', token: T }).data.items;
  const act = c => (pv.find(x => (x.code || x.fileName).startsWith(c)) || {}).action;
  ok(act('WI-CL-05-001-01') === 'review', 'review detected');
  ok(act('FM-CL-05-034-04') === 'revise', 'revise detected');
  ok(act('FM-CL-05-076-00') === 'new' && pv.find(x => x.code === 'FM-CL-05-076-00').name === 'แบบบันทึกใหม่ทดสอบ', 'new detected with name');
  ok(act('SD-CL-05-040-00') === 'register', 'register detected');
  ok(act('WI-CL-05-002-03') === 'error', 'rev skip error');
  ok(act('เอกสารไม่มีรหัส') === 'error', 'bad name error');
  ok(act('FM-CL-05-006-02') === 'error', 'cancelled doc error');
  ok(pv.filter(x => x.base === 'CF-CL-05-032').every(x => x.action === 'error'), 'duplicate error');
  ok(pv[0].action === 'error', 'errors sorted first');

  ok(post({ action: 'inboxCommit', token: T, start: '31/13/2570', fileIds: [] }).error === 'BAD_DATE', 'bad date');
  const pick = pv.filter(x => x.action !== 'error').map(x => x.fileId).concat(pv.filter(x => x.action === 'error').map(x => x.fileId));
  const newF = pv.find(x => x.code === 'FM-CL-05-076-00').fileId;
  const cm = post({ action: 'inboxCommit', token: T, start: '31/01/2570', starts: { [newF]: '15/02/2570' }, fileIds: pick }).data;
  ok(cm.done.length === 4 && cm.failed.length === 5, 'commit 4 done, selected errors reported: ' + JSON.stringify(cm));
  const w1 = rowOf('WI-CL-05-001');
  ok(w1[col('Rev')] === '01' && w1[col('วันที่เริ่มใช้ (พ.ศ.)')] === '31/01/2570' && w1[col('วันครบกำหนดทบทวน (พ.ศ.)')] === '30/01/2571', 'review row dates');
  ok(w1[col('File ID')] !== oldWI1 && w1[col('ประวัติการแก้ไข/ทบทวน')].includes('ทบทวนแล้ว'), 'review new file');
  const cfg2 = Object.fromEntries(env.sheets.Config.data.map(r => [r[0], r[1]]));
  const obs2570 = Object.values(env.folders).find(f => f.parent === cfg2.OBSOLETE_FOLDER_ID && f.name === '2570');
  ok(obs2570 && env.files[oldWI1].parent === obs2570.id, 'old file moved to Obsolete/2570');
  const curWI = Object.values(env.folders).find(f => f.parent === cfg2.CURRENT_FOLDER_ID && f.name === 'WI');
  ok(env.files[w1[col('File ID')]].parent === curWI.id, 'new file in Current/WI');
  const f34 = rowOf('FM-CL-05-034');
  ok(f34[col('เลขที่เอกสาร')] === 'FM-CL-05-034-04' && f34[col('Rev')] === '04' && f34[col('วันที่เปลี่ยน Rev ล่าสุด')] === '31/01/2570', 'revise row');
  const f76 = rowOf('FM-CL-05-076');
  ok(f76 && f76[col('ประเภท')] === 'FM' && f76[col('สถานะ')] === 'ใช้งาน' && f76[col('วันที่เริ่มใช้ (พ.ศ.)')] === '15/02/2570' && f76[col('วันครบกำหนดทบทวน (พ.ศ.)')] === '14/02/2571', 'new row appended with own date');
  ok(f76[col('ลิงก์ไฟล์')].startsWith('=IF('), 'formula on new row');
  ok(rowOf('SD-CL-05-040')[col('สถานะ')] === 'ใช้งาน', 'registered');
  ok(env.sheets.History.data.length === 5, 'history rows ' + env.sheets.History.data.length);
  const pv2 = post({ action: 'inboxPreview', token: T }).data.items;
  ok(pv2.length === 5 && pv2.every(x => x.action === 'error'), 'only errors left in inbox');
  const L = get({ action: 'list' }).data;
  ok(L.docs.length === 102 && L.pending === 10, 'list updated: ' + L.docs.length + '/' + L.pending);
  ok(get({ action: 'pdf', code: 'FM-CL-05-034' }).data.rev === '04', 'pdf serves new rev');
  // อัปโหลดไฟล์เดิมซ้ำ (Rev เดิมอีกรอบ) ยังเป็น review ได้ แต่ไฟล์ปัจจุบันเองต้องไม่ถูกตีความ
  env.files[w1[col('File ID')]].parent = cfg2.INBOX_FOLDER_ID;
  ok(post({ action: 'inboxPreview', token: T }).data.items.find(x => x.fileId === w1[col('File ID')]).error.includes('ฉบับปัจจุบัน'), 'current file in inbox flagged');
  env.files[w1[col('File ID')]].parent = curWI.id;

  // cancel
  ok(post({ action: 'cancel', token: T, code: 'WI-CL-05-001', date: 'x' }).error === 'MISSING_FIELDS', 'cancel validation');
  let c = post({ action: 'cancel', token: T, code: 'FM-CL-05-076', date: '01/06/2599', reason: 'ทดสอบ' }).data;
  ok(c.status === 'รอยกเลิก', 'future cancel -> รอยกเลิก');
  ok(get({ action: 'list' }).data.docs.find(d => d.base === 'FM-CL-05-076').st === 'รอยกเลิก', 'still public while pending cancel');
  const r76 = M().indexOf(rowOf('FM-CL-05-076'));
  M()[r76][col('วันที่ยกเลิก (พ.ศ.)')] = '01/01/2569';
  ctx.dailyJob();
  ok(rowOf('FM-CL-05-076')[col('สถานะ')] === 'ยกเลิก', 'dailyJob finalises cancel');
  ok(get({ action: 'pdf', code: 'FM-CL-05-076' }).error === 'NOT_FOUND', 'cancelled not served');
  c = post({ action: 'cancel', token: T, code: 'WI-CL-05-002-01', date: '01/12/2569' }).data;
  ok(c.status === 'ยกเลิก', 'past date cancel immediate');
  ok(post({ action: 'cancel', token: T, code: 'WI-CL-05-002', date: '01/12/2569' }).error === 'NOT_FOUND', 'cannot cancel twice');

  // history + logout
  const hs = post({ action: 'history', token: T }).data.rows;
  ok(hs.length === 7 && hs[0][1] === 'WI-CL-05-002-01', 'history newest first: ' + hs.length);
  ok(env.sheets.Log.data.some(r => r[2] === 'inbox_commit'), 'audit log');
  ok(post({ action: 'logout', token: T }).ok && post({ action: 'adminData', token: T }).error === 'UNAUTHORIZED', 'logout');
  console.log(label + ': ' + passed + ' checks passed');
}
run(GAS, 'normal order');
passed = 0;
run(GAS.slice().reverse(), 'reverse order');
