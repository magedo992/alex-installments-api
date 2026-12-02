const { createHttpError } = require('../sales/sale.helpers');

function escapeXml(value) {
  return String(value).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g, '')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

function columnName(column) {
  let result = '';
  for (let value = column; value > 0; value = Math.floor((value - 1) / 26)) {
    result = String.fromCharCode(65 + (value - 1) % 26) + result;
  }
  return result;
}

function columnIndex(name) {
  return [...name].reduce((value, character) => value * 26 + character.charCodeAt(0) - 64, 0);
}

function numeric(value) {
  if (value === null || value === undefined || value === '') return null;
  const result = Number(value);
  if (!Number.isFinite(result)) throw createHttpError('توجد قيمة مالية غير صالحة للتصدير', 422);
  return result;
}

function dateNumber(value) {
  if (!value) return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(value));
  if (!match) throw createHttpError('يوجد تاريخ غير صالح للتصدير', 422);
  return (Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])) - Date.UTC(1899, 11, 30)) / 86400000;
}

function monthDifference(first, last) {
  if (!first || !last) return null;
  return (Number(last.slice(0, 4)) - Number(first.slice(0, 4))) * 12 + Number(last.slice(5, 7)) - Number(first.slice(5, 7));
}

function monthList(first, last) {
  const count = monthDifference(first, last) + 1;
  if (!Number.isInteger(count) || count < 1 || count > 16300) throw createHttpError('عدد أعمدة الشهور يتجاوز حدود Excel', 422);
  const start = Number(first.slice(0, 4)) * 12 + Number(first.slice(5, 7)) - 1;
  return Array.from({ length: count }, (_, index) => {
    const current = start + index;
    return `${Math.floor(current / 12)}-${String(current % 12 + 1).padStart(2, '0')}`;
  });
}

function lastInstallment(value, count) {
  if (!value || !count) return null;
  const date = new Date(Date.UTC(Number(value.slice(0, 4)), Number(value.slice(5, 7)) + Number(count) - 2, 1));
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(Number(value.slice(8, 10)), lastDay));
  return date.toISOString().slice(0, 10);
}

function cellXml(column, row, value, style = '0') {
  const address = `${columnName(column)}${row}`;
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) throw createHttpError('توجد قيمة رقمية غير صالحة للتصدير', 422);
    return `<c r="${address}" s="${style}"><v>${value}</v></c>`;
  }
  if (String(value).length > 32767) throw createHttpError(`المحتوى في الخلية ${address} أطول من حد Excel؛ لم يتم اختصار البيانات`, 422);
  return `<c r="${address}" s="${style}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(value)}</t></is></c>`;
}

function saleValues(sale, months, today) {
  const monthly = numeric(sale.monthly_installment);
  const overdue = numeric(sale.overdue_amount);
  const paid = numeric(sale.total_paid);
  const count = numeric(sale.installments_count);
  const duration = monthDifference(sale.first_installment_date, today);
  return [sale.invoice_number, sale.customer_code, dateNumber(sale.delivery_date), sale.branch_name,
    sale.status, numeric(sale.due_day), monthly, sale.customer_name, sale.guarantor_names,
    sale.customer_phones, sale.guarantor_phones, sale.area, sale.housing_type, sale.item_details,
    count, dateNumber(sale.first_installment_date), dateNumber(lastInstallment(sale.first_installment_date, count)),
    null, numeric(sale.cash_price), numeric(sale.total_amount), numeric(sale.down_payment),
    monthly === null || count === null || paid === null ? null : Math.max(0, monthly * count - paid),
    numeric(sale.discount_amount), numeric(sale.remaining_amount), paid, overdue,
    duration === null ? null : Math.max(0, duration + 1), numeric(sale.due_installments), null,
    monthly > 0 && overdue !== null ? Math.ceil(overdue / monthly) : null,
    null, numeric(sale.monthly_payments?.[today.slice(0, 7)] ?? 0), null, overdue,
    ...months.map(month => numeric(sale.monthly_payments?.[month] ?? 0)),
    sale.follow_up_owner, sale.notes, null, overdue === null ? null : Math.round(overdue)];
}

function paymentValues(payment) {
  const ordinal = monthDifference(payment.first_installment_date, payment.payment_month);
  return [payment.collection_branch_name, dateNumber(payment.payment_date), payment.receipt_number,
    payment.invoice_number, payment.customer_code, payment.customer_name, payment.guarantor_names,
    payment.payment_method === 'كاش' ? numeric(payment.amount) : 0,
    payment.payment_method === 'فودافون كاش' ? numeric(payment.amount) : 0,
    numeric(payment.monthly_installment) > 0 ? Math.ceil(Number(payment.overdue_amount) / Number(payment.monthly_installment)) : null,
    numeric(payment.monthly_installment), numeric(payment.overdue_amount), numeric(payment.remaining_amount),
    payment.branch_name, ordinal === null || ordinal < 0 ? null : ordinal + 1,
    numeric(payment.installments_count), null];
}

function additionalValues(sale) {
  return [null, dateNumber(sale.delivery_date), null, sale.invoice_number, sale.customer_code,
    sale.customer_name, sale.guarantor_names, null, null, numeric(sale.down_payment),
    numeric(sale.monthly_installment), numeric(sale.overdue_amount), sale.branch_name,
    null, numeric(sale.installments_count)];
}

module.exports = { escapeXml, columnName, columnIndex, numeric, dateNumber, monthDifference, monthList, cellXml, saleValues, paymentValues, additionalValues };
