const { toAsciiDigits } = require('../../lib/arabic');
const {
  parsePagination,
  assertSaleBranchAccess,
  resolveQueryBranchId,
  resolveSummaryBranchScope,
  findSaleByIdentifier,
} = require('./sale.helpers');

function createSaleCollectionService(pool) {
  async function getOverdueSales({ user, query = {} }) {
    const { branch_id, due_day, status } = query;
    const { limitNum, offset, buildPagination } = parsePagination(query);
    const effectiveBranchId = resolveQueryBranchId(user, branch_id);

    const conditions = ["sb.status NOT IN ('منتهي', 'منتهى')", "sb.overdue_amount > 0"];
    const params = [];

    if (status && String(status).trim()) {
      params.push(String(status).trim());
      conditions.push(`sb.status = $${params.length}`);
    }

    if (effectiveBranchId) {
      params.push(effectiveBranchId);
      conditions.push(`sb.branch_id = $${params.length}`);
    }

    if (due_day !== undefined && due_day !== null && due_day !== '') {
      const dueDayNum = parseInt(due_day, 10);
      if (!isNaN(dueDayNum) && dueDayNum >= 1 && dueDayNum <= 31) {
        params.push(dueDayNum);
        conditions.push(`sb.due_day = $${params.length}`);
      }
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countSql = `SELECT COUNT(*) AS total FROM sale_balances sb ${whereClause}`;
    const countRes = await pool.query(countSql, params);
    const total = parseInt(countRes.rows[0]?.total || 0, 10);

    const dataParams = [...params, limitNum, offset];
    const limitParamIdx = dataParams.length - 1;
    const offsetParamIdx = dataParams.length;

    const dataSql = `
      SELECT 
        sb.sale_id,
        sb.invoice_number,
        sb.branch_id,
        b.name AS branch_name,
        sb.customer_id,
        c.customer_code,
        c.name AS customer_name,
        (
          SELECT pn.phone 
          FROM phone_numbers pn 
          WHERE pn.customer_id = sb.customer_id 
          ORDER BY pn.is_primary DESC, pn.id ASC 
          LIMIT 1
        ) AS primary_phone,
        sb.item_details,
        sb.monthly_installment,
        sb.installments_count,
        sb.first_installment_date,
        sb.due_day,
        sb.total_paid,
        sb.required_installments_total,
        sb.remaining_amount,
        sb.due_installments,
        sb.due_amount,
        sb.overdue_amount,
        sb.status,
        (
          SELECT json_build_object(
            'id', sn.id,
            'note_type', sn.note_type,
            'content', sn.content,
            'follow_up_date', sn.follow_up_date,
            'created_at', sn.created_at
          )
          FROM sale_notes sn
          WHERE sn.sale_id = sb.sale_id
          ORDER BY sn.id DESC
          LIMIT 1
        ) AS latest_note
      FROM sale_balances sb
      JOIN customers c ON c.id = sb.customer_id
      LEFT JOIN branches b ON b.id = sb.branch_id
      ${whereClause}
      ORDER BY sb.overdue_amount DESC, sb.due_day ASC
      LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}
    `;

    const dataRes = await pool.query(dataSql, dataParams);

    return {
      data: dataRes.rows,
      pagination: buildPagination(total),
    };
  }

  async function getFollowUpSales({ user, query = {} }) {
    const { branch_id, day, date, status } = query;
    const { limitNum, offset, buildPagination } = parsePagination(query);
    const effectiveBranchId = resolveSummaryBranchScope(user, branch_id, 'قائمة المتابعة');

    let filterDay;
    if (day !== undefined && day !== null && day !== '') {
      filterDay = parseInt(day, 10);
    } else if (date && /^\d{4}-\d{2}-\d{2}$/.test(String(date))) {
      filterDay = parseInt(String(date).split('-')[2], 10);
    } else {
      filterDay = Number(
        new Intl.DateTimeFormat('en-US', { timeZone: 'Africa/Cairo', day: 'numeric' }).format(new Date())
      );
    }

    const conditions = ["sb.status NOT IN ('منتهي', 'منتهى')", "sb.overdue_amount > 0", 'sb.due_day <= $1'];
    const params = [filterDay];

    if (status && String(status).trim()) {
      params.push(String(status).trim());
      conditions.push(`sb.status = $${params.length}`);
    }

    if (effectiveBranchId) {
      params.push(effectiveBranchId);
      conditions.push(`sb.branch_id = $${params.length}`);
    }

    const whereClause = `WHERE ${conditions.join(' AND ')}`;

    const countSql = `SELECT COUNT(*) AS total FROM sale_balances sb ${whereClause}`;
    const countRes = await pool.query(countSql, params);
    const total = parseInt(countRes.rows[0]?.total || 0, 10);

    const dataParams = [...params, limitNum, offset];
    const limitParamIdx = dataParams.length - 1;
    const offsetParamIdx = dataParams.length;

    const dataSql = `
      SELECT
        sb.sale_id,
        sb.invoice_number,
        sb.branch_id,
        b.name AS branch_name,
        sb.customer_id,
        c.customer_code,
        c.name AS customer_name,
        c.risk_level,
        c.general_note,
        (
          SELECT json_build_object(
            'id', ca.id,
            'area', ca.area,
            'housing_type', ca.housing_type,
            'address_details', ca.address_details
          )
          FROM customer_addresses ca
          WHERE ca.id = sb.address_id
          LIMIT 1
        ) AS address,
        COALESCE(
          (
            SELECT json_agg(json_build_object(
              'id', pn.id,
              'phone', pn.phone,
              'is_primary', pn.is_primary,
              'label', pn.label
            ) ORDER BY pn.is_primary DESC, pn.id ASC)
            FROM phone_numbers pn
            WHERE pn.customer_id = sb.customer_id
          ), '[]'::json
        ) AS customer_phones,
        sb.item_details,
        sb.cash_price,
        sb.down_payment,
        sb.monthly_installment,
        sb.installments_count,
        sb.discount_amount,
        sb.total_amount,
        sb.delivery_date,
        sb.first_installment_date,
        sb.due_day,
        sb.collection_type,
        sb.status,
        sb.total_paid,
        sb.required_installments_total,
        sb.remaining_amount,
        sb.due_installments,
        sb.due_amount,
        sb.overdue_amount,
        COALESCE(
          (
            SELECT json_agg(json_build_object(
              'id', g.id,
              'name', g.name,
              'created_at', g.created_at,
              'phones', COALESCE(
                (
                  SELECT json_agg(json_build_object(
                    'id', gpn.id,
                    'phone', gpn.phone,
                    'is_primary', gpn.is_primary,
                    'label', gpn.label
                  ) ORDER BY gpn.is_primary DESC, gpn.id ASC)
                  FROM phone_numbers gpn
                  WHERE gpn.guarantor_id = g.id
                ), '[]'::json
              )
            ) ORDER BY g.id ASC)
            FROM guarantors g
            WHERE g.sale_id = sb.sale_id
          ), '[]'::json
        ) AS guarantors,
        (
          SELECT json_build_object(
            'id', sn.id,
            'note_type', sn.note_type,
            'content', sn.content,
            'follow_up_date', sn.follow_up_date,
            'created_at', sn.created_at
          )
          FROM sale_notes sn
          WHERE sn.sale_id = sb.sale_id
          ORDER BY sn.id DESC
          LIMIT 1
        ) AS latest_note,
        COALESCE(
          (
            SELECT json_agg(json_build_object(
              'id', sn.id,
              'created_by_user_id', sn.created_by_user_id,
              'note_type', sn.note_type,
              'content', sn.content,
              'follow_up_date', sn.follow_up_date,
              'created_at', sn.created_at
            ) ORDER BY sn.id DESC)
            FROM sale_notes sn
            WHERE sn.sale_id = sb.sale_id
          ), '[]'::json
        ) AS notes
      FROM sale_balances sb
      JOIN customers c ON c.id = sb.customer_id
      LEFT JOIN branches b ON b.id = sb.branch_id
      ${whereClause}
      ORDER BY sb.due_day ASC, sb.overdue_amount DESC
      LIMIT $${limitParamIdx} OFFSET $${offsetParamIdx}
    `;

    const dataRes = await pool.query(dataSql, dataParams);

    return {
      filter_day: filterDay,
      data: dataRes.rows,
      pagination: buildPagination(total),
    };
  }

  async function addSaleNote({ user, saleId, noteData }) {
    const rawIdentifier = toAsciiDigits(String(saleId ?? '')).trim();
    if (!rawIdentifier || (/^-?\d+$/.test(rawIdentifier) && Number(rawIdentifier) <= 0)) {
      throw new Error('معرف الفاتورة (saleId) غير صالح');
    }

    const { content, note_type = 'call', follow_up_date = null } = noteData || {};

    const trimmedContent = typeof content === 'string' ? content.trim() : '';
    if (!trimmedContent) {
      throw new Error('محتوى الملاحظة (content) إلزامي');
    }

    const allowedTypes = ['call', 'visit', 'inquiry', 'legal', 'general', 'legacy_import'];
    const effectiveNoteType = allowedTypes.includes(note_type) ? note_type : 'call';

    const sale = await findSaleByIdentifier(pool, rawIdentifier);
    if (!sale) {
      throw new Error('الفاتورة المحددة غير موجودة');
    }

    assertSaleBranchAccess(user, sale.branch_id, 'غير مصرح لك بتسجيل ملاحظة على فاتورة تخص فرع آخر');

    const insertSql = `
      INSERT INTO sale_notes (sale_id, created_by_user_id, note_type, content, follow_up_date, created_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      RETURNING id, sale_id, created_by_user_id, note_type, content, follow_up_date, created_at
    `;

    const res = await pool.query(insertSql, [
      Number(sale.id),
      user?.id || null,
      effectiveNoteType,
      trimmedContent,
      follow_up_date || null,
    ]);

    return res.rows[0];
  }

  return {
    getOverdueSales,
    getFollowUpSales,
    addSaleNote,
  };
}

module.exports = {
  createSaleCollectionService,
};
