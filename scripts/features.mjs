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
 */

/**
 * @typedef {"once"|"uses"|"every"} RiderMode
 *   once: one attack (Sneak Attack). uses: one attack per use spent (Superiority dice). every: every attack
 *   (Hunter's Mark, Hex).
 */
export const RIDER_MODES = ["once", "uses", "every"];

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
  return {
    uuid: item.uuid,
    activity: activity?.id ?? null,
    name: item.name,
    img: item.img,
    uses: limited ? 1 : 0,
    limited,
    available,
    riderMode: defaultRiderMode(item, limited)
  };
}

/**
 * Default number of attacks a feature's extra damage may be added to. Not remembered: chosen again on every attack.
 * - A lasting spell (concentration or a duration): every attack (Hunter's Mark, Hex, Divine Favor).
 * - Something whose uses are spent: one attack per use (Superiority dice).
 * - Anything else: one attack (Sneak Attack, Divine Strike).
 * @param {Item5e} item
 * @param {boolean} limited
 * @returns {RiderMode|null}  Null when the item has no extra damage.
 */
export function defaultRiderMode(item, limited) {
  if ( !damageActivity(item) ) return null;
  if ( item.type === "spell" ) {
    const duration = item.system.duration ?? {};
    const lasting = item.system.properties?.has?.("concentration") || duration.concentration
      || (duration.units && !["inst", ""].includes(duration.units));
    if ( lasting ) return "every";
  }
  return limited ? "uses" : "once";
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
      riderMode: feature.riderMode ?? null
    });
  }
  return entries;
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
      max: f.available ?? HARD_MAX_ATTACKS,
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
    const select = event.target.closest("select[data-rider-mode]");
    if ( select ) {
      const feature = state.list[Number(select.dataset.riderMode)];
      if ( feature && RIDER_MODES.includes(select.value) ) feature.riderMode = select.value;
      return;
    }
    const input = event.target.closest("input[data-feature]");
    if ( input ) {
      const feature = state.list[Number(input.dataset.feature)];
      if ( feature ) feature.uses = Math.clamp(Number(input.value) || 1, 1, feature.available ?? HARD_MAX_ATTACKS);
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
    feature.uses = Math.clamp(feature.uses + step, 1, feature.available ?? HARD_MAX_ATTACKS);
    const input = part.querySelector(`input[data-feature="${index}"]`);
    if ( input ) input.value = feature.uses;
  });

  // Drag & drop of items (or activities) from the actor's sheet, anywhere on the dialog.
  if ( !root.dataset.mamDrop ) {
    root.dataset.mamDrop = "true";
    root.addEventListener("dragover", event => {
      event.preventDefault();
      root.querySelector(".mam-drop-zone")?.classList.add("drag-over");
    });
    root.addEventListener("dragleave", event => {
      if ( root.contains(event.relatedTarget) ) return;
      root.querySelector(".mam-drop-zone")?.classList.remove("drag-over");
    });
    root.addEventListener("drop", async event => {
      root.querySelector(".mam-drop-zone")?.classList.remove("drag-over");
      const data = foundry.applications.ux.TextEditor.implementation.getDragEventData(event);
      if ( !["Item", "Activity"].includes(data?.type) || !data.uuid ) return;
      event.preventDefault();
      event.stopPropagation();
      const doc = await fromUuid(data.uuid);
      const item = data.type === "Activity" ? doc?.item : doc;
      if ( attach(state, item, data.type === "Activity" ? doc?.id : undefined) ) rerender();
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
