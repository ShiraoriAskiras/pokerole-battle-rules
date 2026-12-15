const delKey = (path, key) => {
  const F = foundry.data.operators?.ForcedDeletion;
  return F ? { [`${path}.${key}`]: new F() } : { [`${path}.-=${key}`]: null };
};
export const MODULE_ID = "pokerole-battle-rules";
const L = (key, data) =>
  data ? game.i18n.format(`PBUFF.${key}`, data) : game.i18n.localize(`PBUFF.${key}`);

export const CATEGORIES = {
  move:    { icon: "fa-solid fa-hand-fist",    color: "#c0392b" },
  field:   { icon: "fa-solid fa-mountain-sun", color: "#2f8f3a" },
  ability: { icon: "fa-solid fa-star",         color: "#8e44ad" }
};
const ALIASES = { item: "move" };
export const CATEGORY_KEYS = Object.keys(CATEGORIES);
export const STATS = ["strength", "dexterity", "special", "def", "spDef", "accuracyMod"];

const FLAG = "buffs";
const UPDATE_OPTION = "phbBuffs";

export const buffsEnabled = () => game.settings.get(MODULE_ID, "buffs_enabled");

function emptyBuffs() {
  const b = {};
  for (const c of CATEGORY_KEYS) {
    b[c] = {};
    for (const s of STATS) b[c][s] = { plus: 0, minus: 0 };
  }
  return b;
}

function sourcePath(stat, sign) {
  return stat === "accuracyMod" ? `system.accuracyMod.${sign}` : `system.statChanges.${stat}.${sign}`;
}

function systemValue(actor, stat, sign) {
  return Math.max(0, Number(foundry.utils.getProperty(actor._source, sourcePath(stat, sign))) || 0);
}

export function total(b, stat, sign) {
  return CATEGORY_KEYS.reduce((sum, c) => sum + b[c][stat][sign], 0);
}

function fitToTotal(b, stat, sign, target) {
  let guard = 100;
  while (total(b, stat, sign) < target && guard--) b.move[stat][sign]++;
  for (const c of ["move", "field", "ability"]) {
    while (total(b, stat, sign) > target && b[c][stat][sign] > 0 && guard--) b[c][stat][sign]--;
  }
}

function readStored(actor) {
  const stored = actor.flags?.[MODULE_ID]?.[FLAG] ?? {};
  const num = (c, s, sign) => Math.max(0, Number(stored?.[c]?.[s]?.[sign]) || 0);
  const b = emptyBuffs();
  for (const c of CATEGORY_KEYS) for (const s of STATS) for (const sign of ["plus", "minus"]) {
    b[c][s][sign] = c === "move" ? Math.max(num("move", s, sign), num("item", s, sign)) : num(c, s, sign);
  }
  return b;
}

export function getBuffs(actor) {
  const b = readStored(actor);
  for (const s of STATS) for (const sign of ["plus", "minus"]) {
    fitToTotal(b, s, sign, systemValue(actor, s, sign));
  }
  return b;
}

export async function writeBuffs(actor, b) {
  const update = { [`flags.${MODULE_ID}.${FLAG}`]: { ...b }, ...delKey(`flags.${MODULE_ID}.${FLAG}`, "item") };
  for (const s of STATS) for (const sign of ["plus", "minus"]) {
    update[sourcePath(s, sign)] = total(b, s, sign);
  }
  return actor.update(update, { [UPDATE_OPTION]: true });
}

export async function applyBuff(actor, stat, amount, category = "move") {
  category = ALIASES[category] ?? category;
  if (!STATS.includes(stat)) throw new Error(`Unknown stat '${stat}'`);
  if (!CATEGORIES[category]) throw new Error(`Unknown buff category '${category}'`);
  amount = Number(amount) || 0;
  if (!amount) return false;
  const b = getBuffs(actor);
  const entry = b[category][stat];
  const sign = amount > 0 ? "plus" : "minus";
  if (Math.abs(amount) <= entry[sign]) return false;
  entry[sign] = Math.abs(amount);
  await writeBuffs(actor, b);
  return true;
}

export async function clearBuffs(actor, category = null) {
  if (category) category = ALIASES[category] ?? category;
  const b = getBuffs(actor);
  for (const c of category ? [category] : CATEGORY_KEYS) {
    for (const s of STATS) b[c][s] = { plus: 0, minus: 0 };
  }
  return writeBuffs(actor, b);
}

const providers = new Map();

export function registerProvider(id, fn) {
  if (typeof fn === "function") providers.set(id, fn);
}

export function getAutoBuffs(actor) {
  const out = [];
  for (const [id, fn] of providers) {
    try {
      for (const e of fn(actor) ?? []) {
        const category = ALIASES[e.category] ?? e.category;
        const value = Number(e.value) || 0;
        if (!CATEGORIES[category] || !STATS.includes(e.stat) || !value) continue;
        out.push({ ...e, category, value, provider: id });
      }
    } catch (err) {
      console.error(`${MODULE_ID} | Provider ${id}`, err);
    }
  }
  return out;
}

export function getEffectiveBuffs(actor) {
  const b = getBuffs(actor);
  for (const e of getAutoBuffs(actor)) {
    const entry = b[e.category][e.stat];
    const sign = e.value > 0 ? "plus" : "minus";
    entry[sign] = Math.max(entry[sign], Math.abs(e.value));
  }
  return b;
}

export function registerBuffHooks() {
  const proto = CONFIG.Actor.documentClass.prototype;
  const original = proto.applyStatChange;
  proto.applyStatChange = async function (stat, amount, category = "move") {
    if (!buffsEnabled()) return original.call(this, stat, amount);
    return applyBuff(this, stat, amount, category);
  };

  Hooks.on("preUpdateActor", (actor, changes, options) => {
    if (options[UPDATE_OPTION] || !buffsEnabled()) return;
    const flat = foundry.utils.flattenObject(changes);
    const touched = [];
    for (const s of STATS) for (const sign of ["plus", "minus"]) {
      const path = sourcePath(s, sign);
      if (path in flat) {
        const value = Math.max(0, Number(flat[path]) || 0);
        if (value !== systemValue(actor, s, sign)) touched.push([s, sign, value]);
      }
    }
    if (!touched.length) return;
    const b = getBuffs(actor);
    for (const [s, sign, value] of touched) fitToTotal(b, s, sign, value);
    foundry.utils.setProperty(changes, `flags.${MODULE_ID}.${FLAG}`, b);
  });

  Hooks.on("renderActorSheetV2", (app, element) => {
    if (buffsEnabled()) injectPanel(app, element);
  });
}

const activeCategory = new WeakMap();

function injectPanel(app, element) {
  const panel = element.querySelector(".stat-changes-panel");
  const actor = app.actor ?? app.document;
  if (!panel || !actor) return;

  panel.querySelectorAll(":scope > .statchange, :scope > .pbuff-buffs").forEach(e => e.remove());

  const b = getBuffs(actor);
  const auto = getAutoBuffs(actor);
  const eff = getEffectiveBuffs(actor);
  const cat = activeCategory.get(app) ?? "move";
  const editable = actor.isOwner;
  const catLabel = c => L(`Category.${c}`);

  const hasValues = c => STATS.some(s => b[c][s].plus || b[c][s].minus) || auto.some(e => e.category === c);

  const switchHtml = CATEGORY_KEYS.map(c => `
    <button type="button" class="pbuff-cat ${c === cat ? "active" : ""} ${hasValues(c) ? "used" : ""}"
            data-pbuff-cat="${c}" style="--pbuff-cat:${CATEGORIES[c].color}" data-tooltip="${catLabel(c)}">
      <i class="${CATEGORIES[c].icon}"></i><span>${catLabel(c)}</span>
    </button>`).join("");

  const rows = STATS.map(s => {
    const plus = total(eff, s, "plus"), minus = total(eff, s, "minus"), value = plus - minus;
    const label = game.i18n.localize(CONFIG.POKEROLE.i18n.effectStats[s] ?? s);
    const chips = CATEGORY_KEYS.flatMap(c => {
      const e = b[c][s], out = [];
      if (e.plus) out.push(`<span class="pbuff-chip up" style="--pbuff-cat:${CATEGORIES[c].color}" data-tooltip="${catLabel(c)}"><i class="${CATEGORIES[c].icon}"></i>+${e.plus}</span>`);
      if (e.minus) out.push(`<span class="pbuff-chip down" style="--pbuff-cat:${CATEGORIES[c].color}" data-tooltip="${catLabel(c)}"><i class="${CATEGORIES[c].icon}"></i>−${e.minus}</span>`);
      for (const a of auto.filter(x => x.category === c && x.stat === s)) {
        const sign = a.value > 0 ? "plus" : "minus";
        const counts = Math.abs(a.value) >= eff[c][s][sign] && Math.abs(a.value) > e[sign];
        const tip = `${catLabel(c)} · ${L("Auto")}: ${foundry.utils.escapeHTML(a.label ?? a.provider)}${counts ? "" : ` – ${L("NotCounted")}`}`;
        out.push(`<span class="pbuff-chip auto ${a.value > 0 ? "up" : "down"} ${counts ? "" : "muted"}" style="--pbuff-cat:${CATEGORIES[c].color}" data-tooltip="${tip}"><i class="fa-solid fa-bolt"></i>${a.value > 0 ? "+" : "−"}${Math.abs(a.value)}</span>`);
      }
      return out;
    }).join("");
    const cls = value > 0 ? "positive" : value < 0 ? "negative" : "";
    const arrow = value > 0 ? `<i class="fas fa-arrow-up changebox-icon"></i>` : value < 0 ? `<i class="fas fa-arrow-down changebox-icon"></i>` : "";
    return `
      <div class="statchange pbuff-statchange">
        <div class="icon-and-value split negative">
          <i class="fas fa-minus fa-xs changebox-icon"></i>
          <input type="number" min="0" max="9" class="changebox editable always-interactive"
                 value="${b[cat][s].minus}" data-pbuff-stat="${s}" data-pbuff-sign="minus" ${editable ? "" : "disabled"}>
        </div>
        <div class="icon-and-value split positive">
          <i class="fas fa-plus fa-xs changebox-icon"></i>
          <input type="number" min="0" max="9" class="changebox editable always-interactive"
                 value="${b[cat][s].plus}" data-pbuff-stat="${s}" data-pbuff-sign="plus" ${editable ? "" : "disabled"}>
        </div>
        <label class="stat-change-label">${label}<span class="pbuff-chips">${chips}</span></label>
        <div class="icon-and-value split ${cls}" data-tooltip="${auto.some(a => a.stat === s) ? L("TotalAuto") : L("Total")}">
          ${arrow}<input disabled type="text" class="changebox" value="${Math.abs(value)}">
        </div>
      </div>`;
  }).join("");

  const wrap = document.createElement("div");
  wrap.className = "pbuff-buffs";
  wrap.innerHTML = `
    <div class="pbuff-cat-switch">${switchHtml}</div>
    <p class="pbuff-buff-hint">${L("Hint")}</p>
    <div class="pbuff-buff-head">
      <span>${L("ThisCategory", { category: catLabel(cat) })}</span>
      ${editable ? `<a class="pbuff-clear-cat" data-tooltip="${L("ClearCategory")}"><i class="fa-solid fa-eraser"></i></a>` : ""}
    </div>
    ${rows}`;
  panel.appendChild(wrap);

  wrap.querySelectorAll("[data-pbuff-cat]").forEach(btn => btn.addEventListener("click", ev => {
    ev.preventDefault();
    activeCategory.set(app, btn.dataset.pbuffCat);
    injectPanel(app, element);
  }));

  wrap.querySelector(".pbuff-clear-cat")?.addEventListener("click", ev => {
    ev.preventDefault();
    clearBuffs(actor, cat);
  });

  wrap.querySelectorAll("input[data-pbuff-stat]").forEach(input => {
    input.addEventListener("change", async ev => {
      ev.stopPropagation();
      const fresh = getBuffs(actor);
      fresh[cat][input.dataset.pbuffStat][input.dataset.pbuffSign] =
        Math.clamp(Math.floor(Number(input.value) || 0), 0, 9);
      await writeBuffs(actor, fresh);
    });
    input.addEventListener("input", ev => ev.stopPropagation());
  });
}

export async function recomputeAllTotals() {
  if (!game.user.isActiveGM) return;
  const actors = new Set(game.actors);
  for (const scene of game.scenes) {
    for (const token of scene.tokens) if (!token.actorLink && token.actor) actors.add(token.actor);
  }
  for (const actor of actors) {
    if (!actor.flags?.[MODULE_ID]?.[FLAG]) continue;
    await writeBuffs(actor, readStored(actor));
  }
}
