import { MODULE_ID, setting, loc, attrLabel, getActiveAbilityItem, escapeHTML } from "./util.mjs";
import { buildRegistry, abilityKey } from "./registry.mjs";
import { fieldApi } from "./field.mjs";
import { registerFieldHooks, isFieldSetter } from "./field-hooks.mjs";
import { registerDefense, DEFENSE_KEYS } from "./defense.mjs";
import { registerState } from "./state.mjs";
import { registerTriggers, TRIGGER_KEYS } from "./triggers.mjs";
import { registerStatus, STATUS_KEYS } from "./status.mjs";
import { registerPotions, useHealingItem, clearHealBlock } from "./potions.mjs";
import { registerBerries, BERRY_KEYS, BERRY_ABILITIES } from "./berries.mjs";
import { registerExtras, EXTRA_KEYS } from "./extras.mjs";
import { registerLockOn } from "./lockon.mjs";
import { registerWeatherMoves, FIELD_ITEM_KEYS } from "./weather-moves.mjs";
import { applyAttributeMods, isPassiveAutomated } from "./passive.mjs";
import { isRollAutomated } from "./rolls.mjs";
import { registerItems, ITEM_KEYS, getHeldItem } from "./items.mjs";
import { itemKey } from "./registry.mjs";
import { buffCategory } from "./passive.mjs";
import { patchChatCardAction, patchAccuracyPool, onRenderDialog } from "./dialog.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

function collectActors() {
  const map = new Map();
  const add = (a) => { if (a && a.type === "pokemon") map.set(a.uuid, a); };
  game.actors?.forEach(add);
  for (const combat of game.combats ?? []) for (const c of combat.combatants) add(c.actor);
  for (const t of canvas?.tokens?.placeables ?? []) add(t.actor);
  return map.values();
}

const refreshAll = foundry.utils.debounce(() => {
  if (!game.ready) return;
  for (const actor of collectActors()) {
    try {
      actor.reset();
      if (actor.sheet?.rendered) actor.sheet.render();
    } catch (err) {
      console.error(`${MODULE_ID} | Neuberechnung fehlgeschlagen: ${actor.name}`, err);
    }
  }
}, 100);

function actorInCombat(actor) {
  return !!game.combat?.combatants?.some(c => c.actor?.uuid === actor?.uuid);
}

function registerSettings() {
  const bool = (key, def) => game.settings.register(MODULE_ID, key, {
    name: `PRA.Settings.${key}.Name`,
    hint: `PRA.Settings.${key}.Hint`,
    scope: "world", config: true, type: Boolean, default: def,
    onChange: () => refreshAll()
  });
  bool("enablePassive", true);
  bool("enableAuras", true);
  bool("enableRollMods", true);
  bool("showHints", true);
  bool("enableFieldHooks", true);
  bool("enableDefense", true);
  bool("enableTriggers", true);
  bool("enableStatus", true);
  bool("enableItems", true);
  bool("enablePotions", true);
  bool("potionRoundLimit", true);
  bool("potionMedicineRoll", true);

  game.settings.register(MODULE_ID, "triggerMode", {
    name: "PRA.Settings.triggerMode.Name",
    hint: "PRA.Settings.triggerMode.Hint",
    scope: "world", config: true, type: String, default: "auto",
    choices: { auto: "PRA.Settings.triggerMode.auto", prompt: "PRA.Settings.triggerMode.prompt" }
  });

  game.settings.register(MODULE_ID, "fieldAbilities", {
    name: "PRA.Settings.fieldAbilities.Name",
    hint: "PRA.Settings.fieldAbilities.Hint",
    scope: "world", config: true, type: String, default: "prompt",
    choices: {
      off: "PRA.Settings.fieldAbilities.off",
      prompt: "PRA.Settings.fieldAbilities.prompt",
      auto: "PRA.Settings.fieldAbilities.auto"
    }
  });
  game.settings.register(MODULE_ID, "fieldItemDuration", {
    name: "PRA.Settings.fieldItemDuration.Name",
    hint: "PRA.Settings.fieldItemDuration.Hint",
    scope: "world", config: true, type: Number, default: 8,
    range: { min: 4, max: 12, step: 1 }
  });
  game.settings.register(MODULE_ID, "snowWarningWeather", {
    name: "PRA.Settings.snowWarningWeather.Name",
    hint: "PRA.Settings.snowWarningWeather.Hint",
    scope: "world", config: true, type: String, default: "snow",
    choices: { snow: "PRA.Settings.snowWarningWeather.snow", hail: "PRA.Settings.snowWarningWeather.hail" }
  });
}

function patchApplyEffects() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto._applyEffects;
  if (typeof original !== "function" || original.__praPatched) {
    console.warn(`${MODULE_ID} | _applyEffects nicht gefunden – passive Fähigkeiten inaktiv`);
    return;
  }
  const patched = function (...args) {
    const result = original.apply(this, args);
    try { applyAttributeMods(this); }
    catch (err) { console.error(`${MODULE_ID} | Fehler bei ${this.name}`, err); }
    return result;
  };
  patched.__praPatched = true;
  proto._applyEffects = patched;
}

const FIELD_KEYS = ["sand-veil", "overcoat", "ice-body", "snow-cloak", "magic-guard", "wonder-guard",
  "levitate", "cloud-nine", "air-lock", "aerilate", "galvanize", "pixilate", "refrigerate", "normalize", "liquid-voice"];

function onRenderActorSheet(app, element) {
  const actor = app.actor ?? app.document;
  if (!actor || actor.type !== "pokemon") return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  renderItemIcon(actor, root);
  const label = root?.querySelector('label[for="system.activeAbility"]');
  if (!label || label.querySelector(".pra-auto")) return;

  const key = abilityKey(getActiveAbilityItem(actor));
  const mods = (actor.pokeroleAbilityMods ?? []).filter(m => m.origin !== "item");
  const automated = isPassiveAutomated(key) || isRollAutomated(key) || isFieldSetter(key) || FIELD_KEYS.includes(key) || DEFENSE_KEYS.includes(key)
    || TRIGGER_KEYS.includes(key) || STATUS_KEYS.includes(key) || BERRY_ABILITIES.includes(key)
    || EXTRA_KEYS.includes(key) || ["heavy-metal", "light-metal", "forecast", "mimicry"].includes(key);
  if (!automated && !mods.length) return;

  const lines = [];
  if (automated) lines.push(`<b>${loc("Sheet.Automated")}</b>`);
  for (const m of mods.filter(x => x.origin !== "item")) {
    const v = m.value > 0 ? `+${m.value}` : `${m.value}`;
    const from = m.aura ? ` – ${escapeHTML(m.actorName)}` : "";
    const line = `${attrLabel(m.attr)} ${v} (${escapeHTML(m.source)}${from})`;
    lines.push(m.counted ? line : `<s>${line}</s> <i>${loc("Sheet.NotCounted")}</i>`);
  }
  if (automated && !mods.length) lines.push(loc("Sheet.NoPassiveNow"));

  const icon = document.createElement("i");
  icon.className = `fa-solid fa-bolt pra-auto${mods.some(m => m.counted) ? " active" : ""}`;
  icon.dataset.tooltipHtml = lines.join("<br>");
  icon.dataset.tooltipDirection = "UP";
  icon.setAttribute("aria-label", loc("Sheet.Automated"));
  label.append(" ", icon);
}

function renderItemIcon(actor, root) {
  const label = root?.querySelector('label[for="system.activeItem"]');
  if (!label || label.querySelector(".pra-auto")) return;
  const item = getHeldItem(actor);
  const key = itemKey(item);
  const mods = (actor.pokeroleAbilityMods ?? []).filter(m => m.origin === "item");
  if (!item || (!ITEM_KEYS.includes(key) && !FIELD_ITEM_KEYS.includes(key) && !BERRY_KEYS.includes(key) && !mods.length)) return;
  const lines = [`<b>${loc("Sheet.ItemAutomated")}</b>`];
  for (const m of mods) {
    const v = m.value > 0 ? `+${m.value}` : `${m.value}`;
    const line = `${attrLabel(m.attr)} ${v} (${escapeHTML(m.source)})`;
    lines.push(m.counted ? line : `<s>${line}</s> <i>${loc("Sheet.NotCounted")}</i>`);
  }
  const icon = document.createElement("i");
  icon.className = `fa-solid fa-bolt pra-auto${mods.some(m => m.counted) ? " active" : ""}`;
  icon.dataset.tooltipHtml = lines.join("<br>");
  icon.dataset.tooltipDirection = "UP";
  label.append(" ", icon);
}

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;
  registerSettings();
  patchApplyEffects();
  patchAccuracyPool();
  patchChatCardAction();
  registerFieldHooks();
  registerState();
  registerDefense();
  registerItems();
  registerTriggers();
  registerStatus();
  registerPotions();
  registerBerries();
  registerExtras();
  registerWeatherMoves();
  registerLockOn();

  registerPart("abilities", {
    abilityKey,
    activeAbilityKey: (actor) => abilityKey(getActiveAbilityItem(actor)),
    useHealingItem, clearHealBlock,
    refresh: () => refreshAll()
  });
});

Hooks.once("setup", () => {
  if (game.system.id !== "pokerole") return;
  const buffs = partModule("buffs");
  if (!buffs?.active || typeof buffs.api?.registerProvider !== "function") return;
  buffs.api.registerProvider(MODULE_ID, (actor) => (actor.pokeroleAbilityMods ?? [])
    .filter(m => m.buff !== false)
    .map(m => ({
      category: buffCategory(m.origin),
      stat: m.attr,
      value: m.value,
      label: m.aura ? `${m.source} (${m.actorName})` : m.source
    })));
});

Hooks.once("ready", async () => {
  if (game.system.id !== "pokerole") return;
  await buildRegistry();
  if (!fieldApi() && game.user.isGM) ui.notifications.info(game.i18n.localize("PRA.Field.Missing"));
  refreshAll();
});

Hooks.on("renderDialog", onRenderDialog);
Hooks.on("renderDialogV2", onRenderDialog);
Hooks.on("renderPokeroleActorSheet", onRenderActorSheet);

for (const hook of ["pokeroleField.fieldChanged", "pokeroleField.conditionChanged"]) {
  Hooks.on(hook, () => refreshAll());
}

for (const hook of ["createCombat", "createCombatant", "deleteCombatant", "updateCombatant", "combatStart", "canvasReady"]) {
  Hooks.on(hook, () => refreshAll());
}
Hooks.on("updateCombat", (combat, changes) => {
  if ("round" in changes || "started" in changes || "active" in changes || "scene" in changes
    || foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`)) refreshAll();
});
Hooks.on("deleteCombat", () => refreshAll());
Hooks.on("updateToken", (token, changes) => {
  if ("disposition" in changes) refreshAll();
});

Hooks.on("updateActor", (actor, changes) => {
  if ((foundry.utils.hasProperty(changes, "system.activeAbility") || foundry.utils.hasProperty(changes, "system.activeItem"))
    && actorInCombat(actor)) refreshAll();
});
for (const hook of ["createItem", "deleteItem", "updateItem"]) {
  Hooks.on(hook, (item) => {
    if (["ability", "item"].includes(item.type) && item.parent && actorInCombat(item.parent)) refreshAll();
  });
}
