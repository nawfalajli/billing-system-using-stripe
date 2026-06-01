const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../src/store');
const {
  createCustomerRecord,
  createProductRecord,
  createInvoiceRecord,
  createPaymentRecord,
  getDashboardSummary
} = require('../src/billing');

async function createTempStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billing-system-'));
  const filePath = path.join(dir, 'data.json');
  return new JsonStore(filePath);
}

test('creates an invoice and computes totals correctly', async () => {
  const store = await createTempStore();

  const customer = await createCustomerRecord(store, {
    name: 'Acme Corp',
    email: 'billing@acme.com'
  });

  const product = await createProductRecord(store, {
    name: 'Consulting Session',
    price: 50,
    currency: 'USD',
    taxRate: 20
  });

  const invoice = await createInvoiceRecord(store, {
    customerId: customer.id,
    currency: 'USD',
    items: [
      {
        productId: product.id,
        description: 'Consulting Session',
        quantity: 2
      }
    ]
  });

  assert.equal(invoice.subtotal, 100);
  assert.equal(invoice.taxTotal, 20);
  assert.equal(invoice.total, 120);
  assert.equal(invoice.status, 'UNPAID');

  const afterFirstPayment = await createPaymentRecord(store, invoice.id, {
    amount: 60,
    method: 'card'
  });

  assert.equal(afterFirstPayment.status, 'PARTIALLY_PAID');
  assert.equal(afterFirstPayment.balanceDue, 60);

  const afterSecondPayment = await createPaymentRecord(store, invoice.id, {
    amount: 60,
    method: 'card'
  });

  assert.equal(afterSecondPayment.status, 'PAID');
  assert.equal(afterSecondPayment.balanceDue, 0);
});

test('reports dashboard totals by currency', async () => {
  const store = await createTempStore();

  const customer = await createCustomerRecord(store, {
    name: 'Blue Studio'
  });

  await createInvoiceRecord(store, {
    customerId: customer.id,
    currency: 'USD',
    items: [
      {
        description: 'Design work',
        quantity: 1,
        unitPrice: 100,
        taxRate: 10
      }
    ]
  });

  const summary = await getDashboardSummary(store);

  assert.equal(summary.counts.customers, 1);
  assert.equal(summary.counts.invoices, 1);
  assert.equal(summary.currencyTotals[0].currency, 'USD');
  assert.equal(summary.currencyTotals[0].totalBilled, 110);
});
