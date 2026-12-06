// Everything that talks to Aliya Promotions & Loyalty, with no shop code. Copy this folder into your own service
// (it needs the @innovatesoftware/promotions-client package) and call the functions below from the code that
// creates orders. The flow is the integration guide's "Step by step":
//   quote()       prices a cart for showing it: a dry run, nothing saved, reserved or counted
//   placeOrder()  saves the order as a session, checks the price the customer saw, reserves, takes the payment
//                 through your callback, then confirms
//   returnLines() gives back what returned lines used (budgets, codes, points)
// Promotions never stop a sale: when Aliya can't be reached the cart is priced normally.

import {
  EffectsChangedError,
  PromotionsApiError,
  PromotionsClient,
  freeItemsToAdd,
  readWebhookEvent,
  type ApplicationInfo,
  type CouponRejection,
  type Session,
  type SessionRequest,
  type WebhookEvent,
} from "@innovatesoftware/promotions-client";

export interface AliyaSettings {
  /** The Integration API. Aliya's hosted service unless you were given another address. */
  apiUrl: string;
  /** The application's API key (`isp_test_…` for a sandbox). Server side only: never in a browser or the repository. */
  apiKey: string;
  /** The webhook endpoint's secret, if you made one in the admin. */
  webhookSecret?: string;
  /** False switches promotions off without a release: normal prices, no calls. */
  enabled: boolean;
  /** How long a quote may take before the cart shows normal prices (the integration guide's 1.5 seconds). */
  quoteTimeoutMs: number;
}

/** Settings from ALIYA_API_KEY, ALIYA_API_URL, ALIYA_WEBHOOK_SECRET and ALIYA_ENABLED. */
export function settingsFromEnvironment(env: NodeJS.ProcessEnv = process.env): AliyaSettings {
  return {
    apiUrl: env.ALIYA_API_URL || "https://api.aliyapromotions.com",
    apiKey: env.ALIYA_API_KEY ?? "",
    webhookSecret: env.ALIYA_WEBHOOK_SECRET || undefined,
    enabled: env.ALIYA_ENABLED !== "false",
    quoteTimeoutMs: 1500,
  };
}

/** Your cart or order as the integration needs it. Map your own cart to this in one place. */
export interface CheckoutCart {
  /** The application's currency (read it with getApplication). */
  currency: string;
  /** Where the order is placed: web, app or store. */
  channel: string;
  /** Every line that can get a discount, shipping too: a line with the category "shipping". */
  lines: CheckoutLine[];
  /** Your id of the signed-in customer; leave it out for a guest. */
  customerId?: string;
  /** The codes the customer entered. */
  codes?: string[];
}

export interface CheckoutLine {
  /** Stable and unique in the cart, so a return can name the line. */
  ref: string;
  sku: string;
  quantity: number;
  /** The price before discounts, in minor units (cents). */
  unitPrice: number;
  category: string;
  brand?: string;
  onSale?: boolean;
}

/**
 * The one place that turns a cart into a session request. Campaigns can only use what is sent here, so these
 * attribute names are the application's in the admin (Applications → Attributes): session `channel`; item
 * `category`, `brand` and `onSale`; profile `memberTier`.
 */
export function toSessionRequest(cart: CheckoutCart): SessionRequest {
  return {
    currency: cart.currency,
    profileId: cart.customerId,
    attributes: { channel: cart.channel },
    items: cart.lines.map((line) => ({
      ref: line.ref,
      sku: line.sku,
      quantity: line.quantity,
      unitPrice: line.unitPrice,
      attributes: {
        category: line.category,
        ...(line.brand ? { brand: line.brand } : {}),
        ...(line.onSale ? { onSale: true } : {}),
      },
    })),
    couponCodes: cart.codes?.length ? [...cart.codes] : undefined,
  };
}

/** The customer's attributes that campaigns use (member prices by tier). */
export function profileAttributes(memberTier: string | undefined): Record<string, unknown> {
  return { memberTier: memberTier ?? "standard" };
}

/** A cart with its discounts, ready to show. */
export interface PricedCart {
  /** False when Aliya couldn't be reached (or is switched off): the cart has normal prices. */
  promotionsApplied: boolean;
  subtotal: number;
  discount: number;
  total: number;
  lines: PricedLine[];
  /** One line per label, e.g. "Shoe sale −28.00". */
  discounts: { label: string; amount: number }[];
  /** nearMiss: "spend 12.50 more for free shipping". */
  messages: { text: string; nearMiss: boolean }[];
  codes: { code: string; accepted: boolean; message: string | null }[];
  /** Free items to add at their normal price; the next quote makes them free. */
  freeItemsToAdd: { sku: string; quantity: number }[];
  /** SKUs a campaign gives free: remove lines you added whose SKU is no longer here. */
  freeSkusOffered: string[];
  /** A text for the customer when promotions are not available. */
  notice: string | null;
  /** The answer itself, for what this leaves out; null without promotions. */
  session: Session | null;
}

export interface PricedLine {
  ref: string;
  subtotal: number;
  discount: number;
  total: number;
  /** The discounts on this line, e.g. "Shoe sale". */
  labels: string[];
}

/** Reads an answer from Aliya. */
export function pricedFrom(cart: CheckoutCart, session: Session): PricedCart {
  const effects = session.effects ?? [];
  const discounts = new Map<string, number>();
  for (const effect of effects) {
    if (effect.amount > 0) discounts.set(effect.label ?? "Discount", (discounts.get(effect.label ?? "Discount") ?? 0) + effect.amount);
  }

  return {
    promotionsApplied: true,
    subtotal: session.totals.subtotal,
    discount: session.totals.discount,
    total: session.totals.total,
    lines: cart.lines.map((line) => {
      const totals = session.items?.find((i) => i.ref === line.ref);
      const subtotal = totals?.subtotal ?? line.unitPrice * line.quantity;
      const labels = [...new Set(effects.filter((e) => e.itemRef === line.ref && e.amount > 0 && e.label).map((e) => e.label!))];
      return { ref: line.ref, subtotal, discount: totals?.discount ?? 0, total: totals?.total ?? subtotal, labels };
    }),
    discounts: [...discounts].map(([label, amount]) => ({ label, amount })),
    messages: (session.messages ?? []).map((m) => ({ text: m.text, nearMiss: m.kind === "nearMiss" })),
    codes: (session.coupons ?? []).map((c) => ({
      code: c.code,
      accepted: c.status === "accepted",
      message: c.status === "accepted" ? null : refusalText(c.reason ?? undefined),
    })),
    freeItemsToAdd: freeItemsToAdd(effects).map(({ sku, quantity }) => ({ sku, quantity })),
    freeSkusOffered: [...new Set(effects.filter((e) => e.type === "addFreeItem" && e.sku).map((e) => e.sku!))],
    notice: null,
    session,
  };
}

/** The cart at normal prices, for when Aliya can't be reached: promotions must never stop a sale. */
export function withoutPromotions(cart: CheckoutCart, notice: string | null): PricedCart {
  const lines = cart.lines.map((l) => ({ ref: l.ref, subtotal: l.unitPrice * l.quantity, discount: 0, total: l.unitPrice * l.quantity, labels: [] }));
  const subtotal = lines.reduce((sum, l) => sum + l.subtotal, 0);
  return {
    promotionsApplied: false,
    subtotal,
    discount: 0,
    total: subtotal,
    lines,
    discounts: [],
    messages: [],
    codes: (cart.codes ?? []).map((code) => ({ code, accepted: false, message: "Your code can't be checked right now." })),
    freeItemsToAdd: [],
    freeSkusOffered: [],
    notice,
    session: null,
  };
}

/** A text for the customer per refusal reason. */
export function refusalText(reason: CouponRejection | undefined): string {
  switch (reason) {
    case "notFound": return "This code doesn't exist or doesn't work for this cart.";
    case "notStarted": return "This code can't be used yet.";
    case "expired": return "This code has expired.";
    case "usageLimitReached": return "This code has been used up.";
    case "profileLimitReached": return "You have already used this offer.";
    case "profileRequired": return "Sign in to use this code.";
    case "wrongRecipient": return "This code belongs to another customer.";
    case "campaignNotActive": return "This offer has ended.";
    case "conditionsNotMet": return "Your order doesn't meet this code's conditions.";
    case "notCombinable": return "This code can't be combined with your other discounts.";
    case "discountLimitReached": return "Your order already has the biggest discount it can get.";
    default: return "This code can't be used.";
  }
}

export type OrderStatus = "Placed" | "PriceChanged" | "PaymentFailed";

/** Charges the amount (minor units) through your payment provider and answers whether it succeeded. */
export type TakePayment = (amount: number) => Promise<boolean>;

export class Aliya {
  readonly settings: AliyaSettings;
  private readonly sdk: PromotionsClient | undefined;
  private readonly seen = new Set<string>();

  /** `fetch` is optional: pass one to watch or proxy the calls. */
  constructor(settings: AliyaSettings, fetchImpl?: typeof fetch) {
    this.settings = settings;
    // Without a key there is no client: the shop still runs, at normal prices.
    this.sdk = settings.apiKey ? new PromotionsClient({ baseUrl: settings.apiUrl, apiKey: settings.apiKey, timeoutMs: 10_000, fetch: fetchImpl }) : undefined;
  }

  /** The SDK's client, for the calls this file doesn't wrap. */
  get client(): PromotionsClient {
    if (!this.sdk) throw new Error("No API key: set ALIYA_API_KEY.");
    return this.sdk;
  }

  /** Whether calls can be made at all. */
  get configured(): boolean {
    return this.settings.enabled && this.settings.apiKey.length > 0;
  }

  /** The application's name, currency and environment; also a check that the key works. */
  getApplication(): Promise<ApplicationInfo> {
    return this.client.getApplication();
  }

  /** Prices a cart for showing it. Nothing is saved, reserved or counted. */
  async quote(cart: CheckoutCart): Promise<PricedCart> {
    if (!this.configured) return withoutPromotions(cart, "Promotions are switched off: set ALIYA_API_KEY.");
    try {
      const session = await this.client.putSession(`quote-${crypto.randomUUID()}`, toSessionRequest(cart), {
        dryRun: true,
        timeoutMs: this.settings.quoteTimeoutMs,
      });
      return pricedFrom(cart, session);
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      console.warn("Pricing the cart failed; showing normal prices:", describe(error));
      return withoutPromotions(cart, "Promotions are not available right now, so the cart shows normal prices.");
    }
  }

  /**
   * Places an order. `expectedTotal` is the total the customer saw: if the price changed in the meantime (a code
   * ran out, a campaign ended) nothing is paid and the new price comes back to show.
   */
  async placeOrder(orderId: string, cart: CheckoutCart, expectedTotal: number, takePayment: TakePayment): Promise<{ status: OrderStatus; cart: PricedCart }> {
    if (!this.configured) return payWithoutPromotions(cart, expectedTotal, takePayment, "Promotions are switched off.");

    // 1. Save the final order as a session under your own order id.
    let session: Session;
    try {
      session = await this.client.putSession(orderId, toSessionRequest(cart));
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      console.warn(`Saving order ${orderId} failed; selling without promotions:`, describe(error));
      await this.tryCancel(orderId); // it may have been saved before the answer was lost
      return payWithoutPromotions(cart, expectedTotal, takePayment, "Promotions are not available right now.");
    }

    // 2. The price the customer saw must still be the price.
    const priced = pricedFrom(cart, session);
    if (priced.total !== expectedTotal) {
      await this.tryCancel(orderId);
      return { status: "PriceChanged", cart: priced };
    }

    // 3. Reserve right before payment: codes, budgets and limits are held for this order.
    try {
      session = await this.client.reserve(orderId, { ifMatch: session.version, chargedDiscount: session.totals.discount });
    } catch (error) {
      if (!(error instanceof EffectsChangedError)) throw error;
      await this.tryCancel(orderId);
      return { status: "PriceChanged", cart: pricedFrom(cart, error.session) };
    }

    // 4. Payment. A failure releases the reservation at once.
    if (!(await takePayment(session.totals.total))) {
      await this.tryCancel(orderId);
      return { status: "PaymentFailed", cart: priced };
    }

    // 5. Confirm: the discount is now spent. The idempotency key comes from the order, so a retry later is safe.
    try {
      session = await this.client.confirm(orderId, { idempotencyKey: `confirm-${orderId}`, chargedDiscount: session.totals.discount });
    } catch (error) {
      if (!isUnavailable(error)) throw error;
      // The customer has paid: keep the order. Queue the confirm and retry it with the same key within the
      // application's hold time; this quickstart only logs it.
      console.error(`Confirming order ${orderId} failed after payment; retry confirm with the key confirm-${orderId}:`, describe(error));
    }

    return { status: "Placed", cart: pricedFrom(cart, session) };
  }

  /** Returns lines of a confirmed order by their refs. */
  returnLines(orderId: string, lineRefs: string[]): Promise<Session> {
    return this.client.returnItems(orderId, lineRefs);
  }

  /** Cancels an order, reserved or confirmed: everything it used comes back. */
  cancel(orderId: string): Promise<Session> {
    return this.client.cancel(orderId);
  }

  /** Saves what campaigns need to know about a customer (here the member tier). */
  async saveCustomer(customerId: string, memberTier: string | undefined): Promise<void> {
    if (this.configured) await this.client.putProfile(customerId, profileAttributes(memberTier));
  }

  /**
   * A webhook delivery: checks the signature on the raw body and skips an event already seen (deliveries are at
   * least once). Answers the HTTP status to send; `handle` runs once per new event.
   */
  async receiveWebhook(rawBody: Uint8Array, signature: string | undefined, handle: (event: WebhookEvent) => Promise<void> | void): Promise<number> {
    if (!this.settings.webhookSecret) return 404;
    let event: WebhookEvent;
    try {
      event = await readWebhookEvent(rawBody, signature, this.settings.webhookSecret);
    } catch (error) {
      console.warn("A webhook was refused:", describe(error));
      return 400;
    }

    if (!this.seen.has(event.id)) {
      this.seen.add(event.id);
      if (this.seen.size > 5000) this.seen.delete(this.seen.values().next().value!);
      await handle(event);
    }

    return 200;
  }

  private async tryCancel(orderId: string): Promise<void> {
    try {
      await this.client.cancel(orderId);
    } catch (error) {
      if (error instanceof PromotionsApiError && error.status === 404) return; // never saved: nothing to release
      console.warn(`Cancelling order ${orderId} failed; an unconfirmed reservation expires by itself:`, describe(error));
    }
  }
}

async function payWithoutPromotions(cart: CheckoutCart, expectedTotal: number, takePayment: TakePayment, notice: string): Promise<{ status: OrderStatus; cart: PricedCart }> {
  const priced = withoutPromotions(cart, notice);
  if (priced.total !== expectedTotal) return { status: "PriceChanged", cart: priced };
  return { status: (await takePayment(priced.total)) ? "Placed" : "PaymentFailed", cart: priced };
}

/** Errors that mean "Aliya can't answer now" (network, timeout, 5xx, 429), as opposed to a bug in the request. */
export function isUnavailable(error: unknown): boolean {
  if (error instanceof PromotionsApiError) return error.status >= 500 || error.status === 429;
  return error instanceof Error; // network errors and timeouts
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
