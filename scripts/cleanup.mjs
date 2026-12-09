import { MODULE_ID } from "./constants.mjs";

/**
 * Cleanup of what Multi Attack would otherwise leave behind in a world:
 *  - templates that use an item that was deleted (the template goes with its main item; a deleted additional
 *    attack or feature is taken out of the template);
 *  - hotbar macros of templates (or actors) that no longer exist, and their hotbar slots.
 * Card data lives in its chat message and templates in an actor flag, so those go with their documents.
 */

const FLAG = "templates";

/* -------------------------------------------- */
/*  Templates                                   */
/* -------------------------------------------- */

/**
 * The attacks of a template in their default order, as source indices (0: the main item, 1+: additional attacks).
 * @param {import("./templates.mjs").MultiAttackTemplate} template
 * @returns {number[]}
 */
function naturalOrder(template) {
  return [
    ...Array(Math.max(0, Number(template.count) || 0)).fill(0),
    ...(template.extras ?? []).flatMap((e, i) => Array(Math.max(0, Number(e.count) || 0)).fill(i + 1))
  ];
}

/**
 * A template without the items that are gone from the actor.
 * @param {Actor5e} actor
 * @param {import("./templates.mjs").MultiAttackTemplate} template
 * @returns {import("./templates.mjs").MultiAttackTemplate|null}  The same object when nothing changed, null when its
 *                                                                main item is gone.
 */
export function pruneTemplate(actor, template) {
  const has = id => actor.items.has(id);
  if ( !has(template.item) ) return null;
  const extras = template.extras ?? [];
  const features = template.features ?? [];
  const kept = extras.map(e => has(e.id));
  const keptFeatures = features.filter(f => has(f.id));
  if ( kept.every(Boolean) && (keptFeatures.length === features.length) ) return template;

  // The order and the roll modes are per attack: drop the attacks of the removed additional weapons, renumber the rest.
  const remap = [0];
  let n = 0;
  kept.forEach((keep, i) => remap[i + 1] = keep ? ++n : null);
  const sequence = template.order?.length ? template.order : naturalOrder(template);
  const positions = sequence.map((_, i) => i).filter(i => Number.isInteger(remap[sequence[i]]));

  const pruned = { ...template, extras: extras.filter((_, i) => kept[i]), features: keptFeatures };
  const order = positions.map(i => remap[sequence[i]]);
  const natural = naturalOrder(pruned);
  if ( template.order?.length && order.some((v, i) => v !== natural[i]) ) pruned.order = order;
  else delete pruned.order;
  if ( Array.isArray(template.modes) ) pruned.modes = positions.map(i => template.modes[i] ?? 0);
  return pruned;
}

/**
 * Remove deleted items from an actor's templates.
 * @param {Actor5e} actor  A world actor (templates of unlinked tokens are their base actor's).
 * @returns {Promise<boolean>}  Was anything changed?
 */
export async function pruneTemplates(actor) {
  const templates = actor?.getFlag(MODULE_ID, FLAG);
  if ( !Array.isArray(templates) || !templates.length || !actor.isOwner ) return false;
  const pruned = templates.map(t => pruneTemplate(actor, t));
  if ( pruned.every((t, i) => t === templates[i]) ) return false;
  try {
    await actor.setFlag(MODULE_ID, FLAG, pruned.filter(Boolean));
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not clean up the templates of ${actor.name}`, err);
    return false;
  }
  return true;
}

/* -------------------------------------------- */
/*  Macros                                      */
/* -------------------------------------------- */

/**
 * Is this a template macro whose template (or actor) no longer exists?
 * Only macros that still call `openTemplate` count: one that was rewritten by hand is the user's own.
 * @param {Macro} macro
 * @returns {boolean}
 */
function isOrphaned(macro) {
  const data = macro.flags?.[MODULE_ID];
  if ( !data?.template || (typeof data.actor !== "string") ) return false;
  if ( !macro.command?.includes("openTemplate(") ) return false;
  // World actors only: anything else (a compendium, a token) cannot be checked reliably from here.
  if ( !data.actor.startsWith("Actor.") ) return false;
  const actor = game.actors.get(data.actor.slice(6));
  if ( !actor ) return true;
  return !(actor.getFlag(MODULE_ID, FLAG) ?? []).some(t => t.id === data.template);
}

/**
 * Delete template macros that lead nowhere. With a GM online, that GM deletes them all; otherwise everyone deletes
 * their own, and the rest goes the next time a GM (or their author) logs in.
 * Debounced: several changes in a row (a cleanup at login) make one sweep.
 */
export const sweepMacros = foundry.utils.debounce(() => deleteOrphanedMacros(), 250);

async function deleteOrphanedMacros() {
  const gm = game.users.activeGM;
  if ( gm && !gm.isSelf ) return;
  const ids = game.macros.filter(m => isOrphaned(m) && (gm ? true : m.isAuthor)).map(m => m.id);
  if ( !ids.length ) return;
  try {
    await Macro.implementation.deleteDocuments(ids);
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not delete orphaned template macros`, err);
  }
}

/**
 * Free the user's hotbar slots that still point at a deleted template macro (core leaves them taken).
 * Only for users who are online when the macro is deleted: afterwards the slot cannot be told from any other.
 * @param {string} macroId
 */
async function freeHotbarSlots(macroId) {
  for ( const [slot, id] of Object.entries(game.user.hotbar ?? {}) ) {
    if ( id === macroId ) await game.user.assignHotbarMacro(null, Number(slot));
  }
}

/* -------------------------------------------- */
/*  Hooks                                       */
/* -------------------------------------------- */

/**
 * Register the cleanup. Call once, at init.
 */
export function registerCleanup() {
  // An item was deleted from a world actor: the client that deleted it fixes that actor's templates.
  Hooks.on("deleteItem", (item, options, userId) => {
    const actor = item.parent;
    if ( (userId !== game.user.id) || !(actor instanceof Actor) || actor.isToken || actor.pack ) return;
    pruneTemplates(actor);
  });

  // Templates changed (one was deleted, by hand or by the cleanup above) or their actor is gone: their macros follow.
  Hooks.on("updateActor", (actor, changed) => {
    if ( changed.flags?.[MODULE_ID] ) sweepMacros();
  });
  Hooks.on("deleteActor", actor => {
    if ( actor.getFlag(MODULE_ID, FLAG)?.length ) sweepMacros();
  });

  Hooks.on("deleteMacro", macro => {
    if ( macro.flags?.[MODULE_ID]?.template ) freeHotbarSlots(macro.id);
  });

  // What was left behind while nobody could clean it up (older versions, nobody with permission online).
  Hooks.once("ready", async () => {
    if ( game.system.id !== "dnd5e" ) return;
    if ( game.users.activeGM?.isSelf ) {
      for ( const actor of game.actors ) {
        if ( actor.getFlag(MODULE_ID, FLAG)?.length ) await pruneTemplates(actor);
      }
    }
    sweepMacros();
  });
}
