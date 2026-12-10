import { MODULE_ID, TEMPLATES, loc } from "./constants.mjs";
import { preserveDice, setAdvantageMode, showDice, withoutAutoAnimations } from "./roll-utils.mjs";
import {
  beginSpellConcentration, damageActivity, endSpellConcentration, refundDeltas, riderLimit, spendFeature
} from "./features.mjs";
import { submenuContextMenuClass } from "./context-menu.mjs";
import { showsItemDescription, storedItemTooltip } from "./item-tooltip.mjs";

/**
 * Build the chat message data model class. Created lazily (during init) because it extends a dnd5e class.
 * @returns {typeof foundry.abstract.TypeDataModel}
 */
export function createMessageDataClass() {
  const { RollMessageData } = dnd5e.dataModels.chatMessage;
  const {
    ArrayField, BooleanField, DocumentIdField, HTMLField, NumberField, ObjectField, SchemaField, SetField, StringField
  } = foundry.data.fields;
  const renderTemplate = foundry.applications.handlebars.renderTemplate;

  /**
   * @typedef MultiAttackRow
   * @property {number|null} attack     Index of the attack (D20) roll in the message's rolls. Null: automatic hit.
   * @property {number[]} damage        Indices of the normal damage rolls (may be empty until needed).
   * @property {number[]} critDamage    Indices of the critical damage rolls (may be empty until needed).
   * @property {"crit"|"normal"|null} critical  Manual critical override.
   * @property {"hit"|"miss"|null} hit  Manual hit/miss override.
   * @property {number|null} target     Index into `targets` this attack is aimed at.
   * @property {boolean} voided         The attack was taken back (e.g. its feature was refunded): no hit, no damage.
   * @property {number|null} source     Index into `sources` (an additional weapon or spell), null for the card's item.
   * @property {MultiAttackRider[]} riders  Extra damage from attached features added to this attack.
   */

  /**
   * @typedef MultiAttackRider
   * @property {number} feature         Index into `features`.
   * @property {number[]} damage        Indices of the normal damage rolls.
   * @property {number[]} critDamage    Indices of the critical damage rolls.
   */

  class MultiAttackMessageData extends RollMessageData {

    /** @inheritDoc */
    static defineSchema() {
      const indices = () => new ArrayField(new NumberField({ integer: true, min: 0, nullable: false }));
      const applicationOptions = () => new SchemaField({
        downgrade: new SetField(new StringField(), { required: false }),
        ignore: new SchemaField({
          immunity: new SetField(new StringField(), { required: false }),
          resistance: new SetField(new StringField(), { required: false }),
          vulnerability: new SetField(new StringField(), { required: false })
        }, { required: false })
      }, { required: false });
      return {
        ...super.defineSchema(),
        ability: new StringField({ blank: false, initial: null, nullable: true }),
        ammunition: new DocumentIdField({ initial: null, nullable: true }),
        mastery: new StringField({ blank: false, initial: null, nullable: true }),
        mode: new StringField({ blank: false, initial: null, nullable: true }),
        scaling: new NumberField({ integer: true, min: 0, initial: 0 }),
        applicationOptions: applicationOptions(),
        rows: new ArrayField(new SchemaField({
          // Null for hits without an attack roll (Magic Missile).
          attack: new NumberField({ integer: true, min: 0, initial: null, nullable: true }),
          damage: indices(),
          critDamage: indices(),
          critical: new StringField({ choices: ["crit", "normal"], blank: false, initial: null, nullable: true }),
          hit: new StringField({ choices: ["hit", "miss"], blank: false, initial: null, nullable: true }),
          target: new NumberField({ integer: true, min: 0, initial: null, nullable: true }),
          voided: new BooleanField({ initial: false }),
          // Index into `sources` when an additional weapon or spell made this attack. Null: the card's own item.
          source: new NumberField({ integer: true, min: 0, initial: null, nullable: true }),
          riders: new ArrayField(new SchemaField({
            feature: new NumberField({ integer: true, min: 0, nullable: false, required: true }),
            damage: indices(),
            critDamage: indices()
          }))
        })),
        sources: new ArrayField(new SchemaField({
          item: new StringField({ blank: false, required: true }),
          activity: new StringField({ blank: false, required: true }),
          name: new StringField(),
          img: new StringField(),
          ability: new StringField({ blank: false, initial: null, nullable: true }),
          ammunition: new DocumentIdField({ initial: null, nullable: true }),
          mastery: new StringField({ blank: false, initial: null, nullable: true }),
          mode: new StringField({ blank: false, initial: null, nullable: true }),
          scaling: new NumberField({ integer: true, min: 0, initial: 0 }),
          // What paying for it spent (a spell slot, uses or charges), so it can be refunded from the card.
          slot: new StringField({ blank: false, initial: null, nullable: true }),
          uses: new NumberField({ integer: true, min: 0, initial: 0 }),
          deltas: new ObjectField(),
          refunded: new BooleanField(),
          // Its own damage application rules (Elemental Adept for fire spells...).
          applicationOptions: applicationOptions()
        })),
        features: new ArrayField(new SchemaField({
          uuid: new StringField({ blank: false, required: true }),
          activity: new StringField({ blank: false, initial: null, nullable: true }),
          name: new StringField(),
          img: new StringField(),
          limited: new BooleanField(),
          uses: new NumberField({ integer: true, min: 0, initial: 0 }),
          deltas: new ObjectField(),
          refunded: new BooleanField(),
          riderMode: new StringField({ choices: ["once", "uses", "every"], blank: false, initial: null, nullable: true }),
          slot: new StringField({ blank: false, initial: null, nullable: true }),
          scaling: new NumberField({ integer: true, min: 0, initial: 0 }),
          startConcentration: new BooleanField(),
          concentration: new StringField({ blank: false, initial: null, nullable: true })
        })),
        // A single attack rolled by a plain item use (setting "Auto-Roll Single Attacks"): the card also stands in
        // for the native usage card, so it keeps that card's description and effects.
        single: new SchemaField({
          name: new StringField(),
          img: new StringField(),
          // The description the native card would have shown, and whether the item had a chat description (then
          // players see it even when the GM conceals item descriptions).
          description: new HTMLField(),
          chatDescription: new BooleanField(),
          chatFlavor: new HTMLField(),
          effects: new ArrayField(new StringField({ blank: false })),
          concentration: new StringField({ blank: false, initial: null, nullable: true })
        }, { required: false, nullable: true, initial: null }),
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
        mamRefundSource: MultiAttackMessageData.#onRefundSource,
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
      return Number.isInteger(row?.attack) ? this.parent.rolls[row.attack] : undefined;
    }

    /**
     * The additional weapon or spell that made a row, or the card's own values for its item.
     * @param {MultiAttackRow} row
     * @returns {{ ability: string|null, ammunition: string|null, mastery: string|null, mode: string|null,
     *   scaling: number, name?: string, img?: string, item?: string, activity?: string, extra: boolean }}
     */
    getRowSource(row) {
      const source = Number.isInteger(row?.source) ? this.sources[row.source] : null;
      if ( source ) return { ...source, extra: true };
      return {
        ability: this.ability, ammunition: this.ammunition, mastery: this.mastery, mode: this.mode,
        scaling: this.scaling, extra: false
      };
    }

    /**
     * The (scaled) activity that rolls a row's damage.
     * @param {MultiAttackRow} row
     * @returns {Activity|null}
     */
    getSourceActivity(row) {
      const source = Number.isInteger(row?.source) ? this.sources[row.source] : null;
      if ( !source ) return this.parent.getAssociatedActivity({ scaled: true }) ?? null;
      const activity = fromUuidSync(source.activity, { strict: false });
      if ( !activity ) return null;
      return source.scaling
        ? (activity.item.scaledClone(source.scaling).system.activities.get(activity.id) ?? activity)
        : activity;
    }

    /**
     * Is the damage of this row critical (manual override, otherwise from the d20)?
     * @param {MultiAttackRow} row
     * @param {Roll[]} [rolls]
     * @returns {boolean}
     */
    isRowCritical(row, rolls=this.parent.rolls) {
      if ( row.critical ) return row.critical === "crit";
      return Number.isInteger(row.attack) && (rolls[row.attack]?.isCritical === true);
    }

    /**
     * Damage rolls currently in effect for a row.
     * @param {MultiAttackRow} row
     * @param {Roll[]} [rolls]
     * @returns {DamageRoll[]}
     */
    getDamageRolls(row, rolls=this.parent.rolls, { riders=true }={}) {
      const crit = this.isRowCritical(row, rolls);
      const pick = source => {
        let indices = crit ? source.critDamage : source.damage;
        if ( !indices?.length ) indices = crit ? source.damage : source.critDamage; // Fallback while not rolled.
        return (indices ?? []).map(i => rolls[i]).filter(r => r);
      };
      const result = pick(row);
      if ( riders ) for ( const rider of this.getActiveRiders(row) ) result.push(...pick(rider));
      return result;
    }

    /**
     * Riders of a row whose feature still counts (not refunded).
     * @param {MultiAttackRow} row
     * @returns {MultiAttackRider[]}
     */
    getActiveRiders(row) {
      return (row.riders ?? []).filter(r => this.features[r.feature] && !this.features[r.feature].refunded);
    }

    /**
     * On how many attacks a feature's damage was added.
     * @param {number} feature
     * @returns {number}
     */
    getRiderCount(feature) {
      return this.rows.filter(row => row.riders?.some(r => r.feature === feature)).length;
    }

    /**
     * On how many attacks a feature's damage may be added.
     * @param {number} feature
     * @returns {number}
     */
    getRiderLimit(feature) {
      const f = this.features[feature];
      if ( !f ) return 0;
      // Cards rolled before rider modes existed: derive the default.
      const riderMode = f.riderMode ?? "uses";
      return riderLimit({ riderMode, uses: f.uses });
    }

    /**
     * Attached features that can add damage to an attack, with their index.
     * @returns {{ index: number, name: string }[]}
     */
    getRiderFeatures() {
      return this.features.map((f, index) => ({ f, index })).filter(({ f }) => {
        const item = fromUuidSync(f.uuid, { strict: false });
        return !!damageActivity(item);
      }).map(({ f, index }) => ({ index, name: f.name }));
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
      if ( row.attack === null ) auto = true; // No attack roll: an automatic hit (Magic Missile).
      else if ( roll ) {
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

    /** While true, getDamageApplicationOptions returns the options it is given unchanged (see rawApplicationOptions). */
    #rawOptions = false;

    /**
     * Run a function that reads damage application options (the tray's getMergedOptions) without the card's default
     * rules merged in, so each weapon or spell can add its own.
     * @param {function(): *} fn
     * @returns {*}
     */
    rawApplicationOptions(fn) {
      this.#rawOptions = true;
      try {
        return fn();
      } finally {
        this.#rawOptions = false;
      }
    }

    /**
     * @param {DamageApplicationOptions} [base={}]
     * @param {number|null} [source=null]  Index into `sources` for an additional weapon or spell's own rules.
     * @returns {DamageApplicationOptions}
     */
    getDamageApplicationOptions(base={}, source=null) {
      if ( this.#rawOptions ) return { ...base };
      const defaults = (Number.isInteger(source) ? this.sources[source]?.applicationOptions : this.applicationOptions)
        ?? {};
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
      const options = this.getDamageApplicationOptions({ multiplier }, row.source ?? null);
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
     * Apply the damage of several rows to an actor, each weapon or spell with its own damage application rules.
     * Rows whose rules end up the same are applied together (usually all of them, in one application). The hit point
     * change is measured around all of it, so it is undone in one step.
     * @param {Actor5e} actor
     * @param {number[]} indices    Rows.
     * @param {DamageApplicationOptions} base  Options without the card's rules (multiplier, the tray's choices).
     * @returns {Promise<object|null>}  The change, as applyToActor gives it. Null when there was nothing to apply.
     */
    async applyRowsToActor(actor, indices, base) {
      const groups = new Map();
      for ( const i of indices ) {
        const row = this.rows[i];
        if ( !row ) continue;
        const options = this.getDamageApplicationOptions(base, row.source ?? null);
        const key = JSON.stringify(options, (k, v) => (v instanceof Set ? Array.from(v).sort() : v));
        if ( !groups.has(key) ) groups.set(key, { options, rolls: [] });
        groups.get(key).rolls.push(...this.getDamageRolls(row));
      }
      const parts = Array.from(groups.values())
        .map(g => ({ options: g.options, damages: this.#toDamageDescriptions(g.rolls) }))
        .filter(g => g.damages.length);
      if ( !parts.length ) return null;
      const read = () => {
        const hp = actor.system.attributes?.hp ?? {};
        return { value: hp.value ?? 0, temp: hp.temp ?? 0, tempmax: hp.tempmax ?? 0 };
      };
      const before = read();
      for ( const { options, damages } of parts ) {
        await actor.applyDamage(damages, { ...options, isDelta: true, origin: this.parent });
      }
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
      const activities = new Map();
      const riderActivities = new Map();
      for ( const row of rows ) {
        // Riders: roll the version needed (normal / critical), keeping the dice already rolled for the other one.
        const crit = this.isRowCritical(row, rolls);
        for ( const rider of row.riders ?? [] ) {
          const key = crit ? "critDamage" : "damage";
          const other = crit ? "damage" : "critDamage";
          if ( rider[key]?.length ) continue;
          if ( !riderActivities.has(rider.feature) ) {
            const feature = this.features[rider.feature];
            let item = feature ? await fromUuid(feature.uuid) : null;
            // Upcast spells (Divine Smite with a level 2 slot): roll the damage of the scaled spell.
            if ( item && feature.scaling ) item = item.scaledClone(feature.scaling);
            riderActivities.set(rider.feature, damageActivity(item));
          }
          const riderActivity = riderActivities.get(rider.feature);
          if ( !riderActivity ) {
            ui.notifications.warn(loc("MULTIATTACK.Features.Missing", { name: this.features[rider.feature]?.name ?? "" }));
            continue;
          }
          const created = await withoutAutoAnimations(riderActivity, () => riderActivity.rollDamage({
            isCritical: crit
          }, { configure: false }, { create: false }));
          if ( !created?.length ) continue;
          const previous = (rider[other] ?? []).map(i => rolls[i]);
          // Riders with a choice of types (Sneak Attack: "same as the weapon") would get the first one (acid) without
          // the dialog: use the type of the attack's own damage, or the one chosen before for the other version.
          const weaponType = rolls[row.damage?.[0] ?? row.critDamage?.[0]]?.options.type;
          created.forEach((roll, i) => {
            preserveDice(previous[i], roll);
            const types = Array.from(roll.options.types ?? []);
            if ( types.length < 2 ) return;
            const wanted = previous[i]?.options.type ?? weaponType;
            if ( wanted && types.includes(wanted) ) roll.options.type = wanted;
          });
          rider[key] = created.map(roll => rolls.push(roll) - 1);
        }

        const key = crit ? "critDamage" : "damage";
        const other = crit ? "damage" : "critDamage";
        if ( row[key]?.length || !row[other]?.length ) continue;
        const source = this.getRowSource(row);
        const sourceKey = Number.isInteger(row.source) ? row.source : "main";
        if ( !activities.has(sourceKey) ) activities.set(sourceKey, this.getSourceActivity(row));
        const activity = activities.get(sourceKey);
        if ( !activity ) {
          ui.notifications.warn("MULTIATTACK.Warning.MissingActivity", { localize: true });
          continue;
        }
        const ammunition = source.ammunition ? activity.actor?.items.get(source.ammunition) : undefined;
        // A retroactive change on an existing card never plays another Automated Animations animation.
        const created = await withoutAutoAnimations(activity, () => activity.rollDamage({
          isCritical: crit, ability: source.ability ?? undefined, ammunition, attackMode: source.mode ?? undefined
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
     * Add an attached feature's damage (Sneak Attack, Divine Smite...) to an attack.
     * @param {number} index    Row.
     * @param {number} feature  Index into `features`.
     */
    async addRider(index, feature) {
      const row = this.rows[index];
      if ( !row || !this.features[feature] || row.riders?.some(r => r.feature === feature) ) return;
      if ( row.voided || this.getRowApplication(index) || !this.evaluateRow(row).hit ) return;
      if ( this.getRiderCount(feature) >= this.getRiderLimit(feature) ) {
        ui.notifications.warn(loc("MULTIATTACK.Warning.RiderLimit", { name: this.features[feature].name }));
        return;
      }
      return this.modify(async rows => {
        rows[index].riders ??= [];
        rows[index].riders.push({ feature, damage: [], critDamage: [] });
      });
    }

    /**
     * Remove a feature's damage from an attack.
     * @param {number} index    Row.
     * @param {number} feature  Index into `features`.
     */
    async removeRider(index, feature) {
      if ( this.getRowApplication(index) ) return;
      return this.modify(async rows => {
        if ( rows[index] ) rows[index].riders = (rows[index].riders ?? []).filter(r => r.feature !== feature);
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
          // Taking back the cast also ends the concentration it started.
          await endSpellConcentration(actor, feature.concentration);
          feature.concentration = null;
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
          if ( feature.startConcentration ) feature.concentration = await beginSpellConcentration(actor, feature.uuid);
        }
        await this.parent.update({ "system.features": features });
      } finally {
        this.#busy = false;
      }
    }

    /**
     * Refund what an additional weapon or spell spent (its spell slot, uses or charges), or spend it again after a
     * refund. A refunded one did not happen: its attacks are voided, and restored when it is spent again.
     * @param {number} index  Index into `sources`.
     */
    async toggleSourceRefund(index) {
      if ( !this.canEdit ) {
        ui.notifications.warn("MULTIATTACK.Warning.NoPermission", { localize: true });
        return;
      }
      if ( this.#busy ) return;
      const sources = foundry.utils.deepClone(this._source.sources ?? []);
      const source = sources[index];
      if ( !source?.uses ) return;
      const rowIndices = this.rows.map((r, i) => (r.source === index ? i : -1)).filter(i => i >= 0);
      if ( rowIndices.some(i => this.getRowApplication(i)) ) {
        ui.notifications.warn("MULTIATTACK.Warning.RefundApplied", { localize: true });
        return;
      }
      const item = await fromUuid(source.item);
      const actor = item?.actor;
      if ( !actor?.isOwner ) {
        ui.notifications.warn(loc("MULTIATTACK.Features.Missing", { name: source.name }));
        return;
      }
      this.#busy = true;
      try {
        if ( !source.refunded ) {
          await refundDeltas(actor, source.deltas);
          source.refunded = true;
        } else {
          const activity = source.activity.split(".").pop();
          const result = await spendFeature(actor, {
            uuid: source.item, activity, uses: source.uses, slot: source.slot ?? undefined, scaling: source.scaling
          });
          if ( result.spent < source.uses ) {
            await refundDeltas(actor, result.deltas);
            ui.notifications.warn(loc("MULTIATTACK.Features.NotEnough", { name: source.name, spent: 0, wanted: source.uses }));
            return;
          }
          source.deltas = result.deltas;
          source.refunded = false;
        }
        const rows = foundry.utils.deepClone(this._source.rows);
        for ( const i of rowIndices ) rows[i].voided = source.refunded;
        await this.parent.update({ "system.sources": sources, "system.rows": rows });
      } finally {
        this.#busy = false;
      }
    }

    /* -------------------------------------------- */
    /*  Rendering                                   */
    /* -------------------------------------------- */

    /**
     * Effects of a single attack's activity (read by dnd5e's <effect-application> tray).
     * @returns {Promise<ActiveEffect5e[]>}
     */
    async getEffects() {
      const item = this.parent.getAssociatedItem();
      const effects = await Promise.all((this.single?.effects ?? []).map(async uuid => {
        const effect = await fromUuid(uuid, { relative: item });
        if ( effect ) return effect;
        const { id, type } = foundry.utils.parseUuid(uuid, { relative: item }) ?? {};
        return (type === "ActiveEffect") ? item?.effects.get(id) : null;
      }));
      return effects.filter(_ => _);
    }

    /* -------------------------------------------- */

    /** @override */
    async _prepareContext(options) {
      const isPrivate = !this.parent.isContentVisible;
      const reveal = this.displayResult;
      const canEdit = this.canEdit && !isPrivate;
      const canManage = this.canManage && !isPrivate;
      const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
      const context = { isPrivate, canEdit, canManage, hasAttacks: this.rows.some(r => Number.isInteger(r.attack)) };

      // Header, mastery & properties (same as the native attack card).
      const item = this.parent.getAssociatedItem();
      const activity = this.parent.getAssociatedActivity();
      const single = this.single;
      context.single = !!single;
      if ( !isPrivate && item ) context.header = {
        item, activity: this.activity,
        subtitle: single ? (this.activity?.name ?? "") : [this.activity?.name, loc("MULTIATTACK.Title")].filterJoin(" • ")
      };
      // The item's name links it; hovering shows its tooltip with the description the native card would have shown
      // (item-tooltip.mjs). Single attack: once the item is gone, the card's stored copy is the tooltip.
      if ( context.header ) {
        context.header.activityId = activity?.id ?? "";
        context.header.link = !!fromUuidSync(item.uuid, { strict: false });
      }
      if ( single && !isPrivate ) {
        context.header ??= { activity: this.activity, subtitle: this.activity?.name ?? "" };
        context.header.chatFlavor = single.chatFlavor || "";
        if ( !context.header.link ) {
          context.header.item = { name: single.name || item?.name || "", img: single.img || item?.img };
          context.header.fallbackTooltip = await storedItemTooltip({
            name: context.header.item.name,
            img: context.header.item.img,
            subtitle: context.header.subtitle,
            description: showsItemDescription(single.chatDescription) ? single.description : ""
          });
        }
      }
      const mastery = CONFIG.DND5E.weaponMasteries[this.mastery];
      if ( mastery && !isPrivate ) context.mastery = { label: mastery.label, reference: mastery.reference };

      context.rows = {
        properties: {
          entries: (activity?.getActionLabel?.(this.mode) ?? []).map(label => ({ label })),
          icon: "fa-solid fa-tag",
          label: "DND5E.CHATMESSAGE.Row.Properties"
        }
      };

      // Additional weapons & spells: listed under the header, and marked on their rows.
      const multiSource = this.sources.length > 0;
      if ( multiSource && !isPrivate ) {
        const count = i => this.rows.filter(r => r.source === i).length;
        const mainCount = this.rows.filter(r => !Number.isInteger(r.source)).length;
        // Each weapon / spell with its own properties (Melee Weapon, Off-Hand...) and its mastery, linked to its rules.
        const describe = (a, mode, masteryKey, source) => {
          const m = CONFIG.DND5E.weaponMasteries[masteryKey];
          const tags = [...(a?.getActionLabel?.(mode) ?? [])];
          // What it cost, and whether it was refunded.
          if ( source?.uses ) {
            const level = (fromUuidSync(source.item, { strict: false })?.system?.level ?? 0) + (source.scaling ?? 0);
            const cost = source.slot === "free" ? loc("MULTIATTACK.Card.Info.Free")
              : source.slot ? loc("MULTIATTACK.Card.Info.CastLevel", { level })
                : loc("MULTIATTACK.Card.Info.Spent", { n: source.uses });
            tags.push(source.refunded ? loc("MULTIATTACK.Card.Info.RefundedCost", { cost }) : cost);
          }
          return {
            // Properties go in the info icon's tooltip, to keep the list tidy.
            info: tags.map(t => foundry.utils.escapeHTML(t)).join("<br>"),
            infoLabel: tags.join(", "),
            mastery: m ? { label: m.label, reference: m.reference } : null,
            refunded: !!source?.refunded,
            canRefund: canEdit && (source?.uses > 0),
            refundLabel: loc(source?.refunded ? "MULTIATTACK.Card.Respend" : "MULTIATTACK.Card.Refund")
          };
        };
        context.sources = [
          { name: item?.name ?? "", img: item?.img, uuid: item?.uuid, count: mainCount, activityId: activity?.id,
            ...describe(activity, this.mode, this.mastery) },
          ...this.sources.map((s, i) => ({
            name: s.name, img: s.img, uuid: s.item, count: count(i), index: i,
            activityId: foundry.utils.parseUuid(s.activity)?.id ?? "",
            ...describe(fromUuidSync(s.activity, { strict: false }), s.mode, s.mastery, s)
          }))
        ];
        // Masteries and properties are shown per weapon instead.
        delete context.mastery;
        delete context.rows.properties;
      }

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

        const rowSource = multiSource && !isPrivate ? (Number.isInteger(row.source) ? this.sources[row.source]
          : { name: item?.name, img: item?.img }) : null;
        if ( rowSource ) tooltip.splice(1, 0, foundry.utils.escapeHTML(rowSource.name ?? ""));

        return {
          index,
          n: index + 1,
          source: rowSource,
          applied,
          blocked,
          voided,
          state: showState ? evaluation.state : "",
          tooltip: tooltip.join("<br>"),
          attack: roll ? await this.#renderAttack(roll, evaluation, { isPrivate, showState })
            : `<span class="mam-auto-hit">${loc("MULTIATTACK.Card.AutoHit")}</span>`,
          hasAttack: !!roll,
          // A private card reveals nothing about the rolls: no advantage arrows, no critical marks.
          advantage: isPrivate ? ""
            : (advantageMode === ADV.ADVANTAGE ? "advantage" : advantageMode === ADV.DISADVANTAGE ? "disadvantage" : ""),
          critical: !isPrivate && critical,
          damage: damageRolls.length ? this.#prepareDamage(damageRolls, { isPrivate, critical }) : null,
          riders: isPrivate ? null : this.#prepareRiders(row)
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
          const summary = (rows.length && !single) ? (reveal ? `${hits}/${rows.length}` : `${rows.length}`) : "";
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

      // Single attack: the effects tray of the native usage card, under the same rules.
      if ( single?.effects.length && !isPrivate ) {
        const activityDoc = this.parent.getAssociatedActivity();
        const { TargetsField } = dnd5e.dataModels.chatMessage.fields;
        const allowPlayer = this.targets?.some(t => TargetsField.resolve(t).token?.isOwner)
          || ((this.parent.author?.id === game.user.id) && (activityDoc?.target?.affects?.type === "self"));
        const canApply = game.user.isGM || (dnd5e.settings.allowPlayerEffectsTray && allowPlayer);
        context.effects = canApply ? await this.getEffects() : [];
      }

      // Attached features (Action Surge, Sneak Attack...).
      context.featuresLabel = loc("MULTIATTACK.Card.FeaturesCount", { n: this.features.length });
      if ( !isPrivate ) context.features = this.features.map((feature, index) => {
        // Everything about the feature goes in one info tooltip, to keep the row tidy.
        const lines = [];
        if ( feature.limited ) lines.push(loc(feature.refunded ? "MULTIATTACK.Card.Info.Refunded"
          : "MULTIATTACK.Card.Info.Spent", { n: feature.uses }));
        if ( feature.slot ) {
          const spellLevel = fromUuidSync(feature.uuid, { strict: false })?.system?.level ?? 0;
          if ( feature.slot === "free" ) lines.push(loc("MULTIATTACK.Card.Info.Free"));
          else if ( feature.slot === "none" ) lines.push(loc("MULTIATTACK.Card.Info.NoSlot"));
          else lines.push(loc("MULTIATTACK.Card.Info.CastLevel", { level: spellLevel + (feature.scaling ?? 0) }));
          if ( feature.startConcentration && !feature.refunded ) lines.push(loc("MULTIATTACK.Card.Info.Concentration"));
        }
        const attacks = this.rows.map((row, i) => (row.riders ?? []).some(r => r.feature === index) ? i + 1 : null)
          .filter(n => n !== null);
        if ( attacks.length ) lines.push(loc("MULTIATTACK.Card.Info.Attacks", {
          attacks: attacks.map(n => `#${n}`).join(", ")
        }));
        return {
          ...feature,
          index,
          info: lines.map(l => foundry.utils.escapeHTML(l)).join("<br>"),
          infoLabel: lines.join(". "),
          tooltipHtml: `<section class="loading" data-uuid="${foundry.utils.escapeHTML(feature.uuid)}">`
            + '<i class="fas fa-spinner fa-spin-pulse" inert></i></section>',
          canRefund: canEdit && feature.limited && (feature.uses > 0),
          refundLabel: loc(feature.refunded ? "MULTIATTACK.Card.Respend" : "MULTIATTACK.Card.Refund")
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
     * Rider marker of a row: names and damage of the features added to it.
     * @param {MultiAttackRow} row
     * @returns {{ tooltip: string }|null}
     */
    #prepareRiders(row) {
      const riders = this.getActiveRiders(row);
      if ( !riders.length ) return null;
      const crit = this.isRowCritical(row);
      const lines = riders.map(rider => {
        const rolls = this.getDamageRolls({ ...row, damage: [], critDamage: [], riders: [rider] });
        const total = rolls.reduce((t, r) => t + Math.max(0, r.total), 0);
        const name = foundry.utils.escapeHTML(this.features[rider.feature].name ?? "");
        return `${name} +${total}`;
      });
      return { tooltip: [loc(crit ? "MULTIATTACK.Card.RidersCrit" : "MULTIATTACK.Card.Riders"), ...lines].join("<br>") };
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
        critical: !isPrivate && critical,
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
      const ContextMenu = submenuContextMenuClass();
      new ContextMenu(element, ".mam-row[data-row]", this.#getRowContextOptions(), { jQuery: false });
    }

    /**
     * Context menu entries for a single attack row. Choices between several options are categories with a submenu.
     * @returns {object[]}
     */
    #getRowContextOptions() {
      const ADV = CONFIG.Dice.D20Roll.ADV_MODE;
      const message = this.parent;
      const sys = () => message.system;
      const rowOf = target => Number(target.closest("[data-row]")?.dataset.row);
      const rowAt = target => sys().rows[rowOf(target)];
      const editable = () => message.isOwner;
      const hasDamage = target => {
        const row = rowAt(target);
        return !!row && (sys().getDamageRolls(row).length > 0);
      };
      const applicationOf = target => sys().getRowApplication(rowOf(target));
      const isHit = target => {
        const row = rowAt(target);
        return !!row && sys().evaluateRow(row).hit;
      };
      // Rolls (advantage, critical, extra damage): the player who rolled the card and GMs. Outcomes (hit / miss,
      // target, damage application, undo): GMs only.
      const manager = () => game.user.isGM;
      const isVoided = target => !!rowAt(target)?.voided;
      const active = target => !isVoided(target);
      const hasAttackRoll = target => Number.isInteger(rowAt(target)?.attack);
      const canCrit = target => hasAttackRoll(target) && hasDamage(target) && !applicationOf(target) && isHit(target);
      const canApply = target => manager() && canCrit(target);
      const modeOf = target => sys().getAttackRoll(rowAt(target))?.options.advantageMode ?? ADV.NORMAL;

      const entries = [
        // Roll mode: Advantage / Normal / Disadvantage.
        { label: "MULTIATTACK.Context.RollMode", icon: "fa-solid fa-dice-d20", group: "roll",
          visible: t => editable() && active(t) && hasAttackRoll(t),
          submenu: t => [
            ["MULTIATTACK.Context.Advantage", "fa-solid fa-angles-up", ADV.ADVANTAGE],
            ["MULTIATTACK.Context.Normal", "fa-solid fa-dice-d20", ADV.NORMAL],
            ["MULTIATTACK.Context.Disadvantage", "fa-solid fa-angles-down", ADV.DISADVANTAGE]
          ].map(([label, icon, mode]) => ({
            label, icon, checked: modeOf(t) === mode,
            onClick: (e, target) => sys().setAdvantage([rowOf(target)], mode)
          })) },
        { label: "MULTIATTACK.Context.ToggleCritical", icon: "fa-solid fa-bolt", group: "roll",
          visible: t => editable() && canCrit(t), onClick: (e, t) => sys().toggleCritical(rowOf(t)) },

        // Hit / miss: a toggle. Toggling back to the rolled result clears the manual override.
        { label: "MULTIATTACK.Context.MarkMiss", icon: "fa-solid fa-xmark", group: "hit",
          visible: t => manager() && active(t) && isHit(t), onClick: (e, t) => sys().setHit(rowOf(t)) },
        { label: "MULTIATTACK.Context.MarkHit", icon: "fa-solid fa-check", group: "hit",
          visible: t => manager() && active(t) && !isHit(t), onClick: (e, t) => sys().setHit(rowOf(t)) }
      ];

      // Target: only with several targets.
      if ( this.targets.length > 1 ) entries.push({
        label: "MULTIATTACK.Context.TargetMenu", icon: "fa-solid fa-bullseye", group: "hit",
        visible: t => manager() && active(t),
        submenu: t => this.targets.map((target, i) => ({
          label: target.name, icon: "fa-solid fa-bullseye", checked: rowAt(t)?.target === i,
          onClick: (e, target) => sys().setTarget(rowOf(target), i)
        }))
      });

      // Extra damage from attached features (Sneak Attack, Divine Smite...): one entry, or a submenu for several.
      const hasRider = (t, f) => !!rowAt(t)?.riders?.some(r => r.feature === f);
      const riderEditable = t => editable() && active(t) && !applicationOf(t);
      const canAddRider = (t, f) => riderEditable(t) && isHit(t) && !sys().features[f]?.refunded;
      const limitReached = f => sys().getRiderCount(f) >= sys().getRiderLimit(f);
      const countLabel = f => {
        const limit = sys().getRiderLimit(f);
        return Number.isFinite(limit) ? ` (${sys().getRiderCount(f)}/${limit})` : "";
      };
      const toggleRider = (t, f) => (hasRider(t, f) ? sys().removeRider(rowOf(t), f) : sys().addRider(rowOf(t), f));
      const riders = this.getRiderFeatures();
      if ( riders.length === 1 ) {
        const { index: f, name } = riders[0];
        entries.push({
          label: loc("MULTIATTACK.Context.AddRider", { name }), icon: "fa-solid fa-circle-plus", group: "riders",
          visible: t => canAddRider(t, f) && !hasRider(t, f) && !limitReached(f),
          onClick: (e, t) => sys().addRider(rowOf(t), f)
        }, {
          label: loc("MULTIATTACK.Context.RemoveRider", { name }), icon: "fa-solid fa-circle-minus", group: "riders",
          visible: t => riderEditable(t) && hasRider(t, f), onClick: (e, t) => sys().removeRider(rowOf(t), f)
        });
      } else if ( riders.length > 1 ) entries.push({
        label: "MULTIATTACK.Context.ExtraDamage", icon: "fa-solid fa-circle-plus", group: "riders",
        visible: riderEditable,
        submenu: t => riders.map(({ index: f, name }) => ({
          label: `${name}${countLabel(f)}`, icon: "fa-regular fa-square", checked: hasRider(t, f),
          visible: hasRider(t, f) || canAddRider(t, f),
          disabled: !hasRider(t, f) && limitReached(f),
          onClick: (e, target) => toggleRider(target, f)
        }))
      });

      // Cancel / restore the attack.
      entries.push(
        { label: "MULTIATTACK.Context.Void", icon: "fa-solid fa-ban", group: "void",
          visible: t => editable() && active(t) && (applicationOf(t)?.source !== "tray")
            && (!applicationOf(t) || manager()),
          onClick: (e, t) => sys().setVoided(rowOf(t), true) },
        { label: "MULTIATTACK.Context.Restore", icon: "fa-solid fa-rotate-left", group: "void",
          visible: t => editable() && isVoided(t), onClick: (e, t) => sys().setVoided(rowOf(t), false) },

        // Damage application.
        { label: "MULTIATTACK.Context.ApplyMenu", icon: "fa-solid fa-burst", group: "apply",
          visible: canApply,
          submenu: () => [
            ["MULTIATTACK.Context.Apply", "fa-solid fa-burst", 1],
            ["MULTIATTACK.Context.ApplyHalf", "fa-solid fa-circle-half-stroke", 0.5],
            ["MULTIATTACK.Context.ApplyDouble", "fa-solid fa-explosion", 2],
            ["MULTIATTACK.Context.ApplyHealing", "fa-solid fa-heart", -1],
            ["MULTIATTACK.Context.ApplyHalfHealing", "fa-solid fa-heart-half-stroke", -0.5]
          ].map(([label, icon, multiplier]) => ({
            label, icon, onClick: (e, target) => sys().applyRowDamage(rowOf(target), multiplier)
          })) },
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
    static #onRefundSource(event, target) {
      event.stopPropagation();
      return this.toggleSourceRefund(Number(target.closest("[data-source]").dataset.source));
    }

    /** @this {MultiAttackMessageData} */
    static #onRollMode(event, target) {
      event.stopPropagation();
      return this.setAdvantage(null, Number(target.dataset.mode));
    }
  }

  return MultiAttackMessageData;
}
