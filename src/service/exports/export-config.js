const MiB = 1024 * 1024;
// Leave headroom for allocation between RSS samples and the parent's IPC/download buffers.
const WORKER_RSS_LIMIT = 176 * MiB;
const EXPORT_RSS_LIMIT = 184 * MiB;
const SERVER_RSS_LIMIT = 448 * MiB;

function setting(value, fallback, maximum) {
  const number = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(number) || number < 1 || number > maximum) {
    throw new Error('Invalid Excel export configuration');
  }
  return number;
}

function exportSettings(options = {}) {
  return {
    batchSize: setting(options.batchSize ?? process.env.EXPORT_BATCH_SIZE, 100, 250),
    timeoutMs: setting(options.timeoutMs ?? process.env.EXPORT_TIMEOUT_MS, 300000, 600000),
    maxBytes: setting(options.maxBytes ?? process.env.EXPORT_MAX_BYTES, 64 * MiB, 256 * MiB),
  };
}

module.exports = { MiB, WORKER_RSS_LIMIT, EXPORT_RSS_LIMIT, SERVER_RSS_LIMIT, exportSettings };
