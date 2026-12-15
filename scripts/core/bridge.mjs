export const MODULE_ID = "pokerole-battle-rules";

const PARTS = new Map();

export function registerPart(name, api, enabled = () => true) {
  PARTS.set(name, { api, enabled });
}

export function partModule(name) {
  const p = PARTS.get(name);
  if (!p) return null;
  let active = false;
  try { active = !!p.enabled(); } catch { active = false; }
  return { id: name, active, api: p.api };
}

export const partApis = () => Object.fromEntries([...PARTS].map(([k, v]) => [k, v.api]));
