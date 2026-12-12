export const MODULE_ID = "dnd5e-multi-attack";
export const MESSAGE_TYPE = `${MODULE_ID}.multiattack`;
export const TEMPLATES = {
  card: `modules/${MODULE_ID}/templates/card.hbs`,
  rsrRow: `modules/${MODULE_ID}/templates/rsr-row.hbs`,
  rsrBlock: `modules/${MODULE_ID}/templates/rsr-block.hbs`,
  dialog: `modules/${MODULE_ID}/templates/dialog.hbs`,
  extras: `modules/${MODULE_ID}/templates/extras.hbs`,
  features: `modules/${MODULE_ID}/templates/features.hbs`,
  templateSelect: `modules/${MODULE_ID}/templates/template-select.hbs`,
  rollCompact: "systems/dnd5e/templates/chat/parts/roll-compact.hbs"
};
export const TRAY_TAG = "multi-attack-damage-application";
/** The tray under an RSReforged damage or healing section (rsr-style.mjs). */
export const RSR_TRAY_TAG = "multi-attack-rsr-damage-application";

/** Absolute hard cap regardless of the setting. */
export const HARD_MAX_ATTACKS = 30;

/**
 * Damage application "multiplier" that means: grant the damage total as temporary hit points (Actor5e#applyTempHP,
 * which keeps the higher of the current and the new value). Not a real multiplier: it never reaches applyDamage.
 */
export const TEMP_HP_MULTIPLIER = -99;

/**
 * Shorthand for a module setting.
 * @param {string} key
 * @returns {*}
 */
export function setting(key) {
  return game.settings.get(MODULE_ID, key);
}

/**
 * Localize helper.
 * @param {string} key
 * @param {object} [data]
 * @returns {string}
 */
export function loc(key, data) {
  return data ? game.i18n.format(key, data) : game.i18n.localize(key);
}
