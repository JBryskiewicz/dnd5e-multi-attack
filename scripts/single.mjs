import { MODULE_ID, setting } from "./constants.mjs";
import { canMultiAttack } from "./dialog.mjs";
import { performMultiAttack, resolveUsage } from "./roller.mjs";
import { spellCount, spellRule } from "./spell-rules.mjs";

/**
 * Auto-roll single attacks (world setting "singleAutoRoll", on by default).
 *
 * A plain use of an attack activity (clicking a weapon, an NPC's Bite, Fire Bolt...) does not post the native usage
 * card with its Attack and Damage buttons. The usage still runs natively (its dialog for spell slots, consumption,
 * concentration, templates), but its card is not created: the attack and its damage are rolled at once and posted as
 * one compact Multi Attack card. That card carries the usage card's description and effects, and keeps everything a
 * Multi Attack row can do afterwards (advantage / disadvantage, critical, hit / miss, apply, undo).
 */

/** Marks a usage taken over by this module. */
const FLAG = "multiAttackSingle";

/**
 * Register the hooks (during init).
 */
export function registerSingleAttack() {
  const id = Hooks.on("dnd5e.preUseActivity", onPreUse);
  Hooks.on("dnd5e.postUseActivity", onPostUse);
  // Run before roll automation modules (RSReforged): once this hook asked for no usage card, they leave it alone.
  Hooks.once("ready", () => {
    const list = Hooks.events["dnd5e.preUseActivity"];
    const index = list?.findIndex(entry => entry.id === id) ?? -1;
    if ( index > 0 ) list.unshift(...list.splice(index, 1));
  });
}

/**
 * Take over a plain use of an attack activity.
 * @param {Activity} activity
 * @param {ActivityUseConfiguration} usageConfig
 * @param {ActivityDialogConfiguration} dialogConfig
 * @param {ActivityMessageConfiguration} messageConfig
 */
function onPreUse(activity, usageConfig, dialogConfig, messageConfig) {
  if ( !setting("singleAutoRoll") ) return;
  if ( activity.type !== "attack" ) return;
  // Uses driven by something else: Multi Attack's own (vanilla), or callers that want the card data or roll
  // themselves.
  if ( usageConfig.vanilla || (usageConfig.subsequentActions === false) || (messageConfig.create === false) ) return;
  if ( !canMultiAttack(activity.item) ) return;
  usageConfig[FLAG] = true;
  // `vanilla` and no card: RSReforged skips its quick roll. No subsequent action: dnd5e does not open its attack roll.
  usageConfig.vanilla = true;
  usageConfig.subsequentActions = false;
  messageConfig.create = false;
}

/**
 * The usage happened (consumption, concentration...): roll the attack and its damage onto one card.
 * @param {Activity} activity
 * @param {ActivityUseConfiguration} usageConfig
 * @param {ActivityUsageResults} results
 */
function onPostUse(activity, usageConfig, results) {
  if ( !usageConfig[FLAG] ) return;
  rollSingle(activity, usageConfig, results).catch(err => {
    console.error(`${MODULE_ID} | Single attack roll failed`, err);
  });
}

/**
 * @param {Activity} used          The activity of the item clone the usage worked with.
 * @param {ActivityUseConfiguration} usageConfig
 * @param {ActivityUsageResults} results
 * @returns {Promise<ChatMessage|null>}
 */
async function rollSingle(used, usageConfig, results) {
  const item = used.item.actor?.items.get(used.item.id);
  const activity = item?.system.activities.get(used.id);
  if ( !activity ) return null;
  const data = results.message ?? {};
  const system = data.system ?? {};
  const { rollActivity, scaling } = resolveUsage(activity, { message: data });

  // Ctrl / Alt (dnd5e's skip-dialog keys) still pick the roll mode up front. Otherwise the actor's own advantage
  // flags decide, as natively.
  const { areKeysPressed } = dnd5e.utils;
  const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
  const event = usageConfig.event;
  let advantageMode;
  if ( areKeysPressed(event, "skipDialogAdvantage") ) advantageMode = ADV.ADVANTAGE;
  else if ( areKeysPressed(event, "skipDialogDisadvantage") ) advantageMode = ADV.DISADVANTAGE;

  // Spells with several attacks of their own (Scorching Ray, Eldritch Blast at higher levels) roll all of them,
  // spread over the targets.
  const targets = system.targets ?? dnd5e.dataModels.chatMessage.fields.TargetsField.getDescriptors();
  const count = spellRule(item) ? Math.max(1, spellCount(item, scaling) ?? 1) : 1;
  const assignments = Array.from({ length: count }, (_, i) => (targets.length ? i % targets.length : null));

  return performMultiAttack(rollActivity, {
    assignments, targets, scaling, advantageMode,
    // The card links the item (its tooltip shows the description, see item-tooltip.mjs). What the native card would
    // have shown is kept as well: it is the tooltip once the item is gone.
    single: count === 1 ? {
      name: item.name,
      img: item.img,
      description: system.description ?? "",
      chatDescription: !!item.system.description?.chat,
      chatFlavor: system.activity?.chatFlavor ?? "",
      effects: system.effects ?? [],
      concentration: system.concentration ?? null
    } : null
  });
}
