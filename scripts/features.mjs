import { HARD_MAX_ATTACKS, loc } from "./constants.mjs";

/**
 * Features (or any other items) attached to a Multi Attack: Action Surge, Unleash Incarnation, Flurry of Blows,
 * Sneak Attack... Their uses are spent directly (no usage card) and shown on the Multi Attack card.
 */

/**
 * @typedef AttachedFeature
 * @property {string} uuid             Item uuid.
 * @property {string|null} activity    Id of the activity whose consumption is used, if any.
 * @property {string} name
 * @property {string} img
 * @property {number} uses             Uses to spend (0 when the feature is only mentioned).
 * @property {boolean} limited         Does the feature have something to spend?
 * @property {number|null} available   Uses that can be spent right now (null: unknown / unlimited).
 * @property {RiderMode|null} riderMode  How many attacks its extra damage may be added to (null: no damage).
 * @property {boolean} [moveOnMiss]    Damage planned for an attack that misses goes to the next attack that hits.
 * @property {string} [slot]           Spells only: how it is paid for. "none" (already active / no cost), "free"
 *                                     (free casting: the item's own uses) or a spell slot key ("spell2", "pact").
 * @property {number} [scaling]        Spells only: levels above the spell's level (upcasting), for its damage.
 * @property {"active"|"onHit"} [spellKind]  Spells only: active for a duration (Hunter's Mark) or cast on a hit (Smite).
 * @property {CastOption[]} [castOptions]    Spells only, dialog: the ways to pay for it.
 * @property {boolean} [concentration]       Spells only: the spell requires concentration.
 * @property {boolean} [startConcentration]  Spells only: begin concentration when it is cast now (slot or free casting).
 */

/**
 * @typedef CastOption
 * @property {string} value             "none", "free" or a spell slot key.
 * @property {number} level             Level it is cast at (the spell's level for "none" / "free").
 * @property {number|null} available    Casts possible (null: unlimited).
 * @property {string} label

/**
 * @typedef {"uses"|"every"} RiderMode
 *   uses: one attack per use spent; one attack when nothing is spent (Sneak Attack, Superiority dice, Divine Smite).
 *   every: every attack (Hunter's Mark, Hex). Cards made before 2026-12-09 may also hold "once" (one attack).
 */
export const RIDER_MODES = ["uses", "every"];

/* -------------------------------------------- */
/*  Describing features                         */
/* -------------------------------------------- */

/**
 * The activity whose consumption represents one "use" of an item.
 * @param {Item5e} item
 * @param {string} [activityId]  Preferred activity.
 * @returns {Activity|null}
 */
function consumingActivity(item, activityId) {
  const activities = item?.system?.activities;
  if ( !activities ) return null;
  const hasCost = a => a.consumption?.targets?.some(t => !t.hasZeroCost());
  const preferred = activityId ? activities.get(activityId) : null;
  if ( preferred && hasCost(preferred) ) return preferred;
  return activities.find(hasCost) ?? null;
}

/**
 * Fixed cost of a consumption target, or null if it is a formula.
 * @param {ConsumptionTargetData} target
 * @returns {number|null}
 */
function fixedCost(target) {
  try {
    const roll = target.resolveCost({ evaluate: false });
    return roll.isDeterministic ? roll.evaluateSync().total : null;
  } catch(err) {
    return null;
  }
}

/**
 * How many times can this item / activity be spent right now?
 * @param {Item5e} item
 * @param {Activity|null} activity
 * @returns {{ limited: boolean, available: number|null }}
 */
export function availableUses(item, activity) {
  const actor = item.actor;
  if ( activity ) {
    let min = Infinity;
    for ( const target of activity.consumption.targets ) {
      const cost = fixedCost(target);
      if ( !cost || (cost <= 0) ) continue;
      let pool;
      switch ( target.type ) {
        case "itemUses": pool = (target.target ? actor.items.get(target.target) : item)?.system.uses?.value; break;
        case "activityUses": pool = activity.uses?.value; break;
        case "attribute": pool = foundry.utils.getProperty(actor.system, target.target); break;
        case "material": pool = actor.items.get(target.target)?.system.quantity; break;
      }
      if ( Number.isFinite(pool) ) min = Math.min(min, Math.floor(pool / cost));
    }
    return { limited: true, available: Number.isFinite(min) ? Math.max(0, min) : null };
  }
  if ( item.system.uses?.max ) return { limited: true, available: Math.max(0, item.system.uses.value ?? 0) };
  return { limited: false, available: null };
}

/**
 * Describe an item (or one of its activities) for attaching.
 * @param {Item5e} item
 * @param {string} [activityId]
 * @returns {AttachedFeature}
 */
export function describeFeature(item, activityId) {
  const activity = consumingActivity(item, activityId);
  const { limited, available } = availableUses(item, activity);
  const feature = {
    uuid: item.uuid,
    activity: activity?.id ?? null,
    name: item.name,
    img: item.img,
    uses: limited ? 1 : 0,
    limited,
    available,
    riderMode: defaultRiderMode(item),
    // Sneak Attack planned for an attack that misses: on the next hit instead.
    moveOnMiss: true
  };

  // Spells that need a slot: choose how they are paid for.
  const casting = spellCasting(item);
  if ( casting ) {
    feature.spellKind = casting.kind;
    feature.castOptions = castOptions(item, casting);
    feature.concentration = !!(item.system.properties?.has?.("concentration") || item.system.duration?.concentration);
    feature.startConcentration = feature.concentration;
    const firstAvailable = value => feature.castOptions.find(o => (o.value === value)
      || ((value === "slot") && !["none", "free"].includes(o.value) && (o.available > 0)));
    // Active spells (Hunter's Mark) were usually cast before. On-hit spells (Smites) are cast now: a free casting
    // first when the spell has some left, otherwise the lowest slot.
    const freeCasting = feature.castOptions.find(o => (o.value === "free") && (o.available > 0));
    const choice = (casting.kind === "active") ? firstAvailable("none")
      : (freeCasting ?? firstAvailable("slot") ?? firstAvailable("none"));
    setCast(feature, choice.value);
    feature.riderMode = damageActivity(item) ? ((casting.kind === "active") ? "every" : "uses") : null;
  }
  return feature;
}

/**
 * How a spell that needs a slot works with attacks.
 * - active: it works for its duration and was usually cast before (concentration, or its damage is a separate
 *   activity that spends no slot): Hunter's Mark, Hex, Divine Favor.
 * - onHit: it is cast when an attack hits and spends a slot each time: Divine Smite, Searing Smite.
 * @param {Item5e} item
 * @returns {{ kind: "active"|"onHit", level: number, castActivity: Activity }|null}  Null when no slot is involved.
 */
export function spellCasting(item) {
  if ( (item?.type !== "spell") || !(item.system.level > 0) ) return null;
  const activities = item.system.activities;
  const slotActivities = activities?.filter(a => a.requiresSpellSlot && a.consumption?.spellSlot
    && (a.type !== "forward")) ?? [];
  if ( !slotActivities.length ) return null;
  const damage = damageActivity(item);
  const concentration = item.system.properties?.has?.("concentration") || item.system.duration?.concentration;
  const kind = (concentration || (damage && !damage.consumption?.spellSlot)) ? "active" : "onHit";
  const castActivity = (damage?.consumption?.spellSlot && slotActivities.includes(damage)) ? damage : slotActivities[0];
  return { kind, level: item.system.level, castActivity };
}

/**
 * The ways a spell can be paid for: nothing, free casting (the item's own uses) or a slot of its level or higher.
 * @param {Item5e} item
 * @param {{ kind: string, level: number }} casting
 * @returns {CastOption[]}
 */
export function castOptions(item, casting) {
  const actor = item.actor;
  const options = [{
    value: "none", level: casting.level, available: null,
    label: loc(casting.kind === "active" ? "MULTIATTACK.Features.Cast.Active" : "MULTIATTACK.Features.Cast.None")
  }];
  // Free casting: an activity that spends the spell's own uses (Favored Enemy's Hunter's Mark), or uses set on the
  // spell itself without such an activity (spent directly on the item).
  const free = consumingActivity(item);
  if ( free || item.system.uses?.max ) {
    const { available } = availableUses(item, free);
    options.push({
      value: "free", level: casting.level, available,
      label: loc("MULTIATTACK.Features.Cast.Free", { n: available ?? "∞" })
    });
  }
  const slots = [];
  for ( const [key, slot] of Object.entries(actor?.system.spells ?? {}) ) {
    if ( !slot?.max ) continue;
    const level = Number(slot.level ?? key.replace(/\D/g, ""));
    if ( !(level >= casting.level) ) continue;
    slots.push({
      value: key, level, available: Math.max(0, slot.value ?? 0),
      label: loc(key === "pact" ? "MULTIATTACK.Features.Cast.Pact" : "MULTIATTACK.Features.Cast.Slot", {
        level, n: slot.value ?? 0, max: slot.max
      })
    });
  }
  slots.sort((a, b) => (a.level - b.level) || a.value.localeCompare(b.value));
  return options.concat(slots);
}

/**
 * Choose how a spell feature is paid for, updating what can be spent and the upcasting.
 * @param {AttachedFeature} feature
 * @param {string} value
 */
export function setCast(feature, value) {
  const option = feature.castOptions?.find(o => o.value === value) ?? feature.castOptions?.[0];
  if ( !option ) return;
  const level = feature.castOptions[0].level;
  feature.slot = option.value;
  feature.limited = option.value !== "none";
  feature.available = feature.limited ? option.available : null;
  feature.scaling = Math.max(0, option.level - level);
  // An active spell is cast once; an on-hit spell may be cast several times.
  feature.uses = feature.limited ? Math.clamp(feature.uses || 1, 1, maxUses(feature)) : 0;
}

/**
 * Most uses (casts) that can be chosen for a feature.
 * @param {AttachedFeature} feature
 * @returns {number}
 */
function maxUses(feature) {
  if ( (feature.spellKind === "active") && feature.castOptions ) return 1; // Cast once, then active.
  return Math.max(1, feature.available ?? HARD_MAX_ATTACKS);
}

/**
 * Default number of attacks a feature's extra damage may be added to. Not remembered: chosen again on every attack.
 * - A lasting spell (concentration or a duration): every attack (Hunter's Mark, Hex, Divine Favor).
 * - Anything else: one attack per use spent, one if nothing is spent (Sneak Attack, Superiority dice).
 * Slot spells are decided in describeFeature from how they are cast.
 * @param {Item5e} item
 * @returns {RiderMode|null}  Null when the item has no extra damage.
 */
export function defaultRiderMode(item) {
  if ( !damageActivity(item) ) return null;
  if ( item.type === "spell" ) {
    const duration = item.system.duration ?? {};
    const lasting = item.system.properties?.has?.("concentration") || duration.concentration
      || (duration.units && !["inst", ""].includes(duration.units));
    if ( lasting ) return "every";
  }
  return "uses";
}

/**
 * How many attacks a feature's extra damage may be added to.
 * @param {{ riderMode: RiderMode|null, uses: number }} feature
 * @returns {number}
 */
export function riderLimit(feature) {
  switch ( feature.riderMode ) {
    case "every": return Infinity;
    case "uses": return Math.max(1, feature.uses || 0);
    default: return 1;
  }
}

/* -------------------------------------------- */
/*  Spending & refunding                        */
/* -------------------------------------------- */

/**
 * Merge several consumption deltas (ActorDeltasData) into one.
 * @param {object[]} list
 * @returns {object}
 */
function mergeDeltas(list) {
  const add = (array, { keyPath, delta }) => {
    const entry = array.find(e => e.keyPath === keyPath);
    if ( entry ) entry.delta += delta;
    else array.push({ keyPath, delta });
  };
  const merged = { actor: [], item: {} };
  for ( const deltas of list ) {
    for ( const d of deltas?.actor ?? [] ) add(merged.actor, d);
    for ( const [id, changes] of Object.entries(deltas?.item ?? {}) ) {
      merged.item[id] ??= [];
      for ( const d of changes ) add(merged.item[id], d);
    }
  }
  return merged;
}

/**
 * Spend the uses of an attached feature, without any chat message.
 * @param {Actor5e} actor
 * @param {AttachedFeature} feature
 * @returns {Promise<{ spent: number, deltas: object }>}  Uses actually spent and what changed.
 */
export async function spendFeature(actor, feature) {
  const item = await fromUuid(feature.uuid);
  const wanted = Math.max(0, Number(feature.uses) || 0);
  const result = { spent: 0, deltas: { actor: [], item: {} } };
  if ( !item || (item.actor !== actor) || !wanted ) return result;

  // Spells: nothing to pay, or a spell slot (upcast). "free" goes through the item's uses below.
  if ( feature.slot && (feature.slot !== "free") ) {
    if ( feature.slot === "none" ) return result;
    const castActivity = spellCasting(item)?.castActivity;
    if ( !castActivity ) return result;
    const list = [];
    for ( let i = 0; i < wanted; i++ ) {
      const messageConfig = {};
      const updates = await castActivity.consume({
        consume: { action: false, resources: false, spellSlot: true },
        scaling: feature.scaling ?? 0,
        spell: { slot: feature.slot }
      }, messageConfig);
      if ( !updates ) break;
      list.push(messageConfig.data?.system?.deltas ?? {});
      result.spent++;
    }
    result.deltas = mergeDeltas(list);
    return result;
  }

  const activity = consumingActivity(item, feature.activity);

  // Through the activity's consumption (also covers resources on other items, e.g. Focus Points).
  if ( activity ) {
    const list = [];
    for ( let i = 0; i < wanted; i++ ) {
      const messageConfig = {};
      const updates = await activity.consume({
        consume: { action: false, resources: true, spellSlot: false }, scaling: 0
      }, messageConfig);
      if ( !updates ) break;
      list.push(messageConfig.data?.system?.deltas ?? {});
      result.spent++;
    }
    result.deltas = mergeDeltas(list);
    return result;
  }

  // Plain item uses.
  const uses = item.system.uses;
  if ( !uses?.max ) return result;
  const spend = Math.min(wanted, Math.max(0, uses.value ?? 0));
  if ( spend ) {
    await item.update({ "system.uses.spent": (uses.spent ?? 0) + spend });
    result.spent = spend;
    result.deltas = { actor: [], item: { [item.id]: [{ keyPath: "system.uses.spent", delta: spend }] } };
  }
  return result;
}

/**
 * Undo consumption deltas (same rules as dnd5e's Activity#refund, without needing the activity).
 * @param {Actor5e} actor
 * @param {object} deltas
 */
export async function refundDeltas(actor, deltas) {
  if ( !actor || !deltas ) return;
  const actorUpdate = {};
  for ( const { keyPath, delta } of deltas.actor ?? [] ) {
    const value = foundry.utils.getProperty(actor, keyPath) - delta;
    if ( Number.isFinite(value) ) actorUpdate[keyPath] = value;
  }
  const itemUpdates = [];
  for ( const [id, changes] of Object.entries(deltas.item ?? {}) ) {
    const item = actor.items.get(id);
    if ( !item ) continue;
    const update = { _id: id };
    for ( const { keyPath, delta } of changes ) {
      let current;
      if ( keyPath.startsWith("system.activities.") ) {
        const [activityId, ...rest] = keyPath.slice(18).split(".");
        current = foundry.utils.getProperty(item.system.activities?.get(activityId) ?? {}, rest.join("."));
      }
      else current = foundry.utils.getProperty(item, keyPath);
      let value = current - delta;
      if ( keyPath.endsWith(".spent") ) value = Math.max(0, value);
      if ( Number.isFinite(value) ) update[keyPath] = value;
    }
    if ( Object.keys(update).length > 1 ) itemUpdates.push(update);
  }
  if ( !foundry.utils.isEmpty(actorUpdate) ) await actor.update(actorUpdate);
  if ( itemUpdates.length ) await actor.updateEmbeddedDocuments("Item", itemUpdates);
}

/**
 * Spend every attached feature. Features that could not be spent in full produce a warning.
 * @param {Actor5e} actor
 * @param {AttachedFeature[]} features
 * @returns {Promise<object[]>}  Entries for the message's `system.features`.
 */
export async function spendFeatures(actor, features=[]) {
  const entries = [];
  for ( const feature of features ) {
    const { spent, deltas } = await spendFeature(actor, feature);
    const startConcentration = !!(feature.concentration && feature.startConcentration && feature.slot
      && (feature.slot !== "none"));
    const concentration = (startConcentration && spent) ? await beginSpellConcentration(actor, feature.uuid) : null;
    if ( feature.limited && (spent < feature.uses) ) {
      ui.notifications.warn(loc("MULTIATTACK.Features.NotEnough", {
        name: feature.name, spent, wanted: feature.uses
      }));
    }
    entries.push({
      uuid: feature.uuid,
      activity: feature.activity ?? null,
      name: feature.name,
      img: feature.img,
      limited: !!feature.limited,
      uses: spent,
      deltas,
      refunded: false,
      riderMode: feature.riderMode ?? null,
      moveOnMiss: !!feature.moveOnMiss,
      slot: feature.slot ?? null,
      scaling: feature.scaling ?? 0,
      startConcentration,
      concentration
    });
  }
  return entries;
}

/**
 * Begin concentration on a spell cast with a Multi Attack. Like casting it normally, this replaces the oldest
 * concentration when the actor is already concentrating on as many effects as allowed.
 * @param {Actor5e} actor
 * @param {string} uuid  The spell's uuid.
 * @returns {Promise<string|null>}  Id of the concentration effect.
 */
export async function beginSpellConcentration(actor, uuid) {
  const item = await fromUuid(uuid);
  const activity = spellCasting(item)?.castActivity ?? item?.system.activities?.contents?.[0];
  if ( !activity || (typeof actor?.beginConcentrating !== "function") ) return null;
  const effects = Array.from(actor.concentration?.effects ?? []);
  const limit = actor.system.attributes?.concentration?.limit ?? 1;
  if ( effects.length && (effects.length >= limit) ) await actor.endConcentration(effects[0]);
  const effect = await actor.beginConcentrating(activity);
  return effect?.id ?? null;
}

/**
 * End a concentration started by a Multi Attack, if it still exists.
 * @param {Actor5e} actor
 * @param {string|null} effectId
 */
export async function endSpellConcentration(actor, effectId) {
  if ( effectId && actor?.effects.get(effectId) ) await actor.endConcentration(effectId);
}

/* -------------------------------------------- */
/*  Dialog part                                 */
/* -------------------------------------------- */

/**
 * @typedef FeatureState
 * @property {Actor5e} actor
 * @property {Item5e} item              The attacking item (cannot be attached).
 * @property {AttachedFeature[]} list   Mutated by the dialog.
 */

/**
 * Rendering context of the features part.
 * @param {FeatureState} state
 * @returns {object}
 */
export function featuresContext(state) {
  return {
    list: state.list.map((f, index) => ({
      ...f, index,
      hasOptions: !!(f.castOptions?.length || (f.concentration && f.slot && (f.slot !== "none")) || f.riderMode),
      max: maxUses(f),
      casts: f.castOptions?.map(o => ({
        value: o.value, label: o.label, selected: o.value === f.slot,
        disabled: (o.available === 0) && (o.value !== f.slot)
      })) ?? null,
      showStepper: f.limited && !((f.spellKind === "active") && f.castOptions),
      showConcentration: !!(f.concentration && f.slot && (f.slot !== "none")),
      riderModes: f.riderMode ? RIDER_MODES.map(value => ({
        value, selected: value === f.riderMode, label: loc(`MULTIATTACK.Features.Rider.${value}`)
      })) : null,
      tooltip: f.limited
        ? loc("MULTIATTACK.Features.Available", { n: f.available ?? "∞" })
        : loc("MULTIATTACK.Features.MentionOnly")
    }))
  };
}

/**
 * Attach an item to the state.
 * @param {FeatureState} state
 * @param {Item5e} item
 * @param {string} [activityId]
 * @returns {boolean}  Was it attached?
 */
function attach(state, item, activityId) {
  if ( !item || (item.actor !== state.actor) ) {
    ui.notifications.warn("MULTIATTACK.Features.WrongActor", { localize: true });
    return false;
  }
  if ( item === state.item ) return false;
  if ( state.list.some(f => f.uuid === item.uuid) ) return false;
  const feature = describeFeature(item, activityId);
  if ( feature.limited && (feature.available === 0) ) {
    ui.notifications.warn(loc("MULTIATTACK.Features.NoUses", { name: item.name }));
    return false;
  }
  state.list.push(feature);
  return true;
}

/**
 * Wire drag & drop, the steppers and removal. Call on every render of the dialog.
 * @param {ApplicationV2} app
 * @param {FeatureState} state
 */
export function wireFeatures(app, state) {
  const root = app.element;
  const part = root?.querySelector(".multi-attack-features");
  if ( !part || part.dataset.wired ) return;
  part.dataset.wired = "true";
  const rerender = () => app.render({ parts: ["multiAttackFeatures"] });

  // Changes in this part never concern the roll configuration.
  for ( const type of ["change", "input"] ) part.addEventListener(type, event => {
    event.stopPropagation();
    const concentration = event.target.closest("input[data-feature-conc]");
    if ( concentration ) {
      const feature = state.list[Number(concentration.dataset.featureConc)];
      if ( feature ) feature.startConcentration = concentration.checked;
      return;
    }
    const cast = event.target.closest("select[data-feature-cast]");
    if ( cast ) {
      const feature = state.list[Number(cast.dataset.featureCast)];
      if ( feature && (type === "change") ) {
        setCast(feature, cast.value);
        rerender();
      }
      return;
    }
    const select = event.target.closest("select[data-rider-mode]");
    if ( select ) {
      const feature = state.list[Number(select.dataset.riderMode)];
      if ( feature && RIDER_MODES.includes(select.value) ) feature.riderMode = select.value;
      return;
    }
    const input = event.target.closest("input[data-feature]");
    if ( input ) {
      const feature = state.list[Number(input.dataset.feature)];
      if ( feature ) feature.uses = Math.clamp(Number(input.value) || 1, 1, maxUses(feature));
      if ( type === "change" ) input.value = feature?.uses ?? 1;
    }
  });

  part.addEventListener("click", event => {
    const button = event.target.closest("button[data-feature-action]");
    if ( !button ) return;
    event.preventDefault();
    const index = Number(button.closest("[data-feature-index]")?.dataset.featureIndex);
    const feature = state.list[index];
    if ( !feature ) return;
    const action = button.dataset.featureAction;
    if ( action === "remove" ) {
      state.list.splice(index, 1);
      return rerender();
    }
    const step = action === "increase" ? 1 : -1;
    feature.uses = Math.clamp(feature.uses + step, 1, maxUses(feature));
    const input = part.querySelector(`input[data-feature="${index}"]`);
    if ( input ) input.value = feature.uses;
  });

  // Drag & drop of items (or activities) from the actor's sheet, anywhere on the dialog. Drops on another drop zone,
  // or of things that attack, may be taken by `state.routeDrop` (additional attacks).
  if ( !root.dataset.mamDrop ) {
    root.dataset.mamDrop = "true";
    const highlight = zone => root.querySelectorAll(".mam-drop-zone").forEach(z => {
      z.classList.toggle("drag-over", z === zone);
    });
    root.addEventListener("dragover", event => {
      event.preventDefault();
      highlight(event.target.closest?.(".mam-drop-zone") ?? null);
    });
    root.addEventListener("dragleave", event => {
      if ( root.contains(event.relatedTarget) ) return;
      highlight(null);
    });
    root.addEventListener("drop", async event => {
      highlight(null);
      const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
      if ( !["Item", "Activity"].includes(data?.type) || !data.uuid ) return;
      event.preventDefault();
      event.stopPropagation();
      const doc = await fromUuid(data.uuid);
      const item = data.type === "Activity" ? doc?.item : doc;
      const activityId = data.type === "Activity" ? doc?.id : undefined;
      // The application clones its options: read the live state from it.
      const live = app.options.multiAttackFeatures ?? state;
      if ( await live.routeDrop?.(event, item, activityId) ) return;
      if ( attach(live, item, activityId) ) app.render({ parts: ["multiAttackFeatures"] });
    });
  }
}


/* -------------------------------------------- */
/*  Damage riders                               */
/* -------------------------------------------- */

/**
 * The activity that provides a feature's extra damage (Sneak Attack, Divine Smite, Hunter's Mark...), if any.
 * @param {Item5e} item
 * @returns {Activity|null}
 */
export function damageActivity(item) {
  const activities = item?.system?.activities;
  if ( !activities ) return null;
  const hasDamage = a => (typeof a.rollDamage === "function") && (a.damage?.parts?.length > 0);
  return activities.find(a => (a.type === "damage") && hasDamage(a)) ?? activities.find(hasDamage) ?? null;
}
