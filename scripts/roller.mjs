import { MESSAGE_TYPE, MODULE_ID, loc, setting } from "./constants.mjs";
import { showDice, withoutAutoAnimations } from "./roll-utils.mjs";
import { describeFeature, setCast, spendFeatures } from "./features.mjs";

/**
 * @typedef MultiAttackConfig
 * @property {(number|null)[]} assignments  One entry per attack: index into the captured targets, or null.
 * @property {string} [ability]
 * @property {string} [attackMode]
 * @property {string} [ammunition]          Ammunition item id.
 * @property {string} [mastery]
 * @property {number} [advantageMode]       CONFIG.Dice.D20Roll.ADV_MODE value forced on every attack. When omitted,
 *                                          the actor's advantage / disadvantage flags decide, as natively.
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
 * Roll a number of attacks with an attack activity and post a single aggregated chat card.
 * @param {AttackActivity} activity
 * @param {MultiAttackConfig} config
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

  // Native roll config builder, plus the choices made in the attack roll dialog.
  const { advantageMode, situational } = config;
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
    if ( advantageMode !== undefined ) rollConfig.options.advantageMode = advantageMode;
  };

  // One Automated Animations animation per card: only the first attack (and its damage) may trigger one.
  const once = (index, fn) => (index === 0 ? fn() : withoutAutoAnimations(rollActivity, fn));

  const targets = config.targets ?? TargetsField.getDescriptors();
  const rolls = [];
  const rows = [];
  let summary = {};

  for ( const [index, target] of assignments.entries() ) {
    // Capture the ammunition document before the attack, it might be destroyed by consumption.
    const ammoItem = config.ammunition ? actor?.items.get(config.ammunition) : undefined;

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
      ui.notifications.warn(loc("MULTIATTACK.Warning.Cancelled", { n: index + 1 }));
      break;
    }
    const { ability, ammunition, attackMode, mastery } = attack?.options ?? {};
    summary = { ability, ammunition, attackMode, mastery, ammoItem };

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
      target: Number.isInteger(target) ? target : null
    });
  }
  if ( !rows.length ) return null;

  // Attached features: spend their uses now that the attacks were rolled.
  const features = await spendFeatures(actor, await normalizeFeatures(actor, config.features));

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
    flavor: loc("MULTIATTACK.Flavor", { item: item.name }),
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
  Hooks.callAll(`${MODULE_ID}.postMultiAttack`, message, { activity: rollActivity, rolls, rows });
  return message;
}
