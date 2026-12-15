import { loc } from "./util.mjs";
import { RollState } from "./dialog.mjs";
import { changeState, usedOnce, getState } from "./state.mjs";
import { moveKey } from "./weather-moves.mjs";

const LOCK_ON = "lock-on";
const MIND_READER = "mind-reader";
const MR_PREFIX = "mind-reader@";
const BONUS = 2;
const EVADE_WINDOW = 15000;

const uuidKey = (actor) => String(actor?.uuid ?? "").replace(/\./g, "_");
const mrKey = (target) => `${MR_PREFIX}${uuidKey(target)}`;
const inCombat = () => !!game.combat?.started;

function targetActors() {
  return [...(game.user.targets ?? [])].map(t => t.actor).filter(Boolean);
}

function mindReaderKeysFor(actor, targets) {
  const once = getState(actor).once ?? {};
  return targets.map(mrKey).filter(k => once[k]);
}

export function lockOnEntries(ctx, phase) {
  if (phase !== "accuracy" || !inCombat() || !ctx?.actor || !ctx.move) return [];
  const key = moveKey(ctx.move);
  const out = [];
  if (key !== LOCK_ON && usedOnce(ctx.actor, LOCK_ON)) {
    out.push({ kind: "accConst", value: BONUS, source: loc("LockOn.Name"), actorName: ctx.actor.name, noteKey: "LockOn.Note" });
  }
  if (key !== MIND_READER && mindReaderKeysFor(ctx.actor, targetActors()).length) {
    out.push({ kind: "accConst", value: BONUS, source: loc("MindReader.Name"), actorName: ctx.actor.name, noteKey: "MindReader.Note" });
  }
  return out;
}

function successesOf(message) {
  const html = String(message.content ?? "");
  const got = Number(html.match(/<b>\s*(-?\d+)\s+success/i)?.[1] ?? 0);
  const need = Number(html.match(/\((\d+)\s+successe?s?\s+required\)/i)?.[1] ?? 1);
  return { got, need };
}

function onAccuracyMessage(message, options, userId) {
  if (userId !== game.user.id || !inCombat()) return;
  const rs = RollState.current;
  if (rs?.action !== "accuracy" || !message.flags?.pokerole?.accuracyData || !rs.actor || !rs.move) return;
  const actor = rs.actor;
  const key = moveKey(rs.move);
  const { got, need } = successesOf(message);

  if (key === LOCK_ON) {
    if (got >= need) changeState([{ actorUuid: actor.uuid, op: "once", key: LOCK_ON }]);
    return;
  }
  if (key === MIND_READER) {
    if (got < need) return;
    const target = targetActors().find(a => a.uuid !== actor.uuid);
    if (!target) return ui.notifications.warn(loc("MindReader.NoTarget"));
    changeState([{ actorUuid: actor.uuid, op: "once", key: mrKey(target) }]);
    return;
  }

  const ops = [];
  if (usedOnce(actor, LOCK_ON)) ops.push({ actorUuid: actor.uuid, op: "clearOnce", key: LOCK_ON });
  for (const k of mindReaderKeysFor(actor, targetActors())) ops.push({ actorUuid: actor.uuid, op: "clearOnce", key: k });
  if (ops.length) changeState(ops);
}

let pendingEvade = null;

function messageActor(message) {
  const s = message?.speaker ?? {};
  if (s.token) {
    const tok = game.scenes.get(s.scene)?.tokens.get(s.token);
    if (tok?.actor) return tok.actor;
  }
  return s.actor ? game.actors.get(s.actor) : null;
}

function evaderOf() {
  return canvas?.tokens?.controlled?.[0]?.actor ?? game.user.character ?? null;
}

function onEvadeClick(ev) {
  const btn = ev.target?.closest?.('button[data-action="evade"]');
  if (!btn || !inCombat()) return;
  const messageId = btn.closest("[data-message-id]")?.dataset?.messageId;
  const attacker = messageActor(game.messages.get(messageId));
  const evader = evaderOf();
  if (!attacker || !evader) return;
  const key = mrKey(attacker);
  pendingEvade = usedOnce(evader, key) ? { evaderUuid: evader.uuid, key, time: Date.now(), applied: false } : null;
}

function onRenderDialog(app, html) {
  const p = pendingEvade;
  if (!p || p.applied || Date.now() - p.time > EVADE_WINDOW) return;
  const root = html instanceof HTMLElement ? html : (html?.[0] ?? app?.element);
  const form = root?.matches?.("form") ? root : root?.querySelector?.("form");
  const attr = form?.querySelector('input[name="attribute"]');
  if (!attr || !/^Evade/i.test(attr.value ?? "")) return;
  const constant = form.querySelector('[name="constantBonus"]');
  if (!constant) return;
  constant.value = (Number(constant.value) || 0) + BONUS;
  p.applied = true;
  const note = document.createElement("p");
  note.className = "pra-hint";
  note.innerHTML = `<i class="fa-solid fa-eye"></i> <b>${loc("MindReader.Name")}</b>: ${loc("MindReader.EvadeNote", { n: BONUS })}`;
  (constant.closest(".form-group") ?? form.firstElementChild)?.before(note);
  try { app.setPosition({ height: "auto" }); } catch (err) {  }
}

function onEvadeMessage(message, options, userId) {
  const p = pendingEvade;
  if (userId !== game.user.id || !p?.applied) return;
  if (!/^\s*Evade\s*$/i.test(String(message.flavor ?? ""))) return;
  pendingEvade = null;
  changeState([{ actorUuid: p.evaderUuid, op: "clearOnce", key: p.key }]);
}

export function registerLockOn() {
  Hooks.on("createChatMessage", onAccuracyMessage);
  Hooks.on("createChatMessage", onEvadeMessage);
  Hooks.on("renderDialogV2", onRenderDialog);
  document.addEventListener("click", onEvadeClick, true);
}
