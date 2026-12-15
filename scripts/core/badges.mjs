import { MODULE_ID } from "./bridge.mjs";
import { shieldsOf } from "../shields/state.mjs";
import { shieldPenalty, describe } from "../shields/main.mjs";
import { getState } from "../abilities/state.mjs";
import { healedThisRound, ROUND_LIMIT } from "../abilities/potions.mjs";
import { getLethal } from "../lethal/main.mjs";

const S = (k) => { try { return game.settings.get(MODULE_ID, k); } catch { return false; } };
const L = (k, d) => (d ? game.i18n.format(`PBR.Badge.${k}`, d) : game.i18n.localize(`PBR.Badge.${k}`));
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const today = () => Math.floor((game.time?.worldTime ?? 0) / 86400);

function badge(key, icon, color, tooltip, text = "") {
  return { cls: `pkc-badge pbr-${key}`, icon, color, tooltip, action: null, text: String(text) };
}

function onBadges({ actor, combat, badges }) {
  if (!actor || actor.type !== "pokemon" || !combat?.started) return;

  if (S("shields_enabled")) {
    const live = shieldsOf(actor);
    const penalty = shieldPenalty(actor, combat);
    if (live.length) {
      badges.push(badge("shield", "fa-solid fa-shield-halved", "#b48cff",
        live.map(s => `<b>${esc(s.name)}</b>${s.byName && s.by !== actor.uuid ? ` – ${esc(s.byName)}` : ""}<br>${esc(describe(s))}`).join("<hr>")));
    } else if (penalty === null) {
      badges.push(badge("shield-used", "fa-solid fa-shield-halved", "#6b5a8a", L("ShieldUsed")));
    } else if (penalty > 0) {
      badges.push(badge("shield-streak", "fa-solid fa-shield-halved", "#8a6fc4", L("ShieldStreak", { n: penalty })));
    }
  }

  if (S("enableItems")) {
    const lock = Object.values(getState(actor, combat).lock ?? {})[0];
    if (lock) badges.push(badge("choice", "fa-solid fa-lock", "#e0a030", L("Choice", { move: esc(lock.moveName) })));
  }

  if (S("enablePotions")) {
    if (S("potionRoundLimit") && healedThisRound(actor) >= ROUND_LIMIT) {
      badges.push(badge("heal-limit", "fa-solid fa-kit-medical", "#888888", L("HealLimit", { n: ROUND_LIMIT })));
    }
    const day = actor.getFlag?.(MODULE_ID, "healBlockedDay");
    if (Number.isFinite(day) && day >= today()) badges.push(badge("heal-block", "fa-solid fa-ban", "#c0392b", L("HealBlock")));
  }

  if (S("lethal_active")) {
    const n = getLethal(actor);
    if (n > 0) badges.push(badge("lethal", "fa-solid fa-skull", n >= (actor.system?.hp?.max ?? 99) ? "#e74c3c" : "#a04030", L("Lethal", { n }), n));
  }
}

export function registerBadges() {
  Hooks.on("pokeroleCombatFlow.badges", onBadges);
}
