import {
  MODULE_ID, registerBuffHooks, applyBuff, clearBuffs, getBuffs,
  recomputeAllTotals, buffsEnabled, CATEGORY_KEYS, STATS,
  registerProvider, getAutoBuffs, getEffectiveBuffs
} from "./buffs.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;

  game.settings.register(MODULE_ID, "buffs_enabled", {
    name: "PBUFF.Settings.Enabled.Name",
    hint: "PBUFF.Settings.Enabled.Hint",
    scope: "world", config: true, type: Boolean, default: true,
    requiresReload: true
  });
  game.settings.register(MODULE_ID, "buffs_dataVersion", {
    scope: "world", config: false, type: Number, default: 0
  });

  registerBuffHooks();

  registerPart("buffs", {
    categories: CATEGORY_KEYS,
    stats: STATS,
    apply: applyBuff,
    clear: clearBuffs,
    get: getBuffs,
    registerProvider,
    getAuto: getAutoBuffs,
    getEffective: getEffectiveBuffs,
    enabled: buffsEnabled
  }, buffsEnabled);
});

Hooks.once("ready", async () => {
  if (game.system.id !== "pokerole" || !buffsEnabled()) return;
  if (game.user.isActiveGM && game.settings.get(MODULE_ID, "buffs_dataVersion") < 1) {
    await recomputeAllTotals();
    await game.settings.set(MODULE_ID, "buffs_dataVersion", 1);
  }
});
