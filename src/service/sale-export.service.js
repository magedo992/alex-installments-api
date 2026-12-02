const path = require('node:path');
const os = require('node:os');
const { fork } = require('node:child_process');
const { mkdtemp, rm } = require('node:fs/promises');
const { createHttpError, resolveSummaryBranchScope } = require('./sales/sale.helpers');
const { EXPORT_RSS_LIMIT, SERVER_RSS_LIMIT, exportSettings } = require('./exports/export-config');

// A lease covers generation AND download, including separate router instances in one process.
let busy = false;

function runExportWorker(job, { signal, timeoutMs, workerPath, forkWorker = fork }) {
  return new Promise((resolve, reject) => {
    const baseline = process.memoryUsage().rss;
    const worker = forkWorker(workerPath ?? path.join(__dirname, 'exports/export-worker.js'), [], {
      execArgv: ['--max-old-space-size=80', '--max-semi-space-size=4'],
      env: { ...process.env, NODE_OPTIONS: '' }, stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
    });
    let result;
    let failure;
    let peakWorkerRss = 0;
    let peakExportRss = 0;
    let stopped = false;
    const stop = error => { failure ??= error; if (!stopped) { stopped = true; worker.kill('SIGKILL'); } };
    const onAbort = () => stop(signal.reason ?? createHttpError('تم إلغاء التصدير', 499));
    const timer = setTimeout(() => stop(createHttpError('انتهت مهلة تجهيز الشيت؛ حاول مرة أخرى', 504)), timeoutMs);
    timer.unref();
    signal.addEventListener('abort', onAbort, { once: true });
    worker.on('message', message => {
      const rss = message.rss ?? message.peakRss ?? 0;
      peakWorkerRss = Math.max(peakWorkerRss, rss);
      const parentRss = process.memoryUsage().rss;
      peakExportRss = Math.max(peakExportRss, rss + Math.max(0, parentRss - baseline));
      if (peakExportRss >= EXPORT_RSS_LIMIT || parentRss + rss >= SERVER_RSS_LIMIT) {
        stop(createHttpError('توقف التصدير لحماية ذاكرة السيرفر؛ حاول لاحقاً أو اختر فرعاً واحداً', 503));
      } else if (message.type === 'done') result = message.result;
      else if (message.type === 'error') failure = createHttpError(message.message, message.statusCode ?? 500);
    });
    worker.once('error', error => { failure = error; });
    // Wait for actual exit before releasing the lease or removing files (also on Windows).
    worker.once('close', code => {
      clearTimeout(timer);
      signal.removeEventListener('abort', onAbort);
      if (failure) reject(failure);
      else if (!result || code !== 0) reject(createHttpError('تعذر إكمال التصدير ضمن الموارد المتاحة؛ حاول لاحقاً أو اختر فرعاً واحداً', 503));
      else resolve({ ...result, peakWorkerRss, peakExportRss });
    });
    if (signal.aborted) onAbort();
    else worker.send(job, error => { if (error) stop(error); });
  });
}

function createSaleExportService(pool, options = {}) {
  const settings = exportSettings(options);
  async function exportWorkbook({ user, query = {}, signal = new AbortController().signal }) {
    if (!['admin', 'accountant'].includes(user?.role)) throw createHttpError('تصدير الشيت متاح للمحاسب والأدمن فقط', 403);
    const branchId = resolveSummaryBranchScope(user, query.branch_id, 'تصدير الشيت', ['admin', 'accountant']);
    if (branchId !== null && (!Number.isSafeInteger(branchId) || branchId < 1)) throw createHttpError('معرف الفرع غير صالح', 400);
    if (busy) throw createHttpError('يوجد تصدير قيد التنفيذ؛ حاول مرة أخرى بعد قليل', 429);
    if (process.memoryUsage().rss + EXPORT_RSS_LIMIT >= SERVER_RSS_LIMIT) throw createHttpError('ذاكرة السيرفر مشغولة حالياً؛ حاول التصدير لاحقاً', 503);
    signal.throwIfAborted();
    busy = true;
    let directory;
    let cleaned = false;
    const cleanup = async () => {
      if (cleaned) return;
      cleaned = true;
      try { if (directory) await rm(directory, { recursive: true, force: true, maxRetries: 2, retryDelay: 50 }); }
      finally { busy = false; }
    };
    try {
      directory = await mkdtemp(path.join(options.tempRoot ?? os.tmpdir(), 'alex-export-'));
      const filePath = path.join(directory, 'eslah.xlsm');
      const result = await runExportWorker({
        filePath, branchId, batchSize: settings.batchSize, maxBytes: settings.maxBytes,
        connectionString: pool.options?.connectionString ?? process.env.DATABASE_URL,
      }, { ...options, signal, timeoutMs: settings.timeoutMs });
      signal.throwIfAborted();
      return { ...result, filePath, cleanup };
    } catch (error) {
      await cleanup().catch(() => {});
      throw error;
    }
  }
  return { exportWorkbook };
}

module.exports = { createSaleExportService, runExportWorker };
