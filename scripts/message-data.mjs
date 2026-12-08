import { MODULE_ID, TEMPLATES, loc } from "./constants.mjs";
import { preserveDice, setAdvantageMode, showDice, withoutAutoAnimations } from "./roll-utils.mjs";
import { refundDeltas, spendFeature } from "./features.mjs";

/**
 * Build the chat message data model class. Created lazily (during init) because it extends a dnd5e class.
 * @returns {typeof foundry.abstract.TypeDataModel}
 */
export function createMessageDataClass() {
  const { RollMessageData } = dnd5e.dataModels.chatMessage;
  const {
    ArrayField, BooleanField, DocumentIdField, NumberField, ObjectField, SchemaField, SetField, StringField
  } = foundry.data.fields;
  const renderTemplate = foundry.applications.handlebars.renderTemplate;

  /**
   * @typedef MultiAttackRow
   * @property {number} attack          Index of the attack (D20) roll in the message's rolls.
   * @property {number[]} damage        Indices of the normal damage rolls (may be empty until needed).
   * @property {number[]} critDamage    Indices of the critical damage rolls (may be empty until needed).
   * @property {"crit"|"normal"|null} critical  Manual critical override.
   * @property {"hit"|"miss"|null} hit  Manual hit/miss override.
   * @property {number|null} target     Index into `targets` this attack is aimed at.
   * @property {boolean} voided         The attack was taken back (e.g. its feature was refunded): no hit, no damage.
   */

  class MultiAttackMessageData extends RollMessageData {

    /** @inheritDoc */
    static defineSchema() {
      const indices = () => new ArrayField(new NumberField({ integer: true, min: 0, nullable: false }));
      return {
        ...super.defineSchema(),
        ability: new StringField({ blank: false, initial: null, nullable: true }),
        ammunition: new DocumentIdField({ initial: null, nullable: true }),
        mastery: new StringField({ blank: false, initial: null, nullable: true }),
        mode: new StringField({ blank: false, initial: null, nullable: true }),
        scaling: new NumberField({ integer: true, min: 0, initial: 0 }),
        applicationOptions: new SchemaField({
          downgrade: new SetField(new StringField(), { required: false }),
          ignore: new SchemaField({
            immunity: new SetField(new StringField(), { required: false }),
            resistance: new SetField(new StringField(), { required: false }),
            vulnerability: new SetField(new StringField(), { required: false })
          }, { required: false })
        }, { required: false }),
        rows: new ArrayField(new SchemaField({
          attack: new NumberField({ integer: true, min: 0, nullable: false, required: true }),
          damage: indices(),
          critDamage: indices(),
          critical: new StringField({ choices: ["crit", "normal"], blank: false, initial: null, nullable: true }),
          hit: new StringField({ choices: ["hit", "miss"], blank: false, initial: null, nullable: true }),
          target: new NumberField({ integer: true, min: 0, initial: null, nullable: true }),
          voided: new BooleanField({ initial: false })
        })),
        features: new ArrayField(new SchemaField({
          uuid: new StringField({ blank: false, required: true }),
          activity: new StringField({ blank: false, initial: null, nullable: true }),
          name: new StringField(),
          img: new StringField(),
          limited: new BooleanField(),
          uses: new NumberField({ integer: true, min: 0, initial: 0 }),
          deltas: new ObjectField(),
          refunded: new BooleanField()
        })),
        applied: new ArrayField(new SchemaField({
          id: new StringField({ blank: false, required: true }),
          source: new StringField({ choices: ["row", "tray"], blank: false, required: true }),
          rows: indices(),
          multiplier: new NumberField({ initial: 1 }),
          user: new StringField({ blank: false, initial: null, nullable: true }),
          changes: new ArrayField(new SchemaField({
            actor: new StringField({ blank: false, required: true }),
            name: new StringField(),
            value: new NumberField({ initial: 0 }),
            temp: new NumberField({ initial: 0 }),
            tempmax: new NumberField({ initial: 0 })
          }))
        }))
      };
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    static metadata = Object.freeze(foundry.utils.mergeObject(super.metadata, {
      template: TEMPLATES.card,
      actions: {
        mamToggleHit: MultiAttackMessageData.#onToggleHit,
        mamToggleCrit: MultiAttackMessageData.#onToggleCrit,
        mamApply: MultiAttackMessageData.#onApply,
        mamRefund: MultiAttackMessageData.#onRefund,
        mamRollMode: MultiAttackMessageData.#onRollMode
      }
    }, { inplace: false }));

    /* -------------------------------------------- */
    /*  Properties                                  */
    /* -------------------------------------------- */

    /**
     * The native message-level "apply damage" options would apply every roll (including d20s), so disable
     * them. Damage is applied through the rows and the tray instead.
     * @override
     */
    get canApplyDamage() {
      return false;
    }

    /** @override */
    get canCrit() {
      return true;
    }

    /** @override */
    get displayResult() {
      return game.user.isGM || (dnd5e.settings.attackRollVisibility !== "none");
    }

    /**
     * Can the current user change the rolls of this card (advantage / disadvantage, critical)?
     * The player who rolled it and GMs.
     * @type {boolean}
     */
    get canEdit() {
      return this.parent.isOwner;
    }

    /**
     * Can the current user decide outcomes: hit / miss, targets, damage application and undo? GMs only.
     * @type {boolean}
     */
    get canManage() {
      return game.user.isGM;
    }

    /**
     * Warn and refuse when the current user may not manage this card.
     * @returns {boolean}
     */
    #checkManage() {
      if ( this.canManage ) return true;
      ui.notifications.warn("MULTIATTACK.Warning.GMOnly", { localize: true });
      return false;
    }

    /* -------------------------------------------- */
    /*  Row helpers                                 */
    /* -------------------------------------------- */

    /**
     * @param {MultiAttackRow} row
     * @returns {D20Roll|undefined}
     */
    getAttackRoll(row) {
      return this.parent.rolls[row.attack];
    }

    /**
     * Is the damage of this row critical (manual override, otherwise from the d20)?
     * @param {MultiAttackRow} row
     * @param {Roll[]} [rolls]
     * @returns {boolean}
     */
    isRowCritical(row, rolls=this.parent.rolls) {
      if ( row.critical ) return row.critical === "crit";
      return rolls[row.attack]?.isCritical === true;
    }

    /**
     * Damage rolls currently in effect for a row.
     * @param {MultiAttackRow} row
     * @param {Roll[]} [rolls]
     * @returns {DamageRoll[]}
     */
    getDamageRolls(row, rolls=this.parent.rolls) {
      const crit = this.isRowCritical(row, rolls);
      let indices = crit ? row.critDamage : row.damage;
      if ( !indices?.length ) indices = crit ? row.damage : row.critDamage; // Fallback while not rolled.
      return (indices ?? []).map(i => rolls[i]).filter(r => r);
    }

    /**
     * Evaluate whether a row hit.
     * @param {MultiAttackRow} row
     * @param {object} [options]
     * @param {boolean} [options.reveal]  May target AC be used? Defaults to displayResult.
     * @returns {{ auto: boolean|null, hit: boolean, manual: boolean, state: "hit"|"miss"|"unknown"|"void" }}
     */
    evaluateRow(row, { reveal=this.displayResult }={}) {
      if ( row.voided ) return { auto: null, hit: false, manual: false, state: "void" };
      const roll = this.getAttackRoll(row);
      let auto = null;
      if ( roll ) {
        if ( roll.isFumble ) auto = false;
        else if ( roll.isCritical ) auto = true;
        else {
          const target = this.targets[row.target];
          if ( target && reveal ) auto = (target.ac === null) ? false : (roll.total >= target.ac);
        }
      }
      const manual = !!row.hit;
      const hit = manual ? (row.hit === "hit") : (auto ?? true);
      const state = (manual || (auto !== null)) ? (hit ? "hit" : "miss") : "unknown";
      return { auto, hit, manual, state };
    }

    /**
     * Application that used a row's damage, if any.
     * @param {number} index
     * @returns {object|undefined}
     */
    getRowApplication(index) {
      return this.applied.find(a => a.rows.includes(index));
    }

    /**
     * Indices of the rows that hit, have damage and were not applied yet.
     * @param {Actor5e} [actor]  When given and the card has several targets, only rows aimed at this actor count.
     * @returns {number[]}
     */
    getHitRows(actor) {
      let indices = this.rows.map((row, i) => i).filter(i => {
        const row = this.rows[i];
        return !this.getRowApplication(i) && this.evaluateRow(row, { reveal: true }).hit
          && (this.getDamageRolls(row).length > 0);
      });
      if ( actor && (this.targets.length > 1) ) {
        const targets = this.targets.map((t, i) => (t.actor === actor.uuid ? i : -1)).filter(i => i >= 0);
        if ( targets.length ) indices = indices.filter(i => targets.includes(this.rows[i].target));
      }
      return indices;
    }

    /**
     * Damage descriptions for the rows that hit and were not applied yet, suitable for Actor5e#applyDamage.
     * @param {Actor5e} [actor]  When given and the card has several targets, only rows aimed at this actor count.
     * @returns {DamageDescription[]}
     */
    getHitDamages(actor) {
      const rows = this.getHitRows(actor).map(i => this.rows[i]);
      return this.#toDamageDescriptions(rows.flatMap(row => this.getDamageRolls(row)));
    }

    /**
     * Convert damage rolls into damage descriptions.
     * @param {DamageRoll[]} rolls
     * @returns {DamageDescription[]}
     */
    #toDamageDescriptions(rolls) {
      return dnd5e.dice.aggregateDamageRolls(rolls, { respectProperties: true }).map(roll => ({
        properties: new Set(roll.options.properties ?? []),
        type: roll.options.type,
        value: Math.max(0, roll.total)
      }));
    }

    /* -------------------------------------------- */
    /*  Damage application (mirrors DamageMessageData) */
    /* -------------------------------------------- */

    /**
     * @param {DamageApplicationOptions} [base={}]
     * @returns {DamageApplicationOptions}
     */
    getDamageApplicationOptions(base={}) {
      const defaults = this.applicationOptions ?? {};
      const merge = (targetOption, defaultOption) => {
        if ( !defaultOption || (targetOption === true) ) return targetOption;
        if ( defaultOption.has("ALL") ) return true;
        return new Set(targetOption ?? []).union(defaultOption);
      };
      return {
        ...base,
        downgrade: merge(base.downgrade, defaults.downgrade),
        ignore: base.ignore === true ? base.ignore : {
          ...(base.ignore ?? {}),
          immunity: merge(base.ignore?.immunity, defaults.ignore?.immunity),
          resistance: merge(base.ignore?.resistance, defaults.ignore?.resistance),
          vulnerability: merge(base.ignore?.vulnerability, defaults.ignore?.vulnerability)
        },
        multiplier: base.multiplier
      };
    }

    /**
     * @param {"downgrade"|string} option
     * @param {string} type
     * @returns {boolean}
     */
    hasDamageApplicationOption(option, type) {
      const value = option === "downgrade"
        ? this.applicationOptions?.downgrade
        : this.applicationOptions?.ignore?.[option];
      return !!(value?.has(type) || value?.has("ALL"));
    }

    /**
     * Apply the damage of a single row to the currently controlled tokens.
     * @param {number} index
     * @param {number} [multiplier=1]  Negative values heal.
     */
    async applyRowDamage(index, multiplier=1) {
      if ( !this.#checkManage() ) return;
      const row = this.rows[index];
      if ( !row || this.getRowApplication(index) || !this.evaluateRow(row).hit ) return;
      const tokens = (canvas.tokens?.controlled ?? []).filter(t => t.actor);
      if ( !tokens.length ) {
        ui.notifications.warn("MULTIATTACK.Warning.NoTokens", { localize: true });
        return;
      }
      const damages = this.#toDamageDescriptions(this.getDamageRolls(row));
      const options = this.getDamageApplicationOptions({ multiplier });
      const changes = [];
      for ( const token of tokens ) {
        if ( !token.actor.isOwner ) continue;
        changes.push(await this.applyToActor(token.actor, damages, { ...options, isDelta: true }));
      }
      await this.recordApplication({ source: "row", rows: [index], multiplier, changes });
    }

    /**
     * Apply damage to an actor and measure the hit point change, so it can be undone.
     * @param {Actor5e} actor
     * @param {DamageDescription[]} damages
     * @param {DamageApplicationOptions} options
     * @returns {Promise<object>}  The change: actor uuid, name and deltas of hp value, temp and tempmax.
     */
    async applyToActor(actor, damages, options) {
      const read = () => {
        const hp = actor.system.attributes?.hp ?? {};
        return { value: hp.value ?? 0, temp: hp.temp ?? 0, tempmax: hp.tempmax ?? 0 };
      };
      const before = read();
      await actor.applyDamage(damages, { ...options, origin: this.parent });
      const after = read();
      return {
        actor: actor.uuid,
        name: actor.token?.name ?? actor.name,
        value: after.value - before.value,
        temp: after.temp - before.temp,
        tempmax: after.tempmax - before.tempmax
      };
    }

    /**
     * Remember that some rows were applied, which disables them until the application is undone.
     * Only possible for users who can update the message (its author and GMs).
     * @param {object} data
     * @param {"row"|"tray"} data.source
     * @param {number[]} data.rows
     * @param {number} data.multiplier
     * @param {object[]} data.changes
     */
    async recordApplication({ source, rows, multiplier, changes }) {
      if ( !this.canManage || !rows.length || !changes.length ) return;
      const applied = [...foundry.utils.deepClone(this._source.applied ?? []), {
        id: foundry.utils.randomID(), source, rows, multiplier, user: game.user.id, changes
      }];
      await this.parent.update({ "system.applied": applied });
    }

    /**
     * Revert an application: restore the hit points it changed and free its rows.
     * @param {string} id
     */
    async undoApplication(id) {
      if ( !this.#checkManage() ) return;
      const application = this.applied.find(a => a.id === id);
      if ( !application ) return;
      for ( const change of application.changes ) {
        const actor = await fromUuid(change.actor);
        const hp = actor?.system.attributes?.hp;
        if ( !hp || !actor.isOwner ) continue;
        const update = {};
        if ( change.tempmax ) update["system.attributes.hp.tempmax"] = (hp.tempmax ?? 0) - change.tempmax;
        const max = Math.max(0, (hp.max ?? 0) + ((hp.tempmax ?? 0) - (change.tempmax ?? 0)));
        if ( change.value ) update["system.attributes.hp.value"] = Math.clamp(hp.value - change.value, 0, max);
        if ( change.temp ) update["system.attributes.hp.temp"] = Math.max(0, (hp.temp ?? 0) - change.temp);
        if ( !foundry.utils.isEmpty(update) ) await actor.update(update);
      }
      const applied = (this._source.applied ?? []).filter(a => a.id !== id);
      await this.parent.update({ "system.applied": applied });
    }

    /* -------------------------------------------- */
    /*  Retroactive changes                         */
    /* -------------------------------------------- */

    /** Guard against overlapping updates from quick clicks. */
    #busy = false;

    /**
     * Clone rolls & rows, let a callback mutate them, make sure the correct damage rolls exist, then save.
     * @param {(rows: MultiAttackRow[], rolls: Roll[]) => Promise<Roll[]|void>} fn
     *        May return newly created dice to show with Dice So Nice.
     */
    async modify(fn) {
      if ( !this.canEdit ) {
        ui.notifications.warn("MULTIATTACK.Warning.NoPermission", { localize: true });
        return;
      }
      if ( this.#busy ) return;
      this.#busy = true;
      try {
        const rolls = this.parent.rolls.map(r => r.constructor.fromData(r.toJSON()));
        const rows = foundry.utils.deepClone(this._source.rows);
        const initialCount = rolls.length;
        const newDice = (await fn(rows, rolls)) ?? [];
        await this.#ensureDamage(rows, rolls);
        const { whisper, blind } = this.parent;
        if ( newDice.length && (game.settings.get(MODULE_ID, "diceSoNice") !== "none") ) {
          await showDice(newDice, { whisper, blind });
        }
        // Rolls appended here (new damage) are animated by Dice So Nice itself unless it is set to skip this card.
        const skip = this.parent.getFlag("dice-so-nice", "skip");
        const appended = rolls.slice(initialCount);
        if ( skip && appended.length && (game.settings.get(MODULE_ID, "diceSoNice") === "all") ) {
          await showDice(appended, { whisper, blind });
        }
        await this.parent.update({ rolls: rolls.map(r => r.toJSON()), "system.rows": rows });
      } finally {
        this.#busy = false;
      }
    }

    /**
     * Make sure every row has the damage rolls it needs for its current critical state.
     * Missing rolls are rolled through the activity, keeping the dice that were already rolled.
     * @param {MultiAttackRow[]} rows
     * @param {Roll[]} rolls  Mutated: new rolls are appended.
     */
    async #ensureDamage(rows, rolls) {
      let activity;
      for ( const row of rows ) {
        const crit = this.isRowCritical(row, rolls);
        const key = crit ? "critDamage" : "damage";
        const other = crit ? "damage" : "critDamage";
        if ( row[key]?.length || !row[other]?.length ) continue;
        activity ??= this.parent.getAssociatedActivity({ scaled: true });
        if ( !activity ) {
          ui.notifications.warn("MULTIATTACK.Warning.MissingActivity", { localize: true });
          return;
        }
        const ammunition = this.ammunition ? activity.actor?.items.get(this.ammunition) : undefined;
        // A retroactive change on an existing card never plays another Automated Animations animation.
        const created = await withoutAutoAnimations(activity, () => activity.rollDamage({
          isCritical: crit, ability: this.ability ?? undefined, ammunition, attackMode: this.mode ?? undefined
        }, { configure: false }, { create: false }));
        if ( !created?.length ) continue;
        const previous = row[other].map(i => rolls[i]);
        created.forEach((roll, i) => preserveDice(previous[i], roll));
        row[key] = created.map(roll => rolls.push(roll) - 1);
      }
    }

    /**
     * Set the advantage mode of some rows.
     * @param {number[]|null} indices  Rows to change, or null for all.
     * @param {number} mode
     */
    async setAdvantage(indices, mode) {
      return this.modify(async (rows, rolls) => {
        const created = [];
        for ( const [i, row] of rows.entries() ) {
          if ( indices && !indices.includes(i) ) continue;
          const roll = rolls[row.attack];
          if ( roll ) created.push(...await setAdvantageMode(roll, mode));
        }
        return created;
      });
    }

    /**
     * Flip the critical state of a row.
     * @param {number} index
     */
    async toggleCritical(index) {
      return this.modify(async (rows, rolls) => {
        const row = rows[index];
        if ( !row ) return;
        const auto = rolls[row.attack]?.isCritical === true;
        const current = row.critical ? row.critical === "crit" : auto;
        const next = !current;
        row.critical = next === auto ? null : (next ? "crit" : "normal");
      });
    }

    /**
     * Set the hit override of a row. `undefined` flips the current state.
     * @param {number} index
     * @param {"hit"|"miss"|null} [value]
     */
    async setHit(index, value) {
      if ( !this.#checkManage() ) return;
      const evaluation = this.rows[index] ? this.evaluateRow(this.rows[index], { reveal: true }) : null;
      return this.modify(async rows => {
        const row = rows[index];
        if ( !row || !evaluation ) return;
        if ( value === undefined ) {
          const next = !evaluation.hit;
          const auto = evaluation.auto ?? true;
          row.hit = next === auto ? null : (next ? "hit" : "miss");
        }
        else row.hit = value;
      });
    }

    /**
     * Aim a row at another target.
     * @param {number} index
     * @param {number} target
     */
    async setTarget(index, target) {
      if ( !this.#checkManage() ) return;
      return this.modify(async rows => {
        if ( rows[index] ) rows[index].target = target;
      });
    }

    /**
     * Void an attack (take it back) or restore it. A voided row has no hit, no damage and no total.
     * Damage already applied with this row alone is undone first (GM only); damage applied with the total must be
     * undone from the tray.
     * @param {number} index
     * @param {boolean} voided
     */
    async setVoided(index, voided) {
      if ( !this.canEdit ) {
        ui.notifications.warn("MULTIATTACK.Warning.NoPermission", { localize: true });
        return;
      }
      if ( !this.rows[index] ) return;
      const application = this.getRowApplication(index);
      if ( voided && application ) {
        if ( application.source === "tray" ) {
          ui.notifications.warn("MULTIATTACK.Warning.VoidTray", { localize: true });
          return;
        }
        if ( !this.#checkManage() ) return;
        await this.undoApplication(application.id);
      }
      return this.modify(async rows => {
        if ( rows[index] ) rows[index].voided = !!voided;
      });
    }

    /**
     * Refund the uses an attached feature spent with this card, or spend them again after a refund.
     * @param {number} index
     */
    async toggleFeatureRefund(index) {
      if ( !this.canEdit ) {
        ui.notifications.warn("MULTIATTACK.Warning.NoPermission", { localize: true });
        return;
      }
      if ( this.#busy ) return;
      const features = foundry.utils.deepClone(this._source.features ?? []);
      const feature = features[index];
      if ( !feature?.limited || !feature.uses ) return;
      const item = await fromUuid(feature.uuid);
      const actor = item?.actor;
      if ( !actor?.isOwner ) {
        ui.notifications.warn(loc("MULTIATTACK.Features.Missing", { name: feature.name }));
        return;
      }
      this.#busy = true;
      try {
        if ( !feature.refunded ) {
          await refundDeltas(actor, feature.deltas);
          feature.refunded = true;
        } else {
          const result = await spendFeature(actor, { ...feature });
          if ( result.spent < feature.uses ) {
            await refundDeltas(actor, result.deltas);
            ui.notifications.warn(loc("MULTIATTACK.Features.NotEnough", {
              name: feature.name, spent: 0, wanted: feature.uses
            }));
            return;
          }
          feature.deltas = result.deltas;
          feature.refunded = false;
        }
        await this.parent.update({ "system.features": features });
      } finally {
        this.#busy = false;
      }
    }

    /* -------------------------------------------- */
    /*  Rendering                                   */
    /* -------------------------------------------- */

    /** @override */
    async _prepareContext(options) {
      const isPrivate = !this.parent.isContentVisible;
      const reveal = this.displayResult;
      const canEdit = this.canEdit && !isPrivate;
      const canManage = this.canManage && !isPrivate;
      const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
      const context = { isPrivate, canEdit, canManage };

      // Header, mastery & properties (same as the native attack card).
      const item = this.parent.getAssociatedItem();
      const activity = this.parent.getAssociatedActivity();
      if ( !isPrivate && item ) context.header = {
        item, activity: this.activity,
        subtitle: [this.activity?.name, loc("MULTIATTACK.Title")].filterJoin(" • ")
      };
      const mastery = CONFIG.DND5E.weaponMasteries[this.mastery];
      if ( mastery && !isPrivate ) context.mastery = { label: mastery.label, reference: mastery.reference };
      context.rows = {
        properties: {
          entries: (activity?.getActionLabel?.(this.mode) ?? []).map(label => ({ label })),
          icon: "fa-solid fa-tag",
          label: "DND5E.CHATMESSAGE.Row.Properties"
        }
      };

      // Attack rows.
      const evaluations = this.rows.map(row => this.evaluateRow(row, { reveal }));
      context.attacks = await Promise.all(this.rows.map(async (row, index) => {
        const evaluation = evaluations[index];
        const roll = this.getAttackRoll(row);
        const critical = this.isRowCritical(row);
        const damageRolls = this.getDamageRolls(row);
        const target = this.targets[row.target];
        const advantageMode = roll?.options.advantageMode ?? ADV.NORMAL;
        const voided = evaluation.state === "void";
        const showState = !isPrivate
          && (voided || reveal || evaluation.manual || roll?.isCritical || roll?.isFumble);

        const tooltip = [loc("MULTIATTACK.Card.Index", { n: index + 1 })];
        if ( target ) {
          const showAC = game.user.isGM || (dnd5e.settings.attackRollVisibility === "all");
          const name = foundry.utils.escapeHTML(target.name ?? "");
          tooltip.push(showAC ? `${name} (${loc("DND5E.AC")} ${target.ac ?? "∞"})` : name);
        }
        if ( voided ) tooltip.push(loc("MULTIATTACK.Card.Voided"));
        else if ( showState ) {
          tooltip.push(evaluation.state === "unknown" ? loc("MULTIATTACK.Card.Unknown")
            : loc(`MULTIATTACK.Card.${evaluation.hit ? "Hit" : "Miss"}`));
          if ( evaluation.manual ) tooltip.push(loc("MULTIATTACK.Card.Override"));
        }
        if ( canManage && !voided ) tooltip.push(loc("MULTIATTACK.Card.ToggleHit"));
        if ( canEdit && voided ) tooltip.push(loc("MULTIATTACK.Card.RestoreHint"));

        const application = this.getRowApplication(index);
        let applied = null;
        if ( application ) {
          const names = application.changes.map(c => foundry.utils.escapeHTML(c.name ?? "")).filterJoin(", ");
          const lines = [
            loc(application.multiplier < 0 ? "MULTIATTACK.Card.AppliedHealing" : "MULTIATTACK.Card.Applied", {
              multiplier: Math.abs(application.multiplier), targets: names
            }),
            canManage ? loc(`MULTIATTACK.Card.${application.source === "tray" ? "UndoTotalHint" : "UndoHint"}`) : ""
          ];
          applied = { tooltip: lines.filterJoin("<br>"), label: lines.filterJoin(". ") };
        }

        // A miss has no damage to apply or crit: its buttons stay disabled until the row is marked as a hit.
        // Uses the displayed evaluation, so players who may not see AC results learn nothing from the buttons.
        const missed = !applied && !evaluation.hit;
        const blocked = applied ?? (voided ? {
          tooltip: [loc("MULTIATTACK.Card.Voided"), canEdit ? loc("MULTIATTACK.Card.RestoreHint") : ""].filterJoin("<br>"),
          label: loc("MULTIATTACK.Card.Voided")
        } : null) ?? (missed ? {
          tooltip: [loc("MULTIATTACK.Card.Missed"), canManage ? loc("MULTIATTACK.Card.MissedHint") : ""].filterJoin("<br>"),
          label: loc("MULTIATTACK.Card.Missed")
        } : null);

        return {
          index,
          n: index + 1,
          applied,
          blocked,
          voided,
          state: showState ? evaluation.state : "",
          tooltip: tooltip.join("<br>"),
          attack: roll ? await this.#renderAttack(roll, evaluation, { isPrivate, showState }) : "",
          advantage: advantageMode === ADV.ADVANTAGE ? "advantage" : advantageMode === ADV.DISADVANTAGE ? "disadvantage" : "",
          critical,
          damage: damageRolls.length ? this.#prepareDamage(damageRolls, { isPrivate, critical }) : null
        };
      }));

      // Card-wide roll mode buttons.
      const modes = this.rows.map(row => this.getAttackRoll(row)?.options.advantageMode ?? ADV.NORMAL);
      const shared = modes.every(m => m === modes[0]) ? modes[0] : null;
      context.modes = [
        { value: ADV.DISADVANTAGE, label: loc("DND5E.Disadvantage") },
        { value: ADV.NORMAL, label: loc("DND5E.Normal") },
        { value: ADV.ADVANTAGE, label: loc("DND5E.Advantage") }
      ].map(m => ({ ...m, pressed: m.value === shared }));

      // Targets with per-target hit counts.
      if ( !isPrivate ) {
        const showAC = game.user.isGM || (dnd5e.settings.attackRollVisibility === "all");
        context.targets = this.targets.map((target, t) => {
          const rows = this.rows.map((row, i) => ({ row, i })).filter(({ row }) => !row.voided
            && ((this.targets.length === 1) || (row.target === t)));
          const hits = rows.filter(({ i }) => evaluations[i].hit).length;
          const summary = rows.length ? (reveal ? `${hits}/${rows.length}` : `${rows.length}`) : "";
          return { ...target, showAC, hasAC: target.ac !== null, summary };
        });
      }

      // Total of the damage that hit and was not applied yet.
      const hitRows = this.rows.filter((row, i) => evaluations[i].hit);
      const appliedCount = this.rows.filter((row, i) => this.getRowApplication(i)).length;
      const activeCount = evaluations.filter(e => e.state !== "void").length;
      const allUnknown = evaluations.every(e => ["unknown", "void"].includes(e.state));
      context.total = isPrivate ? "?" : this.rows.reduce((total, row, i) => {
        if ( !evaluations[i].hit || this.getRowApplication(i) ) return total;
        return total + this.getDamageRolls(row).reduce((t, r) => t + Math.max(0, r.total), 0);
      }, 0);
      const suffix = appliedCount ? "Applied" : "";
      context.totalLabel = (allUnknown || !reveal)
        ? loc(`MULTIATTACK.Card.TotalUnknown${suffix}`, { count: activeCount, applied: appliedCount })
        : loc(`MULTIATTACK.Card.TotalHits${suffix}`, {
          hits: hitRows.length, count: activeCount, applied: appliedCount
        });
      // Damage application is the GM's job: the tray is GM-only, whatever dnd5e's player tray setting says.
      context.showTray = canManage && context.attacks.some(a => a.damage);

      // Attached features (Action Surge, Sneak Attack...).
      context.featuresLabel = loc("MULTIATTACK.Card.FeaturesCount", { n: this.features.length });
      if ( !isPrivate ) context.features = this.features.map((feature, index) => {
        const lines = [];
        if ( feature.limited ) lines.push(loc(feature.refunded ? "MULTIATTACK.Card.FeatureRefunded"
          : "MULTIATTACK.Card.FeatureSpent", { n: feature.uses }));
        return {
          ...feature,
          index,
          tooltipHtml: `<section class="loading" data-uuid="${foundry.utils.escapeHTML(feature.uuid)}">`
            + '<i class="fas fa-spinner fa-spin-pulse" inert></i></section>',
          canRefund: canEdit && feature.limited && (feature.uses > 0),
          refundLabel: loc(feature.refunded ? "MULTIATTACK.Card.Respend" : "MULTIATTACK.Card.Refund"),
          status: lines.join(" ")
        };
      });

      return context;
    }

    /* -------------------------------------------- */

    /**
     * Render the attack roll using the native compact roll template, with hit/miss decoration.
     * @param {D20Roll} roll
     * @param {object} evaluation
     * @param {object} options
     * @returns {Promise<string>}
     */
    async #renderAttack(roll, evaluation, { isPrivate, showState }) {
      const context = await roll._prepareChatRenderContext({ canCrit: true, displayResult: false, isPrivate });
      const classes = new Set((context.classes ?? "").split(" ").filter(c => c));
      const special = classes.has("critical") || classes.has("fumble");
      if ( !isPrivate && showState && !special && !["unknown", "void"].includes(evaluation.state) ) {
        classes.add(evaluation.hit ? "success" : "failure");
        context.icons ??= [];
        context.icons.push(evaluation.hit ? "fa-check" : "fa-xmark");
      }
      context.classes = Array.from(classes).join(" ");
      return renderTemplate(TEMPLATES.rollCompact, context);
    }

    /**
     * Prepare the compact damage button & breakdown context for a row.
     * @param {DamageRoll[]} damageRolls
     * @param {object} options
     * @returns {object}
     */
    #prepareDamage(damageRolls, { isPrivate, critical }) {
      const aggregate = CONFIG.DND5E.aggregateDamageDisplay;
      const rolls = aggregate ? dnd5e.dice.aggregateDamageRolls(damageRolls) : damageRolls;
      return {
        isPrivate,
        critical,
        total: isPrivate ? "?" : rolls.reduce((total, roll) => total + Math.max(0, roll.total), 0),
        parts: isPrivate ? [] : rolls.map(roll => {
          const part = roll.aggregateTerms();
          part.config = CONFIG.DND5E.damageTypes[part.type] ?? CONFIG.DND5E.healingTypes[part.type] ?? null;
          part.label = part.config?.labelShort ?? part.config?.label ?? "";
          return part;
        })
      };
    }

    /* -------------------------------------------- */

    /** @inheritDoc */
    _onRender(element, options={}) {
      super._onRender(element, options);
      if ( !this.parent.isContentVisible ) return;
      const ContextMenu = dnd5e.applications.ContextMenu5e ?? foundry.applications.ux.ContextMenu;
      new ContextMenu(element, ".mam-row[data-row]", this.#getRowContextOptions(), { jQuery: false });
    }

    /**
     * Context menu entries for a single attack row.
     * @returns {ContextMenuEntry[]}
     */
    #getRowContextOptions() {
      const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
      const message = this.parent;
      const sys = () => message.system;
      const rowOf = target => Number(target.closest("[data-row]")?.dataset.row);
      const editable = () => message.isOwner;
      const hasDamage = target => {
        const row = sys().rows[rowOf(target)];
        return !!row && (sys().getDamageRolls(row).length > 0);
      };
      const applicationOf = target => sys().getRowApplication(rowOf(target));
      const isHit = target => {
        const row = sys().rows[rowOf(target)];
        return !!row && sys().evaluateRow(row).hit;
      };
      // Rolls (advantage, critical): the player who rolled the card and GMs. Outcomes (hit / miss, target,
      // damage application, undo): GMs only.
      const manager = () => game.user.isGM;
      const isVoided = target => !!sys().rows[rowOf(target)]?.voided;
      const active = target => !isVoided(target);
      const canCrit = target => hasDamage(target) && !applicationOf(target) && isHit(target);
      const canApply = target => manager() && canCrit(target);
      const apply = multiplier => ({
        visible: canApply, onClick: (e, t) => sys().applyRowDamage(rowOf(t), multiplier)
      });
      const entries = [
        { label: "MULTIATTACK.Context.Advantage", icon: "fa-solid fa-angles-up", group: "roll",
          visible: t => editable() && active(t), onClick: (e, t) => sys().setAdvantage([rowOf(t)], ADV.ADVANTAGE) },
        { label: "MULTIATTACK.Context.Normal", icon: "fa-solid fa-dice-d20", group: "roll",
          visible: t => editable() && active(t), onClick: (e, t) => sys().setAdvantage([rowOf(t)], ADV.NORMAL) },
        { label: "MULTIATTACK.Context.Disadvantage", icon: "fa-solid fa-angles-down", group: "roll",
          visible: t => editable() && active(t),
          onClick: (e, t) => sys().setAdvantage([rowOf(t)], ADV.DISADVANTAGE) },
        { label: "MULTIATTACK.Context.ToggleCritical", icon: "fa-solid fa-bolt", group: "roll",
          visible: t => editable() && canCrit(t), onClick: (e, t) => sys().toggleCritical(rowOf(t)) },
        { label: "MULTIATTACK.Context.MarkHit", icon: "fa-solid fa-check", group: "hit",
          visible: t => manager() && active(t), onClick: (e, t) => sys().setHit(rowOf(t), "hit") },
        { label: "MULTIATTACK.Context.MarkMiss", icon: "fa-solid fa-xmark", group: "hit",
          visible: t => manager() && active(t), onClick: (e, t) => sys().setHit(rowOf(t), "miss") },
        { label: "MULTIATTACK.Context.MarkAuto", icon: "fa-solid fa-wand-magic-sparkles", group: "hit",
          visible: t => manager() && active(t) && !!sys().rows[rowOf(t)]?.hit,
          onClick: (e, t) => sys().setHit(rowOf(t), null) },
        { label: "MULTIATTACK.Context.Void", icon: "fa-solid fa-ban", group: "void",
          visible: t => editable() && active(t) && (applicationOf(t)?.source !== "tray")
            && (!applicationOf(t) || manager()),
          onClick: (e, t) => sys().setVoided(rowOf(t), true) },
        { label: "MULTIATTACK.Context.Restore", icon: "fa-solid fa-rotate-left", group: "void",
          visible: t => editable() && isVoided(t), onClick: (e, t) => sys().setVoided(rowOf(t), false) }
      ];
      if ( this.targets.length > 1 ) this.targets.forEach((target, i) => entries.push({
        label: loc("MULTIATTACK.Context.Target", { name: target.name }), icon: "fa-solid fa-bullseye", group: "target",
        visible: t => manager() && active(t) && (sys().rows[rowOf(t)]?.target !== i),
        onClick: (e, t) => sys().setTarget(rowOf(t), i)
      }));
      entries.push(
        { label: "MULTIATTACK.Context.Apply", icon: "fa-solid fa-burst", group: "apply", ...apply(1) },
        { label: "MULTIATTACK.Context.ApplyHalf", icon: "fa-solid fa-circle-half-stroke", group: "apply",
          ...apply(0.5) },
        { label: "MULTIATTACK.Context.ApplyDouble", icon: "fa-solid fa-explosion", group: "apply", ...apply(2) },
        { label: "MULTIATTACK.Context.ApplyHealing", icon: "fa-solid fa-heart", group: "apply", ...apply(-1) },
        { label: "MULTIATTACK.Context.ApplyHalfHealing", icon: "fa-solid fa-heart-half-stroke", group: "apply",
          ...apply(-0.5) },
        { label: "MULTIATTACK.Context.Undo", icon: "fa-solid fa-rotate-left", group: "apply",
          visible: t => manager() && (applicationOf(t)?.source === "row"),
          onClick: (e, t) => sys().undoApplication(applicationOf(t)?.id) },
        { label: "MULTIATTACK.Context.UndoTotal", icon: "fa-solid fa-rotate-left", group: "apply",
          visible: t => manager() && (applicationOf(t)?.source === "tray"),
          onClick: (e, t) => sys().undoApplication(applicationOf(t)?.id) }
      );
      return entries;
    }

    /* -------------------------------------------- */
    /*  Action handlers                             */
    /* -------------------------------------------- */

    /** @this {MultiAttackMessageData} */
    static #onToggleHit(event, target) {
      event.stopPropagation();
      if ( !this.canManage ) return;
      const index = Number(target.closest("[data-row]").dataset.row);
      if ( this.rows[index]?.voided ) return;
      return this.setHit(index);
    }

    /** @this {MultiAttackMessageData} */
    static #onToggleCrit(event, target) {
      event.stopPropagation();
      const index = Number(target.closest("[data-row]").dataset.row);
      if ( this.getRowApplication(index) || !this.evaluateRow(this.rows[index]).hit ) return;
      return this.toggleCritical(Number(target.closest("[data-row]").dataset.row));
    }

    /** @this {MultiAttackMessageData} */
    static #onApply(event, target) {
      event.stopPropagation();
      return this.applyRowDamage(Number(target.closest("[data-row]").dataset.row), 1);
    }

    /** @this {MultiAttackMessageData} */
    static #onRefund(event, target) {
      event.stopPropagation();
      return this.toggleFeatureRefund(Number(target.closest("[data-feature]").dataset.feature));
    }

    /** @this {MultiAttackMessageData} */
    static #onRollMode(event, target) {
      event.stopPropagation();
      return this.setAdvantage(null, Number(target.dataset.mode));
    }
  }

  return MultiAttackMessageData;
}
