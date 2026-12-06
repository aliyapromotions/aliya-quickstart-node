// The example shop: products, cart, checkout and returns, with a panel that shows each call to Aliya.
// Plain node:http and no framework, so the integration stands out. Run: npm start (http://localhost:5200).

import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join } from "node:path";
import { Aliya, settingsFromEnvironment, withoutPromotions, type CheckoutCart, type CheckoutLine, type PricedCart } from "../integration/aliya.ts";
import catalog from "./products.json" with { type: "json" };

interface Product { sku: string; name: string; price: number; category: string; brand?: string; onSale?: boolean; hidden?: boolean }
interface CartLine { ref: string; sku: string; quantity: number; freeItem: boolean }
interface Customer { key: string; label: string; id?: string; memberTier?: string }
interface OrderLine { ref: string; sku: string; name: string; quantity: number; subtotal: number; discount: number; total: number; freeItem: boolean; returned: boolean }
interface Order { id: string; placedAt: string; customerLabel: string; lines: OrderLine[]; subtotal: number; discount: number; total: number; discounts: { label: string; amount: number }[]; promotionsApplied: boolean }
interface Call { id: number; method: string; path: string; status: number; milliseconds: number; request: unknown; response: unknown; at: string }

/** Each browser's cart, customer, orders and calls, in memory. A real shop keeps carts and orders in its database. */
interface Browser { id: string; lines: CartLine[]; codes: string[]; customer: Customer; orders: Order[]; calls: Call[]; nextLine: number; nextCall: number }

const SHIPPING_REF = "shipping";
const port = Number(process.env.PORT ?? 5200);
const showCalls = process.env.SHOW_CALLS !== "false";
const products = catalog.products as Product[];
const shipping = catalog.shipping as Product;
const customers: Customer[] = [
  { key: "guest", label: "Guest" },
  { key: "new", label: "New customer", memberTier: "standard" },
  { key: "silver", label: "Silver member", memberTier: "silver" },
  { key: "gold", label: "Gold member", memberTier: "gold" },
];
const browsers = new Map<string, Browser>();
const current = new AsyncLocalStorage<Browser>();

// The calls panel: every call the SDK makes goes through this fetch, which records it for the browser whose request
// caused it. The Authorization header (the API key) is never recorded. SHOW_CALLS=false switches it off.
const recordingFetch: typeof fetch = async (input, init) => {
  const browser = current.getStore();
  const request = new Request(input, init);
  const started = Date.now();
  const body = init?.body == null ? null : String(init.body);
  let response: Response;
  try {
    response = await fetch(input, init);
  } catch (error) {
    browser && record(browser, request, 0, started, body, error instanceof Error ? error.message : String(error));
    throw error;
  }
  if (browser) record(browser, request, response.status, started, body, await response.clone().text());
  return response;
};

function record(browser: Browser, request: Request, status: number, started: number, body: string | null, answer: string): void {
  const url = new URL(request.url);
  browser.calls.push({
    id: browser.nextCall++,
    method: request.method,
    path: url.pathname + url.search,
    status,
    milliseconds: Date.now() - started,
    request: parse(body),
    response: parse(answer),
    at: new Date().toISOString(),
  });
  if (browser.calls.length > 100) browser.calls.splice(0, browser.calls.length - 100);
}

function parse(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

const aliya = new Aliya(settingsFromEnvironment(), showCalls ? recordingFetch : undefined);

/** The application's name and currency, read once. A new sandbox's currency is the platform's (EUR or USD). */
let application: { name: string | null; currency: string; environment: string | null; problem: string | null } | undefined;
async function getApplication() {
  if (application) return application;
  if (!aliya.configured) return { name: null, currency: "EUR", environment: null, problem: "Set ALIYA_API_KEY to the key of your sandbox application." };
  try {
    const info = await aliya.getApplication();
    application = { name: info.name, currency: info.currency, environment: info.environment, problem: null };
    return application;
  } catch (error) {
    const refused = (error as { status?: number }).status === 401;
    return { name: null, currency: "EUR", environment: null, problem: refused ? "The API key was refused: check ALIYA_API_KEY." : `Aliya can't be reached at ${aliya.settings.apiUrl}.` };
  }
}

const find = (sku: string) => products.find((p) => p.sku === sku);

/** Your cart → the integration's cart. Shipping is a line of its own, so free-shipping campaigns can discount it. */
async function toCheckoutCart(browser: Browser): Promise<CheckoutCart> {
  const lines: CheckoutLine[] = browser.lines.flatMap((line) => {
    const product = find(line.sku);
    return product ? [{ ref: line.ref, sku: product.sku, quantity: line.quantity, unitPrice: product.price, category: product.category, brand: product.brand, onSale: product.onSale }] : [];
  });
  if (lines.length > 0) lines.push({ ref: SHIPPING_REF, sku: shipping.sku, quantity: 1, unitPrice: shipping.price, category: shipping.category });
  return { currency: (await getApplication()).currency, channel: "web", lines, customerId: browser.customer.id, codes: [...browser.codes] };
}

/** Prices the cart. A campaign's free item is added at its normal price and the next quote makes it free. */
async function quote(browser: Browser): Promise<PricedCart> {
  let cart = await toCheckoutCart(browser);
  if (cart.lines.length === 0) return withoutPromotions(cart, null); // nothing to price, no call
  let priced = await aliya.quote(cart);
  for (let round = 0; round < 3 && priced.promotionsApplied && freeItemsChanged(browser, priced); round++) {
    cart = await toCheckoutCart(browser);
    priced = await aliya.quote(cart);
  }
  return priced;
}

function freeItemsChanged(browser: Browser, priced: PricedCart): boolean {
  let changed = false;
  for (const free of priced.freeItemsToAdd) {
    if (find(free.sku) && !browser.lines.some((l) => l.freeItem && l.sku === free.sku)) {
      browser.lines.push({ ref: `line-${browser.nextLine++}`, sku: free.sku, quantity: free.quantity, freeItem: true });
      changed = true;
    }
  }
  const before = browser.lines.length;
  browser.lines = browser.lines.filter((l) => !l.freeItem || priced.freeSkusOffered.includes(l.sku));
  return changed || browser.lines.length !== before;
}

/** What the page shows of the cart. */
function cartView(browser: Browser, priced: PricedCart) {
  const lines = browser.lines.flatMap((line) => {
    const product = find(line.sku);
    const p = priced.lines.find((l) => l.ref === line.ref);
    return product && p ? [{ ref: line.ref, sku: product.sku, name: product.name, quantity: line.quantity, unitPrice: product.price, subtotal: p.subtotal, discount: p.discount, total: p.total, labels: p.labels, freeItem: line.freeItem }] : [];
  });
  const ship = priced.lines.find((l) => l.ref === SHIPPING_REF);
  return {
    lines,
    shipping: ship ? { subtotal: ship.subtotal, discount: ship.discount, total: ship.total } : null,
    totals: { subtotal: priced.subtotal, discount: priced.discount, total: priced.total },
    discounts: priced.discounts,
    messages: priced.messages,
    codes: priced.codes,
    notice: priced.notice,
    customer: browser.customer.key,
  };
}

/** "Sign in" as an example customer. Each choice is a new customer id, so a first-order code works again. */
async function setCustomer(browser: Browser, key: string): Promise<boolean> {
  const choice = customers.find((c) => c.key === key);
  if (!choice) return false;
  browser.customer = choice.key === "guest" ? choice : { ...choice, id: `qs-${browser.id.slice(0, 8)}-${choice.key}-${Math.floor(Date.now() / 1000)}` };
  if (browser.customer.id) await aliya.saveCustomer(browser.customer.id, browser.customer.memberTier);
  return true;
}

async function checkout(browser: Browser, expectedTotal: number, failPayment: boolean) {
  const cart = await toCheckoutCart(browser);
  if (cart.lines.length === 0) return { status: 400, body: { error: "Your cart is empty." } };
  const stamp = new Date().toISOString().slice(2, 19).replace(/[-:]/g, "").replace("T", "-");
  const orderId = `QS-${stamp}-${randomUUID().slice(0, 4).toUpperCase()}`;

  // Your payment provider goes here. The example "pays" at once, or fails when the page asks it to.
  const takePayment = async (_amount: number) => !failPayment;

  const outcome = await aliya.placeOrder(orderId, cart, expectedTotal, takePayment);
  if (outcome.status !== "Placed") {
    const error = outcome.status === "PriceChanged"
      ? "The price changed while you were checking out. Please check your cart."
      : "The payment failed. Nothing was charged and your discounts are released.";
    return { status: 200, body: { status: outcome.status, error, cart: cartView(browser, outcome.cart) } };
  }

  const order: Order = {
    id: orderId,
    placedAt: new Date().toISOString(),
    customerLabel: browser.customer.label,
    lines: cart.lines.map((line) => {
      const p = outcome.cart.lines.find((l) => l.ref === line.ref)!;
      const name = line.ref === SHIPPING_REF ? shipping.name : find(line.sku)?.name ?? line.sku;
      const freeItem = browser.lines.some((l) => l.ref === line.ref && l.freeItem);
      return { ref: line.ref, sku: line.sku, name, quantity: line.quantity, subtotal: p.subtotal, discount: p.discount, total: p.total, freeItem, returned: false };
    }),
    subtotal: outcome.cart.subtotal,
    discount: outcome.cart.discount,
    total: outcome.cart.total,
    discounts: outcome.cart.discounts,
    promotionsApplied: outcome.cart.promotionsApplied,
  };
  browser.orders.unshift(order);
  browser.lines = [];
  browser.codes = [];
  return { status: 200, body: { status: "Placed", order } };
}

async function returnLines(browser: Browser, orderId: string, refs: string[]) {
  const order = browser.orders.find((o) => o.id === orderId);
  const lines = order?.lines.filter((l) => refs.includes(l.ref) && !l.returned) ?? [];
  if (!order || lines.length === 0) return { status: 400, body: { error: "Choose lines of the order that aren't returned yet." } };
  if (order.promotionsApplied) await aliya.returnLines(orderId, lines.map((l) => l.ref));
  for (const line of lines) line.returned = true; // refund line.total, the price after its discount, through your payment provider
  return { status: 200, body: order };
}

/** The page's API. Every call belongs to one browser (a cookie), so the calls panel shows only its own calls. */
async function api(request: IncomingMessage, browser: Browser, path: string, body: Record<string, unknown>): Promise<{ status: number; body: unknown }> {
  const method = request.method ?? "GET";
  const ok = async () => ({ status: 200, body: cartView(browser, await quote(browser)) });
  let match: RegExpMatchArray | null;

  if (method === "GET" && path === "/api/shop") {
    return { status: 200, body: { application: await getApplication(), showCalls, customers: customers.map(({ key, label }) => ({ key, label })), products: products.filter((p) => !p.hidden) } };
  }
  if (method === "GET" && path === "/api/cart") return ok();
  if (method === "POST" && path === "/api/cart/lines") {
    const product = find(String(body.sku ?? ""));
    if (!product || product.hidden) return { status: 400, body: { error: "No such product." } };
    const line = browser.lines.find((l) => l.sku === product.sku && !l.freeItem);
    if (line) line.quantity++;
    else browser.lines.push({ ref: `line-${browser.nextLine++}`, sku: product.sku, quantity: 1, freeItem: false });
    return ok();
  }
  if (method === "PUT" && (match = path.match(/^\/api\/cart\/lines\/([^/]+)$/))) {
    const quantity = Number(body.quantity ?? 0);
    const line = browser.lines.find((l) => l.ref === decodeURIComponent(match![1]!) && !l.freeItem);
    if (line && quantity <= 0) browser.lines = browser.lines.filter((l) => l !== line);
    else if (line) line.quantity = Math.min(quantity, 99);
    return ok();
  }
  if (method === "POST" && path === "/api/cart/codes") {
    const code = String(body.code ?? "").trim();
    if (code.length === 0 || code.length > 64) return { status: 400, body: { error: "Enter a code." } };
    if (!browser.codes.some((c) => c.toLowerCase() === code.toLowerCase()) && browser.codes.length < 5) browser.codes.push(code);
    return ok();
  }
  if (method === "DELETE" && (match = path.match(/^\/api\/cart\/codes\/([^/]+)$/))) {
    const code = decodeURIComponent(match[1]!).toLowerCase();
    browser.codes = browser.codes.filter((c) => c.toLowerCase() !== code);
    return ok();
  }
  if (method === "POST" && path === "/api/customer") {
    return (await setCustomer(browser, String(body.key ?? ""))) ? ok() : { status: 400, body: { error: "No such customer." } };
  }
  if (method === "POST" && path === "/api/checkout") return checkout(browser, Number(body.expectedTotal ?? -1), body.failPayment === true);
  if (method === "GET" && path === "/api/orders") return { status: 200, body: browser.orders };
  if (method === "POST" && (match = path.match(/^\/api\/orders\/([^/]+)\/returns$/))) {
    return returnLines(browser, decodeURIComponent(match[1]!), Array.isArray(body.refs) ? body.refs.map(String) : []);
  }
  if (method === "GET" && path === "/api/calls") {
    const after = Number(new URL(request.url ?? "", "http://x").searchParams.get("after") ?? 0);
    return { status: 200, body: browser.calls.filter((c) => c.id > after) };
  }
  if (method === "DELETE" && path === "/api/calls") {
    browser.calls = [];
    return { status: 204, body: null };
  }
  return { status: 404, body: { error: "Not found." } };
}

function browserOf(request: IncomingMessage, response: ServerResponse): Browser {
  const cookie = /(?:^|;\s*)quickstart-browser=([0-9a-f]{32})/.exec(request.headers.cookie ?? "")?.[1];
  const known = cookie ? browsers.get(cookie) : undefined;
  if (known) return known;
  const id = randomUUID().replace(/-/g, "");
  response.setHeader("Set-Cookie", `quickstart-browser=${id}; Path=/; HttpOnly; SameSite=Lax`);
  const browser: Browser = { id, lines: [], codes: [], customer: customers[0]!, orders: [], calls: [], nextLine: 1, nextCall: 1 };
  browsers.set(id, browser);
  return browser;
}

async function readBody(request: IncomingMessage, limit = 256 * 1024): Promise<Uint8Array> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > limit) throw new Error("Body too large");
    chunks.push(chunk as Buffer);
  }
  return Buffer.concat(chunks);
}

const types: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8" };
const publicDir = join(import.meta.dirname, "public");

const server = createServer(async (request, response) => {
  const path = new URL(request.url ?? "/", "http://x").pathname;
  try {
    // Aliya's webhooks (optional): set ALIYA_WEBHOOK_SECRET and point an endpoint in the admin at <shop>/webhooks.
    if (request.method === "POST" && path === "/webhooks") {
      const status = await aliya.receiveWebhook(await readBody(request), request.headers["promotions-signature"] as string | undefined, (event) => {
        console.log(`Webhook ${event.type} (${event.id})`);
      });
      response.writeHead(status).end();
      return;
    }

    if (path.startsWith("/api/")) {
      const browser = browserOf(request, response);
      const raw = request.method === "GET" || request.method === "DELETE" ? new Uint8Array() : await readBody(request);
      const body = raw.length ? (JSON.parse(new TextDecoder().decode(raw)) as Record<string, unknown>) : {};
      const result = await current.run(browser, () => api(request, browser, path, body));
      response.writeHead(result.status, { "Content-Type": "application/json" }).end(result.body === null ? undefined : JSON.stringify(result.body));
      return;
    }

    // The page is plain files: browsers check for a newer copy on every load, so a change shows up at once.
    const file = path === "/" ? "index.html" : path.slice(1);
    if (!/^[a-z]+\.(html|js|css)$/.test(file)) {
      response.writeHead(404).end();
      return;
    }
    const content = await readFile(join(publicDir, file));
    response.writeHead(200, { "Content-Type": types[extname(file)]!, "Cache-Control": "no-cache" }).end(content);
  } catch (error) {
    console.error(error);
    if (!response.headersSent) response.writeHead(500, { "Content-Type": "application/json" }).end(JSON.stringify({ error: "Something went wrong." }));
  }
});

server.listen(port, () => console.log(`Shop on http://localhost:${port}${aliya.configured ? "" : " (no ALIYA_API_KEY: normal prices)"}`));
