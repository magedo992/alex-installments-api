const { firstOfMonth } = require('../../lib/date-helpers');
const { toAsciiDigits } = require('../../lib/arabic');
const {
  createHttpError,
  assertSaleBranchAccess,
  resolveSummaryBranchScope,
  mapBranchSummaryRow,
  findSaleByIdentifier,
} = require('./sale.helpers');

function createSalePaymentService(pool) {
  async function recordPayment({ user, saleId, amount, receiptNumber, paymentDate, paymentMethod = 'كاش', collectionBranchId = null }) {
    const rawIdentifier = toAsciiDigits(String(saleId ?? '')).trim();
    if (!rawIdentifier || (/^-?\d+$/.test(rawIdentifier) && Number(rawIdentifier) <= 0)) {
      throw new Error('معرف الفاتورة (saleId) غير صالح');
    }

    const amountNum = Number(amount);
    if (isNaN(amountNum) || amountNum <= 0) {
      throw new Error('قيمة الدفعة (amount) يجب أن تكون أكبر من صفر');
    }

    const cleanReceiptNumber = receiptNumber !== undefined && receiptNumber !== null
      ? toAsciiDigits(String(receiptNumber)).trim()
      : '';
    if (!cleanReceiptNumber) {
      throw new Error('رقم الوصل (receipt_number) إلزامي');
    }

    const normalizedMethod = String(paymentMethod || 'كاش').trim() === 'فودافون_كاش'
      ? 'فودافون كاش'
      : String(paymentMethod || 'كاش').trim();
    if (!['كاش', 'فودافون كاش'].includes(normalizedMethod)) {
      throw new Error('طريقة الدفع غير صالحة، يجب أن تكون كاش أو فودافون كاش');
    }

    const effectiveDate = paymentDate || new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());
    const paymentMonth = firstOfMonth(effectiveDate);

    const client = await pool.connect();
    try {
      await client.query('BEGIN');

      const sale = await findSaleByIdentifier(client, rawIdentifier, { forUpdate: true });
      if (!sale) {
        throw new Error('الفاتورة المحددة غير موجودة');
      }

      const actualSaleId = Number(sale.id);
      assertSaleBranchAccess(user, sale.branch_id, 'غير مصرح لك بتسجيل دفعة على فاتورة تخص فرع آخر');

      const userBranch = user?.branch_id ?? user?.branchId;
      let effectiveCollectionBranchId;
      if (userBranch !== null && userBranch !== undefined) {
        effectiveCollectionBranchId = Number(userBranch);
      } else if (collectionBranchId !== null && collectionBranchId !== undefined) {
        effectiveCollectionBranchId = Number(collectionBranchId);
        if (!Number.isSafeInteger(effectiveCollectionBranchId) || effectiveCollectionBranchId <= 0) {
          throw new Error('معرف فرع التحصيل غير صالح');
        }
      } else {
        effectiveCollectionBranchId = Number(sale.branch_id);
      }

      const monthlyInstallment = Number(sale.monthly_installment) || 0;
      const installmentsCount = Number(sale.installments_count) || 0;
      const discountAmount = Number(sale.discount_amount) || 0;
      const requiredInstallmentsTotal = Math.max(0, (monthlyInstallment * installmentsCount) - discountAmount);

      const payRes = await client.query(
        `INSERT INTO payments (sale_id, amount, receipt_number, payment_month, payment_date, payment_method, collection_branch_id, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
         RETURNING id, sale_id, amount, receipt_number, payment_month, payment_date, payment_method, collection_branch_id, created_at`,
        [actualSaleId, amountNum, cleanReceiptNumber, paymentMonth, effectiveDate, normalizedMethod, effectiveCollectionBranchId]
      );
      const payment = payRes.rows[0];
      const branchRes = await client.query('SELECT name FROM branches WHERE id = $1', [effectiveCollectionBranchId]);
      payment.collection_branch_name = branchRes.rows[0]?.name ?? null;

      const totalRes = await client.query(
        'SELECT COALESCE(SUM(amount), 0) AS total_paid FROM payments WHERE sale_id = $1',
        [actualSaleId]
      );
      const totalPaid = Number(totalRes.rows[0].total_paid);
      const remainingBalance = Math.max(0, requiredInstallmentsTotal - totalPaid);

      let currentStatus = sale.status;
      if (totalPaid >= requiredInstallmentsTotal && requiredInstallmentsTotal > 0 && !['منتهي', 'منتهى'].includes(currentStatus)) {
        const updateRes = await client.query(
          `UPDATE sales SET status = 'منتهي', updated_at = NOW() WHERE id = $1 RETURNING status`,
          [actualSaleId]
        );
        currentStatus = updateRes.rows[0].status;
      }

      await client.query('COMMIT');

      return {
        payment,
        summary: {
          sale_id: actualSaleId,
          invoice_number: sale.invoice_number,
          required_installments_total: requiredInstallmentsTotal,
          total_paid: totalPaid,
          remaining_balance: remainingBalance,
          sale_status: currentStatus,
          is_completed: ['منتهي', 'منتهى'].includes(currentStatus),
        },
      };
    } catch (err) {
      await client.query('ROLLBACK');
      throw err;
    } finally {
      client.release();
    }
  }

  async function getDailySummary({ user, query = {} }) {
    const { date, branch_id } = query;
    const effectiveBranchId = resolveSummaryBranchScope(user, branch_id, 'اليومية');

    const targetDate = date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))
      ? String(date)
      : new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date());

    const params = [targetDate];
    const conditions = ['p.payment_date = $1'];
    if (effectiveBranchId) {
      params.push(effectiveBranchId);
      conditions.push(`COALESCE(p.collection_branch_id, s.branch_id) = $${params.length}`);
    }
    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const summarySql = `
      SELECT
        COALESCE(SUM(p.amount), 0) AS total_amount,
        COUNT(p.id)::int AS payments_count,
        COUNT(DISTINCT s.customer_id)::int AS customers_count,
        COALESCE(SUM(CASE WHEN p.payment_method = 'كاش' THEN p.amount ELSE 0 END), 0) AS cash_total,
        COUNT(CASE WHEN p.payment_method = 'كاش' THEN 1 END)::int AS cash_count,
        COALESCE(SUM(CASE WHEN p.payment_method = 'فودافون كاش' THEN p.amount ELSE 0 END), 0) AS vodafone_cash_total,
        COUNT(CASE WHEN p.payment_method = 'فودافون كاش' THEN 1 END)::int AS vodafone_cash_count
      FROM payments p
      JOIN sales s ON s.id = p.sale_id
      ${whereClause}
    `;

    const byBranchSql = `
      SELECT
        COALESCE(p.collection_branch_id, s.branch_id) AS branch_id,
        cb.name AS branch_name,
        COALESCE(SUM(p.amount), 0) AS total_amount,
        COUNT(p.id)::int AS payments_count,
        COALESCE(SUM(CASE WHEN p.payment_method = 'كاش' THEN p.amount ELSE 0 END), 0) AS cash_total,
        COUNT(CASE WHEN p.payment_method = 'كاش' THEN 1 END)::int AS cash_count,
        COALESCE(SUM(CASE WHEN p.payment_method = 'فودافون كاش' THEN p.amount ELSE 0 END), 0) AS vodafone_cash_total,
        COUNT(CASE WHEN p.payment_method = 'فودافون كاش' THEN 1 END)::int AS vodafone_cash_count
      FROM payments p
      JOIN sales s ON s.id = p.sale_id
      LEFT JOIN branches cb ON cb.id = COALESCE(p.collection_branch_id, s.branch_id)
      ${whereClause}
      GROUP BY COALESCE(p.collection_branch_id, s.branch_id), cb.name
      ORDER BY branch_id ASC
    `;

    const listSql = `
      SELECT
        p.id,
        p.receipt_number,
        p.sale_id,
        s.invoice_number,
        s.item_details,
        COALESCE(p.collection_branch_id, s.branch_id) AS collection_branch_id,
        cb.name AS collection_branch_name,
        s.branch_id AS sale_branch_id,
        sb_branch.name AS sale_branch_name,
        s.customer_id,
        c.customer_code,
        c.name AS customer_name,
        p.amount,
        p.amount AS paid_amount,
        LEAST(
          COALESCE(s.monthly_installment, 0),
          p.amount + COALESCE(sb.remaining_amount, 0)
        ) AS expected_amount,
        GREATEST(
          0,
          LEAST(
            COALESCE(s.monthly_installment, 0),
            p.amount + COALESCE(sb.remaining_amount, 0)
          ) - p.amount
        ) AS overdue_amount,
        p.payment_method,
        p.payment_date,
        p.created_at
      FROM payments p
      JOIN sales s ON s.id = p.sale_id
      JOIN customers c ON c.id = s.customer_id
      LEFT JOIN sale_balances sb ON sb.sale_id = s.id
      LEFT JOIN branches cb ON cb.id = COALESCE(p.collection_branch_id, s.branch_id)
      LEFT JOIN branches sb_branch ON sb_branch.id = s.branch_id
      ${whereClause}
      ORDER BY p.id DESC
    `;

    const [summaryRes, byBranchRes, listRes] = await Promise.all([
      pool.query(summarySql, params),
      pool.query(byBranchSql, params),
      pool.query(listSql, params),
    ]);

    const payments = listRes.rows.map((p) => {
      const paidAmount = Number(p.paid_amount ?? p.amount ?? 0);
      const expectedAmount = p.expected_amount !== undefined && p.expected_amount !== null
        ? Number(p.expected_amount)
        : Number(p.monthly_installment ?? paidAmount);
      const overdueAmount = p.overdue_amount !== undefined && p.overdue_amount !== null
        ? Number(p.overdue_amount)
        : Math.max(0, expectedAmount - paidAmount);

      return {
        ...p,
        receipt_number: p.receipt_number ?? null,
        customer_code: p.customer_code ?? null,
        item_details: p.item_details ?? null,
        paid_amount: paidAmount,
        expected_amount: expectedAmount,
        overdue_amount: overdueAmount,
      };
    });

    const row = summaryRes.rows[0] || {};
    return {
      date: targetDate,
      branch_id: effectiveBranchId,
      customers_count: Number(row.customers_count || 0),
      summary: {
        total_amount: Number(row.total_amount || 0),
        payments_count: Number(row.payments_count || 0),
        cash: {
          total: Number(row.cash_total || 0),
          count: Number(row.cash_count || 0),
        },
        vodafone_cash: {
          total: Number(row.vodafone_cash_total || 0),
          count: Number(row.vodafone_cash_count || 0),
        },
      },
      by_branch: byBranchRes.rows.map(mapBranchSummaryRow),
      payments,
    };
  }

  async function getMonthlySummary({ user, query = {} }) {
    if (user?.role === 'follow_up') {
      throw createHttpError('غير مصرح لحساب المتابعة بعرض التحصيل الشهري', 403);
    }
    const { month, branch_id } = query;
    const effectiveBranchId = resolveSummaryBranchScope(user, branch_id, 'التحصيل الشهري', ['admin', 'accountant']);

    const targetMonth = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(String(month))
      ? String(month)
      : new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date()).slice(0, 7);
    const monthStart = `${targetMonth}-01`;

    const params = [monthStart];
    let branchFilter = '';
    if (effectiveBranchId) {
      params.push(effectiveBranchId);
      branchFilter = `WHERE b.id = $2`;
    }

    const sql = `
      WITH monthly_payments AS (
        SELECT
          COALESCE(p.collection_branch_id, s.branch_id) AS branch_id,
          p.amount,
          p.payment_method
        FROM payments p
        JOIN sales s ON s.id = p.sale_id
        WHERE p.payment_date >= $1::date
          AND p.payment_date < ($1::date + INTERVAL '1 month')
      )
      SELECT
        b.id AS branch_id,
        b.name AS branch_name,
        COALESCE(SUM(mp.amount), 0) AS total_amount,
        COUNT(mp.amount)::int AS payments_count,
        COALESCE(SUM(CASE WHEN mp.payment_method = 'كاش' THEN mp.amount ELSE 0 END), 0) AS cash_total,
        COUNT(CASE WHEN mp.payment_method = 'كاش' THEN 1 END)::int AS cash_count,
        COALESCE(SUM(CASE WHEN mp.payment_method = 'فودافون كاش' THEN mp.amount ELSE 0 END), 0) AS vodafone_cash_total,
        COUNT(CASE WHEN mp.payment_method = 'فودافون كاش' THEN 1 END)::int AS vodafone_cash_count
      FROM branches b
      LEFT JOIN monthly_payments mp ON mp.branch_id = b.id
      ${branchFilter}
      GROUP BY b.id, b.name
      ORDER BY b.id ASC
    `;

    const res = await pool.query(sql, params);
    const byBranch = res.rows.map(mapBranchSummaryRow);

    const summary = byBranch.reduce(
      (acc, b) => {
        acc.total_amount += b.total_amount;
        acc.payments_count += b.payments_count;
        acc.cash.total += b.cash.total;
        acc.cash.count += b.cash.count;
        acc.vodafone_cash.total += b.vodafone_cash.total;
        acc.vodafone_cash.count += b.vodafone_cash.count;
        return acc;
      },
      {
        branches_count: byBranch.length,
        total_amount: 0,
        payments_count: 0,
        cash: { total: 0, count: 0 },
        vodafone_cash: { total: 0, count: 0 },
      }
    );

    return {
      month: targetMonth,
      branch_id: effectiveBranchId,
      branches_count: byBranch.length,
      summary,
      by_branch: byBranch,
    };
  }

  return {
    recordPayment,
    getDailySummary,
    getMonthlySummary,
  };
}

module.exports = {
  createSalePaymentService,
};
