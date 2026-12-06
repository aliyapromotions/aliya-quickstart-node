// The page talks only to the shop's own server (/api/...). The shop's server talks to Aliya: the API key never
// reaches the browser.
let currency = 'EUR';
let lastTotal = 0;
let lastCallId = 0;

const $ = (id) => document.getElementById(id);
const money = (cents) => new Intl.NumberFormat(undefined, { style: 'currency', currency }).format(cents / 100);
const escape = (text) => String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

async function call(method, path, body) {
  const response = await fetch(path, {
    method,
    headers: body ? { 'Content-Type': 'application/json' } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  const data = response.status === 204 ? null : await response.json();
  if (!response.ok) throw new Error(data?.error ?? response.statusText);
  return data;
}

async function start() {
  const shop = await call('GET', '/api/shop');
  currency = shop.application.currency;
  $('application').textContent = shop.application.name ? `· ${shop.application.name}` : '';
  if (shop.application.problem) {
    $('problem').textContent = shop.application.problem + ' Until then the shop shows normal prices.';
    $('problem').hidden = false;
  }

  $('customer').innerHTML = shop.customers.map((c) => `<option value="${c.key}">${escape(c.label)}</option>`).join('');
  $('products').innerHTML = shop.products.map((p) => `
    <article class="product">
      <div class="category">${escape(p.category)}${p.onSale ? ' · on sale' : ''}</div>
      <h3>${escape(p.name)}</h3>
      <div class="price">${money(p.price)}</div>
      <button data-sku="${escape(p.sku)}">Add to cart</button>
    </article>`).join('');

  $('calls-panel').hidden = !shop.showCalls;
  renderCart(await call('GET', '/api/cart'));
  renderOrders(await call('GET', '/api/orders'));
  refreshCalls();
}

function renderCart(cart) {
  lastTotal = cart.totals.total;
  $('customer').value = cart.customer;
  if (cart.lines.length === 0) {
    $('cart').innerHTML = '<p class="muted">Your cart is empty.</p>';
    $('checkout').disabled = true;
    return;
  }

  $('checkout').disabled = false;
  const line = (l) => `
    <li>
      <div class="line">
        <span>${escape(l.name)}${l.freeItem ? ' <em>(free gift)</em>' : ''}</span>
        <span>${l.discount ? `<s>${money(l.subtotal)}</s> ` : ''}${money(l.total)}</span>
      </div>
      <div class="line small muted">
        ${l.freeItem ? `<span>× ${l.quantity}</span>` : `<span>
          <button class="qty" data-ref="${l.ref}" data-qty="${l.quantity - 1}" aria-label="One less">−</button>
          ${l.quantity}
          <button class="qty" data-ref="${l.ref}" data-qty="${l.quantity + 1}" aria-label="One more">+</button></span>`}
        <span>${l.labels.map(escape).join(', ')}</span>
      </div>
    </li>`;

  $('cart').innerHTML = `
    ${cart.notice ? `<p class="notice">${escape(cart.notice)}</p>` : ''}
    <ul class="lines">${cart.lines.map(line).join('')}</ul>
    <div class="line"><span>Shipping</span><span>${cart.shipping.discount ? `<s>${money(cart.shipping.subtotal)}</s> ` : ''}${cart.shipping.total ? money(cart.shipping.total) : 'Free'}</span></div>
    ${cart.discounts.map((d) => `<div class="line discount"><span>${escape(d.label)}</span><span>−${money(d.amount)}</span></div>`).join('')}
    <div class="line total"><span>Total</span><span>${money(cart.totals.total)}</span></div>
    ${cart.messages.map((m) => `<p class="message${m.nearMiss ? ' near-miss' : ''}">${escape(m.text)}</p>`).join('')}
    ${cart.codes.map((c) => `
      <div class="code ${c.accepted ? 'accepted' : 'refused'}">
        <span>${escape(c.code)}: ${c.accepted ? 'applied' : escape(c.message ?? 'not applied')}</span>
        <button class="remove-code" data-code="${escape(c.code)}" aria-label="Remove ${escape(c.code)}">×</button>
      </div>`).join('')}`;
}

function renderOrders(orders) {
  if (orders.length === 0) return;
  $('orders').innerHTML = orders.map((o) => `
    <article class="order">
      <div class="line"><strong>${escape(o.id)}</strong><span class="muted small">${escape(o.customerLabel)} · ${new Date(o.placedAt).toLocaleString()}</span></div>
      <ul class="lines">${o.lines.map((l) => `
        <li class="line${l.returned ? ' returned' : ''}">
          <label>${l.ref === 'shipping' ? '' : `<input type="checkbox" value="${l.ref}" ${l.returned ? 'disabled' : ''}> `}${escape(l.name)}${l.ref === 'shipping' ? '' : ` × ${l.quantity}`}${l.returned ? ' (returned)' : ''}</label>
          <span>${money(l.total)}</span>
        </li>`).join('')}</ul>
      <div class="line total"><span>Paid${o.discount ? `, ${money(o.discount)} discount` : ''}</span><span>${money(o.total)}</span></div>
      <button class="return" data-order="${escape(o.id)}">Return the ticked lines</button>
    </article>`).join('');
}

async function refreshCalls() {
  if ($('calls-panel').hidden) return;
  const calls = await call('GET', `/api/calls?after=${lastCallId}`);
  for (const c of calls) {
    if (c.id <= lastCallId) continue; // two refreshes at once ask for the same calls
    lastCallId = c.id;
    const item = document.createElement('li');
    item.innerHTML = `
      <details>
        <summary><span class="status s${String(c.status)[0]}">${c.status || 'failed'}</span> ${c.method} ${escape(c.path)} <span class="muted small">${c.milliseconds} ms</span></summary>
        <div class="bodies">
          <div><h4>Request</h4><pre>${escape(c.request ? JSON.stringify(c.request, null, 2) : '(no body)')}</pre></div>
          <div><h4>Answer</h4><pre>${escape(c.response ? JSON.stringify(c.response, null, 2) : '(no body)')}</pre></div>
        </div>
      </details>`;
    $('calls').prepend(item);
  }
}

async function act(promise) {
  try {
    const result = await promise;
    return result;
  } catch (error) {
    $('checkout-result').innerHTML = `<p class="error">${escape(error.message)}</p>`;
    return null;
  } finally {
    refreshCalls();
  }
}

document.addEventListener('click', async (event) => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.sku) {
    const cart = await act(call('POST', '/api/cart/lines', { sku: target.dataset.sku }));
    if (cart) renderCart(cart);
  } else if (target.classList.contains('qty')) {
    const cart = await act(call('PUT', `/api/cart/lines/${target.dataset.ref}`, { quantity: Number(target.dataset.qty) }));
    if (cart) renderCart(cart);
  } else if (target.classList.contains('remove-code')) {
    const cart = await act(call('DELETE', `/api/cart/codes/${encodeURIComponent(target.dataset.code)}`));
    if (cart) renderCart(cart);
  } else if (target.classList.contains('return')) {
    const refs = [...target.closest('.order').querySelectorAll('input:checked')].map((i) => i.value);
    const order = await act(call('POST', `/api/orders/${encodeURIComponent(target.dataset.order)}/returns`, { refs }));
    if (order) renderOrders(await call('GET', '/api/orders'));
  } else if (target.id === 'clear-calls') {
    await call('DELETE', '/api/calls');
    $('calls').innerHTML = '';
  }
});

$('code-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const code = $('code').value.trim();
  if (!code) return;
  const cart = await act(call('POST', '/api/cart/codes', { code }));
  if (cart) {
    $('code').value = '';
    renderCart(cart);
  }
});

$('customer').addEventListener('change', async () => {
  const cart = await act(call('POST', '/api/customer', { key: $('customer').value }));
  if (cart) renderCart(cart);
});

$('checkout').addEventListener('click', async () => {
  $('checkout-result').innerHTML = '';
  const result = await act(call('POST', '/api/checkout', { expectedTotal: lastTotal, failPayment: $('fail-payment').checked }));
  if (!result) return;
  if (result.status === 'Placed') {
    $('checkout-result').innerHTML = `<p class="ok">Order ${escape(result.order.id)} placed: ${money(result.order.total)} paid.</p>`;
    renderCart(await call('GET', '/api/cart'));
    renderOrders(await call('GET', '/api/orders'));
  } else {
    $('checkout-result').innerHTML = `<p class="error">${escape(result.error)}</p>`;
    renderCart(result.cart);
  }
  refreshCalls();
});

start().catch((error) => {
  $('problem').textContent = `The shop couldn't start: ${error.message}`;
  $('problem').hidden = false;
});
