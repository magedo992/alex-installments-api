const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const os = require('node:os');
const { mkdtemp, rm, readdir } = require('node:fs/promises');
const { EventEmitter } = require('node:events');
const express = require('express');
const unzipper = require('unzipper');
const { createSaleRoutes } = require('../src/routes/sale.route');
const { createSaleExportService, runExportWorker } = require('../src/service/sale-export.service');
const { writeDatabaseWorkbook } = require('../src/service/exports/export-data');
const { cellXml, saleValues } = require('../src/service/exports/export-cells');
const { createExportFixture } = require('../scripts/lib/export-fixture');
const { verifyWorkbook } = require('../scripts/lib/verify-export');
const { WORKER_RSS_LIMIT, EXPORT_RSS_LIMIT } = require('../src/service/exports/export-config');

const workerPath = path.resolve(__dirname, '../scripts/lib/export-fixture-worker.js');
const user = { role: 'admin' };
const signal = () => new AbortController().signal;
async function temp(run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'export-test-'));
  try { return await run(dir); } finally { await rm(dir, { force: true, recursive: true }); }
}

async function verifyPopulatedWorkbook() { return temp(async dir => {
  const fixture = createExportFixture();
  const filePath = path.join(dir, 'test.xlsm');
  const result = await writeDatabaseWorkbook(fixture, { branchId: null, filePath, signal: signal(), batchSize: 1, maxBytes: 20e6 });
  assert.equal(fixture.maxBatch, 1);
  assert.equal(fixture.released, true);
  assert.ok(fixture.calls.some(c => c.sql === 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'));
  assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
  assert.equal((await verifyWorkbook(filePath, result.counts)).ok, true);
  const book = new (require('exceljs').Workbook)();
  await book.xlsx.readFile(filePath);
  assert.equal(book.worksheets.length, 5);
  const sales = book.getWorksheet('التحصيل');
  assert.equal(sales.getCell('A7').value, '000001');
  assert.equal(sales.getCell('A8').value, '000002');
  assert.equal(sales.getCell('J7').value, '01012345678');
  assert.equal(sales.getCell('AI7').value, 500);
  assert.equal(sales.getCell('H7').value, 'عميل تجريبي 0 & < >');
  const payments = book.getWorksheet(' ادخال تحصيل');
  assert.equal(payments.getCell('D7').value, '0000');
  assert.equal(payments.getCell('E7').value, '000001');
  assert.equal(payments.getCell('I7').value, 100.5);
  assert.equal(payments.getCell('J8').value, 50.25);
  assert.equal(book.getWorksheet('العملاء').getCell('C4').value, 'عميل 2');
  assert.equal(book.getWorksheet('تفاصيل الأقساط').getCell('L2').value, 'ملاحظة الدفعة');
  const zip = await unzipper.Open.file(filePath);
  for (const f of zip.files.filter(f => /^xl\/tables\//.test(f.path))) {
    const xml = (await f.buffer()).toString();
    assert.doesNotMatch(xml, /9077/);
    assert.doesNotMatch(xml, /<calculatedColumnFormula/);
  }
}); }

test('text never becomes an Excel formula and oversized cells fail instead of truncating', () => {
  const xml = cellXml(1, 1, '=HYPERLINK("https://invalid.example")');
  assert.match(xml, /t="inlineStr"/);
  assert.doesNotMatch(xml, /<f>/);
  assert.throws(() => cellXml(1, 1, 'x'.repeat(32768)), e => e.statusCode === 422);
  assert.equal(saleValues({ first_installment_date: '2026-10-31', installments_count: 2 }, [], '2026-12-01')[16], (Date.UTC(2026, 10, 30) - Date.UTC(1899, 11, 30)) / 86400000);
});

async function verifyEmptyWorkbook() { return temp(async dir => {
  const fixture = createExportFixture({ sales: 0, payments: 0, customers: 0 });
  const filePath = path.join(dir, 'empty.xlsm');
  const result = await writeDatabaseWorkbook(fixture, { branchId: null, filePath, signal: signal(), batchSize: 100, maxBytes: 20e6 });
  assert.equal((await verifyWorkbook(filePath, result.counts)).ok, true);
  const book = new (require('exceljs').Workbook)();
  await book.xlsx.readFile(filePath);
  assert.equal(book.getWorksheet('العملاء').rowCount, 1);
}); }

test('failed queries and advisory lock contention roll back and release DB connections', async () => temp(async dir => {
  for (const [options, status] of [[{ failAt: 'CURRENT_TIMESTAMP' }, 504], [{ lock: false }, 429]]) {
    const fixture = createExportFixture(options);
    await assert.rejects(writeDatabaseWorkbook(fixture, { branchId: 2, filePath: path.join(dir, 'bad.xlsm'), signal: signal(), batchSize: 100, maxBytes: 20e6 }), e => e.statusCode === status);
    assert.equal(fixture.calls.at(-1).sql, 'ROLLBACK');
    assert.equal(fixture.released, true);
  }
}));

test('output byte limit fails without silently dropping records', async () => temp(async dir => {
  const fixture = createExportFixture();
  await assert.rejects(writeDatabaseWorkbook(fixture, { branchId: null, filePath: path.join(dir, 'large.xlsm'), signal: signal(), batchSize: 1, maxBytes: 1024 }), e => e.statusCode === 413);
  assert.equal(fixture.released, true);
}));

test('real worker exits before download, holds global lease through cleanup and stays under RSS budget', async () => temp(async dir => {
  const service = createSaleExportService({}, { workerPath, tempRoot: dir });
  const result = await service.exportWorkbook({ user });
  try {
    assert.ok(result.bytes > 0);
    assert.ok(result.peakWorkerRss < WORKER_RSS_LIMIT);
    assert.ok(result.peakExportRss < EXPORT_RSS_LIMIT);
    await assert.rejects(createSaleExportService({}).exportWorkbook({ user }), e => e.statusCode === 429);
  } finally { await result.cleanup(); }
  assert.deepEqual(await readdir(dir), []);
}));

function stubFork(behavior) {
  return () => {
    const child = new EventEmitter();
    child.send = job => setImmediate(() => behavior(child, job));
    child.kill = () => { setImmediate(() => child.emit('close', null)); return true; };
    return child;
  };
}

test('RSS guard, deadline, cancellation and crashes reject safely', async () => {
  const cases = [
    { forkWorker: stubFork(child => child.emit('message', { type: 'memory', rss: 200e6 })), status: 503 },
    { forkWorker: stubFork(child => child.emit('close', 1)), status: 503 },
    { forkWorker: stubFork(() => {}), status: 504, timeoutMs: 15 },
  ];
  for (const c of cases) {
    const keepAlive = setInterval(() => {}, 1000);
    try { await assert.rejects(runExportWorker({}, { timeoutMs: 1000, signal: signal(), ...c }), e => e.statusCode === c.status); }
    finally { clearInterval(keepAlive); }
  }
  const controller = new AbortController();
  const pending = runExportWorker({}, { timeoutMs: 1000, signal: controller.signal, forkWorker: stubFork(() => controller.abort(new Error('cancelled'))) });
  await assert.rejects(pending, /cancelled/);
});

test('failed workers remove temporary files and release the lease', async () => temp(async dir => {
  const service = createSaleExportService({}, { tempRoot: dir, forkWorker: stubFork(child => child.emit('close', 1)) });
  for (let i = 0; i < 2; i++) await assert.rejects(service.exportWorkbook({ user }), e => e.statusCode === 503);
  assert.deepEqual(await readdir(dir), []);
}));

test('HTTP export authenticates, validates, enforces roles and branch scope and downloads a workbook', async () => {
  let role;
  const app = express();
  app.use('/api/sales', createSaleRoutes({}, (req, res, next) => {
    if (!role) return res.sendStatus(401);
    req.user = { role, branch_id: 2 };
    next();
  }, { workerPath }));
  const server = await new Promise(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const url = `http://127.0.0.1:${server.address().port}/api/sales/export`;
  try {
    assert.equal((await fetch(url)).status, 401);
    role = 'employee';
    assert.equal((await fetch(url)).status, 403);
    role = 'accountant';
    for (const query of ['?branch_id=-1', '?branch_id=2147483648', '?branch_id=2&branch_id=3', '?page=1']) assert.equal((await fetch(url + query)).status, 400);
    const response = await fetch(url + '?branch_id=999');
    assert.equal(response.status, 200);
    assert.match(response.headers.get('content-disposition'), /eslah-2026-12-01-branch-2.xlsm/);
    assert.match(response.headers.get('cache-control'), /no-store/);
    assert.equal(response.headers.get('x-export-sales'), '2');
    assert.equal(response.headers.get('x-export-payments'), '3');
    assert.equal(response.headers.get('x-export-customers'), '3');
    assert.match(response.headers.get('content-type'), /macroEnabled/i);
    assert.ok((await response.arrayBuffer()).byteLength > 0);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

// Reader libraries deliberately run after resource-constrained service/HTTP tests:
// parsing a workbook into ExcelJS's in-memory model is not part of the server export.
test('workbook preserves template and every invoice, receipt, extended month and standalone customer', verifyPopulatedWorkbook);
test('empty database still produces a valid complete workbook', verifyEmptyWorkbook);
