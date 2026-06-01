const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { JsonStore } = require('../src/store');
const {
  createCustomerRecord,
  createInvoiceRecord,
  getInvoiceRecord
} = require('../src/billing');
const {
  buildCheckoutSessionParams,
  processStripeWebhookEvent,
  listStripeSessionsRecord,
  verifyStripeWebhookSignature
} = require('../src/stripe');

async function createTempStore() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'billing-stripe-'));
  const filePath = path.join(dir, 'data.json');
  return new JsonStore(filePath);
}

test('builds Stripe checkout session params from an invoice', async () => {
  const store = await createTempStore();

  const customer = await createCustomerRecord(store, {
    name: 'Acme Corp'
  });

  const invoice = await createInvoiceRecord(store, {
    customerId: customer.id,
    currency: 'USD',
    items: [
      {
        description: 'Consulting',
        quantity: 1,
        unitPrice: 120,
        taxRate: 0
      }
    ]
  });

  const payload = buildCheckoutSessionParams({
    invoice,
    customer,
    origin: 'http://localhost:3000'
  });

  assert.equal(payload.amountMinor, 12000);
  assert.equal(payload.params.get('mode'), 'payment');
  assert.equal(payload.params.get('line_items[0][price_data][unit_amount]'), '12000');
  assert.match(payload.params.get('success_url'), /\{CHECKOUT_SESSION_ID\}/);
});

test('verifies Stripe webhook signatures and records checkout payments once', async () => {
  const secret = 'whsec_test_secret';
  const payload = JSON.stringify({
    id: 'evt_test_checkout_completed',
    type: 'checkout.session.completed',
    data: {
      object: {
        id: 'cs_test_123',
        status: 'complete',
        payment_status: 'paid',
        currency: 'usd',
        amount_total: 12000,
        payment_intent: 'pi_test_123',
        metadata: {
          invoice_id: 'invoice_000001',
          customer_id: 'customer_000001'
        }
      }
    }
  });
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = crypto
    .createHmac('sha256', secret)
    .update(`${timestamp}.${payload}`, 'utf8')
    .digest('hex');
  const header = `t=${timestamp},v1=${signature}`;

  const verified = verifyStripeWebhookSignature(payload, header, secret);

  assert.equal(verified.timestamp, timestamp);

  const store = await createTempStore();

  const customer = await createCustomerRecord(store, {
    name: 'Acme Corp'
  });

  const invoice = await createInvoiceRecord(store, {
    customerId: customer.id,
    currency: 'USD',
    items: [
      {
        description: 'Consulting',
        quantity: 1,
        unitPrice: 120,
        taxRate: 0
      }
    ]
  });

  const event = JSON.parse(payload);
  event.data.object.metadata.invoice_id = invoice.id;
  event.data.object.metadata.customer_id = customer.id;

  const firstResult = await processStripeWebhookEvent(store, event);
  const updatedInvoice = await getInvoiceRecord(store, invoice.id);
  const stripeSessions = await listStripeSessionsRecord(store);

  assert.equal(firstResult.handled, true);
  assert.equal(firstResult.paymentRecorded, true);
  assert.equal(updatedInvoice.status, 'PAID');
  assert.equal(updatedInvoice.paymentCount, 1);
  assert.equal(stripeSessions.length, 1);
  assert.equal(stripeSessions[0].paymentStatus, 'paid');

  const duplicateResult = await processStripeWebhookEvent(store, event);
  const updatedInvoiceAgain = await getInvoiceRecord(store, invoice.id);
  const duplicateSessions = await listStripeSessionsRecord(store);

  assert.equal(duplicateResult.duplicate, true);
  assert.equal(updatedInvoiceAgain.paymentCount, 1);
  assert.equal(duplicateSessions.length, 1);
});
