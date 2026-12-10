import { MODULE_ID } from "./constants.mjs";

/**
 * The item link on a single attack card (single.mjs) shows dnd5e's own rich item tooltip, like every content link.
 * dnd5e's tooltip always shows the item's full description and ignores "Conceal Item Descriptions". On our links only
 * (`data-mam-item-tooltip`), the description is replaced with what the native chat card would have shown:
 * - the chat description when the item has one (everyone sees it);
 * - otherwise nothing for players when the GM conceals item descriptions;
 * - otherwise the full description.
 * Every other tooltip is left alone.
 */

const ITEM_TOOLTIP = "systems/dnd5e/templates/items/parts/item-tooltip.hbs";
export const ITEM_TOOLTIP_CLASSES = ["dnd5e2", "dnd5e-tooltip", "item-tooltip", "document-tooltip"];

/**
 * Wrap Item5e#richTooltip (once dnd5e has set its document class).
 */
export function registerItemTooltip() {
  Hooks.once("setup", () => {
    const proto = CONFIG.Item.documentClass?.prototype;
    const original = proto?.richTooltip;
    if ( typeof original !== "function" ) return;
    proto.richTooltip = function(options={}) {
      const element = game.tooltip?.element;
      if ( !element?.dataset || !("mamItemTooltip" in element.dataset) || (element.dataset.uuid !== this.uuid) ) {
        return original.call(this, options);
      }
      return cardTooltip(this, element, options).catch(err => {
        console.warn(`${MODULE_ID} | Item tooltip failed, using dnd5e's`, err);
        return original.call(this, options);
      });
    };
  });
}

/**
 * May the current user read an item's description on a chat card? Same rule as dnd5e's concealment: players don't
 * see it when the GM conceals item descriptions, unless the item has a chat description.
 * @param {boolean} hasChatDescription
 * @returns {boolean}
 */
export function showsItemDescription(hasChatDescription) {
  return hasChatDescription || game.user.isGM || !game.settings.get("dnd5e", "concealItemDescriptions");
}

/**
 * dnd5e's item tooltip, with the description the native chat card would show.
 * @param {Item5e} item
 * @param {HTMLElement} element        The hovered link.
 * @param {object} options             Options dnd5e passed to richTooltip.
 * @returns {Promise<{content: string, classes: string[]}>}
 */
async function cardTooltip(item, element, options) {
  const system = item.system;
  const activity = system.activities?.get(element.dataset.mamActivity) ?? undefined;
  const context = await system.getTooltipData({ ...options, activity });
  if ( showsItemDescription(!!system.description?.chat) ) {
    // Chat description, or the description (the unidentified one when unidentified), as on the chat card.
    const card = await system.getCardData({ activity, identified: game.user.isGM ? true : undefined });
    context.description = card.description;
  }
  else context.description = "";
  const template = system.constructor.ITEM_TOOLTIP_TEMPLATE ?? ITEM_TOOLTIP;
  return {
    content: await foundry.applications.handlebars.renderTemplate(template, context),
    classes: ITEM_TOOLTIP_CLASSES
  };
}

/**
 * The same tooltip built from a card's stored copy, for when the item is gone.
 * @param {{name: string, img: string, subtitle?: string, description?: string}} data
 * @returns {Promise<string>}
 */
export async function storedItemTooltip({ name, img, subtitle="", description="" }) {
  return foundry.applications.handlebars.renderTemplate(ITEM_TOOLTIP, {
    name, img, subtitle, description, properties: [], config: CONFIG.DND5E
  });
}
