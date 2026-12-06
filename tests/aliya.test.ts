// The integration's behaviour around the calls, against a fake Aliya: no key or network needed.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { Aliya, profileAttributes, toSessionRequest, type CheckoutCart } from "../integration/aliya.ts";

const cart: CheckoutCart = { currency: "EUR", channel: "web", lines: [{ ref: "line-1", sku: "BOOT-CHELSEA-41", quantity: 1, unitPrice: 14000, category: "shoes" }] };

/** A session answer with one discount of `discount` on the line line-1. */
function session(id: string, subtotal: number, discount: number) {
  return {
    integrationId: id, state: "open", version: 1,
    totals: { subtotal, discount, total: subtotal - discount },
    items: [{ ref: "line-1", subtotal, discount, total: subtotal - discount }],
    effects: [{ type: "discountItems", itemRef: "line-1", amount: discount, campaignId: "c1", ruleId: "r1", label: "Shoe sale" }],
    coupons: [], messages: [],
  };
}

/** An Aliya whose calls are answered by `answer`; `calls` lists what was asked. */
function fake(answer: (request: Request) => Response | Promise<Response>, quoteTimeoutMs = 1500) {
  const calls: string[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const url = new URL(request.url);
    calls.push(`${request.method} ${url.pathname}${url.search}`);
    return answer(request);
  };
  const aliya = new Aliya({ apiUrl: "https://api.example.test", apiKey: "isp_test_fake", enabled: true, quoteTimeoutMs }, fetchImpl);
  return { aliya, calls };
}

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

describe("toSessionRequest", () => {
  it("sends the attribute names of the application", () => {
    const request = toSessionRequest({
      currency: "EUR",
      channel: "web",
      customerId: "customer-7",
      codes: ["WELCOME10"],
      lines: [
        { ref: "line-1", sku: "SNK-RUN-42", quantity: 2, unitPrice: 8000, category: "shoes", onSale: true },
        { ref: "line-2", sku: "JKT-WOOL-M", quantity: 1, unitPrice: 12000, category: "clothing", brand: "Harbour" },
      ],
    });
    assert.equal(request.profileId, "customer-7");
    assert.deepEqual(request.attributes, { channel: "web" });
    assert.deepEqual(request.couponCodes, ["WELCOME10"]);
    assert.deepEqual(request.items![0]!.attributes, { category: "shoes", onSale: true });
    assert.deepEqual(request.items![1]!.attributes, { category: "clothing", brand: "Harbour" });
  });

  it("sends no profile and no codes for a guest without codes", () => {
    const request = toSessionRequest(cart);
    assert.equal(request.profileId, undefined);
    assert.equal(request.couponCodes, undefined);
  });

  it("makes a customer without a tier standard", () => assert.deepEqual(profileAttributes(undefined), { memberTier: "standard" }));
});

describe("quote", () => {
  it("is a dry run and shows the discount", async () => {
    const { aliya, calls } = fake(() => json(200, session("quote", 14000, 2800)));
    const priced = await aliya.quote(cart);
    assert.equal(priced.promotionsApplied, true);
    assert.equal(priced.total, 11200);
    assert.deepEqual(priced.discounts, [{ label: "Shoe sale", amount: 2800 }]);
    assert.deepEqual(priced.lines[0]!.labels, ["Shoe sale"]);
    assert.match(calls[0]!, /dryRun=true/);
  });

  it("gives normal prices when Aliya is down", async () => {
    const { aliya } = fake(() => json(503, {}));
    const priced = await aliya.quote({ ...cart, codes: ["WELCOME10"] });
    assert.equal(priced.promotionsApplied, false);
    assert.equal(priced.total, 14000);
    assert.ok(priced.notice);
    assert.equal(priced.codes[0]!.accepted, false);
  });

  it("gives normal prices after the quote timeout", async () => {
    const { aliya } = fake(async (request) => {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(resolve, 2000);
        request.signal.addEventListener("abort", () => { clearTimeout(timer); reject(request.signal.reason); });
      });
      return json(200, session("quote", 14000, 2800));
    }, 100);
    const priced = await aliya.quote(cart);
    assert.equal(priced.promotionsApplied, false);
    assert.equal(priced.total, 14000);
  });

  it("gives normal prices without a key, and makes no call", async () => {
    const aliya = new Aliya({ apiUrl: "https://api.example.test", apiKey: "", enabled: true, quoteTimeoutMs: 1500 });
    const priced = await aliya.quote(cart);
    assert.equal(priced.promotionsApplied, false);
    assert.equal(priced.total, 14000);
  });
});

describe("placeOrder", () => {
  it("saves, reserves, takes the payment and confirms", async () => {
    const { aliya, calls } = fake(() => json(200, session("QS-1", 14000, 2800)));
    let paid: number | undefined;
    const outcome = await aliya.placeOrder("QS-1", cart, 11200, async (amount) => { paid = amount; return true; });
    assert.equal(outcome.status, "Placed");
    assert.equal(paid, 11200);
    assert.deepEqual(calls, ["PUT /v1/sessions/QS-1", "POST /v1/sessions/QS-1/reserve", "POST /v1/sessions/QS-1/confirm"]);
  });

  it("stops before payment when the price changed", async () => {
    const { aliya, calls } = fake(() => json(200, session("QS-2", 14000, 0)));
    let paid = false;
    const outcome = await aliya.placeOrder("QS-2", cart, 11200, async () => { paid = true; return true; });
    assert.equal(outcome.status, "PriceChanged");
    assert.equal(outcome.cart.total, 14000);
    assert.equal(paid, false);
    assert.deepEqual(calls, ["PUT /v1/sessions/QS-2", "POST /v1/sessions/QS-2/cancel"]);
  });

  it("releases the reservation when the payment fails", async () => {
    const { aliya, calls } = fake(() => json(200, session("QS-3", 14000, 2800)));
    const outcome = await aliya.placeOrder("QS-3", cart, 11200, async () => false);
    assert.equal(outcome.status, "PaymentFailed");
    assert.deepEqual(calls, ["PUT /v1/sessions/QS-3", "POST /v1/sessions/QS-3/reserve", "POST /v1/sessions/QS-3/cancel"]);
  });

  it("sells at normal prices when Aliya is down, if that is what the customer saw", async () => {
    const { aliya } = fake(() => json(502, {}));
    const outcome = await aliya.placeOrder("QS-4", cart, 14000, async () => true);
    assert.equal(outcome.status, "Placed");
    assert.equal(outcome.cart.promotionsApplied, false);
  });
});
