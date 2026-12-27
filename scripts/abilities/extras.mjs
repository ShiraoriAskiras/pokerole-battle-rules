import { MODULE_ID, setting, loc, escapeHTML, getActiveAbilityItem } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { usedOnce, changeState, gmAction, registerGmAction, isPrimaryGM } from "./state.mjs";
import { keyOf, abilityName, tokenName, button, notice, statTrigger, modsText, mode } from "./chat.mjs";
import { getBattleContext } from "./field.mjs";
import { RollState } from "./dialog.mjs";
import { getHeldItem } from "./items.mjs";
import { planHeal } from "./potions.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

export const EXTRA_KEYS = ["dancer", "gulp-missile", "symbiosis", "receiver", "power-of-alchemy", "regenerator"];

const DANCE = /dance|tanz|tänz/i;
const GULP_MOVES = /^(surf|dive|surfer|taucher)$/i;
const DAY = 86400;
const today = () => Math.floor((game.time?.worldTime ?? 0) / DAY);

const NO_COPY = ["receiver", "power-of-alchemy", "trace", "forecast", "flower-gift", "multitype", "illusion", "imposter",
  "stance-change", "schooling", "comatose", "shields-down", "disguise", "rks-system", "battle-bond", "power-construct",
  "ice-face", "gulp-missile", "wonder-guard", "zen-mode", "neutralizing-gas", "hunger-switch", "zero-to-hero",
  "commander", "protosynthesis", "quark-drive", "tera-shift", "tera-shell", "teraform-zero", "poison-puppeteer", "as-one"];

const englishName = (item) => item?.flags?.babele?.originalName ?? item?.name ?? "";

async function card(lines, icon = "fa-solid fa-bolt") {
  if (!lines.length) return;
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="${icon}"></i> ${lines.join("</p><p>")}</p></div>`,
    speaker: { alias: loc("Field.Speaker") }
  });
}

function onAccuracyMessage(message, options, userId) {
  if (userId !== game.user.id || !setting("enableTriggers")) return;
  const rs = RollState.current;
  if (rs?.action !== "accuracy" || !message.flags?.pokerole?.accuracyData || !rs.actor || !rs.move) return;
  if (!game.combat?.started) return;
  if (!DANCE.test(`${englishName(rs.move)} ${rs.move.name}`)) return;
  const got = String(message.content).match(/<b>\s*(-?\d+)\s+success/i);
  const successes = got ? Number(got[1]) : 0;
  const round = game.combat.round;
  const dancers = getBattleContext(rs.actor).others.filter(e => !e.defeated && e.key === "dancer"
    && !usedOnce(e.actor, `dancer-r${round}`));
  if (!dancers.length) return;
  const rampage = !!rs.move.system?.attributes?.rampage;
  changeState(dancers.map(d => ({ actorUuid: d.actor.uuid, op: "once", key: `dancer-r${round}` })));
  card(dancers.map(d => notice(d.actor, loc("Extra.Dancer", {
    ability: escapeHTML(d.abilityName), name: tokenName(d.combatant.token, d.actor),
    move: escapeHTML(rs.move.name), n: successes
  }) + (rampage ? ` ${loc("Extra.DancerRampage")}` : ""))));
}

const FORMS = { gulping: "gulp-gulping", gorging: "gulp-gorging" };
const gulpForm = (actor) => usedOnce(actor, FORMS.gulping) ? "gulping" : usedOnce(actor, FORMS.gorging) ? "gorging" : null;

function onDamageTarget(tctx) {
  if (!setting("enableTriggers") || !tctx.isDamaging || !game.combat) return;
  const { defender, attacker, item, notes, defenderToken, attackerToken } = tctx;
  if (!defender || !attacker || !item) return;

  if (keyOf(attacker) === "gulp-missile" && (GULP_MOVES.test(englishName(item)) || GULP_MOVES.test(item.name)) && !tctx._praGulp) {
    tctx._praGulp = true;
    const { value, max } = attacker.system.hp;
    const form = value > max / 2 ? "gulping" : "gorging";
    changeState([
      { actorUuid: attacker.uuid, op: "clearOnce", key: FORMS.gulping },
      { actorUuid: attacker.uuid, op: "clearOnce", key: FORMS.gorging },
      { actorUuid: attacker.uuid, op: "once", key: FORMS[form] }
    ]);
    notes.push(notice(attacker, loc(`Extra.Gulp.${form}`, { ability: abilityName(attacker), name: tokenName(attackerToken, attacker) })));
  }

  const form = keyOf(defender) === "gulp-missile" ? gulpForm(defender) : null;
  if (!form || !(tctx.damage > 0) || getBattleContext(defender).allies.some(a => a.actor.uuid === attacker.uuid)) return;
  const ab = abilityName(defender);
  const atkName = tokenName(attackerToken, attacker);
  const target = attackerToken?.document?.uuid ?? attacker.uuid;
  const dice = button("typeless", loc("Trigger.TypelessDice", { n: 2 }),
    { n: 2, targetUuid: target, source: getActiveAbilityItem(defender)?.name ?? "" }, { owner: defender.uuid, icon: "fa-solid fa-dice" });
  const effect = form === "gorging"
    ? button("ailment", loc("Extra.Gulp.Paralyze", { name: atkName }), { targetUuid: target, ailment: "paralysis" }, { owner: defender.uuid, icon: "fa-solid fa-check" })
    : "";
  notes.push(`${loc("Extra.Gulp.Spit", { ability: ab, name: tokenName(defenderToken, defender), target: atkName })} ${dice} ${effect}`);
  if (form === "gulping") {
    statTrigger(notes, [{ actorUuid: attacker.uuid, op: "setStat", src: `gulp-missile-${defender.id}`, name: getActiveAbilityItem(defender)?.name ?? "", by: defender.uuid, foreign: true, mods: { def: -1 } }],
      loc("Trigger.Stat", { ability: ab, name: atkName, changes: modsText({ def: -1 }) }), defender.uuid);
  }
  changeState({ actorUuid: defender.uuid, op: "clearOnce", key: FORMS[form] });
}

async function onItemConsumed({ actor }) {
  if (!isPrimaryGM() || !setting("enableTriggers") || !actor || !game.combat?.started) return;
  if (getHeldItem(actor)) return;
  const giver = getBattleContext(actor).allies.find(e => !e.defeated && e.key === "symbiosis" && getHeldItem(e.actor));
  if (!giver) return;
  const item = getHeldItem(giver.actor);
  const data = { giverUuid: giver.actor.uuid, toUuid: actor.uuid, itemId: item.id };
  const text = loc("Extra.Symbiosis", {
    ability: escapeHTML(giver.abilityName), name: tokenName(giver.combatant.token, giver.actor),
    item: escapeHTML(item.name), target: escapeHTML(actor.name)
  });
  if (mode() === "auto") {
    await giveItem(data);
    await card([text]);
  } else {
    await card([`${notice(giver.actor, text)} ${button("symbiosis", loc("Trigger.Apply"), data, { owner: giver.actor.uuid, icon: "fa-solid fa-hand-holding" })}`]);
  }
}

async function giveItem({ giverUuid, toUuid, itemId }) {
  const from = await fromUuid(giverUuid);
  const to = await fromUuid(toUuid);
  const giver = from?.actor ?? from;
  const taker = to?.actor ?? to;
  const item = giver?.items.get(itemId);
  if (!giver || !taker || !item) return { ok: false };
  const data = item.toObject();
  delete data._id;
  data.system.quantity = 1;
  const [created] = await taker.createEmbeddedDocuments("Item", [data]);
  if (created) await taker.update({ "system.activeItem": created.id });
  await gmAction("consumeItem", { actorUuid: giver.uuid, itemId });
  return { ok: true };
}

const faintedSeen = new Set();

function onAilmentsChanged(actor) {
  const fainted = actor.hasAilment?.("fainted");
  if (!fainted) { faintedSeen.delete(actor.uuid); return; }
  if (faintedSeen.has(actor.uuid) || !game.combat?.started) return;
  faintedSeen.add(actor.uuid);
  const ability = getActiveAbilityItem(actor);
  const key = abilityKey(ability);
  if (!ability || NO_COPY.includes(key)) return;
  const takers = getBattleContext(actor).allies.filter(e => !e.defeated && ["receiver", "power-of-alchemy"].includes(e.key));
  if (!takers.length) return;
  card(takers.map(t => `${notice(t.actor, loc("Extra.Receiver", {
    ability: escapeHTML(t.abilityName), name: tokenName(t.combatant.token, t.actor),
    copied: escapeHTML(ability.name), target: escapeHTML(actor.name)
  }))} ${button("copyAbility", loc("Extra.CopyButton", { copied: escapeHTML(ability.name) }),
    { toUuid: t.actor.uuid, sourceUuid: actor.uuid, abilityId: ability.id }, { owner: t.actor.uuid, icon: "fa-solid fa-clone" })}`));
}

async function copyAbility({ toUuid, sourceUuid, abilityId }) {
  const to = await fromUuid(toUuid);
  const from = await fromUuid(sourceUuid);
  const taker = to?.actor ?? to;
  const source = (from?.actor ?? from)?.items.get(abilityId);
  if (!taker || !source) return { ok: false };
  const own = getActiveAbilityItem(taker);
  const original = taker.getFlag(MODULE_ID, "originalAbility")
    ?? (own && !own.getFlag(MODULE_ID, "copied") ? own.id : null);
  const base = taker.items.get(original) ?? own;
  const copies = taker.items.filter(i => i.type === "ability" && i.getFlag(MODULE_ID, "copied"));
  if (abilityKey(base) === "receiver" && copies.length) {
    await taker.deleteEmbeddedDocuments("Item", copies.map(i => i.id));
  }
  const data = source.toObject();
  delete data._id;
  foundry.utils.setProperty(data, `flags.${MODULE_ID}.copied`, { from: source.parent?.name ?? "", until: (game.time?.worldTime ?? 0) + DAY });
  const [created] = await taker.createEmbeddedDocuments("Item", [data]);
  if (!created) return { ok: false };
  await taker.update({ "system.activeAbility": created.id, [`flags.${MODULE_ID}.originalAbility`]: original });
  await card([loc("Extra.Copied", { name: escapeHTML(taker.name), copied: escapeHTML(source.name) })]);
  return { ok: true };
}

const copyHolders = new Set();
let copiesScanned = false;
const hasCopy = (a) => !!a?.items?.some(i => i.type === "ability" && i.getFlag(MODULE_ID, "copied"));

Hooks.on("createItem", (item) => {
  if (item.type === "ability" && item.flags?.[MODULE_ID]?.copied && item.parent?.uuid) copyHolders.add(item.parent.uuid);
});

async function expireCopies() {
  if (!isPrimaryGM()) return;
  const now = game.time?.worldTime ?? 0;
  if (!copiesScanned) {
    copiesScanned = true;
    const all = new Set(game.actors?.contents ?? []);
    for (const s of game.scenes ?? []) for (const t of s.tokens) if (!t.actorLink && t.delta?.items?.size && t.actor) all.add(t.actor);
    for (const a of all) if (a.type === "pokemon" && hasCopy(a)) copyHolders.add(a.uuid);
  }
  for (const uuid of [...copyHolders]) {
    const actor = fromUuidSync(uuid);
    if (!actor || actor.type !== "pokemon" || !hasCopy(actor)) { copyHolders.delete(uuid); continue; }
    const expired = actor.items.filter(i => i.type === "ability" && (i.getFlag(MODULE_ID, "copied")?.until ?? Infinity) <= now);
    if (!expired.length) continue;
    const wasActive = expired.some(i => i.id === actor.system.activeAbility);
    await actor.deleteEmbeddedDocuments("Item", expired.map(i => i.id));
    const left = actor.items.filter(i => i.type === "ability" && i.getFlag(MODULE_ID, "copied"));
    const update = {};
    if (wasActive) update["system.activeAbility"] = left[0]?.id ?? actor.getFlag(MODULE_ID, "originalAbility") ?? "";
    if (!left.length) update[`flags.${MODULE_ID}.originalAbility`] = null;
    if (Object.keys(update).length) await actor.update(update);
    await card([loc("Extra.CopyExpired", { name: escapeHTML(actor.name), list: expired.map(i => escapeHTML(i.name)).join(", ") })]);
  }
}

function regenPlan(actor) {
  const lApi = partModule("lethal")?.active ? partModule("lethal").api : null;
  const lethal = lApi?.get?.(actor) ?? 0;
  const { value, max } = actor.system.hp;
  const cap = Math.max(max - lethal, 0);
  return { plan: planHeal({ regularMissing: Math.max(cap - value, 0), lethal, room: Infinity }, 4), lApi };
}

async function onDeleteCombat(combat) {
  if (!isPrimaryGM() || !setting("enableTriggers")) return;
  const rows = [];
  for (const c of combat.combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || keyOf(actor) !== "regenerator") continue;
    if (actor.getFlag(MODULE_ID, "regenDay") === today()) continue;
    const { plan } = regenPlan(actor);
    if (!plan.heal) continue;
    rows.push(`${notice(actor, loc("Extra.Regenerator", { ability: abilityName(actor), name: tokenName(c.token, actor), n: plan.heal }))} `
      + button("regenerate", loc("Trigger.Apply"), { actorUuid: actor.uuid }, { owner: actor.uuid, icon: "fa-solid fa-heart" }));
  }
  await card(rows, "fa-solid fa-heart");
}

async function regenerate({ actorUuid }) {
  const doc = await fromUuid(actorUuid);
  const actor = doc?.actor ?? doc;
  if (!actor) return { ok: false };
  if (actor.getFlag(MODULE_ID, "regenDay") === today()) return { ok: false, used: true };
  const { plan, lApi } = regenPlan(actor);
  if (plan.lethal && lApi) await lApi.heal(actor, plan.lethal);
  await actor.update({
    "system.hp.value": Math.min(actor.system.hp.value + plan.regular, actor.system.hp.max),
    [`flags.${MODULE_ID}.regenDay`]: today()
  });
  await card([loc("Extra.Regenerated", { name: escapeHTML(actor.name), n: plan.regular, l: plan.lethal })], "fa-solid fa-heart");
  return { ok: true };
}

async function onClick(ev) {
  const btn = ev.target.closest?.('button.pra-trigger[data-pra-trigger="symbiosis"], button.pra-trigger[data-pra-trigger="copyAbility"], button.pra-trigger[data-pra-trigger="regenerate"]');
  if (!btn) return;
  ev.preventDefault();
  ev.stopImmediatePropagation();
  const owner = btn.dataset.owner ? fromUuidSync(btn.dataset.owner) : null;
  if (!game.user.isGM && !(owner?.isOwner ?? owner?.actor?.isOwner)) return ui.notifications.warn(loc("Trigger.NotOwner"));
  let data;
  try { data = JSON.parse(btn.dataset.payload); } catch { return; }
  btn.disabled = true;
  const name = { symbiosis: "praGiveItem", copyAbility: "praCopyAbility", regenerate: "praRegenerate" }[btn.dataset.praTrigger];
  const r = await gmAction(name, data);
  if (r?.used) ui.notifications.info(loc("Extra.RegenUsed"));
  else if (!r?.ok) { btn.disabled = false; ui.notifications.warn(loc("Item.Gone")); }
}

export function registerExtras() {
  registerGmAction("praGiveItem", giveItem);
  registerGmAction("praCopyAbility", copyAbility);
  registerGmAction("praRegenerate", regenerate);
  Hooks.on("createChatMessage", onAccuracyMessage);
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
  Hooks.on(`${MODULE_ID}.itemConsumed`, onItemConsumed);
  Hooks.on("updateActor", (actor, changes) => {
    if (!isPrimaryGM() || !setting("enableTriggers") || actor.type !== "pokemon") return;
    if (foundry.utils.hasProperty(changes, "system.ailments")) onAilmentsChanged(actor);
  });
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.on("updateWorldTime", foundry.utils.debounce(() => expireCopies(), 500));
  Hooks.once("ready", () => expireCopies());
  document.addEventListener("click", onClick, true);
}

export const _internal = { copyAbility, giveItem, regenerate, onDamageTarget };
