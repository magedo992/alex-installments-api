const unzipper = require('unzipper');
const { createHash } = require('node:crypto');
const { loadTemplate } = require('../../src/service/exports/export-template');

async function verifyWorkbook(filePath, counts) {
  const zip = await unzipper.Open.file(filePath);
  const template = await loadTemplate();
  const hash = async entry => {
    const digest = createHash('sha256');
    for await (const chunk of entry.stream()) digest.update(chunk);
    return digest.digest('hex');
  };
  const stylesUnchanged = await hash(zip.files.find(f => f.path === 'xl/styles.xml')) ===
    await hash(template.directory.files.find(f => f.path === 'xl/styles.xml'));
  const sheets = [];
  const configs = [
    ...template.sheets.map(s => ({ ...s, expected: counts[s.role] })),
    { role: 'customers', part: 'xl/worksheets/sheet4.xml', header_row: 1, expected: counts.customers },
    { role: 'payment_details', part: 'xl/worksheets/sheet5.xml', header_row: 1, expected: counts.payments },
  ];
  for (const config of configs) {
    let tail = '';
    let rows = 0;
    const entry = zip.files.find(f => f.path === config.part);
    if (!entry) throw new Error('Missing export worksheet');
    for await (const chunk of entry.stream()) {
      const xml = tail + chunk.toString('utf8');
      rows += [...xml.matchAll(/<row\b[^>]*\br="(\d+)"[^>]*>/g)].filter(m => Number(m[1]) > config.header_row).length;
      const start = xml.lastIndexOf('<');
      tail = start >= 0 && !xml.slice(start).includes('>') ? xml.slice(start) : '';
    }
    const expected = ['customers', 'payment_details'].includes(config.role) ? config.expected : Math.max(1, config.expected) + (config.role === 'payments' ? 1 : 0);
    sheets.push({ role: config.role, rows, expected, ok: rows === expected });
  }
  return { ok: stylesUnchanged && sheets.every(s => s.ok), stylesUnchanged, sheets };
}
module.exports = { verifyWorkbook };
