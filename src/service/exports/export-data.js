const { createHttpError } = require('../sales/sale.helpers');
const { writePackage } = require('./export-template');
const queries = require('./export-query');

// All cursors share one consistent read-only snapshot; no business records are changed.
async function writeDatabaseWorkbook(pool, { branchId, filePath, signal, batchSize, maxBytes, checkMemory = () => {} }) {
  let client;
  let transaction = false;
  let releaseError;
  try {
    signal.throwIfAborted();
    client = await pool.connect();
    signal.throwIfAborted();
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    transaction = true;
    await client.query("SET LOCAL TIME ZONE 'Africa/Cairo'");
    await client.query("SET LOCAL statement_timeout = '30s'");
    const lock = await client.query('SELECT pg_try_advisory_xact_lock(1095517528, 1163416652) AS acquired');
    if (!lock.rows[0]?.acquired) throw createHttpError('يوجد تصدير قيد التنفيذ؛ حاول مرة أخرى بعد قليل', 429);
    const metadata = (await client.query(queries.EXPORT_METADATA_QUERY, [branchId])).rows[0];
    const totals = (await client.query(queries.EXPORT_TOTALS_QUERY, [branchId])).rows[0];
    const collections = (await client.query(queries.EXPORT_COLLECTIONS_QUERY, [branchId])).rows;
    const monthTotals = new Map((await client.query(queries.MONTH_TOTALS_QUERY, [branchId])).rows.map(row => [row.month, row.total]));
    const cursors = {
      sales: queries.SALE_EXPORT_QUERY,
      payments: queries.PAYMENT_EXPORT_QUERY,
      additional: `SELECT * FROM (${queries.SALE_EXPORT_QUERY}) additional_sales WHERE down_payment > 0 ORDER BY id`,
      customers: queries.CUSTOMER_EXPORT_QUERY,
      payment_details: queries.PAYMENT_EXPORT_QUERY,
    };
    async function* rowsFor(role) {
      if (!Object.hasOwn(cursors, role)) throw new Error('Unknown export sheet');
      const cursor = `eslah_export_${role}`;
      await client.query(`DECLARE ${cursor} NO SCROLL CURSOR FOR ${cursors[role]}`, [branchId]);
      try {
        while (true) {
          signal.throwIfAborted();
          checkMemory();
          const result = await client.query(`FETCH FORWARD ${batchSize} FROM ${cursor}`);
          if (!result.rows.length) break;
          for (const row of result.rows) { signal.throwIfAborted(); yield row; }
          await new Promise(resolve => setImmediate(resolve));
        }
      } finally {
        await client.query(`CLOSE ${cursor}`).catch(() => {});
      }
    }
    const output = await writePackage(filePath, { metadata, totals, collections, monthTotals, rowsFor, signal, checkMemory }, maxBytes);
    signal.throwIfAborted();
    return {
      filename: `eslah-${metadata.today}${branchId === null ? '' : `-branch-${branchId}`}.xlsm`,
      snapshotAt: metadata.snapshot_at, branchId, bytes: output.bytes,
      counts: { customers: Number(metadata.customers_count), sales: Number(metadata.sales_count), payments: Number(metadata.payments_count), additional: Number(metadata.additional_count) },
    };
  } catch (error) {
    if (error.code === '57014') throw createHttpError('انتهت مهلة قراءة البيانات؛ حاول التصدير مرة أخرى', 504);
    throw error;
  } finally {
    if (client) {
      if (transaction) {
        try { await client.query('ROLLBACK'); } catch (error) { releaseError = error; }
      }
      client.release(releaseError);
    }
  }
}

module.exports = { writeDatabaseWorkbook };
