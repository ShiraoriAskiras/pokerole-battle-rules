import { MODULE_ID, setting, loc, getActiveAbilityItem, escapeHTML } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { usedOnce, changeState } from "./state.mjs";
import { heldKey, getHeldItem } from "./items.mjs";

const keyOf = (actor) => abilityKey(getActiveAbilityItem(actor));
const nameOf = (actor, key) => escapeHTML(getActiveAbilityItem(actor)?.name ?? key);
const isFullHp = (actor) => {
  const hp = actor?.system?.hp;
  return !!hp && hp.max > 0 && hp.value >= hp.max;
};
const disposition = (token) => token?.document?.disposition ?? token?.disposition ?? null;

function typeScores(attackType, defender, { ignoreWeakness = [], noImmunity = false } = {}) {
  const table = CONFIG.POKEROLE?.typeMatchups ?? {};
  const s = defender?.system ?? {};
  const types = [s.type1, s.type2, s.hasThirdType ? s.type3 : null].filter(t => t && t !== "none");
  return types.map(type => {
    const def = table[type] ?? table.none;
    let score = 0;
    if (def?.weak?.includes(attackType)) score = 1;
    else if (def?.resist?.includes(attackType)) score = -1;
    else if (def?.immune?.includes(attackType)) score = Number.NEGATIVE_INFINITY;
    if (score > 0 && ignoreWeakness.includes(type)) score = 0;
    if (noImmunity && score === Number.NEGATIVE_INFINITY) score = 0;
    return { type, score };
  });
}

const IGNORES_IMMUNITY = ["mold-breaker", "teravolt", "turboblaze"];

function markOnce(actor, key) {
  changeState({ actorUuid: actor.uuid, op: "once", key });
}

const IMMUNE = {
  "volt-absorb": { test: (t) => t.moveType === "electric", heal: 1 },
  "motor-drive": { test: (t) => t.moveType === "electric" },
  "lightning-rod": { test: (t) => t.moveType === "electric" },
  "water-absorb": { test: (t) => t.moveType === "water", heal: 1 },
  "storm-drain": { test: (t) => t.moveType === "water" },
  "water-compaction": { test: (t) => t.moveType === "water" },
  "dry-skin": { test: (t) => t.moveType === "water", heal: 1 },
  "flash-fire": { test: (t) => t.moveType === "fire" },
  "well-baked-body": { test: (t) => t.moveType === "fire" },
  "sap-sipper": { test: (t) => t.moveType === "grass" },
  "earth-eater": { test: (t) => t.moveType === "ground", heal: 1 },
  "levitate": { test: (t) => t.moveType === "ground" && !(t.applyField && t.ctx?.noGroundImmunity) },
  "soundproof": { test: (t) => !!t.item.system?.attributes?.soundBased },
  "wonder-guard": { test: (t) => !(t.effectiveness > 0) },
  "friend-guard": { test: (t) => t.isAlly, ally: true },
  "telepathy": { test: (t) => t.isAlly, ally: true }
};

const BULLET = /ball|blast|bomb|cannon|octazooka|puff|shot|sphere|wrecker|kugel|bombe|kanone|schuss|sphäre|sphaere|knall|schlag/i;

const FLAT = {
  "fur-coat": (t) => t.physical ? -2 : 0,
  "fluffy": (t) => (t.physical ? -2 : 0) + (t.moveType === "fire" ? 2 : 0),
  "dry-skin": (t) => t.moveType === "fire" ? 1 : 0,
  "ice-scales": (t) => t.special ? -2 : 0,
  "thick-fat": (t) => ["fire", "ice"].includes(t.moveType) ? -1 : 0,
  "heatproof": (t) => t.moveType === "fire" ? -2 : 0,
  "water-bubble": (t) => t.moveType === "fire" ? -1 : 0,
  "filter": (t) => t.effectiveness > 0 ? -1 : 0,
  "solid-rock": (t) => t.effectiveness > 0 ? -1 : 0,
  "prism-armor": (t) => t.effectiveness > 0 ? -2 : 0,
  "punk-rock": (t) => t.item.system?.attributes?.soundBased ? -2 : 0,
  "purifying-salt": (t) => t.moveType === "ghost" ? -3 : 0,
  "bulletproof": (t) => {
    const attrs = t.item.system?.attributes ?? {};
    if (t.physical && attrs.physicalRanged) return -1;
    const name = `${t.item.flags?.babele?.originalName ?? ""} ${t.item.name}`;
    return t.special && BULLET.test(name) ? -1 : 0;
  },
  "multiscale": (t) => isFullHp(t.defender) ? -1 : 0,
  "shadow-shield": (t) => isFullHp(t.defender) ? -2 : 0
};

function onDamageTarget(tctx) {
  if (!setting("enableDefense")) return;
  const { defender, attacker, item } = tctx;
  if (!defender || !attacker || !item || !tctx.isDamaging) return;
  if (defender.type !== "pokemon" && attacker.type !== "pokemon") return;

  const atkKey = keyOf(attacker);
  const defKey = defender.type === "pokemon" ? keyOf(defender) : null;
  const t = {
    ...tctx,
    physical: tctx.category === "physical",
    special: tctx.category === "special",
    isAlly: tctx.attackerToken && tctx.defenderToken
      && disposition(tctx.attackerToken) === disposition(tctx.defenderToken)
  };
  const defItem = heldKey(defender);
  const ringTarget = defItem === "ring-target";
  const attackerBypass = IGNORES_IMMUNITY.includes(atkKey);
  const ignoresImmunity = attackerBypass || ringTarget;
  const bypassName = attackerBypass ? nameOf(attacker, atkKey) : escapeHTML(getHeldItem(defender)?.name ?? "");
  const notes = tctx.notes;

  const ctx = tctx.ctx ?? {};
  const scores = typeScores(tctx.moveType, defender, {
    ignoreWeakness: tctx.applyField ? ctx.ignoreWeakness ?? [] : [],
    noImmunity: tctx.applyField && !!ctx.noGroundImmunity
  });
  const changes = [];
  for (const s of scores) {
    if (s.score !== Number.NEGATIVE_INFINITY) continue;
    if (ignoresImmunity) { s.score = 0; changes.push(ringTarget ? "ring-target" : atkKey); continue; }
    if (defItem === "iron-ball" && tctx.moveType === "ground") { s.score = 0; changes.push("iron-ball"); continue; }
    if (["scrappy", "mind-s-eye"].includes(atkKey) && s.type === "ghost" && ["normal", "fighting"].includes(tctx.moveType)) {
      s.score = 0; changes.push(atkKey); continue;
    }
    if (atkKey === "corrosion" && tctx.moveType === "poison") { s.score = 0; changes.push(atkKey); }
  }
  let eff = scores.reduce((sum, s) => sum + s.score, 0);
  if (tctx.applyField && ctx.capSuperEffective) eff = Math.min(eff, 0);
  if (!changes.length) eff = tctx.effectiveness;

  const finite = Number.isFinite(eff);
  if (defKey === "tera-shell" && finite && eff > -1 && isFullHp(defender)) {
    eff = -1;
    notes.push(loc("Defense.TeraShell", { ability: nameOf(defender, defKey) }));
  }
  if (atkKey === "tinted-lens" && finite && eff < 0) {
    eff += 1;
    notes.push(loc("Defense.TintedLens", { ability: nameOf(attacker, atkKey) }));
  }
  for (const k of new Set(changes)) {
    const by = ["ring-target", "iron-ball"].includes(k) ? escapeHTML(getHeldItem(defender)?.name ?? k) : nameOf(attacker, k);
    notes.push(loc("Defense.IgnoreImmunity", { ability: by }));
  }

  const infiltrate = !!tctx.forceField && (atkKey === "infiltrator"
    || (atkKey === "unseen-fist" && t.physical && !item.system?.attributes?.physicalRanged));
  if (eff !== tctx.effectiveness || infiltrate) {
    const r = tctx.recalc(eff, { ignoreForceField: infiltrate });
    tctx.effectiveness = eff;
    tctx.damage = r.dmg;
    if (infiltrate) notes.push(loc("Defense.Infiltrator", { ability: nameOf(attacker, atkKey) }));
  }
  t.effectiveness = tctx.effectiveness;

  if (tctx.effectiveness === Number.NEGATIVE_INFINITY) return;

  const immune = defKey && IMMUNE[defKey];
  if (immune && immune.test(t)) {
    if (ignoresImmunity && !immune.ally) {
      notes.push(loc("Defense.IgnoredAbility", { ability: bypassName, target: nameOf(defender, defKey) }));
    } else {
      tctx.damage = 0;
      notes.push(loc("Defense.Immune", { ability: nameOf(defender, defKey) }));
      if (immune.heal) {
        tctx.heal.push({
          actorId: defender.id,
          tokenUuid: tctx.defenderToken?.document?.uuid,
          amount: immune.heal,
          label: loc("Defense.HealButton", { name: tctx.defenderToken?.name ?? defender.name, n: immune.heal })
        });
      }
      return;
    }
  }

  let delta = 0;
  if (atkKey === "neuroforce" && tctx.effectiveness > 0 && tctx.damage > 0) {
    delta += 1;
    notes.push(loc("Defense.Flat", { ability: nameOf(attacker, atkKey), n: "+1" }));
  }
  const flat = defKey && FLAT[defKey] ? FLAT[defKey](t) : 0;
  if (flat) {
    delta += flat;
    notes.push(loc("Defense.Flat", { ability: nameOf(defender, defKey), n: flat > 0 ? `+${flat}` : `${flat}` }));
  }
  if (delta && tctx.damage > 0) {
    const min = delta < 0 ? Number(game.settings.get("pokerole-field", "minDamageAfterReduction")) || 0 : 0;
    tctx.damage = Math.max(tctx.damage + delta, Math.min(min, tctx.damage));
  }

  if (!defKey || tctx.damage <= 0) return;

  if (defKey === "disguise" && !usedOnce(defender, "disguise")) {
    if (attackerBypass) {
      notes.push(loc("Defense.IgnoredAbility", { ability: nameOf(attacker, atkKey), target: nameOf(defender, defKey) }));
    } else {
      tctx.damage = 0;
      markOnce(defender, "disguise");
      notes.push(loc("Defense.Disguise", { ability: nameOf(defender, defKey) }));
      return;
    }
  }
  if (defKey === "sturdy" && !usedOnce(defender, "sturdy")) {
    const hp = defender.system?.hp?.value ?? 0;
    if (hp > 0 && tctx.damage >= hp) {
      tctx.damage = hp - 1;
      markOnce(defender, "sturdy");
      notes.push(loc("Defense.Sturdy", { ability: nameOf(defender, defKey) }));
    }
  }
  if (defKey === "ice-face" && tctx.category === "physical") {
    notes.push(loc("Defense.IceFace", { ability: nameOf(defender, defKey) }));
  }
}

export const DEFENSE_KEYS = [
  ...Object.keys(IMMUNE), ...Object.keys(FLAT), "tera-shell", "disguise", "sturdy",
  "tinted-lens", "scrappy", "mind-s-eye", "corrosion", "mold-breaker", "teravolt", "turboblaze",
  "infiltrator", "unseen-fist", "neuroforce", "battle-armor", "shell-armor"
];

export function registerDefense() {
  Hooks.on("pokeroleField.damageTarget", onDamageTarget);
}

export const _internal = { onDamageTarget, typeScores };
