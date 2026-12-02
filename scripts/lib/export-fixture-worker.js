const { startWorker } = require('../../src/service/exports/export-worker');
const { createExportFixture } = require('./export-fixture');
startWorker(() => createExportFixture({
  sales: Number(process.env.BENCHMARK_SALES ?? 2),
  payments: Number(process.env.BENCHMARK_PAYMENTS ?? 3),
  customers: Number(process.env.BENCHMARK_CUSTOMERS ?? 3),
}));
