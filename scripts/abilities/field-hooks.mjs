import { MODULE_ID, setting, loc, getActiveAbilityItem, typeLabel, escapeHTML } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { fieldApi, sceneOfActor, UMBRELLA_WEATHER } from "./field.mjs";
import { heldKey, getHeldItem } from "./items.mjs";
import { buildRollContext } from "./rolls.mjs";
import { RollState } from "./dialog.mjs";
import { durationFor } from "./weather-moves.mjs";

const keyOf = (actor) => abilityKey(getActiveAbilityItem(actor));

const WEATHER_IMMUNE = {
  sandstorm: ["sand-force", "sand-rush", "sand-veil", "overcoat"],
  hail: ["ice-body", "snow-cloak", "slush-rush", "overcoat"],
  strongWinds: ["levitate"]
};
const WEATHER_IMMUNE_ALL = ["magic-guard", "wonder-guard"];

function onIsAffected(ctx) {
  if (!setting("enableFieldHooks") || !ctx?.actor || ctx.affected === false) return;
  const key = keyOf(ctx.actor);
  const item = heldKey(ctx.actor);

  if (ctx.phase === "hazard" && item === "heavy-duty-boots") {
    ctx.affected = false;
    ctx.reason = getHeldItem(ctx.actor)?.name ?? item;
    return;
  }
  const w = ctx.weather?.kind === "weather" ? ctx.weather : (ctx.def?.kind === "weather" ? ctx.def : null);
  if (w && item === "umbrella" && UMBRELLA_WEATHER.includes(w.id)
    && (ctx.phase === "endOfRound" || ctx.phase === "startOfRound")) {
    ctx.affected = false;
    ctx.reason = getHeldItem(ctx.actor)?.name ?? item;
    return;
  }
  if (!key) return;

  const weather = ctx.weather?.kind === "weather" ? ctx.weather : (ctx.def?.kind === "weather" ? ctx.def : null);
  if (weather && (ctx.phase === "endOfRound" || ctx.phase === "startOfRound")) {
    if (key === "cloud-nine"
      || WEATHER_IMMUNE_ALL.includes(key)
      || WEATHER_IMMUNE[weather.id]?.includes(key)) {
      ctx.affected = false;
      ctx.reason = getActiveAbilityItem(ctx.actor)?.name ?? key;
    }
    return;
  }

  if (ctx.phase === "hazard" && WEATHER_IMMUNE_ALL.includes(key)) {
    const h = ctx.def?.hazard;
    if (h?.damage && !h.statChange && !h.ailment) {
      ctx.affected = false;
      ctx.reason = getActiveAbilityItem(ctx.actor)?.name ?? key;
    }
  }
}

function onIsGrounded(ctx) {
  if (!setting("enableFieldHooks") || !ctx?.actor) return;
  const item = heldKey(ctx.actor);
  if (item === "iron-ball") { ctx.grounded = true; return; }
  if (item === "air-balloon" && ctx.grounded) { ctx.grounded = false; return; }
  if (!ctx.grounded) return;
  if (keyOf(ctx.actor) !== "levitate") return;
  const api = fieldApi();
  const scene = sceneOfActor(ctx.actor);
  const gravity = api && scene && api.activeConditions(scene, { battlefieldOnly: true }).some(c => c.def.groundEveryone);
  if (!gravity) ctx.grounded = false;
}

function convertedType(key, item, baseType) {
  const sys = item.system ?? {};
  if ((sys.category !== "physical" && sys.category !== "special")) return null;
  const ate = { aerilate: "flying", galvanize: "electric", pixilate: "fairy", refrigerate: "ice" };
  if (ate[key] && baseType === "normal") return ate[key];
  if (key === "normalize" && baseType !== "normal") return "normal";
  if (key === "liquid-voice" && sys.attributes?.soundBased && baseType !== "water") return "water";
  return null;
}

function retypeFieldBonuses(ctx, from, to) {
  for (const def of [ctx.weather, ctx.terrain]) {
    if (!def) continue;
    const before = def.damageDice?.[from] ?? 0;
    const after = def.damageDice?.[to] ?? 0;
    if (before === after) continue;
    ctx.poolBonus += after - before;
    ctx.diceSources = (ctx.diceSources ?? []).filter(s => s.icon !== def.icon);
    if (after) ctx.diceSources.push({ n: after, name: nameOf(def), icon: def.icon });
  }
  if (ctx.weather) ctx.damageReduction = ctx.weather.damageReduction?.[to] ?? 0;
}

function nameOf(def) {
  return fieldName(def.kind, def.id);
}

function onPreDamageRoll(ctx) {
  if (!ctx?.actor || !ctx?.item) return;
  const key = keyOf(ctx.actor);
  let typeHandled = false;

  if (setting("enableFieldHooks")) {
    if (ctx.weather && heldKey(ctx.actor) === "umbrella" && UMBRELLA_WEATHER.includes(ctx.weather.id)) {
      const dice = ctx.weather.damageDice?.[ctx.moveType] ?? 0;
      if (dice) {
        ctx.poolBonus -= dice;
        ctx.diceSources = (ctx.diceSources ?? []).filter(s => s.icon !== ctx.weather.icon);
      }
      ctx.damageReduction = 0;
      ctx.notes.push(loc("Item.UmbrellaNote", { item: escapeHTML(getHeldItem(ctx.actor)?.name ?? "") }));
    }
    const to = convertedType(key, ctx.item, ctx.baseType);
    if (to && to !== ctx.moveType) {
      const from = ctx.moveType;
      retypeFieldBonuses(ctx, from, to);
      ctx.moveType = to;
      typeHandled = true;
      const name = escapeHTML(getActiveAbilityItem(ctx.actor)?.name ?? key);
      ctx.notes.push(loc("Field.NoteConvert", { ability: name, from: typeLabel(from), to: typeLabel(to) }));
    }
  }

  if (!setting("enableRollMods")) return;
  const current = RollState.current;
  if (current && current.action === "damage" && !current.handled && current.move?.id === ctx.item.id) {
    current.typeHandled = current.typeHandled || typeHandled;
    return;
  }
  try {
    RollState.current = {
      action: "damage", actor: ctx.actor, move: ctx.item,
      ctx: buildRollContext(ctx.actor, ctx.item),
      handled: false, typeHandled, fromField: true
    };
  } catch (err) {
    console.error(`${MODULE_ID} | preDamageRoll`, err);
  }
}

const SETTERS = {
  "drought": { kind: "weather", id: "sunny", endsOnLeave: true },
  "drizzle": { kind: "weather", id: "rain", endsOnLeave: true },
  "sand-stream": { kind: "weather", id: "sandstorm", endsOnLeave: true },
  "snow-warning": { kind: "weather", id: "snow", endsOnLeave: true, snowSetting: true },
  "desolate-land": { kind: "weather", id: "desolate", endsOnLeave: true },
  "primordial-sea": { kind: "weather", id: "typhoon", endsOnLeave: true },
  "delta-stream": { kind: "weather", id: "strongWinds", endsOnLeave: true },
  "orichalcum-pulse": { kind: "weather", id: "sunny" },
  "electric-surge": { kind: "terrain", id: "electric" },
  "grassy-surge": { kind: "terrain", id: "grassy" },
  "misty-surge": { kind: "terrain", id: "misty" },
  "psychic-surge": { kind: "terrain", id: "psychic" },
  "hadron-engine": { kind: "terrain", id: "electric" }
};

export const isFieldSetter = (key) => !!SETTERS[key];

function setterFor(combatant) {
  const actor = combatant.actor;
  if (!actor || actor.type !== "pokemon" || combatant.isDefeated) return null;
  const item = getActiveAbilityItem(actor);
  const key = abilityKey(item);
  const def = SETTERS[key];
  if (!def) return null;
  const id = def.snowSetting ? setting("snowWarningWeather") : def.id;
  return { ...def, id, key, combatant, abilityName: item.name };
}

const isPrimaryGM = () => game.user.isGM && (game.users.activeGM?.id ?? game.user.id) === game.user.id;

async function applySetter(s, scene) {
  const api = fieldApi();
  if (!api || !scene) return false;
  const side = s.combatant.token?.disposition ?? null;
  let result;
  if (s.kind === "weather") {
    result = await api.setWeather(s.id, { scene });
  } else {
    const base = game.settings.get("pokerole-field", "terrainDuration") ?? 4;
    const duration = durationFor(s.combatant.actor, "terrain", s.id, base);
    result = await api.setTerrain(s.id, { scene, duration, side });
  }
  if (result?.blocked) {
    ui.notifications.warn(loc("Field.Blocked", { ability: s.abilityName }));
    return false;
  }
  if (result?.nightBlocked || result?.indoorBlocked) {
    const force = await foundry.applications.api.DialogV2.confirm({
      window: { title: s.abilityName },
      content: `<p>${loc(result.nightBlocked ? "Field.NightBlocked" : "Field.IndoorBlocked", { ability: escapeHTML(s.abilityName) })}</p>`,
      rejectClose: false
    });
    if (!force) return false;
    result = await api.setWeather(s.id, { scene, force: true });
  }
  if (result?.ok && s.kind === "weather" && s.endsOnLeave) {
    await scene.setFlag(MODULE_ID, "weatherSource", { combatantId: s.combatant.id, weather: s.id });
  }
  return !!result?.ok;
}

function fieldName(kind, id) {
  return game.i18n.localize(`PKF.${kind === "weather" ? "Weather" : "Terrain"}.${id}.Name`);
}

async function promptSetters(setters, scene) {
  const rows = setters.map(s => {
    const who = escapeHTML(s.combatant.token?.name ?? s.combatant.actor.name);
    return `<li><span><b>${who}</b> – ${escapeHTML(s.abilityName)}</span>
      <button type="button" class="pra-action" data-pra-action="setField"
        data-scene="${scene.id}" data-combat="${s.combatant.parent.id}" data-combatant="${s.combatant.id}">
        <i class="fa-solid ${s.kind === "weather" ? "fa-cloud-sun" : "fa-mountain-sun"}"></i> ${fieldName(s.kind, s.id)}
      </button></li>`;
  }).join("");
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="fa-solid fa-bolt"></i> <b>${loc("Field.PromptTitle")}</b></p>
      <ul class="pra-rows">${rows}</ul>
      ${new Set(setters.map(s => s.id)).size > 1 ? `<p class="pra-note">${loc("Field.Stalemate")}</p>
      <button type="button" class="pra-action" data-pra-action="stalemate" data-scene="${scene.id}"
        data-combat="${setters[0].combatant.parent.id}" data-combatants="${setters.map(s => s.combatant.id).join(",")}">
        <i class="fa-solid fa-dice"></i> ${loc("Field.StalemateRoll")}</button>` : ""}</div>`,
    speaker: { alias: loc("Field.Speaker") },
    whisper: game.users.filter(u => u.isGM).map(u => u.id)
  });
}

async function handleSetters(setters, combat) {
  const mode = setting("fieldAbilities");
  if (mode === "off" || !setters.length || !fieldApi()) return;
  const scene = combat.scene ?? canvas?.scene;
  if (!scene) return;

  for (const kind of ["weather", "terrain"]) {
    const list = setters.filter(s => s.kind === kind);
    if (!list.length) continue;
    const distinct = new Set(list.map(s => s.id));
    if (mode === "auto" && distinct.size === 1 && list.length === 1) await applySetter(list[0], scene);
    else await promptSetters(list, scene);
  }
}

async function onCombatStart(combat) {
  if (!isPrimaryGM()) return;
  const setters = combat.combatants.map(setterFor).filter(Boolean);
  await handleSetters(setters, combat);
  await airLockNotice(airLockHolders(combat.combatants.contents), combat.scene ?? canvas?.scene);
}

async function onCreateCombatant(combatant) {
  if (!isPrimaryGM() || !combatant.parent?.started) return;
  const s = setterFor(combatant);
  if (s) await handleSetters([s], combatant.parent);
  await airLockNotice(airLockHolders([combatant]), combatant.parent.scene ?? canvas?.scene);
}

async function endWeatherOf(combatant, combat) {
  if (!isPrimaryGM()) return;
  const api = fieldApi();
  const scene = combat?.scene ?? canvas?.scene;
  if (!api || !scene) return;
  const source = scene.getFlag(MODULE_ID, "weatherSource");
  if (!source || (combatant && source.combatantId !== combatant.id)) return;
  await scene.unsetFlag(MODULE_ID, "weatherSource");
  if (api.getWeather(scene)?.id === source.weather) await api.clearWeather({ scene });
}

async function onStalemateClick(btn) {
  if (!game.user.isGM) return ui.notifications.warn(loc("Field.GMOnly"));
  const combat = game.combats.get(btn.dataset.combat);
  const scene = game.scenes.get(btn.dataset.scene);
  const setters = String(btn.dataset.combatants ?? "").split(",")
    .map(id => combat?.combatants.get(id)).filter(Boolean).map(setterFor).filter(Boolean);
  if (!scene || setters.length < 2) return ui.notifications.warn(loc("Field.Gone"));
  btn.disabled = true;
  const results = [];
  for (const s of setters) {
    const will = Math.max(1, Number(s.combatant.actor.system?.will?.max ?? s.combatant.actor.system?.will?.value) || 1);
    const roll = await new Roll(`${will}d6cs>=4`).evaluate();
    results.push({ s, will, roll, successes: roll.total });
  }
  const best = Math.max(...results.map(r => r.successes));
  const top = results.filter(r => r.successes === best);
  const rows = results.map(r => `<li><b>${escapeHTML(r.s.combatant.token?.name ?? r.s.combatant.actor.name)}</b> – ${escapeHTML(r.s.abilityName)}:
    ${loc("Field.StalemateResult", { n: r.successes, will: r.will })}${top.length === 1 && r === top[0] ? ` <i class="fa-solid fa-crown"></i>` : ""}</li>`).join("");
  const tie = top.length > 1;
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat"><p><i class="fa-solid fa-dice"></i> <b>${loc("Field.StalemateTitle")}</b></p>
      <ul class="pra-rows">${rows}</ul>
      <p>${tie ? loc("Field.StalemateTie") : loc("Field.StalemateWinner", { name: escapeHTML(top[0].s.combatant.token?.name ?? top[0].s.combatant.actor.name), field: fieldName(top[0].s.kind, top[0].s.id) })}</p>
      ${tie ? `<button type="button" class="pra-action" data-pra-action="stalemate" data-scene="${scene.id}" data-combat="${combat.id}"
        data-combatants="${top.map(r => r.s.combatant.id).join(",")}"><i class="fa-solid fa-dice"></i> ${loc("Field.StalemateRoll")}</button>` : ""}</div>`,
    speaker: { alias: loc("Field.Speaker") },
    rolls: results.map(r => r.roll),
    whisper: game.users.filter(u => u.isGM).map(u => u.id)
  });
  if (!tie) await applySetter(top[0].s, scene);
}

async function onChatClick(ev) {
  const stalemate = ev.target.closest?.('button.pra-action[data-pra-action="stalemate"]');
  if (stalemate) {
    ev.preventDefault();
    return onStalemateClick(stalemate);
  }
  const clear = ev.target.closest?.('button.pra-action[data-pra-action="clearWeather"]');
  if (clear) {
    ev.preventDefault();
    return onClearWeatherClick(clear);
  }
  const btn = ev.target.closest?.('button.pra-action[data-pra-action="setField"]');
  if (!btn) return;
  ev.preventDefault();
  if (!game.user.isGM) return ui.notifications.warn(loc("Field.GMOnly"));
  const combat = game.combats.get(btn.dataset.combat);
  const combatant = combat?.combatants.get(btn.dataset.combatant);
  const scene = game.scenes.get(btn.dataset.scene);
  const s = combatant ? setterFor(combatant) : null;
  if (!s || !scene) return ui.notifications.warn(loc("Field.Gone"));
  btn.disabled = true;
  if (!(await applySetter(s, scene))) btn.disabled = false;
}

function airLockHolders(combatants) {
  return combatants.filter(c => {
    const actor = c.actor;
    return actor?.type === "pokemon" && !c.isDefeated && abilityKey(getActiveAbilityItem(actor)) === "air-lock";
  });
}

let lastNotice = null;

async function airLockNotice(holders, scene) {
  const api = fieldApi();
  if (!api || !scene || !holders.length || setting("fieldAbilities") === "off") return;
  const weather = api.getWeather(scene);
  if (!weather) return;
  const stamp = `${scene.id}:${weather.id}:${holders.map(c => c.id).sort().join(",")}`;
  if (lastNotice?.stamp === stamp && Date.now() - lastNotice.time < 3000) return;
  lastNotice = { stamp, time: Date.now() };
  const names = holders.map(c => {
    const item = getActiveAbilityItem(c.actor);
    return `<b>${escapeHTML(c.token?.name ?? c.actor.name)}</b> – ${escapeHTML(item?.name ?? "Air Lock")}`;
  }).join("<br>");
  await ChatMessage.implementation.create({
    content: `<div class="pra-chat">
      <p><i class="fa-solid fa-wind"></i> ${names}</p>
      <p>${loc("Field.AirLockText", { weather: fieldName("weather", weather.id) })}</p>
      <button type="button" class="pra-action" data-pra-action="clearWeather" data-scene="${scene.id}">
        <i class="fa-solid fa-ban"></i> ${loc("Field.AirLockButton")}</button>
    </div>`,
    speaker: { alias: loc("Field.Speaker") },
    whisper: game.users.filter(u => u.isGM).map(u => u.id)
  });
}

async function onWeatherChanged({ scene, to }) {
  if (!to || !isPrimaryGM()) return;
  const combat = game.combats?.find(c => c.started && (c.scene ? c.scene.id === scene?.id : scene?.id === canvas?.scene?.id));
  if (combat) await airLockNotice(airLockHolders(combat.combatants.contents), scene);
}

async function onClearWeatherClick(btn) {
  if (!game.user.isGM) return ui.notifications.warn(loc("Field.GMOnly"));
  const api = fieldApi();
  const scene = game.scenes.get(btn.dataset.scene);
  if (!api || !scene) return;
  btn.disabled = true;
  if (scene.getFlag(MODULE_ID, "weatherSource")) await scene.unsetFlag(MODULE_ID, "weatherSource");
  if (api.getWeather(scene)) await api.clearWeather({ scene });
}

export function registerFieldHooks() {
  Hooks.on("pokeroleField.isAffected", onIsAffected);
  Hooks.on("pokeroleField.isGrounded", onIsGrounded);
  Hooks.on("pokeroleField.preDamageRoll", onPreDamageRoll);
  Hooks.on("pokeroleField.weatherChanged", onWeatherChanged);
  Hooks.on("combatStart", onCombatStart);
  Hooks.on("createCombatant", onCreateCombatant);
  Hooks.on("deleteCombatant", (c) => endWeatherOf(c, c.parent));
  Hooks.on("updateCombatant", (c, changes) => { if (changes.defeated === true) endWeatherOf(c, c.parent); });
  Hooks.on("deleteCombat", (combat) => endWeatherOf(null, combat));
  document.addEventListener("click", onChatClick);
}
