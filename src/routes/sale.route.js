const express = require('express');
const { createSaleService } = require('../service/sale.service');
const { createSaleController } = require('../controller/sale.controller');
const { createSaleExportService } = require('../service/sale-export.service');
const { createSaleExportController } = require('../controller/sale-export.controller');
const { restrictTo } = require('../middlewares/auth.middleware');
const {
  validate,
  createSaleSchema,
  searchSalesSchema,
  saleDetailsParamsSchema,
  saleByInvoiceParamsSchema,
  recordPaymentSchema,
  recordPaymentByInvoiceSchema,
  updateSaleStatusSchema,
  dailySummarySchema,
  monthlySummarySchema,
  overdueSalesSchema,
  followUpSalesSchema,
  addNoteSchema,
  exportWorkbookSchema,
} = require('../middlewares/validate.middleware');

function createSaleRoutes(pool, protect, exportOptions = {}) {
  const router = express.Router();
  const service = createSaleService(pool);
  const controller = createSaleController(service);
  const exportController = createSaleExportController(createSaleExportService(pool, exportOptions));

  router.use(express.json());

  router.get('/', protect, validate(searchSalesSchema, 'query'), controller.search);
  router.post('/', protect, validate(createSaleSchema), controller.create);
  router.post('/payments', protect, validate(recordPaymentByInvoiceSchema), controller.recordPayment);
  router.post('/:id/payments', protect, validate(recordPaymentSchema), controller.recordPayment);
  router.patch('/:id/status', protect, restrictTo('admin', 'follow_up'), validate(updateSaleStatusSchema), controller.updateStatus);
  router.get('/daily-summary', protect, validate(dailySummarySchema, 'query'), controller.getDailySummary);
  router.get('/monthly-summary', protect, validate(monthlySummarySchema, 'query'), controller.getMonthlySummary);
  router.get('/overdue', protect, validate(overdueSalesSchema, 'query'), controller.getOverdue);
  router.get('/follow-up', protect, validate(followUpSalesSchema, 'query'), controller.getFollowUp);
  router.get('/export', protect, restrictTo('admin', 'accountant'), validate(exportWorkbookSchema, 'query'), exportController.download);
  router.get('/by-invoice/:invoice_number', protect, validate(saleByInvoiceParamsSchema, 'params'), controller.getOne);
  router.get('/:id', protect, validate(saleDetailsParamsSchema, 'params'), controller.getOne);
  router.post('/:id/notes', protect, validate(addNoteSchema), controller.addNote);

  return router;
}

module.exports = {
  createSaleRoutes,
};
