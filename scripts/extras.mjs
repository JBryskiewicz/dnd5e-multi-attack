import { loc } from "./constants.mjs";
import { spellCount, spellRule } from "./spell-rules.mjs";
import { castOptions, spellCasting } from "./features.mjs";
import { isLimited } from "./roller.mjs";

/**
 * Additional attacks: other weapons, spells or features rolled on the same card as the main attack.
 * Dual wielding (Shortsword + Scimitar off-hand), Eldritch Knight's War Magic (a cantrip instead of an attack)...
 * Everything is chosen in the Multi Attack dialog itself: no other dialog opens for them.
 */

/**
 * @typedef ExtraEntry
 * @property {string} uuid        Item uuid.
 * @property {string} id          Item id.
 * @property {string} activity    Id of the attack activity.
 * @property {string} name
 * @property {string} img
 * @property {number} count
 * @property {number|null} auto   Count a rule spell has at its current cast level (Scorching Ray), null otherwise.
 * @property {string} mode        Attack mode ("" for the default).
 * @property {FormSelectOption[]} modes  Attack modes the item offers.
 * @property {number} target      Index of the target (when there are several).
 * @property {import("./features.mjs").CastOption[]|null} castOptions  Spells that need a slot: how to pay for them.
 * @property {string|null} slot   Chosen cast option ("none", "free" or a slot key).
 * @property {number} scaling     Levels above the spell's level.
 * @property {boolean} limited    Not a spell, but its attack spends uses or charges (one per attack).
 */

/**
 * @typedef ExtrasState
 * @property {Actor5e} actor
 * @property {Item5e} item          The main attacking item.
 * @property {ExtraEntry[]} list    Mutated by the dialog.
 * @property {number} max           Maximum number of attacks on the card.
 * @property {TargetDescriptor5e[]} targets
 * @property {function(Item5e): Activity[]} attackActivities
 * @property {function(Item5e): Promise<Activity|null>} chooseActivity
 */

/**
 * Describe an item's attack activity as an additional attack.
 * @param {Item5e} item
 * @param {Activity} activity
 * @returns {ExtraEntry}
 */
export function describeExtra(item, activity) {
  const modes = (item.system.attackModes ?? []).filter(m => m.value);
  // A second light weapon is usually the off-hand one (Two-Weapon Fighting).
  const mode = modes.find(m => m.value === "offhand")?.value ?? "";
  const entry = {
    uuid: item.uuid,
    id: item.id,
    activity: activity.id,
    name: item.name,
    img: item.img,
    count: 1,
    auto: null,
    mode,
    modes,
    target: 0,
    castOptions: null,
    slot: null,
    scaling: 0,
    limited: false
  };

  // Spells that need a slot: the slot is chosen here, like for attached spells (Divine Smite).
  const casting = spellCasting(item);
  if ( casting ) {
    entry.castOptions = castOptions(item, { ...casting, kind: "onHit" });
    const usable = o => (o.value !== "none") && (o.available !== 0);
    const choice = entry.castOptions.find(o => (o.value === "free") && usable(o))
      ?? entry.castOptions.find(usable) ?? entry.castOptions[0];
    setExtraCast(entry, choice.value, item);
  }
  else entry.limited = isLimited(item, activity);

  // Spells with several attacks (Scorching Ray, Eldritch Blast) start with their own number, at the cast level.
  if ( spellRule(item) ) entry.count = entry.auto = spellCount(item, entry.scaling);
  return entry;
}

/**
 * Choose how an extra spell is paid for. Rule spells follow the cast level, unless their number was changed by hand.
 * @param {ExtraEntry} entry
 * @param {string} value
 * @param {Item5e} [item]
 */
function setExtraCast(entry, value, item) {
  const option = entry.castOptions?.find(o => o.value === value) ?? entry.castOptions?.[0];
  if ( !option ) return;
  entry.slot = option.value;
  entry.scaling = Math.max(0, option.level - entry.castOptions[0].level);
  item ??= fromUuidSync(entry.uuid, { strict: false });
  if ( item && spellRule(item) && (entry.auto !== null) ) {
    const auto = spellCount(item, entry.scaling);
    if ( entry.count === entry.auto ) entry.count = auto;
    entry.auto = auto;
  }
}

/**
 * Rendering context of the part.
 * @param {ExtrasState} state
 * @returns {object}
 */
export function extrasContext(state) {
  const targets = state.targets?.length > 1 ? state.targets : null;
  const list = state.list.map((e, index) => ({
    ...e, index,
    modes: e.modes.length > 1 ? e.modes.map(m => ({ ...m, selected: m.value === e.mode })) : null,
    casts: e.castOptions?.map(o => ({
      value: o.value, label: o.label, selected: o.value === e.slot,
      disabled: (o.available === 0) && (o.value !== e.slot)
    })) ?? null,
    targets: targets?.map((t, i) => ({ value: i, label: t.name, selected: i === e.target })) ?? null
  }));
  for ( const e of list ) e.hasOptions = !!(e.casts || e.modes || e.targets);
  return { max: state.max, list };
}

/**
 * Add an item (optionally a specific activity) as an additional attack.
 * @param {ExtrasState} state
 * @param {Item5e} item
 * @param {string} [activityId]
 * @returns {Promise<boolean>}  Was it added?
 */
export async function attachExtra(state, item, activityId) {
  if ( !item || (item.actor !== state.actor) ) {
    ui.notifications.warn("MULTIATTACK.Features.WrongActor", { localize: true });
    return false;
  }
  const activities = state.attackActivities(item).filter(a => a.canUse !== false);
  let activity = activityId ? activities.find(a => a.id === activityId) : null;
  if ( !activity ) {
    if ( activities.length > 1 ) activity = await state.chooseActivity(item);
    else activity = activities[0];
  }
  if ( !activity ) return false;
  const existing = state.list.find(e => (e.uuid === item.uuid) && (e.activity === activity.id));
  if ( existing ) existing.count = Math.min(existing.count + 1, state.max);
  else state.list.push(describeExtra(item, activity));
  return true;
}

/**
 * Wire the steppers, selects and removal. Items are added by drag & drop (see the dialog). Call on every render of the dialog.
 * @param {ApplicationV2} app
 * @param {ExtrasState} state
 */
export function wireExtras(app, state) {
  const part = app.element?.querySelector(".multi-attack-extras");
  if ( !part || part.dataset.wired ) return;
  part.dataset.wired = "true";
  const rerender = () => app.render({ parts: ["multiAttackExtras"] });
  const entryOf = target => state.list[Number(target.closest("[data-extra-index]")?.dataset.extraIndex)];

  // Changes in this part never concern the roll configuration.
  for ( const type of ["change", "input"] ) part.addEventListener(type, async event => {
    event.stopPropagation();
    const entry = entryOf(event.target);
    if ( !entry ) return;
    if ( event.target.matches("select[data-extra-mode]") ) entry.mode = event.target.value;
    else if ( event.target.matches("select[data-extra-target]") ) entry.target = Number(event.target.value) || 0;
    else if ( event.target.matches("select[data-extra-cast]") ) {
      if ( type !== "change" ) return;
      setExtraCast(entry, event.target.value);
      rerender();
    }
    else if ( event.target.matches("input[data-extra-count]") ) {
      entry.count = Math.clamp(Number(event.target.value) || 1, 1, state.max);
      if ( type === "change" ) event.target.value = entry.count;
    }
  });

  part.addEventListener("click", event => {
    const button = event.target.closest("button[data-extra-action]");
    if ( !button ) return;
    event.preventDefault();
    const entry = entryOf(button);
    if ( !entry ) return;
    const action = button.dataset.extraAction;
    if ( action === "remove" ) {
      state.list.splice(state.list.indexOf(entry), 1);
      return rerender();
    }
    entry.count = Math.clamp(entry.count + (action === "increase" ? 1 : -1), 1, state.max);
    const input = button.parentElement.querySelector("input[data-extra-count]");
    if ( input ) input.value = entry.count;
  });
}
