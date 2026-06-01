const fs = require('node:fs/promises');
const path = require('node:path');
const {
  BillingError,
  createCustomerRecord,
  createProductRecord,
  createInvoiceRecord,
  createPaymentRecord,
  listCustomersRecord,
  listProductsRecord,
  listInvoicesRecord,
  listPaymentsRecord,
  getCustomerRecord,
  getProductRecord,
  getInvoiceRecord,
  getDashboardSummary
} = require('./billing');
const {
  createStripeCheckoutSession,
  recordStripeCheckoutSession,
  verifyStripeWebhookSignature,
  processStripeWebhookEvent,
  listStripeSessionsRecord,
  getStripeSessionRecord
} = require('./stripe');

const MIME_TYPES = {
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8'
};

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload, null, 2);
  res.writeHead(statusCode, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'"
  });
  res.end(body);
}

function sendText(res, statusCode, body, contentType = 'text/plain; charset=utf-8') {
  res.writeHead(statusCode, {
    'Content-Type': contentType,
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff'
  });
  res.end(body);
}

async function readJsonBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > 1_000_000) {
      throw new BillingError('Request body is too large.', 413);
    }

    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return {};
  }

  const raw = Buffer.concat(chunks).toString('utf8').trim();

  if (!raw) {
    return {};
  }

  try {
    return JSON.parse(raw);
  } catch {
    throw new BillingError('Request body must be valid JSON.', 400);
  }
}

async function readRawBody(req) {
  const chunks = [];
  let size = 0;

  for await (const chunk of req) {
    size += chunk.length;

    if (size > 1_000_000) {
      throw new BillingError('Request body is too large.', 413);
    }

    chunks.push(chunk);
  }

  if (chunks.length === 0) {
    return '';
  }

  return Buffer.concat(chunks).toString('utf8');
}

function getRequestOrigin(req) {
  const forwardedProto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim();
  const protocol = forwardedProto || 'http';
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || 'localhost:3000')
    .split(',')
    [0]
    .trim();

  return `${protocol}://${host}`;
}

async function serveStaticFile(res, filePath) {
  const extension = path.extname(filePath).toLowerCase();
  const contentType = MIME_TYPES[extension] || 'application/octet-stream';
  const body = await fs.readFile(filePath);

  res.writeHead(200, {
    'Content-Type': contentType,
    'Content-Length': body.length,
    'Cache-Control': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self'; script-src 'self'"
  });
  res.end(body);
}

function createApp({ store, publicDir }) {
  return async function handleRequest(req, res) {
    const requestUrl = new URL(req.url, 'http://localhost');
    const { pathname } = requestUrl;

    try {
      if (pathname === '/' || pathname === '/index.html') {
        return serveStaticFile(res, path.join(publicDir, 'index.html'));
      }

      if (pathname === '/styles.css' || pathname === '/app.js') {
        return serveStaticFile(res, path.join(publicDir, pathname.slice(1)));
      }

      if (!pathname.startsWith('/api/')) {
        return sendText(res, 404, 'Not found.');
      }

      if (req.method === 'GET' && pathname === '/api/health') {
        return sendJson(res, 200, {
          status: 'ok',
          service: 'billing-system-using-stripe',
          timestamp: new Date().toISOString()
        });
      }

      if (req.method === 'GET' && pathname === '/api/summary') {
        return sendJson(res, 200, await getDashboardSummary(store));
      }

      if (pathname === '/api/stripe/webhook' && req.method === 'POST') {
        const endpointSecret = process.env.STRIPE_WEBHOOK_SECRET;
        const rawBody = await readRawBody(req);
        const signature = req.headers['stripe-signature'];

        verifyStripeWebhookSignature(rawBody, signature, endpointSecret);

        let event;

        try {
          event = JSON.parse(rawBody);
        } catch {
          throw new BillingError('Stripe webhook payload must be valid JSON.', 400);
        }

        const result = await processStripeWebhookEvent(store, event);

        return sendJson(res, 200, {
          received: true,
          ...result
        });
      }

      if (pathname === '/api/stripe/sessions' && req.method === 'GET') {
        return sendJson(
          res,
          200,
          await listStripeSessionsRecord(store, {
            invoiceId: requestUrl.searchParams.get('invoiceId'),
            limit: requestUrl.searchParams.get('limit')
          })
        );
      }

      if (pathname.startsWith('/api/stripe/sessions/') && req.method === 'GET') {
        const sessionId = pathname.split('/').filter(Boolean)[3];
        return sendJson(res, 200, await getStripeSessionRecord(store, sessionId));
      }

      if (pathname === '/api/customers') {
        if (req.method === 'GET') {
          return sendJson(res, 200, await listCustomersRecord(store));
        }

        if (req.method === 'POST') {
          return sendJson(res, 201, await createCustomerRecord(store, await readJsonBody(req)));
        }
      }

      if (pathname.startsWith('/api/customers/')) {
        const customerId = pathname.split('/').filter(Boolean)[2];

        if (req.method === 'GET') {
          return sendJson(res, 200, await getCustomerRecord(store, customerId));
        }
      }

      if (pathname === '/api/products') {
        if (req.method === 'GET') {
          return sendJson(res, 200, await listProductsRecord(store));
        }

        if (req.method === 'POST') {
          return sendJson(res, 201, await createProductRecord(store, await readJsonBody(req)));
        }
      }

      if (pathname.startsWith('/api/products/')) {
        const productId = pathname.split('/').filter(Boolean)[2];

        if (req.method === 'GET') {
          return sendJson(res, 200, await getProductRecord(store, productId));
        }
      }

      if (pathname === '/api/invoices') {
        if (req.method === 'GET') {
          return sendJson(
            res,
            200,
            await listInvoicesRecord(store, {
              customerId: requestUrl.searchParams.get('customerId'),
              status: requestUrl.searchParams.get('status'),
              limit: requestUrl.searchParams.get('limit')
            })
          );
        }

        if (req.method === 'POST') {
          return sendJson(res, 201, await createInvoiceRecord(store, await readJsonBody(req)));
        }
      }

      if (pathname.startsWith('/api/invoices/')) {
        const parts = pathname.split('/').filter(Boolean);
        const invoiceId = parts[2];
        const action = parts[3];
        const subAction = parts[4];

        if (req.method === 'GET' && parts.length === 3) {
          return sendJson(res, 200, await getInvoiceRecord(store, invoiceId));
        }

        if (req.method === 'POST' && action === 'payments') {
          return sendJson(res, 201, await createPaymentRecord(store, invoiceId, await readJsonBody(req)));
        }

        if (req.method === 'POST' && action === 'stripe' && subAction === 'checkout-session') {
          const invoice = await getInvoiceRecord(store, invoiceId);
          const origin = getRequestOrigin(req);

          const checkout = await createStripeCheckoutSession({
            secretKey: process.env.STRIPE_SECRET_KEY,
            invoice,
            customer: invoice.customer,
            origin
          });

          const stripeSession = await recordStripeCheckoutSession(store, invoice, checkout.session, {
            successUrl: checkout.successUrl,
            cancelUrl: checkout.cancelUrl
          });

          return sendJson(res, 201, {
            ...stripeSession,
            stripe: {
              id: checkout.session.id,
              url: checkout.session.url,
              status: checkout.session.status,
              paymentStatus: checkout.session.payment_status,
              amountTotalMinor: checkout.session.amount_total,
              currency: checkout.session.currency
            }
          });
        }
      }

      if (pathname === '/api/payments' && req.method === 'GET') {
        return sendJson(
          res,
          200,
          await listPaymentsRecord(store, {
            limit: requestUrl.searchParams.get('limit')
          })
        );
      }

      return sendJson(res, 404, {
        error: 'Not found'
      });
    } catch (error) {
      if (error instanceof BillingError) {
        return sendJson(res, error.statusCode, {
          error: error.message,
          details: error.details
        });
      }

      console.error(error);
      return sendJson(res, 500, {
        error: 'An unexpected error occurred.'
      });
    }
  };
}

module.exports = {
  createApp
};
