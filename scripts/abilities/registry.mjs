import { MODULE_ID, slugify } from "./util.mjs";

function makeRegistry(packId) {
  return { packId, byId: new Map(), byName: new Map(), built: false };
}

const REGISTRIES = {
  ability: makeRegistry("pokerole.abilities"),
  item: makeRegistry("pokerole.items")
};

async function build(reg) {
  const pack = game.packs.get(reg.packId);
  if (!pack) {
    console.warn(`${MODULE_ID} | Kompendium ${reg.packId} nicht gefunden`);
    return;
  }
  try {
    const docs = await pack.getDocuments();
    for (const doc of docs) {
      const original = doc.flags?.babele?.originalName ?? doc.name;
      const key = slugify(original);
      reg.byId.set(doc.id, key);
      reg.byName.set(key, key);
      reg.byName.set(slugify(doc.name), key);
    }
    reg.built = true;
    console.log(`${MODULE_ID} | ${reg.byId.size} Einträge aus ${reg.packId} registriert`);
  } catch (err) {
    console.error(`${MODULE_ID} | ${reg.packId} konnte nicht gelesen werden`, err);
  }
}

export async function buildRegistry() {
  await Promise.all(Object.values(REGISTRIES).map(build));
}

export const registryReady = () => REGISTRIES.ability.built;

function keyFor(reg, item) {
  if (!item) return null;
  const forced = item.flags?.[MODULE_ID]?.key;
  if (forced) return forced;

  if (reg.byId.has(item.id)) return reg.byId.get(item.id);

  const source = item._stats?.compendiumSource ?? item.flags?.core?.sourceId;
  if (source) {
    const srcId = String(source).split(".").pop();
    if (reg.byId.has(srcId)) return reg.byId.get(srcId);
  }

  const original = item.flags?.babele?.originalName;
  if (original) return reg.byName.get(slugify(original)) ?? slugify(original);

  const slug = slugify(item.name);
  return reg.byName.get(slug) ?? slug;
}

export const abilityKey = (item) => keyFor(REGISTRIES.ability, item);
export const itemKey = (item) => keyFor(REGISTRIES.item, item);
