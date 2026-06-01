# Billing System using Stripe

This is a lightweight billing system built with Node.js, Stripe Checkout, and no external dependencies.

## What it includes

- Customer management
- Product management
- Invoice creation with tax and discount support
- Payment recording
- Stripe Checkout session creation
- Stripe webhook reconciliation
- Billing summary metrics
- A small browser dashboard
- JSON file persistence

## Run it

```bash
node src/server.js
```

Open `http://localhost:3000` in your browser.

## License

This project is licensed under the MIT License. That means other people can use it for personal or commercial projects, copy it, modify it, share it, and build on top of it, as long as they keep the copyright notice and license text.

See the full license in [LICENSE](<C:/Users/fezin/Documents/New project/LICENSE>).

## Stripe Setup

Set these environment variables before starting the server:

- `STRIPE_SECRET_KEY` - your Stripe secret key, used to create Checkout Sessions
- `STRIPE_WEBHOOK_SECRET` - the signing secret for your Stripe webhook endpoint

Optional environment variables:

- `PORT` - server port, defaults to `3000`
- `BILLING_DATA_FILE` - custom path for the JSON data file

For local webhook testing, Stripe CLI is the easiest option:

```bash
stripe listen --forward-to localhost:3000/api/stripe/webhook
```

## Tests

```bash
node --test
```

## API

- `GET /api/health`
- `GET /api/summary`
- `GET /api/customers`
- `POST /api/customers`
- `GET /api/products`
- `POST /api/products`
- `GET /api/invoices`
- `POST /api/invoices`
- `GET /api/invoices/:id`
- `POST /api/invoices/:id/payments`
- `POST /api/invoices/:id/stripe/checkout-session`
- `GET /api/payments`
- `GET /api/stripe/sessions`
- `GET /api/stripe/sessions/:id`
- `POST /api/stripe/webhook`

## Stripe Flow

1. Create a Stripe Checkout Session for an invoice with `POST /api/invoices/:id/stripe/checkout-session`.
2. Redirect the customer to the returned `stripe.url`.
3. Stripe will call `POST /api/stripe/webhook` when the session completes or when a payment intent succeeds.
4. The webhook updates the invoice balance and creates a Stripe payment record in the local ledger.

### Example checkout session request

```bash
curl -X POST http://localhost:3000/api/invoices/invoice_000001/stripe/checkout-session
```

### Example webhook events handled

- `checkout.session.completed`
- `checkout.session.async_payment_succeeded`
- `checkout.session.expired`
- `payment_intent.succeeded`

### Example customer

```json
{
  "name": "AJLI Nawfal",
  "email": "billing@ajli.com",
  "phone": "+1 555 0100",
  "address": "12 Market Street"
}
```

### Example product

```json
{
  "name": "Consulting Session",
  "description": "One hour consulting",
  "price": 120,
  "currency": "USD",
  "taxRate": 20
}
```

### Example invoice

```json
{
  "customerId": "customer_000001",
  "currency": "USD",
  "discount": 10,
  "dueDate": "2026-06-15",
  "items": [
    {
      "description": "Consulting Session",
      "quantity": 2,
      "unitPrice": 120,
      "taxRate": 20
    }
  ]
}
```


### MIT License

Copyright (c) 2026 AJLI Nawfal

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

