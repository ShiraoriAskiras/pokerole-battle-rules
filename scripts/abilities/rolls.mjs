import { getActiveAbilityItem, isHpHalfOrLess, actorTypes, sameActor, setting } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { getBattleContext, effectiveWeather } from "./field.mjs";
import { getState } from "./state.mjs";
import { itemRollEntries } from "./items.mjs";
import { moveRollEntries } from "./weather-moves.mjs";
import { lockOnEntries } from "./lockon.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const PHASE = {
  accDice: "accuracy", accConst: "accuracy",
  dmgDice: "damage", dmgConst: "damage", critDice: "damage", stab: "damage"
};
export const phaseOf = (e) => e.phase ?? PHASE[e.kind];

const e = (kind, value, extra = {}) => ({ kind, value, ...extra });
const hint = (phase, textKey) => ({ kind: "hint", phase, textKey });

function pinchRule(type) {
  return (c) => {
    if (c.type !== type) return [];
    const list = [e("painIgnore", 0, { phase: "accuracy" }), e("painIgnore", 0, { phase: "damage" })];
    if (c.damaging && c.hpHalf) list.push(e("dmgDice", 2));
    return list;
  };
}

function convertRule(type) {
  return (c) => {
    if (!c.damaging) return [];
    const list = [];
    if (c.type === type) list.push(e("dmgDice", 1));
    if (c.type === "normal") {
      list.push(e("dmgDice", 1));
      if (c.actorTypes.includes(type) && !c.move.system.stab) list.push(e("stab", 1));
      list.push(hint("damage", `Convert.${type}`));
    }
    return list;
  };
}

const MOVE_NAME = (c) => `${c.englishName} ${c.move.name}`;
const WEIGHT_USER = /heavy slam|heat crash|rammboss|brandstempel/i;
const WEIGHT_TARGET = /heavy slam|heat crash|low kick|grass knot|rammboss|brandstempel|fußkick|strauchler/i;
const ITEM_REMOVE = /knock off|thief|covet|trick|switcheroo|incinerate|corrosive gas|bug bite|pluck|abschlag|raub|bezirzer|trickbetrug|wechseldich|einäschern|korrosionsgas|käferbiss|pflücker/i;

export const ROLL_RULES = {
  "heavy-metal": (c) => c.damaging && WEIGHT_USER.test(MOVE_NAME(c)) ? [hint("damage", "Hint.weightUser")] : [],
  "light-metal": (c) => c.damaging && WEIGHT_USER.test(MOVE_NAME(c)) ? [hint("damage", "Hint.weightUser")] : [],
  "blaze": pinchRule("fire"),
  "torrent": pinchRule("water"),
  "overgrow": pinchRule("grass"),
  "swarm": pinchRule("bug"),
  "dragon-maw": (c) => c.damaging && c.type === "dragon" ? [e("dmgDice", 2)] : [],
  "transistor": (c) => c.damaging && c.type === "electric" ? [e("dmgDice", 2)] : [],
  "water-bubble": (c) => c.damaging && c.type === "water" ? [e("dmgDice", 2)] : [],
  "rocky-payload": (c) => c.damaging && c.type === "rock" ? [e("dmgDice", 1)] : [],
  "steelworker": (c) => c.damaging && c.type === "steel" ? [e("dmgDice", 1)] : [],
  "steely-spirit": (c) => c.damaging && c.type === "steel" ? [e("dmgDice", 1)] : [],
  "sand-force": (c) => c.damaging && c.weather === "sandstorm" && ["ground", "steel", "rock"].includes(c.type) ? [e("dmgDice", 1)] : [],
  "adaptability": (c) => c.damaging && c.move.system.stab ? [e("dmgDice", 1)] : [],
  "aerilate": convertRule("flying"),
  "galvanize": convertRule("electric"),
  "pixilate": convertRule("fairy"),
  "refrigerate": convertRule("ice"),
  "normalize": (c) => {
    if (!c.damaging) return [];
    const list = [e("dmgDice", 1)];
    if (c.type !== "normal") {
      list.push(hint("damage", "Convert.normal"));
      if (c.actorTypes.includes("normal") && !c.move.system.stab) list.push(e("stab", 1));
    }
    return list;
  },
  "liquid-voice": (c) => {
    if (!c.damaging || !c.attrs.soundBased || c.type === "water") return [];
    const list = [hint("damage", "Convert.water")];
    if (c.actorTypes.includes("water") && !c.move.system.stab) list.push(e("stab", 1));
    return list;
  },

  "iron-fist": (c) => c.damaging && c.attrs.fistBased ? [e("dmgDice", 1)] : [],
  "strong-jaw": (c) => c.damaging && c.attrs.biteMove ? [e("dmgDice", 1)] : [],
  "sharpness": (c) => c.damaging && c.attrs.cutterMove ? [e("dmgDice", 1)] : [],
  "wind-rider": (c) => c.damaging && c.attrs.windMove ? [e("dmgDice", 1)] : [],
  "punk-rock": (c) => c.damaging && c.attrs.soundBased ? [e("dmgDice", 1)] : [],
  "reckless": (c) => c.damaging && c.attrs.recoil ? [e("dmgDice", 2)] : [],
  "tough-claws": (c) => c.physical && !c.attrs.physicalRanged ? [e("dmgDice", 1)] : [],
  "technician": (c) => c.damaging && c.power >= 1 && c.power <= 2 ? [e("dmgDice", 1)] : [],
  "mega-launcher": (c) => c.damaging && /pulse|aura|puls|woge/i.test(MOVE_NAME(c)) ? [e("dmgDice", 2)] : [],
  "sheer-force": (c) => c.damaging && c.hasAddedEffects ? [e("dmgDice", 2, { optional: true, noteKey: "Note.sheerForce" })] : [],
  "hustle": (c) => c.physical ? [e("dmgDice", 2), e("accConst", -1, { noteKey: "Note.hustle" })] : [],
  "analytic": (c) => {
    if (!c.damaging) return [];
    const mine = c.actor.system.derived?.initiative?.value ?? 0;
    const known = c.targets.length > 0;
    const slower = known && c.targets.every(t => mine < (t.system.derived?.initiative?.value ?? 0));
    return [e("dmgDice", 1, { optional: !slower, noteKey: "Note.analytic" })];
  },
  "neuroforce": (c) => c.damaging && !c.perTarget ? [e("dmgConst", 1, { optional: true, noteKey: "Note.superEffectiveOnly" })] : [],
  "sniper": (c) => c.damaging && !c.critBlocked ? [e("critDice", 1)] : [],

  "compound-eyes": (c) => (c.attrs.accuracyReduction ?? 0) > 0 ? [e("accDice", 2)] : [],
  "skill-link": (c) => c.multi ? [e("accDice", 2)] : [],
  "no-guard": (c) => (c.attrs.accuracyReduction ?? 0) > 0
    ? [e("accConst", Math.abs(c.attrs.accuracyReduction), { optional: true, noteKey: "Note.noGuard" })] : [],

  "merciless": (c) => c.damaging ? [hint("damage", "Hint.merciless")] : [],
  "super-luck": (c) => c.damaging ? [hint("accuracy", "Hint.superLuck")] : [],
  "victory-star": (c) => c.damaging ? [hint("accuracy", "Hint.neverMiss")] : [],
  "mind-s-eye": () => [hint("accuracy", "Hint.mindsEye")],
  "parental-bond": (c) => c.damaging ? [hint("damage", "Hint.parentalBond")] : [],
  "serene-grace": () => [hint("accuracy", "Hint.sereneGrace")],
  "rivalry": (c) => {
    if (!c.damaging || c.move.system.dmgMod1 !== "strength") return [];
    const own = c.actor.system.gender;
    const genders = c.targets.map(t => t.system?.gender);
    const known = own && own !== "neutral" && genders.length && genders.every(g => g && g !== "neutral");
    if (!known) return [hint("damage", "Hint.rivalry")];
    if (genders.every(g => g === own)) return [e("dmgDice", 1, { noteKey: "Note.rivalrySame" })];
    if (genders.every(g => g !== own)) return [e("dmgDice", -1, { noteKey: "Note.rivalryOther" })];
    return [hint("damage", "Hint.rivalry")];
  },

  "libero": liberoRule,
  "protean": liberoRule,

  "defeatist": (c) => c.damaging && c.hpHalf ? [e("dmgDice", -2, { optional: true, noteKey: "Note.defeatist" })] : [],
  "ripen": (c) => c.damaging && /natural gift|beerenkr/i.test(MOVE_NAME(c)) ? [e("dmgDice", 2)] : [],
  "rock-head": (c) => c.damaging && c.attrs.recoil ? [hint("damage", "Hint.noRecoil")] : [],
  "magic-guard": (c) => c.damaging && c.attrs.recoil ? [hint("damage", "Hint.noRecoil")] : [],
  "supersweet-syrup": () => [hint("accuracy", "Hint.supersweet")],
  "prankster": (c) => c.category === "support" ? [hint("accuracy", "Hint.reaction1")] : [],
  "gale-wings": (c) => c.type === "flying" ? [hint("accuracy", "Hint.reaction1")] : [],
  "triage": (c) => c.category === "support" && ["basic", "complete"].includes(c.move.system.heal?.type) ? [hint("accuracy", "Hint.reaction1")] : [],
  "mycelium-might": (c) => c.category === "support" ? [hint("accuracy", "Hint.mycelium")] : [],
  "unaware": (c) => c.damaging ? [hint("damage", "Hint.unawareSelf")] : []
};

function liberoRule(c) {
  if (!c.damaging || c.type === "none") return [];
  const list = [];
  if (!c.move.system.stab) list.push(e("stab", 1));
  if (!c.actorTypes.includes(c.type)) list.push(hint("accuracy", "Hint.libero"));
  return list;
}

function targetEntries(ctx, phase) {
  const out = [];
  const add = (entry, actor) => out.push({ ...entry, source: getActiveAbilityItem(actor)?.name ?? "", actorName: actor.name });
  const seen = new Set();
  for (const t of ctx.targets) {
    const key = abilityKey(getActiveAbilityItem(t));
    if (!key) continue;
    const once = (k) => { if (seen.has(k)) return false; seen.add(k); return true; };
    if (phase === "accuracy") {
      if (key === "tangled-feet" && t.hasAilment?.("confused")) add(e("accConst", -1, { noteKey: "Note.tangledFeet" }), t);
      if (["dazzling", "queenly-majesty", "armor-tail"].includes(key) && (ctx.attrs.reactionMove ?? 0) > 0 && once("noReaction")) {
        add(hint("accuracy", "Hint.noReaction"), t);
      }
      if (key === "good-as-gold" && ctx.category === "support") add(hint("accuracy", "Hint.goodAsGold"), t);
      if (key === "magic-bounce" && ctx.category === "support") add(hint("accuracy", "Hint.magicBounce"), t);
      if (key === "wonder-skin" && ctx.hasAddedEffects) add(hint("accuracy", "Hint.wonderSkin"), t);
      if (key === "shield-dust" && ctx.hasAddedEffects) add(hint("accuracy", "Hint.shieldDust"), t);
      if (key === "sticky-hold" && ITEM_REMOVE.test(MOVE_NAME(ctx))) add(hint("accuracy", "Hint.stickyHold"), t);
      if (key === "suction-cups" && ctx.attrs.switcherMove === "Foe") add(hint("accuracy", "Hint.suctionCups"), t);
    }
    if (phase === "damage" && ctx.damaging && key === "unaware") add(hint("damage", "Hint.unawareTarget"), t);
    if (phase === "damage" && ctx.damaging && ["heavy-metal", "light-metal"].includes(key) && WEIGHT_TARGET.test(MOVE_NAME(ctx))) {
      add(hint("damage", "Hint.weightTarget"), t);
    }
  }
  if (phase === "accuracy" && (ctx.attrs.reactionMove ?? 0) > 0 && !seen.has("noReaction") && ctx.targets.length) {
    for (const t of ctx.targets) {
      const tb = getBattleContext(t);
      const guard = tb.allies.find(x => !x.defeated && x.key === "armor-tail");
      if (guard) { add(hint("accuracy", "Hint.noReaction"), guard.actor); break; }
    }
  }
  return out;
}

export const AURA_ROLL_RULES = {
  "dark-aura": { relation: "any", includeSelf: true, rule: (c) => c.damaging && c.type === "dark" ? [e("dmgDice", 2)] : [] },
  "fairy-aura": { relation: "any", includeSelf: true, rule: (c) => c.damaging && c.type === "fairy" ? [e("dmgDice", 2)] : [] },
  "power-spot": { relation: "ally", rule: (c) => c.damaging ? [e("dmgDice", 1)] : [] },
  "battery": { relation: "ally", rule: (c) => c.special ? [e("dmgDice", 1)] : [] },
  "steely-spirit": { relation: "ally", rule: (c) => c.damaging && c.type === "steel" ? [e("dmgDice", 1)] : [] }
};

const TARGET_ROLL_KEYS = ["tangled-feet", "dazzling", "queenly-majesty", "armor-tail", "good-as-gold",
  "wonder-skin", "shield-dust", "battle-armor", "shell-armor", "magic-bounce", "sticky-hold", "suction-cups"];

export function isRollAutomated(key) {
  return !!ROLL_RULES[key] || !!AURA_ROLL_RULES[key] || TARGET_ROLL_KEYS.includes(key);
}

export function buildRollContext(actor, move) {
  const abilityItem = getActiveAbilityItem(actor);
  const key = abilityKey(abilityItem);
  const battle = getBattleContext(actor);
  const sys = move.system ?? {};
  const category = sys.category;
  const damaging = (category === "physical" || category === "special") && (sys.power ?? 0) > 0;
  let hasAddedEffects = (sys.effectGroups?.length ?? 0) > 0;
  if (!hasAddedEffects && sys.effect) {
    hasAddedEffects = !!String(sys.effect).replace(/<[^>]*>/g, "").trim();
  }
  const multiApi = partModule("multiaction");
  const multi = multiApi?.active && typeof multiApi.api?.multiKind === "function"
    ? !!multiApi.api.multiKind(move)
    : !!(sys.attributes?.doubleAction || sys.attributes?.tripleAction || sys.attributes?.successiveActions);
  const ctx = {
    actor, move, key, battle, abilityItem, multi,
    type: sys.type ?? "none",
    category,
    damaging,
    physical: damaging && category === "physical",
    special: damaging && category === "special",
    power: sys.power ?? 0,
    attrs: sys.attributes ?? {},
    hasAddedEffects,
    englishName: move.flags?.babele?.originalName ?? move.name,
    hpHalf: isHpHalfOrLess(actor),
    actorTypes: actorTypes(actor),
    weather: effectiveWeather(actor, key, battle),
    targets: Array.from(game.user.targets ?? [])
      .map(t => t.actor)
      .filter(a => a && !sameActor(a, actor))
  };
  const fieldMod = game.modules.get("pokerole-field");
  ctx.perTarget = !!(fieldMod?.active && fieldMod.api) && setting("enableDefense");
  const armored = ctx.targets.filter(a => ["battle-armor", "shell-armor"].includes(abilityKey(getActiveAbilityItem(a))));
  ctx.critBlocked = ctx.targets.length > 0 && armored.length === ctx.targets.length;
  ctx.critArmorMixed = armored.length > 0 && !ctx.critBlocked;
  ctx.armoredNames = armored.map(a => a.name);
  return ctx;
}

export function computeRollEntries(ctx, phase) {
  const out = [];
  const push = (list, source, actorName) => {
    for (const entry of list ?? []) {
      if (phaseOf(entry) !== phase) continue;
      out.push({ ...entry, source, actorName });
    }
  };

  if (ctx.abilityItem && ROLL_RULES[ctx.key]) {
    push(ROLL_RULES[ctx.key](ctx), ctx.abilityItem.name, ctx.actor.name);
  }

  out.push(...itemRollEntries(ctx, phase));

  out.push(...moveRollEntries(ctx, phase));

  out.push(...lockOnEntries(ctx, phase));

  if (phase === "damage" && ctx.damaging) {
    for (const [src, d] of Object.entries(getState(ctx.actor).dice ?? {})) {
      if (d.type && d.type !== ctx.type) continue;
      out.push({
        kind: "dmgDice", value: d.value, source: d.name, actorName: ctx.actor.name,
        consume: d.mode === "next" ? src : null,
        noteKey: d.mode === "next" ? "Note.nextMove" : "Note.untilEnd"
      });
    }
  }

  out.push(...targetEntries(ctx, phase));
  if (phase === "damage" && ctx.damaging) {
    if (ctx.critBlocked) {
      const bonus = CONFIG.POKEROLE?.CONST?.CRIT_BONUS ?? 2;
      out.push({ kind: "critDice", value: -bonus, noteKey: "Note.critArmor", source: ctx.armoredNames.join(", "), actorName: "" });
    } else if (ctx.critArmorMixed) {
      out.push({ kind: "hint", phase, textKey: "Hint.critArmorMixed", source: ctx.armoredNames.join(", "), actorName: "" });
    }
  }

  const { battle } = ctx;
  if (battle.inCombat) {
    const auraBreak = battle.all.some(x => !x.defeated && x.key === "aura-break");
    const seen = new Set();
    for (const entry of battle.all) {
      if (entry.defeated) continue;
      const aura = AURA_ROLL_RULES[entry.key];
      if (!aura || seen.has(entry.key)) continue;
      const isSelf = entry === battle.self;
      if (isSelf && !aura.includeSelf) continue;
      if (aura.relation === "ally" && !battle.allies.includes(entry)) continue;
      let list = aura.rule(ctx);
      if (!list.length) continue;
      seen.add(entry.key);
      if (auraBreak && (entry.key === "dark-aura" || entry.key === "fairy-aura")) {
        list = list.map(x => ({ ...x, value: -x.value, noteKey: "Note.auraBreak" }));
      }
      push(list, entry.abilityName, entry.actor.name);
    }
  }
  return out;
}
