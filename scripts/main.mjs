import { MESSAGE_TYPE, MODULE_ID, TEMPLATES, TRAY_TAG, HARD_MAX_ATTACKS, loc } from "./constants.mjs";
import { createMessageDataClass } from "./message-data.mjs";
import { defineDamageTray } from "./damage-tray.mjs";
import { canMultiAttack, getAttackActivities, openMultiAttack } from "./dialog.mjs";
import { SPELL_RULES } from "./spell-rules.mjs";
import { performMultiAttack } from "./roller.mjs";
import { registerShortcut } from "./shortcut.mjs";
import { enableSubmenus } from "./context-menu.mjs";
import { findTemplate, templateLabel, templateOwner, templatesForItem } from "./templates.mjs";
import { registerCleanup } from "./cleanup.mjs";
import { registerSingleAttack } from "./single.mjs";
import { registerItemTooltip } from "./item-tooltip.mjs";

/* -------------------------------------------- */
/*  Init                                        */
/* -------------------------------------------- */

Hooks.once("init", () => {
  if ( game.system.id !== "dnd5e" ) return;

  registerSettings();
  // Hold M (rebindable) + click an item: Multi Attack.
  registerShortcut();
  // Templates of deleted items, macros of deleted templates.
  registerCleanup();
  // Plain attack uses: attack and damage rolled at once onto one compact card.
  registerSingleAttack();
  // Their item link's tooltip shows the description the native card would show (concealment, chat description).
  registerItemTooltip();

  // Chat message sub-type & its rendering.
  CONFIG.ChatMessage.dataModels[MESSAGE_TYPE] = createMessageDataClass();
  defineDamageTray();
  const TRAY_TYPES = CONFIG.ChatMessage.documentClass?.TRAY_TYPES;
  if ( Array.isArray(TRAY_TYPES) && !TRAY_TYPES.includes(TRAY_TAG) ) TRAY_TYPES.push(TRAY_TAG);

  foundry.applications.handlebars.loadTemplates([TEMPLATES.card, TEMPLATES.dialog, TEMPLATES.extras, TEMPLATES.features,
    TEMPLATES.templateSelect]);

  // Public API: game.modules.get("dnd5e-multi-attack").api
  game.modules.get(MODULE_ID).api = {
    /** Open the dialog for an item or attack activity. */
    open: openMultiAttack,
    /** Open the dialog with a saved template: api.openTemplate(actor or its uuid, template id or name). */
    openTemplate,
    /** Roll without dialog: api.roll(activity, { assignments: [0, 0, null], advantageMode: 1 }). */
    roll: performMultiAttack,
    canMultiAttack,
    getAttackActivities,
    /** Spells with several attacks of their own, by identifier: api.spellRules["my-spell"] = { count: ({ scaling }) => 2 }. */
    spellRules: SPELL_RULES
  };
});

/* -------------------------------------------- */

/**
 * Open Multi Attack with a saved template (what a template's hotbar macro calls).
 * Templates of an unlinked token are saved on its base actor: when one of that actor's tokens is selected, the attack
 * is made by that token.
 * @param {Actor5e|string} actorRef     The actor, or its UUID.
 * @param {string} templateRef          Template id or name.
 * @returns {Promise<ChatMessage5e|null|void>}
 */
async function openTemplate(actorRef, templateRef) {
  let actor = (typeof actorRef === "string") ? await fromUuid(actorRef) : actorRef;
  if ( actor instanceof TokenDocument ) actor = actor.actor;
  if ( !(actor instanceof Actor) ) {
    ui.notifications.warn("MULTIATTACK.Templates.MacroNoActor", { localize: true });
    return;
  }
  if ( typeof actorRef === "string" ) {
    const owner = templateOwner(actor);
    actor = canvas.tokens?.controlled.map(t => t.actor).find(a => a && (templateOwner(a) === owner)) ?? actor;
  }
  const template = findTemplate(actor, templateRef);
  if ( !template ) {
    ui.notifications.warn("MULTIATTACK.Templates.MacroNoTemplate", { localize: true });
    return;
  }
  const main = actor.items.get(template.item);
  if ( !main ) {
    ui.notifications.warn(loc("MULTIATTACK.Templates.MissingItem", { name: template.name }));
    return;
  }
  return openMultiAttack(main, { config: { activity: template.activity, template } });
}

/* -------------------------------------------- */

function registerSettings() {
  game.settings.register(MODULE_ID, "singleAutoRoll", {
    name: "MULTIATTACK.Settings.SingleAutoRoll.Name",
    hint: "MULTIATTACK.Settings.SingleAutoRoll.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: true
  });
  game.settings.register(MODULE_ID, "maxAttacks", {
    name: "MULTIATTACK.Settings.MaxAttacks.Name",
    hint: "MULTIATTACK.Settings.MaxAttacks.Hint",
    scope: "world",
    config: true,
    type: new foundry.data.fields.NumberField({ integer: true, min: 1, max: HARD_MAX_ATTACKS, initial: 15 })
  });
  game.settings.register(MODULE_ID, "restrictFeatures", {
    name: "MULTIATTACK.Settings.RestrictFeatures.Name",
    hint: "MULTIATTACK.Settings.RestrictFeatures.Hint",
    scope: "world",
    config: true,
    type: Boolean,
    default: false
  });
  game.settings.register(MODULE_ID, "diceSoNice", {
    name: "MULTIATTACK.Settings.Dice.Name",
    hint: "MULTIATTACK.Settings.Dice.Hint",
    scope: "client",
    config: true,
    type: String,
    choices: {
      all: "MULTIATTACK.Settings.Dice.All",
      sequence: "MULTIATTACK.Settings.Dice.Sequence",
      attack: "MULTIATTACK.Settings.Dice.Attack",
      none: "MULTIATTACK.Settings.Dice.None"
    },
    default: "all"
  });
}

/* -------------------------------------------- */
/*  Context menus                               */
/* -------------------------------------------- */

const menuEntry = onClick => ({
  label: "MULTIATTACK.Title",
  icon: '<i class="fa-solid fa-swords fa-fw"></i>',
  group: "action",
  onClick
});

// Item rows on actor sheets (characters & NPCs).
Hooks.on("dnd5e.getItemContextOptions", (item, menuItems) => {
  if ( !canMultiAttack(item) ) return;
  const entries = [menuEntry(() => openMultiAttack(item))];

  // "MA Templates" submenu: the actor's templates that use this item, each opening its configured Multi Attack.
  const templates = templatesForItem(item);
  if ( templates.length && ui.context?.menuItems === menuItems ) {
    enableSubmenus(ui.context);
    entries.push({
      label: "MULTIATTACK.Templates.Menu",
      icon: '<i class="fa-solid fa-layer-group fa-fw"></i>',
      group: "action",
      submenu: () => templates.map(template => ({
        label: templateLabel(item.actor, template),
        icon: "fa-solid fa-swords",
        onClick: () => {
          const main = item.actor.items.get(template.item);
          if ( main ) openMultiAttack(main, { config: { activity: template.activity, template } });
          else ui.notifications.warn(loc("MULTIATTACK.Templates.MissingItem", { name: template.name }));
        }
      }))
    });
  }

  // Put them right after "Display Card" when possible, otherwise at the end.
  const index = menuItems.findIndex(m => m.label === "DND5E.DisplayCard");
  if ( index >= 0 ) menuItems.splice(index + 1, 0, ...entries);
  else menuItems.push(...entries);
});

// Individual activity rows (e.g. an item with several attack activities).
Hooks.on("dnd5e.getItemActivityContext", (activity, target, menuItems) => {
  if ( !activity?.item || !canMultiAttack(activity.item) ) return;
  if ( !getAttackActivities(activity.item).some(a => a.id === activity.id) ) return;
  menuItems.push(menuEntry(() => openMultiAttack(activity)));
});

Hooks.once("ready", () => {
  if ( game.system.id !== "dnd5e" ) return;
  if ( !foundry.utils.isNewerVersion(game.system.version, "6.0.99") ) {
    console.warn(`${MODULE_ID} | ${loc("MULTIATTACK.Title")} was built for dnd5e 6.1+; found ${game.system.version}.`);
  }
});
