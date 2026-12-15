import { MODULE_ID, buildMoveRegistry, isShieldMove, shieldDef, moveInfo, moveKey } from "./shields.mjs";
import { registerState, changeState, gmAction, getEntry, shieldsOf, isPrimaryGM } from "./state.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const setting = (k) => game.settings.get(MODULE_ID, `shields_${k}`);
const loc = (k, d) => (d ? game.i18n.format(`PSH.${k}`, d) : game.i18n.localize(`PSH.${k}`));
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

function resolveCard(Cls, button) {
  const card = button?.closest?.(".chat-card");
  const messageId = card?.closest(".message")?.dataset?.messageId;
  const message = messageId ? game.messages.get(messageId) : null;
  if (!card || !message) return {};
  let actor = null;
  if (card.dataset.tokenId) actor = fromUuidSync(card.dataset.tokenId)?.actor ?? null;
  else if (card.dataset.actorId) actor = game.actors.get(card.dataset.actorId) ?? null;
  if (!actor) return {};
  const stored = message.getFlag("pokerole", "itemData");
  let move = null;
  try { move = stored ? new Cls(stored, { parent: actor }) : actor.items.get(card.dataset.itemId); }
  catch { move = actor.items.get(card.dataset.itemId); }
  return { actor, move, message };
}

const combatantOf = (actor, combat = game.combat) =>
  combat?.combatants?.find(c => c.actor?.uuid === actor?.uuid) ?? null;

const inCombat = (actor) => !!game.combat?.started && !!combatantOf(actor);

function alliesOf(actor) {
  const own = combatantOf(actor);
  const disp = own?.token?.disposition;
  const list = [actor];
  if (disp === undefined || disp === null) return list;
  for (const c of game.combat.combatants) {
    if (!c.actor || c.actor.uuid === actor.uuid || c.isDefeated) continue;
    if (c.token?.disposition === disp) list.push(c.actor);
  }
  return list;
}

export function shieldPenalty(actor, combat = game.combat) {
  if (!combat?.started) return 0;
  const u = getEntry(actor, combat).uses;
  if (!u) return 0;
  if (u.last === combat.round) return null;
  if (u.last !== combat.round - 1) return 0;
  const n = Math.max(u.streak ?? 1, 1);
  return setting("penaltyGrowth") === "linear" ? 2 * n : 2 ** n;
}

const STAT_KEYS = { strength: "Strength", dexterity: "Dexterity", special: "Special", def: "Defense", spDef: "SpDefense" };
const statLabel = (stat) => loc(`Stat.${STAT_KEYS[stat] ?? stat}`);
function ailmentLabel(id) {
  const label = CONFIG.POKEROLE?.getAilments?.()?.[id]?.label;
  return label ? game.i18n.localize(label) : id;
}

export function describe(s) {
  const parts = [];
  if (s.endure) parts.push(loc("Desc.Endure"));
  if (s.reduce) parts.push(loc(s.onlyReaction ? "Desc.ReduceReaction" : "Desc.Reduce", { n: s.reduce }));
  if (s.negate === "all") parts.push(loc("Desc.Negate"));
  if (s.negate === "reaction") parts.push(loc("Desc.NegateReaction"));
  if (s.contact?.stat) parts.push(loc("Desc.ContactStat", { stat: statLabel(s.contact.stat), n: s.contact.value }));
  if (s.contact?.ailment) parts.push(loc("Desc.ContactAilment", { ailment: ailmentLabel(s.contact.ailment) }));
  if (s.contact?.dice) parts.push(loc("Desc.ContactDice", { n: s.contact.dice }));
  return parts.join(" · ");
}

let pending = null;
let chanceInfo = null;

function patchAccuracyPool() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto.getAccuracyPoolForMove;
  if (typeof original !== "function" || original.__pshPatched) return;
  const patched = function (item, ...rest) {
    if (pending?.penalty && !pending.applied && item?.system?.attributes && this.uuid === pending.actor.uuid) {
      const value = item.system.attributes.accuracyReduction;
      pending.applied = { item, value };
      item.system.attributes.accuracyReduction = Math.abs(Number(value) || 0) + pending.penalty;
    }
    return original.call(this, item, ...rest);
  };
  patched.__pshPatched = true;
  proto.getAccuracyPoolForMove = patched;
}

function patchChatCard() {
  const Cls = CONFIG.Item.documentClass;
  const original = Cls?._onChatCardAction;
  if (typeof original !== "function" || original.__pshPatched) return;

  const patched = async function (event) {
    const button = event?.currentTarget;
    if (button?.dataset?.action !== "accuracy" || !setting("enabled") || pending) return original.call(this, event);
    const { actor, move } = resolveCard(this, button);
    if (!actor || move?.type !== "move") return original.call(this, event);

    const shield = shieldDef(move);
    const tracked = !!shield && inCombat(actor);
    let penalty = 0;
    if (tracked) {
      const p = shieldPenalty(actor);
      if (p === null && setting("onePerRound")) {
        event.preventDefault?.();
        return ui.notifications.error(loc("OnePerRound", { name: actor.name }));
      }
      penalty = p ?? 0;
    }

    const ctx = { actor, move, shield, penalty, info: moveInfo(move, actor), results: [], applied: null };
    pending = ctx;
    try {
      await original.call(this, event);
    } finally {
      if (ctx.applied) ctx.applied.item.system.attributes.accuracyReduction = ctx.applied.value;
      pending = null;
    }
    if (!tracked) return;
    const result = ctx.results.at(-1);
    if (!result) return;
    await onShieldRolled(ctx, result);
  };
  patched.__pshPatched = true;
  Cls._onChatCardAction = patched;
}

function onPreCreateChatMessage(message, data, options, userId) {
  if (userId !== game.user.id) return;
  if (pending && data.flags?.pokerole?.accuracyData) {
    message.updateSource({ [`flags.${MODULE_ID}.move`]: pending.info });
  } else if (chanceInfo && Date.now() < chanceInfo.until) {
    message.updateSource({ [`flags.${MODULE_ID}.move`]: chanceInfo.info });
    chanceInfo = null;
  }
}

function onCreateChatMessage(message, options, userId) {
  if (!pending || userId !== game.user.id || !message.flags?.pokerole?.accuracyData) return;
  const content = String(message.content);
  const got = content.match(/<b>\s*(-?\d+)\s+success/i);
  const req = content.match(/\((\d+)\s+success(?:es)?\s+required\)/i);
  const successes = got ? Number(got[1]) : 0;
  const required = req ? Number(req[1]) : 1;
  pending.results.push({ messageId: message.id, successes, required, hit: successes >= required });
}

async function onShieldRolled(ctx, result) {
  const { actor, move, shield, penalty } = ctx;
  const round = game.combat.round;
  const ops = [{ actorUuid: actor.uuid, op: "use", round }];
  const targets = shield.allies ? alliesOf(actor) : [actor];

  if (result.hit) {
    const src = `${shield.key}_${actor.uuid.replace(/\./g, "_")}`;
    const data = {
      key: shield.key, name: move.name, by: actor.uuid, byName: actor.name, round,
      reduce: shield.reduce ?? 0, negate: shield.negate ?? null, onlyReaction: !!shield.onlyReaction,
      contact: shield.contact ?? null, endure: !!shield.endure, endureSpent: false, spentBy: null
    };
    for (const t of targets) ops.push({ actorUuid: t.uuid, op: "add", src, shield: data });
  }
  await changeState(ops);

  const lines = [];
  if (result.hit) {
    lines.push(`<p><i class="fa-solid fa-shield-halved"></i> <b>${loc("Card.Active", { move: esc(move.name), name: esc(actor.name) })}</b></p>`);
    lines.push(`<p>${esc(describe(shield))}</p>`);
    if (shield.allies) lines.push(`<p>${loc("Card.Targets", { names: targets.map(t => esc(t.name)).join(", ") })}</p>`);
    lines.push(`<p class="psh-dim">${loc(shield.endure ? "Card.UntilRoundEndure" : setting("duration") === "round" ? "Card.UntilRound" : "Card.UntilHit")}</p>`);
  } else {
    lines.push(`<p><i class="fa-solid fa-shield-halved"></i> ${loc("Card.Failed", { move: esc(move.name), name: esc(actor.name) })}</p>`);
  }
  if (penalty) lines.push(`<p class="psh-dim">${loc("Card.Penalty", { n: penalty })}</p>`);
  lines.push(`<p class="psh-dim">${loc("Card.NextPenalty", { n: setting("penaltyGrowth") === "linear" ? 2 * (penalty / 2 + 1) : Math.max(penalty * 2, 2) })}</p>`);

  await ChatMessage.implementation.create({
    speaker: ChatMessage.implementation.getSpeaker({ actor }),
    content: `<div class="psh-card ${result.hit ? "on" : "off"}">${lines.join("")}</div>`
  });
}

function onDamageTarget(tctx) {
  if (!setting("enabled") || !tctx.isDamaging || !game.combat?.started) return;
  const { defender, attacker, item } = tctx;
  if (!defender || !item) return;
  const shields = shieldsOf(defender);
  if (!shields.length) return;
  const info = moveInfo(item, attacker);
  const notes = tctx.notes;

  if (info.ignores) {
    const by = info.unseenFist ? loc("UnseenFist") : esc(item.name);
    notes.push(`<i class="fa-solid fa-shield-halved"></i> ${loc("Damage.Ignored", { move: by, shield: esc(shields[0].name) })}`);
    if (info.breaks) {
      changeState({ actorUuid: defender.uuid, op: "clear" });
      notes.push(loc("Damage.Broken", { name: esc(defender.name) }));
    }
    return;
  }

  const attackMode = setting("duration") === "attack";
  const ops = [];

  let best = null;
  for (const s of shields) {
    if (s.endure || !s.reduce) continue;
    if (s.onlyReaction && !info.reaction) continue;
    if (!best || s.reduce > best.reduce) best = s;
  }
  if (best) {
    const before = Math.max(Number(tctx.damage) || 0, 0);
    tctx.damage = Math.max(before - best.reduce, 0);
    notes.push(`<i class="fa-solid fa-shield-halved"></i> ${loc("Damage.Reduced", { shield: esc(best.name), n: before - tctx.damage })}`);
    if (attackMode) ops.push({ actorUuid: defender.uuid, op: "spend", src: best.src, by: attacker?.uuid ?? true });
  }

  if (setting("contactEffects") && info.contact && attacker) {
    const s = shields.find(x => x.contact && x.by === defender.uuid);
    if (s) queueRetaliation({ shield: s, defender, attacker, attackerToken: tctx.attackerToken, defenderToken: tctx.defenderToken });
    if (s && attackMode && s !== best) ops.push({ actorUuid: defender.uuid, op: "spend", src: s.src, by: attacker.uuid });
  }

  const endure = shields.find(s => s.endure && !s.endureSpent);
  if (endure) {
    const hp = Number(defender.system?.hp?.value) || 0;
    if (hp > 0 && tctx.damage >= hp) {
      tctx.damage = hp - 1;
      notes.push(`<i class="fa-solid fa-heart-pulse"></i> ${loc("Damage.Endure", { shield: esc(endure.name), name: esc(defender.name) })}`);
      ops.push({ actorUuid: defender.uuid, op: "endure", src: endure.src, spent: true });
    }
  }

  if (ops.length) changeState(ops);
}

function queueRetaliation({ shield, defender, attacker, attackerToken, defenderToken }) {
  const c = shield.contact;
  const atkName = attackerToken?.name ?? attacker.name;
  const defName = defenderToken?.name ?? defender.name;
  const payload = {
    defenderUuid: defender.uuid,
    attackerUuid: attacker.uuid,
    attackerTokenUuid: attackerToken?.document?.uuid ?? attackerToken?.uuid ?? null,
    attackerId: attacker.id,
    attackerName: atkName,
    shieldName: shield.name,
    ...c
  };
  let label;
  if (c.stat) label = loc("Contact.StatButton", { stat: statLabel(c.stat), n: c.value, name: atkName });
  else if (c.ailment) label = loc("Contact.AilmentButton", { ailment: ailmentLabel(c.ailment), name: atkName });
  else label = loc("Contact.DiceButton", { n: c.dice, name: atkName });

  const content = `<div class="psh-card contact">
    <p><i class="fa-solid fa-shield-halved"></i> ${loc("Contact.Text", { attacker: esc(atkName), defender: esc(defName), shield: esc(shield.name) })}</p>
    <div class="pokerole"><div class="action-buttons">
      <button type="button" class="psh-action" data-psh-action="contact" data-psh-payload="${esc(JSON.stringify(payload))}">${esc(label)}</button>
    </div></div></div>`;
  setTimeout(() => ChatMessage.implementation.create({
    speaker: { alias: defName },
    content
  }), 300);
}

async function onPshAction(ev) {
  const btn = ev.target.closest?.("button.psh-action[data-psh-action]");
  if (!btn) return;
  ev.preventDefault();
  let p;
  try { p = JSON.parse(btn.dataset.pshPayload); } catch { return; }
  const defender = fromUuidSync(p.defenderUuid);
  if (!game.user.isGM && !defender?.isOwner) return ui.notifications.warn(loc("NotAllowed"));
  btn.disabled = true;

  if (p.stat) {
    const r = await gmAction("stat", { actorUuid: p.attackerUuid, stat: p.stat, value: p.value });
    if (r?.ok) ui.notifications.info(loc("Contact.StatDone", { name: p.attackerName, stat: statLabel(p.stat), n: p.value }));
  } else if (p.ailment) {
    const r = await gmAction("ailment", { actorUuid: p.attackerUuid, ailment: p.ailment });
    if (r?.already) ui.notifications.info(loc("Contact.AlreadyHas", { name: p.attackerName }));
    else if (r?.immune) ui.notifications.info(loc("Contact.Immune", { name: p.attackerName }));
    else if (r?.ok) ui.notifications.info(loc("Contact.AilmentDone", { name: p.attackerName, ailment: ailmentLabel(p.ailment) }));
    else if (r?.message) ui.notifications.warn(r.message);
  } else if (p.dice) {
    const roll = await new Roll(`${p.dice}d6`).evaluate();
    const successes = roll.dice[0].results.filter(r => r.result > 3).length;
    const dmg = Math.max(successes, 1);
    const updates = [{ actorId: p.attackerId, tokenUuid: p.attackerTokenUuid, damage: dmg }];
    const faces = roll.dice[0].results.map(r => `<span class="psh-die${r.result > 3 ? " hit" : ""}">${r.result}</span>`).join("");
    await ChatMessage.implementation.create({
      speaker: { alias: p.shieldName },
      rolls: [roll],
      content: `<div class="psh-card contact">
        <p>${faces}</p>
        <p>${loc("Contact.DiceResult", { name: esc(p.attackerName), n: dmg })}</p>
        <div class="pokerole"><div class="action-buttons">
          <button class="chat-action" data-action="applyDamage" data-damage-updates='${JSON.stringify(updates)}'>${loc("ApplyDamage")}</button>
        </div></div></div>`
    });
  }
}

function negatingShield(actor, info, attackerUuid) {
  return shieldsOf(actor, { includeSpent: true }).find(s => {
    if (!s.negate) return false;
    if (s.negate === "reaction" && !info?.reaction) return false;
    return !s.spentBy || s.spentBy === attackerUuid;
  }) ?? null;
}

function onEffectCapture(ev) {
  const btn = ev.target.closest?.('button.chat-action[data-action="applyEffect"], button.chat-action[data-action="chanceDiceRollEffect"]');
  if (!btn || !setting("enabled")) return;
  const messageId = btn.closest(".message")?.dataset?.messageId;
  const info = game.messages.get(messageId)?.flags?.[MODULE_ID]?.move ?? null;

  if (btn.dataset.action === "chanceDiceRollEffect") {
    if (info) chanceInfo = { info, until: Date.now() + 10000 };
    return;
  }
  if (!setting("negateEffects") || !game.combat?.started || info?.ignores) return;

  let effect;
  try { effect = JSON.parse(btn.dataset.effect); } catch { return; }
  if (effect?.affects !== "targets") return;

  const atkToken = btn.dataset.tokenUuid ? fromUuidSync(btn.dataset.tokenUuid) : null;
  const attackerUuid = info?.actorUuid ?? atkToken?.actor?.uuid ?? game.actors.get(btn.dataset.actorId)?.uuid ?? null;

  const targets = Array.from(game.user.targets);
  const blocked = [];
  for (const t of targets) {
    const a = t.actor;
    if (!a || a.uuid === attackerUuid) continue;
    const s = negatingShield(a, info, attackerUuid);
    if (s) blocked.push({ token: t, shield: s });
  }
  if (!blocked.length) return;

  if (blocked.length === targets.length) {
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
  } else {
    for (const b of blocked) b.token.setTarget(false, { releaseOthers: false, groupSelection: true });
  }
  const lines = blocked.map(b => `<p><i class="fa-solid fa-shield-halved"></i> ${loc("Effect.Negated", { name: esc(b.token.name), shield: esc(b.shield.name) })}</p>`);
  ChatMessage.implementation.create({ content: `<div class="psh-card negate">${lines.join("")}</div>`, speaker: { alias: loc("Title") } });
}

function onUpdateCombat(combat, changes) {
  if (!isPrimaryGM() || !setting("enabled")) return;
  const ops = [];
  if ("round" in changes) ops.push({ op: "clearAll" });
  if ("turn" in changes || "round" in changes) {
    const actor = combat.combatant?.actor;
    if (actor && shieldsOf(actor, { includeSpent: true, combat }).some(s => s.endure && s.endureSpent)) {
      ops.push({ op: "endureReset", actorUuid: actor.uuid });
    }
  }
  if (!ops.length || combat.id !== game.combat?.id) return;
  changeState(ops);
}

function onRenderCombatTracker(app, element) {
  if (!setting("enabled")) return;
  const root = element instanceof HTMLElement ? element : element?.[0];
  const combat = app.viewed ?? game.combat;
  if (!root || !combat?.started) return;
  for (const li of root.querySelectorAll(".combatant[data-combatant-id]")) {
    const actor = combat.combatants.get(li.dataset.combatantId)?.actor;
    if (!actor) continue;
    const shields = shieldsOf(actor, { includeSpent: true, combat });
    const controls = li.querySelector(".combatant-controls");
    if (!shields.length || !controls || controls.querySelector(".psh-tracker")) continue;
    const live = shields.filter(s => !s.spentBy && !(s.endure && s.endureSpent));
    const icon = document.createElement("span");
    icon.className = `psh-tracker${live.length ? " active" : ""}`;
    icon.innerHTML = `<i class="fa-solid fa-shield-halved"></i>`;
    icon.dataset.tooltipHtml = shields.map(s => {
      const state = s.spentBy || (s.endure && s.endureSpent) ? ` <i>(${loc("Tracker.Spent")})</i>` : "";
      const from = s.by !== actor.uuid ? ` – ${esc(s.byName)}` : "";
      return `<b>${esc(s.name)}</b>${from}${state}<br>${esc(describe(s))}`;
    }).join("<hr>") + (game.user.isGM ? `<br><i>${loc("Tracker.GMHint")}</i>` : "");
    if (game.user.isGM) {
      icon.classList.add("editable");
      icon.addEventListener("click", (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        changeState({ actorUuid: actor.uuid, op: "clear" });
      });
    }
    controls.prepend(icon);
  }
}

function registerSettings() {
  const bool = (key, def) => game.settings.register(MODULE_ID, `shields_${key}`, {
    name: `PSH.Settings.${key}.Name`, hint: `PSH.Settings.${key}.Hint`,
    scope: "world", config: true, type: Boolean, default: def,
    onChange: () => ui.combat?.render()
  });
  bool("enabled", true);
  game.settings.register(MODULE_ID, "shields_duration", {
    name: "PSH.Settings.duration.Name", hint: "PSH.Settings.duration.Hint",
    scope: "world", config: true, type: String, default: "attack",
    choices: { attack: "PSH.Settings.duration.attack", round: "PSH.Settings.duration.round" }
  });
  bool("onePerRound", true);
  game.settings.register(MODULE_ID, "shields_penaltyGrowth", {
    name: "PSH.Settings.penaltyGrowth.Name", hint: "PSH.Settings.penaltyGrowth.Hint",
    scope: "world", config: true, type: String, default: "double",
    choices: { double: "PSH.Settings.penaltyGrowth.double", linear: "PSH.Settings.penaltyGrowth.linear" }
  });
  bool("negateEffects", true);
  bool("contactEffects", true);
}

export const api = {
  isShieldMove, shieldDef, moveKey,
  shieldsOf: (actor) => shieldsOf(actor),
  penalty: (actor) => shieldPenalty(actor),
  clear: (actor) => changeState({ actorUuid: actor.uuid, op: "clear" })
};

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;
  registerSettings();
  registerState();
  registerPart("shields", api, () => setting("enabled"));
});

Hooks.once("setup", () => {
  if (game.system.id !== "pokerole") return;
  patchAccuracyPool();
  patchChatCard();
});

Hooks.once("ready", async () => {
  if (game.system.id !== "pokerole") return;
  await buildMoveRegistry();
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
  const field = game.modules.get("pokerole-field");
  if (game.user.isGM && (!field?.active || !game.settings.settings.has("pokerole-field.autoDamage")
    || !game.settings.get("pokerole-field", "autoDamage"))) {
    ui.notifications.warn(loc("FieldMissing"));
  }
});

Hooks.on("preCreateChatMessage", onPreCreateChatMessage);
Hooks.on("createChatMessage", onCreateChatMessage);
Hooks.on("updateCombat", onUpdateCombat);
Hooks.on("renderCombatTracker", onRenderCombatTracker);
document.addEventListener("click", onEffectCapture, true);
document.addEventListener("click", onPshAction);
