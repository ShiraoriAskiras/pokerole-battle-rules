import { MODULE_ID } from "./util.mjs";

const FLAG = "state";

const delKey = (path, key) => {
  const F = foundry.data.operators?.ForcedDeletion;
  return F ? { [`${path}.${key}`]: new F() } : { [`${path}.-=${key}`]: null };
};
export const actorKey = (actor) => String(actor?.uuid ?? "").replace(/\./g, "_");

export const isPrimaryGM = () => game.user.isGM && (game.users.activeGM?.id ?? game.user.id) === game.user.id;

function activeCombat(combatId) {
  return combatId ? game.combats.get(combatId) : game.combat;
}

export function getState(actor, combat = game.combat) {
  if (!combat || !actor) return {};
  return combat.getFlag(MODULE_ID, FLAG)?.[actorKey(actor)] ?? {};
}

export const usedOnce = (actor, key) => !!getState(actor).once?.[key];

const OPS = {
  once(entry, { key }) {
    entry.once = { ...(entry.once ?? {}), [key]: true };
  },
  clearOnce(entry, { key }) {
    if (!entry.once?.[key]) return;
    entry.once = { ...entry.once };
    delete entry.once[key];
  },
  setStat(entry, { src, name, by, foreign, mods, origin }) {
    entry.stat = { ...(entry.stat ?? {}) };
    entry.stat[src] = { name, by: by ?? null, foreign: !!foreign, mods, origin: origin ?? "ability" };
  },
  addStat(entry, { src, name, by, foreign, attr, value, max, origin }) {
    entry.stat = { ...(entry.stat ?? {}) };
    const cur = entry.stat[src] ?? { name, by: by ?? null, foreign: !!foreign, mods: {}, origin: origin ?? "ability" };
    const now = (cur.mods[attr] ?? 0) + value;
    const capped = max ? Math.sign(now) * Math.min(Math.abs(now), max) : now;
    entry.stat[src] = { ...cur, name, mods: { ...cur.mods, [attr]: capped } };
  },
  removeStat(entry, { src }) {
    if (!entry.stat?.[src]) return;
    entry.stat = { ...entry.stat };
    delete entry.stat[src];
  },
  setDice(entry, { src, name, type, value, mode }) {
    entry.dice = { ...(entry.dice ?? {}), [src]: { name, type, value, mode } };
  },
  setLock(entry, { src, moveId, moveName }) {
    entry.lock = { ...(entry.lock ?? {}), [src]: { moveId, moveName } };
  },
  count(entry, { src, value }) {
    entry.count = { ...(entry.count ?? {}), [src]: (entry.count?.[src] ?? 0) + (value ?? 1) };
  },
  removeDice(entry, { src }) {
    if (!entry.dice?.[src]) return;
    entry.dice = { ...entry.dice };
    delete entry.dice[src];
  }
};

let queue = Promise.resolve();
function writeOps(data) {
  const run = queue.then(() => writeOpsNow(data));
  queue = run.catch(() => {});
  return run;
}

async function writeOpsNow({ combatId, ops }) {
  const combat = activeCombat(combatId);
  if (!combat || !Array.isArray(ops)) return false;
  const all = foundry.utils.deepClone(combat.getFlag(MODULE_ID, FLAG) ?? {});
  for (const o of ops) {
    const fn = OPS[o.op];
    if (!fn) continue;
    const k = String(o.actorUuid).replace(/\./g, "_");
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
    ui.notifications.warn(game.i18n.localize("PRA.Trigger.NoGM"));
    return false;
  }
  try { return await gm.query(`${MODULE_ID}.state`, data); }
  catch (err) { console.warn(`${MODULE_ID} | state query`, err); return false; }
}

const GM_ACTIONS = {
  async ailment({ actorUuid, ailment, options }) {
    const actor = await fromUuid(actorUuid);
    const target = actor?.actor ?? actor;
    if (!target) return { ok: false };
    if (target.hasAilment?.(ailment)) return { ok: false, already: true };
    try {
      await target.applyAilment(ailment, options);
      return { ok: true };
    } catch (err) {
      return { ok: false, message: err.message };
    }
  },
  async removeAilments({ actorUuid, types }) {
    const actor = await fromUuid(actorUuid);
    const target = actor?.actor ?? actor;
    if (!target) return { ok: false };
    for (const t of types ?? []) if (target.hasAilment?.(t)) await target.removeAilment(t);
    return { ok: true };
  },
  async restore({ actorUuid, heal = 0, setHp = null, removeAilments = [], blockDay = null }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    if (!actor) return { ok: false };
    for (const t of removeAilments) if (actor.hasAilment?.(t)) await actor.removeAilment(t);
    const { value, max } = actor.system.hp;
    let next = setHp !== null ? Math.min(setHp, max) : Math.min(value + heal, max);
    next = Math.max(next, 0);
    const update = {};
    if (next !== value) update["system.hp.value"] = next;
    if (blockDay !== null) update[`flags.${MODULE_ID}.healBlockedDay`] = blockDay;
    if (Object.keys(update).length) await actor.update(update);
    return { ok: true, healed: next - value };
  },
  async clearHealBlock({ actorUuid }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    if (actor) await actor.unsetFlag(MODULE_ID, "healBlockedDay");
    return { ok: !!actor };
  },
  async consumeItem({ actorUuid, itemId }) {
    const doc = await fromUuid(actorUuid);
    const actor = doc?.actor ?? doc;
    const item = actor?.items.get(itemId);
    if (!item) return { ok: false };
    const qty = Number(item.system?.quantity ?? 1);
    if (qty > 1) await item.update({ "system.quantity": qty - 1 });
    else await item.delete();
    Hooks.callAll(`${MODULE_ID}.itemConsumed`, { actor, itemName: item.name, remaining: qty > 1 });
    return { ok: true, remaining: qty > 1 };
  },
  async field({ fn, args }) {
    const api = game.modules.get("pokerole-field")?.api;
    if (!api?.[fn]) return { ok: false };
    const [id, opts = {}] = args;
    if (opts.sceneId) opts.scene = game.scenes.get(opts.sceneId);
    delete opts.sceneId;
    const result = await api[fn](id, opts);
    return { ok: !!result?.ok, blocked: !!result?.blocked, nightBlocked: !!result?.nightBlocked, indoorBlocked: !!result?.indoorBlocked };
  }
};

export function registerGmAction(name, fn) {
  GM_ACTIONS[name] = fn;
}

export async function gmAction(name, data) {
  if (game.user.isGM) return GM_ACTIONS[name]?.(data);
  const gm = game.users.activeGM;
  if (!gm) {
    ui.notifications.warn(game.i18n.localize("PRA.Trigger.NoGM"));
    return { ok: false };
  }
  try { return await gm.query(`${MODULE_ID}.action`, { name, data }); }
  catch (err) { console.warn(`${MODULE_ID} | action query`, err); return { ok: false }; }
}

export function registerState() {
  CONFIG.queries ??= {};
  CONFIG.queries[`${MODULE_ID}.state`] = (data) => writeOps(data);
  CONFIG.queries[`${MODULE_ID}.action`] = ({ name, data }) => GM_ACTIONS[name]?.(data);
  CONFIG.queries[`${MODULE_ID}.markOnce`] = ({ combatId, id, key }) =>
    writeOps({ combatId, ops: [{ actorUuid: id.replace(/_/g, "."), op: "once", key }] });
}

export const _internal = { OPS };
