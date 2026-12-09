# [DnD5e] Multi Attack

A Foundry VTT module for the **dnd5e** system. It rolls several attacks at once (Extra Attack, monster Multiattack,
Scorching Ray, Eldritch Blast…) into **one chat card**: every to-hit and damage roll, hit or miss per attack, damage
application per attack or in total, and retroactive advantage / critical changes.

- **Foundry VTT:** v14
- **dnd5e:** 6.1+
- **Optional:** Dice So Nice (one throw per card), Automated Animations (one animation per card)

## Installation

The module is not listed in Foundry's add-on browser. Install it from its manifest:

1. In Foundry's setup screen, open **Add-on Modules → Install Module**.
2. Paste this URL into **Manifest URL** and click **Install**:

   ```
   https://github.com/JBryskiewicz/dnd5e-multi-attack/releases/latest/download/module.json
   ```

3. Enable **[DnD5e] Multi Attack** in your world's module settings.

Foundry checks the same URL for updates.

## Use

- Right-click an item with an attack (weapon, attack spell, NPC feature) on a character or NPC sheet →
  **Multi Attack**. It's also on the right-click menu of an individual attack activity.
- **Shortcut:** hold **M** and click the item (its row, an attack activity or a favorite) to open Multi Attack directly.
  Rebind it in **Configure Controls** → "Multi Attack (hold + click item)".
- **Weapons:** the native Attack Roll dialog opens with an extra **Number of Attacks** field (− / +).
  With 2+ targeted tokens you get one row per target instead.
- **Spells and limited-use items:** the native cast dialog opens with the same field (spell level, slot
  consumption…), then the Attack Roll dialog.
- **The card:**
  - Click a row number to mark it hit or miss. Right-click a row for advantage, critical, hit/miss, target and apply options.
  - The bolt toggles critical damage. The burst applies that row's damage to the selected tokens.
  - The tray at the bottom applies all hits (with multipliers, healing and half healing). Applied damage can be undone.
- **Attack configuration:** the gear button next to Number of Attacks opens a panel with one row per attack.
  Drag rows to set the order the attacks are rolled and listed in, and give single attacks advantage or
  disadvantage. With several targets, each row also has a target picker. Once any attack has its own setting, the dialog shows a single **Roll** button.
  Templates save the order. To save the per-attack advantage setup too, turn on the save button in the
  panel's header (gold while on) before saving or updating the template.
- **Template macros:** load a saved template in the dialog, open its **⋮** menu and choose **Create hotbar macro**.
  The macro opens Multi Attack with that template. For a monster, it attacks with the selected token.
  Dragging an item to the hotbar still creates the normal dnd5e macro.

## Settings

- **Maximum Attacks:** upper limit per Multi Attack (default 15).
- **Features Only on NPCs:** only offer Multi Attack on feature items owned by NPCs.
- **Dice So Nice Animation:** which dice are thrown when the card is created.

## Releasing (maintainers)

Publish a GitHub release with a tag like `v1.0.1`. The `Release` workflow then:
- sets `version`, `manifest` and `download` in `module.json`;
- builds `module.zip`;
- attaches both files to the release.

## License

[MIT](LICENSE)
