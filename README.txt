Pokérole – Battle Rules
by Shiraori Askiras · Foundry VTT V13–V14 · Pokérole system 0.6.8+ · English / German
Recommended: Pokérole – Weather & Terrain (pokerole-field)

Automates the battle rules of the Pokérole book: abilities, held items, potions
and berries, buffs by source, Shield Moves, Multiple Actions and Lethal Damage.
Every part can be switched on or off in the module settings.

Support my work: https://ko-fi.com/shiraori_askiras

INSTALL
Paste this manifest URL into Foundry (Add-on Modules → Install Module):
https://github.com/ShiraoriAskiras/pokerole-battle-rules/releases/latest/download/module.json

ABILITIES & HELD ITEMS
- Passive abilities and field auras change attributes automatically
  (Guts, Huge Power, Intimidate, Ruin abilities …).
- Accuracy and damage dialogs list every bonus that applies as a checkbox;
  things that can't be automated are shown as short notes.
- With Weather & Terrain: immunities, absorbers and damage reductions per
  target, weather protection, weather/terrain abilities on entering combat.
- Triggers: contact (Static, Rough Skin …), first hit of a type, faint,
  end of round. Values last until the combat ends.
- Held items: type items, Life Orb, Choice items, Focus Sash, Leftovers …
  Single-use items get a "Use up" button.
- Life Orb adds a recoil button to the damage roll.

POTIONS, HEALS & BERRIES
- Healing items get an "Apply" button (target first). Potion 2, Super 4,
  Hyper 14 units; opened bottles keep their rest.
- In battle: max. 3 HP item healing per round, Clever + Medicine roll.
- Revives restore consciousness; status heals cure their ailment.
- Held berries are eaten automatically (status berries, Oran, Sitrus).

MOVES
- Weather moves (Thunder, Weather Ball, Solar Beam, Synthesis …) follow the
  current weather and terrain.
- Lock-On: the next move gets 2 automatic accuracy successes.
- Mind Reader: the next accuracy roll against, or Evade from, the targeted foe
  gets 2 automatic successes. Target the foe before rolling Mind Reader.

BUFFS BY SOURCE
Within one source (Move/Item, Field effect, Ability) only the highest value
counts, different sources stack. Edit them in the Effects tab of the sheet.

SHIELD MOVES
- One Shield Move per round; consecutive rounds add Low Accuracy 2, 4, 8 …
- Damage is reduced (Protect 3, Max Guard 5 …), added effects are blocked,
  contact shields offer their effect as a button.

MULTIPLE ACTIONS
Double, Triple and Successive Action moves are played as a series: one card
tracks every action, with its own damage button per hit.

LETHAL DAMAGE (optional rule, off by default)
- The GM switches it on per fight (skull button in the token controls).
- Damage beyond 0 HP becomes lethal; "No Mercy" buttons apply lethal damage.
- Lethal wounds show as a skull counter next to HP.

MACROS
game.modules.get("pokerole-battle-rules").api  (.buffs, .shields, .multiaction, .lethal)
