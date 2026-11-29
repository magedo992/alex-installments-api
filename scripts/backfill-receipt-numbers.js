const path = require('path');
const ExcelJS = require('exceljs');
const { pool } = require('../src/config/db');
const { toAsciiDigits } = require('../src/lib/arabic');

async function main() {
  const filePath = path.resolve(__dirname, '..', 'mazen new 2026(0AutoRecovered).xlsm');
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.readFile(filePath);
  const ws = wb.getWorksheet(' اداخال تحصيل');
  if (!ws) {
    throw new Error('Sheet " اداخال تحصيل" not found');
  }

  const byMonthAmt = new Map();
  const byMonth = new Map();
  let parsedRows = 0;

  for (let r = 7; r <= ws.rowCount; r++) {
    const row = ws.getRow(r);
    const inv = toAsciiDigits(String(row.getCell(5).value || '')).trim().toUpperCase();
    const rawRec = row.getCell(4).value;
    const dt = row.getCell(3).value;
    const cash = Number(row.getCell(9).value || 0);
    const vf = Number(row.getCell(10).value || 0);
    const amt = cash + vf;
    const rec = rawRec !== null && rawRec !== undefined ? toAsciiDigits(String(rawRec)).trim() : '';

    if (!inv || !rec || !(dt instanceof Date) || amt <= 0) continue;
    parsedRows++;

    const month = `${dt.toISOString().slice(0, 7)}-01`;
    const exactKey = `${inv}|${month}|${amt.toFixed(2)}`;
    if (!byMonthAmt.has(exactKey)) byMonthAmt.set(exactKey, []);
    byMonthAmt.get(exactKey).push(rec);

    const monthKey = `${inv}|${month}`;
    if (!byMonth.has(monthKey)) byMonth.set(monthKey, []);
    byMonth.get(monthKey).push({ rec, amt });
  }

  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const dbRes = await client.query(`
      SELECT p.id, s.invoice_number, p.payment_month::text AS payment_month, p.amount
      FROM payments p
      JOIN sales s ON s.id = p.sale_id
      WHERE p.receipt_number IS NULL
      ORDER BY p.id ASC
    `);

    const updates = [];
    const unmatched = [];

    for (const p of dbRes.rows) {
      const inv = toAsciiDigits(String(p.invoice_number || '')).trim().toUpperCase();
      const month = p.payment_month.slice(0, 10);
      const amt = Number(p.amount).toFixed(2);
      const exactKey = `${inv}|${month}|${amt}`;
      const list = byMonthAmt.get(exactKey);

      if (list && list.length > 0) {
        const rec = list.shift();
        updates.push([p.id, rec]);
        // Also remove one matching entry from byMonth
        const mList = byMonth.get(`${inv}|${month}`);
        if (mList) {
          const idx = mList.findIndex((item) => item.rec === rec && item.amt.toFixed(2) === amt);
          if (idx !== -1) mList.splice(idx, 1);
        }
      } else {
        unmatched.push(p);
      }
    }

    // Second pass: if multiple Excel rows in the same month sum up to the DB payment
    let multiMatched = 0;
    for (const p of unmatched) {
      const inv = toAsciiDigits(String(p.invoice_number || '')).trim().toUpperCase();
      const month = p.payment_month.slice(0, 10);
      const mList = byMonth.get(`${inv}|${month}`);
      if (!mList || mList.length === 0) continue;
      const sum = mList.reduce((acc, item) => acc + item.amt, 0);
      if (Math.abs(sum - Number(p.amount)) < 0.01) {
        const joined = mList.map((item) => item.rec).join(', ');
        updates.push([p.id, joined]);
        byMonth.delete(`${inv}|${month}`);
        multiMatched++;
      }
    }

    const batchSize = 2000;
    for (let i = 0; i < updates.length; i += batchSize) {
      const batch = updates.slice(i, i + batchSize);
      const ids = batch.map((u) => Number(u[0]));
      const recs = batch.map((u) => u[1]);
      await client.query(
        `UPDATE payments AS p
         SET receipt_number = v.receipt_number
         FROM UNNEST($1::bigint[], $2::text[]) AS v(id, receipt_number)
         WHERE p.id = v.id`,
        [ids, recs]
      );
    }

    await client.query('COMMIT');
    console.log(JSON.stringify({
      parsedRows,
      dbNullBefore: dbRes.rows.length,
      exactMatched: updates.length - multiMatched,
      multiMatched,
      totalUpdated: updates.length,
      remainingNull: dbRes.rows.length - updates.length,
    }, null, 2));
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
    await pool.end();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
