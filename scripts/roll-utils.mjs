/**
 * Helpers that manipulate already-evaluated rolls so the card can be changed retroactively
 * without "fishing" for new results: extra dice are rolled once and stored on the roll.
 */

/**
 * Change the advantage mode of an evaluated attack roll in place.
 *
 * All d20 results ever rolled for this attack are kept in `roll.options.multiAttackPool`, so switching
 * back and forth between modes re-uses the same dice. Only missing dice are rolled.
 *
 * @param {D20Roll} roll   Evaluated attack roll (mutated).
 * @param {number} mode    One of CONFIG.Dice.D20Roll.ADV_MODE.
 * @returns {Promise<Roll[]>}  Newly rolled dice (for Dice So Nice), empty when nothing new was needed.
 */
export async function setAdvantageMode(roll, mode) {
  const die = roll.d20;
  if ( !die?.isValid ) return [];
  const ADV = CONFIG.Dice.D20Roll.ADV_MODE;

  // Build the pool the first time from the dice that are already on the roll.
  const pool = roll.options.multiAttackPool ??= {
    slots: die.results.filter(r => !r.rerolled).map(r => r.result),
    rerolled: die.results.filter(r => r.rerolled).map(r => ({ ...r }))
  };

  const needed = mode === ADV.NORMAL ? 1
    : ((mode === ADV.ADVANTAGE) && die.options.elvenAccuracy ? 3 : 2);

  const created = [];
  const rollOne = async () => {
    const r = await new Roll("1d20").evaluate({ allowInteractive: false });
    created.push(r);
    return r.total;
  };

  while ( pool.slots.length < needed ) {
    let value = await rollOne();
    // Halfling Lucky: re-roll a natural 1 once.
    if ( die.options.halflingLucky && (value === 1) ) {
      pool.rerolled.push({ result: 1, active: false, rerolled: true });
      value = await rollOne();
    }
    const { minimum, maximum } = die.options;
    if ( Number.isFinite(minimum) ) value = Math.max(value, minimum);
    if ( Number.isFinite(maximum) ) value = Math.min(value, maximum);
    pool.slots.push(value);
  }

  const used = pool.slots.slice(0, needed);
  let keep = 0;
  if ( mode === ADV.ADVANTAGE ) keep = used.indexOf(Math.max(...used));
  else if ( mode === ADV.DISADVANTAGE ) keep = used.indexOf(Math.min(...used));

  die.results = [
    ...pool.rerolled.map(r => ({ ...r })),
    ...used.map((result, i) => i === keep ? { result, active: true } : { result, active: false, discarded: true })
  ];
  die.number = needed;
  die.modifiers = die.modifiers.filter(m => !/^(adv|dis|kh|kl)/.test(m));
  if ( needed > 1 ) die.modifiers.push(mode === ADV.ADVANTAGE ? "kh" : "kl");
  die.options.advantageMode = mode;
  roll.options.advantageMode = mode;

  refreshTotal(roll);
  return created;
}

/* -------------------------------------------- */

/**
 * Copy the active dice results of one roll into the matching dice of another, so that a re-roll
 * (e.g. converting to a critical hit) keeps the dice that were already rolled and only adds new ones.
 * Dice are matched by position and number of faces.
 *
 * @param {Roll} source  The roll whose results should be kept.
 * @param {Roll} target  The newly evaluated roll (mutated).
 */
export function preserveDice(source, target) {
  if ( !source || !target ) return;
  const sDice = source.dice;
  const tDice = target.dice;
  for ( let i = 0; i < Math.min(sDice.length, tDice.length); i++ ) {
    const s = sDice[i];
    const t = tDice[i];
    if ( s.faces !== t.faces ) continue;
    const kept = s.results.filter(r => r.active);
    const n = Math.min(kept.length, t.results.length);
    for ( let j = 0; j < n; j++ ) t.results[j] = { ...kept[j] };
  }
  refreshTotal(target);
}

/* -------------------------------------------- */

/**
 * Recalculate the cached formula & total of an evaluated roll after its dice were modified.
 * @param {Roll} roll
 */
export function refreshTotal(roll) {
  roll.resetFormula();
  if ( roll._evaluated ) roll._total = roll._evaluateTotal();
}

/* -------------------------------------------- */

/**
 * Show dice with Dice So Nice (if installed and enabled) without creating a message.
 * @param {Roll[]} rolls
 * @param {object} [options]
 * @param {string[]|null} [options.whisper]
 * @param {boolean} [options.blind]
 * @returns {Promise<void>}
 */
export async function showDice(rolls, { whisper=null, blind=false }={}) {
  if ( !game.dice3d || !rolls?.length ) return;
  try {
    await Promise.all(rolls.map(r => game.dice3d.showForRoll(r, game.user, true, whisper?.length ? whisper : null, blind)));
  } catch(err) {
    console.warn("dnd5e-multi-attack | Dice So Nice animation failed", err);
  }
}

/* -------------------------------------------- */

/**
 * Run a roll without Automated Animations reacting to it, so a whole card plays a single animation.
 *
 * Automated Animations skips any activity whose chat flavor contains "[noaa]". The marker is added to the
 * activity in memory only (never saved) for the duration of the callback, then removed.
 *
 * @template T
 * @param {Activity} activity
 * @param {() => Promise<T>} fn
 * @returns {Promise<T>}
 */
export async function withoutAutoAnimations(activity, fn) {
  const description = activity?.description;
  if ( !game.modules.get("autoanimations")?.active || !description
    || description.chatFlavor?.includes("[noaa]") ) return fn();
  const original = description.chatFlavor;
  description.chatFlavor = `${original ?? ""} [noaa]`;
  try {
    return await fn();
  } finally {
    description.chatFlavor = original;
  }
}
