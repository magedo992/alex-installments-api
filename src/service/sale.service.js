const { createSaleCoreService } = require('./sales/sale-core.service');
const { createSalePaymentService } = require('./sales/sale-payment.service');
const { createSaleCollectionService } = require('./sales/sale-collection.service');

/**
 * Facade composing the sales domain services (core, payments, collections)
 * while preserving the single createSaleService(pool) contract.
 */
function createSaleService(pool) {
  return {
    ...createSaleCoreService(pool),
    ...createSalePaymentService(pool),
    ...createSaleCollectionService(pool),
  };
}

module.exports = {
  createSaleService,
};
