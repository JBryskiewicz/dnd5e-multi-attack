import { MODULE_ID } from "./constants.mjs";
import { canMultiAttack, getAttackActivities, openMultiAttack } from "./dialog.mjs";

/**
 * Hold a key (M by default, rebindable in Configure Controls) and click an item to open Multi Attack instead of
 * using the item normally. Works on item rows, activity rows and the character sheet's favorites.
 */

const KEYBINDING = "multiAttackClick";

/** Clickable elements that use an item or activity on dnd5e sheets. */
const USE_SELECTOR = '[data-action="use"], [data-action="activity-use"], [data-action="useFavorite"]';

/**
 * Register the keybinding (during init) and the click listener.
 */
export function registerShortcut() {
  game.keybindings.register(MODULE_ID, KEYBINDING, {
    name: "MULTIATTACK.Keybinding.Name",
    hint: "MULTIATTACK.Keybinding.Hint",
    editable: [{ key: "KeyM" }],
    // Only held while clicking: never consume the key, so other uses of it keep working.
    onDown: () => false,
    onUp: () => false,
    precedence: CONST.KEYBINDING_PRECEDENCE.NORMAL
  });
  // Capture phase: decide before the sheet's own click handler uses the item.
  document.addEventListener("click", onClick, { capture: true });
}

/**
 * Is the Multi Attack key (with its modifiers, if any) held right now?
 * @returns {boolean}
 */
function isHeld() {
  const keyboard = game.keyboard;
  if ( !keyboard?.downKeys ) return false;
  const bindings = game.keybindings.get(MODULE_ID, KEYBINDING) ?? [];
  return bindings.some(b => b.key && keyboard.downKeys.has(b.key)
    && (b.modifiers ?? []).every(m => keyboard.isModifierActive?.(m)));
}

/**
 * The item or attack activity a click on a sheet would use.
 * @param {HTMLElement} trigger
 * @returns {Item5e|Activity|null}
 */
function subjectOf(trigger) {
  const app = foundry.applications.instances.get(trigger.closest(".application")?.id);
  const actor = app?.actor ?? app?.document;
  if ( !(actor instanceof Actor) ) return null;

  // Favorites: a (relative) uuid of an item or activity.
  let item = null;
  let activity = null;
  const favoriteId = trigger.closest("[data-favorite-id]")?.dataset.favoriteId;
  if ( (trigger.dataset.action === "useFavorite") && favoriteId ) {
    const favorite = fromUuidSync(favoriteId, { relative: actor, strict: false });
    if ( favorite instanceof Item ) item = favorite;
    else if ( favorite?.item ) {
      activity = favorite;
      item = favorite.item;
    }
  } else {
    item = actor.items.get(trigger.closest("[data-item-id]")?.dataset.itemId);
    const activityId = (trigger.dataset.action === "activity-use")
      ? trigger.closest("[data-activity-id]")?.dataset.activityId : null;
    if ( item && activityId ) activity = item.system.activities?.get(activityId) ?? null;
  }
  if ( !item || !canMultiAttack(item) ) return null;

  // A specific activity must be one Multi Attack can roll; otherwise the item lets the user choose.
  if ( activity ) return getAttackActivities(item).some(a => a.id === activity.id) ? activity : null;
  return item;
}

/**
 * Open Multi Attack instead of using the item when the key is held.
 * @param {PointerEvent} event
 */
function onClick(event) {
  if ( (event.button !== 0) || !isHeld() ) return;
  const trigger = event.target.closest?.(USE_SELECTOR);
  if ( !trigger ) return;
  const subject = subjectOf(trigger);
  if ( !subject ) return; // Not something Multi Attack can roll: the normal use goes ahead.
  event.preventDefault();
  event.stopImmediatePropagation();
  openMultiAttack(subject);
}
