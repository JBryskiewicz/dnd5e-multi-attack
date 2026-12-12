import { loc } from "./constants.mjs";
import { damageActivity, riderLimit } from "./features.mjs";
import { preserveDice, withoutAutoAnimations } from "./roll-utils.mjs";

/**
 * Extra damage planned in the attack configuration (Sneak Attack on attack 2, Hunter's Mark on every attack...).
 *
 * A row's `plan` lists the features chosen for it. Planned damage is added while the attack hits and set aside
 * (`off`, its dice kept) while it misses, so marking a miss as a hit afterwards adds it without another click.
 * A feature with `moveOnMiss` goes to the next attack that hits instead, and comes back when its own attack is
 * marked as a hit. Riders added on the card itself (`auto` false) are never touched: changing a feature's extra damage
 * on the card drops its plan (`dropPlan`).
 */

/**
 * Is a row's damage critical (manual override, otherwise from the d20)?
 * @param {object} row
 * @param {Roll[]} rolls
 * @returns {boolean}
 */
export function isRowCritical(row, rolls) {
  if ( row.critical ) return row.critical === "crit";
  return Number.isInteger(row.attack) && (rolls[row.attack]?.isCritical === true);
}

/**
 * Does a row hit? As the card evaluates it, with the targets' AC known.
 * @param {object} row
 * @param {Roll[]} rolls
 * @param {TargetDescriptor5e[]} targets
 * @returns {boolean}
 */
export function rowHits(row, rolls, targets) {
  if ( row.voided ) return false;
  if ( row.hit ) return row.hit === "hit";
  if ( row.attack === null ) return true;
  const roll = rolls[row.attack];
  if ( !roll ) return true;
  if ( roll.isFumble ) return false;
  if ( roll.isCritical ) return true;
  const target = targets?.[row.target];
  if ( !target ) return true;
  return (target.ac === null) ? false : (roll.total >= target.ac);
}

/**
 * Add or set aside the planned extra damage of every row. Mutates the rows.
 * @param {object[]} rows
 * @param {object} options
 * @param {Roll[]} options.rolls
 * @param {TargetDescriptor5e[]} options.targets
 * @param {object[]} options.features          The card's attached features.
 * @param {(index: number) => boolean} [options.frozen]  Rows whose damage was applied: left as they are.
 */
export function resolvePlannedRiders(rows, { rolls, targets, features, frozen=() => false }) {
  features.forEach((feature, f) => {
    const planned = rows.flatMap((row, i) => (row.plan?.includes(f) ? [i] : []));
    if ( !planned.length ) return;
    const riderOf = row => row.riders?.find(r => r.feature === f);
    const isManual = row => !!riderOf(row) && !riderOf(row).auto;
    // Room left: frozen rows and riders added on the card keep theirs.
    let room = riderLimit({ riderMode: feature.riderMode ?? "uses", uses: feature.uses });
    rows.forEach((row, i) => {
      const rider = riderOf(row);
      if ( rider && !rider.off && (!rider.auto || frozen(i)) ) room--;
    });
    const hits = rows.map((row, i) => !frozen(i) && rowHits(row, rolls, targets));
    const plannedSet = new Set(planned);
    const wanted = new Set();
    for ( const p of planned ) {
      if ( room <= 0 ) break;
      if ( frozen(p) || isManual(rows[p]) ) continue;
      let to = hits[p] ? p : -1;
      if ( (to < 0) && feature.moveOnMiss ) to = rows.findIndex((row, q) => (q > p) && hits[q] && !plannedSet.has(q)
        && !wanted.has(q) && !isManual(row));
      if ( to < 0 ) continue;
      wanted.add(to);
      room--;
    }
    rows.forEach((row, i) => {
      if ( frozen(i) || isManual(row) ) return;
      const rider = riderOf(row);
      if ( wanted.has(i) ) {
        if ( rider ) rider.off = false;
        else (row.riders ??= []).push({ feature: f, damage: [], critDamage: [], auto: true, off: false });
      }
      else if ( rider ) rider.off = true;
    });
  });
}

/**
 * Forget the plan of a feature: its planned riders in effect become ordinary ones, the others are removed.
 * @param {object[]} rows
 * @param {number} feature
 */
export function dropPlan(rows, feature) {
  for ( const row of rows ) {
    if ( row.plan?.includes(feature) ) row.plan = row.plan.filter(f => f !== feature);
    if ( !row.riders?.some(r => (r.feature === feature) && r.auto) ) continue;
    row.riders = row.riders.filter(r => (r.feature !== feature) || !r.off);
    for ( const r of row.riders ) if ( r.feature === feature ) r.auto = false;
  }
}

/**
 * Roll the extra damage the riders in effect still need for their row's critical state, keeping the dice already
 * rolled for the other state. Mutates the rows; new rolls are appended to `rolls`.
 * @param {object[]} rows
 * @param {Roll[]} rolls
 * @param {object[]} features  The card's attached features.
 * @param {Map} [cache]        Feature index -> damage activity.
 */
export async function rollRiderDamage(rows, rolls, features, cache=new Map()) {
  for ( const row of rows ) {
    const crit = isRowCritical(row, rolls);
    const key = crit ? "critDamage" : "damage";
    const other = crit ? "damage" : "critDamage";
    for ( const rider of row.riders ?? [] ) {
      if ( rider.off || rider[key]?.length ) continue;
      if ( !cache.has(rider.feature) ) {
        const feature = features[rider.feature];
        let item = feature ? await fromUuid(feature.uuid) : null;
        // Upcast spells (Divine Smite with a level 2 slot): roll the damage of the scaled spell.
        if ( item && feature.scaling ) item = item.scaledClone(feature.scaling);
        cache.set(rider.feature, damageActivity(item));
      }
      const activity = cache.get(rider.feature);
      if ( !activity ) {
        ui.notifications.warn(loc("MULTIATTACK.Features.Missing", { name: features[rider.feature]?.name ?? "" }));
        continue;
      }
      const created = await withoutAutoAnimations(activity, () => activity.rollDamage({
        isCritical: crit
      }, { configure: false }, { create: false }));
      if ( !created?.length ) continue;
      const previous = (rider[other] ?? []).map(i => rolls[i]);
      // Riders with a choice of types (Sneak Attack: "same as the weapon") would get the first one (acid) without
      // the dialog: use the type of the attack's own damage, or the one chosen before for the other version.
      const weaponType = rolls[row.damage?.[0] ?? row.critDamage?.[0]]?.options.type;
      created.forEach((roll, i) => {
        preserveDice(previous[i], roll);
        const types = Array.from(roll.options.types ?? []);
        if ( types.length < 2 ) return;
        const wanted = previous[i]?.options.type ?? weaponType;
        if ( wanted && types.includes(wanted) ) roll.options.type = wanted;
      });
      rider[key] = created.map(roll => rolls.push(roll) - 1);
    }
  }
}
