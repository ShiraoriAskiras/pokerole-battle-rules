import { MODULE_ID, setting, loc, getActiveAbilityItem, escapeHTML, attrLabel, STATUS_AILMENTS } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { getBattleContext, effectiveWeather, isSunny } from "./field.mjs";
import { usedOnce, changeState } from "./state.mjs";
import { heldKey, getHeldItem } from "./items.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const keyOf = (actor) => abilityKey(getActiveAbilityItem(actor));
const nameOf = (actor) => getActiveAbilityItem(actor)?.name ?? "";
const BURNS = ["burn1", "burn2", "burn3"];
const POISONS = ["poison", "badlyPoisoned"];
const BYPASS = ["mold-breaker", "teravolt", "turboblaze"];

let lastEffect = null;

function captureEffectClick(ev) {
  const btn = ev.target.closest?.('button.chat-action[data-action="applyEffect"]');
  if (!btn) return;
  let effect = {};
  try { effect = JSON.parse(btn.dataset.effect); } catch {  }
  const attacker = btn.dataset.tokenUuid
    ? fromUuidSync(btn.dataset.tokenUuid)?.actor
    : game.actors.get(btn.dataset.actorId);
  lastEffect = { affects: effect.affects, attacker, time: Date.now() };
}

function effectSource(target) {
  if (!lastEffect || Date.now() - lastEffect.time > 4000) return null;
  const attacker = lastEffect.attacker;
  const self = lastEffect.affects === "user" || (attacker && attacker.uuid === target.uuid);
  return { self, attacker: self ? null : attacker };
}

function relation(target, other) {
  if (!other) return null;
  const battle = getBattleContext(target);
  if (battle.allies.some(e => e.actor.uuid === other.uuid)) return "ally";
  if (battle.foes.some(e => e.actor.uuid === other.uuid)) return "foe";
  return null;
}

const SELF_AILMENT = {
  "limber": ["paralysis"],
  "insomnia": ["sleep"],
  "vital-spirit": ["sleep"],
  "magma-armor": ["frozen"],
  "water-veil": BURNS,
  "thermal-exchange": BURNS,
  "own-tempo": ["confused"],
  "oblivious": ["infatuated"],
  "inner-focus": ["flinch"],
  "purifying-salt": STATUS_AILMENTS,
  "comatose": STATUS_AILMENTS.filter(a => a !== "sleep").concat(["confused", "infatuated", "flinch", "disabled"])
};

const ALLY_AILMENT = {
  "sweet-veil": ["sleep"],
  "pastel-veil": POISONS,
  "aroma-veil": ["infatuated", "disabled"],
  "flower-veil": STATUS_AILMENTS
};

function ailmentBlocker(target, type, source) {
  if (target.type !== "pokemon") return null;
  if (source?.attacker && BYPASS.includes(keyOf(source.attacker))) return null;
  const key = keyOf(target);
  if (SELF_AILMENT[key]?.includes(type)) return target;
  if (key === "leaf-guard" && type !== "fainted") {
    const battle = getBattleContext(target);
    if (isSunny(effectiveWeather(target, key, battle))) return target;
  }
  const battle = getBattleContext(target);
  for (const e of [battle.self, ...battle.allies].filter(Boolean)) {
    if (e.defeated) continue;
    const list = ALLY_AILMENT[e.key];
    if (!list?.includes(type)) continue;
    if (e.key === "flower-veil" && source?.self) continue;
    return e.actor;
  }
  return null;
}

function ailmentLabel(a) {
  const k = CONFIG.POKEROLE?.i18n?.ailments?.[a];
  return k ? game.i18n.localize(k) : a;
}

function patchAilments() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto.applyAilment;
  if (typeof original !== "function" || original.__praPatched) return;
  const patched = async function (type, options) {
    if (!setting("enableStatus")) return original.call(this, type, options);
    const source = effectSource(this);
    const blocker = ailmentBlocker(this, type, source);
    if (blocker) {
      throw new Error(loc("Status.AilmentBlocked", { name: this.name, ailment: ailmentLabel(type), ability: nameOf(blocker) }));
    }
    const result = await original.call(this, type, options);

    const key = keyOf(this);
    if (key === "synchronize" && source?.attacker && relation(this, source.attacker) === "foe"
      && [...BURNS, ...POISONS, "paralysis", "sleep", "frozen", "confused", "infatuated"].includes(type)) {
      await notify(this, loc("Status.Synchronize", {
        ability: escapeHTML(nameOf(this)), name: escapeHTML(this.name),
        target: escapeHTML(source.attacker.name), ailment: ailmentLabel(type)
      }));
    }
    if (POISONS.includes(type) && source?.attacker && keyOf(source.attacker) === "poison-puppeteer"
      && !this.hasAilment?.("confused")) {
      try { await this.applyAilment("confused"); }
      catch (err) { ui.notifications.info(err.message); }
    }
    if (type === "infatuated" && heldKey(this) === "destiny-knot" && source?.attacker) {
      await notify(this, loc("Item.DestinyKnot", {
        item: escapeHTML(getHeldItem(this).name), name: escapeHTML(this.name), target: escapeHTML(source.attacker.name)
      }));
    }
    if (key === "steadfast" && type === "flinch" && game.combat && !usedOnce(this, key)) {
      await triggerStat(this, key, { dexterity: 1 });
    }
    return result;
  };
  patched.__praPatched = true;
  proto.applyAilment = patched;
}

const FULL_BLOCK = ["clear-body", "white-smoke", "full-metal-body"];

async function notify(actor, text) {
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="fa-solid fa-bolt"></i> ${text}</p></div>`,
    speaker: { alias: loc("Field.Speaker") }
  });
}

async function triggerStat(actor, key, mods) {
  const ops = [
    { actorUuid: actor.uuid, op: "once", key },
    { actorUuid: actor.uuid, op: "setStat", src: key, name: nameOf(actor), mods }
  ];
  const changes = Object.entries(mods).map(([a, v]) => `${attrLabel(a)} ${v > 0 ? "+" : ""}${v}`).join(", ");
  const text = loc("Trigger.Stat", { ability: escapeHTML(nameOf(actor)), name: escapeHTML(actor.name), changes });
  if (setting("triggerMode") === "auto") {
    await changeState(ops);
    await notify(actor, text);
  } else {
    const payload = escapeHTML(JSON.stringify(ops));
    await ChatMessage.implementation.create({
      content: `<div class="pra-chat"><p><i class="fa-solid fa-bolt"></i> ${text}
        <button type="button" class="pra-trigger" data-pra-trigger="state" data-owner="${actor.uuid}" data-payload="${payload}">
        <i class="fa-solid fa-check"></i> ${loc("Trigger.Apply")}</button></p></div>`,
      speaker: { alias: loc("Field.Speaker") }
    });
  }
}

function patchStatChanges() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto.applyStatChange;
  if (typeof original !== "function" || original.__praPatched) return;
  const patched = async function (stat, amount) {
    if (!setting("enableStatus") || this.type !== "pokemon") return original.call(this, stat, amount);
    amount = Number(amount) || 0;
    const key = keyOf(this);
    const source = effectSource(this);
    const byOther = !!source && !source.self;
    const bypass = source?.attacker && BYPASS.includes(keyOf(source.attacker));
    const ab = escapeHTML(nameOf(this));
    const label = stat === "accuracyMod" ? game.i18n.localize("POKEROLE.AccuracyMod") : attrLabel(stat);

    if (amount < 0 && byOther && !bypass) {
      const blocked =
        FULL_BLOCK.includes(key)
        || heldKey(this) === "clear-amulet"
        || (key === "hyper-cutter" && stat === "strength")
        || (key === "big-pecks" && stat === "def")
        || (key === "keen-eye" && stat === "accuracyMod");
      const veil = !blocked && getBattleContext(this).allies.concat(getBattleContext(this).self ?? [])
        .find(e => e && !e.defeated && e.key === "flower-veil");
      if (blocked || veil) {
        const holder = veil?.actor ?? this;
        const by = !veil && heldKey(this) === "clear-amulet" && !FULL_BLOCK.includes(key) ? getHeldItem(this).name : nameOf(holder);
        ui.notifications.info(loc("Status.StatBlocked", { name: this.name, stat: label, ability: by }));
        return false;
      }
      if (key === "mirror-armor" && source.attacker) {
        await notify(this, loc("Status.MirrorArmor", { ability: ab, name: escapeHTML(this.name), target: escapeHTML(source.attacker.name), stat: label, n: amount }));
        return false;
      }
      if (key === "guard-dog" && stat === "strength" && relation(this, source.attacker) === "foe") {
        await notify(this, loc("Status.GuardDog", { ability: ab, name: escapeHTML(this.name) }));
        amount = 2;
      }
    }
    if (stat !== "accuracyMod") {
      if (key === "contrary" && amount) {
        amount = -amount;
        ui.notifications.info(loc("Status.Contrary", { ability: nameOf(this), name: this.name }));
      }
      if (key === "simple" && amount) amount += Math.sign(amount);
    }

    const result = await original.call(this, stat, amount);

    if (result && amount < 0 && game.combat && !usedOnce(this, key)) {
      if (key === "defiant") await triggerStat(this, key, { strength: 2 });
      if (key === "competitive" && byOther && relation(this, source.attacker) !== "ally") await triggerStat(this, key, { special: 2 });
    }
    return result;
  };
  patched.__praPatched = true;
  proto.applyStatChange = patched;
}

function patchAilmentDamage() {
  const proto = CONFIG.Combat.documentClass?.prototype;
  const original = proto?.handleAilmentDamage;
  if (typeof original !== "function" || original.__praPatched) return;
  const patched = async function () {
    if (!setting("enableStatus")) return original.call(this);
    const C = CONFIG.POKEROLE?.CONST ?? {};
    for (const combatant of this.turns) {
      const actor = combatant.token?.actor ?? combatant.actor;
      if (!actor) continue;
      const key = actor.type === "pokemon" ? keyOf(actor) : null;
      const ab = escapeHTML(nameOf(actor));
      const name = escapeHTML(combatant.token?.name ?? actor.name);
      const lines = [];
      let total = 0;
      let lethal = 0;

      if (actor.isBurned?.()) {
        const third = actor.hasAilment("burn3");
        const degree = third ? "burn3" : actor.hasAilment("burn2") ? "burn2" : "burn1";
        const dmg = third ? C.BURN3_DAMAGE : actor.hasAilment("burn2") ? C.BURN2_DAMAGE : C.BURN1_DAMAGE;
        if (key === "magic-guard" || (!third && ["heatproof", "water-bubble"].includes(key))) {
          lines.push(loc("Status.NoAilmentDamage", { name, ailment: ailmentLabel(degree), ability: ab }));
        } else {
          total += dmg;
          if (degree !== "burn1") lethal += dmg;
          lines.push(loc("Status.AilmentDamage", { name, n: dmg, ailment: ailmentLabel(degree) }));
        }
      }
      if (actor.isPoisoned?.()) {
        const bad = actor.hasAilment("badlyPoisoned");
        const dmg = bad ? C.BADLY_POISONED_DAMAGE : C.POISON_DAMAGE;
        if (["immunity", "poison-heal", "magic-guard"].includes(key)) {
          lines.push(loc("Status.NoAilmentDamage", { name, ailment: ailmentLabel(bad ? "badlyPoisoned" : "poison"), ability: ab }));
        } else {
          total += dmg;
          if (bad) lethal += dmg;
          lines.push(loc("Status.AilmentDamage", { name, n: dmg, ailment: ailmentLabel(bad ? "badlyPoisoned" : "poison") }));
        }
      }
      if (!lines.length) continue;

      let buttons = "";
      if (total > 0) {
        const upd = [{ tokenUuid: combatant.token?.uuid, actorId: actor.id, damage: total, ...(lethal ? { lethal } : {}) }];
        const lethalApi = partModule("lethal");
        if (lethal && lethalApi?.active && lethalApi.api?.active?.()) lines.push(loc("Status.LethalNote", { n: lethal }));
        buttons = `<div class="action-buttons"><button class="chat-action" data-action="applyDamage" data-damage-updates='${JSON.stringify(upd)}'>${loc("Status.ApplyDamage")}</button></div>`;
      }
      await ChatMessage.implementation.create({
        speaker: ChatMessage.implementation.getSpeaker({ actor }),
        content: `<div class="pokerole"><p>${lines.join("</p><p>")}</p>${buttons}</div>`
      });
    }
  };
  patched.__praPatched = true;
  proto.handleAilmentDamage = patched;
}

export const STATUS_KEYS = [
  ...Object.keys(SELF_AILMENT), ...Object.keys(ALLY_AILMENT), "leaf-guard", "synchronize", "steadfast",
  ...FULL_BLOCK, "hyper-cutter", "big-pecks", "keen-eye", "mirror-armor", "guard-dog", "contrary", "simple",
  "defiant", "competitive", "immunity", "poison-heal", "magic-guard", "heatproof", "water-bubble", "poison-puppeteer"
];

export function registerStatus() {
  patchAilments();
  patchStatChanges();
  patchAilmentDamage();
  document.addEventListener("click", captureEffectClick, true);
}

export const _internal = { ailmentBlocker };
