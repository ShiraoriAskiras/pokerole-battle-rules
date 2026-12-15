import { getActiveAbilityItem, sameActor } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { heldKey } from "./items.mjs";

export const FIELD_ID = "pokerole-field";

export function fieldApi() {
  const mod = game.modules.get(FIELD_ID);
  return mod?.active ? mod.api ?? null : null;
}

export function sceneOfActor(actor) {
  if (!actor) return null;
  if (actor.isToken) return actor.token?.parent ?? null;
  if (!canvas?.ready || !canvas.scene) return null;
  return canvas.scene.tokens.some(t => t.actorLink && t.actorId === actor.id) ? canvas.scene : null;
}

export function getFieldFor(actor) {
  const api = fieldApi();
  const scene = sceneOfActor(actor);
  if (!api || !scene) return { weather: "none", terrain: "none", scene };
  return {
    weather: api.getWeather(scene)?.id ?? "none",
    terrain: api.getTerrain(scene)?.id ?? "none",
    scene
  };
}

export function sideCondition(actor, flag) {
  const api = fieldApi();
  const scene = sceneOfActor(actor);
  if (!api?.activeConditions || !scene) return null;
  try {
    if (game.settings.settings.has("pokerole-field.autoAilments") && !game.settings.get("pokerole-field", "autoAilments")) return null;
    const tok = actor.token ?? actor.getActiveTokens?.()[0]?.document;
    const side = tok?.disposition ?? actor.prototypeToken?.disposition ?? null;
    return api.activeConditions(scene, { side }).find(c => c.def?.[flag])?.def ?? null;
  } catch {
    return null;
  }
}

export const UMBRELLA_WEATHER = ["sunny", "desolate", "rain", "typhoon", "hail", "snow"];

export const isSunny = (w) => w === "sunny" || w === "desolate";
export const isRainy = (w) => w === "rain" || w === "typhoon";
export const isSnowy = (w) => w === "snow" || w === "hail";

let depth = 0;
const EMPTY = Object.freeze({ inCombat: false, round: 0, self: null, allies: [], foes: [], others: [], all: [] });

export function getBattleContext(actor) {
  if (!game.ready || depth > 0) return EMPTY;
  const combat = game.combat;
  if (!combat?.combatants?.size) return EMPTY;
  depth++;
  try {
    const entries = [];
    for (const c of combat.combatants) {
      const a = c.actor;
      if (!a || a.type !== "pokemon") continue;
      const item = getActiveAbilityItem(a);
      entries.push({
        combatant: c,
        actor: a,
        disposition: c.token?.disposition ?? 0,
        defeated: !!c.isDefeated,
        key: abilityKey(item),
        abilityName: item?.name ?? ""
      });
    }
    const self = entries.find(e => sameActor(e.actor, actor));
    if (!self) return { ...EMPTY, all: entries };
    const others = entries.filter(e => e !== self);
    return {
      inCombat: true,
      round: combat.round ?? 0,
      self,
      all: entries,
      others,
      allies: others.filter(e => e.disposition === self.disposition),
      foes: others.filter(e => e.disposition !== self.disposition)
    };
  } finally {
    depth--;
  }
}

export function effectiveWeather(actor, selfKey, battle) {
  const { weather } = getFieldFor(actor);
  if (weather === "none") return "none";
  if (selfKey === "cloud-nine") return "none";
  if (heldKey(actor) === "umbrella" && UMBRELLA_WEATHER.includes(weather)) return "none";
  return weather;
}
