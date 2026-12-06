# integration/

Everything that talks to Aliya Promotions & Loyalty, with no shop code: one file, `aliya.ts`. To use it in your own
Node.js service:

1. `npm install @innovatesoftware/promotions-client` and copy `aliya.ts` next to the code that creates orders
   (it is TypeScript; Node.js 22.18 and later run it as it is, or compile it with the rest of your code).
2. `const aliya = new Aliya(settingsFromEnvironment());` and set `ALIYA_API_KEY`.
3. Map your cart to `CheckoutCart` (one line per thing that can be discounted and returned; shipping is a line too).
4. Check `toSessionRequest` against your application's attributes in the admin.
5. Call it:

```ts
const priced = await aliya.quote(cart);                                         // show the cart: totals, discounts, messages, codes
const outcome = await aliya.placeOrder(orderId, cart, shownTotal, (amount) => payments.charge(amount));
await aliya.returnLines(orderId, ["line-2"]);                                   // a line came back
```

| Export | What it does |
|---|---|
| `settingsFromEnvironment` | Address, key, webhook secret, the off switch (`ALIYA_ENABLED=false`), the 1.5 s quote timeout |
| `CheckoutCart`, `CheckoutLine` | The cart the integration prices |
| `toSessionRequest`, `profileAttributes` | Cart → session request; the attribute names |
| `Aliya.quote` | A dry run for showing the cart; normal prices when Aliya can't be reached |
| `Aliya.placeOrder` | Save, check the total the customer saw, reserve, pay, confirm; cancel on a failed payment |
| `Aliya.returnLines`, `Aliya.cancel`, `Aliya.saveCustomer` | Returns, cancelling an order, the customer's tier |
| `Aliya.receiveWebhook` | Signature check on the raw body, repeats skipped |
| `PricedCart` | The answer, ready to show |
