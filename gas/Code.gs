/**
 * ระบบเอกสารคุณภาพ (Document Control) หน่วยเจาะเลือดเก็บสิ่งส่งตรวจและ POCT
 * Backend: Google Apps Script (Web App) อ่าน/เขียน Google Sheet และไฟล์ใน Google Drive
 *
 * ไฟล์ในโปรเจกต์:
 *   Code.gs      – ค่าตั้งต้น, ตัวช่วย, API สาธารณะ (รายการเอกสาร, เปิด PDF)
 *   AdminApi.gs  – API ผู้คุมเอกสาร (ล็อกอิน, นำเข้า Inbox, สแกนจับคู่, ยกเลิก, ประวัติ)
 *   Setup.gs     – ติดตั้งครั้งแรก, ตรวจการตั้งค่า, งานรายวัน
 */

// Google Sheet ทะเบียนเอกสาร (เปลี่ยนได้ที่ Script Properties: SPREADSHEET_ID)
var DEFAULT_SPREADSHEET_ID = '1MCL0J9pOjN5DniNf-yYDJyMJZNgosscXtkrEumxAuT4';

var SH = { MASTER: 'MasterList', HISTORY: 'History', CONFIG: 'Config', LOG: 'Log' };

// ชื่อหัวคอลัมน์ในชีต MasterList (อ้างตามชื่อ ไม่ผูกตำแหน่งคอลัมน์)
var COL = {
  TYPE: 'ประเภท', CODE: 'เลขที่เอกสาร', BASE: 'รหัสเอกสาร', REV: 'Rev', NAME: 'ชื่อเอกสาร',
  REF: 'อ้างอิง QP/WI', START: 'วันที่เริ่มใช้ (พ.ศ.)', DUE: 'วันครบกำหนดทบทวน (พ.ศ.)',
  STATUS: 'สถานะ', CANCEL: 'วันที่ยกเลิก (พ.ศ.)', HIST: 'ประวัติการแก้ไข/ทบทวน',
  AUTHOR: 'ผู้จัดทำ', REVIEWER: 'ผู้ทบทวน', APPROVER: 'ผู้อนุมัติ', NOTE: 'หมายเหตุ',
  FILE: 'File ID', LINK: 'ลิงก์ไฟล์', CHECK: 'สิ่งที่ต้องตรวจสอบ', CHANGED: 'วันที่เปลี่ยน Rev ล่าสุด'
};

var STATUS = { ACTIVE: 'ใช้งาน', PENDING: 'รอขึ้นทะเบียน', CANCELLING: 'รอยกเลิก', CANCELLED: 'ยกเลิก' };
var PUBLIC_STATUSES = [STATUS.ACTIVE, STATUS.CANCELLING];
var TYPES = ['QM', 'QP', 'WI', 'SD', 'CF', 'FM'];
var CODE_RE = /^([A-Z]{2}-[A-Z]{2}-\d{2}-\d{3})-(\d{2})(?!\d)/;

/** อ่านรหัส-Rev จากต้นชื่อไฟล์ (ไม่สนช่องว่างหน้า/ตัวพิมพ์เล็ก) คืน {base, rev, code, rest} หรือ null */
function parseFileName_(name) {
  var n = String(name || '').replace(/^[\s\u200b]+/, '');
  var mm = CODE_RE.exec(n.toUpperCase());
  if (!mm) return null;
  var rest = n.slice(mm[0].length).replace(/(\.pdf)+$/i, '').replace(/^[\s_\-\u2013]+/, '').trim();
  return { base: mm[1], rev: mm[2], code: mm[1] + '-' + mm[2], rest: rest };
}

/* ---------------- Web App entry ---------------- */

function doGet(e) {
  var p = (e && e.parameter) || {};
  return handle_(p.action || 'list', p);
}

function doPost(e) {
  var body = {};
  try { body = JSON.parse((e && e.postData && e.postData.contents) || '{}'); }
  catch (err) { return json_({ ok: false, error: 'BAD_JSON' }); }
  return handle_(body.action, body);
}

function handle_(action, p) {
  var isAdmin = false;
  try {
    var publicRoutes = { list: apiList_, pdf: apiPdf_, master: apiMaster_, ping: function () { return { time: nowText_() }; } };
    if (publicRoutes[action]) return json_({ ok: true, data: publicRoutes[action](p) });
    var adminRoutes = adminRoutes_();
    if (adminRoutes[action]) {
      isAdmin = true;
      if (action === 'login') return json_({ ok: true, data: adminRoutes.login(p) });
      var user = requireAdmin_(p.token);
      return json_({ ok: true, data: adminRoutes[action](p, user) });
    }
    return json_({ ok: false, error: 'BAD_ACTION' });
  } catch (err) {
    var msg = String(err && err.message || err);
    var known = /^[A-Z_]+$/.test(msg);
    if (!known) console.error(err && err.stack || err);
    return json_({ ok: false, error: known ? msg : 'SERVER_ERROR', detail: known || !isAdmin ? '' : msg });
  }
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

/* ---------------- Public API ---------------- */

/** รายการเอกสารที่ผู้ใช้เห็น (ใช้งาน + รอยกเลิก) พร้อมจำนวนตามระดับ */
function apiList_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('public_list');
  if (hit) return JSON.parse(hit);
  var m = readMaster_();
  var docs = [];
  var pending = 0;
  m.rows.forEach(function (r) {
    var st = r[COL.STATUS];
    if (st === STATUS.PENDING) pending++;
    if (PUBLIC_STATUSES.indexOf(st) < 0) return;
    docs.push({
      t: r[COL.TYPE], code: r[COL.CODE], base: r[COL.BASE], rev: r[COL.REV], name: r[COL.NAME],
      ref: r[COL.REF], start: r[COL.START], due: r[COL.DUE], st: st, cancel: r[COL.CANCEL],
      changed: r[COL.CHANGED] || '', hasFile: !!r[COL.FILE]
    });
  });
  var out = { docs: docs, pending: pending, updated: nowText_() };
  try { cache.put('public_list', JSON.stringify(out), 300); } catch (e) { /* ใหญ่เกิน cache ก็ข้ามไป */ }
  return out;
}

/** ข้อมูลบัญชีแม่บทสำหรับหน้าผู้ใช้ เฉพาะเอกสารที่เปิดให้ผู้ใช้เห็น และเฉพาะช่องที่พิมพ์ในบัญชีแม่บท */
function apiMaster_() {
  var cache = CacheService.getScriptCache();
  var hit = cache.get('public_master');
  if (hit) return JSON.parse(hit);
  var docs = [];
  readMaster_().rows.forEach(function (r) {
    if (PUBLIC_STATUSES.indexOf(r[COL.STATUS]) < 0) return;
    docs.push({
      t: r[COL.TYPE], code: r[COL.CODE], base: r[COL.BASE], rev: r[COL.REV], name: r[COL.NAME], ref: r[COL.REF],
      start: r[COL.START], due: r[COL.DUE], st: r[COL.STATUS], cancel: r[COL.CANCEL], changed: r[COL.CHANGED] || '',
      hist: String(r[COL.HIST] || '').split(' / ')[0], note: r[COL.NOTE],
      author: r[COL.AUTHOR], reviewer: r[COL.REVIEWER], approver: r[COL.APPROVER]
    });
  });
  var out = { docs: docs, ml: masterSettings_(), updated: nowText_() };
  try { cache.put('public_master', JSON.stringify(out), 300); } catch (e) { /* ใหญ่เกิน cache ก็ข้ามไป */ }
  return out;
}

/** ค่าหัวฟอร์มและสีที่ผู้คุมเอกสารบันทึกไว้ (null = ยังไม่เคยบันทึก) */
function masterSettings_() {
  var raw = PropertiesService.getScriptProperties().getProperty('MASTER_PDF');
  try { return raw ? JSON.parse(raw) : null; } catch (e) { return null; }
}

/** ส่งไฟล์ PDF ของเอกสาร (ค้นจากรหัสเอกสาร ไม่รับ File ID จากผู้ใช้โดยตรง) */
function apiPdf_(p) {
  var key = String(p.code || '').trim().toUpperCase();
  if (!key) throw new Error('NOT_FOUND');
  var m = readMaster_();
  var row = null;
  for (var i = 0; i < m.rows.length; i++) {
    var r = m.rows[i];
    if ((r[COL.BASE] === key || r[COL.CODE] === key) && PUBLIC_STATUSES.indexOf(r[COL.STATUS]) >= 0) { row = r; break; }
  }
  if (!row) throw new Error('NOT_FOUND');
  if (!row[COL.FILE]) throw new Error('NO_FILE');
  var blob = DriveApp.getFileById(row[COL.FILE]).getBlob();
  var bytes = blob.getBytes();
  if (bytes.length > 25 * 1024 * 1024) throw new Error('FILE_TOO_LARGE');
  return {
    code: row[COL.CODE], base: row[COL.BASE], rev: row[COL.REV], name: row[COL.NAME], t: row[COL.TYPE],
    start: row[COL.START], due: row[COL.DUE], st: row[COL.STATUS],
    mime: blob.getContentType(), b64: Utilities.base64Encode(bytes)
  };
}

/* ---------------- Sheet helpers ---------------- */

function ss_() {
  var id = PropertiesService.getScriptProperties().getProperty('SPREADSHEET_ID') || DEFAULT_SPREADSHEET_ID;
  return SpreadsheetApp.openById(id);
}

/** อ่าน MasterList ทั้งชีตเป็น object ต่อแถว */
function readMaster_() {
  var sh = ss_().getSheetByName(SH.MASTER);
  if (!sh) throw new Error('NO_MASTER_SHEET');
  var values = sh.getDataRange().getDisplayValues();
  var headers = values[0].map(function (h) { return String(h).trim(); });
  var idx = {};
  headers.forEach(function (h, i) { if (h) idx[h] = i; });
  [COL.TYPE, COL.CODE, COL.BASE, COL.REV, COL.NAME, COL.STATUS, COL.FILE].forEach(function (h) {
    if (!(h in idx)) throw new Error('MISSING_COLUMN');
  });
  var rows = [];
  for (var i = 1; i < values.length; i++) {
    var v = values[i];
    if (!String(v[idx[COL.CODE]] || '').trim()) continue;
    var o = { _row: i + 1 };
    Object.keys(COL).forEach(function (k) {
      var h = COL[k];
      o[h] = h in idx ? String(v[idx[h]] == null ? '' : v[idx[h]]).trim() : '';
    });
    rows.push(o);
  }
  return { sheet: sh, headers: headers, idx: idx, rows: rows };
}

/** เขียนค่าหลายช่องของแถวเดียว (ข้ามคอลัมน์สูตร) */
function writeRow_(m, rowNum, fields) {
  Object.keys(fields).forEach(function (h) {
    if (!(h in m.idx) || h === COL.LINK) return;
    var cell = m.sheet.getRange(rowNum, m.idx[h] + 1);
    if (isTextCol_(h)) cell.setNumberFormat('@');
    cell.setValue(fields[h]);
  });
}

function isTextCol_(h) {
  return [COL.REV, COL.START, COL.DUE, COL.CANCEL, COL.FILE, COL.CHANGED, COL.CODE, COL.BASE].indexOf(h) >= 0;
}

/** เพิ่มแถวใหม่ท้าย MasterList */
function appendMasterRow_(m, fields) {
  var rowNum = m.sheet.getLastRow() + 1;
  var width = m.headers.length;
  m.sheet.getRange(rowNum, 1, 1, width).setNumberFormat('@');
  writeRow_(m, rowNum, fields);
  if (COL.LINK in m.idx) {
    var fc = columnLetter_(m.idx[COL.FILE] + 1);
    m.sheet.getRange(rowNum, m.idx[COL.LINK] + 1).setNumberFormat('General')
      .setFormula('=IF(' + fc + rowNum + '="","",HYPERLINK("https://drive.google.com/file/d/"&' + fc + rowNum + '&"/view","เปิดไฟล์"))');
  }
  return rowNum;
}

function columnLetter_(n) {
  var s = '';
  while (n > 0) { var m = (n - 1) % 26; s = String.fromCharCode(65 + m) + s; n = (n - m - 1) / 26; }
  return s;
}

function clearPublicCache_() {
  var c = CacheService.getScriptCache();
  c.remove('public_list');
  c.remove('public_master');
}

/** อ่านค่าจากแท็บ Config (คอลัมน์ A = ชื่อ, B = ค่า) */
var CONFIG_MEMO_ = null;
function config_() {
  if (CONFIG_MEMO_) return CONFIG_MEMO_;
  var sh = ss_().getSheetByName(SH.CONFIG);
  var out = {};
  if (!sh) return out;
  sh.getDataRange().getDisplayValues().forEach(function (r) { if (r[0]) out[String(r[0]).trim()] = String(r[1] || '').trim(); });
  CONFIG_MEMO_ = out;
  return out;
}

function setConfig_(key, value, note) {
  CONFIG_MEMO_ = null;
  var sh = ss_().getSheetByName(SH.CONFIG);
  var vals = sh.getDataRange().getDisplayValues();
  for (var i = 0; i < vals.length; i++) {
    if (String(vals[i][0]).trim() === key) { sh.getRange(i + 1, 2).setNumberFormat('@').setValue(value); return; }
  }
  sh.appendRow([key, '', note || '']);
  sh.getRange(sh.getLastRow(), 2).setNumberFormat('@').setValue(value);
}

/* ---------------- Date helpers (พ.ศ. dd/mm/yyyy เก็บเป็นข้อความ) ---------------- */

function parseBE_(s) {
  var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
  if (!m) return null;
  var y = +m[3];
  if (y < 2540 || y > 2700) return null; // รับเฉพาะปี พ.ศ. ที่สมเหตุสมผล
  y -= 543;
  var d = new Date(y, +m[2] - 1, +m[1]);
  return d.getMonth() === +m[2] - 1 ? d : null;
}

/** วันที่ที่ผู้ใช้พิมพ์ → dd/mm/yyyy (พ.ศ.) มาตรฐาน หรือ '' ถ้าไม่ถูกต้อง */
function normBE_(s) { var d = parseBE_(s); return d ? fmtBE_(d) : ''; }

function fmtBE_(d) {
  return pad2_(d.getDate()) + '/' + pad2_(d.getMonth() + 1) + '/' + (d.getFullYear() + 543);
}

function pad2_(n) { return (n < 10 ? '0' : '') + n; }

/** วันครบกำหนดทบทวน = วันเริ่มใช้ + 1 ปี − 1 วัน */
function dueFrom_(startText) {
  var d = parseBE_(startText);
  if (!d) return '';
  var due = new Date(d.getFullYear() + 1, d.getMonth(), d.getDate() - 1);
  return fmtBE_(due);
}

function todayBE_() { return fmtBE_(new Date()); }

function nowText_() {
  return Utilities.formatDate(new Date(), 'Asia/Bangkok', 'dd/MM/') +
    (new Date().getFullYear() + 543) + Utilities.formatDate(new Date(), 'Asia/Bangkok', ' HH:mm');
}

/* ---------------- Log ---------------- */

function log_(user, action, detail) {
  try {
    var sh = ss_().getSheetByName(SH.LOG);
    var d = typeof detail === 'string' ? detail : JSON.stringify(detail || '');
    if (sh) sh.appendRow([nowText_(), safeCell_(user, 100), action, safeCell_(d, 1000)]);
  } catch (e) { console.error(e); }
}

/** กันข้อความที่ขึ้นต้นด้วย = + - @ ไม่ให้กลายเป็นสูตรในชีต และจำกัดความยาว */
function safeCell_(v, max) {
  var t = String(v == null ? '' : v).slice(0, max || 500);
  return /^[=+\-@]/.test(t) ? "'" + t : t;
}
