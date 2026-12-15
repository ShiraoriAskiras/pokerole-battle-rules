import { MODULE_ID } from "../core/bridge.mjs";
export { MODULE_ID };

export const ATTR_PATHS = {
  strength: "system.attributes.strength.value",
  dexterity: "system.attributes.dexterity.value",
  vitality: "system.attributes.vitality.value",
  special: "system.attributes.special.value",
  insight: "system.attributes.insight.value",
  def: "system.derived.def.value",
  spDef: "system.derived.spDef.value",
  initiative: "system.derived.initiative.value"
};

export const DERIVED_FOLLOW = {
  strength: ["system.derived.clashPhysical.value"],
  dexterity: ["system.derived.initiative.value", "system.derived.evade.value"],
  special: ["system.derived.clashSpecial.value"]
};

export const STATUS_AILMENTS = ["burn1", "burn2", "burn3", "frozen", "paralysis", "poison", "badlyPoisoned", "sleep"];

export const setting = (key) => game.settings.get(MODULE_ID, key);
export const loc = (key, data) => data ? game.i18n.format(`PRA.${key}`, data) : game.i18n.localize(`PRA.${key}`);

export function slugify(str) {
  return String(str ?? "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function attrLabel(attr) {
  const i18n = CONFIG.POKEROLE?.i18n ?? {};
  const key = i18n.attributes?.[attr] ?? i18n.derived?.[attr];
  return key ? game.i18n.localize(key) : attr;
}

export function typeLabel(type) {
  const key = CONFIG.POKEROLE?.i18n?.types?.[type];
  return key ? game.i18n.localize(key) : type;
}

export function getHeldItemRaw(actor) {
  if (!actor?.items || actor.type !== "pokemon") return null;
  const items = actor.items.contents.filter(i => i.type === "item");
  return items.find(i => i.id === actor.system?.activeItem) ?? items[0] ?? null;
}

export function getActiveAbilityItem(actor) {
  if (!actor?.items) return null;
  const abilities = actor.items.contents
    .filter(i => i.type === "ability")
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
  return abilities.find(i => i.id === actor.system?.activeAbility) ?? abilities[0] ?? null;
}

export function isHpHalfOrLess(actor) {
  const hp = actor.system?.hp;
  if (!hp || !(hp.max > 0)) return false;
  return hp.value <= hp.max / 2;
}

export function hasStatusAilment(actor) {
  return (actor.system?.ailments ?? []).some(a => STATUS_AILMENTS.includes(a.type));
}

export function actorTypes(actor) {
  const s = actor.system ?? {};
  return [s.type1, s.type2, s.hasThirdType ? s.type3 : null].filter(t => t && t !== "none");
}

export function sameActor(a, b) {
  return !!a && !!b && (a === b || a.uuid === b.uuid);
}

export function escapeHTML(str) {
  return foundry.utils.escapeHTML ? foundry.utils.escapeHTML(String(str)) : String(str);
}
