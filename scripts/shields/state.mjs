import { MODULE_ID } from "./shields.mjs";

const FLAG = "shieldState";
export const actorKey = (actor) => String(actor?.uuid ?? actor ?? "").replace(/\./g, "_");

const delKey = (path, key) => {
  const F = foundry.data.operators?.ForcedDeletion;
  return F ? { [`${path}.${key}`]: new F() } : { [`${path}.-=${key}`]: null };
};

export const isPrimaryGM = () => game.user.isGM && (game.users.activeGM?.id ?? game.user.id) === game.user.id;

export function getEntry(actor, combat = game.combat) {
  if (!combat || !actor) return {};
  return combat.getFlag(MODULE_ID, FLAG)?.[actorKey(actor)] ?? {};
}

export function shieldsOf(actor, { includeSpent = false, combat = game.combat } = {}) {
  if (!combat?.started) return [];
  const list = Object.entries(getEntry(actor, combat).shields ?? {})
    .map(([src, s]) => ({ src, ...s }))
    .filter(s => s.round === combat.round);
  return includeSpent ? list : list.filter(s => !s.spentBy);
}

const OPS = {
  use(entry, { round }) {
    const u = entry.uses ?? {};
    if (u.last === round) return;
    entry.uses = { last: round, streak: u.last === round - 1 ? (u.streak ?? 0) + 1 : 1 };
  },
  add(entry, { src, shield }) {
    entry.shields = { ...(entry.shields ?? {}), [src]: shield };
  },
  spend(entry, { src, by }) {
    if (!entry.shields?.[src]) return;
    entry.shields = { ...entry.shields, [src]: { ...entry.shields[src], spentBy: by ?? true } };
  },
  endure(entry, { src, spent }) {
    if (!entry.shields?.[src]) return;
    entry.shields = { ...entry.shields, [src]: { ...entry.shields[src], endureSpent: !!spent } };
  },
  clear(entry, { src = null } = {}) {
    if (!entry.shields) return;
    if (src) {
      entry.shields = { ...entry.shields };
      delete entry.shields[src];
    } else entry.shields = {};
  }
};

let queue = Promise.resolve();
function writeOps(data) {
  const run = queue.then(() => writeOpsNow(data));
  queue = run.catch(() => {});
  return run;
}

async function writeOpsNow({ combatId, ops }) {
  const combat = combatId ? game.combats.get(combatId) : game.combat;
  if (!combat || !Array.isArray(ops)) return false;
  const all = foundry.utils.deepClone(combat.getFlag(MODULE_ID, FLAG) ?? {});
  for (const o of ops) {
    if (o.op === "clearAll") {
      for (const k of Object.keys(all)) all[k].shields = {};
      continue;
    }
    if (o.op === "endureReset") {
      const e = all[actorKey(o.actorUuid)];
      for (const s of Object.values(e?.shields ?? {})) if (s.endure) s.endureSpent = false;
      continue;
    }
    const fn = OPS[o.op];
    if (!fn) continue;
    const k = actorKey(o.actorUuid);
    all[k] ??= {};
    fn(all[k], o);
  }
  await combat.update({ ...delKey(`flags.${MODULE_ID}`, FLAG) }, { render: false });
  await combat.setFlag(MODULE_ID, FLAG, all);
  return true;
}

export async function changeState(ops) {
  const list = (Array.isArray(ops) ? ops : [ops]).filter(Boolean);
  if (!list.length || !game.combat) return false;
  const data = { combatId: game.combat.id, ops: list };
  if (game.user.isGM) return writeOps(data);
  const gm = game.users.activeGM;
  if (!gm) {
    ui.notifications.warn(game.i18n.localize("PSH.NoGM"));
    return false;
  }
  try { return await gm.query(`${MODULE_ID}.shieldState`, data); }
  catch (err) { console.warn(`${MODULE_ID} | state query`, err); return false; }
}

const GM_ACTIONS = {
  async stat({ actorUuid, stat, value }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    if (!actor) return { ok: false };
    await actor.applyStatChange(stat, value);
    return { ok: true };
  },
  async ailment({ actorUuid, ailment }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    if (!actor) return { ok: false };
    if (actor.hasAilment?.(ailment)) return { ok: false, already: true };
    const s = actor.system ?? {};
    const table = CONFIG.POKEROLE?.typeMatchups ?? {};
    const types = [s.type1, s.type2, s.hasThirdType ? s.type3 : null].filter(t => t && t !== "none");
    if (types.some(t => table[t]?.ailmentImmunities?.includes(ailment))) return { ok: false, immune: true };
    try {
      await actor.applyAilment(ailment);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  }
};

export async function gmAction(name, data) {
  if (game.user.isGM) return GM_ACTIONS[name]?.(data);
  const gm = game.users.activeGM;
  if (!gm) {
    ui.notifications.warn(game.i18n.localize("PSH.NoGM"));
    return { ok: false };
  }
  try { return await gm.query(`${MODULE_ID}.shieldAction`, { name, data }); }
  catch (err) { console.warn(`${MODULE_ID} | action query`, err); return { ok: false }; }
}

export function registerState() {
  CONFIG.queries ??= {};
  CONFIG.queries[`${MODULE_ID}.shieldState`] = (data) => writeOps(data);
  CONFIG.queries[`${MODULE_ID}.shieldAction`] = ({ name, data }) => GM_ACTIONS[name]?.(data);
}

export const _internal = { OPS, writeOpsNow };
