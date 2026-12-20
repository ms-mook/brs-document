/**
 * API สำหรับผู้คุมเอกสาร (ต้องล็อกอิน)
 * ล็อกอินชั่วคราวด้วยชื่อ + รหัสผ่านใน Script Properties (ADMIN_PASSWORD)
 * ภายหลังเปลี่ยนเป็นล็อกอินผ่านระบบลาได้ โดยแก้เฉพาะ adminLogin_ และ requireAdmin_
 */

var HISTORY_HEADERS = ['เวลา', 'เลขที่เอกสาร', 'การดำเนินการ', 'Rev เดิม', 'Rev ใหม่', 'วันที่มีผล',
  'ไฟล์ใหม่ (File ID)', 'ไฟล์เดิม (File ID)', 'ผู้ดำเนินการ', 'หมายเหตุ'];

var ACTION_LABEL = {
  review: 'ทบทวน ไม่แก้ไข', revise: 'แก้ไข (Rev ใหม่)', register: 'ขึ้นทะเบียน', 'new': 'เอกสารใหม่', error: 'ผิดปกติ'
};

function adminRoutes_() {
  return {
    login: adminLogin_,
    logout: adminLogout_,
    adminData: adminData_,
    upload: adminUpload_,
    inboxPreview: adminInboxPreview_,
    inboxCommit: adminInboxCommit_,
    scan: adminScan_,
    cancel: adminCancel_,
    history: adminHistory_
  };
}

/* ---------------- Auth ---------------- */

function adminLogin_(p) {
  var name = String(p.name || '').trim();
  var pass = String(p.password || '');
  if (!name || !pass) throw new Error('MISSING_FIELDS');
  var cache = CacheService.getScriptCache();
  var failKey = 'fail_' + Utilities.base64EncodeWebSafe(name).slice(0, 60);
  var fails = +(cache.get(failKey) || 0);
  if (fails >= 5) throw new Error('TOO_MANY_ATTEMPTS');
  var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
  if (!expected) throw new Error('ADMIN_PASSWORD_NOT_SET');
  if (!safeEqual_(pass.trim(), String(expected).trim())) {
    cache.put(failKey, String(fails + 1), 600);
    log_(name, 'login_failed', '');
    throw new Error('BAD_LOGIN');
  }
  cache.remove(failKey);
  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  cache.put('tok_' + token, name, 21600); // 6 ชั่วโมง
  log_(name, 'login', '');
  return { token: token, name: name, hours: 6 };
}

function adminLogout_(p, user) {
  CacheService.getScriptCache().remove('tok_' + p.token);
  log_(user, 'logout', '');
  return { done: true };
}

function requireAdmin_(token) {
  if (!token) throw new Error('UNAUTHORIZED');
  var name = CacheService.getScriptCache().get('tok_' + token);
  if (!name) throw new Error('UNAUTHORIZED');
  return name;
}

function safeEqual_(a, b) {
  var ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(a), Utilities.Charset.UTF_8);
  var hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(b), Utilities.Charset.UTF_8);
  var diff = 0;
  for (var i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

/* ---------------- ข้อมูลหน้า Admin ---------------- */

function adminData_(p, user) {
  var m = readMaster_();
  var cfg = config_();
  var inboxCount = 0;
  try {
    var it = DriveApp.getFolderById(cfg.INBOX_FOLDER_ID).getFiles();
    while (it.hasNext()) { it.next(); inboxCount++; }
  } catch (e) { inboxCount = -1; }
  return {
    user: user,
    today: todayBE_(),
    warnDays: +(cfg.REVIEW_WARN_DAYS || 30),
    inboxCount: inboxCount,
    folders: {
      inbox: cfg.INBOX_FOLDER_ID || '', current: cfg.CURRENT_FOLDER_ID || '',
      obsolete: cfg.OBSOLETE_FOLDER_ID || '', source: cfg.SOURCE_FOLDER_ID || ''
    },
    sheetUrl: ss_().getUrl(),
    docs: m.rows.map(function (r) {
      return {
        t: r[COL.TYPE], code: r[COL.CODE], base: r[COL.BASE], rev: r[COL.REV], name: r[COL.NAME],
        ref: r[COL.REF], start: r[COL.START], due: r[COL.DUE], st: r[COL.STATUS], cancel: r[COL.CANCEL],
        hist: r[COL.HIST], note: r[COL.NOTE], check: r[COL.CHECK], file: r[COL.FILE], changed: r[COL.CHANGED]
      };
    })
  };
}

function adminHistory_(p) {
  var sh = ss_().getSheetByName(SH.HISTORY);
  if (!sh || sh.getLastRow() < 2) return { rows: [] };
  var limit = Math.min(+(p.limit || 300), 2000);
  var last = sh.getLastRow();
  var start = Math.max(2, last - limit + 1);
  var vals = sh.getRange(start, 1, last - start + 1, HISTORY_HEADERS.length).getDisplayValues();
  return { rows: vals.reverse() };
}

/* ---------------- อัปโหลดเข้า Inbox ---------------- */

function adminUpload_(p, user) {
  var name = String(p.fileName || '').replace(/[\\\/:*?"<>|]+/g, ' ').trim();
  if (!name || !/\.pdf$/i.test(name)) throw new Error('PDF_ONLY');
  var bytes = Utilities.base64Decode(String(p.b64 || ''));
  if (!bytes.length) throw new Error('EMPTY_FILE');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('FILE_TOO_LARGE');
  var folder = DriveApp.getFolderById(requireFolderId_('INBOX_FOLDER_ID'));
  var file = folder.createFile(Utilities.newBlob(bytes, 'application/pdf', name));
  log_(user, 'upload', name);
  return { fileId: file.getId(), fileName: name };
}

/* ---------------- นำเข้าจาก Inbox ---------------- */

function adminInboxPreview_() {
  var m = readMaster_();
  return { items: analyzeInbox_(m), today: todayBE_() };
}

/** วิเคราะห์ไฟล์ใน Inbox เทียบกับทะเบียน */
function analyzeInbox_(m) {
  var folder = DriveApp.getFolderById(requireFolderId_('INBOX_FOLDER_ID'));
  var files = [];
  var it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  var byBase = {};
  m.rows.forEach(function (r) {
    var cur = byBase[r[COL.BASE]];
    if (!cur || (cur[COL.STATUS] === STATUS.CANCELLED && r[COL.STATUS] !== STATUS.CANCELLED)) byBase[r[COL.BASE]] = r;
  });
  var seen = {};
  var items = files.map(function (f) {
    var name = f.getName();
    var it = { fileId: f.getId(), fileName: name, size: f.getSize(), action: 'error', error: '' };
    var mm = CODE_RE.exec(name.replace(/^\s+/, ''));
    if (!/\.pdf$/i.test(name) && f.getMimeType() !== 'application/pdf') { it.error = 'ไม่ใช่ไฟล์ PDF'; return it; }
    if (!mm) { it.error = 'ชื่อไฟล์ไม่ขึ้นต้นด้วย รหัส-Rev เช่น FM-CL-05-001-02'; return it; }
    it.base = mm[1]; it.rev = mm[2]; it.code = mm[1] + '-' + mm[2];
    it.t = mm[1].slice(0, 2);
    it.name = name.slice(mm[0].length).replace(/\.pdf$/i, '').replace(/^[\s_\-–]+/, '').trim();
    seen[it.base] = (seen[it.base] || 0) + 1;
    var row = byBase[it.base];
    if (!row) {
      if (TYPES.indexOf(it.t) < 0) { it.error = 'ไม่รู้จักประเภทเอกสาร ' + it.t; return it; }
      if (!it.name) { it.error = 'ชื่อไฟล์ไม่มีชื่อเอกสารต่อท้ายรหัส'; return it; }
      it.action = 'new';
      return it;
    }
    it.name = row[COL.NAME];
    it.curRev = row[COL.REV];
    it.curStatus = row[COL.STATUS];
    if (row[COL.STATUS] === STATUS.CANCELLED) { it.error = 'เอกสารนี้ยกเลิกแล้วในทะเบียน'; return it; }
    if (row[COL.FILE] === it.fileId) { it.error = 'ไฟล์นี้เป็นฉบับปัจจุบันอยู่แล้ว'; return it; }
    var cur = parseInt(row[COL.REV], 10), n = parseInt(it.rev, 10);
    if (isNaN(cur)) cur = -1;
    if (n === cur) it.action = row[COL.STATUS] === STATUS.PENDING ? 'register' : 'review';
    else if (n === cur + 1) it.action = 'revise';
    else it.error = 'Rev ไม่ต่อเนื่อง (ทะเบียน ' + row[COL.REV] + ' แต่ไฟล์เป็น ' + it.rev + ')';
    return it;
  });
  items.forEach(function (it) {
    if (it.base && seen[it.base] > 1) { it.action = 'error'; it.error = 'มีไฟล์ของรหัสนี้ใน Inbox มากกว่า 1 ไฟล์'; }
    it.label = it.action === 'error' ? ACTION_LABEL.error : ACTION_LABEL[it.action];
  });
  var order = { error: 0, revise: 1, 'new': 2, register: 3, review: 4 };
  items.sort(function (a, b) { return order[a.action] - order[b.action] || String(a.code || a.fileName).localeCompare(String(b.code || b.fileName)); });
  return items;
}

/**
 * ยืนยันการนำเข้า
 * p.start = วันที่เริ่มใช้รอบนี้ (dd/mm/yyyy พ.ศ.), p.fileIds = รายการที่เลือก, p.starts = {fileId: วันที่} กรณีต่างจากค่าหลัก
 */
function adminInboxCommit_(p, user) {
  if (!parseBE_(p.start)) throw new Error('BAD_DATE');
  var starts = p.starts || {};
  Object.keys(starts).forEach(function (k) { if (starts[k] && !parseBE_(starts[k])) throw new Error('BAD_DATE'); });
  var chosen = {};
  (p.fileIds || []).forEach(function (id) { chosen[id] = true; });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try {
    var m = readMaster_();
    var items = analyzeInbox_(m).filter(function (it) { return chosen[it.fileId] && it.action !== 'error'; });
    var byBase = {};
    m.rows.forEach(function (r) { if (r[COL.STATUS] !== STATUS.CANCELLED || !byBase[r[COL.BASE]]) byBase[r[COL.BASE]] = r; });
    var done = [], failed = [];
    items.forEach(function (it) {
      try {
        var start = starts[it.fileId] || p.start;
        var due = dueFrom_(start);
        var file = DriveApp.getFileById(it.fileId);
        file.moveTo(currentFolder_(it.t));
        if (it.action === 'new') {
          appendMasterRow_(m, mapFields_({
            TYPE: it.t, CODE: it.code, BASE: it.base, REV: it.rev, NAME: it.name, START: start, DUE: due,
            STATUS: STATUS.ACTIVE, FILE: it.fileId, HIST: 'เริ่มใช้เอกสารครั้งแรก (' + start + ')', CHANGED: start
          }));
          addHistory_([nowText_(), it.code, ACTION_LABEL['new'], '', it.rev, start, it.fileId, '', user, it.fileName]);
        } else {
          var row = byBase[it.base];
          var oldFile = row[COL.FILE];
          var oldRev = row[COL.REV];
          if (oldFile) moveToObsolete_(oldFile, start);
          var hist = it.action === 'review' ? 'ทบทวนแล้ว ไม่มีการแก้ไข (' + start + ')'
            : it.action === 'revise' ? 'แก้ไข Rev ' + oldRev + ' เป็น ' + it.rev + ' (' + start + ')'
              : 'ขึ้นทะเบียน (' + start + ')';
          var f = { CODE: it.code, REV: it.rev, START: start, DUE: due, STATUS: STATUS.ACTIVE, FILE: it.fileId, CANCEL: '', HIST: hist };
          if (it.action === 'revise' || it.action === 'register') f.CHANGED = start;
          writeRow_(m, row._row, mapFields_(f));
          addHistory_([nowText_(), it.code, ACTION_LABEL[it.action], oldRev, it.rev, start, it.fileId, oldFile, user, it.fileName]);
        }
        done.push({ code: it.code, action: it.action });
      } catch (err) {
        failed.push({ code: it.code || it.fileName, error: String(err.message || err) });
      }
    });
    clearPublicCache_();
    log_(user, 'inbox_commit', { done: done.length, failed: failed.length, start: p.start });
    return { done: done, failed: failed };
  } finally {
    lock.releaseLock();
  }
}

function mapFields_(o) {
  var out = {};
  Object.keys(o).forEach(function (k) { out[COL[k]] = o[k]; });
  return out;
}

function addHistory_(row) {
  var sh = ss_().getSheetByName(SH.HISTORY);
  if (!sh) throw new Error('NO_HISTORY_SHEET');
  var r = sh.getLastRow() + 1;
  sh.getRange(r, 1, 1, row.length).setNumberFormat('@').setValues([row.map(function (v) { return v == null ? '' : String(v); })]);
}

/* ---------------- โฟลเดอร์ ---------------- */

function requireFolderId_(key) {
  var id = config_()[key];
  if (!id) throw new Error('FOLDERS_NOT_SET');
  return id;
}

function currentFolder_(type) {
  var root = DriveApp.getFolderById(requireFolderId_('CURRENT_FOLDER_ID'));
  return childFolder_(root, type || 'อื่นๆ');
}

function moveToObsolete_(fileId, startText) {
  try {
    var d = parseBE_(startText) || new Date();
    var root = DriveApp.getFolderById(requireFolderId_('OBSOLETE_FOLDER_ID'));
    DriveApp.getFileById(fileId).moveTo(childFolder_(root, String(d.getFullYear() + 543)));
  } catch (e) {
    console.error('moveToObsolete_', fileId, e);
  }
}

function childFolder_(parent, name) {
  var it = parent.getFoldersByName(name);
  return it.hasNext() ? it.next() : parent.createFolder(name);
}

/* ---------------- สแกนจับคู่ไฟล์เดิมใน Drive ---------------- */

/** หา PDF ในโฟลเดอร์เอกสาร แล้วเติม File ID ให้แถวที่ยังว่าง (p.apply = true เพื่อบันทึก) */
function adminScan_(p, user) {
  var cfg = config_();
  var folderIds = [];
  ['FOLDER_WI', 'FOLDER_SD', 'FOLDER_CF', 'FOLDER_FM', 'FOLDER_NEW', 'ROOT_FOLDER_ID'].forEach(function (k) { if (cfg[k]) folderIds.push(cfg[k]); });
  var files = {};
  var scanned = 0;
  function addFolder(folder, depth) {
    var it = folder.getFiles();
    while (it.hasNext()) {
      var f = it.next();
      if (f.getMimeType() !== 'application/pdf') continue;
      scanned++;
      var mm = CODE_RE.exec(f.getName().replace(/^\s+/, ''));
      if (!mm) continue;
      var code = mm[1] + '-' + mm[2];
      var prev = files[code];
      if (!prev || f.getLastUpdated() > prev.updated) files[code] = { id: f.getId(), name: f.getName(), updated: f.getLastUpdated() };
    }
    if (depth > 0) {
      var sub = folder.getFolders();
      while (sub.hasNext()) addFolder(sub.next(), depth - 1);
    }
  }
  if (cfg.CURRENT_FOLDER_ID) folderIds.push(cfg.CURRENT_FOLDER_ID);
  var done = {};
  folderIds.forEach(function (id) {
    if (done[id]) return; done[id] = true;
    try { addFolder(DriveApp.getFolderById(id), id === cfg.CURRENT_FOLDER_ID ? 1 : 0); } catch (e) { /* โฟลเดอร์หาไม่เจอ ข้าม */ }
  });
  var m = readMaster_();
  var matched = [], missing = [], used = {};
  m.rows.forEach(function (r) {
    if (r[COL.FILE]) { used[r[COL.CODE]] = true; return; }
    if (r[COL.STATUS] === STATUS.CANCELLED) return;
    var f = files[r[COL.CODE]];
    if (f) { matched.push({ row: r._row, code: r[COL.CODE], fileId: f.id, fileName: f.name }); used[r[COL.CODE]] = true; }
    else missing.push({ code: r[COL.CODE], name: r[COL.NAME], st: r[COL.STATUS] });
  });
  var unmatchedFiles = Object.keys(files).filter(function (c) { return !used[c]; }).map(function (c) { return { code: c, fileName: files[c].name }; });
  if (p.apply && matched.length) {
    matched.forEach(function (x) { writeRow_(m, x.row, mapFields_({ FILE: x.fileId })); });
    clearPublicCache_();
    log_(user, 'scan_apply', { matched: matched.length });
  }
  return { scanned: scanned, matched: matched, missing: missing, unmatchedFiles: unmatchedFiles, applied: !!p.apply };
}

/* ---------------- ยกเลิกเอกสาร ---------------- */

function adminCancel_(p, user) {
  var code = String(p.code || '').trim().toUpperCase();
  var date = String(p.date || '').trim();
  var reason = String(p.reason || '').trim();
  var d = parseBE_(date);
  if (!code || !d) throw new Error('MISSING_FIELDS');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try {
    var m = readMaster_();
    var row = null;
    m.rows.forEach(function (r) { if ((r[COL.CODE] === code || r[COL.BASE] === code) && r[COL.STATUS] !== STATUS.CANCELLED) row = r; });
    if (!row) throw new Error('NOT_FOUND');
    var today = parseBE_(todayBE_());
    var effective = d <= today;
    var f = { STATUS: effective ? STATUS.CANCELLED : STATUS.CANCELLING, CANCEL: date, HIST: 'ยกเลิกเอกสาร ' + date };
    if (reason) f.NOTE = reason;
    writeRow_(m, row._row, mapFields_(f));
    if (effective && row[COL.FILE]) moveToObsolete_(row[COL.FILE], date);
    addHistory_([nowText_(), row[COL.CODE], effective ? 'ยกเลิก' : 'แจ้งยกเลิก (รอถึงวันที่)', row[COL.REV], '', date, '', row[COL.FILE], user, reason]);
    clearPublicCache_();
    log_(user, 'cancel', { code: row[COL.CODE], date: date });
    return { code: row[COL.CODE], status: f.STATUS };
  } finally {
    lock.releaseLock();
  }
}
