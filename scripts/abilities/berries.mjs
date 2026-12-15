import { MODULE_ID, setting, loc, escapeHTML, STATUS_AILMENTS, slugify, getActiveAbilityItem } from "./util.mjs";
import { itemKey } from "./registry.mjs";
import { getState, usedOnce, changeState, gmAction, registerGmAction, isPrimaryGM } from "./state.mjs";
import { getHeldItem } from "./items.mjs";
import { keyOf, tokenName, ailmentLabel, button, notice } from "./chat.mjs";
import { getBattleContext } from "./field.mjs";
import { RollState } from "./dialog.mjs";
import { ROUND_LIMIT, roundKey, inCombat, healedThisRound, askTarget } from "./potions.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const ALL_STATUS = [...STATUS_AILMENTS, "confused"];

export const BERRIES = {
  "cheri-berry": { cure: ["paralysis"] },
  "aspear-berry": { cure: ["frozen"] },
  "chesto-berry": { cure: ["sleep"] },
  "pecha-berry": { cure: ["poison"] },
  "rawst-berry": { cure: ["burn1", "burn2"] },
  "persim-berry": { cure: ["confused"] },
  "lum-berry": { cure: ALL_STATUS },
  "oran-berry": { heal: 1 },
  "sitrus-berry": { heal: 3, lethal: 1 }
};
export const HERB_KEYS = ["white-herb", "power-herb"];
export const BERRY_KEYS = [...Object.keys(BERRIES), ...HERB_KEYS];
export const BERRY_ABILITIES = ["cheek-pouch", "cud-chew", "harvest", "gluttony", "sticky-hold", "ripen"];

const STEAL_MOVES = ["bug-bite", "pluck"];
const STEAL_NAMES = /^(bug bite|pluck|käferbiss|pflücker)$/i;

const isBerry = (item) => !!BERRIES[itemKey(item)];
const lethalApi = () => {
  const mod = partModule("lethal");
  return mod?.active ? mod.api ?? null : null;
};

export function heldBerries(actor) {
  if (!setting("enableItems") || actor?.type !== "pokemon") return [];
  const held = getHeldItem(actor);
  if (!held) return [];
  if (keyOf(actor) === "gluttony") {
    const all = actor.items.contents.filter(i => i.type === "item" && isBerry(i));
    return [...new Set([held, ...all])].filter(isBerry).slice(0, 3);
  }
  return isBerry(held) ? [held] : [];
}

const readyBerries = (actor) => heldBerries(actor).filter(b => !usedOnce(actor, `ate-${b.id}-r${game.combat?.round ?? 0}`));

function unnerver(actor) {
  const ctx = getBattleContext(actor);
  return ctx.foes?.find(e => !e.defeated && (e.key === "unnerve" || String(e.key).startsWith("as-one"))) ?? null;
}

async function card(actor, lines, icon = "fa-solid fa-seedling") {
  if (!lines.length) return;
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="${icon}"></i> ${lines.join("</p><p>")}</p></div>`,
    speaker: { alias: loc("Berry.Speaker") }
  });
}

async function eatNow({ actorUuid, itemUuid, auto = false, stolenFrom = null }) {
  const doc = await fromUuid(actorUuid);
  const actor = doc?.actor ?? doc;
  const item = itemUuid ? await fromUuid(itemUuid) : null;
  if (!actor || !item) return { ok: false };
  const key = itemKey(item);
  const def = BERRIES[key];
  if (!def) return { ok: false };

  const name = escapeHTML(actor.name);
  const it = escapeHTML(item.name);
  const lines = [];
  const ripen = keyOf(actor) === "ripen";
  let effect = false;

  const cured = (def.cure ?? []).filter(t => actor.hasAilment?.(t));
  for (const t of cured) await actor.removeAilment(t);
  if (cured.length) {
    effect = true;
    lines.push(loc("Berry.Cured", { name, ailments: cured.map(ailmentLabel).join(", ") }));
  }

  if (def.heal) {
    const lApi = lethalApi();
    const lethal = lApi?.get?.(actor) ?? 0;
    const healLethal = Math.min(def.lethal ?? 0, lethal);
    if (healLethal) await lApi.heal(actor, healLethal);
    const { value, max } = actor.system.hp;
    const cap = Math.max(max - (lethal - healLethal), 0);
    const room = inCombat(actor) && setting("potionRoundLimit") ? Math.max(ROUND_LIMIT - healedThisRound(actor), 0) : Infinity;
    const amount = def.heal * (ripen ? 2 : 1);
    const heal = Math.max(Math.min(amount, cap - value, room), 0);
    if (auto && !heal && !healLethal) return { ok: false, skipped: true };
    if (heal) {
      await actor.update({ "system.hp.value": value + heal });
      if (inCombat(actor)) await changeState({ actorUuid: actor.uuid, op: "count", src: roundKey(), value: heal });
    }
    effect = effect || heal > 0 || healLethal > 0;
    lines.push(loc("Berry.Healed", { name, n: heal }) + (ripen ? ` (${escapeHTML(abilityName(actor))})` : ""));
    if (healLethal) lines.push(loc("Berry.LethalHealed", { n: healLethal }));
    if (heal < amount && room < amount) lines.push(loc("Berry.Limit", { limit: ROUND_LIMIT }));
  }
  if (!effect && !auto && !def.heal && !cured.length) lines.push(loc("Berry.NoEffect", { name }));

  if (!def.heal && keyOf(actor) === "cheek-pouch") {
    const { value, max } = actor.system.hp;
    const cap = Math.max(max - (lethalApi()?.get?.(actor) ?? 0), 0);
    const heal = Math.max(Math.min(2, cap - value), 0);
    if (heal) {
      await actor.update({ "system.hp.value": value + heal });
      lines.push(loc("Berry.CheekPouch", { ability: escapeHTML(abilityName(actor)), name, n: heal }));
    }
  }

  const own = item.parent?.uuid === actor.uuid;
  const cudKey = `cud-chew-${item.id}`;
  if (own && keyOf(actor) === "cud-chew" && game.combat && !usedOnce(actor, cudKey)) {
    await changeState({ actorUuid: actor.uuid, op: "once", key: cudKey });
    lines.push(loc("Berry.CudChew", { ability: escapeHTML(abilityName(actor)), name, item: it }));
  } else {
    if (own && keyOf(actor) === "harvest" && game.combat) {
      const list = actor.getFlag(MODULE_ID, "harvest") ?? [];
      const data = item.toObject();
      data.system.quantity = 1;
      delete data._id;
      await actor.setFlag(MODULE_ID, "harvest", [...list, data]);
      lines.push(loc("Berry.Harvest", { ability: escapeHTML(abilityName(actor)), item: it }));
    }
    await gmAction("consumeItem", { actorUuid: item.parent?.uuid, itemId: item.id });
  }
  if (game.combat) await changeState({ actorUuid: actor.uuid, op: "once", key: `ate-${item.id}-r${game.combat.round}` });

  const head = stolenFrom
    ? loc("Berry.Stolen", { name, item: it, target: escapeHTML(stolenFrom) })
    : loc("Berry.Eats", { name, item: it });
  await card(actor, [`<b>${head}</b>`, ...lines]);
  return { ok: true };
}

const abilityName = (actor) => getActiveAbilityItem(actor)?.name ?? "";

async function offer(actor, item, reasonKey) {
  const foe = unnerver(actor);
  if (foe) {
    const guard = `unnerved-${item.id}-r${game.combat?.round ?? 0}`;
    if (usedOnce(actor, guard)) return;
    await changeState({ actorUuid: actor.uuid, op: "once", key: guard });
    await card(actor, [loc("Berry.Unnerved", { name: escapeHTML(actor.name), item: escapeHTML(item.name), foe: escapeHTML(foe.actor.name), ability: escapeHTML(foe.abilityName) })]);
    return;
  }
  if (setting("triggerMode") === "auto") return eatNow({ actorUuid: actor.uuid, itemUuid: item.uuid, auto: true });
  await card(actor, [
    `${notice(actor, loc(reasonKey, { name: escapeHTML(actor.name), item: escapeHTML(item.name) }), item.system?.description ?? "")}`,
    button("berry", loc("Berry.Eat", { item: escapeHTML(item.name) }), { actorUuid: actor.uuid, itemUuid: item.uuid }, { owner: actor.uuid, icon: "fa-solid fa-seedling" })
  ]);
}

const pendingStatus = new Set();
async function onAilmentsNow(actor) {
  if (!inCombat(actor) || pendingStatus.has(actor.uuid)) return;
  const types = (actor.system.ailments ?? []).map(a => a.type).filter(t => ALL_STATUS.includes(t));
  if (!types.length) return;
  const berries = readyBerries(actor).filter(b => BERRIES[itemKey(b)].cure?.some(t => types.includes(t)));
  berries.sort((a, b) => BERRIES[itemKey(a)].cure.length - BERRIES[itemKey(b)].cure.length);
  const berry = berries[0];
  if (!berry) return;
  const guard = `offer-${berry.id}-${types.join("+")}-r${game.combat.round}`;
  if (setting("triggerMode") !== "auto" && usedOnce(actor, guard)) return;
  pendingStatus.add(actor.uuid);
  try {
    if (setting("triggerMode") !== "auto") await changeState({ actorUuid: actor.uuid, op: "once", key: guard });
    await offer(actor, berry, "Berry.TriggerStatus");
  } finally {
    pendingStatus.delete(actor.uuid);
  }
}

const pendingHp = new Set();
async function onHpNow(actor) {
  if (!inCombat(actor) || pendingHp.has(actor.uuid)) return;
  const { value, max } = actor.system.hp ?? {};
  if (!(value > 0) || value >= Math.floor(max / 2) || actor.hasAilment?.("fainted")) return;
  const berry = readyBerries(actor).filter(b => BERRIES[itemKey(b)].heal)
    .sort((a, b) => BERRIES[itemKey(b)].heal - BERRIES[itemKey(a)].heal)[0];
  if (!berry) return;
  if (setting("triggerMode") !== "auto" && usedOnce(actor, `offer-${berry.id}-r${game.combat.round}`)) return;
  pendingHp.add(actor.uuid);
  try {
    if (setting("triggerMode") !== "auto") await changeState({ actorUuid: actor.uuid, op: "once", key: `offer-${berry.id}-r${game.combat.round}` });
    await offer(actor, berry, "Berry.TriggerHp");
  } finally {
    pendingHp.delete(actor.uuid);
  }
}

function loweredStats(actor) {
  const s = actor.system ?? {};
  const sys = Object.entries(s.statChanges ?? {}).filter(([, v]) => (v?.minus ?? 0) > 0).map(([k]) => k);
  if ((s.accuracyMod?.minus ?? 0) > 0) sys.push("accuracyMod");
  const foreign = Object.entries(getState(actor).stat ?? {})
    .filter(([, st]) => st.foreign && Object.values(st.mods ?? {}).some(v => v < 0)).map(([src]) => src);
  return { sys, foreign };
}

async function whiteHerbNow({ actorUuid, apply = false }) {
  const doc = await fromUuid(actorUuid);
  const actor = doc?.actor ?? doc;
  const herb = getHeldItem(actor);
  if (!actor || itemKey(herb) !== "white-herb") return { ok: false };
  const low = loweredStats(actor);
  if (!low.sys.length && !low.foreign.length) return { ok: false };
  if (!apply && setting("triggerMode") !== "auto") {
    await card(actor, [
      notice(actor, loc("Herb.WhiteTrigger", { name: escapeHTML(actor.name), item: escapeHTML(herb.name) }), herb.system?.description ?? ""),
      button("whiteHerb", loc("Herb.WhiteUse", { item: escapeHTML(herb.name) }), { actorUuid: actor.uuid }, { owner: actor.uuid, icon: "fa-solid fa-leaf" })
    ], "fa-solid fa-leaf");
    return { ok: true, offered: true };
  }
  const update = {};
  for (const k of low.sys) update[k === "accuracyMod" ? "system.accuracyMod.minus" : `system.statChanges.${k}.minus`] = 0;
  if (Object.keys(update).length) await actor.update(update);
  if (low.foreign.length) await changeState(low.foreign.map(src => ({ actorUuid: actor.uuid, op: "removeStat", src })));
  await gmAction("consumeItem", { actorUuid: actor.uuid, itemId: herb.id });
  await card(actor, [`<b>${loc("Herb.WhiteDone", { name: escapeHTML(actor.name), item: escapeHTML(herb.name) })}</b>`], "fa-solid fa-leaf");
  return { ok: true };
}

const herbPending = new Set();
function checkWhiteHerb(actor) {
  if (!setting("enableItems") || actor?.type !== "pokemon" || !inCombat(actor)) return;
  if (heldKey(actor) !== "white-herb" || herbPending.has(actor.uuid)) return;
  const low = loweredStats(actor);
  if (!low.sys.length && !low.foreign.length) return;
  if (setting("triggerMode") !== "auto" && usedOnce(actor, `white-herb-offer-r${game.combat.round}`)) return;
  herbPending.add(actor.uuid);
  const ops = setting("triggerMode") !== "auto"
    ? changeState({ actorUuid: actor.uuid, op: "once", key: `white-herb-offer-r${game.combat.round}` }) : Promise.resolve();
  ops.then(() => gmAction("whiteHerb", { actorUuid: actor.uuid })).finally(() => herbPending.delete(actor.uuid));
}
const heldKey = (actor) => itemKey(getHeldItem(actor));

function onCreateChatMessage(message, options, userId) {
  if (userId !== game.user.id || !setting("enableItems")) return;
  const rs = RollState.current;
  if (rs?.action !== "accuracy" || !message.flags?.pokerole?.accuracyData) return;
  const actor = rs.actor;
  if (!actor || !rs.move?.system?.attributes?.charge || heldKey(actor) !== "power-herb") return;
  const herb = getHeldItem(actor);
  card(actor, [
    loc("Herb.Power", { name: escapeHTML(actor.name), item: escapeHTML(herb.name), move: escapeHTML(rs.move.name) }),
    button("consume", loc("Item.Consume", { item: escapeHTML(herb.name) }), { actorUuid: actor.uuid, itemId: herb.id }, { owner: actor.uuid, icon: "fa-solid fa-box-open" })
  ], "fa-solid fa-leaf");
}

function moveKey(item) {
  return slugify(item?.flags?.babele?.originalName ?? item?.name);
}

function onDamageTarget(tctx) {
  if (!setting("enableItems") || !tctx.isDamaging) return;
  const { defender, attacker, item, defenderToken, attackerToken } = tctx;
  if (!defender || !attacker || !item) return;
  if (!STEAL_MOVES.includes(moveKey(item)) && !STEAL_NAMES.test(item.name ?? "")) return;
  const berry = heldBerries(defender)[0];
  if (!berry || keyOf(defender) === "sticky-hold") return;
  tctx.notes.push(`${loc("Berry.StealNote", { name: tokenName(attackerToken, attacker), item: escapeHTML(berry.name) })} `
    + button("berrySteal", loc("Berry.StealButton", { item: escapeHTML(berry.name) }),
      { actorUuid: attacker.uuid, itemUuid: berry.uuid, from: defenderToken?.name ?? defender.name },
      { owner: attacker.uuid, icon: "fa-solid fa-seedling" }));
}

async function onDeleteCombat(combat) {
  if (!isPrimaryGM()) return;
  for (const c of combat.combatants) {
    const actor = c.actor;
    const list = actor?.getFlag?.(MODULE_ID, "harvest");
    if (!list?.length) continue;
    await actor.createEmbeddedDocuments("Item", list);
    await actor.unsetFlag(MODULE_ID, "harvest");
    await card(actor, [loc("Berry.HarvestDone", { name: escapeHTML(actor.name), items: list.map(i => escapeHTML(i.name)).join(", ") })]);
  }
}

function resolveItemCard(cardEl) {
  let actor = null;
  if (cardEl.dataset.tokenId) actor = fromUuidSync(cardEl.dataset.tokenId)?.actor ?? null;
  if (!actor && cardEl.dataset.actorId) actor = game.actors.get(cardEl.dataset.actorId) ?? null;
  return { actor, item: actor?.items.get(cardEl.dataset.itemId) ?? null };
}

function onRenderChatMessage(message, html) {
  if (!setting("enableItems")) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const cardEl = root?.querySelector?.(".chat-card.item-card[data-item-id]");
  if (!cardEl || cardEl.querySelector(".pra-berry")) return;
  const { actor, item } = resolveItemCard(cardEl);
  if (!actor || !item || !isBerry(item) || !(actor.isOwner || game.user.isGM)) return;
  const wrap = document.createElement("div");
  wrap.className = "pra-potion-wrap";
  wrap.innerHTML = `<button type="button" class="pra-berry"><i class="fa-solid fa-seedling"></i> ${loc("Berry.Feed")}</button>`;
  cardEl.append(wrap);
}

async function onClick(ev) {
  const feed = ev.target.closest?.("button.pra-berry");
  if (feed) {
    ev.preventDefault();
    const { actor, item } = resolveItemCard(feed.closest(".chat-card"));
    if (!actor || !item) return ui.notifications.warn(loc("Item.Gone"));
    feed.disabled = true;
    try {
      const choice = actor.type === "pokemon" && !game.user.targets.size
        ? { target: { actor } }
        : await askTarget(actor, item, {});
      if (!choice?.target) return;
      const r = await gmAction("berryEat", { actorUuid: choice.target.actor.uuid, itemUuid: item.uuid });
      if (!r?.ok) ui.notifications.warn(loc("Item.Gone"));
    } finally { feed.disabled = false; }
    return;
  }

  const btn = ev.target.closest?.('button.pra-trigger[data-pra-trigger="berry"], button.pra-trigger[data-pra-trigger="berrySteal"], button.pra-trigger[data-pra-trigger="whiteHerb"]');
  if (!btn) return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  const owner = btn.dataset.owner ? fromUuidSync(btn.dataset.owner) : null;
  if (!game.user.isGM && !(owner?.isOwner ?? owner?.actor?.isOwner)) return ui.notifications.warn(loc("Trigger.NotOwner"));
  let data;
  try { data = JSON.parse(btn.dataset.payload); } catch { return; }
  btn.disabled = true;
  let r;
  if (btn.dataset.praTrigger === "whiteHerb") r = await gmAction("whiteHerb", { actorUuid: data.actorUuid, apply: true });
  else if (btn.dataset.praTrigger === "berrySteal") r = await gmAction("berryEat", { actorUuid: data.actorUuid, itemUuid: data.itemUuid, stolenFrom: data.from });
  else r = await gmAction("berryEat", { actorUuid: data.actorUuid, itemUuid: data.itemUuid });
  if (!r?.ok) { btn.disabled = false; ui.notifications.warn(loc("Item.Gone")); }
}

export function registerBerries() {
  registerGmAction("berryEat", (d) => eatNow(d));
  registerGmAction("whiteHerb", (d) => whiteHerbNow(d));

  Hooks.on("updateActor", (actor, changes) => {
    if (!isPrimaryGM() || !setting("enableItems") || actor.type !== "pokemon") return;
    if (foundry.utils.hasProperty(changes, "system.ailments")) onAilmentsNow(actor);
    if (foundry.utils.hasProperty(changes, "system.hp.value")) onHpNow(actor);
    if (foundry.utils.hasProperty(changes, "system.statChanges") || foundry.utils.hasProperty(changes, "system.accuracyMod")) checkWhiteHerb(actor);
  });
  Hooks.on("updateCombat", (combat, changes) => {
    if (!isPrimaryGM() || !foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`)) return;
    for (const c of combat.combatants) if (c.actor) checkWhiteHerb(c.actor);
  });
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.on("createChatMessage", onCreateChatMessage);
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
  Hooks.on("renderChatMessageHTML", onRenderChatMessage);
  document.addEventListener("click", onClick, true);
}

export const _internal = { eatNow, onAilmentsNow, onHpNow, whiteHerbNow, heldBerries };
