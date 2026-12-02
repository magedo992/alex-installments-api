const queries = require('../../src/service/exports/export-query');

// Generated records only: no database access and no private audit files.
function createExportFixture({ sales = 2, payments = 3, customers = 3, first = '2019-02', last = '2028-01', failAt, lock = true } = {}) {
  const calls = [];
  const cursors = new Map();
  let released = false;
  let maxBatch = 0;
  const metadata = { today: '2026-12-01', snapshot_at: '2026-12-01 12:00:00+02', sales_count: sales,
    payments_count: payments, customers_count: customers, additional_count: sales,
    first_payment_month: `${first}-01`, last_payment_month: `${last}-01` };
  const invoice = i => String(i + 1).padStart(6, '0');
  const sale = i => ({
    id: i + 1, invoice_number: invoice(i), branch_name: 'الإصلاح', branch_id: 2,
    customer_code: '000010', customer_name: `عميل تجريبي ${i} & < >`, customer_phones: '01012345678',
    guarantor_names: 'ضامن تجريبي', guarantor_phones: '01112345678', area: 'العجمي', housing_type: 'ملك',
    item_details: 'ثلاجة', cash_price: '10000.25', total_amount: '12500.25', down_payment: '2000.25',
    monthly_installment: '1000.00', installments_count: 12, discount_amount: '1500.00',
    total_paid: '2500.00', remaining_amount: '8000.00', overdue_amount: '500.00', due_installments: 3,
    first_installment_date: '2026-10-31', delivery_date: '2026-10-20', due_day: 31, status: 'حالي',
    monthly_payments: { [first]: '500', [last]: '2000' }, notes: '=HYPERLINK("https://invalid.example")', follow_up_owner: 'متابع تجريبي',
  });
  const payment = i => ({
    id: i + 1, receipt_number: `000${i}`, invoice_number: invoice(i % Math.max(1, sales)),
    customer_code: '000010', customer_name: 'عميل تجريبي', guarantor_names: 'ضامن تجريبي',
    amount: i % 2 ? '50.25' : '100.50', payment_method: i % 2 ? 'فودافون كاش' : 'كاش',
    payment_date: '2026-11-30', payment_month: `${i % 2 ? last : first}-01`,
    collection_branch_name: 'الإصلاح', branch_name: 'الإصلاح', monthly_installment: '1000.00',
    installments_count: 12, first_installment_date: '2019-02-01', remaining_amount: '8000', overdue_amount: '500', notes: 'ملاحظة الدفعة',
  });
  const customer = i => ({ id: i + 1, customer_code: `000${i}`, name: `عميل ${i}`, phones: '01012345678', addresses: 'العجمي | ملك | شارع تجريبي', general_note: 'ملاحظة عميل', risk_level: 'منخفض' });
  const cash = String(Math.ceil(payments / 2) * 100.5);
  const vodafone = String(Math.floor(payments / 2) * 50.25);
  const client = {
    async query(sql, params) {
      if (calls.length < 30 || !sql.startsWith('FETCH')) calls.push({ sql, params });
      if (failAt && sql.includes(failAt)) throw Object.assign(new Error('Fixture query failed'), { code: '57014' });
      if (sql.includes('pg_try_advisory')) return { rows: [{ acquired: lock }] };
      if (sql === queries.EXPORT_METADATA_QUERY) return { rows: [metadata] };
      if (sql === queries.EXPORT_TOTALS_QUERY) return { rows: [{ total_amount: sales * 12500.25, down_payment: sales * 2000.25, before_discount: sales * 9500, discount_amount: sales * 1500, total_paid: sales * 2500, remaining_amount: sales * 8000, overdue_amount: sales * 500 }] };
      if (sql === queries.EXPORT_COLLECTIONS_QUERY) return { rows: [
        { collection_branch_name: 'الإصلاح', branch_name: 'الإصلاح', payment_method: 'كاش', total: cash, month_total: cash },
        { collection_branch_name: 'الإصلاح', branch_name: 'الإصلاح', payment_method: 'فودافون كاش', total: vodafone, month_total: vodafone },
      ] };
      if (sql === queries.MONTH_TOTALS_QUERY) return { rows: [{ month: first, total: cash }, { month: last, total: vodafone }] };
      const declare = /^DECLARE (\w+)/.exec(sql);
      if (declare) { cursors.set(declare[1], 0); return { rows: [] }; }
      const fetch = /^FETCH FORWARD (\d+) FROM eslah_export_(\w+)/.exec(sql);
      if (fetch) {
        const [, size, role] = fetch;
        const key = `eslah_export_${role}`;
        const offset = cursors.get(key);
        const count = role === 'customers' ? customers : ['payments', 'payment_details'].includes(role) ? payments : sales;
        const length = Math.min(Number(size), count - offset);
        maxBatch = Math.max(maxBatch, length);
        cursors.set(key, offset + length);
        return { rows: Array.from({ length }, (_, i) => role === 'customers' ? customer(offset + i) : ['payments', 'payment_details'].includes(role) ? payment(offset + i) : sale(offset + i)) };
      }
      return { rows: [] };
    },
    release() { released = true; },
  };
  return { calls, metadata, async connect() { return client; }, async end() {}, get released() { return released; }, get maxBatch() { return maxBatch; } };
}
module.exports = { createExportFixture };
