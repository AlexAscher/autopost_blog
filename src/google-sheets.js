const fs = require('fs');
const { google } = require('googleapis');
const xlsx = require('xlsx');

async function getSheetsClientFromServiceAccount(keyFilePath) {
  if (!fs.existsSync(keyFilePath)) {
    throw new Error(`Service account key file not found at ${keyFilePath}`);
  }
  const auth = new google.auth.GoogleAuth({
    keyFile: keyFilePath,
    scopes: ['https://www.googleapis.com/auth/spreadsheets.readonly', 'https://www.googleapis.com/auth/drive.readonly'],
  });
  const client = await auth.getClient();
  return google.sheets({ version: 'v4', auth: client });
}

async function readColumn(spreadsheetId, range, options = {}) {
  const { keyFilePath } = options;
  const sheets = await getSheetsClientFromServiceAccount(keyFilePath);
  const res = await sheets.spreadsheets.values.get({
    spreadsheetId,
    range,
  });
  const values = res.data.values || [];
  // Flatten to array of strings (one column)
  return values.map(r => (r.length > 0 ? String(r[0]).trim() : ''))
    .filter(v => v && v.length > 0);
}

async function getDriveClientFromServiceAccount(keyFilePath) {
  if (!fs.existsSync(keyFilePath)) {
    throw new Error(`Service account key file not found at ${keyFilePath}`);
  }
  const auth = new google.auth.GoogleAuth({
    keyFile: keyFilePath,
    scopes: ['https://www.googleapis.com/auth/drive.readonly'],
  });
  const client = await auth.getClient();
  return google.drive({ version: 'v3', auth: client });
}

async function readXlsxFromDrive(fileId, options = {}) {
  const { keyFilePath } = options;
  const drive = await getDriveClientFromServiceAccount(keyFilePath);
  // Download file bytes
  const res = await drive.files.get({
    fileId,
    alt: 'media'
  }, { responseType: 'arraybuffer' });
  const buffer = Buffer.from(res.data);
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  // Return a map of sheetName -> first column values
  const out = {};
  workbook.SheetNames.forEach(name => {
    const ws = workbook.Sheets[name];
    const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
    // Map first column (skipping header if present)
    let values = rows.map(r => (r && r.length > 0 ? String(r[0]).trim() : '')).filter(v => v && v.length > 0);
    // Remove header-like values if present
    const headerCandidates = ['message', 'messages', 'phone', 'recipient', 'recipients'];
    if (values.length > 0 && headerCandidates.includes(values[0].toLowerCase())) {
      values = values.slice(1);
    }
    out[name] = values;
  });
  return out;
}

function readXlsxFromLocal(filePath) {
  if (!fs.existsSync(filePath)) {
    throw new Error(`Local XLSX file not found: ${filePath}`);
  }
  const buffer = fs.readFileSync(filePath);
  const workbook = xlsx.read(buffer, { type: 'buffer' });
  const out = {};
  workbook.SheetNames.forEach(name => {
    const ws = workbook.Sheets[name];
    const rows = xlsx.utils.sheet_to_json(ws, { header: 1 });
    let values = rows.map(r => (r && r.length > 0 ? String(r[0]).trim() : '')).filter(v => v && v.length > 0);
    const headerCandidates = ['message', 'messages', 'phone', 'recipient', 'recipients'];
    if (values.length > 0 && headerCandidates.includes(values[0].toLowerCase())) {
      values = values.slice(1);
    }
    out[name] = values;
  });
  return out;
}

module.exports = { readColumn, readXlsxFromDrive, readXlsxFromLocal };
