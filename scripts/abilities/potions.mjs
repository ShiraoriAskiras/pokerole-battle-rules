import { MODULE_ID, setting, loc, escapeHTML, STATUS_AILMENTS } from "./util.mjs";
import { itemKey } from "./registry.mjs";
import { getState, changeState, gmAction } from "./state.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const BURNS = ["burn1", "burn2", "burn3"];
const ALL_STATUS = [...STATUS_AILMENTS, "confused"];

export const HEALING = {
  "potion": { units: 2 },
  "super-potion": { units: 4 },
  "hyper-potion": { units: 14 },
  "energy-root": { units: 14 },
  "remedy": { units: 4 },
  "max-potion": { full: true, bypass: true, block: true },
  "full-restore": { full: true, cure: ALL_STATUS, bypass: true, block: true },
  "revive": { revive: "one" },
  "max-revive": { revive: "full" },
  "revival-herb": { revive: "full" },
  "antidote": { cure: ["poison", "badlyPoisoned"] },
  "awakening": { cure: ["sleep"] },
  "burn-heal": { cure: BURNS },
  "ice-heal": { cure: ["frozen"] },
  "paralyze-heal": { cure: ["paralysis"] },
  "full-heal": { cure: ALL_STATUS },
  "heal-powder": { cure: ALL_STATUS }
};

export const ROUND_LIMIT = 3;

function lethalApi() {
  const mod = partModule("lethal");
  return mod?.active ? mod.api ?? null : null;
}
const lethalOf = (actor) => lethalApi()?.get?.(actor) ?? 0;

export function planHeal(d, units, wanted = Infinity) {
  const room = Number.isFinite(d.room) ? d.room : Infinity;
  const r = Math.max(Math.min(wanted, d.regularMissing, units, room), 0);
  const l = Math.max(Math.min(d.lethal, Math.floor((units - r) / 2), wanted - r, room - r), 0);
  return { regular: r, lethal: l, heal: r + l, spend: r + 2 * l };
}
const today = () => Math.floor((game.time?.worldTime ?? 0) / 86400);
const ailmentLabel = (a) => {
  const k = CONFIG.POKEROLE?.i18n?.ailments?.[a];
  return k ? game.i18n.localize(k) : a;
};

export function bottles(item, def) {
  const qty = Math.max(Number(item.system?.quantity ?? 1), 0);
  let opened = item.getFlag?.(MODULE_ID, "opened");
  if (!Array.isArray(opened)) {
    const v = item.getFlag?.(MODULE_ID, "units");
    opened = Number.isFinite(v) ? [v] : [];
  }
  opened = opened.map(Number).filter(n => n > 0 && n < def.units).sort((a, b) => b - a).slice(0, qty);
  return { opened, full: qty - opened.length };
}

export function totalUnits(item, def) {
  const b = bottles(item, def);
  return b.opened.reduce((a, n) => a + n, 0) + b.full * def.units;
}

function bottleUnits(item, def, choice) {
  const b = bottles(item, def);
  if (choice?.startsWith?.("o")) return b.opened[Number(choice.slice(1))] ?? 0;
  return b.full > 0 ? def.units : 0;
}

function defaultBottle(item, def) {
  return bottles(item, def).opened.length ? "o0" : "new";
}

async function spendUnits(item, def, amount, choice) {
  const b = bottles(item, def);
  let qty = b.opened.length + b.full;
  const opened = [...b.opened];
  if (choice?.startsWith?.("o")) {
    const i = Number(choice.slice(1));
    opened[i] = Math.max((opened[i] ?? 0) - amount, 0);
    if (opened[i] <= 0) { opened.splice(i, 1); qty -= 1; }
  } else if (amount >= def.units) {
    qty -= 1;
  } else if (amount > 0) {
    opened.push(def.units - amount);
  }
  if (qty <= 0) {
    await item.delete();
    return { bottles: 0, opened: [] };
  }
  const F = foundry.data.operators?.ForcedDeletion;
  await item.update({
    "system.quantity": qty,
    [`flags.${MODULE_ID}.opened`]: opened.sort((a, b) => b - a),
    ...(F ? { [`flags.${MODULE_ID}.units`]: new F() } : { [`flags.${MODULE_ID}.-=units`]: null })
  });
  return { bottles: qty, opened };
}

function bottleText(item, def) {
  const b = bottles(item, def);
  return [
    ...b.opened.map(n => loc("Potion.OpenShort", { open: n, size: def.units })),
    b.full ? loc("Potion.FullShort", { n: b.full }) : null
  ].filter(Boolean).join(" · ");
}

async function useUpOne(item) {
  const qty = Number(item.system?.quantity ?? 1);
  if (qty > 1) await item.update({ "system.quantity": qty - 1 });
  else await item.delete();
  return qty - 1;
}

export const roundKey = () => `heal-r${game.combat?.round ?? 0}`;

export function inCombat(actor) {
  return !!game.combat?.started && game.combat.combatants.some(c => c.actor?.uuid === actor.uuid);
}

export function healedThisRound(actor) {
  if (!inCombat(actor)) return 0;
  return getState(actor).count?.[roundKey()] ?? 0;
}

function candidates(user) {
  const out = new Map();
  const add = (actor, token) => {
    if (!actor || !["pokemon", "trainer"].includes(actor.type)) return;
    out.set(actor.uuid, { actor, name: token?.name ?? actor.name });
  };
  for (const t of game.user.targets ?? []) add(t.actor, t);
  if (!out.size) {
    for (const t of canvas?.tokens?.placeables ?? []) if (t.actor?.isOwner && t.actor.type === "pokemon") add(t.actor, t);
    add(user);
  }
  return [...out.values()];
}

function describeTarget(actor, def) {
  const hp = actor.system.hp ?? { value: 0, max: 0 };
  const status = (actor.system.ailments ?? []).map(a => ailmentLabel(a.type)).join(", ");
  const fainted = actor.hasAilment?.("fainted") || hp.value <= 0;
  const blocked = Number.isFinite(actor.getFlag?.(MODULE_ID, "healBlockedDay")) && actor.getFlag(MODULE_ID, "healBlockedDay") >= today();
  const used = healedThisRound(actor);
  const lethal = lethalOf(actor);
  const cap = Math.max(hp.max - lethal, 0);
  return {
    hp, status, fainted, blocked, used, lethal, cap,
    regularMissing: Math.max(cap - hp.value, 0),
    room: def.bypass ? Infinity : (inCombat(actor) && setting("potionRoundLimit") ? Math.max(ROUND_LIMIT - used, 0) : Infinity)
  };
}

export async function askTarget(user, item, def) {
  const list = candidates(user);
  if (!list.length) {
    ui.notifications.warn(loc("Potion.NoTarget"));
    return null;
  }
  const options = list.map((c, i) => {
    const d = describeTarget(c.actor, def);
    const extra = [d.fainted ? loc("Potion.Fainted") : null, d.status || null, d.blocked ? loc("Potion.Blocked") : null,
      d.lethal ? loc("Potion.LethalShort", { n: d.lethal }) : null].filter(Boolean).join(" · ");
    return `<option value="${i}">${escapeHTML(c.name)} – ${d.hp.value}/${d.hp.max} ${loc("Potion.HP")}${extra ? ` (${escapeHTML(extra)})` : ""}</option>`;
  }).join("");

  let unitsLine = "";
  if (def.units) {
    const b = bottles(item, def);
    const opts = [
      ...b.opened.map((n, i) => `<option value="o${i}">${loc("Potion.BottleOpen", { open: n, size: def.units })}</option>`),
      b.full ? `<option value="new">${loc("Potion.BottleNew", { size: def.units, n: b.full })}</option>` : ""
    ].join("");
    const pick = b.opened.length && b.full || b.opened.length > 1;
    unitsLine = `${pick
      ? `<div class="form-group"><label>${loc("Potion.Bottle")}</label><select name="bottle">${opts}</select></div>`
      : `<input type="hidden" name="bottle" value="${defaultBottle(item, def)}"><p>${loc("Potion.UnitsInfo", { text: bottleText(item, def) })}</p>`}
       <div class="form-group"><label>${loc("Potion.Amount")}</label><input type="number" name="amount" value="1"></div>
       <p class="pra-note" data-pra-room></p>`;
  }
  const content = `<div class="form-group"><label>${loc("Potion.Target")}</label><select name="target">${options}</select></div>
    ${unitsLine}`;

  return foundry.applications.api.DialogV2.wait({
    window: { title: loc("Potion.Title", { item: item.name }), icon: "fa-solid fa-kit-medical" },
    content,
    render: (event, dialog) => {
      const el = dialog.element ?? event?.target?.element;
      const sel = el?.querySelector('[name="target"]');
      const amt = el?.querySelector('[name="amount"]');
      const bottle = el?.querySelector('[name="bottle"]');
      const room = el?.querySelector("[data-pra-room]");
      const pickBottle = () => {
        if (bottle?.tagName !== "SELECT") return;
        const d = describeTarget(list[Number(sel.value)].actor, def);
        const need = planHeal(d, Infinity).heal;
        const opts = [...bottle.options].map(o => ({ v: o.value, u: bottleUnits(item, def, o.value) }));
        const fit = opts.filter(o => planHeal(d, o.u).heal >= need).sort((a, b) => a.u - b.u)[0];
        bottle.value = (fit ?? opts.sort((a, b) => b.u - a.u)[0]).v;
      };
      const refresh = () => {
        if (!amt) return;
        const d = describeTarget(list[Number(sel.value)].actor, def);
        const max = planHeal(d, bottleUnits(item, def, bottle?.value)).heal;
        amt.max = String(max);
        amt.value = String(max);
        room.textContent = [
          Number.isFinite(d.room) ? loc("Potion.RoundRoom", { left: d.room, limit: ROUND_LIMIT }) : "",
          d.lethal ? loc("Potion.LethalInfo", { n: d.lethal }) : ""
        ].filter(Boolean).join(" ");
      };
      sel?.addEventListener("change", () => { pickBottle(); refresh(); });
      if (bottle?.tagName === "SELECT") bottle.addEventListener("change", refresh);
      pickBottle();
      refresh();
    },
    buttons: [
      {
        action: "use", label: loc("Potion.Use"), icon: "fa-solid fa-kit-medical", default: true,
        callback: (event, button) => ({
          target: list[Number(button.form.elements.target.value)],
          amount: Number(button.form.elements.amount?.value ?? 0),
          bottle: button.form.elements.bottle?.value ?? null
        })
      },
      { action: "cancel", label: loc("Potion.Cancel"), icon: "fa-solid fa-xmark" }
    ],
    rejectClose: false
  });
}

async function medicineRoll(user) {
  if (!setting("potionMedicineRoll") || !inCombat(user)) return { ok: true, skipped: true };
  const pool = user.system.derived?.useItem?.value;
  if (!Number.isFinite(pool)) return { ok: true, skipped: true };
  const required = (user.system.actionCount?.value ?? 0) + 1;
  const roll = await new Roll(`${Math.max(pool, 0)}d6`).evaluate();
  const results = roll.dice[0]?.results.map(r => r.result) ?? [];
  const successes = results.filter(r => r >= 4).length;
  const ok = successes >= required;
  const faces = results.map(r => `<span class="pra-die${r >= 4 ? " hit" : ""}">${r}</span>`).join("");
  await ChatMessage.implementation.create({
    speaker: ChatMessage.implementation.getSpeaker({ actor: user }),
    flavor: loc("Potion.MedicineFlavor"),
    rolls: [roll],
    content: `<div class="pra-chat"><p class="pra-dice">${faces}</p>
      <p><b>${loc("Potion.MedicineResult", { n: successes, req: required })}</b> – ${loc(ok ? "Potion.MedicineOk" : "Potion.MedicineFail")}</p></div>`
  });
  if (game.settings.get("pokerole", "combatResourceAutomation") && user.isOwner) {
    await user.update({ "system.actionCount.value": Math.min(required, user.system.actionCount?.max ?? 5) });
  }
  return { ok };
}

export async function useHealingItem(user, item) {
  const key = itemKey(item);
  const def = HEALING[key];
  if (!def) return;
  if (def.units && totalUnits(item, def) <= 0) return ui.notifications.warn(loc("Potion.Empty"));

  const choice = await askTarget(user, item, def);
  if (!choice?.target) return;
  const target = choice.target.actor;
  const name = escapeHTML(choice.target.name);
  const d = describeTarget(target, def);
  const itemName = escapeHTML(item.name);

  const lines = [];
  const op = { actorUuid: target.uuid, heal: 0, setHp: null, removeAilments: [], blockDay: null };
  let spend = 0;

  let clearLethal = false;
  let healLethal = 0;
  if (def.revive) {
    if (!d.fainted) return ui.notifications.warn(loc("Potion.NotFainted", { name: choice.target.name }));
    if (def.revive !== "full" && d.cap < 1) return ui.notifications.warn(loc("Potion.LethalNoRevive", { name: choice.target.name }));
    op.removeAilments.push("fainted");
    if (def.revive === "full") clearLethal = d.lethal > 0;
    op.setHp = def.revive === "full" ? d.hp.max : Math.max(d.hp.value, 1);
    lines.push(loc("Potion.Revived", { name, hp: op.setHp }));
  }
  if (def.units || def.full) {
    if (d.blocked && game.user.isGM) {
      const lift = await foundry.applications.api.DialogV2.confirm({
        window: { title: loc("Potion.BlockedTitle") },
        content: `<p>${loc("Potion.BlockedAsk", { name })}</p>`
      });
      if (lift) {
        await gmAction("clearHealBlock", { actorUuid: target.uuid });
        d.blocked = false;
      }
    }
    if (d.blocked) {
      if (!def.cure) return ui.notifications.warn(loc("Potion.BlockedWarn", { name: choice.target.name }));
      lines.push(loc("Potion.BlockedNote", { name }));
    } else if (def.full) {
      op.setHp = d.hp.max;
      clearLethal = d.lethal > 0;
      if (def.block) op.blockDay = today();
      lines.push(loc("Potion.Full", { name }));
    } else {
      const plan = planHeal(d, bottleUnits(item, def, choice.bottle ?? defaultBottle(item, def)), Math.max(choice.amount || 0, 0));
      if (!plan.heal) {
        return ui.notifications.warn(d.room === 0 ? loc("Potion.LimitReached", { name: choice.target.name, limit: ROUND_LIMIT })
          : loc("Potion.NothingToHeal", { name: choice.target.name }));
      }
      spend = plan.spend;
      healLethal = plan.lethal;
      op.heal = plan.heal;
      lines.push(loc("Potion.Healed", { name, n: plan.heal }));
      if (plan.lethal) lines.push(loc("Potion.LethalHealed", { n: plan.lethal, units: plan.lethal * 2 }));
      if (d.fainted) lines.push(loc("Potion.Stabilized", { name }));
    }
  }
  if (def.cure) {
    const has = def.cure.filter(t => target.hasAilment?.(t));
    if (!has.length && !def.full && !def.revive) return ui.notifications.warn(loc("Potion.NoStatus", { name: choice.target.name }));
    op.removeAilments.push(...has);
    if (has.length) lines.push(loc("Potion.Cured", { name, ailments: has.map(ailmentLabel).join(", ") }));
  }

  const med = await medicineRoll(user);
  if (!med.ok) return;

  const lApi = lethalApi();
  if (lApi && clearLethal) await lApi.set(target, 0);
  else if (lApi && healLethal) await lApi.heal(target, healLethal);

  const result = await gmAction("restore", op);
  if (!result?.ok) return ui.notifications.error(loc("Potion.Failed"));

  let left;
  if (def.units) {
    const r = await spendUnits(item, def, spend, choice.bottle ?? defaultBottle(item, def));
    left = r.bottles ? loc("Potion.LeftBottles", { text: bottleText(item, def) || "–" }) : loc("Potion.LeftNone");
  } else {
    const qty = await useUpOne(item);
    left = qty > 0 ? loc("Potion.LeftItems", { n: qty }) : loc("Potion.LeftNone");
  }

  const healed = result.healed ?? 0;
  if (healed > 0 && !def.bypass && inCombat(target)) {
    await changeState({ actorUuid: target.uuid, op: "count", src: roundKey(), value: healed });
  }

  const blockNote = def.block ? `<p class="pra-note"><i class="fa-solid fa-moon"></i> ${loc("Potion.BlockSet", { name })}</p>` : "";
  await ChatMessage.implementation.create({
    speaker: ChatMessage.implementation.getSpeaker({ actor: user }),
    content: `<div class="pra-chat"><p><i class="fa-solid fa-kit-medical"></i> <b>${loc("Potion.Used", { user: escapeHTML(user.name), item: itemName, name })}</b></p>
      <p>${lines.join("</p><p>")}</p><p class="pra-note">${left}</p>${blockNote}</div>`
  });
}

function resolveItemCard(card) {
  let actor = null;
  if (card.dataset.tokenId) actor = fromUuidSync(card.dataset.tokenId)?.actor ?? null;
  if (!actor && card.dataset.actorId) actor = game.actors.get(card.dataset.actorId) ?? null;
  const item = actor?.items.get(card.dataset.itemId) ?? null;
  return { actor, item };
}

function onRenderChatMessage(message, html) {
  if (!setting("enablePotions")) return;
  const root = html instanceof HTMLElement ? html : html?.[0];
  const card = root?.querySelector?.(".chat-card.item-card[data-item-id]");
  if (!card || card.querySelector(".pra-potion")) return;
  const { actor, item } = resolveItemCard(card);
  if (!actor || !item || item.type !== "item") return;
  const def = HEALING[itemKey(item)];
  if (!def || !(actor.isOwner || game.user.isGM)) return;
  const info = def.units ? ` <span class="pra-note">(${bottleText(item, def)})</span>` : "";
  const wrap = document.createElement("div");
  wrap.className = "pra-potion-wrap";
  wrap.innerHTML = `<button type="button" class="pra-potion"><i class="fa-solid fa-kit-medical"></i> ${loc("Potion.Apply")}</button>${info}`;
  card.append(wrap);
}

async function onClick(ev) {
  const btn = ev.target.closest?.("button.pra-potion");
  if (!btn) return;
  ev.preventDefault();
  const card = btn.closest(".chat-card");
  const { actor, item } = resolveItemCard(card);
  if (!actor || !item) return ui.notifications.warn(loc("Item.Gone"));
  if (!(actor.isOwner || game.user.isGM)) return ui.notifications.warn(loc("Trigger.NotOwner"));
  btn.disabled = true;
  try { await useHealingItem(actor, item); }
  catch (err) { console.error(`${MODULE_ID} | Trank`, err); ui.notifications.error(loc("Potion.Failed")); }
  finally { btn.disabled = false; }
}

export async function clearHealBlock(actor) {
  return gmAction("clearHealBlock", { actorUuid: actor.uuid });
}

export const POTION_KEYS = Object.keys(HEALING);

export function registerPotions() {
  Hooks.on("renderChatMessageHTML", onRenderChatMessage);
  document.addEventListener("click", onClick);
}
export const _bottleTest = { spendUnits, bottleUnits, bottleText, defaultBottle };
