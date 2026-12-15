import { MODULE_ID, partApis } from "./core/bridge.mjs";
import { offerDisable, oldActive } from "./core/gate.mjs";
import { runMigration } from "./core/migrate.mjs";
import { groupSettings } from "./core/settings-groups.mjs";
import { GROUPS } from "./core/groups.mjs";

import "./abilities/main.mjs";
import "./buffs/main.mjs";
import "./lethal/main.mjs";
import "./multiaction/main.mjs";
import "./shields/main.mjs";
import { registerBadges } from "./core/badges.mjs";

const OLD = ["pokerole-abilities", "pokerole-buffs", "pokerole-shields", "pokerole-multiaction", "pokerole-lethal"];
const loc = (k) => game.i18n.localize(`PBR.${k}`);

const MIGRATION = {
  target: MODULE_ID,
  id: "battle-rules-1",
  flags: {
    "pokerole-abilities": {},
    "pokerole-buffs": {},
    "pokerole-multiaction": {},
    "pokerole-shields": { state: "shieldState" },
    "pokerole-lethal": { value: "lethal" }
  },
  settings: {
    "pokerole-abilities": Object.fromEntries(["enablePassive", "enableAuras", "enableRollMods", "showHints", "enableFieldHooks",
      "enableDefense", "enableTriggers", "enableStatus", "enableItems", "enablePotions", "potionRoundLimit", "potionMedicineRoll",
      "triggerMode", "fieldAbilities", "snowWarningWeather"].map(k => [k, k])),
    "pokerole-buffs": { enabled: "buffs_enabled", dataVersion: "buffs_dataVersion" },
    "pokerole-shields": Object.fromEntries(["enabled", "duration", "onePerRound", "penaltyGrowth", "negateEffects", "contactEffects"]
      .map(k => [k, `shields_${k}`])),
    "pokerole-multiaction": { enabled: "multi_enabled", fixedCount: "multi_fixedCount", perHit: "multi_perHit" },
    "pokerole-lethal": { active: "lethal_active", ailmentLethal: "lethal_ailmentLethal", showWhenActive: "lethal_showWhenActive" }
  }
};

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;
  registerBadges();
  game.settings.register(MODULE_ID, "migrations", { scope: "world", config: false, type: Object, default: {} });
  const apis = partApis();
  game.modules.get(MODULE_ID).api = { ...(apis.abilities ?? {}), ...apis };
});

Hooks.once("setup", () => Hooks.once("ready", () => {
  if (game.system.id !== "pokerole") return;
  try { groupSettings(MODULE_ID, GROUPS); } catch (err) { console.warn(`${MODULE_ID} | Einstellungs-Gruppen`, err); }
}));

Hooks.once("ready", async () => {
  if (game.system.id !== "pokerole") return;
  if (await offerDisable(OLD, loc)) return;
  if (!game.user.isActiveGM || oldActive(OLD).length) return;
  try {
    const r = await runMigration(MIGRATION);
    if (r && (r.documents || r.settings)) {
      ui.notifications.info(game.i18n.format("PBR.Merge.Migrated", { docs: r.documents, settings: r.settings }));
      game.modules.get(MODULE_ID).api?.refresh?.();
    }
  } catch (err) {
    console.error(`${MODULE_ID} | Datenübernahme fehlgeschlagen`, err);
    ui.notifications.error(loc("Merge.Failed"), { permanent: true });
  }
});
