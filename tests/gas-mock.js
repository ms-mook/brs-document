// จำลอง Apps Script services พอให้ทดสอบ logic ของ backend ได้
const crypto = require('crypto');
let idSeq = 0; const nid = p => p + (++idSeq).toString(36).padStart(6, '0');

function makeSheet(name, data) {
  const s = { name, data: data || [], formats: {}, frozen: 0 };
  const width = () => Math.max(0, ...s.data.map(r => r.length));
  const ensure = (r, c) => { while (s.data.length < r) s.data.push([]); const row = s.data[r - 1]; while (row.length < c) row.push(''); };
  const range = (r, c, nr = 1, nc = 1) => {
    const R = {
      setValue(v) { ensure(r, c); s.data[r - 1][c - 1] = v == null ? '' : String(v); return R; },
      setValues(vs) { vs.forEach((row, i) => row.forEach((v, j) => { ensure(r + i, c + j); s.data[r + i - 1][c + j - 1] = v == null ? '' : String(v); })); return R; },
      setFormula(f) { ensure(r, c); s.data[r - 1][c - 1] = f; return R; },
      setNumberFormat() { return R; }, setFontWeight() { return R; }, setBackground() { return R; }, setFontColor() { return R; },
      getDisplayValues() { const out = []; for (let i = 0; i < nr; i++) { const row = []; for (let j = 0; j < nc; j++) row.push(String((s.data[r + i - 1] || [])[c + j - 1] ?? '')); out.push(row); } return out; },
    };
    R.getValues = R.getDisplayValues; return R;
  };
  return Object.assign(s, {
    getName: () => name,
    getDataRange: () => range(1, 1, s.data.length, width()),
    getRange: range,
    getLastRow: () => { let n = s.data.length; while (n > 0 && s.data[n - 1].every(v => v === '' || v == null)) n--; return n; },
    getLastColumn: () => width(),
    getMaxRows: () => Math.max(1000, s.data.length),
    appendRow(row) { s.data.splice(s.getLastRow(), 0, row.map(v => String(v ?? ''))); },
    setFrozenRows(n) { s.frozen = n; },
  });
}

function makeEnv(opts) {
  const sheets = {};
  const ss = {
    getSheetByName: n => sheets[n] || null,
    insertSheet: n => (sheets[n] = makeSheet(n, [])),
    getName: () => 'ทะเบียนเอกสารคุณภาพ', getUrl: () => 'https://docs.google.com/spreadsheets/d/TEST/edit',
  };
  sheets.MasterList = makeSheet('MasterList', JSON.parse(JSON.stringify(opts.master)));
  sheets.Config = makeSheet('Config', JSON.parse(JSON.stringify(opts.config)));

  const folders = {}, files = {};
  function folder(name, parent) {
    const f = { id: nid('fo'), name, parent: parent && parent.id };
    folders[f.id] = f;
    Object.assign(f, {
      getId: () => f.id, getName: () => f.name,
      getFiles: () => iter(Object.values(files).filter(x => x.parent === f.id)),
      getFolders: () => iter(Object.values(folders).filter(x => x.parent === f.id)),
      getFoldersByName: n => iter(Object.values(folders).filter(x => x.parent === f.id && x.name === n)),
      createFolder: n => folder(n, f),
      createFile: blob => file(blob.name, blob.bytes, blob.type, f),
    });
    return f;
  }
  function file(name, bytes, mime, parent) {
    const f = { id: nid('fi'), name, bytes: Buffer.from(bytes), mime: mime || 'application/pdf', parent: parent.id, updated: new Date(Date.now() + idSeq * 1000) };
    files[f.id] = f;
    Object.assign(f, {
      getId: () => f.id, getName: () => f.name, getMimeType: () => f.mime, getSize: () => f.bytes.length,
      getLastUpdated: () => f.updated, moveTo: fo => { f.parent = fo.id; return f; },
      getBlob: () => ({ getBytes: () => [...f.bytes], getContentType: () => f.mime }),
    });
    return f;
  }
  function iter(arr) { let i = 0; return { hasNext: () => i < arr.length, next: () => arr[i++] }; }
  const root = folder('My Drive');

  const cache = {}; const props = Object.assign({}, opts.props || {});
  const mail = []; const triggers = [];
  const ctx = {
    console: { log: () => {}, error: () => {} },
    SpreadsheetApp: { openById: () => ss },
    DriveApp: {
      getFolderById: id => { if (!folders[id]) throw new Error('No folder ' + id); return folders[id]; },
      getFileById: id => { if (!files[id]) throw new Error('No file ' + id); return files[id]; },
      getRootFolder: () => root,
    },
    CacheService: { getScriptCache: () => ({ get: k => cache[k] ?? null, put: (k, v) => { cache[k] = v; }, remove: k => { delete cache[k]; } }) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => props[k] ?? null, setProperty: (k, v) => { props[k] = v; }, getProperties: () => ({ ...props }), deleteProperty: k => { delete props[k]; } }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock: () => {} }) },
    Utilities: {
      getUuid: () => crypto.randomUUID(),
      base64Encode: b => Buffer.from(b.map ? b.map(x => x & 255) : b).toString('base64'),
      base64Decode: s => [...Buffer.from(s, 'base64')],
      base64EncodeWebSafe: s => Buffer.from(String(s)).toString('base64url'),
      computeDigest: (a, s) => [...crypto.createHash('sha256').update(String(s), 'utf8').digest()].map(x => x > 127 ? x - 256 : x),
      DigestAlgorithm: { SHA_256: 'sha256' }, Charset: { UTF_8: 'utf8' },
      formatDate: (d, tz, f) => { const p = n => String(n).padStart(2, '0'); return f.replace('dd', p(d.getDate())).replace('MM', p(d.getMonth() + 1)).replace('HH', p(d.getHours())).replace('mm', p(d.getMinutes())); },
      newBlob: (bytes, type, name) => ({ bytes, type, name }),
    },
    ContentService: { MimeType: { JSON: 'json' }, createTextOutput: s => ({ content: s, setMimeType() { return this; } }) },
    ScriptApp: { getProjectTriggers: () => triggers, newTrigger: h => { const t = { getHandlerFunction: () => h }; const c = { timeBased: () => c, everyDays: () => c, atHour: () => c, create: () => { triggers.push(t); return t; } }; return c; } },
    Session: { getEffectiveUser: () => ({ getEmail: () => 'owner@example.com' }) },
    MailApp: { sendEmail: (...a) => mail.push(a), getRemainingDailyQuota: () => 100 },
  };
  return { ctx, sheets, folders, files, folder, file, root, cache, props, mail };
}
module.exports = { makeEnv };
