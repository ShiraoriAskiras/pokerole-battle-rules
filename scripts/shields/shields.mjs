import { partModule, registerPart } from "../core/bridge.mjs";

export const MODULE_ID = "pokerole-battle-rules";

export function slugify(str) {
  return String(str ?? "")
    .toLowerCase()
    .replace(/ß/g, "ss")
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

const REG = { byId: new Map(), byName: new Map(), built: false };

export async function buildMoveRegistry() {
  const pack = game.packs.get("pokerole.moves");
  if (!pack) return;
  try {
    const docs = await pack.getDocuments();
    for (const doc of docs) {
      const key = slugify(doc.flags?.babele?.originalName ?? doc.name);
      REG.byId.set(doc.id, key);
      REG.byName.set(key, key);
      REG.byName.set(slugify(doc.name), key);
    }
    REG.built = true;
  } catch (err) {
    console.warn(`${MODULE_ID} | Attacken-Kompendium nicht lesbar`, err);
  }
}

export function moveKey(move) {
  if (!move) return null;
  const forced = move.flags?.[MODULE_ID]?.key;
  if (forced) return forced;
  if (REG.byId.has(move.id)) return REG.byId.get(move.id);
  const source = move._stats?.compendiumSource ?? move.flags?.core?.sourceId;
  if (source) {
    const id = String(source).split(".").pop();
    if (REG.byId.has(id)) return REG.byId.get(id);
  }
  const original = move.flags?.babele?.originalName;
  if (original) return REG.byName.get(slugify(original)) ?? slugify(original);
  const slug = slugify(move.name);
  return REG.byName.get(slug) ?? slug;
}

export const SHIELDS = {
  "protect": { reduce: 3, negate: "all" },
  "detect": { reduce: 3, negate: "all" },
  "max-guard": { reduce: 5, negate: "all" },
  "king-s-shield": { reduce: 3, contact: { stat: "strength", value: -2 } },
  "obstruct": { reduce: 3, contact: { stat: "def", value: -2 } },
  "silk-trap": { reduce: 3, contact: { stat: "dexterity", value: -2 } },
  "baneful-bunker": { reduce: 3, contact: { ailment: "poison" } },
  "burning-bulwark": { reduce: 3, contact: { ailment: "burn1" } },
  "spiky-shield": { reduce: 3, contact: { dice: 2 } },
  "wide-guard": { reduce: 3, negate: "all", allies: true },
  "mat-block": { reduce: 3, allies: true },
  "quick-guard": { reduce: 3, onlyReaction: true, negate: "reaction", allies: true },
  "crafty-shield": { reduce: 0, negate: "all", allies: true },
  "endure": { endure: true }
};

const NOT_A_SHIELD = ["snatch"];

const IGNORE_SHIELD = ["feint", "shadow-force", "phantom-force", "hyperspace-fury", "hyperspace-hole", "mighty-cleave",
  "moongeist-beam", "sunsteel-strike", "sonic-boom", "future-sight", "doom-desire", "hyper-drill"];
const BREAK_SHIELD = ["feint"];

const effectText = (move) => String(move?.system?.effect ?? "");
const attrs = (move) => move?.system?.attributes ?? {};

export const isShieldMove = (move) => move?.type === "move" && !!attrs(move).shieldMove && !NOT_A_SHIELD.includes(moveKey(move));

export function shieldDef(move) {
  if (!isShieldMove(move)) return null;
  const key = moveKey(move);
  if (SHIELDS[key]) return { key, ...SHIELDS[key] };
  const text = effectText(move);
  if (/endure|remain at 1 hp|bei 1 kp|1 kp übrig/i.test(text)) return { key, endure: true };
  const m = text.match(/(?:reduce|reduzier\w*|verringer\w*)\s+(?:by\s+)?(\d+)/i)
    ?? text.match(/(\d+)\s+(?:damage|schaden)/i);
  const negate = /negate|negier|annullier|aufgehoben|hebt .* auf|entfallen/i.test(text) ? "all" : null;
  return {
    key,
    reduce: m ? Number(m[1]) : (negate ? 0 : 3),
    negate,
    allies: ["All Allies", "Ally's Battlefield"].includes(move.system?.target)
  };
}

export function moveInfo(move, actor) {
  const a = attrs(move);
  const key = moveKey(move);
  const contact = move?.system?.category === "physical" && !a.physicalRanged;
  const unseenFist = contact && abilityKeyOf(actor) === "unseen-fist";
  const text = effectText(move);
  return {
    key,
    name: move?.name ?? "",
    actorUuid: actor?.uuid ?? null,
    reaction: !!(Number(a.reactionMove) || Number(a.lateReactionMove)),
    contact,
    ignores: IGNORE_SHIELD.includes(key) || unseenFist || /ignor\w*[^.]*shield move/i.test(text),
    breaks: BREAK_SHIELD.includes(key),
    unseenFist
  };
}

function abilityKeyOf(actor) {
  if (!actor || actor.type !== "pokemon") return null;
  const api = partModule("abilities")?.api;
  if (api?.activeAbilityKey) {
    try { return api.activeAbilityKey(actor); } catch {  }
  }
  const id = actor.system?.activeAbility;
  const item = id ? actor.items.get(id) : null;
  return item ? slugify(item.flags?.babele?.originalName ?? item.name) : null;
}
