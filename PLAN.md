# [DnD5e] Multi Attack — Plan & Progress

Target: **Foundry VTT v14 (build 371)**, **dnd5e 6.1.2**. Optional integration: **Dice So Nice 6.4.x**.

## Goal

Quality-of-life for anyone running PCs/NPCs with several attacks per turn (Extra Attack, monster Multiattack,
Scorching Ray, Eldritch Blast, ...). One right-click → one dialog → **one aggregated chat card** with every
to-hit and damage roll, per-row hit/miss, per-row damage application and a total of damage that hit.

## How it works (user flow)

1. Right-click an item on an actor sheet (PC or NPC) → **Multi Attack**.
   * Shown for any item that has at least one **Attack activity** (weapons, attack spells, NPC/PC features
     with attack rolls). Items without attack rolls (Magic Missile, Fireball) never get the entry.
   * Also available on the right-click menu of an individual attack **activity** row.
2. Dialogs: the **native dnd5e dialogs**, subclassed, with one extra "Number of Attacks" part (−/+ buttons).
   * Weapons & co.: the native **Attack Roll** dialog (`MultiAttackRollDialog` extends `AttackRollConfigurationDialog`),
     titled "Multi Attack". The count sits right under the Situational Bonus. Ability, attack mode, ammunition,
     mastery, roll mode (chat visibility) and the Advantage / Normal / Disadvantage buttons are the native ones.
     The roll this dialog makes is attack #1. The other attacks reuse its choices: ability, mode, ammo, mastery,
     advantage mode and situational bonus.
   * Spells & limited-use items (leveled spell, uses, recharge, consumption targets): first the native **usage/cast**
     dialog (`MultiAttackUsageDialog` extends `ActivityUsageDialog`) with a "Multi Attack" box under Scaling, then
     the Attack Roll dialog without the count. If dnd5e decides no usage dialog is needed, the Attack Roll dialog
     asks for the count instead.
   * If 2+ tokens are targeted: one −/+ row per target instead of a single count, with a live total.
   * Item with several attack activities: the native activity choice dialog, limited to attack activities.
   * Number of attacks (1–15) is remembered per item (flag `dnd5e-multi-attack.count`).
3. Attacks are rolled through the native `AttackActivity#rollAttack` / `#rollDamage` APIs with dialogs and
   messages suppressed (so ammo consumption, roll bonuses, hooks, crit threshold, crit rules all stay native).
   A natural crit automatically rolls critical damage.
4. A single chat message of custom type `dnd5e-multi-attack.multiattack` is created with all rolls on it.
   Dice So Nice therefore throws all dice in **one** animation (configurable).

## Chat card layout

```
┌ [item icon] [activity icon]  Longsword            (native card header)
│  Mastery: Sap                                     (native supplement, weapons)
│  🏷 Melee · Weapon · Martial                       (native properties row)
│  ◎ Goblin 2/3 · Orc 1/2                           (targets, per-target hit counts)
│  [Disadvantage | Normal | Advantage]              (owner/GM: retroactive roll mode for all rows)
├──────────────────────────────────────────────────
│  1  [ ✓  18  (d20 13) ]  [ 9 ]        [☆][⤶]      (icon-row per attack)
│  2  [ ✗   7  (d20  2) ]  [ 6 ]        [☆][⤶]
│  3  [✓✓  25  (d20 20) ]  [ 17 ]       [★][⤶]
├──────────────────────────────────────────────────
│  Σ  Total damage (2/3 hit)            26
│  [Apply ▾]  native damage tray (resistances, multipliers, targeted/selected)
└
```

* `#` cell: colour = hit / miss / unknown; tooltip = target (+AC if visible). **Click** toggles a manual
  hit/miss override (owner/GM).
* To-hit / damage cells are the native compact roll buttons. Clicking one opens the native breakdown popover,
  sized to span the to-hit + damage cells and placed just below the row (above it if there is no room).
* `☆` (icon `fa-bolt`) toggles critical damage for that row (retroactive; extra dice rolled, original dice kept).
* `⤶` (icon `fa-burst`, neutral colour, as RSReforged uses for applying damage) applies that row's damage to the
  **currently selected** tokens (left click ×1).
* **Right-click a row** → Advantage / Normal / Disadvantage (row only), Toggle critical, Mark hit / miss /
  automatic, Assign target (multi-target), Apply ×½ / ×2 to selected.
* Total = sum of rows considered hits (manual override → crit/fumble → vs. target AC; rows with no target
  are counted and shown as "unknown").
* Bottom tray = native dnd5e damage application element, fed only with hit damage; with multiple
  targets each target receives only the rows aimed at it. Its multiplier buttons are
  ♥ (healing, ×−1), ♥½ (half healing, ×−½), 0, ¼, ½, 1, 2. The native tray shows "−1" for healing and has no
  half healing.
* **Applied damage is tracked** in `system.applied` (one record per application: source `row` or `tray`, rows,
  multiplier, and per actor the HP / temp / tempmax deltas actually caused).
  * Row applied (button or right-click, ×1 / ×½ / ×2 / healing / half healing): the row is greyed out, its
    crit and apply buttons are disabled (tooltip says what was applied to whom), and its right-click menu shows
    "Undo Damage" instead of crit / apply. Its damage leaves the total and the tray.
  * Tray Apply: applies the remaining hit rows and marks them applied. The tray stays open, Apply is disabled
    while nothing is left, and an Undo button undoes the last total application. Rows applied this way show
    "Undo Total Damage" in their menu.
  * Undo subtracts the recorded deltas from the actor's current HP (clamped to 0..max), so damage or healing
    from other sources in between is kept. Then the rows are freed.
  * Missed rows: crit and apply are disabled (right-click hides them too) until the row is marked as a hit.
    The total and the tray only ever count hit rows, so marking a miss as a hit adds it to both, and marking a
    hit as a miss removes it. A row that was already applied stays applied (and undoable) whatever its hit state.
  * Recording needs permission to update the message (author or GM). Others can still apply damage, but it is
    not tracked.
* Respects `attackRollVisibility`: players who may not see results get no AC-based hit/miss leakage.

## Retroactive changes — rules

* **Advantage/Disadvantage**: extra d20s are rolled once and stored in the roll (`options.multiAttackPool`);
  switching modes later re-uses the same dice (no fishing for rerolls). Elven Accuracy (3 dice), Halfling
  Lucky (reroll natural 1s) and minimum/maximum d20 values are honoured.
* **Critical**: crit damage is rolled with native crit rules; dice of the original damage roll are copied in
  so only the *extra* dice are new. Toggling back restores the original roll. Crit state follows the d20
  automatically (e.g. advantage reveals a 20) unless the row has a manual override.
* Only the message author or a GM can change a card (they own the message).

## File layout

| Path | Purpose |
|---|---|
| `module.json` | manifest, ChatMessage sub-type, scripts, styles, language |
| `scripts/main.mjs` | init/setup hooks, settings, context-menu hooks, API (`game.modules.get(id).api`) |
| `scripts/dialog.mjs` | configuration dialog |
| `scripts/roller.mjs` | performs the multi attack, builds the message |
| `scripts/message-data.mjs` | `MultiAttackMessageData` (extends dnd5e `RollMessageData`): render, actions, retroactive edits |
| `scripts/roll-utils.mjs` | advantage re-keeping, crit dice preservation, hit evaluation helpers |
| `scripts/damage-tray.mjs` | `<multi-attack-damage-application>` — native tray fed with hit damage per target |
| `templates/card.hbs`, `templates/dialog.hbs` | Handlebars templates |
| `styles/multi-attack.css` | minimal layout on top of native styles |
| `lang/en.json` | strings |

## Progress

Legend: ✅ done & verified · 🟡 implemented, needs in-game test · ⏳ to do · 💡 backlog


| # | Task | Status |
|---|---|---|
| 1 | Research dnd5e 6.1.2 / Foundry v14 / DSN APIs | ✅ Done |
| 2 | Manifest, sub-type registration, settings, language file | 🟡 Implemented, untested |
| 3 | Context menu entry on items (+ activity rows) for items with attack activities | 🟡 Implemented, untested |
| 4 | Configuration dialog (count ≤ 15, per-target split, activity/mode/ammo/mastery, adv, use item) | 🟡 Implemented, untested |
| 5 | Rolling via native activity APIs, single aggregated message, spell usage/upcast support | 🟡 Implemented, untested |
| 6 | Card: native header, mastery, properties, targets, `icon-row` rows `# / to hit / damage` | 🟡 Implemented, untested |
| 7 | Hit/miss evaluation per row (target AC, crit, fumble, manual override, visibility setting) | 🟡 Implemented, untested |
| 8 | Per-row apply to selected tokens + row context menu (×½, ×2) | 🟡 Implemented, untested |
| 9 | Total of hit damage + native damage tray (per-target hit damage) | 🟡 Implemented, untested |
| 10 | Retroactive advantage/disadvantage (card-wide and per row) with dice pool | 🟡 Implemented, untested |
| 11 | Retroactive critical with original dice kept; auto-crit follows d20 | 🟡 Implemented, untested |
| 12 | Dice So Nice: one throw on create (or attacks→damage sequence / attacks only / none), animate new dice on retroactive changes | 🟡 Implemented, untested |
| 13 | In-game testing (PC weapon, NPC feature, Scorching Ray upcast, ammo weapon, multi-target, player perms) | 🟡 Partly: loads, menu, dialog, 3-attack card and retroactive advantage verified 2026-12-08 on Zaldun; rest of the checklist open |
| 14 | UI: dialogs replaced by the native Attack Roll / cast dialogs + count part | ✅ Verified 2026-12-08: Shortsword (3 attacks, advantage, +2) and Scorching Ray (cast → 4 rays). Untested: per-target split, activity choice, Enter key |
| 16 | Compatibility check with rolling add-ons (RSReforged, Midi-QOL, Automated Animations, DAE...) | ⏳ To do 2026-12-09 |
| 15 | Optional ideas: "select hit targets" button, per-row reroll, macro API docs | 💡 Backlog |

## Open questions / decisions taken

* **Which features qualify?** The spec said "monster features only". Implemented as: *any item with an attack
  activity* — this naturally covers NPC features and also PC features such as Unarmed Strike, while excluding
  passive features. Easy to restrict to NPCs via the setting `restrictFeatures` if wanted.
* **Limit**: 15 attacks (setting `maxAttacks`, default 15).
* **Resource use**: not consumed by default for weapons (native rolling from the sheet also doesn't),
  consumed by default for leveled spells / limited-use items. Toggle in the dialog.
* **No targets**: rows count as hits ("unknown") so the total still means something; mark misses manually.

## Test checklist (for task 13)

- [ ] Module enables without console errors; settings visible.
- [ ] PC weapon (e.g. Longsword, Extra Attack): menu entry appears, 2 attacks, mastery + properties in header.
- [ ] Ranged weapon with ammunition: ammo decreases once per attack; ammo damage included.
- [ ] NPC feature with attack (e.g. Claw/Bite) and NPC weapon.
- [ ] Scorching Ray: "Use item" on, upcast to 3rd level → slot consumed, 4 rays rolled, usage card posted.
- [ ] Eldritch Blast (cantrip): no consumption, beams rolled.
- [ ] Item without attack (Magic Missile, Fireball): no menu entry.
- [ ] One target: per-row hit/miss vs AC; nat 20 → crit damage; nat 1 → miss.
- [ ] Several targets: per-target split in dialog, target pills show `hits/attacks`, tray applies only each target's hits.
- [ ] No target: rows "unknown" (dashed badge), counted in total, click badge toggles miss.
- [ ] Card-wide Adv/Normal/Dis: new d20s rolled once; switching back and forth re-uses them; totals update.
- [ ] Per-row right-click menu: adv/dis, crit, hit/miss/auto, target reassignment, apply ×1/×½/×2.
- [ ] Crit toggle: original damage dice kept, only extra dice new; toggling off restores; total recalculates.
- [ ] Per-row apply button damages selected tokens (resistances respected).
- [ ] Player-authored card: player can edit own card; other players cannot; GM can.
- [ ] attackRollVisibility = none: player sees no AC-based hit/miss.
- [ ] Blind / private roll modes: card shows `?` to others.
- [ ] Dice So Nice modes: all / sequence / attacks only / none.
