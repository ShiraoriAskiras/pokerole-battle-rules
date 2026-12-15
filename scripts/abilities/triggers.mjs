import { MODULE_ID, setting, loc, getActiveAbilityItem, escapeHTML, attrLabel, typeLabel, STATUS_AILMENTS } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { getBattleContext, effectiveWeather, fieldApi, isSunny, isRainy, isSnowy } from "./field.mjs";
import { getState, usedOnce, changeState, gmAction, isPrimaryGM } from "./state.mjs";
import { RollState } from "./dialog.mjs";
import { isContact } from "./items.mjs";
import {
  keyOf, abilityName, tokenName, mode, ailmentLabel, modsText,
  button, damageButton, statTrigger, notice, chanceButton
} from "./chat.mjs";

const FIRST_HIT = {
  "motor-drive": { types: ["electric"], mods: { dexterity: 1 } },
  "lightning-rod": { types: ["electric"], mods: { special: 1 } },
  "storm-drain": { types: ["water"], mods: { special: 1 } },
  "sap-sipper": { types: ["grass"], mods: { strength: 1 } },
  "water-compaction": { types: ["water"], mods: { def: 2 } },
  "well-baked-body": { types: ["fire"], mods: { def: 2 } },
  "thermal-exchange": { types: ["fire"], mods: { strength: 1 } },
  "steam-engine": { types: ["fire", "water"], mods: { dexterity: 3 }, needsDamage: true },
  "rattled": { types: ["bug", "dark", "ghost"], mods: { dexterity: 1 } },
  "stamina": { mods: { def: 1, spDef: 1 }, needsDamage: true },
  "weak-armor": { physical: true, mods: { dexterity: 1, def: -1 } }
};

const CONTACT_CHANCE = {
  "static": { n: 3, ailment: "paralysis" },
  "flame-body": { n: 3, ailment: "burn2" },
  "poison-point": { n: 3, ailment: "poison" },
  "effect-spore": { n: 3, ailments: ["poison", "paralysis", "sleep"] },
  "cute-charm": { n: 3, ailment: "infatuated" },
  "stench": { n: 1, ailment: "flinch" }
};

const ATTACK_CHANCE = {
  "poison-touch": { n: 2, ailment: "poison" },
  "toxic-chain": { n: 3, ailment: "badlyPoisoned" }
};

const CONTACT_NOTICE = ["cotton-down", "mummy", "perish-body", "pickpocket", "cursed-body"];
const ATTACK_NOTICE = ["wandering-spirit", "magician", "pickpocket"];
const KO_STAT = {
  "moxie": "strength", "chilling-neigh": "strength",
  "grim-neigh": "special", "soul-heart": "special"
};

function highestAttr(actor) {
  const order = ["strength", "dexterity", "vitality", "special", "insight"];
  return order.reduce((best, a) =>
    (actor.system.attributes?.[a]?.value ?? 0) > (actor.system.attributes?.[best]?.value ?? 0) ? a : best, order[0]);
}

function consumeDice(tctx) {
  const ctx = tctx.ctx;
  if (!ctx || ctx._praConsumed) return;
  ctx._praConsumed = true;
  const rs = RollState.current;
  if (!rs?.entries || rs.move?.id !== tctx.item.id) return;
  const ops = rs.entries
    .filter(e => e.consume && e.checked !== false)
    .map(e => ({ actorUuid: tctx.attacker.uuid, op: "removeDice", src: e.consume }));
  if (ops.length) changeState(ops);
}

function onDamageTarget(tctx) {
  if (!setting("enableTriggers") || !game.combat) return;
  const { defender, attacker, item, defenderToken, attackerToken, notes } = tctx;
  if (!defender || !attacker || !item || !tctx.isDamaging) return;

  consumeDice(tctx);

  const physical = tctx.category === "physical";
  const special = tctx.category === "special";
  const atkKeyEarly = attacker.type === "pokemon" ? keyOf(attacker) : null;
  const contact = isContact(attacker, item, tctx.category);
  const dmg = Number(tctx.damage) || 0;
  const hp = defender.system?.hp?.value ?? 0;
  const faints = hp > 0 && dmg >= hp;
  const defKey = defender.type === "pokemon" ? keyOf(defender) : null;
  const atkKey = atkKeyEarly;
  const defName = tokenName(defenderToken, defender);
  const atkName = tokenName(attackerToken, attacker);
  const battle = getBattleContext(defender);
  const damp = battle.all.some(e => !e.defeated && e.key === "damp");
  const shieldDust = (actor) => keyOf(actor) === "shield-dust";

  if (defKey) {
    const ab = abilityName(defender);

    const fh = FIRST_HIT[defKey];
    if (fh && !usedOnce(defender, defKey)
      && (!fh.types || fh.types.includes(tctx.moveType))
      && (!fh.physical || physical)
      && (!fh.needsDamage || dmg > 0)) {
      statTrigger(notes, [
        { actorUuid: defender.uuid, op: "once", key: defKey },
        { actorUuid: defender.uuid, op: "setStat", src: defKey, name: getActiveAbilityItem(defender).name, mods: fh.mods }
      ], loc("Trigger.Stat", { ability: ab, name: defName, changes: modsText(fh.mods) }), defender.uuid);
    }

    if (defKey === "justified" && tctx.moveType === "dark") {
      statTrigger(notes, [{ actorUuid: defender.uuid, op: "addStat", src: defKey, name: getActiveAbilityItem(defender).name, attr: "strength", value: 1, max: 3 }],
        loc("Trigger.Stat", { ability: ab, name: defName, changes: modsText({ strength: 1 }) }), defender.uuid);
    }

    if (defKey === "anger-point" && tctx.damageType === "crit") {
      statTrigger(notes, [{ actorUuid: defender.uuid, op: "setStat", src: defKey, name: getActiveAbilityItem(defender).name, mods: { strength: 3 } }],
        loc("Trigger.Stat", { ability: ab, name: defName, changes: modsText({ strength: 3 }) }), defender.uuid);
    }

    const dice = (src, type, value, m) => statTrigger(notes,
      [
        ...(m === "scene" ? [{ actorUuid: defender.uuid, op: "once", key: src }] : []),
        { actorUuid: defender.uuid, op: "setDice", src, name: getActiveAbilityItem(defender).name, type, value, mode: m }
      ],
      loc(m === "scene" ? "Trigger.DiceScene" : "Trigger.DiceNext", { ability: ab, name: defName, n: value, type: typeLabel(type) }),
      defender.uuid);
    if (defKey === "flash-fire" && tctx.moveType === "fire" && !usedOnce(defender, defKey)) dice(defKey, "fire", 1, "scene");
    if (defKey === "electromorphosis" && (physical || special) && dmg > 0) dice(defKey, "electric", 2, "next");
    if (defKey === "wind-power" && item.system?.attributes?.windMove && dmg > 0) dice(defKey, "electric", 2, "next");

    const api = fieldApi();
    const scene = defenderToken?.document?.parent ?? canvas?.scene;
    if (api && scene) {
      if (defKey === "sand-spit" && contact && api.getWeather(scene)?.id !== "sandstorm") {
        fieldTrigger(notes, ab, defName, { fn: "setWeather", args: ["sandstorm", { sceneId: scene.id, duration: 4 }] }, "weather", "sandstorm", defender.uuid);
      }
      if (defKey === "seed-sower" && (physical || special) && api.getTerrain(scene)?.id !== "grassy") {
        fieldTrigger(notes, ab, defName, { fn: "setTerrain", args: ["grassy", { sceneId: scene.id, duration: 4 }] }, "terrain", "grassy", defender.uuid);
      }
      if (defKey === "toxic-debris" && contact) {
        const side = attackerToken?.document?.disposition ?? attackerToken?.disposition ?? null;
        fieldTrigger(notes, ab, defName, { fn: "addCondition", args: ["toxicSpikes", { sceneId: scene.id, side }] }, "condition", "toxicSpikes", defender.uuid);
      }
    }

    if (contact) {
      const cc = CONTACT_CHANCE[defKey];
      if (cc && !shieldDust(attacker)) {
        notes.push(`${loc("Trigger.ContactChance", { ability: ab, name: defName })} ${chanceButton({ ...cc, target: attacker, targetToken: attackerToken, source: getActiveAbilityItem(defender).name, holder: defender })}`);
      }
      if (["rough-skin", "iron-barbs"].includes(defKey)) {
        notes.push(`${loc("Trigger.RoughSkin", { ability: ab, name: atkName })} ${damageButton(attacker, attackerToken, 1, loc("Trigger.Damage", { name: atkName, n: 1 }))} ${button("typeless", loc("Trigger.TypelessDice", { n: 2 }), { n: 2, targetUuid: attackerToken?.document?.uuid ?? attacker.uuid, source: getActiveAbilityItem(defender).name }, { owner: defender.uuid, icon: "fa-solid fa-dice" })}`);
      }
      if (["gooey", "tangling-hair"].includes(defKey) && !usedOnce(defender, defKey)) {
        statTrigger(notes, [
          { actorUuid: defender.uuid, op: "once", key: defKey },
          { actorUuid: attacker.uuid, op: "setStat", src: `${defKey}-${defender.id}`, name: getActiveAbilityItem(defender).name, by: defender.uuid, foreign: true, mods: { dexterity: -1 } }
        ], loc("Trigger.Stat", { ability: ab, name: atkName, changes: modsText({ dexterity: -1 }) }), defender.uuid);
      }
      if (CONTACT_NOTICE.includes(defKey)) notes.push(notice(defender, loc("Trigger.Notice", { ability: ab, name: defName })));
    } else if (defKey === "cursed-body" && special) {
      notes.push(notice(defender, loc("Trigger.Notice", { ability: ab, name: defName })));
    }

    if (faints) {
      if (defKey === "aftermath" && contact) {
        notes.push(damp
          ? loc("Trigger.Damp", { ability: ab })
          : `${loc("Trigger.Aftermath", { ability: ab, name: atkName })} ${damageButton(attacker, attackerToken, 2, loc("Trigger.Damage", { name: atkName, n: 2 }))}`);
      }
      if (defKey === "innards-out" && (physical || special)) {
        notes.push(`${loc("Trigger.Aftermath", { ability: ab, name: atkName })} ${damageButton(attacker, attackerToken, hp, loc("Trigger.Damage", { name: atkName, n: hp }))}`);
      }
    } else if (["emergency-exit", "wimp-out"].includes(defKey) && dmg > 0) {
      const max = defender.system.hp.max;
      if (hp > max / 2 && hp - dmg <= max / 2) notes.push(notice(defender, loc("Trigger.SwitchOut", { ability: ab, name: defName })));
    }
    if (defKey === "illusion" && dmg > 0) notes.push(notice(defender, loc("Trigger.Notice", { ability: ab, name: defName })));

    if (defKey === "color-change" && dmg > 0 && tctx.moveType && tctx.moveType !== "none"
      && defender.system.type1 !== tctx.moveType) {
      notes.push(notice(defender, loc("Trigger.ColorChange", { ability: ab, name: defName, type: typeLabel(tctx.moveType) })));
    }
    if (defKey === "liquid-ooze" && item.system?.heal?.type === "leech") {
      notes.push(notice(defender, loc("Trigger.LiquidOoze", { ability: ab, name: atkName })));
    }
    if (defKey === "lingering-aroma" && contact) notes.push(notice(defender, loc("Trigger.Notice", { ability: ab, name: defName })));
  }

  if (atkKey) {
    const ab = abilityName(attacker);
    if (contact) {
      const ac = ATTACK_CHANCE[atkKey];
      if (ac && !shieldDust(defender)) {
        notes.push(`${loc("Trigger.ContactChance", { ability: ab, name: atkName })} ${chanceButton({ ...ac, target: defender, targetToken: defenderToken, source: getActiveAbilityItem(attacker).name, holder: attacker })}`);
      }
      if (ATTACK_NOTICE.includes(atkKey) || atkKey === "lingering-aroma") notes.push(notice(attacker, loc("Trigger.Notice", { ability: ab, name: atkName })));
    } else if (atkKey === "magician" && special) {
      notes.push(notice(attacker, loc("Trigger.Notice", { ability: ab, name: atkName })));
    }

    if (faints && (physical || special)) {
      const attr = KO_STAT[atkKey] ?? (atkKey === "beast-boost" ? highestAttr(attacker) : null);
      const total = Object.values(getState(attacker).stat?.[atkKey]?.mods ?? {}).reduce((s, v) => s + v, 0);
      if (attr && total < 3) {
        statTrigger(notes, [{ actorUuid: attacker.uuid, op: "addStat", src: atkKey, name: getActiveAbilityItem(attacker).name, attr, value: 1, max: 3 }],
          loc("Trigger.Stat", { ability: ab, name: atkName, changes: modsText({ [attr]: 1 }) }), attacker.uuid);
      }
    }
  }
}

function fieldTrigger(notes, ab, name, action, kind, id, ownerUuid) {
  const label = kind === "condition"
    ? game.i18n.localize(`PKF.Condition.${id}.Name`)
    : game.i18n.localize(`PKF.${kind === "weather" ? "Weather" : "Terrain"}.${id}.Name`);
  const text = loc("Trigger.Field", { ability: ab, name, field: label });
  if (mode() === "auto") {
    gmAction("field", action);
    notes.push(text);
  } else {
    notes.push(`${text} ${button("field", loc("Trigger.Apply"), action, { owner: ownerUuid, icon: "fa-solid fa-check" })}`);
  }
}

const lastRound = new Map();

function hasAnyStatus(actor) {
  return (actor.system?.ailments ?? []).some(a => a.type !== "fainted");
}
const statusTypes = (actor) => (actor.system?.ailments ?? []).map(a => a.type).filter(t => t !== "fainted");

function healButton(actor, token, n, ownerUuid) {
  return button("heal", loc("Trigger.Heal", { name: tokenName(token, actor), n }),
    { targetUuid: token?.document?.uuid ?? token?.uuid ?? actor.uuid, n }, { owner: ownerUuid ?? actor.uuid, icon: "fa-solid fa-heart" });
}

function cureButton(actor, token, n, { random = false, label } = {}) {
  return button("cure", label ?? loc("Trigger.CureChance", { n, name: tokenName(token, actor) }),
    { targetUuid: token?.uuid ?? actor.uuid, n, random }, { owner: actor.uuid, icon: "fa-solid fa-dice-six" });
}

async function endOfRound(combat) {
  const rows = [];
  const autoOps = [];
  const prompt = mode() !== "auto";
  for (const c of combat.combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = keyOf(actor);
    if (!key) continue;
    const ab = abilityName(actor);
    const name = tokenName(c.token, actor);
    const battle = getBattleContext(actor);
    const weather = effectiveWeather(actor, key, battle);
    const token = c.token;
    const row = (html) => rows.push(`<li>${html}</li>`);

    switch (key) {
      case "speed-boost": {
        const cur = getState(actor, combat).stat?.[key]?.mods?.dexterity ?? 0;
        if (cur >= 3) break;
        const ops = [{ actorUuid: actor.uuid, op: "addStat", src: key, name: getActiveAbilityItem(actor).name, attr: "dexterity", value: 1, max: 3 }];
        const text = loc("Trigger.Stat", { ability: ab, name, changes: modsText({ dexterity: 1 }) });
        if (prompt) row(`${text} ${button("state", loc("Trigger.Apply"), ops, { owner: actor.uuid, icon: "fa-solid fa-check" })}`);
        else { autoOps.push(...ops); row(text); }
        break;
      }
      case "moody": {
        const attrs = ["strength", "dexterity", "vitality", "special", "insight"];
        const down = attrs[Math.floor(Math.random() * attrs.length)];
        const rest = attrs.filter(a => a !== down);
        const up = rest[Math.floor(Math.random() * rest.length)];
        const mods = { [up]: 1, [down]: -1 };
        const ops = [{ actorUuid: actor.uuid, op: "setStat", src: key, name: getActiveAbilityItem(actor).name, mods }];
        const text = loc("Trigger.Stat", { ability: ab, name, changes: modsText(mods) });
        if (prompt) row(`${text} ${button("state", loc("Trigger.Apply"), ops, { owner: actor.uuid, icon: "fa-solid fa-check" })}`);
        else { autoOps.push(...ops); row(text); }
        break;
      }
      case "natural-cure":
        if (hasAnyStatus(actor)) row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${cureButton(actor, token, 3)}`);
        break;
      case "shed-skin":
        if (hasAnyStatus(actor)) row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${cureButton(actor, token, 3, { random: true })}`);
        break;
      case "hydration":
        if (isRainy(weather) && hasAnyStatus(actor)) {
          row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${cureButton(actor, token, 0, { label: loc("Trigger.CureAll", { name }) })}`);
        }
        break;
      case "healer":
        for (const ally of battle.allies) {
          if (ally.defeated || !hasAnyStatus(ally.actor)) continue;
          row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${cureButton(ally.actor, ally.combatant.token, 3)}`);
        }
        break;
      case "rain-dish":
        if (isRainy(weather) && actor.system.hp.value < actor.system.hp.max) row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${healButton(actor, token, 1)}`);
        break;
      case "ice-body":
        if (isSnowy(weather) && actor.system.hp.value < actor.system.hp.max) row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${healButton(actor, token, 1)}`);
        break;
      case "poison-heal":
        if (actor.isPoisoned?.() || actor.hasAilment?.("poison") || actor.hasAilment?.("badlyPoisoned")) {
          row(`${loc("Trigger.PoisonHeal", { ability: ab, name })} ${healButton(actor, token, 1)}`);
        }
        break;
      case "dry-skin":
      case "solar-power":
        if (isSunny(weather)) row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${damageButton(actor, token, 1, loc("Trigger.Damage", { name, n: 1 }))}`);
        break;
      case "bad-dreams":
        for (const foe of battle.foes) {
          if (foe.defeated || !foe.actor.hasAilment?.("sleep")) continue;
          const fn = tokenName(foe.combatant.token, foe.actor);
          row(`${loc("Trigger.RoundAbility", { ability: ab, name })} ${damageButton(foe.actor, foe.combatant.token, 1, loc("Trigger.Damage", { name: fn, n: 1 }))}`);
        }
        break;
      case "hunger-switch":
        row(notice(actor, loc("Trigger.Notice", { ability: ab, name })));
        break;
      case "power-construct":
      case "zen-mode":
      case "schooling":
      case "shields-down":
        if (actor.system.hp.value <= actor.system.hp.max / 2) row(notice(actor, loc("Trigger.Notice", { ability: ab, name })));
        break;
    }
  }
  if (autoOps.length) await changeState(autoOps);
  if (rows.length) await roundCard(loc("Trigger.EndOfRound", { round: combat.round - 1 }), rows);
}

async function startOfRound(combat) {
  const rows = [];
  for (const c of combat.combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = keyOf(actor);
    const ab = abilityName(actor);
    const name = tokenName(c.token, actor);
    if (key === "quick-draw") {
      rows.push(`<li>${loc("Trigger.RoundAbility", { ability: ab, name })} ${button("roll", loc("Trigger.ChanceOnly", { n: 3 }), { n: 3, source: getActiveAbilityItem(actor).name, text: "QuickDraw", name }, { owner: actor.uuid, icon: "fa-solid fa-dice-six" })}</li>`);
    }
    if (key === "truant" && combat.round % 2 === 0) {
      rows.push(`<li>${notice(actor, loc("Trigger.Truant", { ability: ab, name }))}</li>`);
    }
    if (key === "early-bird" && actor.hasAilment?.("sleep")) {
      rows.push(`<li>${notice(actor, loc("Trigger.EarlyBird", { ability: ab, name, attr: attrLabel("insight") }))}</li>`);
    }
    if (["no-guard", "stance-change", "tera-shift"].includes(key)) {
      rows.push(`<li>${notice(actor, loc("Trigger.Notice", { ability: ab, name }))}</li>`);
    }
  }
  if (rows.length) await roundCard(loc("Trigger.StartOfRound", { round: combat.round }), rows);
}

async function roundCard(title, rows) {
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="fa-solid fa-bolt"></i> <b>${title}</b></p><ul class="pra-rows pra-trigger-rows">${rows.join("")}</ul></div>`,
    speaker: { alias: loc("Field.Speaker") }
  });
}

async function onUpdateCombat(combat, changes) {
  if (!("round" in changes) || !setting("enableTriggers") || !isPrimaryGM()) return;
  const before = lastRound.get(combat.id) ?? 0;
  lastRound.set(combat.id, combat.round);
  if (combat.round <= before) return;
  try {
    if (before >= 1) await endOfRound(combat);
    await startOfRound(combat);
  } catch (err) {
    console.error(`${MODULE_ID} | Runden-Auslöser`, err);
  }
}

const ENTRY_NOTICE = ["download", "trace", "pressure", "curious-medicine", "hospitality", "anticipation", "frisk",
  "forewarn", "gorilla-tactics", "illusion", "screen-cleaner", "imposter", "mimicry", "zero-to-hero", "costar",
  "embody-aspect", "commander", "unnerve", "as-one", "neutralizing-gas", "arena-trap", "shadow-tag", "magnet-pull",
  "stall", "forecast", "teraform-zero", "multitype", "rks-system", "truant", "opportunist", "stakeout"];

async function entryNotices(combatants) {
  if (!setting("enableTriggers") || !isPrimaryGM()) return;
  const rows = [];
  for (const c of combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    if (!ENTRY_NOTICE.includes(keyOf(actor))) continue;
    rows.push(`<li>${notice(actor, loc("Trigger.Notice", { ability: abilityName(actor), name: tokenName(c.token, actor) }))}</li>`);
  }
  if (rows.length) await roundCard(loc("Trigger.Entry"), rows);
}

const REDIRECT = { "lightning-rod": "electric", "storm-drain": "water" };
const SINGLE_TARGET = ["Foe", "Random Foe", "Ally"];

async function onCreateChatMessage(message) {
  if (!setting("enableTriggers") || message.author?.id !== game.user.id) return;
  const data = message.getFlag?.("pokerole", "itemData");
  if (!data || data.type !== "move") return;
  const sys = data.system ?? {};
  if (!SINGLE_TARGET.includes(sys.target) || !Object.values(REDIRECT).includes(sys.type)) return;
  const combat = game.combat;
  if (!combat) return;

  const speaker = message.speaker ?? {};
  const user = speaker.token
    ? game.scenes.get(speaker.scene)?.tokens.get(speaker.token)?.actor
    : game.actors.get(speaker.actor);
  if (user && ["stalwart", "propeller-tail"].includes(keyOf(user))) return;

  const targets = Array.from(game.user.targets ?? []);
  const holders = [];
  for (const c of combat.combatants) {
    const a = c.actor;
    if (!a || c.isDefeated || (user && a.uuid === user.uuid)) continue;
    const k = keyOf(a);
    if (REDIRECT[k] !== sys.type) continue;
    if (targets.length === 1 && targets[0].actor?.uuid === a.uuid) continue;
    holders.push(`<li>${notice(a, loc("Trigger.Redirect", { ability: abilityName(a), name: tokenName(c.token, a), move: escapeHTML(data.name) }))}</li>`);
  }
  if (!holders.length) return;
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><ul class="pra-rows pra-trigger-rows">${holders.join("")}</ul></div>`,
    speaker: { alias: loc("Field.Speaker") }
  });
}

function canUse(btn) {
  if (game.user.isGM) return true;
  const owner = btn.dataset.owner ? fromUuidSync(btn.dataset.owner) : null;
  return !!(owner?.isOwner ?? owner?.actor?.isOwner);
}

async function resolveActor(uuid) {
  const doc = uuid ? await fromUuid(uuid) : null;
  return { actor: doc?.actor ?? doc, token: doc?.actor ? doc : null };
}

function typeImmune(actor, ailment) {
  const table = CONFIG.POKEROLE?.typeMatchups ?? {};
  const s = actor.system ?? {};
  const types = [s.type1, s.type2, s.hasThirdType ? s.type3 : null].filter(t => t && t !== "none");
  return types.some(t => table[t]?.ailmentImmunities?.includes(ailment));
}

async function rollChance(n, flavor) {
  const roll = await new Roll(`${n}d6`).evaluate();
  const results = roll.dice[0]?.results.map(r => r.result) ?? [];
  const success = results.includes(6);
  const faces = results.map(r => `<span class="pra-die${r === 6 ? " six" : ""}">${r}</span>`).join("");
  return { roll, success, html: `<p class="pra-dice">${faces}</p><p><b>${loc(success ? "Trigger.ChanceSuccess" : "Trigger.ChanceFail")}</b></p>`, flavor };
}

async function postResult(roll, flavor, html) {
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat">${html}</div>`,
    flavor, rolls: roll ? [roll] : [],
    speaker: { alias: loc("Field.Speaker") }
  });
}

async function onTriggerClick(ev) {
  const btn = ev.target.closest?.("button.pra-trigger");
  if (!btn) return;
  ev.preventDefault();
  if (!canUse(btn)) return ui.notifications.warn(loc("Trigger.NotOwner"));
  let data;
  try { data = JSON.parse(btn.dataset.payload); } catch { return; }
  btn.disabled = true;

  switch (btn.dataset.praTrigger) {
    case "state":
      if (!(await changeState(data))) btn.disabled = false;
      break;
    case "field": {
      const r = await gmAction("field", data);
      if (r?.blocked) ui.notifications.warn(loc("Trigger.FieldBlocked"));
      break;
    }
    case "chance": {
      const { actor: target, token } = await resolveActor(data.targetUuid);
      if (!target) break;
      const name = escapeHTML(token?.name ?? target.name);
      const ailment = data.ailments ? data.ailments[Math.floor(Math.random() * data.ailments.length)] : data.ailment;
      const r = await rollChance(data.n, escapeHTML(data.source));
      let html = r.html;
      if (r.success) {
        if (typeImmune(target, ailment)) html += `<p>${loc("Trigger.AilmentImmune", { name, ailment: ailmentLabel(ailment) })}</p>`;
        else {
          const options = ailment === "infatuated" ? { inflictedByUuid: data.holderUuid } : undefined;
          const res = await gmAction("ailment", { actorUuid: data.targetUuid, ailment, options });
          html += `<p>${res?.ok
            ? loc("Trigger.AilmentApplied", { name, ailment: ailmentLabel(ailment) })
            : res?.already ? loc("Trigger.AilmentAlready", { name, ailment: ailmentLabel(ailment) })
              : escapeHTML(res?.message ?? loc("Trigger.AilmentFailed", { name, ailment: ailmentLabel(ailment) }))}</p>`;
        }
      }
      await postResult(r.roll, escapeHTML(data.source), html);
      break;
    }
    case "typeless": {
      const { actor: target, token } = await resolveActor(data.targetUuid);
      if (!target) break;
      const roll = await new Roll(`${data.n}d6`).evaluate();
      const hits = roll.dice[0]?.results.filter(x => x.result >= 4).length ?? 0;
      const n = Math.max(hits, 1);
      const name = escapeHTML(token?.name ?? target.name);
      const faces = roll.dice[0]?.results.map(x => `<span class="pra-die${x.result >= 4 ? " hit" : ""}">${x.result}</span>`).join("") ?? "";
      await postResult(roll, escapeHTML(data.source), `<p class="pra-dice">${faces}</p>
        <div class="pokerole"><div class="action-buttons">${damageButton(target, token, n, loc("Trigger.Damage", { name, n }))}</div></div>`);
      break;
    }
    case "heal": {
      const { actor: target, token } = await resolveActor(data.targetUuid);
      if (!target) break;
      const { value, max } = target.system.hp;
      const next = Math.min(value + data.n, max);
      if (next > value) {
        if (target.isOwner) await target.update({ "system.hp.value": next });
        else { btn.disabled = false; return ui.notifications.warn(loc("Trigger.NotOwner")); }
        await postResult(null, "", `<p>${loc("Trigger.Healed", { name: escapeHTML(token?.name ?? target.name), n: next - value })}</p>`);
        if (data.count) await changeState({ actorUuid: data.count.actorUuid, op: "count", src: data.count.src, value: next - value });
      }
      break;
    }
    case "cure": {
      const { actor: target, token } = await resolveActor(data.targetUuid);
      if (!target) break;
      const name = escapeHTML(token?.name ?? target.name);
      let types = statusTypes(target);
      if (!types.length) break;
      let roll = null, html = "";
      if (data.n > 0) {
        const r = await rollChance(data.n);
        roll = r.roll; html = r.html;
        if (!r.success) { await postResult(roll, "", html); break; }
      }
      if (data.random) types = [types[Math.floor(Math.random() * types.length)]];
      await gmAction("removeAilments", { actorUuid: data.targetUuid, types });
      html += `<p>${loc("Trigger.Cured", { name, ailments: types.map(ailmentLabel).join(", ") })}</p>`;
      await postResult(roll, "", html);
      break;
    }
    case "roll": {
      const r = await rollChance(data.n);
      await postResult(r.roll, escapeHTML(data.source), r.html + (r.success && data.text ? `<p>${loc(`Trigger.${data.text}`, { name: data.name })}</p>` : ""));
      break;
    }
  }
}

export const TRIGGER_KEYS = [
  "early-bird",
  ...Object.keys(FIRST_HIT), ...Object.keys(CONTACT_CHANCE), ...Object.keys(ATTACK_CHANCE), ...Object.keys(KO_STAT),
  ...CONTACT_NOTICE, ...ATTACK_NOTICE, ...ENTRY_NOTICE, ...Object.keys(REDIRECT),
  "justified", "anger-point", "flash-fire", "electromorphosis", "wind-power", "sand-spit", "seed-sower", "toxic-debris",
  "rough-skin", "iron-barbs", "gooey", "tangling-hair", "aftermath", "innards-out", "emergency-exit", "wimp-out",
  "beast-boost", "speed-boost", "moody", "natural-cure", "shed-skin", "hydration", "healer", "rain-dish", "ice-body",
  "poison-heal", "dry-skin", "solar-power", "bad-dreams", "hunger-switch", "power-construct", "zen-mode", "schooling",
  "shields-down", "quick-draw", "no-guard", "stance-change", "tera-shift", "long-reach", "wonder-skin",
  "color-change", "liquid-ooze", "lingering-aroma"
];

export function registerTriggers() {
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
  Hooks.on("updateCombat", onUpdateCombat);
  Hooks.on("combatStart", (combat) => {
    lastRound.set(combat.id, combat.round);
    entryNotices(combat.combatants.contents);
  });
  Hooks.on("createCombatant", (c) => { if (c.parent?.started) entryNotices([c]); });
  Hooks.on("createChatMessage", onCreateChatMessage);
  Hooks.once("ready", () => { for (const c of game.combats ?? []) lastRound.set(c.id, c.round); });
  document.addEventListener("click", onTriggerClick);
}

export const _internal = { onDamageTarget, FIRST_HIT };
