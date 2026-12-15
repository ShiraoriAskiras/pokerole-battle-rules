import { MODULE_ID, setting, loc, slugify, escapeHTML, getActiveAbilityItem, typeLabel } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { fieldApi, sceneOfActor, getFieldFor, effectiveWeather, isSunny, isRainy, isSnowy } from "./field.mjs";
import { heldKey, getHeldItem } from "./items.mjs";
import { changeState, isPrimaryGM, gmAction } from "./state.mjs";
import { button, mode, modsText } from "./chat.mjs";

const keyOf = (actor) => abilityKey(getActiveAbilityItem(actor));

const MOVE_ALIASES = {
  "synthese": "synthesis", "morgengrauen": "morning-sun", "mondschein": "moonlight",
  "sandsammler": "shore-up", "bluetenheilung": "floral-healing", "blutenheilung": "floral-healing",
  "solarstrahl": "solar-beam", "solarklinge": "solar-blade", "donner": "thunder", "orkan": "hurricane",
  "meteorologe": "weather-ball", "feldimpuls": "terrain-pulse", "flaechenmacht": "expanding-force",
  "flachenmacht": "expanding-force", "grasrutsche": "grassy-glide", "nebelexplosion": "misty-explosion",
  "psychoschneide": "psyblade", "lawine": "avalanche", "wachstum": "growth", "auroraschleier": "aurora-veil",
  "stahlwalze": "steel-roller", "hydrodampf": "hydro-steam", "stromstrahl": "electro-shot",
  "kraftwerk": "rising-voltage", "zielschuss": "lock-on", "willensleser": "mind-reader"
};

export function moveKey(move) {
  if (!move) return null;
  const forced = move.flags?.[MODULE_ID]?.key;
  if (forced) return forced;
  const slug = slugify(move.flags?.babele?.originalName ?? move.name);
  return MOVE_ALIASES[slug] ?? slug;
}

const WEATHER_BALL = {
  sunny: "fire", desolate: "fire", rain: "water", typhoon: "water",
  hail: "ice", snow: "ice", sandstorm: "rock", strongWinds: "flying"
};
const TERRAIN_TYPE = { electric: "electric", grassy: "grass", misty: "fairy", psychic: "psychic" };

const weatherName = (id) => game.i18n.localize(`PKF.Weather.${id}.Name`);
const terrainName = (id) => game.i18n.localize(`PKF.Terrain.${id}.Name`);
const typeName = (t) => typeLabel(t);

export function fieldContext(actor, key = keyOf(actor)) {
  const f = getFieldFor(actor);
  const api = fieldApi();
  let night = false;
  try { night = !!(api?.isNight && f.scene && api.isNight(f.scene)); } catch {  }
  return { weather: effectiveWeather(actor, key), terrain: f.terrain, night, scene: f.scene };
}

const acc = (value, src, extra = {}) => ({ kind: "accConst", value, source: src, ...extra });
const dmg = (value, src, extra = {}) => ({ kind: "dmgDice", value, source: src, ...extra });
const hint = (phase, textKey, src, data = {}) => ({ kind: "hint", phase, textKey, source: src, data });

const MOVE_RULES = {
  "thunder": (c) => lowAccWeather(c, { rain: 2, sun: -2 }),
  "hurricane": (c) => lowAccWeather(c, { rain: 2, sun: -2 }),
  "blizzard": (c) => {
    if (isSunny(c.weather)) return [acc(-2, weatherName(c.weather), { noteKey: "Moves.LowAcc4" })];
    if (isSnowy(c.weather)) return [acc(2, weatherName(c.weather), { noteKey: "Moves.NoLowAcc" }),
      hint("accuracy", "Moves.NeverMiss", weatherName(c.weather))];
    return [];
  },

  "weather-ball": (c) => {
    const to = WEATHER_BALL[c.weather];
    return to ? [dmg(2, weatherName(c.weather)), hint("damage", "Moves.TypeTo", weatherName(c.weather), { type: typeName(to) })] : [];
  },
  "hydro-steam": (c) => isSunny(c.weather) ? [dmg(2, weatherName(c.weather)), hint("damage", "Moves.HydroSteam", weatherName(c.weather))] : [],
  "avalanche": (c) => c.weather === "snow" ? [dmg(2, weatherName(c.weather))] : [],

  "terrain-pulse": (c) => {
    const to = TERRAIN_TYPE[c.terrain];
    return to ? [dmg(2, terrainName(c.terrain)), hint("damage", "Moves.TypeTo", terrainName(c.terrain), { type: typeName(to) })] : [];
  },
  "expanding-force": (c) => c.terrain === "psychic" ? [dmg(2, terrainName("psychic")), hint("accuracy", "Moves.ExtraTarget", terrainName("psychic"))] : [],
  "rising-voltage": (c) => c.terrain === "electric" ? [dmg(3, terrainName("electric"))] : [],
  "psyblade": (c) => c.terrain === "electric" ? [dmg(2, terrainName("electric"))] : [],
  "misty-explosion": (c) => c.terrain === "misty" ? [dmg(4, terrainName("misty"))] : [],
  "grassy-glide": (c) => c.terrain === "grassy" ? [hint("accuracy", "Moves.Reaction1", terrainName("grassy"))] : [],
  "steel-roller": (c) => c.terrain === "none" ? [hint("accuracy", "Moves.NeedsTerrain", "")] : [],

  "aurora-veil": (c) => isSnowy(c.weather) ? [] : [hint("accuracy", "Moves.NeedsSnow", "")],
  "growth": (c) => isSunny(c.weather) ? [hint("accuracy", "Moves.Growth", weatherName(c.weather))] : [],
  "solar-beam": (c) => chargeHint(c, "sunny"),
  "solar-blade": (c) => chargeHint(c, "sunny"),
  "electro-shot": (c) => chargeHint(c, "rain"),
  "synthesis": (c) => healHint(c),
  "morning-sun": (c) => healHint(c),
  "moonlight": (c) => healHint(c),
  "shore-up": (c) => healHint(c),
  "floral-healing": (c) => healHint(c)
};

function lowAccWeather(c, { rain, sun }) {
  if (isRainy(c.weather)) return [acc(rain, weatherName(c.weather), { noteKey: "Moves.NoLowAcc" })];
  if (isSunny(c.weather)) return [acc(sun, weatherName(c.weather), { noteKey: "Moves.LowAcc4" })];
  return [];
}

function chargeHint(c, need) {
  const m = chargeModeFor(c.actor, c.move);
  if (m === "skip") return [hint("accuracy", "Moves.NoCharge", weatherName(c.weather))];
  if (m === "double") return [hint("accuracy", "Moves.DoubleCharge", weatherName(c.weather))];
  return [];
}

function healHint(c) {
  const h = healOverride(c.actor, c.move);
  if (!h) return [];
  return [hint("accuracy", h.type === "complete" ? "Moves.HealComplete" : "Moves.HealMinor", h.source)];
}

export function moveRollEntries(ctx, phase) {
  if (!setting("enableFieldHooks")) return [];
  const key = moveKey(ctx.move);
  const rule = MOVE_RULES[key];
  if (!rule) return [];
  const fc = fieldContext(ctx.actor, ctx.key);
  const c = { ...ctx, weather: fc.weather, terrain: fc.terrain, night: fc.night };
  try {
    return rule(c)
      .filter(e => (e.phase ?? (e.kind.startsWith("acc") ? "accuracy" : "damage")) === phase)
      .map(e => ({ ...e, source: e.source || ctx.move.name, actorName: ctx.actor.name }));
  } catch (err) {
    console.error(`${MODULE_ID} | Wetter-Attacke ${key}`, err);
    return [];
  }
}

export const isWeatherMove = (move) => !!MOVE_RULES[moveKey(move)];

function onPreDamageRoll(ctx) {
  if (!setting("enableFieldHooks") || !ctx?.actor || !ctx?.item) return;
  const key = moveKey(ctx.item);
  const fc = fieldContext(ctx.actor);
  let to = null;
  if (key === "weather-ball") to = WEATHER_BALL[fc.weather] ?? null;
  if (key === "terrain-pulse") to = TERRAIN_TYPE[fc.terrain] ?? null;
  if (to && to !== ctx.moveType) {
    const from = ctx.moveType;
    for (const def of [ctx.weather, ctx.terrain]) {
      if (!def) continue;
      const before = def.damageDice?.[from] ?? 0;
      const after = def.damageDice?.[to] ?? 0;
      if (before === after) continue;
      ctx.poolBonus += after - before;
      ctx.diceSources = (ctx.diceSources ?? []).filter(s => s.icon !== def.icon);
      if (after) ctx.diceSources.push({ n: after, name: def.kind === "weather" ? weatherName(def.id) : terrainName(def.id), icon: def.icon });
    }
    if (ctx.weather) ctx.damageReduction = ctx.weather.damageReduction?.[to] ?? 0;
    ctx.moveType = to;
    ctx.notes?.push(loc("Moves.NoteType", { move: escapeHTML(ctx.item.name), type: typeName(to) }));
  }
  if (key === "hydro-steam" && isSunny(fc.weather) && ctx.damageReduction) {
    ctx.damageReduction = 0;
    ctx.notes?.push(loc("Moves.HydroSteam"));
  }
}

const SUN_HEALS = ["synthesis", "morning-sun", "moonlight"];

export function healOverride(actor, move) {
  if (!setting("enableFieldHooks")) return null;
  const key = moveKey(move);
  if (![...SUN_HEALS, "shore-up", "floral-healing"].includes(key)) return null;
  const fc = fieldContext(actor);
  const w = fc.weather;
  if (SUN_HEALS.includes(key)) {
    if (isSunny(w)) return { type: "complete", source: weatherName(w) };
    if (key === "moonlight" && fc.night) return { type: "complete", source: loc("Moves.Night") };
    const bad = key === "moonlight" ? ["rain", "typhoon", "sandstorm", "hail"] : ["rain", "typhoon", "sandstorm", "hail", "snow"];
    if (bad.includes(w)) return { type: "custom", amount: 1, source: weatherName(w) };
    return null;
  }
  if (key === "shore-up" && w === "sandstorm") return { type: "complete", source: weatherName(w) };
  if (key === "floral-healing" && fc.terrain === "grassy") return { type: "complete", source: terrainName("grassy") };
  return null;
}

function patchApplyHeal() {
  const proto = CONFIG.Item.documentClass.prototype;
  const original = proto.applyHeal;
  if (typeof original !== "function" || original.__praWeather) return;
  const patched = async function (actor, ...rest) {
    let o = null;
    try { o = this.type === "move" ? healOverride(actor, this) : null; } catch { o = null; }
    if (!o) return original.call(this, actor, ...rest);
    const heal = { ...this.system.heal, type: o.type, amount: o.amount ?? this.system.heal?.amount };
    const sys = new Proxy(this.system, { get: (t, k) => (k === "heal" ? heal : Reflect.get(t, k)) });
    const item = new Proxy(this, { get: (t, k) => (k === "system" ? sys : Reflect.get(t, k)) });
    ui.notifications.info(loc(o.type === "complete" ? "Moves.HealCompleteNote" : "Moves.HealMinorNote", { move: this.name, source: o.source }));
    return original.call(item, actor, ...rest);
  };
  patched.__praWeather = true;
  proto.applyHeal = patched;
}

export function chargeModeFor(actor, move) {
  if (!setting("enableFieldHooks")) return "normal";
  const key = moveKey(move);
  const w = fieldContext(actor).weather;
  if (key === "solar-beam" || key === "solar-blade") {
    if (isSunny(w)) return "skip";
    if (isRainy(w) || w === "sandstorm" || isSnowy(w)) return "double";
  }
  if (key === "electro-shot" && isRainy(w)) return "skip";
  return "normal";
}

function onChargeMode(data) {
  if (!data?.actor || !data?.item) return;
  const m = chargeModeFor(data.actor, data.item);
  if (m !== "normal") {
    data.mode = m;
    data.reason = weatherName(fieldContext(data.actor).weather);
  }
}

const FORECAST = { sunny: "fire", desolate: "fire", rain: "water", typhoon: "water", hail: "ice", snow: "ice" };

function combatFor(scene) {
  return game.combats?.find(c => c.started && (c.scene ? c.scene.id === scene?.id : scene?.id === canvas?.scene?.id)) ?? null;
}

function shapeType(actor, key) {
  const fc = fieldContext(actor, key);
  if (key === "forecast") return FORECAST[fc.weather] ?? null;
  if (key === "mimicry") return TERRAIN_TYPE[fc.terrain] ?? null;
  return null;
}

async function setShape(actor, key, abilityName) {
  const stored = actor.getFlag(MODULE_ID, "shapeTypes");
  const want = shapeType(actor, key);
  const s = actor.system;
  if (want) {
    const already = s.type1 === want && (!s.type2 || s.type2 === "none");
    if (already) return null;
    const orig = stored ?? { type1: s.type1, type2: s.type2 ?? "none", type3: s.type3 ?? "none", hasThirdType: !!s.hasThirdType };
    await actor.update({
      "system.type1": want, "system.type2": "none", "system.hasThirdType": false,
      [`flags.${MODULE_ID}.shapeTypes`]: orig
    });
    return loc("Shape.Changed", { name: escapeHTML(actor.token?.name ?? actor.name), ability: escapeHTML(abilityName), type: typeName(want) });
  }
  if (stored) {
    await restoreShape(actor);
    return loc("Shape.Restored", { name: escapeHTML(actor.token?.name ?? actor.name), ability: escapeHTML(abilityName) });
  }
  return null;
}

async function restoreShape(actor) {
  const stored = actor?.getFlag(MODULE_ID, "shapeTypes");
  if (!stored) return;
  await actor.update({
    "system.type1": stored.type1, "system.type2": stored.type2, "system.type3": stored.type3,
    "system.hasThirdType": stored.hasThirdType, [`flags.${MODULE_ID}.-=shapeTypes`]: null
  });
}

async function reshapeCombat(combat, { iceFace = false } = {}) {
  if (!combat || !setting("enableFieldHooks")) return;
  const lines = [];
  for (const c of combat.combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = keyOf(actor);
    const name = getActiveAbilityItem(actor)?.name ?? key;
    if (key === "forecast" || key === "mimicry") {
      try {
        const line = await setShape(actor, key, name);
        if (line) lines.push(line);
      } catch (err) { console.error(`${MODULE_ID} | ${key}`, err); }
    }
    if (iceFace && key === "ice-face") {
      lines.push(loc("Shape.IceFace", { name: escapeHTML(c.token?.name ?? actor.name), ability: escapeHTML(name) }));
    }
  }
  if (lines.length) await card("fa-solid fa-masks-theater", loc("Shape.Title"), lines);
}

async function card(icon, title, lines) {
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="${icon}"></i> <b>${title}</b></p><ul class="pra-rows pra-trigger-rows">${lines.map(l => `<li>${l}</li>`).join("")}</ul></div>`,
    speaker: { alias: loc("Field.Speaker") }
  });
}

const ROCKS = { "heat-rock": ["sunny"], "damp-rock": ["rain"], "smooth-rock": ["sandstorm"], "icy-rock": ["hail", "snow"] };
const SEEDS = { "electric-seed": ["electric", "def"], "grassy-seed": ["grassy", "def"], "misty-seed": ["misty", "spDef"], "psychic-seed": ["psychic", "spDef"] };

export const FIELD_ITEM_KEYS = [...Object.keys(ROCKS), ...Object.keys(SEEDS), "terrain-extender", "booster-energy", "utility-umbrella"];

const extendedDuration = () => Math.max(1, Number(setting("fieldItemDuration")) || 8);

export function durationFor(actor, kind, id, base) {
  if (!actor || !setting("enableItems")) return base;
  const item = heldKey(actor);
  if (kind === "weather" && ROCKS[item]?.includes(id)) return Math.max(base ?? 0, extendedDuration());
  if (kind === "terrain" && item === "terrain-extender") return Math.max(base ?? 0, extendedDuration());
  return base;
}

function onPreApplyMoveField(ctx) {
  if (!setting("enableFieldHooks") || !ctx?.actor || !["weather", "terrain"].includes(ctx.kind)) return;
  const before = ctx.duration;
  ctx.duration = durationFor(ctx.actor, ctx.kind, ctx.id, ctx.duration);
  if (ctx.duration !== before) {
    ctx.notes = ctx.notes ?? [];
    ctx.notes.push(loc("Item.Extended", { item: escapeHTML(getHeldItem(ctx.actor)?.name ?? ""), n: ctx.duration }));
    ui.notifications.info(loc("Item.Extended", { item: getHeldItem(ctx.actor)?.name ?? "", n: ctx.duration }));
  }
}

async function triggerSeeds(combatants, terrain) {
  if (!terrain || !setting("enableItems")) return;
  const lines = [];
  for (const c of combatants) {
    const actor = c.actor;
    if (!actor || actor.type !== "pokemon" || c.isDefeated) continue;
    const key = heldKey(actor);
    const seed = SEEDS[key];
    if (!seed || seed[0] !== terrain) continue;
    const item = getHeldItem(actor);
    const mods = { [seed[1]]: 1 };
    const ops = [{ actorUuid: actor.uuid, op: "setStat", src: key, name: item.name, mods, origin: "item" }];
    const who = escapeHTML(c.token?.name ?? actor.name);
    const text = loc("Item.Seed", { item: escapeHTML(item.name), name: who, changes: modsText(mods), terrain: terrainName(terrain) });
    const consume = button("consume", loc("Item.Consume", { item: escapeHTML(item.name) }),
      { actorUuid: actor.uuid, itemId: item.id }, { owner: actor.uuid, icon: "fa-solid fa-box-open" });
    if (mode() === "auto") {
      await changeState(ops);
      const r = await gmAction("consumeItem", { actorUuid: actor.uuid, itemId: item.id });
      lines.push(r?.ok ? `${text} <i>${loc("Item.Consumed")}</i>` : `${text} ${consume}`);
    } else {
      lines.push(`${text} ${button("state", loc("Trigger.Apply"), ops, { owner: actor.uuid, icon: "fa-solid fa-check" })} ${consume}`);
    }
  }
  if (lines.length) await card("fa-solid fa-seedling", loc("Item.SeedTitle"), lines);
}

async function onFieldChanged({ kind, scene, to }) {
  if (!isPrimaryGM()) return;
  const combat = combatFor(scene);
  if (!combat) return;
  if (kind === "weather") await reshapeCombat(combat, { iceFace: to === "snow" || to === "hail" });
  if (kind === "terrain") {
    await reshapeCombat(combat);
    if (to) await triggerSeeds(combat.combatants.contents, to);
  }
}

async function onCombatStart(combat) {
  if (!isPrimaryGM()) return;
  setTimeout(async () => {
    await reshapeCombat(combat);
    const scene = combat.scene ?? canvas?.scene;
    const terrain = fieldApi()?.getTerrain(scene)?.id;
    if (terrain) await triggerSeeds(combat.combatants.contents, terrain);
  }, 500);
}

async function onCreateCombatant(combatant) {
  if (!isPrimaryGM() || !combatant.parent?.started) return;
  const actor = combatant.actor;
  if (!actor || actor.type !== "pokemon") return;
  const key = keyOf(actor);
  if (key === "forecast" || key === "mimicry") {
    const line = await setShape(actor, key, getActiveAbilityItem(actor)?.name ?? key);
    if (line) await card("fa-solid fa-masks-theater", loc("Shape.Title"), [line]);
  }
  const scene = combatant.parent.scene ?? canvas?.scene;
  const terrain = fieldApi()?.getTerrain(scene)?.id;
  if (terrain) await triggerSeeds([combatant], terrain);
}

async function onDeleteCombat(combat) {
  if (!isPrimaryGM()) return;
  for (const c of combat.combatants) {
    try { await restoreShape(c.actor); } catch (err) { console.error(`${MODULE_ID} | restore types`, err); }
  }
}

export function registerWeatherMoves() {
  Hooks.on("pokeroleField.preDamageRoll", onPreDamageRoll);
  Hooks.on("pokeroleField.preApplyMoveField", onPreApplyMoveField);
  Hooks.on("pokeroleField.fieldChanged", onFieldChanged);
  Hooks.on("pokeroleCombatFlow.chargeMode", onChargeMode);
  Hooks.on("combatStart", onCombatStart);
  Hooks.on("createCombatant", onCreateCombatant);
  Hooks.on("deleteCombatant", (c) => { if (isPrimaryGM()) restoreShape(c.actor).catch(() => {}); });
  Hooks.on("deleteCombat", onDeleteCombat);
  Hooks.once("ready", patchApplyHeal);
}

export const _internal = { MOVE_RULES, healOverride, chargeModeFor, shapeType, durationFor, onPreDamageRoll };
