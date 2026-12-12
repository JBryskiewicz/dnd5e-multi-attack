import { loc } from "./constants.mjs";

/**
 * The tooltip of an attack's marker (the row number on a Multi Attack card, the crosshair of a single attack), in
 * dnd5e's tooltip style (as its rule tooltips: Vex, Nick...), and the target links: hovering highlights the target's
 * token on the map, Shift + click pans and zooms onto it.
 */

/** Classes of the tooltip element. */
export const TOOLTIP_CLASS = "dnd5e2 dnd5e-tooltip mam-attack-tooltip";

/**
 * @typedef AttackTooltipChip
 * @property {string} label
 * @property {string} [icon]   Font Awesome classes.
 * @property {string} [state]  "hit", "miss" or "muted".
 */

/**
 * @typedef AttackTooltipHint
 * @property {string} label
 * @property {boolean} [shift]  Shift + click (otherwise a plain click). Without `click`, a plain line.
 * @property {boolean} [click]
 */

/**
 * Build the tooltip's HTML.
 * @param {object} data
 * @param {string} data.title               Weapon or spell name.
 * @param {string} [data.subtitle]          "Attack 3".
 * @param {AttackTooltipChip[]} [data.chips]
 * @param {AttackTooltipHint[]} [data.hints]
 * @returns {string}
 */
export function attackTooltipHtml({ title, subtitle, chips=[], hints=[] }) {
  const esc = foundry.utils.escapeHTML;
  const chip = c => `<li class="mam-chip${c.state ? ` ${c.state}` : ""}">`
    + `${c.icon ? `<i class="${c.icon}" inert></i>` : ""}<span>${esc(c.label)}</span></li>`;
  const mouse = '<i class="fa-solid fa-computer-mouse" inert></i>';
  const hint = h => {
    const keys = h.click ? `<span class="mam-keys">${h.shift ? "<kbd>Shift</kbd>+" : ""}${mouse}</span>` : "";
    return `<li><span>${esc(h.label)}</span>${keys}</li>`;
  };
  return '<section class="content">'
    + `<header class="mam-tooltip-header"><h4>${esc(title ?? "")}</h4>`
    + `${subtitle ? `<span>${esc(subtitle)}</span>` : ""}</header>`
    + (chips.length ? `<ul class="mam-chips">${chips.map(chip).join("")}</ul>` : "")
    + (hints.length ? `<ul class="mam-hints">${hints.map(hint).join("")}</ul>` : "")
    + "</section>";
}

/**
 * Chips of a target: its name and, when it may be shown, its AC.
 * @param {TargetDescriptor5e} target
 * @returns {AttackTooltipChip[]}
 */
export function targetChips(target) {
  const chips = [{ icon: "fa-solid fa-crosshairs", label: target.name ?? "" }];
  const showAC = game.user.isGM || (game.settings.get("dnd5e", "attackRollVisibility") === "all");
  if ( showAC ) chips.push({ icon: "fa-solid fa-shield", label: `${loc("DND5E.AC")} ${target.ac ?? "∞"}` });
  return chips;
}

/**
 * Chip of an attack's outcome.
 * @param {"hit"|"miss"|"unknown"|"void"} state
 * @param {object} [labels]
 * @param {string} [labels.unknown]  Label of an unknown outcome.
 * @returns {AttackTooltipChip|null}
 */
export function stateChip(state, { unknown="MULTIATTACK.Card.Unknown" }={}) {
  switch ( state ) {
    case "hit": return { icon: "fa-solid fa-check", label: loc("MULTIATTACK.Card.Hit"), state: "hit" };
    case "miss": return { icon: "fa-solid fa-xmark", label: loc("MULTIATTACK.Card.Miss"), state: "miss" };
    case "void": return { icon: "fa-solid fa-ban", label: loc("MULTIATTACK.Card.Voided"), state: "muted" };
    case "unknown": return { icon: "fa-solid fa-question", label: loc(unknown), state: "muted" };
    default: return null;
  }
}

/**
 * Hovering an element highlights its target's token on the map (as dnd5e does for its own target lists); Shift +
 * click pans and zooms onto it. Shift + click never reaches the element's own buttons.
 * @param {HTMLElement} el
 * @param {() => (TargetDescriptor5e|null)} targetOf  Its target, read when used.
 */
export function wireTargetLink(el, targetOf) {
  if ( !el || el.dataset.mamTarget ) return;
  el.dataset.mamTarget = "true";
  const { TargetsField } = dnd5e.dataModels.chatMessage.fields;
  let highlighted = null;
  const tokenOf = () => {
    const target = targetOf();
    if ( !target ) return null;
    const { token } = TargetsField.resolve({ actor: target.uuid, token: target.token });
    return token?.isVisible ? token : null;
  };
  const hoverOut = event => {
    highlighted?._onHoverOut(event);
    highlighted = null;
  };
  el.addEventListener("pointerenter", event => {
    const token = tokenOf();
    if ( !token || token.controlled ) return;
    hoverOut(event);
    token._onHoverIn(event, { hoverOutOthers: true });
    highlighted = token;
  });
  el.addEventListener("pointerleave", hoverOut);
  el.addEventListener("click", event => {
    if ( !event.shiftKey ) return;
    const token = tokenOf();
    if ( !token ) return;
    event.preventDefault();
    event.stopPropagation();
    // Closer in, never further out than the current view. The token is not selected: selection decides what
    // "apply to selected" damages.
    const scale = Math.max(canvas.stage.scale.x, 1.5);
    canvas.animatePan({ x: token.center.x, y: token.center.y, scale, duration: 250 });
  }, { capture: true });
}
