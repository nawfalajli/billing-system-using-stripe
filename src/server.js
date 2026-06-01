const http = require('node:http');
const path = require('node:path');
const { JsonStore } = require('./store');
const { createApp } = require('./app');

async function startServer(options = {}) {
  const port = Number(options.port || process.env.PORT || 3000);
  const dataFile = options.dataFile || process.env.BILLING_DATA_FILE || path.join(__dirname, '..', 'data', 'billing-data.json');
  const publicDir = options.publicDir || path.join(__dirname, 'static');
  const store = new JsonStore(dataFile);
  const handler = createApp({ store, publicDir });
  const server = http.createServer((req, res) => handler(req, res));

  await new Promise((resolve) => {
    server.listen(port, resolve);
  });

  return {
    server,
    store,
    port: server.address().port,
    url: `http://localhost:${server.address().port}`
  };
}

if (require.main === module) {
  startServer()
    .then(({ url }) => {
      console.log(`Billing system is running at ${url}`);
    })
    .catch((error) => {
      console.error(error);
      process.exitCode = 1;
    });
}

module.exports = {
  startServer
};
