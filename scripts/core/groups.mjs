export const GROUPS = {
  "visible": [
    "shields_enabled",
    "multi_enabled",
    "buffs_enabled",
    "lethal_active"
  ],
  "groups": [
    {
      "id": "abilities",
      "icon": "fa-solid fa-bolt",
      "label": {
        "de": "Fähigkeiten & Auslöser",
        "en": "Abilities & triggers"
      },
      "keys": [
        "enablePassive",
        "enableAuras",
        "enableRollMods",
        "showHints",
        "enableFieldHooks",
        "fieldAbilities",
        "snowWarningWeather",
        "enableDefense",
        "enableTriggers",
        "triggerMode",
        "enableStatus"
      ]
    },
    {
      "id": "items",
      "icon": "fa-solid fa-flask",
      "label": {
        "de": "Items, Tränke & Beeren",
        "en": "Items, potions & berries"
      },
      "keys": [
        "enableItems",
        "enablePotions",
        "potionRoundLimit",
        "potionMedicineRoll",
        "fieldItemDuration"
      ]
    },
    {
      "id": "shields",
      "icon": "fa-solid fa-shield-halved",
      "label": {
        "de": "Schild-Attacken",
        "en": "Shield Moves"
      },
      "keys": [
        "shields_duration",
        "shields_onePerRound",
        "shields_penaltyGrowth",
        "shields_negateEffects",
        "shields_contactEffects"
      ]
    },
    {
      "id": "multi",
      "icon": "fa-solid fa-layer-group",
      "label": {
        "de": "Mehrfach-Aktionen",
        "en": "Multiple Actions"
      },
      "keys": [
        "multi_fixedCount",
        "multi_perHit"
      ]
    },
    {
      "id": "lethal",
      "icon": "fa-solid fa-skull",
      "label": {
        "de": "Tödlicher Schaden",
        "en": "Lethal Damage"
      },
      "keys": [
        "lethal_ailmentLethal",
        "lethal_showWhenActive"
      ]
    }
  ],
  "fallback": {
    "id": "more",
    "icon": "fa-solid fa-ellipsis",
    "label": {
      "de": "Weitere Einstellungen",
      "en": "More settings"
    }
  }
};
