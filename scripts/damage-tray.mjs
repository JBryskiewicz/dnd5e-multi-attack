import { MODULE_ID, RSR_TRAY_TAG, TEMP_HP_MULTIPLIER, TRAY_TAG, loc } from "./constants.mjs";
import { measureHp, revertHpChanges } from "./hp-changes.mjs";

/**
 * Multiplier buttons of the tray: healing (a heart), temporary hit points (as RSReforged), then the damage multipliers.
 * @type {{value: number, html: string, tooltip?: string}[]}
 */
const MULTIPLIERS = [
  { value: -1, html: '<i class="fa-solid fa-heart" inert></i>', tooltip: "MULTIATTACK.Tray.Healing" },
  { value: TEMP_HP_MULTIPLIER, html: '<i class="fa-solid fa-hourglass-half" inert></i>', tooltip: "MULTIATTACK.Tray.TempHP" },
  { value: 0.25, html: "¼" },
  { value: 0.5, html: "½" },
  { value: 1, html: "1" },
  { value: 2, html: "2" }
];

/**
 * Register <multi-attack-damage-application>: the native dnd5e damage application tray, but fed only with the
 * damage of attacks that hit. With several targets, each target only receives the attacks aimed at it.
 */
export function defineDamageTray() {
  const Base = dnd5e.applications.components?.DamageApplicationElement
    ?? customElements.get("damage-application");
  if ( !Base || customElements.get(TRAY_TAG) ) return;

  class MultiAttackDamageApplication extends Base {
    static tagName = TRAY_TAG;

    /** @inheritDoc */
    connectedCallback() {
      super.connectedCallback();
      const system = this.chatMessage?.system;
      if ( !system?.getHitDamages ) return;
      this.damages = system.getHitDamages();
      this.#refreshApplyState(system);
    }

    /**
     * Disable Apply when every hit was already applied, and offer Undo for the last total application.
     * @param {MultiAttackMessageData} system
     */
    #refreshApplyState(system) {
      if ( !this.applyButton ) return;
      this.applyButton.disabled = !system.getHitRows().length;

      let row = this.applyButton.closest(".mam-apply-row");
      if ( !row ) {
        row = document.createElement("div");
        row.classList.add("mam-apply-row");
        this.applyButton.replaceWith(row);
        row.append(this.applyButton);
      }
      const last = system.canManage ? system.applied.findLast(a => a.source === "tray") : null;
      let undo = row.querySelector(".mam-undo");
      if ( !last ) {
        undo?.remove();
        return;
      }
      if ( !undo ) {
        undo = document.createElement("button");
        undo.type = "button";
        undo.classList.add("mam-undo");
        undo.dataset.tooltip = loc("MULTIATTACK.Tray.UndoHint");
        undo.ariaLabel = loc("MULTIATTACK.Tray.UndoHint");
        undo.innerHTML = `<i class="fa-solid fa-rotate-left" inert></i><span>${loc("MULTIATTACK.Tray.Undo")}</span>`;
        undo.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          undo.disabled = true;
          this.chatMessage.system.undoApplication(undo.dataset.id);
        });
        row.append(undo);
      }
      undo.dataset.id = last.id;
    }

    /**
     * Multiplier buttons with a heart for healing and an extra half-healing button.
     * @override
     */
    buildMultiplierButtons(active) {
      return multiplierButtons(active);
    }

    /**
     * Calculate with the damage relevant to this particular actor.
     * @inheritDoc
     */
    calculateDamage(actor, options) {
      const previous = this.damages;
      this.damages = this.chatMessage.system.getHitDamages(actor);
      // Temporary hit points: the total, granted only when it beats the actor's current temporary hit points.
      if ( options?.multiplier === TEMP_HP_MULTIPLIER ) {
        const amount = Math.floor(this.damages.reduce((t, d) => t + d.value, 0));
        this.damages = previous;
        const current = Number(actor.system.attributes?.hp?.temp) || 0;
        return { active: {}, potential: {}, temp: amount > current ? amount : 0, tempMax: 0, total: 0 };
      }
      try {
        return super.calculateDamage(actor, options);
      } finally {
        this.damages = previous;
      }
    }

    /**
     * Apply per-target hit damage.
     * @override
     */
    async _onApplyDamage(event) {
      event.preventDefault();
      const system = this.chatMessage.system;
      if ( !system.canManage || !system.getHitRows().length ) return;
      this.applyButton.disabled = true;
      const rows = new Set();
      const changes = [];
      try {
        for ( const option of this.targetList.querySelectorAll("option") ) {
          const token = fromUuidSync(option.value);
          if ( !token?.isOwner || !token.actor ) continue;
          // The tray's choices for this target, without the card's rules: each weapon or spell adds its own.
          const options = system.rawApplicationOptions(() => this.getMergedOptions(option.value));
          const hitRows = system.getHitRows(token.actor);
          const change = await system.applyRowsToActor(token.actor, hitRows, options);
          if ( !change ) continue;
          changes.push(change);
          hitRows.forEach(i => rows.add(i));
        }
        // The tray stays open: the card re-renders with Apply disabled and an Undo button.
        await system.recordApplication({ source: "tray", rows: Array.from(rows), multiplier: this.multiplier, changes });
      } finally {
        if ( this.isConnected ) this.applyButton.disabled = !system.getHitRows().length;
      }
    }
  }

  customElements.define(TRAY_TAG, MultiAttackDamageApplication);
  defineRsrDamageTray(Base);
}

/**
 * Build a tray's multiplier buttons (heart, temporary hit points, ¼, ½, 1, 2).
 * @param {number|Set<number>} active
 * @returns {HTMLButtonElement[]}
 */
function multiplierButtons(active) {
  const pressed = active instanceof Set ? active : new Set([active]);
  return MULTIPLIERS.map(({ value, html, tooltip }) => {
    const button = document.createElement("button");
    button.classList.add("multiplier-button", "split-control");
    Object.assign(button, { value, ariaPressed: pressed.has(value), type: "button" });
    if ( tooltip ) {
      button.dataset.tooltip = loc(tooltip);
      button.ariaLabel = loc(tooltip);
    }
    button.insertAdjacentHTML("afterbegin", `<span>${html}</span>`);
    return button;
  });
}

/**
 * Register <multi-attack-rsr-damage-application>: the Multi Attack tray for one ordinary damage or healing roll (an
 * RSReforged section restyled by rsr-style.mjs). The native tray with the Multi Attack multipliers (healing, temporary
 * hit points, ¼, ½, 1, 2), and Undo. Players get it on healing rolls only, with the heart and temporary hit points, to
 * apply to their own tokens.
 *
 * Each user's last application of a roll is remembered in their own user flags (a player can't write another
 * player's message, and every client sees every user): Apply stays disabled until it is undone, even when it changed
 * nothing (a target at full health). A player's Undo reverts their own; the GM sees everyone's and reverts them all.
 * @param {typeof HTMLElement} Base  dnd5e's DamageApplicationElement.
 */
function defineRsrDamageTray(Base) {
  if ( customElements.get(RSR_TRAY_TAG) ) return;

  // Someone applied or undid: every open tray shows it.
  Hooks.on("updateUser", (user, changes) => {
    if ( !foundry.utils.hasProperty(changes, `flags.${MODULE_ID}`) ) return;
    for ( const tray of document.querySelectorAll(RSR_TRAY_TAG) ) tray.refreshState?.();
  });

  /** Multipliers a player may use: healing and temporary hit points. */
  const PLAYER_MULTIPLIERS = new Set([-1, TEMP_HP_MULTIPLIER]);

  class RsrDamageApplication extends Base {
    static tagName = RSR_TRAY_TAG;

    /** @returns {string} The user flag holding this roll's application. */
    get #flagKey() {
      return `rsrApplied.${this.chatMessage?.id}`;
    }

    /** @returns {object|null} This user's application of this roll, if not undone. */
    get application() {
      if ( !this.chatMessage ) return null;
      return game.user.getFlag(MODULE_ID, this.#flagKey) ?? null;
    }

    /**
     * The applications this user can undo: their own, or, for a GM, everyone's.
     * @returns {{user: User, application: object}[]}
     */
    get undoable() {
      if ( !this.chatMessage ) return [];
      const users = game.user.isGM ? game.users.contents : [game.user];
      return users.map(user => ({ user, application: user.getFlag(MODULE_ID, this.#flagKey) }))
        .filter(e => e.application);
    }

    /**
     * Is this a healing roll? dnd5e heals with healing damage at a positive multiplier, so the heart (−1) would hurt.
     * @type {boolean}
     */
    get healingOnly() {
      const damages = this.damages?.length ? this.damages : (this.chatMessage?.rolls ?? []).map(r => r.options ?? {});
      return !!damages.length && damages.every(d => d.type === "healing");
    }

    /**
     * The multiplier dnd5e should apply: on a healing roll the buttons keep their meaning (the heart heals, the numbers
     * deal that share as damage), so the sign is flipped.
     * @param {DamageApplicationOptions} options
     * @returns {DamageApplicationOptions}
     */
    effectiveOptions(options) {
      if ( !this.healingOnly || (options?.multiplier === TEMP_HP_MULTIPLIER) ) return options;
      return { ...options, multiplier: -(options?.multiplier ?? 1) };
    }

    /**
     * A healing roll starts on the heart. Its message is known only once the tray is in the card, so this is settled
     * the first time the tray builds its buttons or reads its options.
     */
    #applyDefault() {
      if ( this.#defaulted || !this.chatMessage ) return;
      this.#defaulted = true;
      if ( !this.healingOnly && game.user.isGM ) return;
      this.multiplier = -1;
      // Buttons built before the message was known show the old multiplier.
      for ( const button of this.querySelectorAll(".multiplier-button") ) {
        button.ariaPressed = String(Number(button.value) === -1);
      }
    }

    /** Has the default multiplier been settled? */
    #defaulted = false;

    /** @inheritDoc */
    connectedCallback() {
      super.connectedCallback();
      this.#applyDefault();
      this.refreshState();
    }

    /** @inheritDoc */
    getMergedOptions(uuid) {
      this.#applyDefault();
      return super.getMergedOptions(uuid);
    }

    /** @override */
    buildMultiplierButtons(active) {
      // The tray's own row is built with its global multiplier, which the default may just have changed.
      if ( !this.#defaulted && (typeof active === "number") ) {
        this.#applyDefault();
        active = this.multiplier;
      }
      const buttons = multiplierButtons(active);
      return game.user.isGM ? buttons : buttons.filter(b => PLAYER_MULTIPLIERS.has(Number(b.value)));
    }

    /**
     * Temporary hit points: the total, granted only when it beats the actor's current temporary hit points.
     * @inheritDoc
     */
    calculateDamage(actor, options) {
      if ( options?.multiplier !== TEMP_HP_MULTIPLIER ) return super.calculateDamage(actor, this.effectiveOptions(options));
      const amount = Math.floor(this.damages.reduce((t, d) => t + d.value, 0));
      const current = Number(actor.system.attributes?.hp?.temp) || 0;
      return { active: {}, potential: {}, temp: amount > current ? amount : 0, tempMax: 0, total: 0 };
    }

    /**
     * Apply to the listed targets this user owns, measuring each change so it can be undone.
     * @override
     */
    async _onApplyDamage(event) {
      event.preventDefault();
      const uuids = Array.from(this.targetList.querySelectorAll("option"), o => o.value);
      await this.#apply(uuids);
    }

    /**
     * Apply from outside the tray (an attack row's button or menu), with a given multiplier: to the roll's recorded
     * targets the tray has checked, or the selected tokens when the tray is in that mode or nothing was targeted.
     * Works with the tray collapsed (its target list is only built while it is open and on screen).
     * @param {number} multiplier
     * @returns {Promise<boolean>} Was anything applied?
     */
    async quickApply(multiplier) {
      if ( !this.chatMessage || this.application ) return false;
      const recorded = (this.chatMessage.system?.targets ?? []).map(t => t.token).filter(Boolean);
      const mode = this.targetList?.targetingMode ?? "targeted";
      const uuids = ((mode === "targeted") && recorded.length)
        ? recorded.filter(u => this.targetList?.targetChecked(u) ?? true)
        : (canvas.tokens?.controlled ?? []).filter(t => t.actor).map(t => t.document.uuid);
      if ( !uuids.length ) {
        ui.notifications.warn("MULTIATTACK.Tray.NoTargets", { localize: true });
        return false;
      }
      return this.#apply(uuids, multiplier);
    }

    /**
     * Apply to the given tokens this user owns, measuring each change so it can be undone.
     * @param {string[]} uuids          Token UUIDs.
     * @param {number} [forceMultiplier]  Replaces the tray's multiplier for every target.
     * @returns {Promise<boolean>} Was anything applied?
     */
    async #apply(uuids, forceMultiplier) {
      if ( this.application ) return false;
      if ( this.applyButton ) this.applyButton.disabled = true;
      const changes = [];
      let multiplier = forceMultiplier ?? this.multiplier;
      try {
        for ( const uuid of uuids ) {
          const token = fromUuidSync(uuid);
          const actor = token?.actor;
          if ( !token?.isOwner || !actor ) continue;
          const options = this.getMergedOptions(uuid);
          if ( forceMultiplier !== undefined ) options.multiplier = forceMultiplier;
          if ( !game.user.isGM && !PLAYER_MULTIPLIERS.has(options.multiplier) ) continue;
          multiplier = options.multiplier;
          changes.push(await measureHp(actor, () => (options.multiplier === TEMP_HP_MULTIPLIER)
            ? actor.applyTempHP(Math.floor(this.damages.reduce((t, d) => t + d.value, 0)))
            : actor.applyDamage(this.damages, { ...this.effectiveOptions(options), isDelta: true, origin: this.chatMessage })));
        }
        // Remembered even when nothing changed, so Apply waits for Undo either way.
        if ( changes.length ) await this.#remember({ id: foundry.utils.randomID(), multiplier, changes });
        return changes.length > 0;
      } finally {
        if ( this.isConnected ) this.refreshState();
      }
    }

    /**
     * Remember this user's application, forgetting those of messages that are gone.
     * @param {object} application
     */
    async #remember(application) {
      const stored = game.user.getFlag(MODULE_ID, "rsrApplied") ?? {};
      const update = { [`flags.${MODULE_ID}.rsrApplied.${this.chatMessage.id}`]: application };
      for ( const id of Object.keys(stored) ) {
        if ( !game.messages.has(id) ) update[`flags.${MODULE_ID}.rsrApplied.-=${id}`] = null;
      }
      await game.user.update(update);
    }

    /**
     * Undo what this user can (their own application, or everyone's for a GM) and allow applying again.
     */
    async undo() {
      for ( const { user, application } of this.undoable ) {
        await revertHpChanges(application.changes);
        await user.unsetFlag(MODULE_ID, this.#flagKey);
      }
      if ( this.isConnected ) this.refreshState();
    }

    /**
     * Apply and Undo on one line: Apply while this user has applied nothing, Undo while there is something to undo.
     */
    refreshState() {
      this.dispatchEvent(new Event("mam-tray:state"));
      if ( !this.applyButton ) return;
      let row = this.applyButton.closest(".mam-apply-row");
      if ( !row ) {
        row = document.createElement("div");
        row.classList.add("mam-apply-row");
        this.applyButton.replaceWith(row);
        row.append(this.applyButton);
      }
      this.applyButton.disabled = !!this.application;
      const undoable = this.undoable;
      let undo = row.querySelector(".mam-undo");
      if ( !undoable.length ) {
        undo?.remove();
        return;
      }
      if ( !undo ) {
        undo = document.createElement("button");
        undo.type = "button";
        undo.classList.add("mam-undo");
        undo.innerHTML = `<i class="fa-solid fa-rotate-left" inert></i><span>${loc("MULTIATTACK.Tray.Undo")}</span>`;
        undo.addEventListener("click", event => {
          event.preventDefault();
          event.stopPropagation();
          undo.disabled = true;
          this.undo().finally(() => undo.disabled = false);
        });
        row.append(undo);
      }
      // Whose: the targets, with the user who applied when it wasn't this one.
      const names = undoable.map(({ user, application }) => {
        const targets = application.changes.map(c => c.name).join(", ");
        return user.isSelf ? targets : `${targets} (${user.name})`;
      }).join("; ");
      undo.dataset.tooltip = `${loc("MULTIATTACK.Tray.UndoLast")}: ${foundry.utils.escapeHTML(names)}`;
      undo.ariaLabel = loc("MULTIATTACK.Tray.UndoLast");
    }
  }

  customElements.define(RSR_TRAY_TAG, RsrDamageApplication);
}
