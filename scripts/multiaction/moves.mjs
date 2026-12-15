export const slugify = (s) => String(s ?? "").toLowerCase()
  .normalize("NFKD").replace(/[̀-ͯ]/g, "")
  .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "");

const TRIPLE_NAMES = ["triple-kick", "triple-axel", "triple-dive", "triple-arrows"];

const effectText = (move) => String(move?.system?.effect ?? "").replace(/<[^>]*>/g, " ");

export const moveKey = (move) => slugify(move?.flags?.babele?.originalName ?? move?.name);

export function multiKind(move) {
  if (move?.type !== "move") return null;
  const a = move.system?.attributes ?? {};
  const text = effectText(move);
  if (a.successiveActions || /successive actions?|aufeinanderfolgende? aktion/i.test(text)) return "successive";
  if (a.tripleAction || TRIPLE_NAMES.includes(moveKey(move)) || /triple action|dreifach-?aktion/i.test(text)) return "triple";
  if (a.doubleAction || /double action|doppel-?aktion/i.test(text)) return "double";
  return null;
}

export const MAX_BY_KIND = { double: 2, triple: 3, successive: 5 };

export const PER_HIT = {
  "triple-axel": { acc: (i, dataRed) => Math.max(i - dataRed, 0), dice: (i) => i },
  "triple-kick": { dice: (i) => (i === 2 ? 1 : 0) },
  "rollout": { dice: (i, all, n) => (all && n === 5 && i === 4 ? 1 : 0) },
  "ice-ball": { dice: (i, all, n) => (all && n === 5 && i === 4 ? 1 : 0) },
  "scale-shot": { allHit: (n) => (n === 5 ? "ScaleShot" : null) },
  "triple-arrows": { allHit: (n) => (n === 3 ? "TripleArrows" : null) }
};
