/**
 * Spells that make several attacks (or hits) on their own, by dnd5e identifier.
 *
 * count: number of attacks for a cast, given the actor and the levels it was upcast by (`scaling`).
 * damageOnly: the spell has no attack roll and always hits (Magic Missile); each hit rolls its damage.
 *
 * Exposed as `game.modules.get("dnd5e-multi-attack").api.spellRules`, so a world can add its own spells:
 *   api.spellRules["my-spell"] = { count: ({ scaling }) => 2 + scaling };
 */
export const SPELL_RULES = {
  "eldritch-blast": { count: ({ actor }) => 1 + [5, 11, 17].filter(level => casterLevel(actor) >= level).length },
  "scorching-ray": { count: ({ scaling }) => 3 + scaling },
  "steel-wind-strike": { count: () => 5 },
  "magic-missile": { count: ({ scaling }) => 3 + scaling, damageOnly: true }
};

/**
 * Level used for cantrip scaling: character level, or an NPC's spellcasting level (CR when it has none).
 * @param {Actor5e} actor
 * @returns {number}
 */
function casterLevel(actor) {
  const details = actor?.system.details ?? {};
  if ( actor?.type === "character" ) return details.level ?? 0;
  return details.spellLevel || Math.max(0, Math.floor(details.cr ?? 0));
}

/**
 * The rule of a spell, if it has one.
 * @param {Item5e} item
 * @returns {{ count: Function, damageOnly?: boolean }|null}
 */
export function spellRule(item) {
  if ( item?.type !== "spell" ) return null;
  return SPELL_RULES[item.system.identifier] ?? null;
}

/**
 * Number of attacks of a rule spell for a cast.
 * @param {Item5e} item
 * @param {number} [scaling=0]  Levels above the spell's level.
 * @returns {number|null}       Null when the spell has no rule.
 */
export function spellCount(item, scaling=0) {
  const rule = spellRule(item);
  if ( !rule ) return null;
  const count = Number(rule.count({ actor: item.actor, item, scaling: Math.max(0, scaling || 0) }));
  return Number.isFinite(count) ? Math.max(1, Math.floor(count)) : null;
}
