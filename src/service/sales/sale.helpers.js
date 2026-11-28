const { toAsciiDigits } = require('../../lib/arabic');

function createHttpError(message, statusCode) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function parsePagination(query = {}) {
  const pageNum = Math.max(1, parseInt(query.page, 10) || 1);
  const limitNum = Math.min(100, Math.max(1, parseInt(query.limit, 10) || 20));
  return {
    pageNum,
    limitNum,
    offset: (pageNum - 1) * limitNum,
    buildPagination(total) {
      return {
        total,
        page: pageNum,
        limit: limitNum,
        totalPages: Math.ceil(total / limitNum) || 1,
      };
    },
  };
}

function assertSaleBranchAccess(user, saleBranchId, message) {
  const userBranch = user?.branch_id ?? user?.branchId;
  if (userBranch !== null && userBranch !== undefined && Number(saleBranchId) !== Number(userBranch)) {
    throw createHttpError(message, 403);
  }
}

function resolveQueryBranchId(user, requestedBranchId) {
  const userBranch = user?.branch_id ?? user?.branchId;
  if (userBranch !== null && userBranch !== undefined) {
    return Number(userBranch);
  }
  return requestedBranchId ? Number(requestedBranchId) : null;
}

function resolveSummaryBranchScope(user, requestedBranchId, label, allowedUnscopedRoles = ['admin', 'accountant', 'follow_up']) {
  const userBranch = user?.branch_id ?? user?.branchId;
  const hasBranch = userBranch !== null && userBranch !== undefined;

  if (hasBranch) {
    const effectiveBranchId = Number(userBranch);
    if (!Number.isSafeInteger(effectiveBranchId) || effectiveBranchId <= 0) {
      throw createHttpError(`غير مصرح لك بعرض ${label} دون فرع صالح`, 403);
    }
    return effectiveBranchId;
  }

  if (!allowedUnscopedRoles.includes(user?.role)) {
    throw createHttpError(`غير مصرح لك بعرض ${label} دون فرع محدد`, 403);
  }

  return requestedBranchId ? Number(requestedBranchId) : null;
}

function mapBranchSummaryRow(b) {
  return {
    branch_id: b.branch_id !== null ? Number(b.branch_id) : null,
    branch_name: b.branch_name ?? null,
    total_amount: Number(b.total_amount || 0),
    payments_count: Number(b.payments_count || 0),
    cash: {
      total: Number(b.cash_total || 0),
      count: Number(b.cash_count || 0),
    },
    vodafone_cash: {
      total: Number(b.vodafone_cash_total || 0),
      count: Number(b.vodafone_cash_count || 0),
    },
  };
}

async function findSaleByIdentifier(queryable, saleId, { forUpdate = false } = {}) {
  const rawIdentifier = toAsciiDigits(String(saleId ?? '')).trim();
  if (!rawIdentifier || (/^-?\d+$/.test(rawIdentifier) && Number(rawIdentifier) <= 0)) {
    throw new Error('معرف الفاتورة (saleId) غير صالح');
  }

  const lockClause = forUpdate ? ' FOR UPDATE' : '';
  const columns = forUpdate
    ? 'id, invoice_number, branch_id, monthly_installment, installments_count, discount_amount, status'
    : 'id, invoice_number, branch_id';

  if (/^\d+$/.test(rawIdentifier)) {
    const res = await queryable.query(
      `SELECT ${columns} FROM sales WHERE id = $1 OR LOWER(invoice_number) = LOWER($2) LIMIT 1${lockClause}`,
      [Number(rawIdentifier), rawIdentifier]
    );
    return res.rows[0] || null;
  }

  const res = await queryable.query(
    `SELECT ${columns} FROM sales WHERE LOWER(invoice_number) = LOWER($1) LIMIT 1${lockClause}`,
    [rawIdentifier]
  );
  return res.rows[0] || null;
}

module.exports = {
  createHttpError,
  parsePagination,
  assertSaleBranchAccess,
  resolveQueryBranchId,
  resolveSummaryBranchScope,
  mapBranchSummaryRow,
  findSaleByIdentifier,
};
