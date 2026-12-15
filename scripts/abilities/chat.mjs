import { setting, loc, getActiveAbilityItem, escapeHTML, attrLabel } from "./util.mjs";
import { abilityKey } from "./registry.mjs";
import { changeState } from "./state.mjs";

export const keyOf = (actor) => abilityKey(getActiveAbilityItem(actor));
export const abilityName = (actor) => escapeHTML(getActiveAbilityItem(actor)?.name ?? "");
export const tokenName = (token, actor) => escapeHTML(token?.name ?? actor?.name ?? "");
export const mode = () => setting("triggerMode");
export const json = (obj) => escapeHTML(JSON.stringify(obj));
export const ailmentLabel = (a) => {
  const k = CONFIG.POKEROLE?.i18n?.ailments?.[a];
  return k ? game.i18n.localize(k) : a;
};
export const signed = (v) => (v > 0 ? `+${v}` : `${v}`);
export const modsText = (mods) => Object.entries(mods).map(([a, v]) => `${attrLabel(a)} ${signed(v)}`).join(", ");

export function button(action, label, data, { owner, icon = "fa-solid fa-bolt" } = {}) {
  return `<button type="button" class="pra-trigger" data-pra-trigger="${action}" data-owner="${owner ?? ""}" data-payload="${json(data)}"><i class="${icon}"></i> ${label}</button>`;
}

export const ABILITY_DAMAGE_IMMUNE = ["magic-guard", "wonder-guard"];

export function damageButton(actor, token, n, label) {
  if (actor?.type === "pokemon" && ABILITY_DAMAGE_IMMUNE.includes(keyOf(actor))) {
    return `<span class="pra-hint">${loc("Trigger.NoAbilityDamage", { name: tokenName(token, actor), ability: abilityName(actor) })}</span>`;
  }
  const upd = [{ actorId: actor.id, tokenUuid: token?.document?.uuid ?? token?.uuid, damage: n }];
  return `<button type="button" class="chat-action" data-action="applyDamage" data-damage-updates='${JSON.stringify(upd)}'>${label}</button>`;
}

export function statTrigger(notes, ops, text, ownerUuid) {
  if (mode() === "auto") {
    changeState(ops);
    notes.push(text);
  } else {
    notes.push(`${text} ${button("state", loc("Trigger.Apply"), ops, { owner: ownerUuid, icon: "fa-solid fa-check" })}`);
  }
}

export function notice(actor, text, description) {
  const desc = description ?? getActiveAbilityItem(actor)?.system?.description ?? "";
  const tip = escapeHTML(String(desc).replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim());
  return `<span class="pra-notice" data-tooltip="${tip}"><i class="fa-solid fa-circle-info"></i> ${text}</span>`;
}

export function chanceButton({ n, ailment, ailments, target, targetToken, source, holder }) {
  if (keyOf(target) === "wonder-skin") n -= 2;
  if (n <= 0) return `<span class="pra-hint">${loc("Trigger.WonderSkin", { name: tokenName(targetToken, target), ability: abilityName(target) })}</span>`;
  const label = ailments
    ? loc("Trigger.ChanceRandom", { n, ailments: ailments.map(ailmentLabel).join(" / "), name: tokenName(targetToken, target) })
    : loc("Trigger.Chance", { n, ailment: ailmentLabel(ailment), name: tokenName(targetToken, target) });
  return button("chance", label, {
    n, ailment, ailments, source,
    targetUuid: targetToken?.document?.uuid ?? target.uuid,
    holderUuid: holder?.uuid
  }, { owner: holder?.uuid, icon: "fa-solid fa-dice-six" });
}

