const state = {
  summary: null,
  customers: [],
  products: [],
  invoices: [],
  payments: [],
  selectedInvoiceId: null
};

const elements = {};

const TEST_USER = {
  customer: {
    name: 'Stripe Test User',
    email: 'test.user@example.com',
    phone: '+1 555 0142',
    address: '77 Payment Lane, Test City, CA 90001'
  },
  product: {
    name: 'Stripe Test Consulting',
    description: 'Demo service for Stripe checkout testing',
    price: 100,
    currency: 'USD',
    taxRate: 20,
    sku: 'STRIPE-TEST-001'
  },
  invoice: {
    description: 'Stripe test invoice',
    quantity: 1,
    currency: 'USD',
    discount: 0,
    notes: 'Generated from the test user shortcut.'
  }
};

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (character) => {
    const map = {
      '&': '&amp;',
      '<': '&lt;',
      '>': '&gt;',
      '"': '&quot;',
      "'": '&#39;'
    };

    return map[character];
  });
}

function currencyFormatter(currency) {
  try {
    return new Intl.NumberFormat(undefined, {
      style: 'currency',
      currency
    });
  } catch {
    return null;
  }
}

function formatMoney(amount, currency = 'USD') {
  const formattedAmount = Number(amount || 0);
  const formatter = currencyFormatter(currency);

  if (formatter) {
    return formatter.format(formattedAmount);
  }

  return `${formattedAmount.toFixed(2)} ${currency}`;
}

function formatDate(value) {
  if (!value) {
    return '—';
  }

  const date = new Date(value);

  if (Number.isNaN(date.getTime())) {
    return value;
  }

  return date.toLocaleDateString(undefined, {
    year: 'numeric',
    month: 'short',
    day: 'numeric'
  });
}

function statusLabel(status) {
  const safe = String(status || 'default').toLowerCase();
  return `<span class="badge status-${safe}">${escapeHtml(String(status || 'Unknown').replace(/_/g, ' '))}</span>`;
}

async function requestJson(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options.headers || {})
    }
  });

  const payload = await response.json().catch(() => null);

  if (!response.ok) {
    const message = payload?.error || `Request failed with status ${response.status}`;
    throw new Error(message);
  }

  return payload;
}

function toast(message, kind = 'success') {
  elements.toast.textContent = message;
  elements.toast.className = `toast visible ${kind}`;

  window.clearTimeout(toast.hideTimer);
  toast.hideTimer = window.setTimeout(() => {
    elements.toast.className = 'toast';
  }, 2800);
}

function setServerStatus(text, kind = 'muted') {
  elements.serverStatus.textContent = text;
  elements.serverStatus.dataset.kind = kind;
}

function toInputDate(value) {
  if (!value) {
    return '';
  }

  const date = new Date(value);
  if (Number.isNaN(date.getTime())) {
    return '';
  }

  return date.toISOString().slice(0, 10);
}

function getFormData(form) {
  const formData = new FormData(form);
  return Object.fromEntries(formData.entries());
}

function setDefaultInvoiceDueDate() {
  const dueDateInput = elements.invoiceForm.querySelector('input[name="dueDate"]');
  const defaultDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
  dueDateInput.value = defaultDate.toISOString().slice(0, 10);
}

function setTestUserResult(message, kind = 'info') {
  elements.testUserResult.className = `test-user-result ${kind}`;
  elements.testUserResult.innerHTML = message;
}

function loadTestCustomerIntoForm() {
  elements.customerForm.querySelector('input[name="name"]').value = TEST_USER.customer.name;
  elements.customerForm.querySelector('input[name="email"]').value = TEST_USER.customer.email;
  elements.customerForm.querySelector('input[name="phone"]').value = TEST_USER.customer.phone;
  elements.customerForm.querySelector('textarea[name="address"]').value = TEST_USER.customer.address;
  toast('Test customer loaded into the form.');
  setTestUserResult(
    'The customer form is now prefilled with the Stripe test profile. You can edit it or create it as-is.',
    'info'
  );
}

function findTestCustomer() {
  return state.customers.find((customer) => customer.email === TEST_USER.customer.email) || null;
}

function findTestProduct() {
  return state.products.find((product) => product.sku === TEST_USER.product.sku) || null;
}

async function createTestBillingSet() {
  setTestUserResult('Creating the Stripe test billing set...', 'info');

  try {
    const customer =
      findTestCustomer() ||
      (await requestJson('/api/customers', {
        method: 'POST',
        body: JSON.stringify(TEST_USER.customer)
      }));

    const product =
      findTestProduct() ||
      (await requestJson('/api/products', {
        method: 'POST',
        body: JSON.stringify(TEST_USER.product)
      }));

    const invoice = await requestJson('/api/invoices', {
      method: 'POST',
      body: JSON.stringify({
        customerId: customer.id,
        currency: TEST_USER.invoice.currency,
        discount: TEST_USER.invoice.discount,
        dueDate: toInputDate(Date.now() + 14 * 24 * 60 * 60 * 1000),
        notes: TEST_USER.invoice.notes,
        items: [
          {
            productId: product.id,
            description: TEST_USER.invoice.description,
            quantity: TEST_USER.invoice.quantity
          }
        ]
      })
    });

    let message = `Created invoice <strong>${escapeHtml(invoice.id)}</strong> for <strong>${escapeHtml(customer.name)}</strong>.`;

    try {
      const checkout = await requestJson(`/api/invoices/${encodeURIComponent(invoice.id)}/stripe/checkout-session`, {
        method: 'POST',
        body: '{}'
      });

      message += ` <a href="${escapeHtml(checkout.stripe.url)}" target="_blank" rel="noreferrer">Open Stripe checkout</a>.`;
      setTestUserResult(message, 'success');
      toast(`Stripe checkout session ready for ${invoice.id}.`);
    } catch (stripeError) {
      message += ` Stripe checkout could not be created: ${escapeHtml(stripeError.message)}.`;
      setTestUserResult(message, 'error');
      toast(stripeError.message, 'error');
    }

    await refreshData();
    state.selectedInvoiceId = invoice.id;
    const detailed = await requestJson(`/api/invoices/${encodeURIComponent(invoice.id)}`);
    renderInvoiceDetails(detailed);
  } catch (error) {
    setTestUserResult(`Could not create the test user flow: ${escapeHtml(error.message)}`, 'error');
    toast(error.message, 'error');
  }
}

function renderSummary(summary) {
  const cards = [
    {
      label: 'Customers',
      value: summary.counts.customers,
      note: 'People or companies on file'
    },
    {
      label: 'Products',
      value: summary.counts.products,
      note: 'Billable items and services'
    },
    {
      label: 'Invoices',
      value: summary.counts.invoices,
      note: `${summary.statusCounts.overdue} overdue`
    },
    {
      label: 'Payments',
      value: summary.counts.payments,
      note: `${summary.statusCounts.paid} fully paid`
    }
  ];

  elements.summaryCards.innerHTML = cards
    .map(
      (card, index) => `
        <article class="stat" style="animation-delay:${index * 60}ms">
          <span>${escapeHtml(card.label)}</span>
          <strong>${escapeHtml(card.value)}</strong>
          <small>${escapeHtml(card.note)}</small>
        </article>
      `
    )
    .join('');

  if (summary.currencyTotals.length === 0) {
    elements.currencyTotals.innerHTML = '<div class="empty-state">No invoices or payments yet.</div>';
    return;
  }

  elements.currencyTotals.innerHTML = summary.currencyTotals
    .map(
      (row) => `
        <div class="currency-row">
          <strong>${escapeHtml(row.currency)}</strong>
          <div class="invoice-amounts">
            <span class="muted">Billed</span>
            <strong>${escapeHtml(formatMoney(row.totalBilled, row.currency))}</strong>
          </div>
          <div class="invoice-amounts">
            <span class="muted">Revenue</span>
            <strong>${escapeHtml(formatMoney(row.revenue, row.currency))}</strong>
          </div>
          <div class="invoice-amounts">
            <span class="muted">Outstanding</span>
            <strong>${escapeHtml(formatMoney(row.outstanding, row.currency))}</strong>
          </div>
        </div>
      `
    )
    .join('');
}

function renderCustomerSelects() {
  const customerOptions = state.customers.length
    ? state.customers
        .map(
          (customer) => `
            <option value="${escapeHtml(customer.id)}">${escapeHtml(customer.name)}${customer.email ? ` • ${escapeHtml(customer.email)}` : ''}</option>
          `
        )
        .join('')
    : '<option value="">Add a customer first</option>';

  elements.invoiceCustomerSelect.innerHTML = customerOptions;

  const invoiceOptions = state.invoices.length
    ? state.invoices
        .map(
          (invoice) => `
            <option value="${escapeHtml(invoice.id)}">${escapeHtml(invoice.id)} • ${escapeHtml(invoice.customer?.name || 'Unknown')} • ${escapeHtml(formatMoney(invoice.balanceDue, invoice.currency))} due</option>
          `
        )
        .join('')
    : '<option value="">Create an invoice first</option>';

  elements.paymentInvoiceSelect.innerHTML = invoiceOptions;
}

function renderProductSelect() {
  const options = ['<option value="">Custom line item</option>']
    .concat(
      state.products.map(
        (product) => `
          <option value="${escapeHtml(product.id)}">${escapeHtml(product.name)} • ${escapeHtml(formatMoney(product.price, product.currency))}</option>
        `
      )
    )
    .join('');

  elements.invoiceProductSelect.innerHTML = options;
}

function renderCustomersTable() {
  if (state.customers.length === 0) {
    elements.customersTableBody.innerHTML = '<tr><td colspan="3" class="muted">No customers yet.</td></tr>';
    return;
  }

  elements.customersTableBody.innerHTML = state.customers
    .map(
      (customer) => `
        <tr>
          <td>${escapeHtml(customer.name)}</td>
          <td>${escapeHtml(customer.email || '—')}</td>
          <td>${escapeHtml(customer.phone || '—')}</td>
        </tr>
      `
    )
    .join('');
}

function renderProductsTable() {
  if (state.products.length === 0) {
    elements.productsTableBody.innerHTML = '<tr><td colspan="3" class="muted">No products yet.</td></tr>';
    return;
  }

  elements.productsTableBody.innerHTML = state.products
    .map(
      (product) => `
        <tr>
          <td>
            <strong>${escapeHtml(product.name)}</strong><br />
            <span class="muted">${escapeHtml(product.description || 'No description')}</span>
          </td>
          <td>${escapeHtml(formatMoney(product.price, product.currency))}</td>
          <td>${escapeHtml(product.taxRate.toFixed(2))}%</td>
        </tr>
      `
    )
    .join('');
}

function renderInvoicesTable() {
  if (state.invoices.length === 0) {
    elements.invoicesTableBody.innerHTML = '<tr><td colspan="6" class="muted">No invoices yet.</td></tr>';
    return;
  }

  elements.invoicesTableBody.innerHTML = state.invoices
    .map(
      (invoice) => `
        <tr>
          <td>${escapeHtml(invoice.id)}</td>
          <td>${escapeHtml(invoice.customer?.name || 'Unknown')}</td>
          <td>${escapeHtml(formatMoney(invoice.total, invoice.currency))}</td>
          <td>${escapeHtml(formatMoney(invoice.balanceDue, invoice.currency))}</td>
          <td>${statusLabel(invoice.status)}</td>
          <td>
            <button class="link-button" data-action="view-invoice" data-invoice-id="${escapeHtml(invoice.id)}">View</button>
          </td>
        </tr>
      `
    )
    .join('');
}

function renderPaymentsTable() {
  if (state.payments.length === 0) {
    elements.paymentsTableBody.innerHTML = '<tr><td colspan="6" class="muted">No payments recorded yet.</td></tr>';
    return;
  }

  elements.paymentsTableBody.innerHTML = state.payments
    .map(
      (payment) => `
        <tr>
          <td>${escapeHtml(payment.id)}</td>
          <td>${escapeHtml(payment.invoiceId)}</td>
          <td>${escapeHtml(payment.customerName || '—')}</td>
          <td>${escapeHtml(formatMoney(payment.amount, payment.currency))}</td>
          <td>${escapeHtml(String(payment.method || '').replace(/_/g, ' '))}</td>
          <td>${escapeHtml(formatDate(payment.paidAt))}</td>
        </tr>
      `
    )
    .join('');
}

function renderInvoiceDetails(invoice) {
  if (!invoice) {
    elements.invoiceDetails.innerHTML = '<div class="details-empty">Select an invoice to see its line items and payment history.</div>';
    return;
  }

  const lineItems = invoice.items
    .map(
      (item) => `
        <tr>
          <td>${escapeHtml(item.description)}</td>
          <td>${escapeHtml(item.quantity.toFixed(2))}</td>
          <td>${escapeHtml(formatMoney(item.unitPrice, invoice.currency))}</td>
          <td>${escapeHtml(formatMoney(item.lineTax, invoice.currency))}</td>
          <td>${escapeHtml(formatMoney(item.lineTotal, invoice.currency))}</td>
        </tr>
      `
    )
    .join('');

  const payments = (invoice.payments || [])
    .map(
      (payment) => `
        <tr>
          <td>${escapeHtml(payment.id)}</td>
          <td>${escapeHtml(formatMoney(payment.amount, payment.currency))}</td>
          <td>${escapeHtml(payment.method.replace(/_/g, ' '))}</td>
          <td>${escapeHtml(formatDate(payment.paidAt))}</td>
        </tr>
      `
    )
    .join('');

  elements.invoiceDetails.innerHTML = `
    <div class="invoice-details">
      <div class="detail-grid">
        <div class="detail-box">
          <span>Invoice</span>
          <strong>${escapeHtml(invoice.id)}</strong>
        </div>
        <div class="detail-box">
          <span>Customer</span>
          <strong>${escapeHtml(invoice.customer?.name || 'Unknown')}</strong>
        </div>
        <div class="detail-box">
          <span>Status</span>
          <strong>${statusLabel(invoice.status)}</strong>
        </div>
      </div>

      <div class="detail-grid">
        <div class="detail-box">
          <span>Total</span>
          <strong>${escapeHtml(formatMoney(invoice.total, invoice.currency))}</strong>
        </div>
        <div class="detail-box">
          <span>Paid</span>
          <strong>${escapeHtml(formatMoney(invoice.paidAmount, invoice.currency))}</strong>
        </div>
        <div class="detail-box">
          <span>Balance due</span>
          <strong>${escapeHtml(formatMoney(invoice.balanceDue, invoice.currency))}</strong>
        </div>
      </div>

      <div class="detail-box">
        <span>Timeline</span>
        <div class="invoice-amounts">
          <strong>Issued ${escapeHtml(formatDate(invoice.issuedAt))}</strong>
          <strong>Due ${escapeHtml(formatDate(invoice.dueDate))}</strong>
          <strong>Notes ${escapeHtml(invoice.notes || 'None')}</strong>
        </div>
      </div>

      <div>
        <h3>Line items</h3>
        <div class="table-wrap">
          <table class="line-items">
            <thead>
              <tr>
                <th>Description</th>
                <th>Qty</th>
                <th>Unit</th>
                <th>Tax</th>
                <th>Total</th>
              </tr>
            </thead>
            <tbody>${lineItems}</tbody>
          </table>
        </div>
      </div>

      <div>
        <h3>Payments</h3>
        <div class="table-wrap">
          <table class="line-items">
            <thead>
              <tr>
                <th>Payment</th>
                <th>Amount</th>
                <th>Method</th>
                <th>Date</th>
              </tr>
            </thead>
            <tbody>${payments || '<tr><td colspan="4" class="muted">No payments yet.</td></tr>'}</tbody>
          </table>
        </div>
      </div>
    </div>
  `;
}

function syncState(payload) {
  state.summary = payload.summary;
  state.customers = payload.customers;
  state.products = payload.products;
  state.invoices = payload.invoices;
  state.payments = payload.payments;
}

async function refreshData() {
  const [summary, customers, products, invoices, payments] = await Promise.all([
    requestJson('/api/summary'),
    requestJson('/api/customers'),
    requestJson('/api/products'),
    requestJson('/api/invoices'),
    requestJson('/api/payments?limit=25')
  ]);

  syncState({ summary, customers, products, invoices, payments });

  renderSummary(summary);
  renderCustomerSelects();
  renderProductSelect();
  renderCustomersTable();
  renderProductsTable();
  renderInvoicesTable();
  renderPaymentsTable();

  if (state.selectedInvoiceId) {
    const selected = state.invoices.find((invoice) => invoice.id === state.selectedInvoiceId);
    if (selected) {
      const fullInvoice = await requestJson(`/api/invoices/${encodeURIComponent(selected.id)}`);
      renderInvoiceDetails(fullInvoice);
      return;
    }
  }

  if (state.invoices.length > 0) {
    state.selectedInvoiceId = state.invoices[0].id;
    const fullInvoice = await requestJson(`/api/invoices/${encodeURIComponent(state.selectedInvoiceId)}`);
    renderInvoiceDetails(fullInvoice);
  } else {
    renderInvoiceDetails(null);
  }
}

function setFormDefaults() {
  setDefaultInvoiceDueDate();
  const invoiceProductSelect = elements.invoiceProductSelect;

  invoiceProductSelect.addEventListener('change', () => {
    const selected = state.products.find((product) => product.id === invoiceProductSelect.value);
    const description = elements.invoiceForm.querySelector('input[name="description"]');
    const quantity = elements.invoiceForm.querySelector('input[name="quantity"]');
    const unitPrice = elements.invoiceForm.querySelector('input[name="unitPrice"]');
    const taxRate = elements.invoiceForm.querySelector('input[name="taxRate"]');
    const currency = elements.invoiceForm.querySelector('input[name="currency"]');

    if (!selected) {
      return;
    }

    description.value = selected.name;
    quantity.value = 1;
    unitPrice.value = selected.price.toFixed(2);
    taxRate.value = selected.taxRate.toFixed(2);
    currency.value = selected.currency;
  });
}

function wireForms() {
  elements.customerForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = getFormData(elements.customerForm);

    try {
      await requestJson('/api/customers', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      elements.customerForm.reset();
      toast('Customer created.');
      await refreshData();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  elements.productForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = getFormData(elements.productForm);

    try {
      await requestJson('/api/products', {
        method: 'POST',
        body: JSON.stringify(data)
      });
      elements.productForm.reset();
      elements.productForm.querySelector('input[name="currency"]').value = 'USD';
      toast('Product created.');
      await refreshData();
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  elements.invoiceForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = getFormData(elements.invoiceForm);
    const productId = data.productId || '';

    const payload = {
      customerId: data.customerId,
      currency: data.currency,
      discount: data.discount,
      dueDate: data.dueDate || null,
      notes: data.notes || null,
      items: [
        {
          productId: productId || null,
          description: data.description,
          quantity: data.quantity,
          unitPrice: data.unitPrice,
          taxRate: data.taxRate
        }
      ]
    };

    try {
      const invoice = await requestJson('/api/invoices', {
        method: 'POST',
        body: JSON.stringify(payload)
      });

      elements.invoiceForm.reset();
      elements.invoiceProductSelect.value = '';
      elements.invoiceForm.querySelector('input[name="currency"]').value = 'USD';
      setDefaultInvoiceDueDate();
      toast(`Invoice ${invoice.id} created.`);
      await refreshData();
      state.selectedInvoiceId = invoice.id;
      const detailed = await requestJson(`/api/invoices/${encodeURIComponent(invoice.id)}`);
      renderInvoiceDetails(detailed);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  elements.paymentForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const data = getFormData(elements.paymentForm);

    try {
      const invoice = await requestJson(`/api/invoices/${encodeURIComponent(data.invoiceId)}`);
      const payment = await requestJson(`/api/invoices/${encodeURIComponent(data.invoiceId)}/payments`, {
        method: 'POST',
        body: JSON.stringify({
          amount: data.amount,
          method: data.method,
          reference: data.reference,
          currency: invoice.currency
        })
      });

      elements.paymentForm.reset();
      toast(`Payment recorded for ${payment.id}.`);
      await refreshData();
      state.selectedInvoiceId = data.invoiceId;
      const detailed = await requestJson(`/api/invoices/${encodeURIComponent(data.invoiceId)}`);
      renderInvoiceDetails(detailed);
    } catch (error) {
      toast(error.message, 'error');
    }
  });

  elements.invoicesTableBody.addEventListener('click', async (event) => {
    const button = event.target.closest('[data-action="view-invoice"]');

    if (!button) {
      return;
    }

    const invoiceId = button.dataset.invoiceId;
    state.selectedInvoiceId = invoiceId;

    try {
      const invoice = await requestJson(`/api/invoices/${encodeURIComponent(invoiceId)}`);
      renderInvoiceDetails(invoice);
    } catch (error) {
      toast(error.message, 'error');
    }
  });
}

function wireTestUserActions() {
  elements.loadTestCustomerButton.addEventListener('click', loadTestCustomerIntoForm);
  elements.createTestBillingButton.addEventListener('click', createTestBillingSet);
}

async function init() {
  elements.serverStatus = document.getElementById('serverStatus');
  elements.summaryCards = document.getElementById('summaryCards');
  elements.currencyTotals = document.getElementById('currencyTotals');
  elements.testUserResult = document.getElementById('testUserResult');
  elements.loadTestCustomerButton = document.getElementById('loadTestCustomerButton');
  elements.createTestBillingButton = document.getElementById('createTestBillingButton');
  elements.customerForm = document.getElementById('customerForm');
  elements.productForm = document.getElementById('productForm');
  elements.invoiceForm = document.getElementById('invoiceForm');
  elements.paymentForm = document.getElementById('paymentForm');
  elements.invoiceCustomerSelect = document.getElementById('invoiceCustomerSelect');
  elements.invoiceProductSelect = document.getElementById('invoiceProductSelect');
  elements.paymentInvoiceSelect = document.getElementById('paymentInvoiceSelect');
  elements.customersTableBody = document.getElementById('customersTableBody');
  elements.productsTableBody = document.getElementById('productsTableBody');
  elements.invoicesTableBody = document.getElementById('invoicesTableBody');
  elements.paymentsTableBody = document.getElementById('paymentsTableBody');
  elements.invoiceDetails = document.getElementById('invoiceDetails');
  elements.toast = document.getElementById('toast');

  setServerStatus('Checking...', 'muted');
  setTestUserResult('Ready to load the Stripe test profile or create a sample billing set.', 'info');
  setFormDefaults();
  wireForms();
  wireTestUserActions();

  try {
    await requestJson('/api/health');
    setServerStatus('Online', 'success');
    await refreshData();
  } catch (error) {
    setServerStatus('Offline', 'error');
    toast(error.message, 'error');
  }
}

document.addEventListener('DOMContentLoaded', init);
