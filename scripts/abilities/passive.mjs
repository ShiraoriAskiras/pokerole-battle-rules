import {
  ATTR_PATHS, DERIVED_FOLLOW, setting, getActiveAbilityItem, isHpHalfOrLess,
  hasStatusAilment, sameActor
} from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { getState } from "./state.mjs";
import { getHeldItem, heldKey, ITEM_SELF_RULES } from "./items.mjs";
import { itemKey } from "./registry.mjs";
import { getBattleContext, effectiveWeather, getFieldFor, isSunny, isRainy, isSnowy, sideCondition } from "./field.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const RANK_HIGH = ["expert", "ace", "master", "champion"];
const RUIN = ["sword-of-ruin", "tablets-of-ruin", "vessel-of-ruin", "beads-of-ruin"];

function highestAttribute(actor) {
  const order = ["strength", "dexterity", "vitality", "special", "insight"];
  let best = order[0];
  for (const a of order) {
    if ((actor.system.attributes?.[a]?.value ?? 0) > (actor.system.attributes?.[best]?.value ?? 0)) best = a;
  }
  return best;
}

export const SELF_RULES = {
  "huge-power": (c) => [["strength", RANK_HIGH.includes(c.actor.system.rank) ? 2 : 1]],
  "pure-power": (c) => [["strength", RANK_HIGH.includes(c.actor.system.rank) ? 2 : 1]],

  "anger-shell": (c) => c.hpHalf ? [["strength", 1], ["special", 1], ["dexterity", 1], ["def", -1], ["spDef", -1]] : [],
  "berserk": (c) => c.hpHalf ? [["special", 2]] : [],

  "guts": (c) => c.ailment ? [["strength", 2]] : [],
  "marvel-scale": (c) => c.ailment ? [["def", 2]] : [],
  "quick-feet": (c) => {
    if (!c.ailment) return [];
    const mods = [["dexterity", 2]];
    if (c.actor.hasAilment?.("paralysis")) {
      const pc = game.settings.get("pokerole", "paralysisConst") ?? 0;
      if (pc > 0) mods.push(["dexterity", pc, { noInitiative: true, buff: false }]);
    }
    return mods;
  },
  "flare-boost": (c) => c.actor.isBurned?.() ? [["special", 2]] : [],
  "toxic-boost": (c) => c.actor.isPoisoned?.() ? [["strength", 2]] : [],

  "chlorophyll": (c) => isSunny(c.weather) ? [["dexterity", 2]] : [],
  "swift-swim": (c) => isRainy(c.weather) ? [["dexterity", 2]] : [],
  "sand-rush": (c) => c.weather === "sandstorm" ? [["dexterity", 1]] : [],
  "slush-rush": (c) => isSnowy(c.weather) ? [["dexterity", 2]] : [],
  "solar-power": (c) => isSunny(c.weather) ? [["special", 2]] : [],
  "flower-gift": (c) => isSunny(c.weather) ? [["strength", 2], ["spDef", 2]] : [],
  "orichalcum-pulse": (c) => isSunny(c.weather) ? [["strength", 2]] : [],
  "protosynthesis": (c) => {
    if (!isSunny(c.weather) && heldKey(c.actor) !== "booster-energy") return [];
    const best = highestAttribute(c.actor);
    return [[best, best === "dexterity" ? 2 : 1]];
  },

  "hadron-engine": (c) => c.terrain === "electric" ? [["special", 2]] : [],
  "surge-surfer": (c) => c.terrain === "electric" ? [["dexterity", 2]] : [],
  "grass-pelt": (c) => c.terrain === "grassy" ? [["def", 2]] : [],
  "quark-drive": (c) => {
    if (c.terrain !== "electric" && heldKey(c.actor) !== "booster-energy") return [];
    const best = highestAttribute(c.actor);
    return [[best, best === "dexterity" ? 2 : 1]];
  },

  "intrepid-sword": (c) => c.battle.inCombat ? [["strength", 2]] : [],
  "dauntless-shield": (c) => c.battle.inCombat ? [["def", 2]] : [],
  "gorilla-tactics": (c) => c.battle.inCombat ? [["strength", 1]] : [],
  "slow-start": (c) => c.battle.inCombat && c.battle.round > 3 ? [["strength", 2], ["dexterity", 2]] : [],
  "plus": (c) => c.battle.allies.some(e => !e.defeated && e.key === "minus") ? [["special", 2]] : [],
  "minus": (c) => c.battle.allies.some(e => !e.defeated && e.key === "plus") ? [["special", 2]] : [],
  "rattled": (c) => c.battle.foes.some(e => !e.defeated && e.key === "intimidate") ? [["dexterity", 1]] : [],
  "supreme-overlord": (c) => {
    const n = Math.min(c.battle.allies.filter(e => e.defeated).length, 3);
    return n ? [["strength", n], ["special", n]] : [];
  }
};

export const AURA_RULES = {
  "intimidate": { relation: "foe", mods: () => [["strength", -1]], immune: ["inner-focus"] },
  "sword-of-ruin": { relation: "any", mods: () => [["def", -2]], immune: RUIN },
  "tablets-of-ruin": { relation: "any", mods: () => [["strength", -2]], immune: RUIN },
  "vessel-of-ruin": { relation: "any", mods: () => [["special", -2]], immune: RUIN },
  "beads-of-ruin": { relation: "any", mods: () => [["spDef", -2]], immune: RUIN },
  "battery": { relation: "ally", mods: () => [["special", 1]] },
  "flower-gift": { relation: "ally", mods: (c) => isSunny(c.weather) ? [["strength", 2], ["spDef", 2]] : [] }
};

function filterForeignReduction(attr, value, c) {
  if (value >= 0) return value;
  const k = c.key;
  if (["clear-body", "white-smoke", "full-metal-body"].includes(k)) return 0;
  if (k === "hyper-cutter" && attr === "strength") return 0;
  if (k === "big-pecks" && attr === "def") return 0;
  if (k === "flower-veil" || c.battle.allies.some(e => !e.defeated && e.key === "flower-veil")) return 0;
  if (attr !== "accuracyMod" && sideCondition(c.actor, "blockStatDrops")) return 0;
  return value;
}

function adjustForeign(attr, value, c, sourceEntry) {
  if (c.key === "guard-dog" && attr === "strength" && value < 0 && c.battle.foes.includes(sourceEntry)) return 2;
  value = filterForeignReduction(attr, value, c);
  if (!value) return 0;
  if (c.key === "contrary") value = -value;
  if (c.key === "simple") value += Math.sign(value);
  return value;
}

export function collectAttributeMods(actor) {
  if (actor.type !== "pokemon") return [];
  const item = getActiveAbilityItem(actor);
  const key = abilityKey(item);
  const battle = getBattleContext(actor);
  const c = {
    actor, key, battle,
    weather: effectiveWeather(actor, key, battle),
    terrain: getFieldFor(actor).terrain,
    hpHalf: isHpHalfOrLess(actor),
    ailment: hasStatusAilment(actor)
  };
  const result = [];

  const held = getHeldItem(actor);
  const hKey = itemKey(held);
  if (held && ITEM_SELF_RULES[hKey]) {
    for (const [attr, value, opts] of ITEM_SELF_RULES[hKey](c)) {
      if (value) result.push({ attr, value, source: held.name, actorName: actor.name, aura: false, origin: "item", ...(opts ?? {}) });
    }
  }

  if (setting("enablePassive") && item && SELF_RULES[key]) {
    for (const [attr, value, opts] of SELF_RULES[key](c)) {
      if (value) result.push({ attr, value, source: item.name, actorName: actor.name, aura: false, ...(opts ?? {}) });
    }
  }

  if (setting("enableTriggers") && battle.inCombat) {
    for (const st of Object.values(getState(actor).stat ?? {})) {
      const byEntry = st.by ? battle.all.find(e => e.actor.uuid === st.by) : null;
      for (const [attr, raw] of Object.entries(st.mods ?? {})) {
        let value = Number(raw) || 0;
        if (st.foreign) value = adjustForeign(attr, value, c, byEntry);
        else {
          if (key === "contrary") value = -value;
          if (key === "simple" && value) value += Math.sign(value);
        }
        if (value) result.push({
          attr, value, source: st.name, origin: st.origin ?? "ability",
          actorName: byEntry?.actor.name ?? actor.name, aura: !!st.foreign
        });
      }
    }
  }

  if (setting("enableAuras") && battle.inCombat) {
    for (const entry of battle.others) {
      if (entry.defeated) continue;
      const rule = AURA_RULES[entry.key];
      if (!rule) continue;
      if (rule.relation === "foe" && !battle.foes.includes(entry)) continue;
      if (rule.relation === "ally" && !battle.allies.includes(entry)) continue;
      if (rule.immune?.includes(key)) continue;
      for (const [attr, raw] of rule.mods(c)) {
        const value = adjustForeign(attr, raw, c, entry);
        if (value) result.push({ attr, value, source: entry.abilityName, actorName: entry.actor.name, aura: true });
      }
    }
  }
  return result;
}

export function buffsApi() {
  const mod = partModule("buffs");
  const api = mod?.active ? mod.api : null;
  if (!api || (api.enabled && !api.enabled())) return null;
  return api;
}

export const buffCategory = (origin) => origin === "item" ? "move" : "ability";

export function resolveAbilityDeltas(actor, mods) {
  const buffs = buffsApi()?.get(actor) ?? {};
  const deltas = {};
  const byAttr = {};
  for (const m of mods) {
    m.counted = false;
    m.origin ??= "ability";
    if (m.buff === false) {
      deltas[m.attr] = (deltas[m.attr] ?? 0) + m.value;
      m.counted = true;
      continue;
    }
    (byAttr[`${m.origin}|${m.attr}`] ??= []).push(m);
  }
  for (const [k, list] of Object.entries(byAttr)) {
    const [origin, attr] = k.split("|");
    const stored = buffs[buffCategory(origin)] ?? {};
    const storedPlus = stored[attr]?.plus ?? 0;
    const storedMinus = stored[attr]?.minus ?? 0;
    const best = (sign) => list
      .filter(m => Math.sign(m.value) === sign)
      .reduce((top, m) => (!top || Math.abs(m.value) > Math.abs(top.value) ? m : top), null);
    const up = best(1);
    const down = best(-1);
    let delta = 0;
    if (up && up.value > storedPlus) { delta += up.value - storedPlus; up.counted = true; }
    if (down && -down.value > storedMinus) { delta -= -down.value - storedMinus; down.counted = true; }
    if (delta) deltas[attr] = (deltas[attr] ?? 0) + delta;
  }
  return deltas;
}

export function applyAttributeMods(actor) {
  actor.pokeroleAbilityMods = [];
  if (game.settings.get("pokerole", "recoveryMode")) return;
  const mods = collectAttributeMods(actor);
  actor.pokeroleAbilityMods = mods;
  if (!mods.length) return;
  const deltas = resolveAbilityDeltas(actor, mods);
  const noInitiative = mods.some(m => m.noInitiative && m.attr === "dexterity");
  const restoreOnly = mods.filter(m => m.noInitiative).reduce((n, m) => n + m.value, 0);

  actor.overrides ??= {};
  actor.original ??= {};
  const get = (p) => Number(foundry.utils.getProperty(actor, p) ?? 0);
  const set = (p, v) => {
    if (!foundry.utils.hasProperty(actor.original, p)) foundry.utils.setProperty(actor.original, p, get(p));
    foundry.utils.setProperty(actor, p, v);
    foundry.utils.setProperty(actor.overrides, p, v);
  };

  for (const [attr, value] of Object.entries(deltas)) {
    const path = ATTR_PATHS[attr];
    if (!path || !value) continue;
    const current = get(path);
    const next = value < 0 ? Math.max(current + value, Math.min(current, 1)) : current + value;
    const delta = next - current;
    if (!delta) continue;
    set(path, next);
    for (const follow of DERIVED_FOLLOW[attr] ?? []) {
      if (!foundry.utils.hasProperty(actor, follow)) continue;
      const d = follow.endsWith("initiative.value") && noInitiative ? delta - restoreOnly : delta;
      if (d) set(follow, get(follow) + d);
    }
  }
}

export function isPassiveAutomated(key) {
  return !!SELF_RULES[key] || !!AURA_RULES[key];
}
