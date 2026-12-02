const SALE_EXPORT_QUERY = `
  WITH customer_phones AS (
    SELECT customer_id, string_agg(phone, E'\\n' ORDER BY is_primary DESC, id) AS phones
    FROM phone_numbers WHERE customer_id IS NOT NULL GROUP BY customer_id
  ), guarantor_phones AS (
    SELECT guarantor_id, string_agg(phone, E'\\n' ORDER BY is_primary DESC, id) AS phones
    FROM phone_numbers WHERE guarantor_id IS NOT NULL GROUP BY guarantor_id
  ), guarantor_data AS (
    SELECT g.sale_id, string_agg(g.name, E'\\n' ORDER BY g.id) AS names,
      string_agg(gp.phones, E'\\n' ORDER BY g.id) AS phones
    FROM guarantors g LEFT JOIN guarantor_phones gp ON gp.guarantor_id = g.id GROUP BY g.sale_id
  ), monthly_payments AS (
    SELECT sale_id, to_char(payment_month, 'YYYY-MM') AS month, SUM(amount) AS amount
    FROM payments GROUP BY sale_id, to_char(payment_month, 'YYYY-MM')
  ), payment_data AS (
    SELECT sale_id, jsonb_object_agg(month, amount::text) AS months FROM monthly_payments GROUP BY sale_id
  ), note_data AS (
    SELECT sn.sale_id, string_agg(concat_ws(' | ', sn.created_at::date::text, sn.note_type,
      u.username, sn.content, sn.follow_up_date::text), E'\\n' ORDER BY sn.id) AS notes,
      (array_agg(u.username ORDER BY sn.id DESC) FILTER (WHERE u.username IS NOT NULL))[1] AS follow_up_owner
    FROM sale_notes sn LEFT JOIN users u ON u.id = sn.created_by_user_id GROUP BY sn.sale_id
  )
  SELECT s.id, s.invoice_number, s.branch_id, b.name AS branch_name,
    c.customer_code, c.name AS customer_name, cp.phones AS customer_phones,
    g.names AS guarantor_names, g.phones AS guarantor_phones, a.area, a.housing_type,
    s.item_details, s.cash_price, s.down_payment, s.monthly_installment, s.installments_count,
    s.discount_amount, s.total_amount, s.delivery_date::text, s.first_installment_date::text,
    s.due_day, s.status, sb.total_paid, sb.remaining_amount, sb.overdue_amount, sb.due_installments,
    COALESCE(pd.months, '{}'::jsonb) AS monthly_payments, nd.notes, nd.follow_up_owner
  FROM sales s JOIN customers c ON c.id = s.customer_id JOIN branches b ON b.id = s.branch_id
  LEFT JOIN customer_addresses a ON a.id = s.address_id AND a.customer_id = s.customer_id
  LEFT JOIN customer_phones cp ON cp.customer_id = c.id
  LEFT JOIN guarantor_data g ON g.sale_id = s.id LEFT JOIN payment_data pd ON pd.sale_id = s.id
  LEFT JOIN note_data nd ON nd.sale_id = s.id LEFT JOIN sale_balances sb ON sb.sale_id = s.id
  WHERE ($1::integer IS NULL OR s.branch_id = $1) ORDER BY s.id
`;

const PAYMENT_EXPORT_QUERY = `
  WITH guarantor_data AS (
    SELECT sale_id, string_agg(name, E'\\n' ORDER BY id) AS names FROM guarantors GROUP BY sale_id
  )
  SELECT p.id, p.receipt_number, p.amount, p.payment_method, p.payment_date::text, p.payment_month::text,
    cb.name AS collection_branch_name, b.name AS branch_name, s.invoice_number,
    c.customer_code, c.name AS customer_name, g.names AS guarantor_names,
    s.monthly_installment, s.installments_count, s.first_installment_date::text, p.notes,
    sb.remaining_amount, sb.overdue_amount
  FROM payments p JOIN sales s ON s.id = p.sale_id JOIN customers c ON c.id = s.customer_id
  JOIN branches b ON b.id = s.branch_id
  LEFT JOIN branches cb ON cb.id = COALESCE(p.collection_branch_id, s.branch_id)
  LEFT JOIN guarantor_data g ON g.sale_id = s.id LEFT JOIN sale_balances sb ON sb.sale_id = s.id
  WHERE ($1::integer IS NULL OR s.branch_id = $1) ORDER BY p.payment_date, p.id
`;

const EXPORT_METADATA_QUERY = `
  SELECT CURRENT_DATE::text AS today, CURRENT_TIMESTAMP::text AS snapshot_at,
    (SELECT COUNT(*)::integer FROM customers c WHERE ($1::integer IS NULL OR EXISTS (
      SELECT 1 FROM sales s WHERE s.customer_id = c.id AND s.branch_id = $1))) AS customers_count,
    (SELECT COUNT(*)::integer FROM sales WHERE ($1::integer IS NULL OR branch_id = $1)) AS sales_count,
    (SELECT COUNT(*)::integer FROM sales WHERE down_payment > 0 AND ($1::integer IS NULL OR branch_id = $1)) AS additional_count,
    (SELECT COUNT(*)::integer FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE ($1::integer IS NULL OR s.branch_id = $1)) AS payments_count,
    (SELECT MIN(p.payment_month)::text FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE ($1::integer IS NULL OR s.branch_id = $1)) AS first_payment_month,
    (SELECT MAX(p.payment_month)::text FROM payments p JOIN sales s ON s.id = p.sale_id
      WHERE ($1::integer IS NULL OR s.branch_id = $1)) AS last_payment_month
`;

const EXPORT_TOTALS_QUERY = `
  SELECT COALESCE(SUM(s.total_amount),0) AS total_amount, COALESCE(SUM(s.down_payment),0) AS down_payment,
    COALESCE(SUM(s.discount_amount),0) AS discount_amount, COALESCE(SUM(sb.total_paid),0) AS total_paid,
    COALESCE(SUM(sb.remaining_amount),0) AS remaining_amount, COALESCE(SUM(sb.overdue_amount),0) AS overdue_amount,
    COALESCE(SUM(GREATEST(0,s.monthly_installment * s.installments_count - sb.total_paid)),0) AS before_discount
  FROM sales s LEFT JOIN sale_balances sb ON sb.sale_id = s.id
  WHERE ($1::integer IS NULL OR s.branch_id = $1)
`;

const EXPORT_COLLECTIONS_QUERY = `
  SELECT cb.name AS collection_branch_name, b.name AS branch_name, p.payment_method,
    SUM(p.amount) AS total,
    COALESCE(SUM(p.amount) FILTER (WHERE p.payment_date >= date_trunc('month',CURRENT_DATE)
      AND p.payment_date < date_trunc('month',CURRENT_DATE) + INTERVAL '1 month'),0) AS month_total
  FROM payments p JOIN sales s ON s.id = p.sale_id JOIN branches b ON b.id = s.branch_id
  LEFT JOIN branches cb ON cb.id = COALESCE(p.collection_branch_id,s.branch_id)
  WHERE ($1::integer IS NULL OR s.branch_id = $1)
  GROUP BY cb.name,b.name,p.payment_method
`;

const MONTH_TOTALS_QUERY = `
  SELECT to_char(p.payment_month,'YYYY-MM') AS month, SUM(p.amount) AS total
  FROM payments p JOIN sales s ON s.id = p.sale_id
  WHERE ($1::integer IS NULL OR s.branch_id = $1)
  GROUP BY to_char(p.payment_month,'YYYY-MM')
`;

// Unscoped exports include customers without invoices, too. Branch exports follow sales ownership.
const CUSTOMER_EXPORT_QUERY = `
  SELECT c.id, c.customer_code, c.name, c.risk_level, c.general_note,
    (SELECT string_agg(concat_ws(' | ', pn.phone, pn.label,
      CASE WHEN pn.is_primary THEN 'أساسي' END), E'\\n' ORDER BY pn.is_primary DESC, pn.id)
      FROM phone_numbers pn WHERE pn.customer_id = c.id) AS phones,
    (SELECT string_agg(concat_ws(' | ', ca.area, ca.housing_type, ca.address_details,
      CASE WHEN ca.is_current THEN 'حالي' END), E'\\n' ORDER BY ca.id)
      FROM customer_addresses ca WHERE ca.customer_id = c.id) AS addresses
  FROM customers c WHERE ($1::integer IS NULL OR EXISTS (
    SELECT 1 FROM sales s WHERE s.customer_id = c.id AND s.branch_id = $1)) ORDER BY c.id
`;

module.exports = { SALE_EXPORT_QUERY, PAYMENT_EXPORT_QUERY, EXPORT_METADATA_QUERY, EXPORT_TOTALS_QUERY, EXPORT_COLLECTIONS_QUERY, MONTH_TOTALS_QUERY, CUSTOMER_EXPORT_QUERY };
