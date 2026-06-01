class BillingError extends Error {
  constructor(message, statusCode = 400, details = null) {
    super(message);
    this.name = 'BillingError';
    this.statusCode = statusCode;
    this.details = details;
  }
}

function nowIso() {
  return new Date().toISOString();
}

function roundMoney(value) {
  return Math.round((Number(value) + Number.EPSILON) * 100) / 100;
}

function normalizeText(value, field, options = {}) {
  const {
    required = true,
    minLength = 1,
    maxLength = 200
  } = options;

  if (value == null || value === '') {
    if (required) {
      throw new BillingError(`${field} is required.`, 400, { field });
    }

    return null;
  }

  if (typeof value !== 'string') {
    throw new BillingError(`${field} must be a string.`, 400, { field });
  }

  const normalized = value.trim();

  if (normalized.length < minLength) {
    throw new BillingError(`${field} must be at least ${minLength} characters long.`, 400, { field });
  }

  if (normalized.length > maxLength) {
    throw new BillingError(`${field} must be at most ${maxLength} characters long.`, 400, { field });
  }

  return normalized;
}

function normalizeOptionalText(value, field, options = {}) {
  return normalizeText(value, field, { ...options, required: false });
}

function normalizeEmail(value) {
  const email = normalizeOptionalText(value, 'email', { maxLength: 254 });

  if (!email) {
    return null;
  }

  const cleaned = email.toLowerCase();

  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    throw new BillingError('email must be a valid email address.', 400, { field: 'email' });
  }

  return cleaned;
}

function normalizeCurrency(value) {
  const currency = normalizeText(value ?? 'USD', 'currency', { minLength: 3, maxLength: 3 }).toUpperCase();

  if (!/^[A-Z]{3}$/.test(currency)) {
    throw new BillingError('currency must be a 3-letter ISO code.', 400, { field: 'currency' });
  }

  return currency;
}

function normalizeMoney(value, field, options = {}) {
  const { min = 0, allowZero = true } = options;
  const numeric = Number(value);

  if (!Number.isFinite(numeric)) {
    throw new BillingError(`${field} must be a number.`, 400, { field });
  }

  if (numeric < min || (!allowZero && numeric === 0)) {
    throw new BillingError(
      `${field} must be ${allowZero ? 'greater than or equal to' : 'greater than'} ${min}.`,
      400,
      { field }
    );
  }

  return roundMoney(numeric);
}

function normalizePercent(value, field = 'taxRate') {
  const numeric = Number(value ?? 0);

  if (!Number.isFinite(numeric)) {
    throw new BillingError(`${field} must be a number.`, 400, { field });
  }

  if (numeric < 0 || numeric > 100) {
    throw new BillingError(`${field} must be between 0 and 100.`, 400, { field });
  }

  return roundMoney(numeric);
}

function normalizeDate(value, field) {
  if (value == null || value === '') {
    return null;
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    throw new BillingError(`${field} must be a valid date.`, 400, { field });
  }

  return date.toISOString();
}

function nextId(data, type) {
  data.counters[type] = Number(data.counters[type] || 0) + 1;
  return `${type}_${String(data.counters[type]).padStart(6, '0')}`;
}

function findById(collection, id, label) {
  const entity = collection.find((item) => item.id === id);

  if (!entity) {
    throw new BillingError(`${label} not found.`, 404, { id });
  }

  return entity;
}

function listItemsByIds(collection, ids) {
  const wanted = new Set(ids);
  return collection.filter((item) => wanted.has(item.id));
}

function calculateLineItem(item, index) {
  const quantity = normalizeMoney(item.quantity, `items[${index}].quantity`, { min: 0.0001, allowZero: false });
  const unitPrice = normalizeMoney(item.unitPrice, `items[${index}].unitPrice`, { min: 0, allowZero: true });
  const taxRate = normalizePercent(item.taxRate ?? 0, `items[${index}].taxRate`);
  const lineSubtotal = roundMoney(quantity * unitPrice);
  const lineTax = roundMoney((lineSubtotal * taxRate) / 100);

  return {
    productId: item.productId || null,
    description: normalizeText(item.description, `items[${index}].description`, { maxLength: 250 }),
    quantity,
    unitPrice,
    taxRate,
    currency: normalizeCurrency(item.currency ?? 'USD'),
    lineSubtotal,
    lineTax,
    lineTotal: roundMoney(lineSubtotal + lineTax)
  };
}

function calculateInvoiceTotals(items, discount = 0) {
  const normalizedItems = items.map((item, index) => calculateLineItem(item, index));
  const subtotal = roundMoney(normalizedItems.reduce((sum, item) => sum + item.lineSubtotal, 0));
  const taxTotal = roundMoney(normalizedItems.reduce((sum, item) => sum + item.lineTax, 0));
  const discountAmount = normalizeMoney(discount, 'discount', { min: 0, allowZero: true });
  const total = roundMoney(Math.max(subtotal + taxTotal - discountAmount, 0));

  return {
    items: normalizedItems,
    subtotal,
    taxTotal,
    discount: discountAmount,
    total
  };
}

function resolveInvoiceStatus(invoice, payments) {
  const paidAmount = roundMoney(payments.reduce((sum, payment) => sum + payment.amount, 0));
  const rawBalance = roundMoney(invoice.total - paidAmount);
  const balanceDue = rawBalance > 0 ? rawBalance : 0;
  const creditBalance = rawBalance < 0 ? roundMoney(Math.abs(rawBalance)) : 0;
  const dueAt = invoice.dueDate ? new Date(invoice.dueDate).getTime() : null;
  const isOverdue = balanceDue > 0 && Number.isFinite(dueAt) && dueAt < Date.now();

  let status = 'UNPAID';

  if (creditBalance > 0) {
    status = 'OVERPAID';
  } else if (balanceDue <= 0 && paidAmount > 0) {
    status = 'PAID';
  } else if (isOverdue) {
    status = paidAmount > 0 ? 'OVERDUE' : 'OVERDUE';
  } else if (paidAmount > 0) {
    status = 'PARTIALLY_PAID';
  }

  return {
    paidAmount,
    balanceDue,
    creditBalance,
    status
  };
}

function serializeCustomer(customer) {
  return { ...customer };
}

function serializeProduct(product) {
  return { ...product };
}

function serializeInvoice(invoice, data, options = {}) {
  const { includePayments = true } = options;
  const customer = data.customers.find((entry) => entry.id === invoice.customerId) || null;
  const payments = listItemsByIds(data.payments, invoice.paymentIds || []);
  const paymentState = resolveInvoiceStatus(invoice, payments);

  return {
    id: invoice.id,
    customerId: invoice.customerId,
    customer: customer ? serializeCustomer(customer) : null,
    currency: invoice.currency,
    items: invoice.items.map((item) => ({ ...item })),
    subtotal: invoice.subtotal,
    taxTotal: invoice.taxTotal,
    discount: invoice.discount,
    total: invoice.total,
    paidAmount: paymentState.paidAmount,
    balanceDue: paymentState.balanceDue,
    creditBalance: paymentState.creditBalance,
    status: paymentState.status,
    issuedAt: invoice.issuedAt,
    dueDate: invoice.dueDate,
    notes: invoice.notes || null,
    paymentCount: payments.length,
    payments: includePayments ? payments.map((payment) => ({ ...payment })) : undefined
  };
}

function listCustomers(data) {
  return data.customers
    .slice()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((customer) => serializeCustomer(customer));
}

function listProducts(data) {
  return data.products
    .slice()
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt))
    .map((product) => serializeProduct(product));
}

function getCustomerById(data, id) {
  return serializeCustomer(findById(data.customers, id, 'Customer'));
}

function getProductById(data, id) {
  return serializeProduct(findById(data.products, id, 'Product'));
}

function listInvoices(data, filters = {}) {
  const customerId = filters.customerId ? String(filters.customerId) : null;
  const status = filters.status ? String(filters.status).trim().toUpperCase() : null;
  const limit = Number(filters.limit) > 0 ? Math.min(Number(filters.limit), 100) : null;

  const invoices = data.invoices
    .map((invoice) => serializeInvoice(invoice, data, { includePayments: false }))
    .filter((invoice) => {
      if (customerId && invoice.customerId !== customerId) {
        return false;
      }

      if (status && invoice.status !== status) {
        return false;
      }

      return true;
    })
    .sort((left, right) => right.issuedAt.localeCompare(left.issuedAt));

  return limit ? invoices.slice(0, limit) : invoices;
}

function getInvoiceById(data, id) {
  const invoice = findById(data.invoices, id, 'Invoice');
  return serializeInvoice(invoice, data, { includePayments: true });
}

function listPayments(data, filters = {}) {
  const limit = Number(filters.limit) > 0 ? Math.min(Number(filters.limit), 100) : null;
  const paymentEntries = data.payments
    .slice()
    .sort((left, right) => right.paidAt.localeCompare(left.paidAt))
    .map((payment) => {
      const invoice = data.invoices.find((entry) => entry.id === payment.invoiceId) || null;
      const customer = invoice ? data.customers.find((entry) => entry.id === invoice.customerId) || null : null;

      return {
        ...payment,
        invoiceStatus: invoice ? serializeInvoice(invoice, data, { includePayments: false }).status : null,
        customerId: customer ? customer.id : null,
        customerName: customer ? customer.name : null,
        invoiceTotal: invoice ? invoice.total : null
      };
    });

  return limit ? paymentEntries.slice(0, limit) : paymentEntries;
}

function createCustomer(data, input) {
  return {
    id: nextId(data, 'customer'),
    name: normalizeText(input?.name, 'name', { maxLength: 120 }),
    email: normalizeEmail(input?.email),
    phone: normalizeOptionalText(input?.phone, 'phone', { maxLength: 50 }),
    address: normalizeOptionalText(input?.address, 'address', { maxLength: 250 }),
    createdAt: nowIso()
  };
}

function createProduct(data, input) {
  return {
    id: nextId(data, 'product'),
    name: normalizeText(input?.name, 'name', { maxLength: 120 }),
    description: normalizeOptionalText(input?.description, 'description', { maxLength: 250 }),
    sku: normalizeOptionalText(input?.sku, 'sku', { maxLength: 80 }),
    price: normalizeMoney(input?.price, 'price', { min: 0, allowZero: true }),
    currency: normalizeCurrency(input?.currency ?? 'USD'),
    taxRate: normalizePercent(input?.taxRate ?? 0, 'taxRate'),
    active: input?.active !== undefined ? Boolean(input.active) : true,
    createdAt: nowIso()
  };
}

function createInvoice(data, input) {
  const customerId = normalizeText(input?.customerId, 'customerId', { maxLength: 50 });
  const customer = findById(data.customers, customerId, 'Customer');
  const rawItems = Array.isArray(input?.items) ? input.items : [];

  if (rawItems.length === 0) {
    throw new BillingError('items must contain at least one line item.', 400, { field: 'items' });
  }

  let invoiceCurrency = input?.currency ? normalizeCurrency(input.currency) : null;
  const normalizedItems = rawItems.map((rawItem, index) => {
    const productId = rawItem?.productId ? normalizeText(rawItem.productId, `items[${index}].productId`, { maxLength: 50 }) : null;
    const product = productId ? findById(data.products, productId, 'Product') : null;

    const description = product
      ? normalizeText(rawItem?.description ?? product.name, `items[${index}].description`, { maxLength: 250 })
      : normalizeText(rawItem?.description, `items[${index}].description`, { maxLength: 250 });

    const quantity = normalizeMoney(rawItem?.quantity, `items[${index}].quantity`, { min: 0.0001, allowZero: false });
    const unitPrice = product
      ? normalizeMoney(product.price, `product.price`, { min: 0, allowZero: true })
      : normalizeMoney(rawItem?.unitPrice, `items[${index}].unitPrice`, { min: 0, allowZero: true });
    const taxRate = product
      ? normalizePercent(product.taxRate ?? 0, `product.taxRate`)
      : normalizePercent(rawItem?.taxRate ?? 0, `items[${index}].taxRate`);
    const itemCurrency = product
      ? normalizeCurrency(product.currency)
      : normalizeCurrency(rawItem?.currency ?? invoiceCurrency ?? 'USD');

    if (!invoiceCurrency) {
      invoiceCurrency = itemCurrency;
    } else if (invoiceCurrency !== itemCurrency) {
      throw new BillingError('All invoice items must use the same currency.', 400, { field: 'currency' });
    }

    return {
      productId,
      description,
      quantity,
      unitPrice,
      taxRate,
      currency: itemCurrency
    };
  });

  const totals = calculateInvoiceTotals(normalizedItems, input?.discount ?? 0);
  const dueDate = normalizeDate(input?.dueDate, 'dueDate');
  const notes = normalizeOptionalText(input?.notes, 'notes', { maxLength: 500 });

  return {
    id: nextId(data, 'invoice'),
    customerId: customer.id,
    customerName: customer.name,
    currency: invoiceCurrency || 'USD',
    items: totals.items,
    subtotal: totals.subtotal,
    taxTotal: totals.taxTotal,
    discount: totals.discount,
    total: totals.total,
    dueDate,
    notes,
    issuedAt: nowIso(),
    paymentIds: []
  };
}

function normalizePaymentProvider(value) {
  const provider = normalizeOptionalText(value, 'provider', { maxLength: 40 }) || 'manual';

  if (!['manual', 'stripe'].includes(provider)) {
    throw new BillingError('provider must be either manual or stripe.', 400, { field: 'provider' });
  }

  return provider;
}

function buildPaymentEntity(data, invoiceId, input) {
  const invoice = findById(data.invoices, normalizeText(invoiceId, 'invoiceId', { maxLength: 50 }), 'Invoice');
  const amount = normalizeMoney(input?.amount, 'amount', { min: 0.01, allowZero: false });
  const currency = input?.currency ? normalizeCurrency(input.currency) : invoice.currency;

  if (currency !== invoice.currency) {
    throw new BillingError('Payment currency must match the invoice currency.', 400, {
      expected: invoice.currency,
      received: currency
    });
  }

  return {
    id: nextId(data, 'payment'),
    invoiceId: invoice.id,
    currency,
    amount,
    method: normalizeOptionalText(input?.method, 'method', { maxLength: 40 }) || 'cash',
    reference: normalizeOptionalText(input?.reference, 'reference', { maxLength: 80 }),
    provider: normalizePaymentProvider(input?.provider),
    providerReference: normalizeOptionalText(input?.providerReference, 'providerReference', { maxLength: 120 }),
    providerSessionId: normalizeOptionalText(input?.providerSessionId, 'providerSessionId', { maxLength: 120 }),
    providerPaymentIntentId: normalizeOptionalText(input?.providerPaymentIntentId, 'providerPaymentIntentId', { maxLength: 120 }),
    providerEventId: normalizeOptionalText(input?.providerEventId, 'providerEventId', { maxLength: 120 }),
    paidAt: nowIso()
  };
}

async function createCustomerRecord(store, input) {
  return store.update((data) => {
    const customer = createCustomer(data, input);
    data.customers.push(customer);
    return serializeCustomer(customer);
  });
}

async function createProductRecord(store, input) {
  return store.update((data) => {
    const product = createProduct(data, input);
    data.products.push(product);
    return serializeProduct(product);
  });
}

async function createInvoiceRecord(store, input) {
  return store.update((data) => {
    const invoice = createInvoice(data, input);
    data.invoices.push(invoice);
    return serializeInvoice(invoice, data, { includePayments: true });
  });
}

async function createPaymentRecord(store, invoiceId, input) {
  return store.update((data) => {
    const payment = buildPaymentEntity(data, invoiceId, input);
    data.payments.push(payment);

    const invoice = findById(data.invoices, payment.invoiceId, 'Invoice');
    invoice.paymentIds = Array.isArray(invoice.paymentIds) ? invoice.paymentIds : [];
    invoice.paymentIds.push(payment.id);

    return serializeInvoice(invoice, data, { includePayments: true });
  });
}

async function listCustomersRecord(store) {
  const data = await store.read();
  return listCustomers(data);
}

async function listProductsRecord(store) {
  const data = await store.read();
  return listProducts(data);
}

async function listInvoicesRecord(store, filters = {}) {
  const data = await store.read();
  return listInvoices(data, filters);
}

async function listPaymentsRecord(store, filters = {}) {
  const data = await store.read();
  return listPayments(data, filters);
}

async function getCustomerRecord(store, id) {
  const data = await store.read();
  return getCustomerById(data, id);
}

async function getProductRecord(store, id) {
  const data = await store.read();
  return getProductById(data, id);
}

async function getInvoiceRecord(store, id) {
  const data = await store.read();
  return getInvoiceById(data, id);
}

async function getDashboardSummary(store) {
  const data = await store.read();
  const invoices = data.invoices.map((invoice) => serializeInvoice(invoice, data, { includePayments: false }));
  const payments = listPayments(data);

  const statusCounts = invoices.reduce(
    (counts, invoice) => {
      const key = invoice.status.toLowerCase();
      counts[key] = (counts[key] || 0) + 1;
      return counts;
    },
    { unpaid: 0, partially_paid: 0, paid: 0, overdue: 0, overpaid: 0 }
  );

  const currencyMap = new Map();

  for (const invoice of invoices) {
    const existing = currencyMap.get(invoice.currency) || {
      currency: invoice.currency,
      invoiceCount: 0,
      revenue: 0,
      outstanding: 0,
      totalBilled: 0
    };

    existing.invoiceCount += 1;
    existing.totalBilled = roundMoney(existing.totalBilled + invoice.total);
    existing.outstanding = roundMoney(existing.outstanding + invoice.balanceDue);
    currencyMap.set(invoice.currency, existing);
  }

  for (const payment of payments) {
    const existing = currencyMap.get(payment.currency) || {
      currency: payment.currency,
      invoiceCount: 0,
      revenue: 0,
      outstanding: 0,
      totalBilled: 0
    };

    existing.revenue = roundMoney(existing.revenue + payment.amount);
    currencyMap.set(payment.currency, existing);
  }

  return {
    counts: {
      customers: data.customers.length,
      products: data.products.length,
      invoices: data.invoices.length,
      payments: data.payments.length
    },
    statusCounts,
    currencyTotals: Array.from(currencyMap.values()).sort((left, right) => left.currency.localeCompare(right.currency)),
    recentInvoices: invoices.slice(0, 5),
    recentPayments: payments.slice(0, 5)
  };
}

module.exports = {
  BillingError,
  roundMoney,
  calculateInvoiceTotals,
  resolveInvoiceStatus,
  createCustomerRecord,
  createProductRecord,
  createInvoiceRecord,
  createPaymentRecord,
  buildPaymentEntity,
  listCustomersRecord,
  listProductsRecord,
  listInvoicesRecord,
  listPaymentsRecord,
  getCustomerRecord,
  getProductRecord,
  getInvoiceRecord,
  getDashboardSummary
};
