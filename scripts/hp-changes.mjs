/**
 * Hit point changes made by applying damage, measured so they can be undone.
 * @typedef {object} HpChange
 * @property {string} actor    Actor uuid.
 * @property {string} name     Token or actor name.
 * @property {number} value    Delta of hp.value.
 * @property {number} temp     Delta of hp.temp.
 * @property {number} tempmax  Delta of hp.tempmax.
 */

/**
 * Run something that changes an actor's hit points and measure the change.
 * @param {Actor5e} actor
 * @param {() => Promise<void>} fn
 * @returns {Promise<HpChange>}
 */
export async function measureHp(actor, fn) {
  const read = () => {
    const hp = actor.system.attributes?.hp ?? {};
    return { value: hp.value ?? 0, temp: hp.temp ?? 0, tempmax: hp.tempmax ?? 0 };
  };
  const before = read();
  await fn();
  const after = read();
  return {
    actor: actor.uuid,
    name: actor.token?.name ?? actor.name,
    value: after.value - before.value,
    temp: after.temp - before.temp,
    tempmax: after.tempmax - before.tempmax
  };
}

/**
 * Did a change change anything?
 * @param {HpChange} change
 * @returns {boolean}
 */
export function hasHpChange(change) {
  return !!(change?.value || change?.temp || change?.tempmax);
}

/**
 * Restore the hit points some changes took or gave (actors the user owns).
 * @param {HpChange[]} changes
 */
export async function revertHpChanges(changes) {
  for ( const change of changes ) {
    const actor = await fromUuid(change.actor);
    const hp = actor?.system.attributes?.hp;
    if ( !hp || !actor.isOwner ) continue;
    const update = {};
    if ( change.tempmax ) update["system.attributes.hp.tempmax"] = (hp.tempmax ?? 0) - change.tempmax;
    const max = Math.max(0, (hp.max ?? 0) + ((hp.tempmax ?? 0) - (change.tempmax ?? 0)));
    if ( change.value ) update["system.attributes.hp.value"] = Math.clamp(hp.value - change.value, 0, max);
    if ( change.temp ) update["system.attributes.hp.temp"] = Math.max(0, (hp.temp ?? 0) - change.temp);
    if ( !foundry.utils.isEmpty(update) ) await actor.update(update);
  }
}
