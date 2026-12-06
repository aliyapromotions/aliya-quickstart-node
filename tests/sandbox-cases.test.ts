// Runs the retail sample's test cases through the integration against your sandbox application: each case's cart
// goes through toSessionRequest and quote (a dry run: nothing is saved or spent), and the discounts must be the ones
// the case expects. Needs ALIYA_API_KEY of a sandbox made with the retail sample; skipped without it.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it } from "node:test";
import { Aliya, settingsFromEnvironment, type CheckoutCart } from "../integration/aliya.ts";

interface Case {
  id: string;
  title: string;
  profile?: { attributes?: { memberTier?: string } };
  session: { profileId?: string; attributes: { channel: string }; couponCodes?: string[]; items: { ref: string; sku: string; quantity?: number; unitPrice: number; attributes: { category: string; brand?: string; onSale?: boolean } }[] };
  expect: { discount: number; items?: Record<string, number>; coupons?: Record<string, string> };
}

const pack = JSON.parse(readFileSync(join(import.meta.dirname, "test-cases.json"), "utf8")) as { seed?: { profiles: { profileId: string }[] }; cases: Case[] };
const seeded = new Set(pack.seed?.profiles.map((p) => p.profileId));
const settings = { ...settingsFromEnvironment(), quoteTimeoutMs: 15_000 };
const noKey = settings.apiKey ? false : "Set ALIYA_API_KEY to your sandbox application's key to run the sample's cases.";
const aliya = new Aliya(settings);
let currency: Promise<string> | undefined;

describe("the retail sample's cases against the sandbox", () => {
  for (const testCase of pack.cases) {
    const profileId = testCase.session.profileId;
    // Customers whose order history the sample makes with confirmed orders: tools/run-test-pack.cs sets those up.
    const skip = noKey || (profileId && seeded.has(profileId) ? `${testCase.id} needs ${profileId}'s earlier orders.` : false);

    it(`${testCase.id} ${testCase.title}`, { skip }, async () => {
      currency ??= aliya.getApplication().then((application) => {
        assert.equal(application.environment, "sandbox", "The key is not a sandbox application's.");
        return application.currency;
      });

      if (profileId && testCase.profile?.attributes?.memberTier) await aliya.saveCustomer(profileId, testCase.profile.attributes.memberTier);

      // The case's cart as the shop would build it. The sample is written in EUR; a sandbox in another currency has the same amounts.
      const cart: CheckoutCart = {
        currency: await currency,
        channel: testCase.session.attributes.channel,
        customerId: profileId,
        codes: testCase.session.couponCodes,
        lines: testCase.session.items.map((i) => ({
          ref: i.ref, sku: i.sku, quantity: i.quantity ?? 1, unitPrice: i.unitPrice,
          category: i.attributes.category, brand: i.attributes.brand, onSale: i.attributes.onSale,
        })),
      };

      const priced = await aliya.quote(cart);
      assert.equal(priced.promotionsApplied, true, priced.notice ?? undefined);
      assert.equal(priced.discount, testCase.expect.discount);
      for (const [ref, amount] of Object.entries(testCase.expect.items ?? {})) {
        assert.equal(priced.lines.find((l) => l.ref === ref)?.discount, amount, `discount on ${ref}`);
      }
      for (const [code, result] of Object.entries(testCase.expect.coupons ?? {})) {
        const answer = priced.session!.coupons!.find((c) => c.code.toLowerCase() === code.toLowerCase());
        const actual = answer?.status === "accepted" ? "accepted" : `rejected:${answer?.reason}`;
        assert.equal(actual.toLowerCase(), result.toLowerCase(), `code ${code}`);
      }
    });
  }
});
