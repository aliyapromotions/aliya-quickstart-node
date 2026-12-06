# Aliya Node.js quickstart (TypeScript)

A small web shop with [Aliya Promotions & Loyalty](https://www.aliyapromotions.com) built in, in TypeScript on
Node.js with no framework and no build step: products, a cart with discounts and codes, checkout and returns. Every
discount comes from your own sandbox, so you can change a campaign in the admin and see the cart change, without
touching the code.

Start from it, or copy `integration/aliya.ts` into your own service.

## Five minutes to your first discount

1. **Get a sandbox.** [Sign up free](https://manage.aliyapromotions.com/sign-up?plan=sandbox&src=quickstart-node&scenario=retail)
   and, on the Welcome form, keep **Retail & e-commerce**. You get a sandbox application with the sample's products,
   campaigns and codes, and its API key. Copy the key: it is shown once.
2. **Get the code.** [Use this template](https://github.com/aliyapromotions/aliya-quickstart-node/generate) for your own copy on
   GitHub, or [open it in Codespaces](https://codespaces.new/aliyapromotions/aliya-quickstart-node?quickstart=1) to run it in the
   browser. Codespaces asks for `ALIYA_API_KEY`; paste the key.
3. **Run it.** In Codespaces it starts by itself. Locally, with [Node.js](https://nodejs.org) 22.18 or later (24 recommended):

   ```bash
   npm install
   cp .env.example .env            # put your key in ALIYA_API_KEY
   npm start                       # http://localhost:5200
   ```

   Or with Docker: `docker compose up --build`.
4. **Shop.** Add the Chelsea boots: the **Shoe sale** discount (20%) applies. Add more than 50.00 in products: shipping
   becomes free. Choose **New customer** and enter `WELCOME10`. Open a call in **Calls to Aliya** to see what was sent
   and answered.
5. **Change a campaign.** In the admin, open the sandbox application's **Shoe sale 20%**, make it 30% and publish.
   Reload the cart: the boots are now 30% off. No code changed, nothing redeployed.

## What is where

```
integration/aliya.ts   what you copy: settings, the cart → session mapping, quote, place order, returns, webhooks
app/server.ts          the example shop on node:http: cart, checkout, orders, the calls panel
app/products.json      the shop's products (the retail sample's catalogue)
app/public/            the page: plain HTML, JavaScript and CSS
tests/                 unit tests, and the sample's test cases run against your sandbox
```

The flow follows the integration guide's [step by step](https://api.aliyapromotions.com/docs/guides/step-by-step-an-order-or-booking-system):

| Customer does | Shop calls | In `integration/aliya.ts` |
|---|---|---|
| Changes the cart | `PUT /v1/sessions/{temporary id}?dryRun=true`: a quote, nothing saved | `quote` |
| Signs in | `PUT /v1/profiles/{id}` with the member tier | `saveCustomer` |
| Places the order | `PUT /v1/sessions/{order id}`, then `reserve`, payment, `confirm` | `placeOrder` |
| Returns a line | `POST /v1/sessions/{order id}/returns` | `returnLines` |

Where Aliya can't be reached, the cart shows normal prices and the sale goes on: promotions never stop a sale.

## Making it yours

- **Your cart.** `toCheckoutCart` in `app/server.ts` turns the shop's cart into a `CheckoutCart`. Do the same from
  your own order model.
- **Your attributes.** `toSessionRequest` in `integration/aliya.ts` is the only place that names attributes
  (`channel`, `category`, `brand`, `onSale`, `memberTier`). They must match your application's attributes in the
  admin (**Applications → Attributes**); campaigns can only use what you send.
- **Your payment.** `takePayment` in `checkout` stands for your payment provider. Confirm only after the payment
  succeeded; if confirm fails after payment, retry it with the same idempotency key (`confirm-<order id>`).
- **Your customers.** Send your own customer id when someone is signed in; leave it out for guests.
- **Switch it off.** `ALIYA_ENABLED=false` turns promotions off without a release.

## The other samples

The shop sells the retail sample's products. The other samples on the Welcome form price other things, with their own
attributes; the integration stays the same, only the cart and `toSessionRequest` change. What a cart looks like in
each (a session request; amounts in cents):

**Transport & ticketing** (Demo Lines, a coach operator): a ticket line per leg, with the trip on the item.

```json
{ "currency": "EUR", "attributes": { "channel": "web" },
  "items": [{ "ref": "outward", "sku": "TKT-COAST", "quantity": 2, "unitPrice": 1200,
              "attributes": { "category": "ticket", "route": "coast", "travelDate": "2027-03-22", "departureTime": "08:30", "passengerType": "adult" } }] }
```

**Restaurants & food service** (Demo Bistro): the time the order is for, and a line per dish.

```json
{ "currency": "EUR", "attributes": { "channel": "dineIn", "orderTime": "2027-03-03T19:30:00+01:00" },
  "items": [{ "ref": "risotto", "sku": "MAIN-RISOTTO", "quantity": 1, "unitPrice": 1650, "attributes": { "category": "main" } },
            { "ref": "tiramisu", "sku": "DESSERT-TIRAMISU", "quantity": 1, "unitPrice": 700, "attributes": { "category": "dessert" } }] }
```

**Hotels & hospitality** (the Beach hotel): the stay on the session, the room as a line with its nights as quantity.

```json
{ "currency": "EUR", "attributes": { "channel": "web", "arrivalDate": "2027-02-19", "departureDate": "2027-02-22", "nights": 3, "guests": 2 },
  "items": [{ "ref": "room", "sku": "BEACH-STD", "quantity": 3, "unitPrice": 15000, "attributes": { "category": "room", "roomType": "standard" } }] }
```

**Software providers** (Demo Till, a till platform): each client is an application with its own key, on the same attributes.

```json
{ "currency": "EUR", "attributes": { "channel": "counter" },
  "items": [{ "ref": "flatwhite", "sku": "COFFEE-FLATWHITE", "quantity": 1, "unitPrice": 380, "attributes": { "category": "coffee" } },
            { "ref": "croissant", "sku": "PASTRY-CROISSANT", "quantity": 1, "unitPrice": 290, "attributes": { "category": "pastry" } }] }
```

Each sample's attributes are under **Applications → Attributes** in the admin, and its campaigns show what they use.

## Tests

```bash
npm run typecheck && npm test
```

Without a key, the unit tests run and the sandbox cases are skipped. With `ALIYA_API_KEY` set to a sandbox made with
the retail sample, each case of `tests/test-cases.json` is priced through your `toSessionRequest` (as a dry run:
nothing is saved or spent) and must get the expected discount. Run them after changing the mapping.

## Webhooks (optional)

To hear about confirmed orders, returns and points as they happen: in the admin, make a webhook endpoint pointing at
`https://<your shop>/webhooks` (a public address: in Codespaces, make port 5200 public), and set its secret as
`ALIYA_WEBHOOK_SECRET`. `receiveWebhook` checks each delivery's signature and skips repeats.

## With a coding agent

`AGENTS.md` tells a coding agent how this integration is built and what not to change. Aliya's MCP server lets the
agent read your application's campaigns and simulate carts while it works (you sign in and choose what it may do):
in VS Code and Codespaces it is set up already (`.vscode/mcp.json`: trust the folder, click **Start** above `aliya`,
sign in, then use Copilot in agent mode); for another agent, copy `mcp.example.json` into its MCP settings.
A prompt to start with:

> Integrate Aliya Promotions into my checkout. Use the Node quickstart's `integration/aliya.ts` as the reference: map
> my cart to `CheckoutCart`, price on the server with `quote`, place orders with `placeOrder` after my payment
> provider, and read the API key from the environment. Then run the sandbox test cases.

## Links

- Developer docs: https://api.aliyapromotions.com/docs/
- API reference (OpenAPI 3.1): https://api.aliyapromotions.com/openapi/v1.json
- TypeScript SDK: https://www.npmjs.com/package/@innovatesoftware/promotions-client
- The same shop in .NET: https://github.com/aliyapromotions/aliya-quickstart-retail-dotnet
- Live demo of a larger shop: https://mall.aliyapromotions.com

## Licence

MIT for this code: use, change and ship it in your own products. Using Aliya itself is subject to its terms.
