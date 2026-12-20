/**
 * ติดตั้งและดูแลระบบ
 *   setup()       – รันครั้งแรกครั้งเดียว (รันซ้ำได้ ไม่สร้างของซ้ำ)
 *   checkSetup()  – ตรวจว่าตั้งค่าครบ ทุกบรรทัดต้องเป็น ✅
 *   dailyJob()    – งานรายวัน (setup ตั้งเวลาให้แล้ว): เปลี่ยน "รอยกเลิก" ที่ถึงวันเป็น "ยกเลิก" และส่งอีเมลเตือนรอบทบทวน
 */

// โฟลเดอร์ BRS.Document control (เปลี่ยนได้ที่ Script Properties: DC_FOLDER_ID)
var DEFAULT_DC_FOLDER_ID = '1tayYhj0rb0kvhjZipquu2PIAgBVVBQSH';

function setup() {
  var ss = ss_();
  var out = [];

  // 1) ชีต History และ Log
  var hist = ss.getSheetByName(SH.HISTORY) || ss.insertSheet(SH.HISTORY);
  if (hist.getLastRow() === 0) {
    hist.getRange(1, 1, 1, HISTORY_HEADERS.length).setValues([HISTORY_HEADERS]).setFontWeight('bold')
      .setBackground('#1F4E79').setFontColor('#FFFFFF');
    hist.setFrozenRows(1);
  }
  out.push('ชีต History พร้อม');
  var log = ss.getSheetByName(SH.LOG) || ss.insertSheet(SH.LOG);
  if (log.getLastRow() === 0) {
    log.getRange(1, 1, 1, 4).setValues([['เวลา', 'ผู้ใช้', 'การกระทำ', 'รายละเอียด']]).setFontWeight('bold');
    log.setFrozenRows(1);
  }
  out.push('ชีต Log พร้อม');

  // 2) คอลัมน์ "วันที่เปลี่ยน Rev ล่าสุด" และรูปแบบข้อความของคอลัมน์วันที่
  var master = ss.getSheetByName(SH.MASTER);
  if (!master) throw new Error('ไม่พบชีต MasterList');
  var headers = master.getRange(1, 1, 1, master.getLastColumn()).getDisplayValues()[0];
  if (headers.indexOf(COL.CHANGED) < 0) {
    var c = master.getLastColumn() + 1;
    master.getRange(1, c).setValue(COL.CHANGED).setFontWeight('bold').setBackground('#1F4E79').setFontColor('#FFFFFF');
    headers.push(COL.CHANGED);
    out.push('เพิ่มคอลัมน์ ' + COL.CHANGED);
  }
  var maxRows = master.getMaxRows();
  headers.forEach(function (h, i) {
    if (isTextCol_(String(h).trim())) master.getRange(2, i + 1, maxRows - 1, 1).setNumberFormat('@');
  });

  // 3) โฟลเดอร์ใหม่ใน BRS.Document control
  var dcId = PropertiesService.getScriptProperties().getProperty('DC_FOLDER_ID') || DEFAULT_DC_FOLDER_ID;
  var dc = DriveApp.getFolderById(dcId);
  var current = childFolder_(dc, 'Current');
  ['WI', 'SD', 'CF', 'FM'].forEach(function (t) { childFolder_(current, t); });
  var obsolete = childFolder_(dc, 'Obsolete');
  var source = childFolder_(dc, 'Source');
  var inbox = childFolder_(dc, 'Inbox');
  setConfig_('DC_FOLDER_ID', dc.getId(), 'โฟลเดอร์หลักของระบบ (BRS.Document control)');
  setConfig_('CURRENT_FOLDER_ID', current.getId(), 'Current: PDF ฉบับที่ใช้งาน แยกตามระดับ');
  setConfig_('OBSOLETE_FOLDER_ID', obsolete.getId(), 'Obsolete: ฉบับเก่า แยกตามปี พ.ศ.');
  setConfig_('SOURCE_FOLDER_ID', source.getId(), 'Source: ไฟล์ Word ต้นฉบับ (เฉพาะผู้คุมเอกสาร)');
  setConfig_('INBOX_FOLDER_ID', inbox.getId(), 'Inbox: PDF ที่รอนำเข้าระบบ');
  var cfg = config_();
  setConfig_('FOLDER_OBSOLETE', obsolete.getId(), 'Obsolete (ค่าเดิมในแท็บนี้)');
  if (!cfg.REMINDER_EMAIL) setConfig_('REMINDER_EMAIL', Session.getEffectiveUser().getEmail(), 'อีเมลรับแจ้งเตือนรอบทบทวน (คั่นหลายคนด้วย ,)');
  out.push('โฟลเดอร์ Current / Obsolete / Source / Inbox พร้อม');

  // 4) ตั้งเวลางานรายวัน 06:00
  var has = ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyJob'; });
  if (!has) ScriptApp.newTrigger('dailyJob').timeBased().everyDays(1).atHour(6).create();
  out.push('ตั้งเวลางานรายวันแล้ว');

  clearPublicCache_();
  out.forEach(function (s) { console.log('✅ ' + s); });
  checkSetup();
}

function checkSetup() {
  var lines = [];
  function ok(cond, text) { lines.push((cond ? '✅ ' : '❌ ') + text); }
  var props = PropertiesService.getScriptProperties();
  var ss = null;
  try { ss = ss_(); ok(true, 'เปิด Google Sheet ได้: ' + ss.getName()); } catch (e) { ok(false, 'เปิด Google Sheet ไม่ได้: ' + e.message); }
  if (ss) {
    ok(!!ss.getSheetByName(SH.MASTER), 'มีชีต MasterList');
    ok(!!ss.getSheetByName(SH.HISTORY), 'มีชีต History');
    ok(!!ss.getSheetByName(SH.CONFIG), 'มีชีต Config');
    try { var m = readMaster_(); ok(true, 'อ่านทะเบียนได้ ' + m.rows.length + ' รายการ'); } catch (e) { ok(false, 'อ่านทะเบียนไม่ได้: ' + e.message); }
    var cfg = config_();
    ['CURRENT_FOLDER_ID', 'OBSOLETE_FOLDER_ID', 'SOURCE_FOLDER_ID', 'INBOX_FOLDER_ID'].forEach(function (k) {
      var good = false;
      try { good = !!cfg[k] && !!DriveApp.getFolderById(cfg[k]).getName(); } catch (e) { good = false; }
      ok(good, 'โฟลเดอร์ ' + k);
    });
  }
  ok(!!props.getProperty('ADMIN_PASSWORD'), 'ตั้งรหัสผ่าน Admin แล้ว (Script Properties: ADMIN_PASSWORD)');
  ok(ScriptApp.getProjectTriggers().some(function (t) { return t.getHandlerFunction() === 'dailyJob'; }), 'ตั้งเวลางานรายวันแล้ว');
  lines.forEach(function (s) { console.log(s); });
  return lines;
}

/** งานรายวัน */
function dailyJob() {
  var m = readMaster_();
  var today = parseBE_(todayBE_());
  var changed = 0;
  m.rows.forEach(function (r) {
    if (r[COL.STATUS] !== STATUS.CANCELLING) return;
    var d = parseBE_(r[COL.CANCEL]);
    if (!d || d > today) return;
    writeRow_(m, r._row, mapFields_({ STATUS: STATUS.CANCELLED }));
    if (r[COL.FILE]) moveToObsolete_(r[COL.FILE], r[COL.CANCEL]);
    addHistory_([nowText_(), r[COL.CODE], 'ยกเลิก (ถึงวันที่กำหนด)', r[COL.REV], '', r[COL.CANCEL], '', r[COL.FILE], 'ระบบ', '']);
    changed++;
  });
  if (changed) { clearPublicCache_(); log_('ระบบ', 'daily_cancel', { count: changed }); }

  // เตือนรอบทบทวนทุกวันจันทร์
  if (new Date().getDay() !== 1) return;
  var cfg = config_();
  var to = cfg.REMINDER_EMAIL;
  if (!to) return;
  var warn = +(cfg.REVIEW_WARN_DAYS || 30);
  var limit = new Date(today.getTime() + warn * 86400000);
  var due = m.rows.filter(function (r) {
    if (r[COL.STATUS] !== STATUS.ACTIVE) return false;
    var d = parseBE_(r[COL.DUE]);
    return d && d <= limit;
  });
  if (!due.length) return;
  var over = due.filter(function (r) { return parseBE_(r[COL.DUE]) < today; });
  var body = 'เอกสารคุณภาพที่ครบกำหนดทบทวนภายใน ' + warn + ' วัน: ' + due.length + ' ฉบับ' +
    (over.length ? ' (เลยกำหนดแล้ว ' + over.length + ' ฉบับ)' : '') + '\n\n' +
    due.map(function (r) { return r[COL.DUE] + '  ' + r[COL.CODE] + '  ' + r[COL.NAME]; }).join('\n') +
    '\n\nดูรายละเอียดที่หน้า Admin ของระบบเอกสารคุณภาพ';
  MailApp.sendEmail(to, 'แจ้งเตือนรอบทบทวนเอกสารคุณภาพ: ' + due.length + ' ฉบับ', body);
}

/** รันครั้งแรกถ้าระบบไม่ขึ้นหน้าขอสิทธิ์ */
function authorize() {
  DriveApp.getRootFolder();
  ss_().getName();
  MailApp.getRemainingDailyQuota();
}
