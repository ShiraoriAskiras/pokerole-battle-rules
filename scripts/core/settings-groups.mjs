const esc = (s) => foundry.utils.escapeHTML(String(s ?? ""));
const pickLabel = (l) => (typeof l === "string" ? l : l?.[game.i18n.lang] ?? l?.en ?? "");
const loc = (s) => (s ? game.i18n.localize(s) : "");
const T = {
  de: { open: "Öffnen", save: "Speichern", gmOnly: "Nur die SL kann das ändern.", section: "Einstellungen" },
  en: { open: "Open", save: "Save", gmOnly: "Only the GM can change this.", section: "Settings" }
};
const tr = (k) => (T[game.i18n.lang] ?? T.en)[k];

function fieldKind(s) {
  const F = foundry.data?.fields;
  if (s.type === Boolean) return "bool";
  if (s.type === Number) return "number";
  if (s.type === String) return s.choices ? "select" : "text";
  if (F && s.type instanceof F.DataField && typeof s.type.toInput === "function") return "field";
  return null;
}

function inputHtml(s, name, value, disabled) {
  const dis = disabled ? " disabled" : "";
  switch (fieldKind(s)) {
    case "bool": return `<input type="checkbox" name="${name}"${value ? " checked" : ""}${dis}>`;
    case "number": {
      const r = s.range ?? {};
      const attrs = ["min", "max", "step"].filter(k => r[k] !== undefined).map(k => `${k}="${r[k]}"`).join(" ");
      return `<input type="number" name="${name}" value="${esc(value)}" ${attrs}${dis}>`;
    }
    case "select": {
      const choices = typeof s.choices === "function" ? s.choices() : s.choices;
      return `<select name="${name}"${dis}>${Object.entries(choices ?? {}).map(([k, l]) =>
        `<option value="${esc(k)}"${String(k) === String(value) ? " selected" : ""}>${esc(loc(l))}</option>`).join("")}</select>`;
    }
    case "text": return `<input type="text" name="${name}" value="${esc(value)}"${dis}>`;
    case "field": {
      try {
        const el = s.type.toInput({ name, value, disabled });
        return el?.outerHTML ?? "";
      } catch { return `<input type="text" name="${name}" value="${esc(value)}"${dis}>`; }
    }
  }
  return "";
}

function convert(s, raw) {
  switch (fieldKind(s)) {
    case "bool": return !!raw;
    case "number": return raw === "" || raw === null || raw === undefined ? s.default : Number(raw);
    case "field": try { return s.type.clean(raw); } catch { return raw; }
    default: return raw ?? "";
  }
}

function makeApp(ns, group, ids) {
  const { ApplicationV2 } = foundry.applications.api;
  return class SettingsGroupApp extends ApplicationV2 {
    static DEFAULT_OPTIONS = {
      id: `${ns}-${group.id}-settings`,
      tag: "form",
      classes: ["pkm-settings-group"],
      window: { icon: group.icon ?? "fa-solid fa-gears", resizable: true, contentClasses: ["standard-form"] },
      position: { width: 600, height: "auto" },
      form: { handler: SettingsGroupApp.#onSubmit, closeOnSubmit: true }
    };

    get title() { return `${game.modules.get(ns)?.title ?? ns}: ${pickLabel(group.label)}`; }

    async _renderHTML() {
      const rows = ids.map((id, i) => {
        const s = game.settings.settings.get(id);
        const locked = s.scope === "world" && !game.user.isGM;
        if (locked && s.restricted !== false) return "";
        const value = game.settings.get(s.namespace, s.key);
        return `<div class="form-group">
          <label>${esc(loc(s.name))}</label>
          <div class="form-fields">${inputHtml(s, `f${i}`, value, locked)}</div>
          ${s.hint ? `<p class="hint">${esc(loc(s.hint))}</p>` : ""}
          ${locked ? `<p class="hint"><i class="fa-solid fa-lock"></i> ${tr("gmOnly")}</p>` : ""}
        </div>`;
      }).join("");
      return `<section class="pkm-settings-body scrollable" style="max-height:70vh;overflow-y:auto;padding-right:4px">${rows}</section>
        <footer class="form-footer"><button type="submit"><i class="fa-solid fa-floppy-disk"></i> ${tr("save")}</button></footer>`;
    }

    _replaceHTML(result, content) { content.innerHTML = result; }

    static async #onSubmit(event, form, formData) {
      const data = formData.object;
      let reloadWorld = false, reloadClient = false;
      for (const [i, id] of ids.entries()) {
        const s = game.settings.settings.get(id);
        if (!(`f${i}` in data) && fieldKind(s) !== "bool") continue;
        if (s.scope === "world" && !game.user.isGM) continue;
        const next = convert(s, data[`f${i}`]);
        const prev = game.settings.get(s.namespace, s.key);
        if (foundry.utils.objectsEqual?.({ v: next }, { v: prev }) ?? next === prev) continue;
        await game.settings.set(s.namespace, s.key, next);
        if (s.requiresReload) { if (s.scope === "world") reloadWorld = true; else reloadClient = true; }
      }
      if (reloadWorld || reloadClient) {
        const SC = foundry.applications.settings?.SettingsConfig ?? globalThis.SettingsConfig;
        if (SC?.reloadConfirm) await SC.reloadConfirm({ world: reloadWorld });
      }
    }
  };
}

export function groupSettings(ns, config, partOf = () => null) {
  const all = [...game.settings.settings.values()].filter(s => s.namespace === ns && s.config);
  const visible = new Set(config.visible ?? []);
  const buckets = new Map();
  for (const s of all) {
    if (visible.has(s.key) || !fieldKind(s)) continue;
    const part = partOf(s.key);
    const g = config.groups.find(x => x.keys?.includes(s.key))
      ?? config.groups.find(x => part && x.parts?.includes(part) && !x.keys?.length)
      ?? config.groups.find(x => part && x.parts?.includes(part))
      ?? config.fallback;
    if (!g) continue;
    if (!buckets.has(g.id)) buckets.set(g.id, { g, ids: [] });
    buckets.get(g.id).ids.push(`${s.namespace}.${s.key}`);
  }
  const order = [...config.groups, config.fallback].filter(Boolean).map(g => g.id);
  for (const id of order) {
    const b = buckets.get(id);
    if (!b?.ids.length) continue;
    for (const sid of b.ids) game.settings.settings.get(sid).config = false;
    const onlyWorld = b.ids.every(sid => game.settings.settings.get(sid).scope === "world");
    game.settings.registerMenu(ns, `group_${id}`, {
      name: pickLabel(b.g.label),
      label: tr("open"),
      hint: b.ids.map(sid => loc(game.settings.settings.get(sid).name)).filter(Boolean).slice(0, 6).join(" · ")
        + (b.ids.length > 6 ? " …" : ""),
      icon: b.g.icon ?? "fa-solid fa-gears",
      type: makeApp(ns, b.g, b.ids),
      restricted: onlyWorld
    });
  }
}
