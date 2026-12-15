const HAS = (o) => o && typeof o === "object" && Object.keys(o).length > 0;

function flagUpdate(source, plan) {
  const flags = source?.flags ?? {};
  const out = {};
  for (const [scope, keyMap] of Object.entries(plan.flags)) {
    const old = flags[scope];
    if (!HAS(old)) continue;
    for (const [k, v] of Object.entries(old)) {
      const nk = keyMap[k] ?? k;
      if (nk === null) continue;
      if (flags[plan.target]?.[nk] !== undefined) continue;
      out[`flags.${plan.target}.${nk}`] = v;
    }
  }
  return out;
}

async function updateMany(cls, docs, plan, options, count, parent) {
  const updates = [];
  for (const d of docs) {
    const u = flagUpdate(d._source ?? d, plan);
    if (Object.keys(u).length) updates.push({ _id: d.id, ...u });
  }
  if (!updates.length) return;
  for (let i = 0; i < updates.length; i += 100) {
    await cls.updateDocuments(updates.slice(i, i + 100), { ...options, parent, render: false, diff: false });
  }
  count.n += updates.length;
}

export async function runMigration(plan) {
  const done = game.settings.get(plan.target, "migrations") ?? {};
  if (done[plan.id]) return null;
  const count = { n: 0 };
  const opts = { [plan.target]: { migration: true } };

  await updateMany(Actor.implementation, game.actors.contents, plan, opts, count);
  for (const a of game.actors) await updateMany(Item.implementation, a.items.contents, plan, opts, count, a);
  await updateMany(Item.implementation, game.items.contents, plan, opts, count);
  await updateMany(Combat.implementation, game.combats.contents, plan, opts, count);
  await updateMany(ChatMessage.implementation, game.messages.contents, plan, opts, count);

  for (const scene of game.scenes) {
    for (const t of scene.tokens) {
      if (t.actorLink || !t.actor) continue;
      const delta = t.delta?._source ?? {};
      const u = flagUpdate(delta, plan);
      if (Object.keys(u).length) { await t.actor.update(u, opts); count.n++; }
      for (const it of t.delta?.items ?? []) {
        const iu = flagUpdate(it._source ?? it, plan);
        const item = t.actor.items.get(it.id);
        if (item && Object.keys(iu).length) { await item.update(iu, opts); count.n++; }
      }
    }
  }

  let settingsMoved = 0;
  const world = game.settings.storage.get("world");
  for (const [ns, keyMap] of Object.entries(plan.settings ?? {})) {
    for (const [oldKey, newKey] of Object.entries(keyMap)) {
      const doc = world?.find?.(s => s.key === `${ns}.${oldKey}`);
      if (!doc || !game.settings.settings.has(`${plan.target}.${newKey}`)) continue;
      let value = doc.value;
      try { value = typeof value === "string" ? JSON.parse(value) : value; } catch {  }
      await game.settings.set(plan.target, newKey, value);
      settingsMoved++;
    }
  }

  await game.settings.set(plan.target, "migrations", { ...done, [plan.id]: true });
  return { documents: count.n, settings: settingsMoved };
}
