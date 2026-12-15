import { MODULE_ID, setting, loc, sameActor, escapeHTML } from "./util.mjs";
import { buildRollContext, computeRollEntries } from "./rolls.mjs";

export const RollState = { current: null };

function resolveFromCard(Cls, button) {
  const card = button?.closest?.(".chat-card");
  if (!card) return {};
  const messageId = card.closest(".message")?.dataset?.messageId;
  const message = messageId ? game.messages.get(messageId) : null;
  let actor = null;
  if (card.dataset.tokenId) actor = fromUuidSync(card.dataset.tokenId)?.actor ?? null;
  else if (card.dataset.actorId) actor = game.actors.get(card.dataset.actorId) ?? null;
  if (!actor) return {};
  const stored = message?.getFlag?.("pokerole", "itemData");
  let move = null;
  try {
    move = stored ? new Cls(stored, { parent: actor }) : actor.items.get(card.dataset.itemId);
  } catch (err) {
    move = actor.items.get(card.dataset.itemId);
  }
  return { actor, move };
}

export function patchChatCardAction() {
  const Cls = CONFIG.Item.documentClass;
  const original = Cls?._onChatCardAction;
  if (typeof original !== "function" || original.__praPatched) return;

  const patched = async function (event) {
    const button = event?.currentTarget;
    const action = button?.dataset?.action;
    if (!["accuracy", "damage"].includes(action) || !setting("enableRollMods")) {
      return original.call(this, event);
    }

    const state = { action, noDialog: action === "accuracy" && !!event.shiftKey, handled: false };
    try {
      const { actor, move } = resolveFromCard(this, button);
      if (actor && move?.type === "move") {
        state.actor = actor;
        state.move = move;
        state.ctx = buildRollContext(actor, move);
      }
    } catch (err) {
      console.error(`${MODULE_ID} | Kontext konnte nicht ermittelt werden`, err);
    }

    RollState.current = state;
    try {
      return await original.call(this, event);
    } finally {
      if (RollState.current === state) RollState.current = null;
    }
  };
  patched.__praPatched = true;
  Cls._onChatCardAction = patched;
}

export function patchAccuracyPool() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto.getAccuracyPoolForMove;
  if (typeof original !== "function" || original.__praPatched) return;
  const patched = function (move) {
    const pool = original.call(this, move);
    const state = RollState.current;
    if (pool === undefined || !state?.noDialog || !state.ctx) return pool;
    if (!sameActor(state.actor, this) || state.move?.id !== move?.id) return pool;
    const bonus = computeRollEntries(state.ctx, "accuracy")
      .filter(x => x.kind === "accDice" && !x.optional)
      .reduce((sum, x) => sum + x.value, 0);
    return pool + bonus;
  };
  patched.__praPatched = true;
  proto.getAccuracyPoolForMove = patched;
}

const signed = (v) => (v > 0 ? `+${v}` : `${v}`);

function entryText(entry) {
  switch (entry.kind) {
    case "accDice": return loc("Entry.accDice", { value: signed(entry.value) });
    case "accConst": return loc("Entry.accConst", { value: signed(entry.value) });
    case "dmgDice": return loc("Entry.dmgDice", { value: signed(entry.value) });
    case "dmgConst": return loc("Entry.dmgConst", { value: signed(entry.value) });
    case "critDice": return loc("Entry.critDice", { value: signed(entry.value) });
    case "painIgnore": return loc("Entry.painIgnore");
    case "stab": return loc("Entry.stab");
    default: return "";
  }
}

function sourceHTML(entry, ownName) {
  let html = `<b>${escapeHTML(entry.source)}</b>`;
  if (entry.actorName && entry.actorName !== ownName) html += ` <span class="pra-from">(${escapeHTML(entry.actorName)})</span>`;
  return html;
}

export function onRenderDialog(app, html) {
  const state = RollState.current;
  if (!state || state.handled || !state.ctx) return;
  const root = html instanceof HTMLElement ? html : (html?.[0] ?? app?.element);
  const form = root?.matches?.("form") ? root : root?.querySelector?.("form");
  if (!form) return;
  const isAccuracy = !!form.querySelector('[name="requiredSuccesses"]');
  const isDamage = !!form.querySelector('[name="stab"]');
  if ((state.action === "accuracy" && !isAccuracy) || (state.action === "damage" && !isDamage)) return;
  state.handled = true;

  const entries = computeRollEntries(state.ctx, state.action)
    .filter(x => x.kind !== "hint" || setting("showHints"))
    .filter(x => !(state.typeHandled && x.kind === "hint" && x.textKey?.startsWith("Convert.")));
  state.lockEntries = entries.filter(x => x.kind === "lock");
  const shown = entries.filter(x => x.kind !== "lock");
  state.entries = shown;
  if (!shown.length) return;

  const pool = form.querySelector('[name="poolBonus"]');
  const constant = form.querySelector('[name="constantBonus"]');
  const pain = form.querySelector('[name="painPenalty"]');
  const stab = form.querySelector('[name="stab"]');
  const num = (el) => Number(el?.value) || 0;
  const ownName = state.actor?.name;

  const apply = (entry, on) => {
    const sign = on ? 1 : -1;
    switch (entry.kind) {
      case "accDice": case "dmgDice":
        if (pool) pool.value = num(pool) + sign * entry.value; break;
      case "accConst": case "dmgConst":
        if (constant) constant.value = num(constant) + sign * entry.value; break;
      case "painIgnore":
        if (!pain) break;
        if (on) { entry._prev = pain.value; pain.value = "none"; }
        else if (entry._prev !== undefined) pain.value = entry._prev;
        break;
      case "stab":
        if (!stab) break;
        if (on) { entry._prev = stab.checked; stab.checked = true; }
        else if (entry._prev !== undefined) stab.checked = entry._prev;
        break;
    }
  };

  const block = document.createElement("fieldset");
  block.className = "pra-roll-block";
  block.innerHTML = `<legend><i class="fa-solid fa-bolt"></i> ${loc("Dialog.Legend")}</legend>`;

  shown.forEach((entry, i) => {
    if (entry.kind === "hint") {
      const p = document.createElement("p");
      p.className = "pra-hint";
      p.innerHTML = `<i class="fa-solid fa-circle-info"></i> ${sourceHTML(entry, ownName)}: ${loc(entry.textKey, entry.data)}`;
      block.append(p);
      return;
    }
    entry.checked = !entry.optional;
    const row = document.createElement("label");
    row.className = "pra-entry";
    const note = entry.noteKey ? ` <span class="pra-note">${loc(entry.noteKey, entry.noteData)}</span>` : "";
    row.innerHTML = `<input type="checkbox" data-pra-entry="${i}" ${entry.checked ? "checked" : ""}>
      <span>${sourceHTML(entry, ownName)}: ${entryText(entry)}${note}</span>`;
    row.querySelector("input").addEventListener("change", (ev) => {
      entry.checked = ev.currentTarget.checked;
      apply(entry, entry.checked);
    });
    block.append(row);
  });

  const anchor = pool?.closest(".form-group");
  if (anchor) anchor.before(block); else form.append(block);
  for (const entry of shown) if (entry.checked && entry.kind !== "hint") apply(entry, true);

  const critEntries = shown.filter(x => x.kind === "critDice");
  if (critEntries.length && pool) {
    root.addEventListener("click", (ev) => {
      if (!ev.target.closest?.('[data-action="crit"], [data-button="crit"]')) return;
      const bonus = critEntries.filter(x => x.checked).reduce((s, x) => s + x.value, 0);
      if (bonus) pool.value = num(pool) + bonus;
    }, true);
  }

  try { app.setPosition({ height: "auto" }); } catch (err) {  }
}
