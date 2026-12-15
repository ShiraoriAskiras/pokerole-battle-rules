import { partModule, registerPart } from "../core/bridge.mjs";

const MODULE_ID = "pokerole-battle-rules";
const FLAG = "lethal";
const setting = (k) => game.settings.get(MODULE_ID, `lethal_${k}`);
const loc = (k, d) => (d ? game.i18n.format(`PLT.${k}`, d) : game.i18n.localize(`PLT.${k}`));
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

const isActive = () => !!setting("active");
export const getLethal = (actor) => Math.max(Number(actor?.getFlag?.(MODULE_ID, FLAG)) || 0, 0);
const maxHp = (actor) => Number(actor?.system?.hp?.max) || 0;
export const hpCap = (actor) => Math.max(maxHp(actor) - getLethal(actor), 0);

const gmIds = () => game.users.filter(u => u.isGM).map(u => u.id);

async function setLethalNow(actor, value, { fromDamage = false } = {}) {
  const next = Math.max(Math.round(value), 0);
  const before = getLethal(actor);
  if (next === before) return before;
  const cap = Math.max(maxHp(actor) - next, 0);
  const update = { [`flags.${MODULE_ID}.${FLAG}`]: next };
  if (!fromDamage && (actor.system.hp?.value ?? 0) > cap) update["system.hp.value"] = cap;
  await actor.update(update, { [MODULE_ID]: true });
  if (next > before) await warnThresholds(actor, before, next);
  return next;
}

async function run(name, data) {
  if (game.user.isGM) return ACTIONS[name](data);
  const gm = game.users.activeGM;
  if (!gm) { ui.notifications.warn(loc("NoGM")); return null; }
  return gm.query(`${MODULE_ID}.lethalAction`, { name, data });
}

const ACTIONS = {
  async set({ actorUuid, value }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    return actor ? setLethalNow(actor, value) : null;
  },
  async add({ actorUuid, value, fromDamage = false }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    return actor ? setLethalNow(actor, getLethal(actor) + value, { fromDamage }) : null;
  }
};

export const api = {
  active: isActive,
  get: getLethal,
  cap: hpCap,
  set: (actor, value) => run("set", { actorUuid: actor.uuid, value }),
  add: (actor, value) => run("add", { actorUuid: actor.uuid, value }),
  heal: (actor, value) => run("add", { actorUuid: actor.uuid, value: -Math.abs(value) })
};

async function warnThresholds(actor, before, after) {
  const max = maxHp(actor);
  if (!max) return;
  let key = null;
  if (after > max && before <= max) key = "Dies";
  else if (after >= max && before < max) key = "Danger";
  else if (before === 0 && after > 0) key = "Wounded";
  if (!key) return;
  await ChatMessage.implementation.create({
    content: `<div class="plt-card ${key.toLowerCase()}"><p><i class="fa-solid fa-skull"></i> ${loc(`Warn.${key}`, { name: esc(actor.name), n: after, max })}</p></div>`,
    speaker: { alias: loc("Title") },
    whisper: gmIds()
  });
}

function onApplyDamageCapture(ev) {
  const btn = ev.target.closest?.('button.chat-action[data-action="applyDamage"]');
  if (!btn || !isActive()) return;
  let updates;
  try { updates = JSON.parse(btn.dataset.damageUpdates); } catch { return; }
  const noMercy = btn.dataset.pltNoMercy === "1";
  for (const u of updates) {
    const token = u.tokenUuid ? fromUuidSync(u.tokenUuid) : null;
    const actor = token?.actor ?? (u.actorId ? game.actors.get(u.actorId) : null);
    if (!actor || !["pokemon", "trainer"].includes(actor.type)) continue;
    const damage = Math.max(Number(u.damage) || 0, 0);
    if (!damage) continue;
    const oldHp = actor.system.hp?.value ?? 0;
    const overflow = Math.max(damage - oldHp, 0);
    const marked = setting("ailmentLethal") ? Math.min(Math.max(Number(u.lethal) || 0, 0), damage) : 0;
    const lethal = noMercy ? damage : Math.max(overflow, marked);
    if (lethal > 0) run("add", { actorUuid: actor.uuid, value: lethal, fromDamage: true });
  }
}

function onRenderChatMessage(message, html) {
  if (!isActive()) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  for (const btn of root?.querySelectorAll?.('button.chat-action[data-action="applyDamage"]:not([data-plt-no-mercy])') ?? []) {
    if (btn.nextElementSibling?.dataset?.pltNoMercy) continue;
    const nm = btn.cloneNode(false);
    nm.dataset.pltNoMercy = "1";
    nm.classList.add("plt-no-mercy");
    nm.textContent = `☠ ${loc("NoMercy")}`;
    nm.dataset.tooltip = loc("NoMercyHint");
    btn.after(nm);
  }
}

function onPreUpdateActor(actor, changes) {
  const hp = foundry.utils.getProperty(changes, "system.hp.value");
  if (hp === undefined) return;
  const lethal = foundry.utils.hasProperty(changes, `flags.${MODULE_ID}.${FLAG}`)
    ? Number(foundry.utils.getProperty(changes, `flags.${MODULE_ID}.${FLAG}`)) || 0
    : getLethal(actor);
  if (!lethal) return;
  const cap = Math.max(maxHp(actor) - lethal, 0);
  if (hp > cap) {
    foundry.utils.setProperty(changes, "system.hp.value", cap);
    if (hp > (actor.system.hp?.value ?? 0)) ui.notifications.info(loc("Capped", { name: actor.name, cap }));
  }
}

function onRenderActorSheet(app, element) {
  const actor = app.actor ?? app.document;
  if (!actor || !["pokemon", "trainer"].includes(actor.type)) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const internal = root?.querySelector(".hp-container > .internal");
  const box = internal?.querySelector(".pp-displayer");
  if (!box || internal.querySelector(".plt-lethal")) return;
  const lethal = getLethal(actor);
  if (!lethal && !(isActive() && setting("showWhenActive"))) return;

  const max = maxHp(actor);
  const state = lethal > max ? "dead" : lethal >= max && max ? "danger" : lethal ? "wounded" : "";
  const el = document.createElement("span");
  el.className = `plt-lethal ${state}`;
  el.dataset.tooltipHtml = [
    `<b>${loc("Sheet.Title")}</b>`,
    loc("Sheet.Value", { n: lethal, max }),
    lethal ? loc("Sheet.Cap", { cap: Math.max(max - lethal, 0) }) : loc("Sheet.None"),
    state === "danger" ? `<b>${loc("Sheet.Danger")}</b>` : state === "dead" ? `<b>${loc("Sheet.Dead")}</b>` : "",
    game.user.isGM ? `<i>${loc("Sheet.GMHint")}</i>` : ""
  ].filter(Boolean).join("<br>");
  el.innerHTML = `<i class="fa-solid fa-skull"></i><span>${lethal}</span>`;
  if (game.user.isGM) {
    el.classList.add("editable");
    el.addEventListener("click", (ev) => { ev.preventDefault(); ev.stopPropagation(); api.add(actor, 1); });
    el.addEventListener("contextmenu", (ev) => { ev.preventDefault(); ev.stopPropagation(); if (lethal) api.heal(actor, 1); });
  }
  box.after(el);
  internal.classList.add("plt-has-lethal");
}

async function toggleActive() {
  if (!game.user.isGM) return;
  const next = !isActive();
  await game.settings.set(MODULE_ID, "lethal_active", next);
  await ChatMessage.implementation.create({
    content: `<div class="plt-card ${next ? "on" : "off"}"><p><i class="fa-solid fa-skull"></i> <b>${loc(next ? "On" : "Off")}</b></p><p>${loc(next ? "OnHint" : "OffHint")}</p></div>`,
    speaker: { alias: loc("Title") }
  });
}

function registerSettings() {
  game.settings.register(MODULE_ID, "lethal_active", {
    name: "PLT.Settings.active.Name", hint: "PLT.Settings.active.Hint",
    scope: "world", config: true, type: Boolean, default: false,
    onChange: () => rerender()
  });
  game.settings.register(MODULE_ID, "lethal_ailmentLethal", {
    name: "PLT.Settings.ailmentLethal.Name", hint: "PLT.Settings.ailmentLethal.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "lethal_showWhenActive", {
    name: "PLT.Settings.showWhenActive.Name", hint: "PLT.Settings.showWhenActive.Hint",
    scope: "world", config: true, type: Boolean, default: true,
    onChange: () => rerender()
  });
}

function rerender() {
  for (const app of foundry.applications.instances?.values?.() ?? []) {
    if (app.document?.documentName === "Actor" && app.rendered) app.render();
  }
  ui.controls?.render?.();
}

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;
  registerSettings();
  CONFIG.queries ??= {};
  CONFIG.queries[`${MODULE_ID}.lethalAction`] = ({ name, data }) => ACTIONS[name]?.(data);
  registerPart("lethal", api, () => isActive());
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user.isGM || game.system.id !== "pokerole") return;
  const tokens = controls.tokens;
  if (!tokens?.tools) return;
  tokens.tools["plt-lethal"] = {
    name: "plt-lethal",
    title: loc("Toggle"),
    icon: "fa-solid fa-skull",
    toggle: true,
    active: isActive(),
    order: 98,
    onChange: () => toggleActive()
  };
});

Hooks.on("preUpdateActor", onPreUpdateActor);
Hooks.on("renderPokeroleActorSheet", onRenderActorSheet);
Hooks.on("renderChatMessageHTML", onRenderChatMessage);
document.addEventListener("click", onApplyDamageCapture, true);
