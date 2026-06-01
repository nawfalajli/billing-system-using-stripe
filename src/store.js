const fs = require('node:fs/promises');
const path = require('node:path');

function createDefaultState() {
  const timestamp = new Date().toISOString();

  return {
    meta: {
      version: 1,
      createdAt: timestamp,
      updatedAt: timestamp
    },
    counters: {
      customer: 0,
      product: 0,
      invoice: 0,
      payment: 0
    },
    customers: [],
    products: [],
    invoices: [],
    payments: [],
    stripeSessions: [],
    stripeEvents: []
  };
}

function normalizeState(state) {
  const fallback = createDefaultState();
  const normalized = {
    meta: {
      version: Number(state?.meta?.version) || fallback.meta.version,
      createdAt: state?.meta?.createdAt || fallback.meta.createdAt,
      updatedAt: state?.meta?.updatedAt || fallback.meta.updatedAt
    },
    counters: {
      customer: Number(state?.counters?.customer) || 0,
      product: Number(state?.counters?.product) || 0,
      invoice: Number(state?.counters?.invoice) || 0,
      payment: Number(state?.counters?.payment) || 0
    },
    customers: Array.isArray(state?.customers) ? state.customers : [],
    products: Array.isArray(state?.products) ? state.products : [],
    invoices: Array.isArray(state?.invoices) ? state.invoices : [],
    payments: Array.isArray(state?.payments) ? state.payments : [],
    stripeSessions: Array.isArray(state?.stripeSessions) ? state.stripeSessions : [],
    stripeEvents: Array.isArray(state?.stripeEvents) ? state.stripeEvents : []
  };

  return normalized;
}

class JsonStore {
  constructor(filePath) {
    this.filePath = filePath;
    this.state = null;
    this.ready = this.load();
  }

  async load() {
    await fs.mkdir(path.dirname(this.filePath), { recursive: true });

    try {
      const raw = await fs.readFile(this.filePath, 'utf8');
      this.state = normalizeState(JSON.parse(raw));
    } catch (error) {
      if (error.code !== 'ENOENT') {
        throw error;
      }

      this.state = createDefaultState();
      await this.save();
    }
  }

  async save() {
    if (!this.state) {
      throw new Error('Store is not loaded.');
    }

    this.state.meta.updatedAt = new Date().toISOString();
    await fs.writeFile(this.filePath, `${JSON.stringify(this.state, null, 2)}\n`, 'utf8');
  }

  async read() {
    await this.ready;
    return structuredClone(this.state);
  }

  async update(mutator) {
    await this.ready;

    const draft = structuredClone(this.state);
    const result = await mutator(draft);
    this.state = draft;
    await this.save();

    return result;
  }
}

module.exports = {
  JsonStore,
  createDefaultState,
  normalizeState
};
