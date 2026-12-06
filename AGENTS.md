# Instructions for coding agents

This repository is a reference integration of Aliya Promotions & Loyalty (a promotions engine: discounts, codes,
loyalty) into a Node.js web shop in TypeScript. Use it to build or check an integration in another application.

## How it is built
- `integration/aliya.ts` is the integration and has no shop code. The `Aliya` class makes all calls through the
  `@innovatesoftware/promotions-client` SDK; `toSessionRequest` is the only place that names attributes.
- `app/server.ts` is an example shop on plain `node:http`: `toCheckoutCart` maps the shop's cart to `CheckoutCart`;
  `takePayment` in `checkout` stands for the payment provider. `app/public/` is the page (plain HTML and JavaScript).
- Node.js runs the `.ts` files as they are (type stripping): only erasable TypeScript (no enums, no namespaces, no
  parameter properties), and imports name the `.ts` file. `npm run typecheck` checks the types.
- Amounts are integers in minor units (cents). Currency comes from the application (`getApplication`).

## Rules
- Call Aliya only from the server. Never send the API key to a browser, never log it, never commit it: it comes from
  `ALIYA_API_KEY`.
- Show prices with a quote (`quote`, a dry run). Save the order only at checkout (`placeOrder`).
- Checkout order: save the session under the order id → compare the total with what the customer saw → reserve →
  payment → confirm. Never confirm before the payment succeeded. Cancel when the payment fails.
- Promotions never stop a sale: on a timeout or a 5xx, price normally (`withoutPromotions`).
- Line refs must be stable and unique in an order: returns name them.
- Send attributes with exactly the names and values of the application in the admin; a new attribute must be added
  there first. Shipping is a line with the category `shipping`.
- Keep `tests/test-cases.json` as it is: it is the sample's expected discounts.

## Checking a change
- `npm run typecheck` and `npm test`.
- With `ALIYA_API_KEY` set to a sandbox made with the retail sample, the sandbox cases price every case through the
  mapping (dry runs, nothing spent).
- With Aliya's MCP server connected (`.vscode/mcp.json` in VS Code, `mcp.example.json` for other agents), the `simulate` tool prices a cart and explains why each
  campaign did or did not apply; `get_application_setup` lists the attributes.

## Documentation
- Developer docs: https://api.aliyapromotions.com/docs/
- The integration recipe: https://api.aliyapromotions.com/docs/guides/step-by-step-an-order-or-booking-system
- OpenAPI 3.1: https://api.aliyapromotions.com/openapi/v1.json
