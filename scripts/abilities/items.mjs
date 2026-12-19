import { MODULE_ID, setting, loc, escapeHTML, getHeldItemRaw, getActiveAbilityItem } from "./util.mjs";
import { itemKey } from "./registry.mjs";
import { getState, usedOnce, changeState, gmAction, isPrimaryGM } from "./state.mjs";
import { RollState } from "./dialog.mjs";
import {
  keyOf, tokenName, mode, modsText, button, damageButton, statTrigger, notice, chanceButton
} from "./chat.mjs";

export function getHeldItem(actor) {
  if (!setting("enableItems")) return null;
  const item = getHeldItemRaw(actor);
  if (!item) return null;
  if (keyOf(actor) === "klutz") return null;
  return item;
}
const ITEM_ALIASES = {
  "utility-umbrella": "umbrella", "allzweckschirm": "umbrella", "schirm": "umbrella",
  "heissbrocken": "heat-rock", "nassbrocken": "damp-rock", "glattbrocken": "smooth-rock", "eisbrocken": "icy-rock",
  "feldverlaengerer": "terrain-extender", "feld-verlaengerer": "terrain-extender", "feldverlangerer": "terrain-extender",
  "elektro-samen": "electric-seed", "elektrosamen": "electric-seed", "gras-samen": "grassy-seed", "grassamen": "grassy-seed",
  "nebel-samen": "misty-seed", "nebelsamen": "misty-seed", "psycho-samen": "psychic-seed", "psychosamen": "psychic-seed",
  "boostergie": "booster-energy", "booster-energie": "booster-energy"
};
export const heldKey = (actor) => {
  const k = itemKey(getHeldItem(actor));
  return k ? (ITEM_ALIASES[k] ?? k) : k;
};
const heldName = (actor) => escapeHTML(getHeldItem(actor)?.name ?? "");
const itemNotice = (actor, text) => notice(actor, text, getHeldItem(actor)?.system?.description ?? "");

const isDex = (actor, ...ids) => ids.includes(Number(actor?.system?.pokedexId));

function canEvolve(actor) {
  const api = game.modules.get("pokerole-progression");
  const fn = api?.active ? (api.api?.hasNextEvolution ?? api.api?.canEvolve) : null;
  if (typeof fn !== "function") return null;
  try {
    const r = fn(actor);
    return r === null || r === undefined ? null : !!r;
  } catch { return null; }
}

export const ITEM_SELF_RULES = {
  "light-ball": (c) => isDex(c.actor, 25) ? [["strength", 1], ["special", 1]] : [],
  "thick-club": (c) => isDex(c.actor, 104, 105) ? [["strength", 2]] : [],
  "lucky-punch": (c) => isDex(c.actor, 113) ? [["strength", 2]] : [],
  "iron-ball": () => [["dexterity", -1]],
  "power-increasers": () => [["dexterity", -1]],
  "quick-claw": () => [["initiative", 2]],
  "choice-scarf": () => [["initiative", 3]],
  "eviolite": (c) => canEvolve(c.actor) === false ? [] : [["def", 1], ["spDef", 1]]
};

const BOOSTERS = {
  "black-belt": "fighting", "black-glasses": "dark", "charcoal": "fire", "dragon-fang": "dragon",
  "fairy-wings": "fairy", "hard-stone": "rock", "magnet": "electric", "metal-coat": "steel",
  "miracle-seed": "grass", "mystic-water": "water", "never-melt-ice": "ice", "poison-barb": "poison",
  "sharp-beak": "flying", "silk-scarf": "normal", "silver-powder": "bug", "soft-sand": "ground",
  "spell-tag": "ghost", "twisted-spoon": "psychic"
};

const e = (kind, value, extra = {}) => ({ kind, value, ...extra });
const hint = (phase, textKey, data) => ({ kind: "hint", phase, textKey, data });
const highCrit = (c) => c.damaging && !c.attrs.highCritical ? [hint("accuracy", "Item.HighCrit")] : [];

function choiceRule(key, eligible) {
  return (c) => {
    const lock = getState(c.actor).lock?.[key];
    if (lock && lock.moveId !== c.move.id) {
      return c.damaging ? [e("dmgDice", -3, { noteKey: "Note.choiceOther", noteData: { move: lock.moveName } })] : [];
    }
    if (!eligible(c)) return [];
    const list = [];
    if (key === "choice-scarf") list.push(hint("accuracy", "Item.Reaction5"));
    else list.push(e("dmgDice", 3, { noteKey: lock ? "Note.choiceLocked" : "Note.choiceNew" }));
    if (!lock) list.push({ kind: "lock", phase: "damage", src: key, moveId: c.move.id, moveName: c.move.name });
    return list;
  };
}

export const ITEM_ROLL_RULES = {
  ...Object.fromEntries(Object.entries(BOOSTERS).map(([k, type]) =>
    [k, (c) => c.damaging && c.type === type ? [e("dmgDice", 1)] : []])),
  "life-orb": (c) => c.damaging ? [e("dmgDice", 2), hint("damage", "Item.LifeOrb")] : [],
  "metronome": (c) => c.damaging && c.multi ? [e("dmgDice", 1)] : [],
  "wide-lens": () => [e("accDice", 2)],
  "zoom-lens": (c) => (c.attrs.accuracyReduction ?? 0) > 0 ? [e("accConst", Math.min(2, c.attrs.accuracyReduction))] : [],
  "razor-claw": highCrit,
  "leek": (c) => isDex(c.actor, 83, 865) ? highCrit(c) : [],
  "lucky-punch": (c) => isDex(c.actor, 113) && c.physical ? highCrit(c) : [],
  "loaded-dice": (c) => c.hasAddedEffects ? [hint("accuracy", "Item.LoadedDice")] : [],
  "power-herb": (c) => c.attrs.charge ? [hint("accuracy", "Item.PowerHerb")] : [],
  "choice-band": choiceRule("choice-band", (c) => c.physical),
  "choice-specs": choiceRule("choice-specs", (c) => c.special),
  "choice-scarf": choiceRule("choice-scarf", (c) => c.damaging)
};

export function itemTargetEntries(ctx, phase) {
  const out = [];
  for (const t of ctx.targets) {
    const key = heldKey(t);
    if (!key) continue;
    const add = (entry) => out.push({ ...entry, source: getHeldItem(t).name, actorName: t.name });
    if (phase === "accuracy") {
      if (key === "bright-powder") add(e("accConst", -1, { noteKey: "Note.brightPowder" }));
      if (key === "safety-goggles" && ctx.attrs.powderMove) add(hint("accuracy", "Item.SafetyGoggles"));
    }
  }
  return out;
}

export function itemRollEntries(ctx, phase) {
  const item = getHeldItem(ctx.actor);
  const key = itemKey(item);
  const out = [];
  if (item && ITEM_ROLL_RULES[key]) {
    for (const entry of ITEM_ROLL_RULES[key](ctx)) {
      const ph = entry.phase ?? (entry.kind.startsWith("acc") ? "accuracy" : "damage");
      if (ph === phase) out.push({ ...entry, source: item.name, actorName: ctx.actor.name, origin: "item" });
    }
  }
  out.push(...itemTargetEntries(ctx, phase));
  return out;
}

function consumeButton(actor, token) {
  const item = getHeldItem(actor);
  if (!item) return "";
  return button("consume", loc("Item.Consume", { item: escapeHTML(item.name) }),
    { actorUuid: actor.uuid, itemId: item.id },
    { owner: actor.uuid, icon: "fa-solid fa-box-open" });
}

function commitLocks(tctx) {
  const ctx = tctx.ctx;
  if (!ctx || ctx._praLocked) return;
  ctx._praLocked = true;
  const rs = RollState.current;
  const locks = (rs?.lockEntries ?? []).filter(l => rs.move?.id === tctx.item.id);
  if (locks.length) {
    changeState(locks.map(l => ({ actorUuid: tctx.attacker.uuid, op: "setLock", src: l.src, moveId: l.moveId, moveName: l.moveName })));
  }
}

export function isContact(attacker, item, category) {
  if (category !== "physical" || item?.system?.attributes?.physicalRanged) return false;
  if (keyOf(attacker) === "long-reach") return false;
  if (heldKey(attacker) === "protective-pads") return false;
  return true;
}

function onDamageTarget(tctx) {
  if (!setting("enableItems")) return;
  const { defender, attacker, item, defenderToken, attackerToken, notes } = tctx;
  if (!defender || !attacker || !item || !tctx.isDamaging) return;
  commitLocks(tctx);

  const physical = tctx.category === "physical";
  const special = tctx.category === "special";
  const contact = isContact(attacker, item, tctx.category);
  const defItem = getHeldItem(defender);
  const defKey = itemKey(defItem);
  const atkItem = getHeldItem(attacker);
  const atkKey = itemKey(atkItem);
  const defName = tokenName(defenderToken, defender);
  const atkName = tokenName(attackerToken, attacker);
  const inCombat = !!game.combat;

  if (atkKey === "expert-belt" && tctx.effectiveness > 0 && tctx.damage > 0) {
    tctx.damage += 1;
    notes.push(loc("Item.Flat", { item: escapeHTML(atkItem.name), n: "+1" }));
  }
  if (["kings-rock", "razor-fang"].includes(atkKey)
    && ((atkKey === "kings-rock" && special) || (atkKey === "razor-fang" && physical))
    && keyOf(defender) !== "shield-dust") {
    notes.push(`${escapeHTML(atkItem.name)}: ${chanceButton({ n: 1, ailment: "flinch", target: defender, targetToken: defenderToken, source: atkItem.name, holder: attacker })}`);
  }
  if (atkKey === "throat-spray" && item.system?.attributes?.soundBased && inCombat && !usedOnce(attacker, atkKey)) {
    statTrigger(notes, [
      { actorUuid: attacker.uuid, op: "once", key: atkKey },
      { actorUuid: attacker.uuid, op: "setStat", src: atkKey, name: atkItem.name, mods: { special: 1 }, origin: "item" }
    ], `${loc("Trigger.Stat", { ability: escapeHTML(atkItem.name), name: atkName, changes: modsText({ special: 1 }) })} ${consumeButton(attacker, attackerToken)}`, attacker.uuid);
  }
  if (atkKey === "life-orb" && !["magic-guard", "rock-head"].includes(keyOf(attacker))) {
    notes.push(loc("Item.LifeOrbRecoil", { item: escapeHTML(atkItem.name), name: atkName }));
  }

  if (!defKey) return;
  const dn = escapeHTML(defItem.name);

  if (defKey === "air-balloon") {
    if (tctx.moveType === "ground" && heldKey(defender) !== "iron-ball" && !(tctx.applyField && tctx.ctx?.noGroundImmunity)) {
      tctx.damage = 0;
      notes.push(loc("Item.Immune", { item: dn, name: defName }));
      return;
    }
    if (tctx.damage > 0) notes.push(`${itemNotice(defender, loc("Item.Pops", { item: dn, name: defName }))} ${consumeButton(defender, defenderToken)}`);
  }

  const hp = defender.system?.hp?.value ?? 0;
  if (defKey === "focus-sash" && hp > 0 && tctx.damage >= hp && inCombat && !usedOnce(defender, defKey)) {
    tctx.damage = hp - 1;
    changeState({ actorUuid: defender.uuid, op: "once", key: defKey });
    notes.push(`${loc("Item.FocusSash", { item: dn, name: defName })} ${consumeButton(defender, defenderToken)}`);
  }

  if (defKey === "weakness-policy" && tctx.effectiveness > 0 && inCombat && !usedOnce(defender, defKey)) {
    statTrigger(notes, [
      { actorUuid: defender.uuid, op: "once", key: defKey },
      { actorUuid: defender.uuid, op: "setStat", src: defKey, name: defItem.name, mods: { strength: 1, special: 1 }, origin: "item" }
    ], `${loc("Trigger.Stat", { ability: dn, name: defName, changes: modsText({ strength: 1, special: 1 }) })} ${consumeButton(defender, defenderToken)}`, defender.uuid);
  }

  if (defKey === "rocky-helmet" && contact) {
    notes.push(`${dn}: ${damageButton(attacker, attackerToken, 1, loc("Trigger.Damage", { name: atkName, n: 1 }))}`);
  }
  if (defKey === "sticky-barb" && contact) notes.push(itemNotice(defender, loc("Item.StickyBarb", { item: dn, name: atkName })));

  if (defKey === "red-card" && tctx.damage > 0 && keyOf(attacker) === "suction-cups") {
    notes.push(loc("Item.RedCardSuction", { item: dn, name: atkName, ability: escapeHTML(getActiveAbilityItem(attacker)?.name ?? "") }));
  } else if (["eject-button", "red-card"].includes(defKey) && tctx.damage > 0) {
    const text = defKey === "eject-button"
      ? loc("Item.EjectButton", { item: dn, name: defName })
      : loc("Item.RedCard", { item: dn, name: atkName });
    notes.push(`${itemNotice(defender, text)} ${consumeButton(defender, defenderToken)}`);
  }
}

const LEFTOVERS_MAX = 3;
const lastRound = new Map();

async function itemCard(title, rows) {
  if (!rows.length) return;
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="fa-solid fa-box-open"></i> <b>${title}</b></p><ul class="pra-rows pra-trigger-rows">${rows.join("")}</ul></div>`,
    speaker: { alias: loc("Item.Speaker") }
  });
}

async function endOfRound(combat) {
  const rows = [];
  for (const c of combat.combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = heldKey(actor);
    if (!key) continue;
    const name = tokenName(c.token, actor);
    const it = escapeHTML(getHeldItem(actor).name);
    if (key === "leftovers" && actor.system.hp.value < actor.system.hp.max) {
      const used = getState(actor, combat).count?.[key] ?? 0;
      const last = used + 1 >= LEFTOVERS_MAX;
      rows.push(`<li>${it} (${name}): ${button("heal", loc("Trigger.Heal", { name, n: 1 }),
        { targetUuid: c.token?.uuid ?? actor.uuid, n: 1, count: { actorUuid: actor.uuid, src: key } },
        { owner: actor.uuid, icon: "fa-solid fa-heart" })}${last ? ` ${loc("Item.LeftoversLast")} ${consumeButton(actor, c.token)}` : ""}</li>`);
    }
    if (key === "sticky-barb") {
      rows.push(`<li>${it} (${name}): ${damageButton(actor, c.token, 1, loc("Trigger.Damage", { name, n: 1 }))}</li>`);
    }
  }
  await itemCard(loc("Item.EndOfRound", { round: combat.round - 1 }), rows);
}

async function entry(combatants) {
  if (!setting("enableItems") || !isPrimaryGM()) return;
  const rows = [];
  for (const c of combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = heldKey(actor);
    const ailment = key === "flame-orb" ? "burn1" : key === "toxic-orb" ? "poison" : null;
    if (!ailment) continue;
    const name = tokenName(c.token, actor);
    rows.push(`<li>${escapeHTML(getHeldItem(actor).name)} (${name}): ${button("ailment", loc("Item.Orb", { name }),
      { targetUuid: c.token?.uuid ?? actor.uuid, ailment }, { owner: actor.uuid, icon: "fa-solid fa-check" })}</li>`);
  }
  await itemCard(loc("Item.Entry"), rows);
}

async function onUpdateCombat(combat, changes) {
  if (!("round" in changes) || !setting("enableItems") || !isPrimaryGM()) return;
  const before = lastRound.get(combat.id) ?? 0;
  lastRound.set(combat.id, combat.round);
  if (combat.round <= before || before < 1) return;
  try { await endOfRound(combat); }
  catch (err) { console.error(`${MODULE_ID} | Item-Rundenende`, err); }
}

async function onItemConsumed({ actor }) {
  if (!game.user.isGM || !actor || actor.type !== "pokemon") return;
  if (keyOf(actor) === "unburden" && !getHeldItemRaw(actor) && game.combat && !usedOnce(actor, "unburden")) {
    await changeState([
      { actorUuid: actor.uuid, op: "once", key: "unburden" },
      { actorUuid: actor.uuid, op: "setStat", src: "unburden", name: getActiveAbilityItem(actor)?.name ?? "Unburden", mods: { dexterity: 2 } }
    ]);
    await ChatMessage.implementation.create({
      content: `<div class="pra-chat"><p><i class="fa-solid fa-bolt"></i> ${loc("Trigger.Stat", { ability: escapeHTML(getActiveAbilityItem(actor)?.name ?? "Unburden"), name: escapeHTML(actor.name), changes: modsText({ dexterity: 2 }) })}</p></div>`,
      speaker: { alias: loc("Field.Speaker") }
    });
  }
}

function canUse(btn) {
  if (game.user.isGM) return true;
  const owner = btn.dataset.owner ? fromUuidSync(btn.dataset.owner) : null;
  return !!(owner?.isOwner ?? owner?.actor?.isOwner);
}

async function onClick(ev) {
  const btn = ev.target.closest?.('button.pra-trigger[data-pra-trigger="consume"], button.pra-trigger[data-pra-trigger="ailment"]');
  if (!btn) return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  if (!canUse(btn)) return ui.notifications.warn(loc("Trigger.NotOwner"));
  let data;
  try { data = JSON.parse(btn.dataset.payload); } catch { return; }
  btn.disabled = true;
  if (btn.dataset.praTrigger === "consume") {
    const r = await gmAction("consumeItem", data);
    if (!r?.ok) { btn.disabled = false; return ui.notifications.warn(loc("Item.Gone")); }
    ui.notifications.info(loc("Item.Consumed"));
  } else {
    const r = await gmAction("ailment", { actorUuid: data.targetUuid, ailment: data.ailment });
    if (!r?.ok && r?.message) ui.notifications.warn(r.message);
  }
}

export const ITEM_KEYS = [
  ...Object.keys(ITEM_SELF_RULES), ...Object.keys(ITEM_ROLL_RULES),
  "bright-powder", "safety-goggles", "expert-belt", "kings-rock", "razor-fang", "throat-spray",
  "air-balloon", "focus-sash", "weakness-policy", "rocky-helmet", "sticky-barb", "eject-button", "red-card",
  "protective-pads", "ring-target", "heavy-duty-boots", "umbrella", "clear-amulet", "leftovers",
  "flame-orb", "toxic-orb", "destiny-knot"
];

function lifeOrbRecoil(actor, move) {
  if (!actor || !move || move.system?.attributes?.recoil) return false;
  if (!["physical", "special"].includes(move.system?.category)) return false;
  if (heldKey(actor) !== "life-orb") return false;
  return !["magic-guard", "rock-head"].includes(keyOf(actor));
}

function onPreDamageRollLifeOrb(ctx) {
  if (setting("enableItems") && lifeOrbRecoil(ctx?.actor, ctx?.item)) ctx.forceRecoil = true;
}

function onPreCreateDamageMessage(message) {
  const rs = RollState.current;
  if (rs?.action !== "damage" || !rs.actor || !rs.move || !setting("enableItems")) return;
  if (!/^Damage roll:/i.test(String(message.flavor ?? ""))) return;
  const content = String(message.content ?? "");
  if (content.includes('data-action="recoil"') || !lifeOrbRecoil(rs.actor, rs.move)) return;
  const succ = Number(content.match(/<b>\s*(-?\d+)\s+success/i)?.[1] ?? 0);
  const before = Math.max(succ, 1);
  const token = rs.actor.token ?? rs.actor.getActiveTokens?.(true, true)?.[0] ?? null;
  const tokenAttr = token ? ` data-token-uuid="${token.uuid}"` : "";
  const btn = `<button class="chat-action" data-action="recoil" data-actor-id="${rs.actor.id}"${tokenAttr} data-damage-before-effectiveness="${before}">${loc("Item.LifeOrbButton", { item: escapeHTML(getHeldItem(rs.actor)?.name ?? "") })}</button>`;
  const html = content.includes('<div class="action-buttons">')
    ? content.replace('<div class="action-buttons">', `<div class="action-buttons">${btn}`)
    : `${content}<div class="pokerole"><div class="action-buttons">${btn}</div></div>`;
  message.updateSource({ content: html });
}

export function registerItems() {
  Hooks.on("pokeroleField.preDamageRoll", onPreDamageRollLifeOrb);
  Hooks.on("preCreateChatMessage", onPreCreateDamageMessage);
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
  Hooks.on("updateCombat", onUpdateCombat);
  Hooks.on("combatStart", (combat) => { lastRound.set(combat.id, combat.round); entry(combat.combatants.contents); });
  Hooks.on("createCombatant", (c) => { if (c.parent?.started) entry([c]); });
  Hooks.on(`${MODULE_ID}.itemConsumed`, onItemConsumed);
  Hooks.once("ready", () => { for (const c of game.combats ?? []) lastRound.set(c.id, c.round); });
  document.addEventListener("click", onClick, true);
}

export const _internal = { onDamageTarget };
