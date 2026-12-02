const path = require('node:path');
const { mkdir, writeFile } = require('node:fs/promises');
const { createSaleExportService } = require('../src/service/sale-export.service');

async function main() {
  const live = process.argv.includes('--live');
  const outputDirectory = path.resolve('outputs/testing/excel-export');
  await mkdir(outputDirectory, { recursive: true });
  const pool = live ? require('../src/config/db').pool : {};
  const service = createSaleExportService(pool, live ? {} : { workerPath: path.join(__dirname, 'lib/export-fixture-worker.js') });
  const baseline = process.memoryUsage().rss;
  let parentPeak = baseline;
  const sampling = setInterval(() => { parentPeak = Math.max(parentPeak, process.memoryUsage().rss); }, 25);
  const started = performance.now();
  let result;
  try {
    result = await service.exportWorkbook({ user: { role: 'admin' } });
    const report = { mode: live ? 'read-only-database' : 'generated-fixture', node: process.version, platform: process.platform,
      counts: result.counts, durationMs: Math.round(performance.now() - started), fileBytes: result.bytes,
      parentBaselineBytes: baseline, parentPeakBytes: parentPeak, workerPeakRssBytes: result.peakWorkerRss,
      exportPeakRssBytes: result.peakExportRss, exportBudgetBytes: 200000000,
      withinBudget: result.peakExportRss < 200000000,
      note: 'Measured RSS on this host. Sample-based guards are not an OS-enforced hard RSS ceiling; repeat on Render/Linux with concurrent API traffic.' };
    const { verifyWorkbook } = require('./lib/verify-export');
    report.verification = await verifyWorkbook(result.filePath, result.counts);
    report.ok = report.withinBudget && report.verification.ok;
    await writeFile(path.join(outputDirectory, live ? 'live-report.json' : 'fixture-report.json'), JSON.stringify(report, null, 2));
    console.log(JSON.stringify(report));
    if (!report.ok) process.exitCode = 1;
  } finally {
    clearInterval(sampling);
    if (result) await result.cleanup();
    if (live) await pool.end();
  }
}
main().catch(error => { console.error(JSON.stringify({ ok: false, code: error.code, statusCode: error.statusCode, message: error.statusCode ? error.message : 'Export benchmark failed' })); process.exitCode = 1; });
