import { MODULE_ID, RSR_TRAY_TAG, TEMPLATES, TEMP_HP_MULTIPLIER, loc, setting } from "./constants.mjs";
import { submenuContextMenuClass } from "./context-menu.mjs";
import { TOOLTIP_CLASS, attackTooltipHtml, stateChip, targetChips, wireTargetLink } from "./attack-tooltip.mjs";

/**
 * Multi Attack styling for RSReforged's chat cards (optional: RSReforged is a recommended module, never required).
 *
 * RSReforged does the rolling; nothing here changes what it rolls or how it applies damage.
 * - Damage, healing and formula sections of a card, and the result of a standalone check or save, become Multi Attack
 *   rows: [marker] [label] [total] [crit], with the vanilla breakdown dropdown (RSReforged's own breakdown, moved into
 *   it, so its rerolls and damage type toggles still work) and RSReforged's apply buttons in the Multi Attack tray's
 *   order and look (one click applies, as in RSReforged). The save button is left as it is.
 * - Attack cards get the Multi Attack row instead of RSReforged's ATTACK and DAMAGE boxes:
 *   [marker] [to hit] [damage] [crit] [apply], with the native breakdown popovers, hit / miss and advantage marks, and
 *   a right-click menu. RSReforged's own sections stay in the card, hidden, and every control of the row forwards its
 *   click to RSReforged's own button (retroactive advantage and critical, add bonus, apply), so the behaviour is
 *   RSReforged's own.
 */

const RSR_ID = "rsreforged";
const BODY_CLASS = "mam-rsr-styling";
const ROW_CLASS = "mam-rsr-rows";
const HIDDEN_CLASS = "mam-rsr-hidden";

/** @returns {boolean} Is RSReforged active in this world? */
export function rsrActive() {
  return !!game.modules.get(RSR_ID)?.active;
}

/** @returns {boolean} Should RSReforged's cards get our styling? */
function enabled() {
  return rsrActive() && !!setting("rsrStyling");
}

/**
 * Register the setting and the hooks (during init).
 */
export function registerRsrStyling() {
  game.settings.register(MODULE_ID, "rsrStyling", {
    name: "MULTIATTACK.Settings.RsrStyling.Name",
    hint: "MULTIATTACK.Settings.RsrStyling.Hint",
    scope: "client",
    config: true,
    type: Boolean,
    default: true,
    onChange: () => {
      applyBodyClass();
      // Cards already in the log get (or lose) the attack row.
      for ( const message of game.messages.contents.slice(-100) ) {
        if ( isRsrCard(message) ) ui.chat?.updateMessage?.(message);
      }
    }
  });

  // Without RSReforged the option is shown but greyed out.
  Hooks.on("renderSettingsConfig", (app, html) => {
    if ( rsrActive() ) return;
    const root = html instanceof HTMLElement ? html : html?.[0];
    const input = root?.querySelector(`[name="${MODULE_ID}.rsrStyling"]`);
    if ( !input ) return;
    input.disabled = true;
    const group = input.closest(".form-group");
    group?.classList.add("disabled");
    const hint = group?.querySelector(".hint, .notes");
    if ( hint ) hint.textContent = `${hint.textContent} ${loc("MULTIATTACK.Settings.RsrStyling.Missing")}`;
  });

  Hooks.once("ready", () => {
    applyBodyClass();
    Hooks.on("openDetachedWindow", (id, win) => applyBodyClass(win?.document));
  });

  // RSReforged builds its sections asynchronously after this hook: watch the card until they are in.
  Hooks.on("dnd5e.renderChatMessage", (message, html) => {
    if ( !enabled() || !(isRsrCard(message) || isCheck(message)) ) return;
    const element = html instanceof HTMLElement ? html : html?.[0];
    if ( element ) watch(element, message);
  });
}

/**
 * Toggle the class that scopes the compact styles.
 * @param {Document} [doc]
 */
function applyBodyClass(doc=document) {
  doc?.body?.classList.toggle(BODY_CLASS, enabled());
}

/**
 * A usage card RSReforged manages (its dnd5e 6 workflow).
 * @param {ChatMessage5e} message
 * @returns {boolean}
 */
function isRsrCard(message) {
  return (message?.type === "usage") && (message.flags?.[RSR_ID]?.workflowVersion === 2);
}

/**
 * A standalone check or save card (RSReforged replaces its roll with its own section when it styles it).
 * @param {ChatMessage5e} message
 * @returns {boolean}
 */
function isCheck(message) {
  return ["check", "save"].includes(message?.type);
}

/* -------------------------------------------- */
/*  Attack row                                  */
/* -------------------------------------------- */

/**
 * Watch a rendered card for RSReforged's sections and turn its attack into a Multi Attack row.
 * @param {HTMLElement} element
 * @param {ChatMessage5e} message
 */
function watch(element, message) {
  let pending = false;
  const run = () => {
    pending = false;
    transformCard(element, message).catch(err => console.error(`${MODULE_ID} | RSReforged styling failed`, err));
  };
  const observer = new MutationObserver(() => {
    if ( pending ) return;
    pending = true;
    requestAnimationFrame(run);
  });
  observer.observe(element, { childList: true, subtree: true });
  // The sections come in right after the render (or once the dice land). A later change re-renders the whole card.
  setTimeout(() => observer.disconnect(), 30000);
  run();
}

/**
 * Restyle what RSReforged has rendered into a card so far.
 * @param {HTMLElement} element
 * @param {ChatMessage5e} message
 */
async function transformCard(element, message) {
  if ( isCheck(message) ) {
    const section = element.querySelector(`.message-content > .rsr-card.rsr-check:not(.${HIDDEN_CLASS})`);
    if ( section ) await transformSection(section, "check", message);
    return;
  }
  widenCheckButtons(element, message);
  const combined = element.querySelector(".message-content > .rsr-native-combined");
  if ( !combined ) return;
  // The attack takes its damage section: leave the other sections until it has.
  if ( !(await transformAttack(combined, message)) ) return;
  for ( const section of combined.querySelectorAll(`:scope > .rsr-card:not(.${HIDDEN_CLASS})`) ) {
    if ( section.classList.contains("rsr-section-damage") ) await transformSection(section, "damage", message);
    // RSReforged's formula roll type is named "roll".
    else if ( section.matches(".rsr-section-roll, .rsr-section-formula") ) await transformSection(section, "formula", message);
  }
}

/**
 * Give a check activity's buttons the look of RSReforged's wide save button ("DC 10 Intelligence (Herbalism Kit)
 * Check"): dnd5e's own small buttons are hidden, and each wide one clicks its button, so the roll is dnd5e's own.
 * The DC is shown only to those dnd5e shows it to (its "Challenge Visibility" setting).
 * @param {HTMLElement} element
 * @param {ChatMessage5e} message
 */
function widenCheckButtons(element, message) {
  const showDC = message.shouldDisplayChallenge ?? game.user.isGM;
  const content = element.querySelector(".message-content");
  const buttons = [...(content?.querySelectorAll('.chat-card button[data-action="rollCheck"]') ?? [])];
  // Built already (built again if something removed them, as the small buttons are hidden by then).
  if ( !buttons.length || content.querySelector(":scope > .mam-wide-checks") ) return;
  // RSReforged's wide button styling, in our own wrapper: RSReforged removes a .rsr-wide-actions of the content's.
  const wrapper = document.createElement("div");
  wrapper.className = "mam-wide-checks";
  const holder = document.createElement("div");
  holder.className = "rsr-wide-actions";
  wrapper.append(holder);
  const card = content.querySelector(":scope > .chat-card");
  if ( card ) card.after(wrapper);
  else content.append(wrapper);
  for ( const button of buttons ) {
    const wide = document.createElement("button");
    wide.type = "button";
    wide.className = "rsr-wide-action";
    const icon = document.createElement("i");
    icon.className = button.querySelector("i")?.className || "fa-solid fa-dice-d20";
    icon.inert = true;
    const label = document.createElement("span");
    label.textContent = checkLabel(button.dataset, { showDC });
    // The full label, with the ability, in the tooltip.
    wide.dataset.tooltip = checkLabel(button.dataset, { full: true, showDC });
    wide.append(icon, label);
    wide.addEventListener("click", event => {
      event.preventDefault();
      event.stopPropagation();
      button.click();
    });
    holder.append(wide);
    (button.closest("li") ?? button).classList.add(HIDDEN_CLASS);
    // The row of buttons goes too, once all of its buttons have (as RSReforged does with the save's).
    const row = button.closest(".icon-row");
    if ( row && ![...row.querySelectorAll("li")].some(li => !li.classList.contains(HIDDEN_CLASS)) ) {
      row.classList.add(HIDDEN_CLASS);
    }
  }
}

/**
 * The label of a check button: "DC 10 Herbalism Kit Check" on the button (one line, as the save's), and in full,
 * "DC 10 Intelligence (Herbalism Kit) Check", for its tooltip.
 * @param {DOMStringMap} data  The button's ability, dc, skill and tool.
 * @param {object} [options]
 * @param {boolean} [options.full]    With the ability alongside the skill or tool.
 * @param {boolean} [options.showDC]  May this user see the DC?
 * @returns {string}
 */
function checkLabel({ ability, dc, skill, tool }, { full=false, showDC=false }={}) {
  const abilityLabel = CONFIG.DND5E.abilities[ability]?.label;
  let what = null;
  if ( skill ) what = CONFIG.DND5E.skills[skill]?.label;
  else if ( tool ) what = dnd5e.documents.Trait?.keyLabel?.(tool, { trait: "tool" }) ?? tool;
  const name = what ? ((full && abilityLabel) ? `${abilityLabel} (${what})` : what) : (abilityLabel ?? "");
  const label = game.i18n.format("MULTIATTACK.Rsr.CheckButton", { name }).trim();
  return (dc && showDC) ? `${game.i18n.format("MULTIATTACK.Rsr.CheckDC", { dc })} ${label}` : label;
}

/**
 * Replace RSReforged's ATTACK and DAMAGE sections of a card with one row.
 * @param {HTMLElement} combined
 * @param {ChatMessage5e} message
 * @returns {Promise<boolean>} False while the attack waits for its damage section.
 */
async function transformAttack(combined, message) {
  const attackSection = combined.querySelector(":scope > .rsr-card.rsr-section-attack");
  if ( !attackSection || attackSection.classList.contains(HIDDEN_CLASS) ) return true;
  const attackMessage = game.messages.get(attackSection.dataset.messageId);
  const roll = attackMessage?.rolls.find(r => r instanceof CONFIG.Dice.D20Roll);
  if ( !roll ) return true;
  const damageSection = [...combined.querySelectorAll(":scope > .rsr-card.rsr-section-damage")]
    .find(s => game.messages.get(s.dataset.messageId)?.type === "damage") ?? null;
  // RSReforged adds its sections one after the other: wait for the damage section when the card has a damage roll.
  const hasDamage = message.getAssociatedRolls?.("damage")?.some(m => (m.visible !== false) && m.isContentVisible);
  if ( hasDamage && !damageSection ) return false;
  const damageMessage = damageSection ? game.messages.get(damageSection.dataset.messageId) : null;

  attackSection.classList.add(HIDDEN_CLASS);
  damageSection?.classList.add(HIDDEN_CLASS);
  const html = await foundry.applications.handlebars.renderTemplate(TEMPLATES.rsrRow,
    await rowContext({ message, attackMessage, roll, attackSection, damageMessage, damageSection, item: message.getAssociatedItem?.() }));
  const wrapper = document.createElement("div");
  wrapper.className = `mam-rows ${ROW_CLASS}`;
  wrapper.innerHTML = html;
  attackSection.before(wrapper);
  addTargets(wrapper, attackMessage);

  // The GM gets the Multi Attack tray under the row (applies to the attack's target, with Undo). Otherwise
  // RSReforged's dnd5e damage tray (its "Damage Apply UI" setting) is kept there. Either finds its damage through the
  // closest data-message-id.
  const rsrTray = damageSection?.querySelector(":scope damage-application");
  const tray = ownTray(damageSection, damageMessage) ? document.createElement(RSR_TRAY_TAG) : rsrTray;
  if ( tray ) {
    const holder = document.createElement("div");
    holder.className = "mam-rsr-tray";
    holder.dataset.messageId = damageSection.dataset.messageId;
    if ( tray !== rsrTray ) {
      tray.classList.add("dnd5e2");
      // Opens or starts collapsed as dnd5e's own tray would (its "Auto-Collapse Chat Trays", by the roll's age).
      holder.append(tray);
      if ( typeof message._collapseTrays === "function" ) {
        message._collapseTrays.call(Object.create(message, { timestamp: { value: damageMessage.timestamp } }), holder);
      }
    }
    else holder.append(tray);
    wrapper.after(holder);
    if ( tray !== rsrTray ) watchVisibility(holder);
  }

  // Breakdown popovers (as dnd5e links them in ChatMessageDataModel#_onRender).
  for ( const popover of wrapper.querySelectorAll(".roll-breakdown[popover]") ) {
    popover.previousElementSibling.popoverTargetElement = popover;
  }
  wireRow(wrapper, { attackSection, damageSection, message });
  return true;
}

/**
 * dnd5e builds a tray's target list only while it is on screen, and learns that from an observer of the whole card,
 * which has already fired when the tray is added later: watch the tray's holder ourselves.
 * @param {HTMLElement} holder
 */
function watchVisibility(holder) {
  const observer = new IntersectionObserver(entries => {
    if ( !holder.isConnected ) return observer.disconnect();
    for ( const { isIntersecting } of entries ) {
      holder.querySelectorAll("recorded-targets").forEach(t => t.visible = isIntersecting);
    }
  });
  observer.observe(holder);
}

/**
 * Does this user get the Multi Attack tray for an attack's damage? The GM, when RSReforged offers applying it.
 * @param {HTMLElement|null} damageSection
 * @param {ChatMessage5e|null} damageMessage
 * @returns {boolean}
 */
function ownTray(damageSection, damageMessage) {
  if ( !game.user.isGM || !damageSection || !damageMessage?.isContentVisible ) return false;
  return !!(sectionApplyButtons(damageSection).length || damageSection.querySelector("damage-application"));
}

/**
 * The attack's targets, as on a Multi Attack card (dnd5e's attack card has none once RSReforged styles it): a pill
 * per target. Hovering one, or the row when there is one target, highlights its token; Shift + click shows it.
 * @param {HTMLElement} wrapper  The row's wrapper.
 * @param {ChatMessage5e} attackMessage
 */
function addTargets(wrapper, attackMessage) {
  const targets = attackMessage.system?.targets ?? [];
  if ( !targets.length || !attackMessage.isContentVisible ) return;
  const showAC = game.user.isGM || (game.settings.get("dnd5e", "attackRollVisibility") === "all");
  const section = document.createElement("section");
  section.className = "icon-row mam-rsr-targets";
  const icon = document.createElement("i");
  icon.className = "fa-fw fa-solid fa-bullseye";
  icon.setAttribute("aria-label", loc("MULTIATTACK.Card.Targets"));
  const list = document.createElement("ul");
  list.className = "unlist targets pills";
  targets.forEach((target, i) => {
    const li = document.createElement("li");
    const pill = document.createElement("target-pill");
    if ( showAC ) pill.dataset.value = (target.ac === null) ? "∞" : String(target.ac);
    const label = document.createElement("label");
    label.textContent = target.name ?? "";
    const datalist = document.createElement("datalist");
    datalist.append(new Option(target.name ?? "", target.token ?? ""));
    pill.append(label, datalist);
    li.append(pill);
    list.append(li);
    wireTargetLink(li, () => targets[i]);
  });
  section.append(icon, list);
  wrapper.before(section);
  if ( targets.length === 1 ) wireTargetLink(wrapper.querySelector(".mam-row"), () => targets[0]);
}

/**
 * Render context of the row.
 * @param {object} data
 * @returns {Promise<object>}
 */
async function rowContext({ message, attackMessage, roll, attackSection, damageMessage, damageSection, item }) {
  const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
  const isPrivate = !attackMessage.isContentVisible;
  // RSReforged's "Hide NPC Roll Results": its masked roll shows "… + hidden" as the formula.
  const hiddenLabel = game.i18n.localize(`${RSR_ID}.chat.hide`);
  const masked = attackSection.querySelector(".dice-formula")?.textContent.includes(hiddenLabel) ?? false;
  const reveal = !masked && (game.user.isGM || (game.settings.get("dnd5e", "attackRollVisibility") !== "none"));

  // Hit / miss, as on a Multi Attack row: critical and fumble always; otherwise against the one target's AC.
  const targets = attackMessage.system?.targets ?? [];
  let state = "";
  if ( !isPrivate && !masked ) {
    if ( roll.isCritical ) state = "hit";
    else if ( roll.isFumble ) state = "miss";
    else if ( (targets.length === 1) && reveal && Number.isFinite(targets[0].ac) ) {
      state = roll.total >= targets[0].ac ? "hit" : "miss";
    }
    else state = "unknown";
  }
  // The GM's hit / miss override (clicking the marker, as on a Multi Attack row), stored on the card.
  const auto = state;
  const override = message?.getFlag(MODULE_ID, "hit");
  const manual = !!state && ["hit", "miss"].includes(override);
  if ( manual ) state = override;
  const canToggle = game.user.isGM && !isPrivate && !masked;

  // Marker tooltip, in dnd5e's tooltip style (as on the Multi Attack card's rows).
  const chips = targets.flatMap(t => targetChips(t));
  const outcome = stateChip(state, { unknown: targets.length ? "MULTIATTACK.Rsr.SeveralTargets" : "MULTIATTACK.Card.Unknown" });
  if ( outcome ) chips.push(outcome);
  const hints = [];
  if ( canToggle ) hints.push({ click: true, label: loc("MULTIATTACK.Tooltip.ToggleHit") });
  if ( (targets.length === 1) && !isPrivate ) {
    hints.push({ click: true, shift: true, label: loc("MULTIATTACK.Tooltip.ShowTarget") });
  }
  const tooltip = attackTooltipHtml({ title: item?.name ?? "", subtitle: loc("MULTIATTACK.Tooltip.Attack"), chips, hints });

  // To hit: dnd5e's compact roll, with the hit / miss mark.
  const rollContext = await roll._prepareChatRenderContext({
    canCrit: true, displayResult: false, isPrivate: isPrivate || (masked && !/\d/.test(totalText(attackSection)))
  });
  const classes = new Set((rollContext.classes ?? "").split(" ").filter(c => c));
  if ( ["hit", "miss"].includes(state) && !classes.has("critical") && !classes.has("fumble") ) {
    classes.add(state === "hit" ? "success" : "failure");
    rollContext.icons ??= [];
    rollContext.icons.push(state === "hit" ? "fa-check" : "fa-xmark");
  }
  rollContext.classes = Array.from(classes).join(" ");
  let attack = await foundry.applications.handlebars.renderTemplate(TEMPLATES.rollCompact, rollContext);
  // A masked breakdown is not shown at all.
  if ( masked ) attack = attack.replace(/<div class="roll-breakdown"[\s\S]*$/, "");

  const mode = roll.options.advantageMode ?? (roll.hasAdvantage ? ADV.ADVANTAGE : roll.hasDisadvantage ? ADV.DISADVANTAGE : ADV.NORMAL);
  const advantage = isPrivate ? "" : (mode === ADV.ADVANTAGE ? "advantage" : mode === ADV.DISADVANTAGE ? "disadvantage" : "");

  // Damage: dnd5e's compact damage total and breakdown.
  let damage = null;
  const damageRolls = damageMessage?.rolls.filter(r => r instanceof CONFIG.Dice.DamageRoll) ?? [];
  if ( damageRolls.length ) {
    const damagePrivate = !damageMessage.isContentVisible;
    const aggregate = CONFIG.DND5E.aggregateDamageDisplay;
    const shown = aggregate ? dnd5e.dice.aggregateDamageRolls(damageRolls) : damageRolls;
    damage = {
      isPrivate: damagePrivate,
      critical: !damagePrivate && damageRolls.some(r => r.isCritical),
      total: damagePrivate ? "?" : shown.reduce((t, r) => t + Math.max(0, r.total), 0),
      parts: damagePrivate ? [] : shown.map(r => {
        const part = r.aggregateTerms();
        part.config = CONFIG.DND5E.damageTypes[part.type] ?? CONFIG.DND5E.healingTypes[part.type] ?? null;
        part.label = part.config?.labelShort ?? part.config?.label ?? "";
        return part;
      })
    };
  }

  const critButton = damageSection?.querySelector('.rsr-overlay-crit [data-action="rsr-retro"]');
  return {
    state, advantage, attack, damage,
    tooltip,
    tooltipClass: TOOLTIP_CLASS,
    canToggle,
    // What the next click sets: the other outcome; back to the automatic one clears the override.
    nextHit: (() => {
      const next = (state === "miss") ? "hit" : "miss";
      return (next === ((auto === "miss") ? "miss" : "hit")) ? "" : next;
    })(),
    miss: state === "miss",
    crit: damage ? { pressed: damage.critical, available: !!critButton && !damage.critical } : null,
    // Damage application is the GM's job, as on the Multi Attack card: through our tray under the row.
    canApply: ownTray(damageSection, damageMessage)
  };
}

/**
 * The displayed total of RSReforged's attack section.
 * @param {HTMLElement} section
 * @returns {string}
 */
function totalText(section) {
  return section.querySelector(".rsr-multiroll .dice-total")?.childNodes[0]?.textContent?.trim()
    ?? section.querySelector(".dice-total")?.textContent?.trim() ?? "";
}

/**
 * Forward a click to one of RSReforged's own (hidden) controls, with the modifier keys.
 * @param {HTMLElement|null} target
 * @param {MouseEvent} [event]
 */
function forward(target, event) {
  if ( !target ) return;
  const Click = target.ownerDocument?.defaultView?.MouseEvent ?? MouseEvent;
  target.dispatchEvent(new Click("click", {
    bubbles: true, cancelable: true, button: 0,
    clientX: event?.clientX ?? 0, clientY: event?.clientY ?? 0,
    shiftKey: !!event?.shiftKey, ctrlKey: !!event?.ctrlKey, altKey: !!event?.altKey, metaKey: !!event?.metaKey
  }));
}

/**
 * Wire the row's buttons and right-click menu to RSReforged's controls.
 * @param {HTMLElement} wrapper
 * @param {object} sections
 */
function wireRow(wrapper, { attackSection, damageSection, message }) {
  const retro = state => attackSection.querySelector(`.rsr-overlay-multiroll [data-action="rsr-retro"][data-state="${state}"]`);
  const crit = () => damageSection?.querySelector('.rsr-overlay-crit [data-action="rsr-retro"]');
  // Our tray under the row (the GM's): the row's apply button and menu go through it, so they can be undone.
  const tray = () => wrapper.nextElementSibling?.querySelector(`:scope > ${RSR_TRAY_TAG}`) ?? null;
  const bonus = type => (type === "attack" ? attackSection : damageSection)?.querySelector(".rsr-addon-bonus-btn");

  // GM: toggle hit / miss (Shift + click is the target's, see attack-tooltip.mjs).
  wrapper.querySelector('[data-mam-rsr="hit"]')?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    if ( !game.user.isGM || !message ) return;
    const next = event.currentTarget.dataset.next;
    if ( next ) message.setFlag(MODULE_ID, "hit", next);
    else message.unsetFlag(MODULE_ID, "hit");
  });

  wrapper.querySelector('[data-mam-rsr="crit"]')?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    forward(crit(), event);
  });
  const applyButton = wrapper.querySelector('[data-mam-rsr="apply"]');
  applyButton?.addEventListener("click", event => {
    event.preventDefault();
    event.stopPropagation();
    tray()?.quickApply(1);
  });
  // Disabled while applied, until Undo.
  const refreshApply = () => {
    if ( !applyButton ) return;
    const applied = !!tray()?.application;
    applyButton.disabled = applied;
    const label = loc(applied ? "MULTIATTACK.Rsr.Applied" : "MULTIATTACK.Rsr.Apply");
    applyButton.dataset.tooltip = label;
    applyButton.ariaLabel = label;
  };
  tray()?.addEventListener("mam-tray:state", refreshApply);
  refreshApply();

  const ContextMenu = submenuContextMenuClass();
  new ContextMenu(wrapper, ".mam-row", [
    { label: "MULTIATTACK.Context.RollMode", icon: "fa-solid fa-dice-d20", group: "roll",
      submenu: () => [
        ["MULTIATTACK.Context.Advantage", "fa-solid fa-angles-up", "kh"],
        ["MULTIATTACK.Context.Disadvantage", "fa-solid fa-angles-down", "kl"]
      ].map(([label, icon, state]) => ({ label, icon, visible: !!retro(state), onClick: event => forward(retro(state), event) })) },
    { label: "MULTIATTACK.Context.ToggleCritical", icon: "fa-solid fa-bolt", group: "roll",
      visible: () => !!crit(), onClick: event => forward(crit(), event) },
    { label: "MULTIATTACK.Rsr.AddBonus", icon: "fa-solid fa-circle-plus", group: "roll",
      submenu: () => [
        ["MULTIATTACK.Rsr.BonusAttack", "fa-solid fa-dice-d20", "attack"],
        ["MULTIATTACK.Rsr.BonusDamage", "fa-solid fa-burst", "damage"]
      ].map(([label, icon, type]) => ({ label, icon, visible: !!bonus(type), onClick: event => forward(bonus(type), event) })) },
    { label: "MULTIATTACK.Context.ApplyTarget", icon: "fa-solid fa-burst", group: "apply",
      visible: () => !!tray() && !tray().application,
      submenu: () => [
        ["MULTIATTACK.Context.Apply", "fa-solid fa-burst", 1],
        ["MULTIATTACK.Context.ApplyHalf", "fa-solid fa-circle-half-stroke", 0.5],
        ["MULTIATTACK.Context.ApplyQuarter", "fa-solid fa-chart-pie", 0.25],
        ["MULTIATTACK.Context.ApplyDouble", "fa-solid fa-explosion", 2],
        ["MULTIATTACK.Context.ApplyHealing", "fa-solid fa-heart", -1],
        ["MULTIATTACK.Context.ApplyTempHP", "fa-solid fa-hourglass-half", TEMP_HP_MULTIPLIER]
      ].map(([label, icon, multiplier]) => ({ label, icon, onClick: () => tray()?.quickApply(multiplier) })) },
    { label: "MULTIATTACK.Context.Undo", icon: "fa-solid fa-rotate-left", group: "apply",
      visible: () => !!tray()?.undoable.length, onClick: () => tray()?.undo() }
  ], { jQuery: false });
}

/* -------------------------------------------- */
/*  Damage, healing, formula and check rows     */
/* -------------------------------------------- */

/**
 * The section's own apply buttons (the whole roll's, not a breakdown part's).
 * @param {HTMLElement} section
 * @returns {HTMLElement[]}
 */
function sectionApplyButtons(section) {
  return [...section.querySelectorAll(
    '.rsr-damage-buttons-xl [data-action^="rsr-apply"], .rsr-damage-buttons [data-action^="rsr-apply"]'
  )].filter(b => !b.closest(".tooltip-part"));
}

/**
 * One of RSReforged's apply buttons.
 * @param {HTMLElement[]} buttons
 * @param {number|"temp"} multiplier
 * @returns {HTMLElement|undefined}
 */
function findApply(buttons, multiplier) {
  return buttons.find(b => (multiplier === "temp") ? (b.dataset.action === "rsr-apply-temp")
    : ((b.dataset.action === "rsr-apply-damage") && (Number(b.dataset.multiplier) === multiplier)));
}

/**
 * Has RSReforged masked this section (its "Hide NPC Roll Results")?
 * @param {HTMLElement} section
 * @returns {boolean}
 */
function isMasked(section) {
  const hiddenLabel = game.i18n.localize(`${RSR_ID}.chat.hide`);
  return [...section.querySelectorAll(".dice-formula, .dice-total")].some(n => n.textContent.includes(hiddenLabel));
}

/**
 * Replace one RSReforged section (damage / healing, formula, or a check's roll) with Multi Attack rows.
 * @param {HTMLElement} section
 * @param {"damage"|"formula"|"check"} type
 * @param {ChatMessage5e} card  The card it is in (the usage card, or the check itself).
 */
async function transformSection(section, type, card) {
  const message = game.messages.get(section.dataset.messageId);
  if ( !message ) return;
  section.classList.add(HIDDEN_CLASS);
  const context = type === "damage" ? damageContext(section, message, card)
    : await rollContext(section, message, type);
  if ( !context ) {
    section.classList.remove(HIDDEN_CLASS);
    return;
  }

  const wrapper = document.createElement("div");
  wrapper.className = `mam-rows ${ROW_CLASS} mam-rsr-block`;
  // RSReforged's rerolls, damage type toggles and dnd5e's tray find their message through this.
  wrapper.dataset.messageId = message.id;
  wrapper.innerHTML = await foundry.applications.handlebars.renderTemplate(TEMPLATES.rsrBlock, context);
  // The tray opens or starts collapsed as dnd5e's own would (its "Auto-Collapse Chat Trays", by the roll's age).
  if ( context.tray && (typeof card._collapseTrays === "function") ) {
    card._collapseTrays.call(Object.create(card, { timestamp: { value: message.timestamp } }), wrapper);
  }
  section.before(wrapper);

  // The dropdowns: RSReforged's own breakdown (formula, dice with their reroll stamps, type toggles), in the vanilla
  // popover. A masked roll gets none.
  const breakdowns = [...section.querySelectorAll(".dice-roll .dice-tooltip-collapser")];
  [...wrapper.querySelectorAll(".mam-rsr-single .roll-breakdown[popover]")].forEach((popover, index) => {
    const button = popover.previousElementSibling;
    const collapser = context.masked ? null : breakdowns[index];
    if ( collapser ) {
      popover.replaceChildren(collapser);
      button.popoverTargetElement = popover;
    } else {
      popover.remove();
      button.classList.add("mam-no-breakdown");
    }
  });

  // The "On Save" note stays under the roll, above the tray.
  const note = section.querySelector(":scope > .rsr-supplement");
  if ( note ) wrapper.querySelector(":scope > .mam-rsr-single:last-of-type")?.after(note);

  wireSection(wrapper, section, type);
}

/**
 * Render context of a damage or healing section.
 * @param {HTMLElement} section
 * @param {ChatMessage5e} message
 * @param {ChatMessage5e} card
 * @returns {object|null}
 */
function damageContext(section, message, card) {
  const rolls = message.rolls.filter(r => r instanceof CONFIG.Dice.DamageRoll);
  if ( !rolls.length ) return null;
  const healing = message.type === "healing";
  const critical = rolls.some(r => r.isCritical);
  // RSReforged's displayed total (it aggregates as dnd5e does).
  const totalNode = section.querySelector(".rsr-damage > .dice-total");
  const total = totalNode?.childNodes[0]?.textContent.trim() || String(rolls.reduce((t, r) => t + Math.max(0, r.total), 0));
  // RSReforged's own title ("Damage", "Damage (Versatile)", "Healing"), localized by it.
  const title = section.querySelector(".rsr-title")?.textContent.replace(/\s+/g, " ").trim()
    || loc(healing ? "DND5E.Healing" : "DND5E.Damage");
  const types = [...new Set([...section.querySelectorAll(".tooltip-part .total .label")]
    .map(n => n.textContent.trim()).filter(t => t && (t !== title)))];

  const critButton = section.querySelector('.rsr-overlay-crit [data-action="rsr-retro"]');
  return {
    kind: healing ? "healing" : "damage",
    icon: healing ? "fa-solid fa-heart" : "fa-solid fa-burst",
    title,
    subtitle: critical ? `${types.join(", ")}${types.length ? " · " : ""}${loc("DND5E.CriticalHit")}` : types.join(", "),
    rows: [{ damage: { total, critical }, state: critical ? "hit" : "" }],
    // Only an attack can crit (a save's or a plain damage roll's dice never double).
    crit: (!healing && canCrit(message, card) && (critButton || critical))
      ? { pressed: critical, available: !!critButton && !critical } : null,
    // The apply tray: damage is the GM's to apply, as on the Multi Attack card (where RSReforged offers applying at
    // all). Healing anyone may apply to their own tokens.
    tray: game.user.isGM
      ? !!(sectionApplyButtons(section).length || section.querySelector("damage-application"))
      : healing
  };
}

/**
 * Can this damage be a critical hit: does it come from an attack?
 * @param {ChatMessage5e} message  The damage message.
 * @param {ChatMessage5e} card     Its usage card.
 * @returns {boolean}
 */
function canCrit(message, card) {
  const activity = message.getAssociatedActivity?.() ?? card?.getAssociatedActivity?.();
  const type = activity?.type ?? message.flags?.dnd5e?.activity?.type ?? card?.flags?.dnd5e?.activity?.type;
  return type === "attack";
}

/**
 * Render context of a formula section or a check's roll: dnd5e's compact roll, with success / failure marks.
 * @param {HTMLElement} section
 * @param {ChatMessage5e} message
 * @param {"formula"|"check"} type
 * @returns {Promise<object|null>}
 */
async function rollContext(section, message, type) {
  const isCheckRoll = type === "check";
  const rolls = isCheckRoll ? message.rolls.filter(r => r instanceof CONFIG.Dice.D20Roll).slice(0, 1) : message.rolls;
  if ( !rolls.length ) return null;
  const masked = isMasked(section);
  const isPrivate = !message.isContentVisible;
  const displayResult = message.shouldDisplayChallenge ?? game.user.isGM;
  const ADV = CONFIG.Dice.D20Roll.ADV_MODE;

  const rows = [];
  for ( const roll of rolls ) {
    let html;
    let state = "";
    let advantage = "";
    if ( masked ) {
      // Only what RSReforged shows: its total ("hidden" when that is what it masks), no dice, no marks.
      const shown = section.querySelector(".rsr-multiroll .dice-total")?.childNodes[0]?.textContent.trim()
        || section.querySelector(".dice-total")?.textContent.trim() || "?";
      html = `<button type="button" class="dice-roll"><span class="icons"></span><span class="result"><strong class="total">${
        foundry.utils.escapeHTML(shown)}</strong></span></button><div class="roll-breakdown" popover></div>`;
    } else {
      const context = await roll._prepareChatRenderContext({ canCrit: true, displayResult, isPrivate });
      html = await foundry.applications.handlebars.renderTemplate(TEMPLATES.rollCompact, context);
      const classes = (context.classes ?? "").split(" ");
      if ( classes.includes("critical") || classes.includes("success") ) state = "hit";
      else if ( classes.includes("fumble") || classes.includes("failure") ) state = "miss";
      if ( roll instanceof CONFIG.Dice.D20Roll ) {
        const mode = roll.options.advantageMode ?? (roll.hasAdvantage ? ADV.ADVANTAGE : roll.hasDisadvantage ? ADV.DISADVANTAGE : ADV.NORMAL);
        advantage = isPrivate ? "" : (mode === ADV.ADVANTAGE ? "advantage" : mode === ADV.DISADVANTAGE ? "disadvantage" : "");
      }
    }
    rows.push({ roll: html, state, advantage });
  }

  const title = isCheckRoll ? null
    : (section.querySelector(".rsr-title")?.textContent.trim() || loc("DND5E.OtherFormula"));
  return {
    kind: isCheckRoll ? "check" : "formula",
    icon: isCheckRoll ? "fa-solid fa-dice-d20" : "fa-solid fa-dice",
    title,
    masked,
    rows,
    crit: null,
    tray: false
  };
}

/**
 * Wire a section's rows to RSReforged's controls: crit, apply, and the right-click menu.
 * @param {HTMLElement} wrapper
 * @param {HTMLElement} section
 * @param {"damage"|"formula"|"check"} type
 */
function wireSection(wrapper, section, type) {
  const crit = () => section.querySelector('.rsr-overlay-crit [data-action="rsr-retro"]');
  const retro = state => section.querySelector(`.rsr-overlay-multiroll [data-action="rsr-retro"][data-state="${state}"]`);
  const bonus = () => section.querySelector(".rsr-addon-bonus-btn");
  const apply = multiplier => findApply(sectionApplyButtons(section), multiplier);
  const stop = event => {
    event.preventDefault();
    event.stopPropagation();
  };

  wrapper.querySelector('[data-mam-rsr="crit"]')?.addEventListener("click", event => {
    stop(event);
    forward(crit(), event);
  });

  const items = [];
  if ( type !== "damage" ) items.push({
    label: "MULTIATTACK.Context.RollMode", icon: "fa-solid fa-dice-d20", group: "roll",
    visible: () => !!(retro("kh") || retro("kl")),
    submenu: () => [
      ["MULTIATTACK.Context.Advantage", "fa-solid fa-angles-up", "kh"],
      ["MULTIATTACK.Context.Disadvantage", "fa-solid fa-angles-down", "kl"]
    ].map(([label, icon, state]) => ({ label, icon, visible: !!retro(state), onClick: event => forward(retro(state), event) }))
  });
  if ( wrapper.querySelector('[data-mam-rsr="crit"]') ) items.push({
    label: "MULTIATTACK.Context.ToggleCritical", icon: "fa-solid fa-bolt", group: "roll",
    visible: () => !!crit(), onClick: event => forward(crit(), event)
  });
  items.push({
    label: "MULTIATTACK.Rsr.AddBonus", icon: "fa-solid fa-circle-plus", group: "roll",
    visible: () => !!bonus(), onClick: event => forward(bonus(), event)
  });
  if ( type === "damage" ) items.push({
    label: "MULTIATTACK.Context.ApplyMenu", icon: "fa-solid fa-burst", group: "apply",
    visible: () => game.user.isGM && (sectionApplyButtons(section).length > 0),
    submenu: () => [
      ["MULTIATTACK.Context.Apply", "fa-solid fa-burst", 1],
      ["MULTIATTACK.Context.ApplyHalf", "fa-solid fa-circle-half-stroke", 0.5],
      ["MULTIATTACK.Context.ApplyQuarter", "fa-solid fa-chart-pie", 0.25],
      ["MULTIATTACK.Context.ApplyDouble", "fa-solid fa-explosion", 2],
      ["MULTIATTACK.Context.ApplyHealing", "fa-solid fa-heart", -1],
      ["MULTIATTACK.Context.ApplyTempHP", "fa-solid fa-hourglass-half", "temp"]
    ].map(([label, icon, multiplier]) => ({
      label, icon, visible: !!apply(multiplier), onClick: event => forward(apply(multiplier), event)
    }))
  });
  const ContextMenu = submenuContextMenuClass();
  new ContextMenu(wrapper, ".mam-row", items, { jQuery: false });
}
