/*
 * ZAZHAs beställningssida: menyn, varukorgen och kassan.
 * Rätter, priser, bilder och tider kommer från Loco, så ändringar i backoffice syns direkt här.
 */
import {
  abandonOrder,
  addToCart,
  availableItems,
  cartCount,
  cartTotal,
  changeLineCount,
  changeSelection,
  choiceCount,
  createOrder,
  createPayment,
  defaultSelections,
  findProduct,
  finishCardPayment,
  formatPrice,
  fromPrice,
  guestToken,
  isOpenNow,
  isSingleChoice,
  isSupportedWallet,
  lineSelections,
  loadPendingSwish,
  loadSavedCart,
  loadStripe,
  loadTakeawayMenu,
  loadTerms,
  makeCartLine,
  methodFor,
  minChoices,
  missingGroups,
  orderablePages,
  PAID_NOT_FINALIZED,
  pickupLocation,
  replaceLine,
  saveCart,
  savePendingSwish,
  stockholmClock,
  takeawayOpen,
  waitForSwish,
} from "./loco.js";

const ADDRESS = "Medborgarplatsen 3";
const PHONE = "073\u2011064\u00a000\u00a029"; // hårt bindestreck och blanksteg: numret bryts aldrig
const root = document.getElementById("order");

let menu = null;
let cart = loadSavedCart();
let cleanup = () => {};

/* ---------- Hjälpare ---------- */

/** Skapar ett element. Text från menyn hamnar alltid som text, aldrig som HTML. */
function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props ?? {})) {
    if (value == null || value === false) continue;
    if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
    else if (key === "class") el.className = value;
    else if (key in el && typeof value !== "string") el[key] = value;
    else el.setAttribute(key, value === true ? "" : value);
  }
  el.append(...children.flat(Infinity).filter((c) => c != null && c !== false));
  return el;
}

const isPhone = () => /iPhone|iPad|iPod|Android/i.test(navigator.userAgent);

/** "01 PORK FICTION" i Loco blir "01" och "Pork Fiction", som på den tryckta menyn. */
function dishName(raw) {
  const [, number, rest] = raw.trim().match(/^(\d\d)\s+(.+)$/) ?? [null, null, raw.trim()];
  if (rest !== rest.toUpperCase()) return { number, name: rest };
  const name = rest
    .split(" ")
    .map((word) => {
      if (word === "ZAZHA" || /^\d/.test(word)) return word;
      if (word === "ST") return "st";
      return word.charAt(0) + word.slice(1).toLowerCase();
    })
    .join(" ");
  return { number, name };
}

/** Beskrivningen, med allergenerna på en egen rad. */
function description(text) {
  if (!text) return [];
  const [about, contains] = text.split(/\s*Innehåller:\s*/);
  return [
    about && h("span", { class: "item-desc" }, about),
    contains && h("span", { class: "item-contains" }, h("b", {}, "Innehåller: "), contains),
  ];
}

const stepper = (value, min, label, onChange) =>
  h(
    "div",
    { class: "stepper" },
    h("button", { type: "button", disabled: value <= min, "aria-label": `Minska ${label}`, onclick: () => onChange(value - 1) }, "−"),
    h("span", {}, String(value)),
    h("button", { type: "button", "aria-label": `Öka ${label}`, onclick: () => onChange(value + 1) }, "+"),
  );

function show(...nodes) {
  cleanup();
  cleanup = () => {};
  root.replaceChildren(...nodes);
}

const toTop = () => window.scrollTo({ top: 0, behavior: "instant" });

function setCart(next) {
  cart = next;
  saveCart(cart);
}

/**
 * Hämtar menyn. Lördagens deal (05 Karaage Kid) ligger under "Sides" i Loco. Numrerade rätter
 * är bowls och ramen, så en sådan bland sides visas under Dagens deals i stället.
 */
async function loadMenu() {
  const next = await loadTakeawayMenu();
  const deals = next.pages.find((page) => /DEAL/i.test(page.name))?.categories[0];
  if (deals) {
    for (const category of next.pages.filter((p) => /SIDES/i.test(p.name)).flatMap((p) => p.categories)) {
      deals.products.push(...category.products.filter((p) => /^\d\d /.test(p.name)));
      category.products = category.products.filter((p) => !/^\d\d /.test(p.name));
    }
  }
  menu = next;
}

/**
 * Tar bort rätter som inte längre kan beställas eller har ändrats sedan de lades i varukorgen,
 * till exempel gårdagens deal. Returnerar ett meddelande till gästen om något togs bort.
 */
function pruneCart() {
  if (!menuTime().kitchenOpen) return null;
  const pages = orderablePages(menu.pages, new Date());
  const gone = cart.filter((l) => findProduct(pages, l.productId)?.properties.stateId !== l.stateId);
  if (!gone.length) return null;
  setCart(cart.filter((l) => !gone.includes(l)));
  return `${gone.map((l) => dishName(l.name).name).join(", ")} går inte att beställa just nu och togs bort från varukorgen.`;
}

/* ---------- Kökets tider ---------- */

const isDrinks = (page) => /ALKOHOLFRITT|DRYCK|LÄSK/i.test(page.name);
const foodPages = (date) => orderablePages(menu.pages, date).filter((page) => !isDrinks(page));

const HOUR = 3_600_000;

/** Nu när köket är öppet. Annars nästa gång det öppnar, så att menyn kan visas ändå. */
function menuTime() {
  const now = new Date();
  if (foodPages(now).length) return { date: now, kitchenOpen: true };
  const start = Math.ceil(now.getTime() / (HOUR / 4)) * (HOUR / 4);
  for (let i = 0; i < 7 * 24 * 4; i++) {
    const date = new Date(start + (i * HOUR) / 4);
    if (foodPages(date).length) return { date, kitchenOpen: false };
  }
  return { date: now, kitchenOpen: false };
}

const DAYS = { Monday: "måndag", Tuesday: "tisdag", Wednesday: "onsdag", Thursday: "torsdag", Friday: "fredag", Saturday: "lördag", Sunday: "söndag" };

/** Hämttider då köket lagar allt i varukorgen: restaurangen har öppet längre än köket. */
function pickupSlots() {
  const open = menu.deliveryTimeSlots.filter((slot) => !slot.disabled);
  const food = menu.pages.filter((page) => !isDrinks(page));
  const hours = cart
    .map((line) => findProduct(food, line.productId)?.properties?.openingHours)
    .filter(Boolean);
  const served = open.filter((slot) => hours.every((o) => isOpenNow(o, new Date(slot.value))));
  // Strax före stängning hinner maten inte bli klar innan, men den lagas ändå.
  return served.length ? served : open.slice(0, 1);
}

/* ---------- Menyn ---------- */

function itemButton(product, kitchenOpen) {
  const { number, name } = dishName(product.name);
  const p = product.properties;
  const inCart = cart.filter((l) => l.productId === product.id).reduce((n, l) => n + l.count, 0);
  return h(
    kitchenOpen ? "button" : "div",
    {
      class: `item${inCart ? " in-cart" : ""}`,
      type: kitchenOpen && "button",
      "data-product": product.id,
      onclick: kitchenOpen && (() => openDish(product)),
    },
    h(
      "span",
      { class: "item-img" },
      p.imageUrl && h("img", { src: p.imageUrl, alt: "", loading: "lazy", decoding: "async" }),
      h("span", { class: "item-plus", "aria-hidden": "true" }, inCart ? String(inCart) : "+"),
    ),
    h(
      "span",
      {},
      h(
        "span",
        { class: "item-row" },
        number && h("span", { class: "item-no" }, number),
        h("span", { class: "item-name" }, name),
        h("span", { class: "item-price" }, formatPrice(fromPrice(product))),
      ),
      description(p.description),
    ),
  );
}

function section(page, date, kitchenOpen) {
  const deals = /DEAL/i.test(page.name);
  const day = DAYS[stockholmClock(date).day];
  return h(
    "section",
    { class: `sect${deals ? " deals" : ""}`, id: `kat-${page.id}` },
    h(
      "div",
      { class: "sect-head" },
      h("h2", {}, page.name),
      deals && h("p", {}, `Bara ${day}`),
    ),
    page.categories.map((category) => [
      page.categories.length > 1 && h("h3", {}, category.name),
      h("div", { class: "items" }, category.products.map((p) => itemButton(p, kitchenOpen))),
    ]),
  );
}

function categoryBar(pages) {
  const buttons = pages.map((page) =>
    h(
      "button",
      {
        type: "button",
        onclick: () => document.getElementById(`kat-${page.id}`).scrollIntoView({ behavior: "smooth" }),
      },
      page.name,
    ),
  );
  const bar = h("nav", { class: "cats", "aria-label": "Menykategorier" }, buttons);
  let current = -1;
  const update = () => {
    const tops = pages.map((p) => document.getElementById(`kat-${p.id}`)?.getBoundingClientRect().top ?? 0);
    const atEnd = window.innerHeight + window.scrollY >= document.body.scrollHeight - 4;
    const next = atEnd ? pages.length - 1 : Math.max(0, tops.findLastIndex((top) => top < 180));
    if (next === current) return;
    buttons[current]?.removeAttribute("aria-current");
    buttons[next]?.setAttribute("aria-current", "true");
    current = next;
    const button = buttons[next];
    if (button) bar.scrollTo({ left: button.offsetLeft - (bar.clientWidth - button.offsetWidth) / 2, behavior: "smooth" });
  };
  window.addEventListener("scroll", update, { passive: true });
  return { bar, update, stop: () => window.removeEventListener("scroll", update) };
}

const posterTop = (title, ...info) =>
  h(
    "header",
    { class: "poster-top" },
    h("img", { class: "poster-cat", src: "images/bestall-katt.webp", alt: "ZAZHA", width: 660, height: 516 }),
    h("p", { class: "poster-title" }, title),
    info,
  );

function closedNotice(date, kitchenOpen) {
  if (kitchenOpen && takeawayOpen(menu)) return null;
  if (kitchenOpen) return `Vi tar inte emot beställningar för avhämtning just nu. Ring oss på ${PHONE}.`;
  const { day, time } = stockholmClock(date);
  const today = stockholmClock(new Date()).day === day;
  return `Köket är stängt just nu. Vi öppnar ${today ? "idag" : `på ${DAYS[day]}`} kl. ${time.slice(0, 5)} – så här ser menyn ut då.`;
}

function showMenu(notice) {
  const { date, kitchenOpen } = menuTime();
  const canOrder = kitchenOpen && takeawayOpen(menu);
  const pages = orderablePages(menu.pages, date);
  const closed = closedNotice(date, kitchenOpen);
  const first = menu.deliveryTimeSlots.find((slot) => !slot.disabled);
  const categories = categoryBar(pages);
  show(
    h(
      "div",
      { class: `sheet poster${canOrder ? "" : " closed"}` },
      posterTop(
        "Beställ & hämta",
        h("p", { class: "poster-info" }, canOrder && first && h("span", {}, `Hämta tidigast ${first.label}`), h("span", {}, ADDRESS)),
        h("p", { class: "poster-allergy" }, `Allergisk? Ring oss på ${PHONE} – vi hjälper gärna till.`),
      ),
      notice && h("p", { class: "note error", role: "alert" }, notice),
      closed && h("p", { class: "note" }, closed),
      categories.bar,
      pages.map((page) => section(page, date, canOrder)),
    ),
    canOrder && cart.length
      ? h(
          "button",
          { type: "button", class: "cart-bar", onclick: openCheckout },
          h("span", {}, `Varukorg · ${cartCount(cart)} st`),
          h("span", {}, `${formatPrice(cartTotal(cart))} →`),
        )
      : "",
  );
  document.body.classList.toggle("has-cart", Boolean(canOrder && cart.length));
  categories.update();
  cleanup = () => {
    categories.stop();
    document.body.classList.remove("has-cart");
  };
}

/** Ritar om menyn utan att gästen tappar sin plats på sidan. */
function refreshMenu(productId) {
  const y = window.scrollY;
  showMenu();
  window.scrollTo({ top: y, behavior: "instant" });
  root.querySelector(`[data-product="${CSS.escape(productId)}"]`)?.focus({ preventScroll: true });
}

/* ---------- En rätt: val, önskemål och antal ---------- */

function openDish(product, editing, onSaved = () => refreshMenu(product.id)) {
  const p = product.properties;
  const { number, name } = dishName(product.name);
  const groups = (p.alternativeGroups ?? []).filter((g) => availableItems(g).length > 0 || choiceCount(g) > 0);
  let selections = editing ? lineSelections(editing) : defaultSelections(product);
  let count = editing?.count ?? 1;
  let flagged = false;

  const choices = h("div", {});
  const foot = h("div", { class: "dish-foot" });
  const comment = h("textarea", { class: "input", id: "dish-note", rows: 2, maxLength: 200, placeholder: "Uppfylls om möjligt" });
  comment.value = editing?.note ?? "";

  const groupView = (group) => {
    const selected = selections[group.id] ?? {};
    const required = minChoices(group);
    const done = choiceCount(group, selected) >= required;
    const hint = required
      ? done ? "Klart ✓" : `Välj ${required === group.maxChoices ? required : `minst ${required}`}`
      : group.maxChoices ? `Valfritt · högst ${group.maxChoices}` : "Valfritt";
    const change = (item, n) => {
      selections = { ...selections, [group.id]: changeSelection(group, selected, item.name, n) };
      const index = [...choices.querySelectorAll("input, button")].indexOf(document.activeElement);
      draw();
      choices.querySelectorAll("input, button")[index]?.focus({ preventScroll: true });
    };
    return h(
      "fieldset",
      { class: `group${required ? " required" : ""}${done ? " done" : flagged ? " missing" : ""}`, "data-group": group.id },
      h("legend", { class: "sr-only" }, group.name),
      h("div", { class: "group-head" }, h("span", { class: "group-title" }, group.name), h("span", { class: "group-hint" }, hint)),
      availableItems(group).map((item) => {
        const price = item.addonProduct?.properties?.price ?? 0;
        const extra = price > 0 && h("em", {}, `+${formatPrice(price)}`);
        const chosen = selected[item.name] ?? 0;
        if (group.isCountable) {
          return h("div", { class: "choice" }, h("span", {}, item.name), extra, stepper(chosen, 0, item.name, (n) => change(item, n)));
        }
        return h(
          "label",
          { class: "choice" },
          h("input", {
            type: isSingleChoice(group) && required ? "radio" : "checkbox",
            name: `group-${group.id}`,
            checked: chosen > 0,
            onchange: (e) => change(item, e.target.checked ? 1 : 0),
          }),
          h("span", {}, item.name),
          extra,
        );
      }),
    );
  };

  const save = () => {
    const missing = missingGroups(product, selections);
    if (missing.length) {
      flagged = true;
      draw();
      choices.querySelector(`[data-group="${CSS.escape(missing[0].id)}"]`)?.scrollIntoView({ behavior: "smooth", block: "center" });
      return;
    }
    const line = makeCartLine(product, selections, count, comment.value);
    setCart(editing ? replaceLine(cart, editing.key, line) : addToCart(cart, line));
    dialog.close();
    onSaved();
  };

  function draw() {
    choices.replaceChildren(...groups.map(groupView));
    const price = makeCartLine(product, selections, count).unitPrice * count;
    foot.replaceChildren(
      stepper(count, 1, "antal", (n) => {
        count = n;
        draw();
      }),
      h("button", { type: "button", class: "btn", onclick: save }, `${editing ? "Spara" : "Lägg till"} · ${formatPrice(price)}`),
    );
  }

  const dialog = h(
    "dialog",
    { class: "dish", "aria-label": name, onclose: () => dialog.remove(), onclick: (e) => e.target === dialog && dialog.close() },
    h("button", { type: "button", class: "dish-close", "aria-label": "Stäng", onclick: () => dialog.close() }, "✕"),
    h(
      "div",
      { class: "dish-scroll" },
      p.imageUrl && h("img", { class: "dish-img", src: p.imageUrl, alt: "" }),
      h(
        "div",
        { class: "dish-body" },
        h("h2", { class: "dish-name" }, number ? `${number} ${name}` : name),
        description(p.description),
        choices,
        h(
          "div",
          { class: "group" },
          h("label", { class: "field", for: "dish-note" }, "Önskemål om rätten"),
          comment,
        ),
      ),
    ),
    foot,
  );
  draw();
  document.body.append(dialog);
  dialog.showModal();
}

/* ---------- Kassan ---------- */

const errorText = (error) => (error instanceof Error ? error.message : "Något gick fel");

async function openCheckout() {
  showCheckout();
  toTop();
  try {
    // Nya hämttider: de som visas kan ha hunnit passera.
    await loadMenu();
    const notice = pruneCart();
    root.querySelector(".checkout")?.dispatchEvent(new CustomEvent("menu", { detail: notice }));
  } catch {
    // Den förra menyn duger; Loco säger ifrån om något har ändrats.
  }
}

function showCheckout(notice) {
  const canSwish = Boolean(methodFor("swish", menu.paymentMethods));
  const canCard = Boolean(methodFor("card", menu.paymentMethods));
  let choice = canSwish ? "swish" : "card";
  let slotValue = null;
  let terms = null;
  let busy = false;
  let error = notice ?? null;
  let stripe = null;
  let cardElement = null;
  let cardReady = false;
  let walletButton = null;
  let walletFor = null;
  let alive = true;

  const lines = h("div", {});
  const total = h("div", { class: "total" });
  const slotSelect = h("select", { class: "input", id: "pickup", onchange: (e) => { slotValue = e.target.value; update(); } });
  const slotHint = h("p", { class: "hint" }, `Du hämtar maten på ${ADDRESS}.`);
  const message = h("textarea", { class: "input", id: "message", rows: 2, maxLength: 300, placeholder: "Uppfylls om möjligt" });
  const cardBox = h("div", { class: "card-box", hidden: true });
  const accepted = h("input", { type: "checkbox", onchange: () => update() });
  const termsLink = h("a", { target: "_blank", rel: "noopener" }, "villkoren");
  const problem = h("p", { class: "note error", role: "alert", hidden: true });
  const payButton = h("button", { type: "button", class: "btn", onclick: pay });
  const walletBox = h("div", { class: "wallet", hidden: true });

  const payOption = (value, label) =>
    h(
      "label",
      {},
      h("input", { class: "sr-only", type: "radio", name: "pay", checked: choice === value, onchange: () => { choice = value; mountCard(); update(); } }),
      label,
    );

  const view = h(
    "div",
    { class: "checkout", onmenu: (e) => { error = e.detail ?? error; drawLines(); update(); } },
    h("div", {}, h("h2", {}, "Din beställning"), lines, total),
    h(
      "div",
      {},
      h("h2", {}, "Hämta & betala"),
      h("div", { class: "step" }, h("label", { class: "field", for: "pickup" }, "Hämtas klockan"), slotSelect, slotHint),
      h("div", { class: "step" }, h("label", { class: "field", for: "message" }, "Meddelande till köket"), message),
      h(
        "fieldset",
        { class: "step" },
        h("legend", { class: "field" }, "Betala med"),
        h("div", { class: "pay" }, canSwish && payOption("swish", "Swish"), canCard && payOption("card", "Kort")),
        cardBox,
      ),
      h("label", { class: "terms" }, accepted, h("span", {}, "Jag godkänner ", termsLink, " för beställning.")),
      problem,
      payButton,
      walletBox,
    ),
  );

  const slot = () => {
    const slots = pickupSlots();
    return slots.find((s) => s.value === slotValue) ?? slots[0];
  };
  const isOpen = () => takeawayOpen(menu) && menuTime().kitchenOpen;
  const canPay = () =>
    Boolean(isOpen() && slot() && pickupLocation(menu.deliveryLocations) && terms && accepted.checked && cart.length && !busy);

  function drawLines() {
    const orderable = orderablePages(menu.pages, new Date());
    lines.replaceChildren(
      ...(cart.length
        ? cart.map((line) => {
            const product = findProduct(orderable, line.productId);
            const { number, name } = dishName(line.name);
            const change = (n) => {
              setCart(changeLineCount(cart, line.key, n));
              drawLines();
              update();
            };
            return h(
              "div",
              { class: `line${line.imageUrl ? "" : " no-img"}` },
              line.imageUrl && h("img", { src: line.imageUrl, alt: "" }),
              h(
                "div",
                {},
                h(
                  "div",
                  { class: "item-row" },
                  number && h("span", { class: "item-no" }, number),
                  h("span", { class: "item-name" }, name),
                  h("span", { class: "item-price" }, formatPrice(line.unitPrice * line.count)),
                ),
                line.labels.length > 0 && h("p", { class: "line-extra" }, line.labels.join(", ")),
                line.note && h("p", { class: "line-extra" }, `Önskemål: ${line.note}`),
                h(
                  "div",
                  { class: "line-foot" },
                  stepper(line.count, 0, name, change),
                  h(
                    "div",
                    {},
                    product && h("button", { type: "button", class: "link", onclick: () => openDish(product, line, () => { drawLines(); update(); }) }, "Ändra"),
                    h("button", { type: "button", class: "link", onclick: () => change(0) }, "Ta bort"),
                  ),
                ),
              ),
            );
          })
        : [h("p", { class: "hint" }, "Varukorgen är tom.")]),
    );
  }

  function update() {
    if (!alive) return;
    const sum = cartTotal(cart);
    const slots = pickupSlots();
    total.replaceChildren(h("span", {}, "Att betala"), h("span", {}, formatPrice(sum)));
    slotSelect.replaceChildren(...slots.map((s) => h("option", { value: s.value, selected: s === slot() }, s.label)));
    slotSelect.hidden = !slots.length;
    cardBox.hidden = choice !== "card";
    const text = error ?? (isOpen() ? null : "Vi tar inte emot beställningar för avhämtning just nu.");
    problem.hidden = !text;
    problem.textContent = text ?? "";
    payButton.disabled = !canPay() || (choice === "card" && !cardReady);
    payButton.textContent = busy ? "Vänta…" : `Betala ${formatPrice(sum)}`;
    view.inert = busy;
    drawWallet();
  }

  function mountCard() {
    if (choice !== "card" || !stripe || cardElement) return;
    cardElement = stripe.elements().create("card", {
      hidePostalCode: true,
      style: { base: { fontSize: "17px", color: "#1d1611", "::placeholder": { color: "#7d6a55" } } },
    });
    cardElement.mount(cardBox);
    cardElement.on("change", (e) => {
      cardReady = e.complete;
      update();
    });
  }

  async function start(token) {
    const chosen = slot();
    const location = pickupLocation(menu.deliveryLocations);
    if (!chosen || !location) throw new Error("Välj en tid för avhämtning");
    return createOrder({ cart, deliveryTime: chosen.value, deliveryLocationId: location.id, message: message.value, token });
  }

  /** Skapar ordern, låter `take` ta betalt och städar bort ordern om betalningen inte blir av. */
  async function attempt(payWith, take) {
    busy = true;
    error = null;
    update();
    let token = "";
    let order = null;
    let payment = null;
    try {
      token = await guestToken(terms.id);
      order = await start(token);
      payment = await createPayment(order, payWith, menu.paymentMethods, token);
      await take(order, payment, token);
      return true;
    } catch (e) {
      error = errorText(e);
      if (order && error !== PAID_NOT_FINALIZED) void abandonOrder(order.id, payment?.id ?? null, token);
      return false;
    } finally {
      busy = false;
      update();
    }
  }

  function paid(receipt, pickup, sum) {
    setCart([]);
    showDone(receipt, pickup, sum);
  }

  async function pay() {
    if (!canPay()) return;
    const sum = cartTotal(cart);
    const pickup = slot().label;
    if (choice === "swish") {
      await attempt("swish", async (order, payment, token) => {
        const action = payment.action;
        if (!action?.qrCodeValue && !action?.url) throw new Error("Kunde inte starta Swish");
        const pending = {
          orderId: order.id,
          paymentId: payment.id,
          finalizeAccessToken: payment.finalizeAccessToken,
          token,
          deadline: action.deadline ? new Date(action.deadline).getTime() : Date.now() + 180_000,
          qrCodeValue: action.qrCodeValue,
          url: action.url,
          pickupLabel: pickup,
          total: sum,
        };
        savePendingSwish(pending);
        showSwish(pending);
        if (action.url && isPhone()) window.location.href = action.url;
      });
      return;
    }
    await attempt("card", async (order, payment, token) => {
      const secret = payment.action?.stripeClientSecret;
      if (!secret || !stripe || !cardElement) throw new Error("Kunde inte starta kortbetalningen");
      const result = await stripe.confirmCardPayment(secret, { payment_method: { card: cardElement } });
      if (result.error) throw new Error(result.error.message || "Kortet nekades");
      paid(await finishCardPayment(order, payment, token), pickup, sum);
    });
  }

  /** Apple Pay och Google Pay, när webbläsaren har det. Ordern skapas först när gästen har godkänt. */
  function drawWallet() {
    const sum = cartTotal(cart);
    walletBox.hidden = !walletButton || !canPay();
    if (!stripe || !canCard || !canPay() || walletFor === sum) return;
    walletFor = sum;
    walletButton?.destroy();
    walletButton = null;
    walletBox.hidden = true;
    const request = stripe.paymentRequest({
      country: "SE",
      currency: "sek",
      total: { label: "ZAZHA", amount: sum },
      requestPayerName: false,
      requestPayerEmail: false,
    });
    request.on("paymentmethod", async (ev) => {
      const pickup = slot()?.label ?? "";
      let answered = false;
      const ok = await attempt("card", async (order, payment, token) => {
        const secret = payment.action?.stripeClientSecret;
        if (!secret) throw new Error("Kunde inte starta betalningen");
        const first = await stripe.confirmCardPayment(secret, { payment_method: ev.paymentMethod.id }, { handleActions: false });
        if (first.error) throw new Error(first.error.message || "Betalningen nekades");
        ev.complete("success");
        answered = true;
        if (first.paymentIntent?.status === "requires_action") {
          const second = await stripe.confirmCardPayment(secret);
          if (second.error) throw new Error(second.error.message || "Betalningen nekades");
        }
        paid(await finishCardPayment(order, payment, token), pickup, sum);
      });
      if (!ok && !answered) ev.complete("fail");
    });
    request.canMakePayment().then((available) => {
      if (!alive || walletFor !== sum || !isSupportedWallet(available)) return;
      walletButton = stripe.elements().create("paymentRequestButton", {
        paymentRequest: request,
        style: { paymentRequestButton: { type: "buy", height: "54px" } },
      });
      walletBox.hidden = !canPay();
      walletButton.mount(walletBox);
    });
  }

  show(
    h(
      "div",
      { class: "sheet" },
      h("button", { type: "button", class: "link", onclick: () => { showMenu(); toTop(); } }, "← Tillbaka till menyn"),
      view,
    ),
  );
  cleanup = () => {
    alive = false;
    cardElement?.destroy();
    walletButton?.destroy();
  };
  drawLines();
  update();

  loadTerms()
    .then((t) => {
      terms = t;
      if (t?.url) termsLink.href = t.url;
    })
    .catch(() => {
      error = "Kunde inte ladda villkoren. Ladda om sidan och försök igen.";
    })
    .finally(update);
  if (canCard) {
    loadStripe()
      .then((s) => {
        stripe = s;
        if (!alive) return;
        mountCard();
        update();
      })
      .catch((e) => {
        if (choice === "card" || !canSwish) error = errorText(e);
        update();
      });
  }
}

/* ---------- Swish ---------- */

function showSwish(pending) {
  const phone = isPhone() && pending.url;
  const qr = h("div", { class: "qr", hidden: true });
  const controller = new AbortController();
  const stop = (notice) => {
    savePendingSwish(null);
    if (notice !== PAID_NOT_FINALIZED) void abandonOrder(pending.orderId, pending.paymentId, pending.token);
    if (menu) showCheckout(notice);
    else void start(notice);
    toTop();
    if (notice) root.querySelector(".checkout .note")?.scrollIntoView({ block: "center" });
  };
  show(
    h(
      "div",
      { class: "sheet" },
      h(
        "div",
        { class: "panel" },
        h("h2", {}, "Betala med Swish"),
        h("p", {}, phone ? "Godkänn betalningen i Swish-appen." : "Skanna koden med Swish-appen.", ` Att betala: ${formatPrice(pending.total)}.`),
        qr,
        phone && h("a", { class: "btn", href: pending.url }, "Öppna Swish"),
        h("p", { role: "status" }, "Väntar på betalningen…"),
        h("button", { type: "button", class: "link", onclick: () => stop() }, "Avbryt"),
      ),
    ),
  );
  toTop();
  cleanup = () => controller.abort();
  if (!phone && pending.qrCodeValue) {
    import("./swish-qr.js").then(({ default: render }) => {
      // Koden ritas här i webbläsaren av Swish-värdet från Loco.
      qr.innerHTML = render(pending.qrCodeValue, { margin: 2 });
      qr.hidden = false;
    });
  }
  waitForSwish(pending, controller.signal)
    .then((receipt) => {
      savePendingSwish(null);
      setCart([]);
      showDone(receipt, pending.pickupLabel, pending.total);
    })
    .catch((error) => {
      if (error.name !== "AbortError") stop(error.message);
    });
}

/* ---------- Tack ---------- */

function showDone(receipt, pickup, sum) {
  show(
    h(
      "div",
      { class: "sheet" },
      h(
        "div",
        { class: "panel" },
        h("img", { class: "poster-cat", src: "images/bestall-katt.webp", alt: "", width: 660, height: 516 }),
        h("p", { class: "poster-title" }, "Tack!"),
        h("h2", { style: "margin-top:18px" }, `Hämtas ${pickup}`),
        h("p", {}, `Betalt: ${formatPrice(sum)}. Hämta på ${ADDRESS}. Frågor? Ring `, h("a", { href: "tel:+46730640029" }, PHONE), "."),
        receipt.html && h("iframe", { title: "Kvitto", sandbox: "", srcdoc: receipt.html }),
      ),
    ),
  );
  toTop();
}

/* ---------- Start ---------- */

async function start(notice) {
  show(h("p", { class: "o-loading" }, "Hämtar menyn…"));
  try {
    await loadMenu();
    const removed = pruneCart();
    if (notice) showCheckout(notice);
    else showMenu(removed);
  } catch {
    show(
      h(
        "div",
        { class: "sheet" },
        h(
          "div",
          { class: "panel" },
          h("h2", {}, "Menyn kunde inte hämtas"),
          h("p", {}, `Försök igen, eller ring oss på ${PHONE}.`),
          h("button", { type: "button", class: "btn", onclick: () => start(notice) }, "Försök igen"),
        ),
      ),
    );
  }
}

// Gästen kan ha lämnat sidan för Swish-appen och kommit tillbaka till en omladdad flik.
const pendingSwish = loadPendingSwish();
if (pendingSwish) {
  showSwish(pendingSwish);
  loadMenu().catch(() => {});
} else {
  void start();
}
