import { MODULE_ID } from "./bridge.mjs";

export function oldActive(oldIds) {
  return oldIds.filter(id => game.modules.get(id)?.active);
}

export async function offerDisable(oldIds, loc) {
  const active = oldActive(oldIds);
  if (!active.length) return false;
  const names = active.map(id => game.modules.get(id)?.title ?? id);
  if (!game.user.isGM) {
    ui.notifications.error(loc("Merge.PlayerWarn"), { permanent: true });
    return true;
  }
  const ok = await foundry.applications.api.DialogV2.confirm({
    window: { title: game.modules.get(MODULE_ID)?.title ?? MODULE_ID },
    content: `<p>${loc("Merge.Intro")}</p><ul>${names.map(n => `<li>${foundry.utils.escapeHTML(n)}</li>`).join("")}</ul><p>${loc("Merge.Question")}</p>`,
    rejectClose: false
  });
  if (!ok) {
    ui.notifications.error(loc("Merge.StillActive"), { permanent: true });
    return true;
  }
  const cfg = foundry.utils.deepClone(game.settings.get("core", "moduleConfiguration"));
  for (const id of active) cfg[id] = false;
  await game.settings.set("core", "moduleConfiguration", cfg);
  foundry.utils.debouncedReload();
  return true;
}
