/* บัญชีแม่บทรายชื่อเอกสารคุณภาพ: สร้างหน้า A4 แนวนอนตามฟอร์ม FM-CL-00-008 / FM-CL-00-007 แล้วพิมพ์เป็น PDF
   กติกาสี: แก้ไข (Rev ใหม่) = เลข Rev 2 ตัวท้ายสีแดง, เพิ่มใหม่ = แดงทั้งแถว */
(function () {
  var esc = DC.esc, parseBE = DC.parseBE;
  var MS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.'];
  var ML = ['มกราคม', 'กุมภาพันธ์', 'มีนาคม', 'เมษายน', 'พฤษภาคม', 'มิถุนายน', 'กรกฎาคม', 'สิงหาคม', 'กันยายน', 'ตุลาคม', 'พฤศจิกายน', 'ธันวาคม'];
  var LEVEL = { QM: 'คู่มือคุณภาพ', QP: 'ระเบียบปฏิบัติ', WI: 'วิธีปฏิบัติงาน', SD: 'เอกสารสนับสนุน', CF: 'เอกสารสนับสนุน', FM: 'เอกสารสนับสนุน' };
  // ค่าเริ่มต้นจากไฟล์ตัวอย่างของหน่วย แก้ได้บนหน้าเว็บ
  var FORM = { WI: ['FM-CL-00-007-03', '30/01/2567'], other: ['FM-CL-00-008-03', '31/10/2568'] };
  var STD = { 'new': 'เริ่มใช้เอกสารครั้งแรก', revised: 'มีการแก้ไข', normal: 'ทบทวนแล้ว ไม่มีการแก้ไข' };
  var CODE = /[A-Z]{2}-[A-Z]{2}-\d{2}-\d{3}(?:-\d{2})?/g;

  function peopleForm(t) { return t === 'WI' || t === 'QP' || t === 'QM'; }
  function form(t) { return FORM[t] || (peopleForm(t) ? FORM.WI : FORM.other); }
  function shortDate(s) { var d = parseBE(s); return d ? d.getDate() + '-' + MS[d.getMonth()] + '-' + String(d.getFullYear() + 543).slice(-2) : (s || ''); }
  function longDate(s) { var d = parseBE(s); return d ? d.getDate() + ' ' + ML[d.getMonth()] + ' ' + (d.getFullYear() + 543) : (s || ''); }
  /** ข้อความประวัติของรอบล่าสุด (ระบบเก็บรอบใหม่ไว้หน้า คั่นด้วย " / ") */
  function latest(d) { return String(d.hist || '').split(' / ')[0].trim(); }

  /** 'new' | 'revised' | 'normal' */
  function classify(d) {
    var h = latest(d), rev = parseInt(d.rev, 10) || 0;
    if (rev > 0 && d.changed && d.changed === d.start) return 'revised';
    if (/ไม่มีการแก้ไข/.test(h)) return 'normal';
    var round = /เพิ่มใหม่รอบ\s*([ก-๙.]+)\s*(\d{2})/.exec(h);
    if (round) {
      var s = parseBE(d.start);
      if (!s || MS[s.getMonth()] !== round[1] || String(s.getFullYear() + 543).slice(-2) !== round[2]) return 'normal';
      return rev > 0 ? 'revised' : 'new';
    }
    if (/เริ่มใช้เอกสารครั้งแรก|เอกสารใหม่|เพิ่มใหม่|^ขึ้นทะเบียน/.test(h)) return rev > 0 ? 'revised' : 'new';
    if (/แก้ไข|เปลี่ยนชื่อ|เพิ่มเนื้อหา/.test(h)) return 'revised';
    if (rev > 0) return 'revised';                    // ไม่ได้บันทึกประวัติ แต่ Rev มากกว่า 00
    return peopleForm(d.t) ? 'normal' : 'new';        // ฟอร์ม WI ไม่มีช่องประวัติ จึงไม่ถือว่าใหม่
  }
  function histText(d, cls, manual) {
    var h = latest(d).replace(/\s*\(\d{1,2}\/\d{1,2}\/\d{4}\)\s*$/, '');
    if (/^แก้ไข Rev/.test(h)) return STD.revised;
    if (/^ขึ้นทะเบียน/.test(h)) return STD['new'];
    if (manual) { var auto = classify(d); if (!h || auto !== cls) return STD[cls]; }
    return h;
  }
  function codeHtml(code, cls) {
    if (cls === 'new') return '<span class="r">' + esc(code) + '</span>';
    var m = /^(.*-)(\d{2})$/.exec(code);
    return cls === 'revised' && m ? esc(m[1]) + '<span class="r">' + m[2] + '</span>' : esc(code);
  }

  /** เลือกและเรียงเอกสารของระดับหนึ่ง พร้อมจัดประเภท; ov = {รหัส|วันเริ่มใช้: ประเภทที่ผู้ใช้เลือกเอง} */
  function rowsFor(docs, t, o) {
    var st = o.pending ? ['ใช้งาน', 'รอยกเลิก', 'รอขึ้นทะเบียน'] : ['ใช้งาน', 'รอยกเลิก'];
    return docs.filter(function (d) { return d.t === t && st.indexOf(d.st) >= 0; })
      .sort(function (a, b) { return a.base.localeCompare(b.base); })
      .map(function (d) {
        var m = (o.ov || {})[d.code + '|' + d.start], auto = classify(d), cls = m || auto;
        return { d: d, auto: auto, cls: cls, manual: !!m, hist: histText(d, cls, !!m) };
      });
  }
  /** จุดที่ควรตรวจก่อนส่งออก */
  function warnings(docs, rows) {
    var by = {}; docs.forEach(function (d) { if (d.st !== 'ยกเลิก') by[d.base] = d; });
    var out = [];
    rows.forEach(function (r) {
      var d = r.d;
      if (!peopleForm(d.t) && !latest(d) && !r.manual) out.push([d.code, 'ช่องประวัติว่าง ระบบเดาว่าเป็น "' + LABEL[r.cls] + '"']);
      if (/ยังไม่ขึ้นทะเบียน/.test(latest(d))) out.push([d.code, 'ช่องประวัติยังเขียนว่า "ยังไม่ขึ้นทะเบียน"']);
      if (peopleForm(d.t)) { if (!d.author || !d.reviewer || !d.approver) out.push([d.code, 'ผู้จัดทำ/ผู้ทบทวน/ผู้อนุมัติไม่ครบ']); return; }
      (String(d.ref || '').match(CODE) || []).filter(function (c, i, a) { return a.indexOf(c) === i; }).forEach(function (c) {
        var x = by[c.slice(0, 12)];
        if (x && c.length > 12 && x.code !== c) out.push([d.code, 'อ้างอิง ' + c + ' แต่ฉบับปัจจุบันคือ ' + x.code]);
      });
    });
    return out;
  }
  var LABEL = { normal: 'ปกติ (ดำ)', revised: 'แก้ไข (Rev แดง)', 'new': 'เพิ่มใหม่ (แดงทั้งแถว)' };

  /** ชื่อคนตัดบรรทัดได้เฉพาะที่ช่องว่าง */
  function person(n) { return String(n || '').split(/\s+/).filter(Boolean).map(function (w) { return '<span class="nb">' + esc(w) + '</span>'; }).join(' '); }

  function headHtml(t) {
    var c = peopleForm(t)
      ? [['ลำดับ', 4], ['ชื่อเอกสาร', 30.4], ['เลขที่เอกสาร', 9.2], ['วันที่เริ่มใช้', 6.6], ['วันที่ทบทวน', 7], ['ผู้จัดทำ', 12.6], ['ผู้ทบทวน', 12.1], ['ผู้อนุมัติ', 12.1], ['หมายเหตุ', 6]]
      : [['ลำดับ', 4.3], ['ชื่อเอกสาร', 38.7], ['เลขที่เอกสาร', 10.2], ['อ้างอิงจาก QP/WI', 10.2], ['วันที่เริ่มใช้', 6.8], ['วันที่ทบทวน', 7.2], ['ประวัติการแก้ไข/ทบทวน', 14], ['หมายเหตุ', 8.6]];
    return '<colgroup>' + c.map(function (x) { return '<col style="width:' + x[1] + '%">'; }).join('') + '</colgroup><thead><tr>' +
      c.map(function (x) { return '<th>' + x[0] + '</th>'; }).join('') + '</tr></thead>';
  }
  function rowHtml(r, i, clsOf, o) {
    var d = r.d, dt = o.redDates ? ' class="c r"' : ' class="c"';
    var note = d.st === 'รอยกเลิก' ? 'รอยกเลิก ' + shortDate(d.cancel) : d.st === 'รอขึ้นทะเบียน' ? 'รอขึ้นทะเบียน' : '';
    note = [d.note, note].filter(function (x, k, a) { return x && a.indexOf(x) === k; }).join(' / ');
    var s = '<td class="c">' + (i + 1) + '</td><td>' + esc(d.name) + '</td><td class="c nw">' + codeHtml(d.code, r.cls) + '</td>';
    if (peopleForm(d.t)) s += '<td' + dt + '>' + esc(shortDate(d.start)) + '</td><td' + dt + '>' + esc(shortDate(d.due)) + '</td><td class="pp">' + person(d.author) + '</td><td class="pp">' + person(d.reviewer) + '</td><td class="pp">' + person(d.approver) + '</td>';
    else {
      var codes = (String(d.ref || '').match(CODE) || []).filter(function (c, k, a) { return a.indexOf(c) === k; });
      s += '<td class="c nw">' + (codes.length ? codes.map(function (c) { return codeHtml(c, clsOf(c)); }).join('<br>') : esc(d.ref)) + '</td><td' + dt + '>' + esc(shortDate(d.start)) + '</td><td' + dt + '>' + esc(shortDate(d.due)) + '</td><td' + (r.cls === 'revised' ? ' class="r"' : '') + '>' + esc(r.hist) + '</td>';
    }
    return '<tr class="' + (r.cls === 'new' ? 'new' : '') + '">' + s + '<td>' + esc(note) + '</td></tr>';
  }
  function pageEl(t, o) {
    var p = document.createElement('div'); p.className = 'ml-page' + (peopleForm(t) ? ' wide' : '');
    p.innerHTML = (o.watermark ? '<div class="ml-wm">เอกสารสำเนา</div>' : '') +
      '<div class="ml-head"><div class="lg"><img src="/logo-md.png" alt="ตราคณะแพทยศาสตร์"></div><div class="h1"><div>งานห้องปฏิบัติการเวชศาสตร์ชันสูตร</div><div>เลขที่เอกสาร : ' + esc(o.form[t][0]) + '</div></div>' +
      '<div class="h2"><div>โรงพยาบาลศรีนครินทร์</div><div>ทบทวนล่าสุดวันที่ <span class="r">' + esc(longDate(o.form[t][1])) + '</span></div><div>หน้าที่ &nbsp;<span class="pn"></span>&nbsp; จาก &nbsp;<span class="pt"></span></div></div></div>' +
      '<div class="ml-title">บัญชีแม่บทรายชื่อเอกสารคุณภาพระดับ' + LEVEL[t] + ' (' + t + ')</div>' +
      '<div class="ml-body"><table>' + headHtml(t) + '<tbody></tbody></table></div>' +
      '<div class="ml-foot">(เอกสารสำเนาอิเล็กทรอนิกส์ถูกควบคุมให้เป็นปัจจุบันเมื่ออยู่บนเว็บไซต์เท่านั้น)</div>';
    return p;
  }
  /** สร้างหน้า A4 ทั้งหมดของระดับที่เลือก วัดความสูงจริงเพื่อตัดหน้า ไม่ให้แถวถูกตัดกลาง */
  async function build(docs, types, o) {
    try { await Promise.all([document.fonts.load('400 12px Sarabun', 'กA'), document.fonts.load('600 12px Sarabun', 'กA')]); } catch (e) { /* ใช้ฟอนต์สำรอง */ }
    var cls = {};
    Object.keys(LEVEL).forEach(function (t) { rowsFor(docs, t, o).forEach(function (r) { cls[r.d.code] = r.cls; }); });
    var clsOf = function (c) { return cls[c] || 'normal'; };
    var box = document.createElement('div'); box.className = 'ml-measure'; document.body.append(box);
    var all = [];
    try {
      types.forEach(function (t) {
        var rows = rowsFor(docs, t, o), pages = [], tb = null, body = null;
        var add = function () { var p = pageEl(t, o); box.append(p); pages.push(p); tb = p.querySelector('tbody'); body = p.querySelector('.ml-body'); };
        if (!rows.length) return;
        add();
        rows.forEach(function (r, i) {
          var tmp = document.createElement('tbody'); tmp.innerHTML = rowHtml(r, i, clsOf, o); var tr = tmp.firstChild;
          tb.append(tr);
          if (tb.parentNode.offsetHeight > body.clientHeight && tb.children.length > 1) { tr.remove(); add(); tb.append(tr); }
        });
        pages.forEach(function (p, i) { p.querySelector('.pn').textContent = i + 1; p.querySelector('.pt').textContent = pages.length; });
        all = all.concat(pages);
      });
    } finally { box.remove(); }
    return all;
  }
  /** พิมพ์เฉพาะหน้ารายงาน ชื่อไฟล์ PDF มาจาก document.title */
  function print(pages, fileName) {
    var old = document.title, wrap = document.createElement('div'), st = document.createElement('style');
    wrap.id = 'mlPrint'; pages.forEach(function (p) { wrap.append(p.cloneNode(true)); });
    st.textContent = '@page{size:A4 landscape;margin:0}';
    document.head.append(st); document.body.append(wrap); document.body.classList.add('ml-printing'); document.title = fileName;
    var done = function () { removeEventListener('afterprint', done); document.title = old; document.body.classList.remove('ml-printing'); wrap.remove(); st.remove(); };
    addEventListener('afterprint', done);
    Promise.all([].map.call(wrap.querySelectorAll('img'), function (i) { return i.decode().catch(function () {}); })).then(function () { window.print(); });
  }
  window.MasterPDF = { classify: classify, histText: histText, rowsFor: rowsFor, warnings: warnings, build: build, print: print, form: form, LABEL: LABEL };
})();
