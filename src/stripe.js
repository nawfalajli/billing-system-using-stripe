const crypto = require('node:crypto');
const { BillingError, buildPaymentEntity, roundMoney } = require('./billing');

const ZERO_DECIMAL_CURRENCIES = new Set([
  'BIF',
  'CLP',
  'DJF',
  'GNF',
  'JPY',
  'KMF',
  'KRW',
  'MGA',
  'PYG',
  'RWF',
  'UGX',
  'VND',
  'VUV',
  'XAF',
  'XOF',
  'XPF'
]);

function nowIso() {
  return new Date().toISOString();
}

function normalizeCurrencyCode(currency) {
  const normalized = String(currency || 'USD').trim().toUpperCase();

  if (!/^[A-Z]{3}$/.test(normalized)) {
    throw new BillingError('currency must be a 3-letter ISO code.', 400, { field: 'currency' });
  }

  return normalized;
}

function isZeroDecimalCurrency(currency) {
  return ZERO_DECIMAL_CURRENCIES.has(normalizeCurrencyCode(currency));
}

function toStripeMinorUnits(amount, currency) {
  const numeric = Number(amount);

  if (!Number.isFinite(numeric)) {
    throw new BillingError('amount must be a number.', 400, { field: 'amount' });
  }

  if (isZeroDecimalCurrency(currency)) {
    return Math.round(numeric);
  }

  return Math.round((numeric + Number.EPSILON) * 100);
}

function fromStripeMinorUnits(amount, currency) {
  const numeric = Number(amount);

  if (!Number.isFinite(numeric)) {
    throw new BillingError('amount must be a number.', 400, { field: 'amount' });
  }

  if (isZeroDecimalCurrency(currency)) {
    return roundMoney(numeric);
  }

  return roundMoney(numeric / 100);
}

function buildDefaultSuccessUrl(origin, invoiceId) {
  const base = String(origin || '').replace(/\/$/, '');
  return `${base}/?stripe=success&invoice_id=${encodeURIComponent(invoiceId)}&session_id={CHECKOUT_SESSION_ID}`;
}

function buildDefaultCancelUrl(origin, invoiceId) {
  const base = String(origin || '').replace(/\/$/, '');
  return `${base}/?stripe=cancelled&invoice_id=${encodeURIComponent(invoiceId)}`;
}

function buildCheckoutSessionParams({ invoice, customer, origin, successUrl, cancelUrl }) {
  if (!invoice) {
    throw new BillingError('invoice is required.', 400, { field: 'invoice' });
  }

  const amountMinor = toStripeMinorUnits(invoice.balanceDue, invoice.currency);

  if (amountMinor <= 0) {
    throw new BillingError('The invoice has no outstanding balance to collect with Stripe.', 400, {
      invoiceId: invoice.id
    });
  }

  const params = new URLSearchParams();
  const resolvedSuccessUrl = successUrl || buildDefaultSuccessUrl(origin, invoice.id);
  const resolvedCancelUrl = cancelUrl || buildDefaultCancelUrl(origin, invoice.id);

  params.set('mode', 'payment');
  params.set('success_url', resolvedSuccessUrl);
  params.set('cancel_url', resolvedCancelUrl);
  params.set('line_items[0][quantity]', '1');
  params.set('line_items[0][price_data][currency]', normalizeCurrencyCode(invoice.currency).toLowerCase());
  params.set('line_items[0][price_data][unit_amount]', String(amountMinor));
  params.set('line_items[0][price_data][product_data][name]', `Invoice ${invoice.id}`);
  params.set(
    'line_items[0][price_data][product_data][description]',
    `Payment for invoice ${invoice.id}${customer?.name ? ` for ${customer.name}` : ''}`
  );
  params.set('metadata[invoice_id]', invoice.id);
  params.set('metadata[customer_id]', invoice.customerId);
  params.set('metadata[source]', 'billing-system-using-stripe');
  params.set('payment_intent_data[metadata][invoice_id]', invoice.id);
  params.set('payment_intent_data[metadata][customer_id]', invoice.customerId);
  params.set('payment_intent_data[metadata][source]', 'billing-system-using-stripe');

  return {
    params,
    amountMinor,
    successUrl: resolvedSuccessUrl,
    cancelUrl: resolvedCancelUrl
  };
}

async function createStripeCheckoutSession({
  secretKey,
  invoice,
  customer,
  origin,
  successUrl,
  cancelUrl,
  fetchImpl = fetch
}) {
  if (!secretKey) {
    throw new BillingError('STRIPE_SECRET_KEY is not configured.', 503, {
      env: 'STRIPE_SECRET_KEY'
    });
  }

  const payload = buildCheckoutSessionParams({
    invoice,
    customer,
    origin,
    successUrl,
    cancelUrl
  });

  const response = await fetchImpl('https://api.stripe.com/v1/checkout/sessions', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secretKey}`,
      'Content-Type': 'application/x-www-form-urlencoded'
    },
    body: payload.params.toString()
  });

  const data = await response.json().catch(() => null);

  if (!response.ok) {
    const stripeError = data?.error || {};
    throw new BillingError(stripeError.message || 'Stripe checkout session creation failed.', 502, {
      type: stripeError.type || null,
      code: stripeError.code || null,
      param: stripeError.param || null
    });
  }

  return {
    session: data,
    amountMinor: payload.amountMinor,
    successUrl: payload.successUrl,
    cancelUrl: payload.cancelUrl
  };
}

function serializeStripeSession(session, data) {
  const invoice = data.invoices.find((entry) => entry.id === session.invoiceId) || null;
  const customer = invoice ? data.customers.find((entry) => entry.id === invoice.customerId) || null : null;

  return {
    ...session,
    amountTotal: session.amountTotalMinor == null ? null : fromStripeMinorUnits(session.amountTotalMinor, session.currency || invoice?.currency || 'USD'),
    invoice: invoice
      ? {
          id: invoice.id,
          customerId: invoice.customerId,
          customerName: customer ? customer.name : null,
          status: invoice.status || null,
          total: invoice.total || null,
          balanceDue: invoice.balanceDue || null
        }
      : null,
    customer: customer ? { ...customer } : null
  };
}

async function recordStripeCheckoutSession(store, invoice, session, extras = {}) {
  return store.update((data) => {
    data.stripeSessions = Array.isArray(data.stripeSessions) ? data.stripeSessions : [];
    const now = nowIso();
    const existing = data.stripeSessions.find((entry) => entry.id === session.id);
    const record = {
      id: session.id,
      invoiceId: invoice.id,
      customerId: invoice.customerId,
      checkoutUrl: session.url || null,
      status: session.status || 'open',
      paymentStatus: session.payment_status || 'unpaid',
      amountTotalMinor: session.amount_total ?? null,
      currency: normalizeCurrencyCode(session.currency || invoice.currency),
      paymentIntentId: session.payment_intent || null,
      successUrl: extras.successUrl || session.success_url || null,
      cancelUrl: extras.cancelUrl || session.cancel_url || null,
      createdAt: existing?.createdAt || now,
      updatedAt: now,
      fulfilledAt: existing?.fulfilledAt || null,
      lastEventId: existing?.lastEventId || null
    };

    if (existing) {
      Object.assign(existing, record);
    } else {
      data.stripeSessions.push(record);
    }

    return serializeStripeSession(record, data);
  });
}

async function listStripeSessionsRecord(store, filters = {}) {
  const data = await store.read();
  const invoiceId = filters.invoiceId ? String(filters.invoiceId) : null;
  const limit = Number(filters.limit) > 0 ? Math.min(Number(filters.limit), 100) : null;

  const sessions = data.stripeSessions
    .slice()
    .filter((session) => {
      if (invoiceId && session.invoiceId !== invoiceId) {
        return false;
      }

      return true;
    })
    .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
    .map((session) => serializeStripeSession(session, data));

  return limit ? sessions.slice(0, limit) : sessions;
}

async function getStripeSessionRecord(store, sessionId) {
  const data = await store.read();
  const session = data.stripeSessions.find((entry) => entry.id === sessionId);

  if (!session) {
    throw new BillingError('Stripe session not found.', 404, { id: sessionId });
  }

  return serializeStripeSession(session, data);
}

function verifyStripeWebhookSignature(rawBody, signatureHeader, endpointSecret, toleranceSeconds = 300) {
  if (!endpointSecret) {
    throw new BillingError('STRIPE_WEBHOOK_SECRET is not configured.', 503, {
      env: 'STRIPE_WEBHOOK_SECRET'
    });
  }

  if (!signatureHeader) {
    throw new BillingError('Missing Stripe-Signature header.', 400);
  }

  if (typeof rawBody !== 'string') {
    throw new BillingError('Webhook payload must be a raw string.', 400);
  }

  const parts = String(signatureHeader)
    .split(',')
    .map((segment) => segment.trim())
    .reduce((acc, segment) => {
      const index = segment.indexOf('=');

      if (index === -1) {
        return acc;
      }

      const key = segment.slice(0, index);
      const value = segment.slice(index + 1);

      if (!acc[key]) {
        acc[key] = [];
      }

      acc[key].push(value);
      return acc;
    }, {});

  const timestamp = parts.t?.[0];
  const signatures = parts.v1 || [];

  if (!timestamp || signatures.length === 0) {
    throw new BillingError('Stripe-Signature header is malformed.', 400);
  }

  const toleranceMs = Number(toleranceSeconds) * 1000;
  const timestampMs = Number(timestamp) * 1000;

  if (!Number.isFinite(timestampMs)) {
    throw new BillingError('Stripe-Signature timestamp is invalid.', 400);
  }

  if (toleranceMs >= 0 && Math.abs(Date.now() - timestampMs) > toleranceMs) {
    throw new BillingError('Stripe-Signature timestamp is outside the allowed tolerance.', 400, {
      toleranceSeconds
    });
  }

  const expectedSignature = crypto
    .createHmac('sha256', endpointSecret)
    .update(`${timestamp}.${rawBody}`, 'utf8')
    .digest('hex');

  const expectedBuffer = Buffer.from(expectedSignature, 'hex');
  const isMatch = signatures.some((candidate) => {
    try {
      const candidateBuffer = Buffer.from(candidate, 'hex');

      if (candidateBuffer.length !== expectedBuffer.length) {
        return false;
      }

      return crypto.timingSafeEqual(candidateBuffer, expectedBuffer);
    } catch {
      return false;
    }
  });

  if (!isMatch) {
    throw new BillingError('Stripe webhook signature verification failed.', 400);
  }

  return {
    timestamp: Number(timestamp),
    signature: expectedSignature
  };
}

function findStripeSession(data, sessionId) {
  return data.stripeSessions.find((entry) => entry.id === sessionId) || null;
}

function findInvoice(data, invoiceId) {
  return data.invoices.find((entry) => entry.id === invoiceId) || null;
}

function hasStripePayment(data, { sessionId, paymentIntentId, eventId }) {
  return data.payments.some((payment) => {
    if (payment.provider !== 'stripe') {
      return false;
    }

    if (eventId && payment.providerEventId === eventId) {
      return true;
    }

    if (sessionId && payment.providerSessionId === sessionId) {
      return true;
    }

    if (paymentIntentId && payment.providerPaymentIntentId === paymentIntentId) {
      return true;
    }

    return false;
  });
}

function markStripeEvent(data, event) {
  data.stripeEvents = Array.isArray(data.stripeEvents) ? data.stripeEvents : [];
  data.stripeEvents.push({
    id: event.id,
    type: event.type,
    createdAt: nowIso()
  });
}

function ensureStripeSessionRecord(data, sessionObject, event, now) {
  data.stripeSessions = Array.isArray(data.stripeSessions) ? data.stripeSessions : [];
  const sessionId = sessionObject.id;
  let sessionRecord = findStripeSession(data, sessionId);
  const invoiceId = sessionObject.metadata?.invoice_id || sessionObject.metadata?.invoiceId || sessionObject.client_reference_id || null;
  const currency = sessionObject.currency ? normalizeCurrencyCode(sessionObject.currency) : null;

  if (!sessionRecord) {
    sessionRecord = {
      id: sessionId,
      invoiceId,
      customerId: sessionObject.metadata?.customer_id || sessionObject.metadata?.customerId || null,
      checkoutUrl: sessionObject.url || null,
      status: sessionObject.status || 'open',
      paymentStatus: sessionObject.payment_status || 'unpaid',
      amountTotalMinor: sessionObject.amount_total ?? null,
      currency: currency,
      paymentIntentId: sessionObject.payment_intent || null,
      successUrl: sessionObject.success_url || null,
      cancelUrl: sessionObject.cancel_url || null,
      createdAt: now,
      updatedAt: now,
      fulfilledAt: null,
      lastEventId: event.id
    };

    data.stripeSessions.push(sessionRecord);
    return sessionRecord;
  }

  sessionRecord.invoiceId = sessionRecord.invoiceId || invoiceId;
  sessionRecord.customerId = sessionRecord.customerId || sessionObject.metadata?.customer_id || sessionObject.metadata?.customerId || null;
  sessionRecord.checkoutUrl = sessionRecord.checkoutUrl || sessionObject.url || null;
  sessionRecord.status = sessionObject.status || sessionRecord.status || 'open';
  sessionRecord.paymentStatus = sessionObject.payment_status || sessionRecord.paymentStatus || 'unpaid';
  sessionRecord.amountTotalMinor = sessionObject.amount_total ?? sessionRecord.amountTotalMinor ?? null;
  sessionRecord.currency = currency || sessionRecord.currency || null;
  sessionRecord.paymentIntentId = sessionObject.payment_intent || sessionRecord.paymentIntentId || null;
  sessionRecord.lastEventId = event.id;
  sessionRecord.updatedAt = now;

  return sessionRecord;
}

function createStripePaymentFromCheckoutSession(data, invoice, sessionRecord, sessionObject, event, now) {
  const amountMinor = sessionObject.amount_total ?? sessionRecord.amountTotalMinor ?? 0;
  const amount = fromStripeMinorUnits(amountMinor, invoice.currency);

  const payment = buildPaymentEntity(data, invoice.id, {
    amount,
    currency: invoice.currency,
    method: 'stripe_checkout',
    reference: sessionRecord.id,
    provider: 'stripe',
    providerReference: sessionRecord.id,
    providerSessionId: sessionRecord.id,
    providerPaymentIntentId: sessionRecord.paymentIntentId || sessionObject.payment_intent || null,
    providerEventId: event.id
  });

  data.payments.push(payment);
  invoice.paymentIds = Array.isArray(invoice.paymentIds) ? invoice.paymentIds : [];
  invoice.paymentIds.push(payment.id);
  sessionRecord.fulfilledAt = now;
  sessionRecord.paymentStatus = 'paid';
  sessionRecord.status = 'complete';

  return payment;
}

function createStripePaymentFromPaymentIntent(data, invoice, paymentIntent, event) {
  const amountMinor = paymentIntent.amount_received ?? paymentIntent.amount ?? 0;
  const amount = fromStripeMinorUnits(amountMinor, invoice.currency);

  const payment = buildPaymentEntity(data, invoice.id, {
    amount,
    currency: invoice.currency,
    method: 'stripe_payment_intent',
    reference: paymentIntent.id,
    provider: 'stripe',
    providerReference: paymentIntent.id,
    providerPaymentIntentId: paymentIntent.id,
    providerEventId: event.id
  });

  data.payments.push(payment);
  invoice.paymentIds = Array.isArray(invoice.paymentIds) ? invoice.paymentIds : [];
  invoice.paymentIds.push(payment.id);

  return payment;
}

async function processStripeWebhookEvent(store, event) {
  if (!event || typeof event !== 'object') {
    throw new BillingError('Stripe event payload is invalid.', 400);
  }

  if (!event.id || !event.type) {
    throw new BillingError('Stripe event is missing an id or type.', 400);
  }

  return store.update((data) => {
    data.stripeEvents = Array.isArray(data.stripeEvents) ? data.stripeEvents : [];

    if (data.stripeEvents.some((entry) => entry.id === event.id)) {
      return {
        eventId: event.id,
        type: event.type,
        duplicate: true,
        handled: false
      };
    }

    markStripeEvent(data, event);

    const now = nowIso();
    const object = event.data?.object || {};

    if (event.type === 'checkout.session.completed' || event.type === 'checkout.session.async_payment_succeeded') {
      const sessionRecord = ensureStripeSessionRecord(data, object, event, now);
      const invoiceId = sessionRecord.invoiceId || object.metadata?.invoice_id || object.metadata?.invoiceId || null;

      if (!invoiceId) {
        return {
          eventId: event.id,
          type: event.type,
          handled: true,
          sessionId: sessionRecord.id,
          invoiceId: null
        };
      }

      const invoice = findInvoice(data, invoiceId);

      if (!invoice) {
        throw new BillingError('Invoice not found for Stripe checkout session.', 404, {
          invoiceId
        });
      }

      const alreadyRecorded = hasStripePayment(data, {
        sessionId: sessionRecord.id,
        paymentIntentId: sessionRecord.paymentIntentId || object.payment_intent || null,
        eventId: event.id
      });

      if (event.type === 'checkout.session.completed' && object.payment_status !== 'paid') {
        return {
          eventId: event.id,
          type: event.type,
          handled: true,
          sessionId: sessionRecord.id,
          invoiceId: invoice.id,
          paymentRecorded: false,
          paymentStatus: object.payment_status || sessionRecord.paymentStatus || 'unpaid'
        };
      }

      if (alreadyRecorded) {
        sessionRecord.fulfilledAt = sessionRecord.fulfilledAt || now;
        sessionRecord.paymentStatus = 'paid';
        sessionRecord.status = 'complete';
        return {
          eventId: event.id,
          type: event.type,
          handled: true,
          sessionId: sessionRecord.id,
          invoiceId: invoice.id,
          paymentRecorded: false,
          alreadyRecorded: true
        };
      }

      const payment = createStripePaymentFromCheckoutSession(data, invoice, sessionRecord, object, event, now);

      return {
        eventId: event.id,
        type: event.type,
        handled: true,
        sessionId: sessionRecord.id,
        invoiceId: invoice.id,
        paymentRecorded: true,
        paymentId: payment.id
      };
    }

    if (event.type === 'checkout.session.expired') {
      const sessionRecord = ensureStripeSessionRecord(data, object, event, now);
      sessionRecord.status = 'expired';
      sessionRecord.paymentStatus = object.payment_status || sessionRecord.paymentStatus || 'unpaid';
      sessionRecord.updatedAt = now;

      return {
        eventId: event.id,
        type: event.type,
        handled: true,
        sessionId: sessionRecord.id,
        invoiceId: sessionRecord.invoiceId
      };
    }

    if (event.type === 'payment_intent.succeeded') {
      const invoiceId = object.metadata?.invoice_id || object.metadata?.invoiceId || null;

      if (!invoiceId) {
        return {
          eventId: event.id,
          type: event.type,
          handled: false,
          reason: 'missing_invoice_metadata'
        };
      }

      const invoice = findInvoice(data, invoiceId);

      if (!invoice) {
        throw new BillingError('Invoice not found for Stripe payment intent.', 404, {
          invoiceId
        });
      }

      if (hasStripePayment(data, { paymentIntentId: object.id, eventId: event.id })) {
        return {
          eventId: event.id,
          type: event.type,
          handled: true,
          invoiceId: invoice.id,
          paymentRecorded: false,
          alreadyRecorded: true
        };
      }

      const payment = createStripePaymentFromPaymentIntent(data, invoice, object, event);

      return {
        eventId: event.id,
        type: event.type,
        handled: true,
        invoiceId: invoice.id,
        paymentRecorded: true,
        paymentId: payment.id
      };
    }

    return {
      eventId: event.id,
      type: event.type,
      handled: false
    };
  });
}

module.exports = {
  ZERO_DECIMAL_CURRENCIES,
  toStripeMinorUnits,
  fromStripeMinorUnits,
  buildCheckoutSessionParams,
  createStripeCheckoutSession,
  recordStripeCheckoutSession,
  listStripeSessionsRecord,
  getStripeSessionRecord,
  verifyStripeWebhookSignature,
  processStripeWebhookEvent,
  buildDefaultSuccessUrl,
  buildDefaultCancelUrl
};
