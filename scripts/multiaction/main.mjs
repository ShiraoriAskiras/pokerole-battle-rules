import { multiKind, MAX_BY_KIND, PER_HIT, moveKey } from "./moves.mjs";
import { partModule, registerPart } from "../core/bridge.mjs";

const MODULE_ID = "pokerole-battle-rules";
const setting = (k) => game.settings.get(MODULE_ID, `multi_${k}`);
const loc = (k, d) => (d ? game.i18n.format(`PMA.${k}`, d) : game.i18n.localize(`PMA.${k}`));
const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));

function registerSettings() {
  game.settings.register(MODULE_ID, "multi_enabled", {
    name: "PMA.Settings.enabled.Name", hint: "PMA.Settings.enabled.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "multi_fixedCount", {
    name: "PMA.Settings.fixedCount.Name", hint: "PMA.Settings.fixedCount.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
  game.settings.register(MODULE_ID, "multi_perHit", {
    name: "PMA.Settings.perHit.Name", hint: "PMA.Settings.perHit.Hint",
    scope: "world", config: true, type: Boolean, default: true
  });
}

function resolveCard(Cls, button) {
  const card = button?.closest?.(".chat-card");
  const messageId = card?.closest(".message")?.dataset?.messageId;
  const message = messageId ? game.messages.get(messageId) : null;
  if (!card || !message) return {};
  let actor = null;
  if (card.dataset.tokenId) actor = fromUuidSync(card.dataset.tokenId)?.actor ?? null;
  else if (card.dataset.actorId) actor = game.actors.get(card.dataset.actorId) ?? null;
  if (!actor) return {};
  const stored = message.getFlag("pokerole", "itemData");
  let move = null;
  try { move = stored ? new Cls(stored, { parent: actor }) : actor.items.get(card.dataset.itemId); }
  catch { move = actor.items.get(card.dataset.itemId); }
  return { actor, move, message };
}

const remainingActions = (actor) => {
  const ac = actor.system.actionCount ?? { value: 0, max: 5 };
  return Math.max((ac.max ?? 5) - (ac.value ?? 0), 0);
};

async function askCount(kind, move, actor) {
  const max = MAX_BY_KIND[kind];
  const remaining = remainingActions(actor);
  const cap = Math.min(max, remaining);
  if (cap <= 0) {
    ui.notifications.error(loc("NoActions"));
    return 0;
  }
  if (kind !== "successive" && setting("fixedCount")) {
    if (cap < max) ui.notifications.warn(loc("Capped", { n: cap, max }));
    return cap;
  }
  const start = (actor.system.actionCount?.value ?? 0) + 1;
  const buttons = [];
  for (let n = 1; n <= cap; n++) {
    buttons.push({ action: `n${n}`, label: `${n}×`, default: n === cap, callback: () => n });
  }
  const content = `<p>${loc(`Kind.${kind}`, { max })}</p>
    <p>${loc("AskHint", { remaining })}</p>
    <p class="pma-req">${loc("Required")}: ${Array.from({ length: cap }, (_, i) => start + i).join(" · ")}</p>`;
  const n = await foundry.applications.api.DialogV2.wait({
    window: { title: loc("AskTitle", { move: move.name }), icon: "fa-solid fa-repeat" },
    classes: ["pma-count"],
    content, buttons, rejectClose: false
  });
  return typeof n === "number" ? n : 0;
}

async function withDialog(mode, supplied, fn) {
  const D = foundry.applications.api.DialogV2;
  const original = D.wait;
  let captured;
  D.wait = async function (options, ...rest) {
    if (mode === "supply") return foundry.utils.deepClone(supplied);
    const result = await original.call(this, options, ...rest);
    captured = result;
    return result;
  };
  try {
    await fn();
  } finally {
    D.wait = original;
  }
  return captured;
}

let collector = null;
function onCreateChatMessage(message) {
  if (!collector || message.author?.id !== game.user.id) return;
  const acc = message.flags?.pokerole?.accuracyData;
  if (!acc) return;
  const m = String(message.content).match(/<b>\s*(-?\d+)\s+success/i);
  collector.push({ messageId: message.id, successes: m ? Number(m[1]) : null });
}

let chainOriginal = null;
const running = new Set();

function detachedCard(message) {
  const wrap = document.createElement("div");
  wrap.className = "message";
  wrap.dataset.messageId = message.id;
  wrap.innerHTML = message.content;
  return wrap.querySelector(".chat-card");
}

const fakeEvent = (button, shiftKey = false) => ({
  currentTarget: button, target: button, shiftKey, __pmaInner: true,
  preventDefault() {}, stopPropagation() {}
});

async function performAction({ actor, move, button, i, series }) {
  const auto = game.settings.get("pokerole", "combatResourceAutomation");
  const before = actor.system.actionCount?.value ?? 0;
  const rules = setting("perHit") ? PER_HIT[moveKey(move)] : null;

  collector = [];
  let base = series?.base ?? null;
  let required;
  let got = null;

  const real = actor.items.get(move.id);
  const unlocked = i > 0 && !!real?.system.usedInRound;
  if (unlocked) await real.update({ "system.usedInRound": false });

  try {
    if (i === 0) {
      base = await withDialog("capture", null, () => chainOriginal.call(CONFIG.Item.documentClass, fakeEvent(button)));
      if (!base) return null;
      required = Number(base.requiredSuccesses ?? before + 1);
    } else {
      const offset = series.offset ?? 0;
      required = (auto ? before + 1 : series.start + 1 + i) + offset;
      const formData = {
        ...base,
        requiredSuccesses: required,
        constantBonus: Number(base.constantBonus ?? 0) - (rules?.acc?.(i, move.system.attributes?.accuracyReduction ?? 0) ?? 0)
      };
      await withDialog("supply", formData, () => chainOriginal.call(CONFIG.Item.documentClass, fakeEvent(button)));
    }
  } finally {
    got = collector.at(-1) ?? null;
    collector = null;
    const fresh = actor.items.get(move.id);
    if (unlocked && fresh && !fresh.system.usedInRound) await fresh.update({ "system.usedInRound": true });
  }

  if (auto) {
    const max = actor.system.actionCount?.max ?? 5;
    await actor.update({ "system.actionCount.value": Math.min(before + 1, max) });
    const fresh = actor.items.get(move.id);
    if (fresh && !fresh.system.usedInRound) await fresh.update({ "system.usedInRound": true });
  }

  return {
    base,
    offset: i === 0 ? required - (before + 1) : series.offset,
    result: { index: i, required, successes: got?.successes ?? null, accuracyMessageId: got?.messageId ?? null }
  };
}

async function startSeries({ actor, move, message, kind, count, button }) {
  const start = actor.system.actionCount?.value ?? 0;
  const step = await performAction({ actor, move, button, i: 0 });
  if (!step) return;
  const series = {
    actorUuid: actor.uuid, moveMessageId: message.id, moveId: move.id, moveName: move.name,
    kind, count, start, base: step.base, offset: step.offset,
    results: [step.result], done: count <= 1, aborted: false
  };
  await ChatMessage.implementation.create({
    speaker: ChatMessage.implementation.getSpeaker({ actor }),
    content: renderSeries(series, move),
    flags: { [MODULE_ID]: { series } }
  });
}

async function nextAction(seriesMessage) {
  const series = foundry.utils.deepClone(seriesMessage.getFlag(MODULE_ID, "series"));
  if (!series || series.done) return;
  const moveMessage = game.messages.get(series.moveMessageId);
  if (!moveMessage) return ui.notifications.warn(loc("CardGone"));
  const card = detachedCard(moveMessage);
  const button = card?.querySelector('button[data-action="accuracy"]');
  const { actor, move } = resolveCard(CONFIG.Item.documentClass, button);
  if (!actor || !move) return ui.notifications.warn(loc("CardGone"));
  if (!actor.hasAvailableActions?.()) {
    ui.notifications.error(loc("NoActions"));
    series.done = true;
    series.aborted = true;
    return seriesMessage.update({ content: renderSeries(series, move), [`flags.${MODULE_ID}.series`]: series });
  }

  const i = series.results.length;
  const step = await performAction({ actor, move, button, i, series });
  if (!step) return;
  series.results.push(step.result);
  series.done = series.results.length >= series.count;
  await seriesMessage.update({ content: renderSeries(series, move), [`flags.${MODULE_ID}.series`]: series });
}

async function abortSeries(seriesMessage) {
  const series = foundry.utils.deepClone(seriesMessage.getFlag(MODULE_ID, "series"));
  if (!series || series.done) return;
  series.done = true;
  series.aborted = true;
  const moveMessage = game.messages.get(series.moveMessageId);
  const card = moveMessage ? detachedCard(moveMessage) : null;
  const { move } = card ? resolveCard(CONFIG.Item.documentClass, card.querySelector("button")) : {};
  await seriesMessage.update({ content: renderSeries(series, move ?? { name: series.moveName, system: {} }), [`flags.${MODULE_ID}.series`]: series });
}

const isHit = (r) => r.successes !== null && r.successes >= r.required;

function renderSeries(series, move) {
  const { results, count, kind } = series;
  const rules = setting("perHit") ? PER_HIT[moveKey(move)] : null;
  const hasDamage = (move.system?.power ?? 0) > 0 && ["physical", "special"].includes(move.system?.category);
  const allHit = series.done && !series.aborted && results.length === count && results.every(isHit);
  const nextReq = series.done ? null
    : (results.at(-1)?.required ?? 0) + 1;

  const rows = results.map(r => {
    const unknown = r.successes === null;
    const hit = isHit(r);
    const extra = hit && rules?.dice ? rules.dice(r.index, allHit, count) : 0;
    const status = unknown ? loc("Unknown") : hit ? loc("Hit") : loc("Miss");
    let btn = "";
    if (hasDamage && (hit || unknown)) {
      const payload = esc(JSON.stringify({ messageId: series.moveMessageId, hit: r.index + 1, extra }));
      const label = extra ? loc("DamageExtra", { n: r.index + 1, dice: extra }) : loc("Damage", { n: r.index + 1 });
      btn = `<button type="button" class="pma-damage" data-pma-payload="${payload}"><i class="fa-solid fa-burst"></i> ${label}</button>`;
    }
    return `<li class="${hit ? "hit" : unknown ? "unknown" : "miss"}">
      <span class="pma-line"><b>${loc("Action", { n: r.index + 1 })}</b> ${unknown ? "?" : r.successes}/${r.required} – ${status}</span>${btn}</li>`;
  }).join("");

  const hits = results.filter(isHit).length;
  let footer = "";
  if (!series.done) {
    footer = `<p class="pma-note"><i class="fa-solid fa-shield-halved"></i> ${loc("ReactionHint")}</p>
      <div class="pma-actions">
        <button type="button" class="pma-next"><i class="fa-solid fa-dice"></i> ${loc("Next", { n: results.length + 1, count, req: nextReq })}</button>
        <button type="button" class="pma-abort"><i class="fa-solid fa-ban"></i> ${loc("Abort")}</button>
      </div>`;
  } else {
    const allHitKey = allHit && rules?.allHit ? rules.allHit(count) : null;
    footer = `<p>${loc(series.aborted ? "SummaryAborted" : "Summary", { hits, n: results.length, count })}</p>`
      + (allHitKey ? `<p class="pma-note"><i class="fa-solid fa-star"></i> ${loc(`AllHit.${allHitKey}`)}</p>` : "");
  }

  return `<div class="pma-card${series.done ? " done" : ""}">
    <p><i class="fa-solid fa-repeat"></i> <b>${esc(move.name ?? series.moveName)}</b> – ${loc(`Short.${kind}`)} ×${count}</p>
    <ul class="pma-rows">${rows}</ul>
    ${hasDamage && !series.done ? `<p class="pma-note">${loc("SameTarget")}</p>` : ""}
    ${footer}
  </div>`;
}

let pendingDamage = null;

function onRenderDialog(app, html) {
  if (!pendingDamage) return;
  const root = html instanceof HTMLElement ? html : (html?.[0] ?? app?.element);
  const form = root?.matches?.("form") ? root : root?.querySelector?.("form");
  const pool = form?.querySelector('[name="poolBonus"]');
  if (!pool || !form.querySelector('[name="stab"]')) return;
  const { hit, extra } = pendingDamage;
  pendingDamage = null;
  const info = document.createElement("p");
  info.className = "pma-dialog-note";
  info.innerHTML = `<i class="fa-solid fa-repeat"></i> ${loc("DialogHit", { n: hit })}${extra ? ` – ${loc("DialogExtra", { dice: extra })}` : ""}`;
  pool.closest(".form-group")?.before(info);
  if (extra) pool.value = (Number(pool.value) || 0) + extra;
  try { app.setPosition?.({ height: "auto" }); } catch {  }
}

async function onSeriesClick(ev) {
  const btn = ev.target.closest?.("button.pma-next, button.pma-abort");
  if (!btn) return;
  ev.preventDefault();
  const messageId = btn.closest(".message")?.dataset?.messageId;
  const message = messageId ? game.messages.get(messageId) : null;
  if (!message) return;
  if (!(game.user.isGM || message.isAuthor)) return ui.notifications.warn(loc("NotAuthor"));
  if (running.has(message.id)) return;
  running.add(message.id);
  btn.disabled = true;
  try {
    if (btn.classList.contains("pma-abort")) await abortSeries(message);
    else await nextAction(message);
  } catch (err) {
    console.error(`${MODULE_ID} | Aktion fehlgeschlagen`, err);
    ui.notifications.error(loc("Failed"));
  } finally {
    running.delete(message.id);
    btn.disabled = false;
  }
}

async function onDamageClick(ev) {
  const btn = ev.target.closest?.("button.pma-damage");
  if (!btn) return;
  ev.preventDefault();
  let data;
  try { data = JSON.parse(btn.dataset.pmaPayload); } catch { return; }
  const message = game.messages.get(data.messageId);
  if (!message) return ui.notifications.warn(loc("CardGone"));
  if (!(game.user.isGM || message.isAuthor)) return ui.notifications.warn(loc("NotAuthor"));

  const dmgBtn = detachedCard(message)?.querySelector('button[data-action="damage"]');
  if (!dmgBtn) return ui.notifications.warn(loc("CardGone"));

  btn.disabled = true;
  pendingDamage = { hit: data.hit, extra: data.extra ?? 0 };
  try {
    await CONFIG.Item.documentClass._onChatCardAction({
      currentTarget: dmgBtn, target: dmgBtn, shiftKey: false, preventDefault() {}, stopPropagation() {}
    });
  } finally {
    pendingDamage = null;
  }
}

function patchChatCard() {
  const Cls = CONFIG.Item.documentClass;
  const original = Cls?._onChatCardAction;
  if (typeof original !== "function" || original.__pmaPatched) return;

  chainOriginal = original;
  const patched = async function (event) {
    const button = event?.currentTarget;
    if (event?.__pmaInner || button?.dataset?.action !== "accuracy" || !setting("enabled")) {
      return original.call(this, event);
    }
    const { actor, move, message } = resolveCard(this, button);
    const kind = multiKind(move);
    if (!actor || !kind) return original.call(this, event);
    event.preventDefault?.();

    if (!(game.user.isGM || message.isAuthor)) return ui.notifications.error(loc("NotAuthor"));
    if (!actor.hasAvailableActions?.()) return ui.notifications.error(loc("NoActions"));
    if (actor.items.get(move.id)?.system.usedInRound ?? move.system.usedInRound) return ui.notifications.error(loc("AlreadyUsed"));
    if (actor.isMoveDisabled?.(move)) return ui.notifications.error(loc("Disabled"));

    const count = await askCount(kind, move, actor);
    if (!count) return;
    if (count === 1) {
      return original.call(this, {
        currentTarget: button, target: button, shiftKey: !!event.shiftKey, __pmaInner: true,
        preventDefault() {}, stopPropagation() {}
      });
    }
    button.disabled = true;
    try {
      await startSeries({ actor, move, message, kind, count, button });
    } catch (err) {
      console.error(`${MODULE_ID} | Serie fehlgeschlagen`, err);
      ui.notifications.error(loc("Failed"));
    }
  };
  patched.__pmaPatched = true;
  Cls._onChatCardAction = patched;
}

Hooks.once("init", () => {
  if (game.system.id !== "pokerole") return;
  registerSettings();
  registerPart("multiaction", { multiKind, maxActions: (move) => MAX_BY_KIND[multiKind(move)] ?? 1 }, () => setting("enabled"));
});

Hooks.once("setup", () => {
  if (game.system.id !== "pokerole") return;
  patchChatCard();
});

Hooks.on("createChatMessage", onCreateChatMessage);
Hooks.on("renderDialogV2", onRenderDialog);
Hooks.on("renderDialog", onRenderDialog);
document.addEventListener("click", onDamageClick);
document.addEventListener("click", onSeriesClick);
