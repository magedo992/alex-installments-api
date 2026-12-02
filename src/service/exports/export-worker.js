const { WORKER_RSS_LIMIT } = require('./export-config');

let peakRss = 0;
function sample() {
  peakRss = Math.max(peakRss, process.memoryUsage().rss, process.resourceUsage().maxRSS * 1024);
  return peakRss;
}
function send(message) {
  if (process.connected) process.send(message);
}

function startWorker(createPool) {
process.once('message', async job => {
  const monitor = setInterval(() => {
    const rss = sample();
    send({ type: 'memory', rss });
    if (rss >= WORKER_RSS_LIMIT) {
      // The parent also enforces the budget and kills this process independently.
      process.exit(75);
    }
  }, 50);
  let pool;
  let message;
  try {
    const { Pool } = require('pg');
    const { writeDatabaseWorkbook } = require('./export-data');
    pool = createPool ? createPool(job) : new Pool({ connectionString: job.connectionString, max: 1, connectionTimeoutMillis: 5000 });
    const result = await writeDatabaseWorkbook(pool, {
      ...job, signal: new AbortController().signal,
      checkMemory() {
        if (sample() >= WORKER_RSS_LIMIT) {
          const error = new Error('توقف التصدير لحماية ذاكرة السيرفر؛ حاول لاحقاً أو اختر فرعاً واحداً');
          error.statusCode = 503;
          throw error;
        }
      },
    });
    message = { type: 'done', result, peakRss: sample() };
  } catch (error) {
    message = { type: 'error', statusCode: error.statusCode, code: error.code, message: error.statusCode ? error.message : 'تعذر تجهيز الشيت؛ حاول مرة أخرى', peakRss: sample() };
  } finally {
    if (pool) await pool.end().catch(() => {});
    clearInterval(monitor);
  }
  if (process.connected) process.send(message, () => process.disconnect());
});
process.on('disconnect', () => process.exit(0));
}

if (require.main === module) startWorker();
module.exports = { startWorker };
