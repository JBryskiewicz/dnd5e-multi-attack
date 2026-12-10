import { TEMP_HP_MULTIPLIER, TRAY_TAG, loc } from "./constants.mjs";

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
}
