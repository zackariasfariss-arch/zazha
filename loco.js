/*
 * Beställning och betalning via Locos API. Samma logik som Pong-sajternas kassa,
 * så en rättning där ska göras här också (och tvärtom).
 */
export const LOCO_API = "https://api.thelocoapp.com/graphql";
export const RESTAURANT_ID = "pIM5jisrdy";
export const APP_LABEL = "pong";
const MENU_QUERY = `query($id: ID!) {
  restaurant(id: $id) {
    temporarilyDisabled takeAwayTemporarilyDisabled hasTakeAwayMenu
    paymentMethods { id paymentProvider }
    deliveryLocations(menuType: TakeAway) { id name eatInEnabled takeAwayEnabled }
    deliveryTimeSlots(menuType: TakeAway) { id label value disabled }
    menu { pages { id name categories { id name products {
      id name quantityAvailable
      properties(menuType: TakeAway) {
        id stateId price description imageUrl isActive temporarilyDisabled
        openingHours { productVisibility periods { open { day time } close { day time } } }
        alternativeGroups {
          id name forceChoice minChoices maxChoices isCountable
          alternativeItems { name isDefault countableUsage
            addonProduct { id name properties(menuType: TakeAway) { id stateId price isActive } }
          }
        }
      }
    } } } }
  }
}`;
export class LocoError extends Error {
  code;
}
/** A single attempt: orders and payments must never be sent twice by accident. */
export async function gql(query, variables, token) {
  const response = await fetch(LOCO_API, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: JSON.stringify({ query, variables }),
  });
  const json = await response.json();
  if (json.errors?.length) {
    const error = new LocoError(json.errors[0]?.message || "Något gick fel");
    error.code = json.errors[0]?.extensions?.code;
    throw error;
  }
  return json.data;
}
/** The restaurant can switch takeaway off by hand, even during its opening hours. */
export function takeawayOpen(menu) {
  if (menu.temporarilyDisabled || menu.takeAwayTemporarilyDisabled) return false;
  if (menu.hasTakeAwayMenu === false) return false;
  return menu.deliveryTimeSlots.some((slot) => !slot.disabled);
}
export async function loadTakeawayMenu() {
  const data = await gql(MENU_QUERY, { id: RESTAURANT_ID });
  const { menu, ...rest } = data.restaurant;
  return { ...rest, pages: menu.pages };
}
/** Weekday name and time at the restaurant, regardless of the visitor's time zone. */
export function stockholmClock(date) {
  const parts = new Intl.DateTimeFormat("en-GB", {
    weekday: "long",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
    timeZone: "Europe/Stockholm",
  }).formatToParts(date);
  const part = (type) => parts.find((p) => p.type === type)?.value ?? "";
  return { day: part("weekday"), time: `${part("hour")}:${part("minute")}:${part("second")}` };
}
export function isOpenNow(hours, date) {
  if (!hours || hours.productVisibility === "AlwaysVisible") return true;
  const { day, time } = stockholmClock(date);
  return hours.periods.some((p) => {
    const closes = p.close?.time || "23:59:59";
    // Wednesday to Saturday the drinks are open past midnight, so a period can end the next day.
    if (p.close && p.close.day !== p.open.day) {
      return (p.open.day === day && time >= p.open.time) || (p.close.day === day && time <= closes);
    }
    return p.open.day === day && time >= p.open.time && time <= closes;
  });
}
export function availableItems(group) {
  return group.alternativeItems.filter(
    (item) =>
      !item.addonProduct ||
      (item.addonProduct.properties && item.addonProduct.properties.isActive !== false),
  );
}
/** The lowest price a guest can pay for a product. */
export function fromPrice(product) {
  const properties = product.properties;
  const base = properties?.price ?? 0;
  const required = (properties?.alternativeGroups ?? []).reduce((sum, group) => {
    if (minChoices(group) === 0) return sum;
    const prices = availableItems(group).map((i) => i.addonProduct?.properties?.price ?? 0);
    return prices.length ? sum + Math.min(...prices) * minChoices(group) : sum;
  }, 0);
  return base + required;
}
/** True when the price can go up with the guest's choices. */
export function hasPricedChoices(product) {
  return (product.properties?.alternativeGroups ?? []).some((group) =>
    availableItems(group).some((item) => (item.addonProduct?.properties?.price ?? 0) > 0),
  );
}
export function isOrderable(product, date) {
  const p = product.properties;
  if (!p || !p.isActive || p.temporarilyDisabled || product.quantityAvailable === 0) return false;
  if (fromPrice(product) <= 0) return false;
  return isOpenNow(p.openingHours, date);
}
/** Pages and categories with something to order right now, in the menu's own order. */
export function orderablePages(pages, date) {
  return pages
    .map((page) => ({
      ...page,
      categories: page.categories
        .map((c) => ({ ...c, products: c.products.filter((p) => isOrderable(p, date)) }))
        .filter((c) => c.products.length > 0),
    }))
    .filter((page) => page.categories.length > 0);
}
/** Takeaway collected at the dedicated pickup point when the restaurant has one. */
export function pickupLocation(locations) {
  const takeaway = locations.filter((l) => l.takeAwayEnabled !== false);
  return takeaway.find((l) => l.eatInEnabled === false) ?? takeaway[0] ?? null;
}
/** Only minChoices makes a choice required: Loco's forceChoice just shows the group expanded. */
export function minChoices(group) {
  return group.minChoices ?? 0;
}
export function choiceCount(group, selected = {}) {
  return group.alternativeItems.reduce(
    (sum, item) => sum + (selected[item.name] ?? 0) * (item.countableUsage ?? 1),
    0,
  );
}
export function isSingleChoice(group) {
  return (
    !group.isCountable &&
    group.maxChoices === 1 &&
    group.alternativeItems.every((i) => (i.countableUsage ?? 1) === 1)
  );
}
export function defaultSelections(product) {
  const selections = {};
  for (const group of product.properties?.alternativeGroups ?? []) {
    const defaults = availableItems(group).filter((i) => i.isDefault);
    selections[group.id] = Object.fromEntries(defaults.map((i) => [i.name, 1]));
  }
  return selections;
}
export function changeSelection(group, selected, name, count) {
  const next = { ...selected };
  if (count <= 0) {
    delete next[name];
    return next;
  }
  if (!group.isCountable && count > 1) return selected;
  if (isSingleChoice(group)) return { [name]: 1 };
  next[name] = count;
  return choiceCount(group, next) <= (group.maxChoices ?? Infinity) ? next : selected;
}
/** The choices that still stop the dish from being added. */
export function missingGroups(product, selections) {
  return (product.properties?.alternativeGroups ?? []).filter((group) => {
    const count = choiceCount(group, selections[group.id]);
    return count < minChoices(group) || count > (group.maxChoices ?? Infinity);
  });
}
export function validSelections(product, selections) {
  return missingGroups(product, selections).length === 0;
}
export function makeCartLine(product, selections, count, comment = "") {
  const note = comment.trim();
  const properties = product.properties;
  if (!properties) throw new Error("Produkten går inte att beställa");
  const alternatives = [];
  const labels = [];
  let unitPrice = properties.price ?? 0;
  for (const group of properties.alternativeGroups ?? []) {
    for (const item of availableItems(group)) {
      const chosen = selections[group.id]?.[item.name] ?? 0;
      if (chosen <= 0) continue;
      const addon = item.addonProduct?.properties;
      unitPrice += (addon?.price ?? 0) * chosen;
      labels.push(chosen > 1 ? `${chosen} × ${item.name}` : item.name);
      alternatives.push({
        alternativeGroupId: group.id,
        alternativeItemName: item.name,
        count: chosen,
        ...(item.addonProduct && addon
          ? { addonProduct: { productId: addon.id, productStateId: addon.stateId } }
          : {}),
      });
    }
  }
  return {
    // A different comment makes a line of its own: the kitchen has to tell them apart.
    key: JSON.stringify([product.id, properties.stateId, alternatives, note]),
    productId: product.id,
    orderProductId: properties.id,
    stateId: properties.stateId,
    name: product.name,
    imageUrl: properties.imageUrl,
    unitPrice,
    count,
    labels,
    alternatives,
    ...(note ? { note } : {}),
  };
}
/** The choices on a cart line, to open it again for changes. */
export function lineSelections(line) {
  const selections = {};
  for (const alternative of line.alternatives) {
    selections[alternative.alternativeGroupId] = {
      ...selections[alternative.alternativeGroupId],
      [alternative.alternativeItemName]: alternative.count,
    };
  }
  return selections;
}
export function findProduct(pages, id) {
  for (const page of pages) {
    for (const category of page.categories) {
      const product = category.products.find((p) => p.id === id);
      if (product) return product;
    }
  }
  return undefined;
}
/** The photo of every product on the menu, by product id. */
export function productImages(pages) {
  const images = new Map();
  for (const page of pages) {
    for (const category of page.categories) {
      for (const product of category.products) {
        const image = product.properties?.imageUrl;
        if (image && !images.has(product.id)) images.set(product.id, image);
      }
    }
  }
  return images;
}
export function addToCart(cart, line) {
  const existing = cart.find((l) => l.key === line.key);
  if (!existing) return [...cart, line];
  return cart.map((l) => (l.key === line.key ? { ...l, count: l.count + line.count } : l));
}
/** Swaps a changed line in place, or joins it with an identical line already in the cart. */
export function replaceLine(cart, key, line) {
  const twin = line.key !== key && cart.find((l) => l.key === line.key);
  if (twin) {
    return cart
      .filter((l) => l.key !== key)
      .map((l) => (l.key === line.key ? { ...l, count: l.count + line.count } : l));
  }
  return cart.map((l) => (l.key === key ? line : l));
}
export function changeLineCount(cart, key, count) {
  return count <= 0
    ? cart.filter((l) => l.key !== key)
    : cart.map((l) => (l.key === key ? { ...l, count } : l));
}
export const cartTotal = (cart) => cart.reduce((sum, line) => sum + line.unitPrice * line.count, 0);
export const cartCount = (cart) => cart.reduce((sum, line) => sum + line.count, 0);
export function formatPrice(ore) {
  return `${Math.round(ore / 100)} kr`;
}
/* ---------- Order and payment ---------- */
const CART_KEY = "zazha_cart";
const uuid = () => crypto.randomUUID();
function storage(kind) {
  try {
    return window[kind];
  } catch {
    return null;
  }
}
function readJson(kind, key) {
  try {
    const raw = storage(kind)?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}
function writeJson(kind, key, value) {
  try {
    if (value == null) storage(kind)?.removeItem(key);
    else storage(kind)?.setItem(key, JSON.stringify(value));
  } catch {
    // Without storage the order still works; it just cannot be resumed.
  }
}
export const loadSavedCart = () =>
  (readJson("localStorage", CART_KEY) ?? []).filter((line) => line.orderProductId);
export const saveCart = (cart) => writeJson("localStorage", CART_KEY, cart.length ? cart : null);
export async function loadTerms() {
  const data = await gql("{ currentTermsOfService { id url } }");
  return data.currentTermsOfService;
}
const TOKEN_KEY = "zazha_guest_token";
/** A guest session for this visit, created only once the guest has accepted the terms. */
export async function guestToken(termsId) {
  const saved = readJson("sessionStorage", TOKEN_KEY);
  if (saved) {
    try {
      await gql("{ me { id } }", undefined, saved);
      return saved;
    } catch {
      writeJson("sessionStorage", TOKEN_KEY, null);
    }
  }
  const data = await gql(
    "mutation($input: EphemeralAccessTokenInput!) { createEphemeralAccessToken(input: $input) { parseToken } }",
    { input: { acceptedTermsOfServiceId: termsId } },
  );
  const token = data.createEphemeralAccessToken.parseToken;
  writeJson("sessionStorage", TOKEN_KEY, token);
  return token;
}
function installationId() {
  const saved = readJson("localStorage", "zazha_installation_id");
  if (saved) return saved;
  const id = uuid();
  writeJson("localStorage", "zazha_installation_id", id);
  return id;
}
/**
 * Comments on dishes and on the order share one field, the same way the kiosks send them:
 * the message on the order is the one place the kitchen reliably sees.
 */
export function kitchenMessage(request) {
  const dishes = request.cart.filter((l) => l.note).map((l) => `${l.name}: ${l.note}`);
  const order = request.message.trim();
  return [...dishes, ...(order ? [order] : [])].join("\n");
}
export function orderInput(request, ids) {
  return {
    idempotencyKey: ids.key,
    appLabel: APP_LABEL,
    type: "TakeAway",
    transactionChannel: "Web",
    installationId: ids.installation,
    items: request.cart.map((line) => ({
      count: line.count,
      product: { productId: line.orderProductId, productStateId: line.stateId },
      alternatives: line.alternatives,
    })),
    // Loco refuses the order if its total differs from what the guest was shown.
    expectedTotalAmount: cartTotal(request.cart),
    tip: 0,
    deliveryTime: request.deliveryTime,
    deliveryLocationId: request.deliveryLocationId,
    ...(kitchenMessage(request) ? { message: kitchenMessage(request) } : {}),
  };
}
export async function createOrder(request) {
  const data = await gql(
    "mutation($rid: ID!, $input: OrderIntentInput!) { createOrderIntent(restaurantId: $rid, input: $input) { id totalAmountPayable vatAmountPayable } }",
    {
      rid: RESTAURANT_ID,
      input: orderInput(request, { key: uuid(), installation: installationId() }),
    },
    request.token,
  );
  return data.createOrderIntent;
}
export function paymentInput(order, choice, method, key) {
  return {
    idempotencyKey: key,
    totalAmount: order.totalAmountPayable,
    vatAmount: order.vatAmountPayable,
    tipAmount: 0,
    paymentMethodId: method.id,
    paymentProvider: method.paymentProvider,
    ...(choice === "card" ? { stripePaymentMethod: "Card" } : {}),
  };
}
export function methodFor(choice, methods) {
  return (
    methods.find((m) => m.paymentProvider === (choice === "card" ? "Stripe" : "Swish")) ?? null
  );
}
export async function createPayment(order, choice, methods, token) {
  const method = methodFor(choice, methods);
  if (!method) throw new Error("Betalningssättet är inte tillgängligt just nu");
  const data = await gql(
    "mutation($oid: ID!, $input: PaymentIntentInput!) { createPaymentIntent(orderIntentId: $oid, input: $input) { id finalizeAccessToken action { type url stripeClientSecret qrCodeValue deadline } } }",
    { oid: order.id, input: paymentInput(order, choice, method, uuid()) },
    token,
  );
  return data.createPaymentIntent;
}
const TEMPORARY_CODES = new Set(["CONCURRENT_UPDATE_BLOCKED", "INTERNAL_SERVER_ERROR"]);
const FINALIZE_ATTEMPTS = 5;
const RETRY_DELAY_MS = 300;
// Anything other than an answer from Loco is a lost connection, which is also worth retrying.
const isTemporary = (error) =>
  !(error instanceof LocoError) || TEMPORARY_CODES.has(error.code ?? "");
/**
 * Loco can answer that an order is busy right after a payment. By then the guest has paid,
 * so giving up at once would leave a paid order that the kitchen never receives.
 */
export async function retryFinalize(
  attempt,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
) {
  for (let tries = 1; ; tries++) {
    try {
      return await attempt();
    } catch (error) {
      if (tries >= FINALIZE_ATTEMPTS || !isTemporary(error)) throw error;
      await wait(RETRY_DELAY_MS * tries);
    }
  }
}
const finalizePayment = (paymentId, accessToken, token) =>
  gql(
    "mutation($pid: ID!, $t: String) { finalizePaymentIntent(paymentIntentId: $pid, accessToken: $t) { id state } }",
    { pid: paymentId, t: accessToken || token },
    token,
  );
/** The kitchen gets the order here. A paid order that fails to finalize must be reported. */
export async function finalizeOrder(orderId, token) {
  const data = await retryFinalize(() =>
    gql(
      "mutation($oid: ID!) { finalizeOrderIntent(orderIntentId: $oid) { id receiptViewKey } }",
      { oid: orderId },
      token,
    ),
  );
  const order = data.finalizeOrderIntent;
  let html = null;
  if (order.receiptViewKey) {
    try {
      const receipt = await gql(
        "query($oid: ID!, $vk: String!) { receipt(orderId: $oid, viewKey: $vk) { html } }",
        { oid: order.id, vk: order.receiptViewKey },
      );
      html = receipt.receipt.html;
    } catch {
      // The order is placed; only the receipt is missing.
    }
  }
  return { orderId: order.id, html };
}
export const PAID_NOT_FINALIZED =
  "Betalningen gick igenom men ordern kunde inte skickas till köket. Ring oss så löser vi det.";
export async function finishCardPayment(order, payment, token) {
  try {
    await retryFinalize(() => finalizePayment(payment.id, payment.finalizeAccessToken, token));
    return await finalizeOrder(order.id, token);
  } catch {
    throw new Error(PAID_NOT_FINALIZED);
  }
}
// Survives a reload: the guest leaves for the Swish app and the phone may reload the tab.
const PENDING_KEY = "zazha_pending_swish";
export const loadPendingSwish = () => readJson("sessionStorage", PENDING_KEY);
export const savePendingSwish = (pending) => writeJson("sessionStorage", PENDING_KEY, pending);
/** Asks Loco every three seconds; the payment can be finalized once Swish has confirmed it. */
export async function waitForSwish(pending, signal) {
  while (Date.now() < pending.deadline) {
    await new Promise((resolve) => setTimeout(resolve, 3000));
    if (signal.aborted) throw new DOMException("Aborted", "AbortError");
    try {
      await finalizePayment(pending.paymentId, pending.finalizeAccessToken, pending.token);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (/cancel|fail|decline|expired|avbruten|reject/i.test(message)) {
        throw new Error("Swish-betalningen avbröts");
      }
      continue;
    }
    try {
      return await finalizeOrder(pending.orderId, pending.token);
    } catch {
      throw new Error(PAID_NOT_FINALIZED);
    }
  }
  throw new Error("Swish-betalningen tog för lång tid. Kontrollera Swish-appen och försök igen.");
}
/** Best effort: leaves no unpaid order behind when a payment is cancelled or fails. */
export async function abandonOrder(orderId, paymentId, token, restaurantId = RESTAURANT_ID) {
  try {
    if (paymentId) {
      await gql(
        "mutation($pid: ID!) { cancelPaymentIntent(paymentIntentId: $pid) { id state } }",
        { pid: paymentId },
        token,
      );
    }
    await gql(
      "mutation($rid: ID!, $oid: ID!) { cancelOrderIntent(restaurantId: $rid, orderIntentId: $oid, input: {}) { id state } }",
      { rid: restaurantId, oid: orderId },
      token,
    );
  } catch {
    // Loco expires unpaid orders on its own.
  }
}
/** Stripe also reports wallets such as Link, which should not get a button here. */
export const isSupportedWallet = (available) =>
  Boolean(available?.["applePay"] || available?.["googlePay"]);
let stripePromise = null;
/** Payments are charged on Loco's platform account, so only its public key is needed. */
export function loadStripe() {
  stripePromise ??= (async () => {
    const response = await fetch("https://api.thelocoapp.com/v1/white-labels/" + APP_LABEL);
    const { stripePublicKey } = await response.json();
    if (!stripePublicKey) throw new Error("Kortbetalning är inte tillgänglig just nu");
    if (!window.Stripe) {
      await new Promise((resolve, reject) => {
        const script = document.createElement("script");
        script.src = "https://js.stripe.com/v3/";
        script.onload = () => resolve();
        script.onerror = () => reject(new Error("Kunde inte ladda kortbetalningen"));
        document.head.appendChild(script);
      });
    }
    if (!window.Stripe) throw new Error("Kunde inte ladda kortbetalningen");
    return window.Stripe(stripePublicKey);
  })().catch((error) => {
    stripePromise = null;
    throw error;
  });
  return stripePromise;
}
