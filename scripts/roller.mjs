import { MESSAGE_TYPE, MODULE_ID, loc, setting } from "./constants.mjs";
import { showDice, withoutAutoAnimations } from "./roll-utils.mjs";
import { describeFeature, refundDeltas, setCast, spendFeature, spendFeatures } from "./features.mjs";
import { resolvePlannedRiders, rollRiderDamage } from "./riders.mjs";

/**
 * @typedef MultiAttackConfig
 * @property {(number|null)[]} assignments  One entry per attack: index into the captured targets, or null.
 * @property {string} [ability]
 * @property {string} [attackMode]
 * @property {string} [ammunition]          Ammunition item id.
 * @property {string} [mastery]
 * @property {number} [advantageMode]       CONFIG.Dice.D20Roll.ADV_MODE value forced on every attack. When omitted,
 *                                          the actor's advantage / disadvantage flags decide, as natively.
 * @property {number[]} [advantageModes]    Roll mode per attack of the main item (overrides `advantageMode`).
 * @property {string[][]} [riderPlans]      Per attack of the main item: uuids of the attached features whose extra
 *                                          damage is planned for it (attack configuration).
 * @property {(number|null)[]} [order]      Order of the rows on the card: per attack, null for the main item or the
 *                                          index of an additional attack in `extras`.
 * @property {string} [situational]         Situational bonus added to every attack roll.
 * @property {string} [rollMode]            Chat visibility of the card (CONFIG.ChatMessage.modes key).
 * @property {boolean} [use=false]          Run the native activity usage first (consumption, upcasting...).
 * @property {ChatMessage} [origin]         Usage message when the usage already happened (dialog flow).
 * @property {number} [scaling]             Scaling of that usage.
 * @property {D20Roll} [firstRoll]          Already evaluated first attack (from the attack roll dialog).
 * @property {TargetDescriptor5e[]} [targets]  Targets captured when the dialog opened.
 * @property {(import("./features.mjs").AttachedFeature|{uuid: string, uses?: number, riderMode?: string, slot?: string}|string)[]} [features]
 *   Features attached to the attack. Their uses are spent (without a usage card) and shown on the card.
 */

/**
 * Normalize attached features given through the API (uuid strings or partial objects).
 * @param {Actor5e} actor
 * @param {Array} features
 * @returns {Promise<import("./features.mjs").AttachedFeature[]>}
 */
async function normalizeFeatures(actor, features=[]) {
  const list = [];
  for ( const entry of features ) {
    const data = typeof entry === "string" ? { uuid: entry } : entry;
    if ( ("limited" in data) && ("name" in data) ) {
      list.push(data);
      continue;
    }
    const item = await fromUuid(data.uuid);
    if ( !item || (item.actor !== actor) ) continue;
    const feature = describeFeature(item, data.activity);
    if ( feature.castOptions && data.slot ) setCast(feature, data.slot);
    if ( feature.limited && (data.uses !== undefined) ) feature.uses = Math.max(1, Number(data.uses) || 1);
    if ( feature.riderMode && ["uses", "every"].includes(data.riderMode) ) feature.riderMode = data.riderMode;
    if ( data.moveOnMiss !== undefined ) feature.moveOnMiss = !!data.moveOnMiss;
    list.push(feature);
  }
  return list;
}

/**
 * The activity to roll with after a (possibly upcast) usage.
 * @param {AttackActivity} activity
 * @param {ActivityUsageResults|null} usage
 * @returns {{ rollActivity: AttackActivity, origin: ChatMessage|null, scaling: number }}
 */
export function resolveUsage(activity, usage) {
  const origin = usage?.message ?? null;
  const scaling = origin?.system?.scaling ?? 0;
  const rollActivity = scaling
    ? (activity.item.scaledClone(scaling).system.activities.get(activity.id) ?? activity)
    : activity;
  return { rollActivity, origin, scaling };
}

/**
 * @typedef MultiAttackExtra
 * An additional weapon, spell or feature rolled on the same card (dual wielding, War Magic...).
 * @property {string} uuid        Item uuid.
 * @property {string} activity    Id of its attack activity.
 * @property {number} count       Number of attacks.
 * @property {string} [mode]      Attack mode (oneHanded, offhand, thrown...).
 * @property {string} [slot]      Spells: how it is paid for ("none", "free" or a spell slot key).
 * @property {number} [scaling]   Spells: levels above the spell's level.
 * @property {boolean} [limited]  Other items: each attack spends a use or charge.
 * @property {number|null} [target]  Index of the target.
 * @property {number[]} [advantageModes]  Roll mode per attack (overrides the main item's).
 * @property {string[][]} [riderPlans]    Per attack: uuids of the features whose extra damage is planned for it.
 * @property {(number|null)[]} [rowTargets]  Target per attack, where it is not `target`.
 */

/**
 * Does using this activity consume something (a spell slot, uses, charges, ammunition...)? Then the native usage
 * runs first. Only what the activity itself consumes counts: a weapon's charges spent by its other activities
 * (Undulating Blade's spells) don't make its attacks limited.
 * @param {Item5e} item
 * @param {Activity} activity
 * @returns {boolean}
 */
export function isLimited(item, activity) {
  if ( activity.requiresSpellSlot && activity.consumption?.spellSlot && (item.system.level > 0) ) return true;
  if ( activity.consumption?.targets?.some(t => !t.hasZeroCost?.()) ) return true;
  if ( activity.uses?.max ) return true;
  return false;
}

/**
 * Roll a number of attacks with an attack activity and post a single aggregated chat card.
 * @param {AttackActivity} activity
 * @param {MultiAttackConfig&{extras?: MultiAttackExtra[]}} config
 * @returns {Promise<ChatMessage|null>}
 */
export async function performMultiAttack(activity, config) {
  const { TargetsField } = dnd5e.dataModels.chatMessage.fields;
  const item = activity.item;
  const actor = item.actor;
  const assignments = config.assignments ?? [];
  if ( !assignments.length ) return null;

  // Usage: already done by the dialog flow, or optional native usage (slots, uses, recharge, upcasting).
  let rollActivity = activity;
  let origin = config.origin ?? null;
  let scaling = config.scaling ?? 0;
  if ( !config.origin && config.use ) {
    // `vanilla`: tells roll automation modules (RSReforged) to leave this usage alone. Multi Attack rolls itself.
    const usage = await activity.use({ subsequentActions: false, vanilla: true }, {}, {});
    if ( !usage ) return null;
    ({ rollActivity, origin, scaling } = resolveUsage(activity, usage));
  }

  const targets = config.targets ?? TargetsField.getDescriptors();
  const rolls = [];
  const rows = [];

  // Primary attacks.
  const summary = await rollRows(rollActivity, assignments, { ...config, targets, rolls, rows, source: null });
  if ( summary.cancelled && !rows.length ) return null;

  // Additional weapons / spells (dual wielding, War Magic...). Each one is a source; its rows point to it.
  const sources = [];
  const max = Math.max(assignments.length, Number(config.max) || Infinity);
  // Position in `config.extras` -> index in `sources` (an additional attack that could not be rolled has none).
  const sourceOf = new Map();
  for ( const [position, extra] of (config.extras ?? []).entries() ) {
    if ( summary.cancelled ) break;
    if ( rows.length >= max ) break;
    const extraItem = await fromUuid(extra.uuid);
    const extraActivity = extraItem?.system.activities?.get(extra.activity);
    if ( !extraActivity || (extraItem.actor !== actor) ) {
      ui.notifications.warn(loc("MULTIATTACK.Extras.Missing", { name: extraItem?.name ?? extra.uuid }));
      continue;
    }
    // Paid for directly, as chosen in the dialog (no usage dialog, no usage card): a spell slot for spells, a use or
    // charge per attack for other limited items.
    const extraScaling = Math.max(0, Number(extra.scaling) || 0);
    let room = Math.min(Math.max(0, Number(extra.count) || 0), max - rows.length);
    if ( !room ) continue;
    const payment = extra.slot ? { uses: 1, slot: extra.slot, scaling: extraScaling }
      : (extra.limited ?? isLimited(extraItem, extraActivity)) ? { uses: room } : null;
    // What was spent is recorded on the card, so it can be refunded from there.
    let paid = null;
    if ( payment && (payment.slot !== "none") ) {
      const { spent, deltas } = await spendFeature(actor, { uuid: extraItem.uuid, activity: extraActivity.id, ...payment });
      if ( !spent ) {
        ui.notifications.warn(loc("MULTIATTACK.Extras.NotEnough", { name: extraItem.name }));
        continue;
      }
      paid = { uses: spent, deltas, slot: payment.slot ?? null };
      // Not enough uses or charges for every attack: only the paid ones are rolled.
      if ( !payment.slot ) room = Math.min(room, spent);
    }
    const extraRoll = extraScaling
      ? (extraItem.scaledClone(extraScaling).system.activities.get(extraActivity.id) ?? extraActivity)
      : extraActivity;
    const extraTarget = Number.isInteger(extra.target) ? extra.target : (targets.length ? 0 : null);
    const index = sources.length;
    const extraTargets = Array.from({ length: room }, (_, i) => {
      const own = extra.rowTargets?.[i];
      return (Number.isInteger(own) && targets[own]) ? own : extraTarget;
    });
    const extraSummary = await rollRows(extraRoll, extraTargets, {
      advantageMode: config.advantageMode, advantageModes: extra.advantageModes, situational: config.situational,
      riderPlans: extra.riderPlans,
      attackMode: extra.mode || undefined, targets, rolls, rows, source: index
    });
    // Its own damage application rules (Elemental Adept for fire spells...), not the main item's.
    let extraOptions;
    try {
      extraOptions = extraRoll.getDamageConfig({
        ability: extraSummary.ability, ammunition: extraSummary.ammoItem, attackMode: extraSummary.attackMode
      }).applicationOptions;
    } catch(err) {
      console.warn(`${MODULE_ID} | Could not prepare damage application options`, err);
    }
    // Paid for, but no attack was rolled (cancelled): give it back.
    if ( !rows.some(r => r.source === index) ) {
      if ( paid ) await refundDeltas(actor, paid.deltas);
      continue;
    }
    sourceOf.set(position, index);
    sources.push({
      item: extraItem.uuid,
      activity: extraActivity.uuid,
      name: extraItem.name,
      img: extraItem.img,
      ability: extraSummary.ability ?? null,
      ammunition: extraSummary.ammunition || null,
      mastery: extraSummary.mastery ?? null,
      mode: extraSummary.attackMode ?? null,
      scaling: extraScaling,
      slot: paid?.slot ?? null,
      uses: paid?.uses ?? 0,
      deltas: paid?.deltas ?? {},
      refunded: false,
      applicationOptions: extraOptions
    });
    if ( extraSummary.cancelled ) break;
  }
  if ( !rows.length ) return null;

  // The order chosen in the attack configuration. Rows refer to their rolls by index, so they can simply move.
  if ( config.order?.length ) {
    const queues = new Map();
    for ( const row of rows ) {
      if ( !queues.has(row.source) ) queues.set(row.source, []);
      queues.get(row.source).push(row);
    }
    const ordered = [];
    for ( const wanted of config.order ) {
      const row = queues.get(wanted === null ? null : sourceOf.get(wanted))?.shift();
      if ( row ) ordered.push(row);
    }
    const placed = new Set(ordered);
    rows.splice(0, rows.length, ...ordered, ...rows.filter(row => !placed.has(row)));
  }

  // Attached features: spend their uses now that the attacks were rolled.
  const features = await spendFeatures(actor, await normalizeFeatures(actor, config.features));

  // Extra damage planned per attack: added to the attacks that hit, kept aside on the others.
  const featureIndex = new Map(features.map((f, i) => [f.uuid, i]));
  for ( const row of rows ) {
    row.plan = (row.plan ?? []).map(uuid => featureIndex.get(uuid))
      .filter(f => Number.isInteger(f) && features[f].riderMode);
  }
  if ( rows.some(row => row.plan.length) ) {
    resolvePlannedRiders(rows, { rolls, targets, features });
    await rollRiderDamage(rows, rolls, features);
  }

  // Damage application options (resistance bypasses etc.) from the activity's damage configuration.
  let applicationOptions;
  try {
    applicationOptions = rollActivity.getDamageConfig({
      ability: summary.ability, ammunition: summary.ammoItem, attackMode: summary.attackMode
    }).applicationOptions;
  } catch(err) {
    console.warn(`${MODULE_ID} | Could not prepare damage application options`, err);
  }

  // Dice So Nice behaviour.
  const dsnMode = setting("diceSoNice");
  const isDamage = r => r instanceof CONFIG.Dice.DamageRoll;
  if ( dsnMode === "sequence" ) for ( const r of rolls ) r.options.rollOrder = isDamage(r) ? 1 : 0;

  const messageData = {
    type: MESSAGE_TYPE,
    flavor: loc("MULTIATTACK.Flavor", { item: [item.name, ...sources.map(s => s.name)].join(", ") }),
    speaker: ChatMessage.getSpeaker({ actor }),
    sound: CONFIG.sounds.dice,
    rolls: rolls.map(r => r.toJSON()),
    system: {
      ...rollActivity.messageSources,
      targets,
      origin: origin?.id ?? null,
      ability: summary.ability ?? null,
      ammunition: summary.ammunition || null,
      mastery: summary.mastery ?? null,
      mode: summary.attackMode ?? null,
      scaling,
      applicationOptions,
      rows,
      sources,
      features
    },
    flags: {}
  };
  if ( (dsnMode === "attack") || (dsnMode === "none") ) {
    foundry.utils.setProperty(messageData, "flags.dice-so-nice.skip", true);
  }

  ChatMessage.applyMode(messageData, config.rollMode || CONFIG.Dice.BasicRoll.getMessageMode());
  if ( dsnMode === "attack" ) {
    await showDice(rolls.filter(r => !isDamage(r)), { whisper: messageData.whisper, blind: messageData.blind });
  }

  const message = await ChatMessage.implementation.create(messageData);
  Hooks.callAll(`${MODULE_ID}.postMultiAttack`, message, { activity: rollActivity, rolls, rows, sources });
  return message;
}

/**
 * Roll attacks (and their damage) with one activity, appending to the card's rolls and rows.
 * @param {AttackActivity|DamageActivity} rollActivity
 * @param {(number|null)[]} assignments  Target index per attack.
 * @param {object} options
 * @param {TargetDescriptor5e[]} options.targets
 * @param {Roll[]} options.rolls          Mutated.
 * @param {object[]} options.rows         Mutated.
 * @param {number|null} options.source    Index into the card's sources (null: the primary item).
 * @returns {Promise<{ ability, ammunition, attackMode, mastery, ammoItem, cancelled: boolean }>}
 */
async function rollRows(rollActivity, assignments, config) {
  const { targets, rolls, rows, source } = config;
  const actor = rollActivity.item.actor;
  // Native roll config builder, plus the choices made in the attack roll dialog.
  const { advantageMode, advantageModes, situational } = config;
  // Roll mode of the attack being rolled.
  let mode = advantageMode;
  // Spells without attack rolls (Magic Missile) only roll damage: every hit is automatic.
  const damageOnly = rollActivity.type !== "attack";
  const nativeBuild = rollActivity._buildAttackConfig?.bind(rollActivity);
  const buildConfig = (process, rollConfig, formData, index) => {
    nativeBuild(process, rollConfig, formData, index);
    if ( situational ) {
      // Same position as in the native dialog: right after the d20.
      rollConfig.parts.unshift("@situational");
      rollConfig.data.situational = situational;
    }
    if ( mode !== undefined ) rollConfig.options.advantageMode = mode;
  };

  // One Automated Animations animation per weapon: only its first attack (and its damage) may trigger one.
  const once = (index, fn) => (index === 0 ? fn() : withoutAutoAnimations(rollActivity, fn));

  let summary = { cancelled: false };
  for ( const [index, target] of assignments.entries() ) {
    // Capture the ammunition document before the attack, it might be destroyed by consumption.
    let ammoItem = config.ammunition ? actor?.items.get(config.ammunition) : undefined;

    mode = advantageModes?.[index] ?? advantageMode;
    let attack;
    if ( damageOnly ) attack = null;
    else if ( (index === 0) && config.firstRoll ) attack = config.firstRoll;
    else {
      const attackConfig = {
        target: Number.isInteger(target) ? (targets[target]?.ac ?? undefined) : undefined
      };
      if ( config.ability ) attackConfig.ability = config.ability;
      if ( config.attackMode ) attackConfig.attackMode = config.attackMode;
      if ( config.ammunition !== undefined ) attackConfig.ammunition = config.ammunition;
      if ( config.mastery ) attackConfig.mastery = config.mastery;
      const attackRolls = await once(index, () => rollActivity.rollAttack(attackConfig, {
        configure: false, options: { buildConfig }
      }, { create: false }));
      attack = attackRolls?.[0];
    }
    if ( !attack && !damageOnly ) {
      ui.notifications.warn(loc("MULTIATTACK.Warning.Cancelled", { n: rows.length + 1 }));
      summary.cancelled = true;
      break;
    }
    const { ability, ammunition, attackMode, mastery } = attack?.options ?? {};
    ammoItem ??= ammunition ? actor?.items.get(ammunition) : undefined;
    summary = { ability, ammunition, attackMode, mastery, ammoItem, cancelled: false };

    const isCritical = attack?.isCritical === true;
    const damageRolls = await once(index, () => rollActivity.rollDamage({
      isCritical, ability, ammunition: ammoItem, attackMode
    }, { configure: false }, { create: false })) ?? [];

    const attackIndex = attack ? rolls.push(attack) - 1 : null;
    const damageIndices = damageRolls.map(r => rolls.push(r) - 1);
    rows.push({
      attack: attackIndex,
      damage: isCritical ? [] : damageIndices,
      critDamage: isCritical ? damageIndices : [],
      critical: null,
      hit: null,
      target: Number.isInteger(target) ? target : null,
      source,
      riders: [],
      // Feature uuids for now: indices into the card's features once they are spent.
      plan: Array.from(config.riderPlans?.[index] ?? [])
    });
  }
  return summary;
}
