const path = require('node:path');
const { readFile } = require('node:fs/promises');
const { createWriteStream } = require('node:fs');
const { Readable, Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const archiver = require('archiver');
const unzipper = require('unzipper');
const { normalizeArabic } = require('../../lib/arabic');
const { createHttpError } = require('../sales/sale.helpers');
const { columnName, columnIndex, monthList, dateNumber, cellXml, escapeXml, saleValues, paymentValues, additionalValues } = require('./export-cells');

const TEMPLATE_DIRECTORY = path.join(__dirname, '../../../assets/templates');
let templatePromise;

async function loadTemplate() {
  if (!templatePromise) {
    templatePromise = (async () => {
      const manifest = JSON.parse(await readFile(path.join(TEMPLATE_DIRECTORY, 'eslah-template.json'), 'utf8'));
      const directory = await unzipper.Open.file(path.join(TEMPLATE_DIRECTORY, 'eslah-template.xlsm'));
      const sheets = [];
      for (const config of manifest.sheets) {
        const entry = directory.files.find(file => file.path === config.part);
        const table = directory.files.find(file => file.path === config.table_part);
        if (!entry || !table || entry.uncompressedSize > 4 * 1024 * 1024 || table.uncompressedSize > 512 * 1024) {
          throw new Error('Invalid export template');
        }
        const xml = (await entry.buffer()).toString('utf8');
        const start = /<sheetData\b[^>]*>/.exec(xml);
        const end = xml.indexOf('</sheetData>');
        if (!start || end < start.index) throw new Error('Invalid worksheet template');
        const rows = [...xml.slice(start.index + start[0].length, end).matchAll(/<row\b[^>]*(?:\/>|>[\s\S]*?<\/row>)/g)]
          .map(match => match[0]).filter(row => Number(/\br="(\d+)"/.exec(row)[1]) <= config.header_row);
        sheets.push({ ...config, prefix: xml.slice(0, start.index + start[0].length), suffix: xml.slice(end), rows, tableXml: (await table.buffer()).toString('utf8') });
      }
      return { manifest, directory, sheets };
    })().catch(error => { templatePromise = undefined; throw error; });
  }
  return templatePromise;
}

function createLayout(manifest, metadata) {
  const first = [manifest.first_month, metadata.first_payment_month?.slice(0, 7)].filter(Boolean).sort()[0];
  const last = [manifest.last_month, metadata.last_payment_month?.slice(0, 7)].filter(Boolean).sort().at(-1);
  const months = monthList(first, last);
  const originalMonths = monthList(manifest.first_month, manifest.last_month);
  const monthIndices = new Map(months.map((month, index) => [month, 35 + index]));
  const originalIndices = new Map(originalMonths.map((month, index) => [month, 35 + index]));
  const delta = months.length - originalMonths.length;
  const mapColumn = column => column < 35 ? column : column <= 140 ? monthIndices.get(originalMonths[column - 35]) : column + delta;
  return { months, originalMonths, monthIndices, originalIndices, delta, mapColumn };
}

function resizeReferences(xml, sheet, layout, lastRow) {
  return xml.replace(/\b(ref|sqref)="([^"]+)"/g, (match, attribute, value) => {
    const resized = value.replace(/([A-Z]+)(\d+):([A-Z]+)(\d+)/g, (range, left, top, right, bottom) => {
      const firstColumn = sheet.role === 'sales' ? layout.mapColumn(columnIndex(left)) : columnIndex(left);
      const lastColumn = sheet.role === 'sales' ? layout.mapColumn(columnIndex(right)) : columnIndex(right);
      const endRow = Number(bottom) > sheet.header_row ? lastRow : Number(bottom);
      return `${columnName(firstColumn)}${Math.min(Number(top), endRow)}:${columnName(lastColumn)}${endRow}`;
    });
    return `${attribute}="${resized}"`;
  });
}

function resizeColumns(prefix, layout) {
  if (!layout.delta) return prefix;
  return prefix.replace(/<cols>([\s\S]*?)<\/cols>/, (match, content) => {
    const columns = [];
    let monthAttributes = '';
    for (const entry of content.matchAll(/<col\b([^>]*)\/>/g)) {
      const minimum = Number(/\bmin="(\d+)"/.exec(entry[1])[1]);
      const maximum = Number(/\bmax="(\d+)"/.exec(entry[1])[1]);
      const attributes = entry[1].replace(/\s*\b(?:min|max)="\d+"/g, '');
      if (minimum <= 140 && maximum >= 140) monthAttributes = attributes.replace(/\s*hidden="[^"]*"/g, '');
      for (const [start, end] of [[1, 34], [35, 140], [141, 16384]]) {
        const left = Math.max(minimum, start);
        const right = Math.min(maximum, end);
        if (left > right) continue;
        const mappedLeft = layout.mapColumn(left);
        const mappedRight = Math.min(16384, layout.mapColumn(right));
        if (mappedLeft <= mappedRight) columns.push({ left: mappedLeft, right: mappedRight, attributes });
      }
    }
    const before = layout.monthIndices.get(layout.originalMonths[0]) - 35;
    const after = layout.months.length - layout.originalMonths.length - before;
    if (before) columns.push({ left: 35, right: 34 + before, attributes: monthAttributes });
    if (after) columns.push({ left: 141 + before, right: 140 + before + after, attributes: monthAttributes });
    return '<cols>' + columns.sort((left, right) => left.left - right.left)
      .map(column => `<col min="${column.left}" max="${column.right}"${column.attributes}/>`).join('') + '</cols>';
  });
}

function headerOverrides(sheet, metadata, totals, collections, monthTotals, layout) {
  const overrides = new Map();
  const put = (address, value) => overrides.set(address, value);
  if (sheet.role === 'sales') {
    put('A1', dateNumber(metadata.today));
    for (const [address, field] of Object.entries({ T2: 'total_amount', U2: 'down_payment', V2: 'before_discount', W2: 'discount_amount', X2: 'remaining_amount', Y2: 'total_paid', Z2: 'overdue_amount', AH2: 'overdue_amount' })) {
      if (totals[field] !== undefined) put(address, Number(totals[field]));
    }
    for (const month of layout.months) put(`${columnName(layout.monthIndices.get(month))}3`, Number(monthTotals.get(month) ?? 0));
    put('AE3', Number(monthTotals.get(metadata.today.slice(0, 7)) ?? 0));
  } else if (sheet.role === 'additional') {
    put('K2', Number(totals.down_payment ?? 0));
    put('J3', Number(totals.down_payment ?? 0));
  } else {
    const month = metadata.today.slice(0, 7);
    const next = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
    put('Q1', dateNumber(`${month}-01`));
    put('Q2', dateNumber(next));
    const sum = predicate => collections.filter(predicate).reduce((total, entry) => total + Number(entry.month_total), 0);
    const cash = collections.filter(entry => entry.payment_method === 'كاش').reduce((total, entry) => total + Number(entry.total), 0);
    const vodafone = collections.filter(entry => entry.payment_method === 'فودافون كاش').reduce((total, entry) => total + Number(entry.total), 0);
    put('I5', cash); put('J5', vodafone); put('L5', cash + vodafone);
    for (const [index, branch] of ['ريتاج', 'الحمد', 'الإصلاح', 'العالميه'].entries()) {
      const column = columnName(12 + index);
      put(`${column}2`, sum(entry => entry.payment_method === 'كاش' && normalizeArabic(entry.collection_branch_name ?? '') === normalizeArabic(branch)));
      put(`${column}3`, sum(entry => entry.payment_method === 'كاش' && normalizeArabic(entry.branch_name ?? '') === normalizeArabic(branch)));
      put(`${column}4`, sum(entry => entry.payment_method === 'فودافون كاش' && normalizeArabic(entry.collection_branch_name ?? '') === normalizeArabic(branch)));
    }
    put('K2', sum(entry => entry.payment_method === 'كاش'));
    put('K3', sum(entry => entry.payment_method === 'كاش'));
    put('K4', sum(entry => entry.payment_method === 'فودافون كاش'));
    put('H2', 0);
  }
  return overrides;
}

function headerRows(sheet, layout, overrides) {
  const rows = new Map(sheet.rows.map(row => [Number(/\br="(\d+)"/.exec(row)[1]), row]));
  for (const address of overrides.keys()) {
    const row = Number(/\d+$/.exec(address)[0]);
    if (!rows.has(row)) rows.set(row, `<row r="${row}"></row>`);
  }
  return [...rows].sort(([left], [right]) => left - right).map(([rowNumber, xml]) => {
    const cells = new Map();
    for (const match of xml.matchAll(/<c\b[^>]*(?:\/>|>[\s\S]*?<\/c>)/g)) {
      const address = /\br="([A-Z]+)\d+"/.exec(match[0]);
      const column = columnIndex(address[1]);
      const mapped = sheet.role === 'sales' ? layout.mapColumn(column) : column;
      cells.set(mapped, match[0].replace(/\br="[A-Z]+(\d+)"/, `r="${columnName(mapped)}$1"`));
    }
    if (sheet.role === 'sales' && [4, 5, 6].includes(rowNumber)) {
      for (const month of layout.months) {
        if (layout.originalIndices.has(month)) continue;
        const column = layout.monthIndices.get(month);
        const lastDay = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).toISOString().slice(0, 10);
        const value = rowNumber === 6 ? `${month}-01` : dateNumber(rowNumber === 4 ? `${month}-01` : lastDay);
        const style = rowNumber === 6 ? sheet.headers['140'].style : sheet.body_styles['3'];
        cells.set(column, cellXml(column, rowNumber, value, style));
      }
    }
    for (const [address, value] of overrides) {
      if (Number(/\d+$/.exec(address)[0]) !== rowNumber) continue;
      const column = columnIndex(/^[A-Z]+/.exec(address)[0]);
      const old = cells.get(column) ?? '';
      const style = /\bs="([^"]+)"/.exec(old)?.[1] ?? '0';
      cells.set(column, cellXml(column, rowNumber, value, style));
    }
    const attributes = /^<row\b([^>]*?)(?:\/>|>)/.exec(xml)[1];
    return `<row${attributes}>${[...cells].sort(([left], [right]) => left - right).map(([, value]) => value).join('')}</row>`;
  }).join('');
}

function stylesFor(sheet, layout) {
  if (sheet.role !== 'sales') return sheet.body_styles;
  const styles = {};
  for (const [column, style] of Object.entries(sheet.body_styles)) styles[layout.mapColumn(Number(column))] = style;
  for (const month of layout.months) styles[layout.monthIndices.get(month)] = sheet.body_styles[layout.originalIndices.get(month) ?? 140] ?? '0';
  return styles;
}

function rowXml(sheet, rowNumber, values, styles) {
  const start = sheet.role === 'payments' ? 2 : 1;
  const attributes = Object.entries(sheet.body_attributes).map(([key, value]) => ` ${key}="${escapeXml(value)}"`).join('');
  const cells = values.map((value, index) => {
    const column = start + index;
    return cellXml(column, rowNumber, value, styles[column] ?? '0') || `<c r="${columnName(column)}${rowNumber}" s="${styles[column] ?? '0'}"/>`;
  }).join('');
  return `<row r="${rowNumber}"${attributes}>${cells}</row>`;
}

function sheetBounds(sheet, metadata) {
  const count = Number(metadata[`${sheet.role === 'payment_details' ? 'payments' : sheet.role}_count`]);
  if (!Number.isSafeInteger(count) || count < 0) throw new Error('Invalid export row count');
  const lastDataRow = sheet.header_row + Math.max(1, count);
  const lastRow = lastDataRow + (sheet.role === 'payments' ? 1 : 0);
  if (lastRow > 1048576) throw createHttpError('عدد الصفوف يتجاوز حد Excel؛ لم يتم اختصار البيانات', 422);
  return { count, lastDataRow, lastRow };
}

async function* generateSheet(sheet, context) {
  const { metadata, layout, rowsFor, signal, totals, collections, monthTotals } = context;
  const bounds = sheetBounds(sheet, metadata);
  let prefix = resizeReferences(sheet.prefix, sheet, layout, bounds.lastRow);
  if (sheet.role === 'sales') prefix = resizeColumns(prefix, layout);
  const styles = stylesFor(sheet, layout);
  yield prefix;
  yield headerRows(sheet, layout, headerOverrides(sheet, metadata, totals, collections, monthTotals, layout));
  let count = 0;
  for await (const entry of rowsFor(sheet.role)) {
    signal.throwIfAborted();
    context.checkMemory?.();
    let values;
    if (sheet.role === 'sales') values = saleValues(entry, layout.months, metadata.today);
    else if (sheet.role === 'payments') values = paymentValues(entry);
    else values = additionalValues(entry);
    count++;
    yield rowXml(sheet, sheet.header_row + count, values, styles);
  }
  if (count !== bounds.count) throw new Error('Export row counts do not match the snapshot');
  if (!count) yield rowXml(sheet, sheet.header_row + 1, [], styles);
  if (sheet.role === 'payments') {
    const cash = collections.filter(entry => entry.payment_method === 'كاش').reduce((total, entry) => total + Number(entry.total), 0);
    const vodafone = collections.filter(entry => entry.payment_method === 'فودافون كاش').reduce((total, entry) => total + Number(entry.total), 0);
    yield rowXml(sheet, bounds.lastRow, [null, null, null, null, null, 'الإجمالي', null, cash, vodafone], styles);
  }
  yield resizeReferences(sheet.suffix, sheet, layout, bounds.lastRow);
}

function tableXml(sheet, metadata, layout) {
  const { lastDataRow, lastRow } = sheetBounds(sheet, metadata);
  const firstColumn = sheet.role === 'payments' ? 'B' : 'A';
  const lastColumn = sheet.role === 'sales' ? columnName(144 + layout.delta) : sheet.role === 'payments' ? 'R' : 'O';
  let xml = resizeReferences(sheet.tableXml, sheet, layout, lastRow).replace(/(<table\b[^>]*\bref=")[^"]+"/, `$1${firstColumn}${sheet.header_row}:${lastColumn}${lastRow}"`)
    .replace(/(<autoFilter\b[^>]*\bref=")[^"]+"/, `$1${firstColumn}${sheet.header_row}:${lastColumn}${lastDataRow}"`);
  if (sheet.role === 'sales' && layout.delta) {
    const columns = [...xml.matchAll(/<tableColumn\b[^>]*(?:\/>|>[\s\S]*?<\/tableColumn>)/g)].map(match => match[0]);
    let nextId = Math.max(...columns.map(column => Number(/\bid="(\d+)"/.exec(column)[1]))) + 1;
    const months = layout.months.map(month => {
      const index = layout.originalIndices.get(month);
      if (index) return columns[index - 1];
      return `<tableColumn id="${nextId++}" name="${month}-01" dataDxfId="52"/>`;
    });
    const updated = [...columns.slice(0, 34), ...months, ...columns.slice(140)];
    xml = xml.replace(/<tableColumns\b[^>]*>[\s\S]*?<\/tableColumns>/, `<tableColumns count="${updated.length}">${updated.join('')}</tableColumns>`);
  }
  return xml;
}

const supplementalSheets = [
  { role: 'customers', name: 'العملاء', part: 'xl/worksheets/sheet4.xml',
    headers: ['معرف العميل', 'كود العميل', 'اسم العميل', 'الهواتف', 'العناوين', 'مستوى المخاطر', 'ملاحظات العميل'],
    values: row => [String(row.id), row.customer_code, row.name, row.phones, row.addresses, row.risk_level, row.general_note] },
  { role: 'payment_details', name: 'تفاصيل الأقساط', part: 'xl/worksheets/sheet5.xml',
    headers: ['معرف الدفعة', 'رقم الفاتورة', 'رقم الإيصال', 'كود العميل', 'اسم العميل', 'المبلغ', 'تاريخ الدفع', 'شهر القسط', 'طريقة الدفع', 'فرع التحصيل', 'فرع العميل', 'ملاحظات'],
    values: row => [String(row.id), row.invoice_number, row.receipt_number, row.customer_code, row.customer_name,
      Number(row.amount), dateNumber(row.payment_date), dateNumber(row.payment_month), row.payment_method,
      row.collection_branch_name, row.branch_name, row.notes], dateColumns: [7, 8] },
];

async function* generateSupplement(sheet, context) {
  const count = Number(context.metadata[`${sheet.role === 'customers' ? 'customers' : 'payments'}_count`]);
  if (!Number.isSafeInteger(count) || count < 0 || count + 1 > 1048576) throw createHttpError('عدد الصفوف يتجاوز حد Excel؛ لم يتم اختصار البيانات', 422);
  const lastColumn = columnName(sheet.headers.length);
  yield `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:${lastColumn}${count + 1}"/><sheetViews><sheetView workbookViewId="0" rightToLeft="1"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><sheetFormatPr defaultRowHeight="25"/><cols><col min="1" max="${sheet.headers.length}" width="24" customWidth="1"/></cols><sheetData><row r="1" ht="32" customHeight="1">${sheet.headers.map((v, i) => cellXml(i + 1, 1, v, '29')).join('')}</row>`;
  let rows = 0;
  for await (const row of context.rowsFor(sheet.role)) {
    context.signal.throwIfAborted();
    context.checkMemory?.();
    rows++;
    yield `<row r="${rows + 1}">${sheet.values(row).map((v, i) => cellXml(i + 1, rows + 1, v, sheet.dateColumns?.includes(i + 1) ? '34' : '37')).join('')}</row>`;
  }
  if (rows !== count) throw new Error('Export row counts do not match the snapshot');
  yield `</sheetData><autoFilter ref="A1:${lastColumn}${rows + 1}"/><pageMargins left="0.3" right="0.3" top="0.5" bottom="0.5" header="0.2" footer="0.2"/></worksheet>`;
}

async function writePackage(filePath, context, maxBytes) {
  const template = await loadTemplate();
  const layout = createLayout(template.manifest, context.metadata);
  const output = createWriteStream(filePath, { flags: 'wx', mode: 0o600, highWaterMark: 65536 });
  const archive = archiver('zip', { zlib: { level: 1 }, highWaterMark: 65536 });
  let bytes = 0;
  const limit = new Transform({ transform(chunk, encoding, callback) {
    bytes += chunk.length;
    callback(bytes > maxBytes ? createHttpError('حجم التصدير يتجاوز الحد المسموح؛ لم يتم اختصار البيانات', 413) : null, chunk);
  } });
  const writing = pipeline(archive, limit, output, { signal: context.signal });
  writing.catch(() => {});
  archive.on('warning', error => archive.destroy(error));
  const abort = () => { archive.abort(); archive.destroy(context.signal.reason); };
  context.signal.addEventListener('abort', abort, { once: true });
  try {
    context.signal.throwIfAborted();
    for (const entry of template.directory.files) {
      if (entry.type === 'Directory') continue;
      const sheet = template.sheets.find(candidate => candidate.part === entry.path);
      const table = template.sheets.find(candidate => candidate.table_part === entry.path);
      if (sheet) archive.append(Readable.from(generateSheet(sheet, { ...context, layout }), { objectMode: false, highWaterMark: 65536 }), { name: entry.path });
      else if (table) archive.append(tableXml(table, context.metadata, layout), { name: entry.path });
      else if (['xl/workbook.xml', 'xl/_rels/workbook.xml.rels', '[Content_Types].xml'].includes(entry.path)) {
        let xml = (await entry.buffer()).toString('utf8');
        for (const [index, extra] of supplementalSheets.entries()) {
          const id = `rId${8 + index}`;
          if (entry.path === 'xl/workbook.xml') xml = xml.replace('</sheets>', `<sheet name="${escapeXml(extra.name)}" sheetId="${100 + index}" r:id="${id}"/></sheets>`);
          else if (entry.path === 'xl/_rels/workbook.xml.rels') xml = xml.replace('</Relationships>', `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="${extra.part.slice(3)}"/></Relationships>`);
          else xml = xml.replace('</Types>', `<Override PartName="/${extra.part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
        }
        archive.append(xml, { name: entry.path });
      } else archive.append(entry.stream(), { name: entry.path });
    }
    for (const sheet of supplementalSheets) archive.append(Readable.from(generateSupplement(sheet, context), { objectMode: false, highWaterMark: 65536 }), { name: sheet.part });
    await Promise.all([archive.finalize(), writing]);
    return { bytes, months: layout.months.length };
  } catch (error) {
    archive.abort();
    archive.destroy(error);
    await writing.catch(() => {});
    throw error;
  } finally {
    context.signal.removeEventListener('abort', abort);
  }
}

module.exports = { writePackage, loadTemplate, createLayout, tableXml };
