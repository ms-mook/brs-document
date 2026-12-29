/* ตัวช่วยที่ใช้ร่วมกันทุกหน้า */
(function () {
  var C = window.DC_CONFIG || {};
  var LV = {
    QM: ['คู่มือคุณภาพ', '#6d4c9f'], QP: ['ระเบียบปฏิบัติ', '#3d5a80'],
    WI: ['วิธีปฏิบัติงาน', '#c8102e'], SD: ['เอกสารสนับสนุน', '#2a9d8f'],
    CF: ['ป้ายและคำแนะนำ', '#d4a017'], FM: ['แบบฟอร์ม', '#5b8def']
  };
  var ERR = {
    NOT_FOUND: 'ไม่พบเอกสารนี้ หรือเอกสารถูกยกเลิกแล้ว', NO_FILE: 'เอกสารนี้ยังไม่ได้เชื่อมไฟล์ PDF',
    UNAUTHORIZED: 'หมดเวลาการเข้าสู่ระบบ กรุณาเข้าสู่ระบบใหม่', BAD_LOGIN: 'ชื่อหรือรหัสผ่านไม่ถูกต้อง',
    TOO_MANY_ATTEMPTS: 'ใส่รหัสผิดหลายครั้ง กรุณารอ 10 นาที', ADMIN_PASSWORD_NOT_SET: 'ยังไม่ได้ตั้งรหัสผ่าน Admin ใน Apps Script',
    MISSING_FIELDS: 'กรอกข้อมูลไม่ครบ', BAD_DATE: 'รูปแบบวันที่ไม่ถูกต้อง ใช้ วว/ดด/ปปปป (พ.ศ.)',
    BUSY: 'ระบบกำลังบันทึกรายการอื่น ลองใหม่อีกครั้ง', PDF_ONLY: 'รับเฉพาะไฟล์ PDF', FILE_TOO_LARGE: 'ไฟล์ใหญ่เกิน 20 MB',
    FOLDERS_NOT_SET: 'ยังไม่ได้รัน setup() ใน Apps Script', NETWORK: 'เชื่อมต่อระบบไม่ได้ ตรวจสอบอินเทอร์เน็ตแล้วลองใหม่',
    NO_API: 'ยังไม่ได้ใส่ API_URL ใน config.js', CODE_EXISTS: 'เลขที่เอกสารนี้มีในทะเบียนแล้ว (รวมฉบับที่ยกเลิก) เลือกเลขอื่น',
    PDF_REQUIRED: 'สถานะ "ใช้งานทันที" ต้องแนบไฟล์ PDF', BAD_CODE: 'เลขที่หรือ Rev ไม่ถูกรูปแบบ (เลขที่ 3 หลัก, Rev 2 หลัก)',
    WORD_ONLY: 'ไฟล์ต้นฉบับต้องเป็น .docx หรือ .doc', EMPTY_FILE: 'ไฟล์ว่างเปล่า', SERVER_ERROR: 'ระบบขัดข้อง ลองใหม่อีกครั้ง',
    ACCOUNT_DISABLED: 'บัญชีนี้ถูกปิดใช้งาน ติดต่อผู้คุมเอกสาร', MUST_CHANGE_PASSWORD: 'ต้องตั้งรหัสผ่านใหม่ก่อนใช้งาน',
    FORBIDDEN: 'บัญชีนี้ไม่มีสิทธิ์จัดการผู้ดูแล', BAD_NAME: 'ชื่อต้องยาว 2-60 ตัวอักษร และไม่ขึ้นต้นด้วย = + - @',
    NAME_EXISTS: 'มีผู้ดูแลชื่อนี้แล้ว', ADMIN_NOT_FOUND: 'ไม่พบผู้ดูแลคนนี้ อาจถูกลบไปแล้ว', SELF_CHANGE: 'แก้บัญชีของตัวเองจากรายการนี้ไม่ได้',
    WEAK_PASSWORD: 'รหัสผ่านต้องยาวอย่างน้อย 8 ตัว ไม่เว้นวรรคหัวท้าย และไม่ซ้ำกับชื่อ', BAD_CURRENT: 'รหัสผ่านปัจจุบันไม่ถูกต้อง',
    SAME_PASSWORD: 'รหัสใหม่ต้องไม่ซ้ำกับรหัสเดิม', MAIN_PASSWORD: 'รหัสหลักเปลี่ยนได้ใน Script Properties เท่านั้น'
  };
  function esc(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function errText(code, detail) { return ERR[code] || ('เกิดข้อผิดพลาด (' + code + (detail ? ': ' + detail : '') + ')'); }
  async function api(action, params, post) {
    if (!C.API_URL) throw Object.assign(new Error('NO_API'), { code: 'NO_API' });
    var res;
    try {
      if (post) {
        res = await fetch(C.API_URL, { method: 'POST', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
          body: JSON.stringify(Object.assign({ action: action }, params || {})), redirect: 'follow' });
      } else {
        var qs = new URLSearchParams(Object.assign({ action: action }, params || {}));
        res = await fetch(C.API_URL + (C.API_URL.indexOf('?') < 0 ? '?' : '&') + qs.toString(), { redirect: 'follow' });
      }
    } catch (e) { throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' }); }
    var j;
    try { j = await res.json(); } catch (e) { throw Object.assign(new Error('NETWORK'), { code: 'NETWORK' }); }
    if (!j.ok) throw Object.assign(new Error(j.error), { code: j.error, detail: j.detail });
    return j.data;
  }
  function parseBE(s) {
    var m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(String(s || '').trim());
    if (!m) return null;
    var y = +m[3];
    if (y < 2540 || y > 2700) return null;
    var d = new Date(y - 543, +m[2] - 1, +m[1]);
    return d.getMonth() === +m[2] - 1 ? d : null;
  }
  function fmtBE(d) {
    var p = function (n) { return (n < 10 ? '0' : '') + n; };
    return p(d.getDate()) + '/' + p(d.getMonth() + 1) + '/' + (d.getFullYear() + 543);
  }
  function today() { var d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
  function daysFromToday(s) { var d = parseBE(s); return d ? Math.round((d - today()) / 86400000) : null; }
  function norm(s) { return String(s || '').toLowerCase().replace(/[\s\-\u2013]+/g, ''); }
  window.DC = { C: C, LV: LV, esc: esc, api: api, errText: errText, parseBE: parseBE, fmtBE: fmtBE, today: today, daysFromToday: daysFromToday, norm: norm };
})();
