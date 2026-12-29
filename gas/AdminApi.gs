/**
 * API สำหรับผู้คุมเอกสาร (ต้องล็อกอิน)
 * ล็อกอินได้ 2 แบบ
 *  1) บัญชีรายคน เพิ่มจากแท็บ "ผู้ดูแล" (เก็บใน Script Properties ชื่อ admin_u_... เป็นค่า hash ไม่ใช่รหัสผ่านจริง)
 *  2) รหัสหลัก ADMIN_PASSWORD ใน Script Properties ใช้ได้กับชื่อที่ไม่มีบัญชี เป็นทางสำรองเสมอ
 * ภายหลังเปลี่ยนเป็นล็อกอินผ่านระบบลาได้ โดยแก้เฉพาะ adminLogin_ และ session_
 */

var HISTORY_HEADERS = ['เวลา', 'เลขที่เอกสาร', 'การดำเนินการ', 'Rev เดิม', 'Rev ใหม่', 'วันที่มีผล',
  'ไฟล์ใหม่ (File ID)', 'ไฟล์เดิม (File ID)', 'ผู้ดำเนินการ', 'หมายเหตุ'];

var ACTION_LABEL = {
  review: 'ทบทวน ไม่แก้ไข', revise: 'แก้ไข (Rev ใหม่)', register: 'ขึ้นทะเบียน', 'new': 'เอกสารใหม่', error: 'ผิดปกติ'
};

function adminRoutes_() {
  var routes = {
    login: adminLogin_,
    logout: adminLogout_,
    adminData: adminData_,
    upload: adminUpload_,
    inboxPreview: adminInboxPreview_,
    inboxCommit: adminInboxCommit_,
    scan: adminScan_,
    cancel: adminCancel_,
    history: adminHistory_,
    addDoc: adminAddDoc_,
    register: adminRegister_,
    masterSave: adminMasterSave_,
    admins: adminUsers_,
    adminAdd: adminUserAdd_,
    adminUpdate: adminUserUpdate_,
    changePassword: adminChangePassword_
  };
  // บัญชีที่ใช้รหัสชั่วคราวอยู่ ทำได้แค่ตั้งรหัสใหม่กับออกจากระบบ
  ['login', 'logout', 'changePassword'].forEach(function (k) { routes[k].open = true; });
  Object.keys(routes).forEach(function (k) {
    var fn = routes[k];
    if (fn.open) return;
    routes[k] = function (p, user) {
      if (session_(p.token).must) throw new Error('MUST_CHANGE_PASSWORD');
      return fn(p, user);
    };
  });
  return routes;
}

/* ---------------- Auth ---------------- */

function adminLogin_(p) {
  var name = String(p.name || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  var pass = String(p.password || '');
  if (!name || !pass) throw new Error('MISSING_FIELDS');
  var cache = CacheService.getScriptCache();
  var failKey = 'fail_' + Utilities.base64EncodeWebSafe(name).slice(0, 60);
  var fails = +(cache.get(failKey) || 0);
  var allFails = +(cache.get('fail_all') || 0); // นับรวมทุกชื่อ กันการเปลี่ยนชื่อเพื่อเดารหัส
  if (fails >= 5 || allFails >= 20) throw new Error('TOO_MANY_ATTEMPTS');
  var acc = findAdminByName_(name);
  var ok;
  if (acc) {
    ok = safeEqual_(hashPassword_(pass, acc.salt), acc.hash);
  } else {
    var expected = PropertiesService.getScriptProperties().getProperty('ADMIN_PASSWORD');
    if (!expected) throw new Error('ADMIN_PASSWORD_NOT_SET');
    ok = safeEqual_(pass.trim(), String(expected).trim());
  }
  if (!ok) {
    cache.put(failKey, String(fails + 1), 600);
    cache.put('fail_all', String(allFails + 1), 600);
    log_(name, 'login_failed', '');
    throw new Error('BAD_LOGIN');
  }
  if (acc && !acc.on) { log_(acc.name, 'login_disabled', ''); throw new Error('ACCOUNT_DISABLED'); }
  cache.remove(failKey);
  var token = Utilities.getUuid() + Utilities.getUuid().replace(/-/g, '');
  var ses = acc ? { n: acc.name, id: acc.id, v: acc.ver } : { n: name, main: true };
  cache.put('tok_' + token, JSON.stringify(ses), 21600); // 6 ชั่วโมง
  log_(ses.n, 'login', acc ? 'บัญชีรายคน' : 'รหัสหลัก');
  return { token: token, name: ses.n, hours: 6, mustChange: !!(acc && acc.must) };
}

function adminLogout_(p, user) {
  CacheService.getScriptCache().remove('tok_' + p.token);
  log_(user, 'logout', '');
  return { done: true };
}

function requireAdmin_(token) { return session_(token).name; }

/** อ่าน session และตรวจกับบัญชีปัจจุบันทุกครั้ง ปิดบัญชีหรือรีเซ็ตรหัสจึงมีผลทันที */
function session_(token) {
  if (!token) throw new Error('UNAUTHORIZED');
  var raw = CacheService.getScriptCache().get('tok_' + token);
  if (!raw) throw new Error('UNAUTHORIZED');
  var t;
  try { t = JSON.parse(raw); } catch (e) { throw new Error('UNAUTHORIZED'); }
  if (t && t.main === true) return { name: t.n, main: true, manage: true, must: false, id: '' };
  var acc = t && t.id ? readAdmin_(t.id) : null;
  if (!acc || !acc.on || acc.ver !== t.v) throw new Error('UNAUTHORIZED');
  return { name: acc.name, main: false, manage: !!acc.manage, must: !!acc.must, id: acc.id };
}

/* ---------------- บัญชีผู้ดูแล ---------------- */

var ADMIN_KEY = 'admin_u_';

function readAdmin_(id) {
  if (!/^[a-f0-9]{12}$/.test(String(id || ''))) return null;
  var raw = PropertiesService.getScriptProperties().getProperty(ADMIN_KEY + id);
  return raw ? JSON.parse(raw) : null;
}

function saveAdmin_(a) { PropertiesService.getScriptProperties().setProperty(ADMIN_KEY + a.id, JSON.stringify(a)); }

function listAdmins_() {
  var all = PropertiesService.getScriptProperties().getProperties();
  return Object.keys(all).filter(function (k) { return k.indexOf(ADMIN_KEY) === 0; })
    .map(function (k) { return JSON.parse(all[k]); })
    .sort(function (a, b) { return a.name < b.name ? -1 : a.name > b.name ? 1 : 0; });
}

function nameKey_(n) { return String(n || '').normalize('NFC').replace(/\s+/g, ' ').trim().toLowerCase(); }

function findAdminByName_(name) {
  var k = nameKey_(name);
  return listAdmins_().filter(function (a) { return nameKey_(a.name) === k; })[0] || null;
}

function hashPassword_(pass, salt) {
  var h = String(salt) + '|' + String(pass);
  for (var i = 0; i < 300; i++) {
    h = Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, salt + '|' + h, Utilities.Charset.UTF_8));
  }
  return h;
}

/** ตั้งรหัสให้บัญชี (เพิ่ม ver เพื่อให้ session เดิมหลุดทั้งหมด) */
function setPassword_(a, pass, must) {
  a.salt = Utilities.getUuid();
  a.hash = hashPassword_(pass, a.salt);
  a.must = must;
  a.ver = (a.ver || 0) + 1;
}

/** รหัสชั่วคราว 10 ตัว ไม่มีตัวที่อ่านสับสน (0 O 1 l I) */
function tempPassword_() {
  var abc = 'abcdefghjkmnpqrstuvwxyz23456789';
  var out = '';
  while (out.length < 10) {
    var hex = Utilities.getUuid().replace(/-/g, '');
    // ข้ามไบต์ที่มีบิตคงที่ของ UUID (ตำแหน่ง 12-17) และไบต์ที่ทำให้สุ่มไม่เท่ากัน
    for (var i = 0; i < 32 && out.length < 10; i += 2) {
      if (i >= 12 && i < 18) continue;
      var n = parseInt(hex.substr(i, 2), 16);
      if (n < 248) out += abc[n % 31];
    }
  }
  return out;
}

function requireManager_(token) {
  var s = session_(token);
  if (!s.manage) throw new Error('FORBIDDEN');
  return s;
}

function withAdminLock_(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try { return fn(); } finally { lock.releaseLock(); }
}

function adminUsers_(p) {
  var s = session_(p.token);
  var out = { me: { id: s.id, name: s.name, main: s.main, manage: s.manage }, rows: [] };
  if (!s.manage) return out;
  out.rows = listAdmins_().map(function (a) {
    return { id: a.id, name: a.name, on: !!a.on, manage: !!a.manage, must: !!a.must, created: a.created, by: a.by };
  });
  return out;
}

function adminUserAdd_(p, user) {
  requireManager_(p.token);
  var name = String(p.name || '').normalize('NFC').replace(/\s+/g, ' ').trim();
  if (!name) throw new Error('MISSING_FIELDS');
  if (name.length < 2 || name.length > 60 || /^[=+\-@]/.test(name) || /[\u0000-\u001f\u200b-\u200f\ufeff]/.test(name)) throw new Error('BAD_NAME');
  return withAdminLock_(function () {
    if (findAdminByName_(name)) throw new Error('NAME_EXISTS');
    var temp = tempPassword_();
    var a = { id: Utilities.getUuid().replace(/-/g, '').slice(0, 12), name: name, on: true, manage: p.manage === true, created: nowText_(), by: user };
    setPassword_(a, temp, true);
    saveAdmin_(a);
    log_(user, 'admin_add', name + (a.manage ? ' (จัดการผู้ดูแลได้)' : ''));
    return { name: name, temp: temp };
  });
}

function adminUserUpdate_(p, user) {
  var s = requireManager_(p.token);
  return withAdminLock_(function () {
    var a = readAdmin_(p.id);
    if (!a) throw new Error('ADMIN_NOT_FOUND');
    if (a.id === s.id) throw new Error('SELF_CHANGE');
    var out = { name: a.name };
    if (p.op === 'reset') { out.temp = tempPassword_(); setPassword_(a, out.temp, true); }
    else if (p.op === 'on') a.on = true;
    else if (p.op === 'off') { a.on = false; a.ver++; }
    else if (p.op === 'grant') a.manage = true;
    else if (p.op === 'revoke') a.manage = false;
    else if (p.op === 'remove') PropertiesService.getScriptProperties().deleteProperty(ADMIN_KEY + a.id);
    else throw new Error('BAD_ACTION');
    if (p.op !== 'remove') saveAdmin_(a);
    log_(user, 'admin_' + p.op, a.name);
    return out;
  });
}

function adminChangePassword_(p, user) {
  var s = session_(p.token);
  if (s.main) throw new Error('MAIN_PASSWORD');
  var cur = String(p.current || ''), next = String(p.next || '');
  if (next.length < 8 || next.length > 100 || next !== next.trim()) throw new Error('WEAK_PASSWORD');
  var cache = CacheService.getScriptCache(), key = 'fail_cp_' + s.id, fails = +(cache.get(key) || 0);
  if (fails >= 5) throw new Error('TOO_MANY_ATTEMPTS');
  return withAdminLock_(function () {
    var a = readAdmin_(s.id);
    if (!a || !a.on) throw new Error('UNAUTHORIZED');
    if (!safeEqual_(hashPassword_(cur, a.salt), a.hash)) { cache.put(key, String(fails + 1), 600); throw new Error('BAD_CURRENT'); }
    if (cur === next) throw new Error('SAME_PASSWORD');
    if (nameKey_(next) === nameKey_(a.name)) throw new Error('WEAK_PASSWORD');
    setPassword_(a, next, false);
    saveAdmin_(a);
    cache.remove(key);
    cache.put('tok_' + p.token, JSON.stringify({ n: a.name, id: a.id, v: a.ver }), 21600);
    log_(user, 'admin_password_changed', '');
    return { done: true };
  });
}

function safeEqual_(a, b) {
  var ha = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(a), Utilities.Charset.UTF_8);
  var hb = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, String(b), Utilities.Charset.UTF_8);
  var diff = 0;
  for (var i = 0; i < ha.length; i++) diff |= ha[i] ^ hb[i];
  return diff === 0;
}

/* ---------------- ตั้งค่าบัญชีแม่บท (PDF) ที่หน้าผู้ใช้เห็น ---------------- */

function adminMasterSave_(p, user) {
  var form = {}, color = {};
  Object.keys(p.form || {}).forEach(function (t) {
    if (!/^(QM|QP|WI|SD|CF|FM)$/.test(t)) return;
    var no = String(p.form[t][0] || '').trim(), date = String(p.form[t][1] || '').trim();
    if (!no || no.length > 30) throw new Error('MISSING_FIELDS');
    if (!/^\d{2}\/\d{2}\/25\d{2}$/.test(date)) throw new Error('BAD_DATE');
    form[t] = [no, date];
  });
  // เก็บสีเฉพาะเอกสารรอบปัจจุบัน ค่าของรอบเก่าจึงไม่สะสม
  var live = {};
  readMaster_().rows.forEach(function (r) { if (r[COL.STATUS] !== STATUS.CANCELLED) live[r[COL.CODE] + '|' + r[COL.START]] = true; });
  Object.keys(p.color || {}).forEach(function (k) {
    if (live[k] && /^(new|revised|normal)$/.test(p.color[k])) color[k] = p.color[k];
  });
  var out = { form: form, color: color, wm: p.wm !== false, red: p.red !== false, by: user, at: nowText_() };
  PropertiesService.getScriptProperties().setProperty('MASTER_PDF', JSON.stringify(out));
  clearPublicCache_();
  log_(user, 'master_pdf_settings', { form: form, colors: Object.keys(color).length });
  return out;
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
    prefix: cfg.DOC_PREFIX || 'CL-05',
    inboxCount: inboxCount,
    folders: {
      inbox: cfg.INBOX_FOLDER_ID || '', current: cfg.CURRENT_FOLDER_ID || '',
      obsolete: cfg.OBSOLETE_FOLDER_ID || '', source: cfg.SOURCE_FOLDER_ID || ''
    },
    sheetUrl: ss_().getUrl(),
    ml: masterSettings_(),
    mlReady: true,
    docs: m.rows.map(function (r) {
      return {
        t: r[COL.TYPE], code: r[COL.CODE], base: r[COL.BASE], rev: r[COL.REV], name: r[COL.NAME],
        ref: r[COL.REF], start: r[COL.START], due: r[COL.DUE], st: r[COL.STATUS], cancel: r[COL.CANCEL],
        hist: r[COL.HIST], note: r[COL.NOTE], check: r[COL.CHECK], file: r[COL.FILE], changed: r[COL.CHANGED],
        author: r[COL.AUTHOR], reviewer: r[COL.REVIEWER], approver: r[COL.APPROVER], row: r._row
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

/** แถวในทะเบียนต่อรหัสเอกสาร (ไม่รวม Rev) ใช้ร่วมกันทั้งตอนตรวจและตอนบันทึก */
function rowsByBase_(m) {
  var out = {};
  m.rows.forEach(function (r) { (out[r[COL.BASE]] = out[r[COL.BASE]] || []).push(r); });
  return out;
}

/** เลือกแถวที่ยังไม่ยกเลิก; ถ้ามีมากกว่า 1 แถวคืน {dup:true} */
function pickRow_(rows) {
  if (!rows || !rows.length) return { row: null };
  var live = rows.filter(function (r) { return r[COL.STATUS] !== STATUS.CANCELLED; });
  if (live.length > 1) return { row: live[0], dup: true };
  return { row: live[0] || rows[rows.length - 1] };
}

/** วิเคราะห์ไฟล์ใน Inbox เทียบกับทะเบียน */
function analyzeInbox_(m) {
  var folder = DriveApp.getFolderById(requireFolderId_('INBOX_FOLDER_ID'));
  var files = [];
  var it = folder.getFiles();
  while (it.hasNext()) files.push(it.next());
  var byBase = rowsByBase_(m);
  var seen = {};
  var items = files.map(function (f) {
    var name = f.getName();
    var it = { fileId: f.getId(), fileName: name, size: f.getSize(), action: 'error', error: '' };
    if (!/\.pdf$/i.test(name.trim()) && f.getMimeType() !== 'application/pdf') { it.error = 'ไม่ใช่ไฟล์ PDF'; return it; }
    var pf = parseFileName_(name);
    if (!pf) { it.error = 'ชื่อไฟล์ไม่ขึ้นต้นด้วย รหัส-Rev เช่น FM-CL-05-001-02'; return it; }
    it.base = pf.base; it.rev = pf.rev; it.code = pf.code; it.t = pf.base.slice(0, 2); it.name = pf.rest;
    seen[it.base] = (seen[it.base] || 0) + 1;
    var pick = pickRow_(byBase[it.base]);
    var row = pick.row;
    if (!row) {
      if (TYPES.indexOf(it.t) < 0) { it.error = 'ไม่รู้จักประเภทเอกสาร ' + it.t; return it; }
      if (!it.name) { it.error = 'ชื่อไฟล์ไม่มีชื่อเอกสารต่อท้ายรหัส'; return it; }
      it.action = 'new';
      return it;
    }
    it.name = row[COL.NAME];
    it.curRev = row[COL.REV];
    it.curStatus = row[COL.STATUS];
    if (pick.dup) { it.error = 'ทะเบียนมีรหัสนี้มากกว่า 1 แถว แก้ในชีตก่อน'; return it; }
    if (row[COL.STATUS] === STATUS.CANCELLED) { it.error = 'เอกสารนี้ยกเลิกแล้วในทะเบียน'; return it; }
    if (row[COL.STATUS] === STATUS.CANCELLING) { it.error = 'เอกสารนี้อยู่ระหว่างรอยกเลิก (' + row[COL.CANCEL] + ') แก้สถานะในชีตก่อนถ้าจะใช้ต่อ'; return it; }
    if (row[COL.FILE] && row[COL.FILE] === it.fileId) { it.error = 'ไฟล์นี้เป็นฉบับปัจจุบันอยู่แล้ว'; return it; }
    var cur = parseInt(row[COL.REV], 10), n = parseInt(it.rev, 10);
    if (isNaN(cur)) { it.action = 'register'; return it; } // ทะเบียนยังไม่มี Rev
    if (n === cur) {
      it.action = row[COL.STATUS] === STATUS.PENDING ? 'register' : 'review';
      var last = parseBE_(row[COL.START]);
      if (it.action === 'review' && last && (new Date() - last) < 60 * 86400000 && (new Date() - last) > -60 * 86400000)
        it.warn = 'เอกสารนี้เพิ่งเริ่มใช้เมื่อ ' + row[COL.START] + ' ตรวจว่าไม่ได้อัปโหลดซ้ำ';
    }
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
 * ทำได้ไม่เกินราว 4.5 นาทีต่อครั้ง ที่เหลือคืนเป็น remaining ให้กดยืนยันอีกครั้ง (ไฟล์ยังอยู่ใน Inbox)
 */
function adminInboxCommit_(p, user) {
  var t0 = Date.now();
  var mainStart = normBE_(p.start);
  if (!mainStart) throw new Error('BAD_DATE');
  var starts = {};
  Object.keys(p.starts || {}).forEach(function (k) {
    if (!p.starts[k]) return;
    var v = normBE_(p.starts[k]);
    if (!v) throw new Error('BAD_DATE');
    starts[k] = v;
  });
  var chosen = {};
  (p.fileIds || []).forEach(function (id) { chosen[id] = true; });
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try {
    var m = readMaster_();
    var all = analyzeInbox_(m).filter(function (it) { return chosen[it.fileId]; });
    var byBase = rowsByBase_(m);
    var done = [], failed = [], remaining = 0;
    all.forEach(function (it) {
      if (it.action === 'error') { failed.push({ code: it.code || it.fileName, error: it.error }); return; }
      if (Date.now() - t0 > 270000) { remaining++; return; }
      var warn = [];
      try {
        var start = starts[it.fileId] || mainStart;
        var due = dueFrom_(start);
        var file = DriveApp.getFileById(it.fileId);
        if (it.action === 'new') {
          file.moveTo(currentFolder_(it.t));
          appendMasterRow_(m, mapFields_({
            TYPE: it.t, CODE: it.code, BASE: it.base, REV: it.rev, NAME: it.name, START: start, DUE: due,
            STATUS: STATUS.ACTIVE, FILE: it.fileId, HIST: 'เริ่มใช้เอกสารครั้งแรก (' + start + ')', CHANGED: start
          }));
          safeHistory_([nowText_(), it.code, ACTION_LABEL['new'], '', it.rev, start, it.fileId, '', user, it.fileName], warn);
        } else {
          var row = pickRow_(byBase[it.base]).row;
          var oldFile = row[COL.FILE];
          var oldRev = row[COL.REV];
          file.moveTo(currentFolder_(it.t));
          if (oldFile && !moveToObsolete_(oldFile, start)) warn.push('ย้ายไฟล์เดิมไป Obsolete ไม่สำเร็จ (ไฟล์ ' + oldFile + ')');
          var hist = it.action === 'review' ? 'ทบทวนแล้ว ไม่มีการแก้ไข (' + start + ')'
            : it.action === 'revise' ? 'แก้ไข Rev ' + oldRev + ' เป็น ' + it.rev + ' (' + start + ')'
              : 'ขึ้นทะเบียน (' + start + ')';
          var oldHist = row[COL.HIST];
          var f = { CODE: it.code, REV: it.rev, START: start, DUE: due, STATUS: STATUS.ACTIVE, FILE: it.fileId, CANCEL: '',
            HIST: (hist + (oldHist ? ' / ' + oldHist : '')).slice(0, 500) };
          if (it.action === 'revise' || it.action === 'register') f.CHANGED = start;
          writeRow_(m, row._row, mapFields_(f));
          safeHistory_([nowText_(), it.code, ACTION_LABEL[it.action], oldRev, it.rev, start, it.fileId, oldFile, user,
            it.fileName + (warn.length ? ' | ' + warn.join(' | ') : '')], warn);
        }
        done.push({ code: it.code, action: it.action, warn: warn });
      } catch (err) {
        failed.push({ code: it.code || it.fileName, error: String(err.message || err) });
      }
    });
    clearPublicCache_();
    log_(user, 'inbox_commit', { done: done.length, failed: failed.length, remaining: remaining, start: mainStart });
    return { done: done, failed: failed, remaining: remaining };
  } finally {
    lock.releaseLock();
  }
}

function safeHistory_(row, warn) {
  try { addHistory_(row); } catch (e) { warn.push('บันทึก History ไม่สำเร็จ: ' + (e.message || e)); }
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

var FOLDER_MEMO_ = {};
function currentFolder_(type) {
  if (FOLDER_MEMO_[type]) return FOLDER_MEMO_[type];
  var root = DriveApp.getFolderById(requireFolderId_('CURRENT_FOLDER_ID'));
  return (FOLDER_MEMO_[type] = childFolder_(root, type || 'อื่นๆ'));
}

function moveToObsolete_(fileId, startText) {
  try {
    var d = parseBE_(startText) || new Date();
    var root = DriveApp.getFolderById(requireFolderId_('OBSOLETE_FOLDER_ID'));
    DriveApp.getFileById(fileId).moveTo(childFolder_(root, String(d.getFullYear() + 543)));
    return true;
  } catch (e) {
    console.error('moveToObsolete_', fileId, e);
    return false;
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
      var pf = parseFileName_(f.getName());
      if (!pf) continue;
      var code = pf.code;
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
  var date = normBE_(p.date);
  var reason = String(p.reason || '').trim().slice(0, 300);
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
    var effective = d <= today || row[COL.STATUS] === STATUS.PENDING; // เอกสารที่ยังไม่ขึ้นทะเบียน ยกเลิกทันที
    var f = { STATUS: effective ? STATUS.CANCELLED : STATUS.CANCELLING, CANCEL: date, HIST: ('ยกเลิกเอกสาร ' + date + (row[COL.HIST] ? ' / ' + row[COL.HIST] : '')).slice(0, 500) };
    if (reason) f.NOTE = (reason + (row[COL.NOTE] ? ' / ' + row[COL.NOTE] : '')).slice(0, 500);
    writeRow_(m, row._row, mapFields_(f));
    var moved = !(effective && row[COL.FILE]) || moveToObsolete_(row[COL.FILE], date);
    addHistory_([nowText_(), row[COL.CODE], effective ? 'ยกเลิก' : 'แจ้งยกเลิก (รอถึงวันที่)', row[COL.REV], '', date, '', row[COL.FILE], user, reason]);
    clearPublicCache_();
    log_(user, 'cancel', { code: row[COL.CODE], date: date });
    return { code: row[COL.CODE], status: f.STATUS, warn: moved ? '' : 'ย้ายไฟล์ไป Obsolete ไม่สำเร็จ' };
  } finally {
    lock.releaseLock();
  }
}

/* ---------------- เพิ่มเอกสารใหม่ ---------------- */

/** โฟลเดอร์เก็บไฟล์ของเอกสาร "รอขึ้นทะเบียน" (สร้างให้เองครั้งแรก) */
function pendingFolder_() {
  var cfg = config_();
  if (cfg.PENDING_FOLDER_ID) { try { return DriveApp.getFolderById(cfg.PENDING_FOLDER_ID); } catch (e) { /* สร้างใหม่ */ } }
  var dc = DriveApp.getFolderById(requireFolderId_('DC_FOLDER_ID'));
  var f = childFolder_(dc, 'Pending');
  setConfig_('PENDING_FOLDER_ID', f.getId(), 'Pending: PDF ของเอกสารรอขึ้นทะเบียน (ผู้ใช้ยังไม่เห็น)');
  return f;
}

function cleanName_(s) { return String(s || '').replace(/[\\\/:*?"<>|\r\n\t]+/g, ' ').replace(/\s+/g, ' ').trim(); }

function decodeUpload_(f, exts) {
  if (!f || !f.b64) return null;
  var name = String(f.fileName || '');
  var ext = (/\.([A-Za-z0-9]{2,5})$/.exec(name) || [])[1];
  ext = ext ? ext.toLowerCase() : '';
  if (exts.indexOf(ext) < 0) throw new Error(exts[0] === 'pdf' ? 'PDF_ONLY' : 'WORD_ONLY');
  var bytes = Utilities.base64Decode(String(f.b64));
  if (!bytes.length) throw new Error('EMPTY_FILE');
  if (bytes.length > 20 * 1024 * 1024) throw new Error('FILE_TOO_LARGE');
  return { bytes: bytes, ext: ext };
}

/**
 * p: t, no (3 หลัก), rev (2 หลัก), name, ref, author, reviewer, approver, start, status ('ใช้งาน'|'รอขึ้นทะเบียน'),
 *    pdf {fileName,b64} (จำเป็นเมื่อใช้งาน), word {fileName,b64} (ไม่บังคับ)
 */
function adminAddDoc_(p, user) {
  var t = String(p.t || '').toUpperCase();
  var no = String(p.no || '').trim();
  var rev = String(p.rev || '00').trim();
  if (TYPES.indexOf(t) < 0 || !/^\d{3}$/.test(no) || !/^\d{2}$/.test(rev)) throw new Error('BAD_CODE');
  var prefix = String(config_().DOC_PREFIX || 'CL-05');
  var base = t + '-' + prefix + '-' + no, code = base + '-' + rev;
  var name = cleanName_(p.name).slice(0, 200);
  var author = cleanName_(p.author).slice(0, 100), reviewer = cleanName_(p.reviewer).slice(0, 100), approver = cleanName_(p.approver).slice(0, 100);
  if (!name || !author || !reviewer || !approver) throw new Error('MISSING_FIELDS');
  var start = normBE_(p.start);
  if (!start) throw new Error('BAD_DATE');
  var status = p.status === STATUS.PENDING ? STATUS.PENDING : STATUS.ACTIVE;
  var pdf = decodeUpload_(p.pdf, ['pdf']);
  var word = decodeUpload_(p.word, ['docx', 'doc']);
  if (status === STATUS.ACTIVE && !pdf) throw new Error('PDF_REQUIRED');
  var ref = cleanName_(p.ref).slice(0, 300);
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try {
    var m = readMaster_();
    if (m.rows.some(function (r) { return r[COL.BASE] === base; })) throw new Error('CODE_EXISTS');
    var fileName = code + ' ' + name;
    var fileId = '';
    if (pdf) {
      var folder = status === STATUS.ACTIVE ? currentFolder_(t) : pendingFolder_();
      fileId = folder.createFile(Utilities.newBlob(pdf.bytes, 'application/pdf', fileName + '.pdf')).getId();
    }
    var wordId = '';
    if (word) {
      try {
        wordId = DriveApp.getFolderById(requireFolderId_('SOURCE_FOLDER_ID'))
          .createFile(Utilities.newBlob(word.bytes, word.ext === 'doc' ? 'application/msword'
            : 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', fileName + '.' + word.ext)).getId();
      } catch (e) { wordId = ''; }
    }
    var hist = status === STATUS.ACTIVE ? 'เริ่มใช้เอกสารครั้งแรก (' + start + ')' : 'จองเลขที่ รอขึ้นทะเบียน (' + todayBE_() + ')';
    var f = { TYPE: t, CODE: code, BASE: base, REV: rev, NAME: name, REF: ref, START: start, DUE: dueFrom_(start),
      STATUS: status, FILE: fileId, HIST: hist, AUTHOR: author, REVIEWER: reviewer, APPROVER: approver };
    if (status === STATUS.ACTIVE) f.CHANGED = start;
    appendMasterRow_(m, mapFields_(f));
    var warn = [];
    if (word && !wordId) warn.push('บันทึกไฟล์ Word ไม่สำเร็จ');
    safeHistory_([nowText_(), code, status === STATUS.ACTIVE ? 'เพิ่มเอกสารใหม่' : 'จองเลขที่ (รอขึ้นทะเบียน)', '', rev, start, fileId, '', user,
      wordId ? 'Word: ' + wordId : ''], warn);
    clearPublicCache_();
    log_(user, 'add_doc', { code: code, status: status });
    return { code: code, status: status, fileId: fileId, warn: warn };
  } finally {
    lock.releaseLock();
  }
}

/** ขึ้นทะเบียนเอกสารที่รออยู่และมีไฟล์แล้ว: ย้ายไฟล์จาก Pending ไป Current และเปลี่ยนเป็นใช้งาน */
function adminRegister_(p, user) {
  var key = String(p.code || '').trim().toUpperCase();
  var start = normBE_(p.start);
  if (!key) throw new Error('MISSING_FIELDS');
  if (!start) throw new Error('BAD_DATE');
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(30000)) throw new Error('BUSY');
  try {
    var m = readMaster_();
    var row = null;
    m.rows.forEach(function (r) { if ((r[COL.BASE] === key || r[COL.CODE] === key) && r[COL.STATUS] === STATUS.PENDING) row = r; });
    if (!row) throw new Error('NOT_FOUND');
    if (!row[COL.FILE]) throw new Error('NO_FILE');
    DriveApp.getFileById(row[COL.FILE]).moveTo(currentFolder_(row[COL.TYPE]));
    writeRow_(m, row._row, mapFields_({ STATUS: STATUS.ACTIVE, START: start, DUE: dueFrom_(start), CHANGED: start,
      HIST: ('ขึ้นทะเบียน (' + start + ')' + (row[COL.HIST] ? ' / ' + row[COL.HIST] : '')).slice(0, 500) }));
    var warn = [];
    safeHistory_([nowText_(), row[COL.CODE], ACTION_LABEL.register, row[COL.REV], row[COL.REV], start, row[COL.FILE], '', user, ''], warn);
    clearPublicCache_();
    log_(user, 'register', { code: row[COL.CODE] });
    return { code: row[COL.CODE], warn: warn };
  } finally {
    lock.releaseLock();
  }
}
