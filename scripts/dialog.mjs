import { HARD_MAX_ATTACKS, TEMPLATES, loc, setting } from "./constants.mjs";
import { isLimited, performMultiAttack, resolveUsage } from "./roller.mjs";
import { featuresContext, wireFeatures } from "./features.mjs";
import { attachExtra, extrasContext, wireExtras } from "./extras.mjs";
import { templateExtras, templateFeatures, templateSelectContext, warnMissing, wireTemplates } from "./templates.mjs";
import { spellCount, spellRule } from "./spell-rules.mjs";
import { applyTemplate, hasModes, reconcile, syncRiders, wireConfig } from "./attack-config.mjs";

/**
 * Activities Multi Attack can roll: attack activities, plus the damage activity of spells that hit several times
 * without an attack roll (Magic Missile, see spell-rules.mjs).
 * @param {Item5e} item
 * @returns {Activity[]}
 */
export function getAttackActivities(item) {
  const activities = item?.system?.activities;
  if ( !activities?.getByType ) return [];
  const attacks = activities.getByType("attack");
  if ( spellRule(item)?.damageOnly ) attacks.push(...activities.getByType("damage"));
  return attacks;
}

/**
 * Should the Multi Attack option be offered for this item?
 * @param {Item5e} item
 * @returns {boolean}
 */
export function canMultiAttack(item) {
  if ( !item?.actor || !item.isOwner || item.actor.system?.isGroup ) return false;
  if ( (item.type === "feat") && setting("restrictFeatures") && (item.actor.type !== "npc") ) return false;
  return getAttackActivities(item).some(a => a.canUse !== false);
}

/**
 * Maximum number of attacks.
 * @returns {number}
 */
function maxAttacks() {
  return Math.clamp(Number(setting("maxAttacks")) || 15, 1, HARD_MAX_ATTACKS);
}

/**
 * Spread a number of attacks evenly over a number of targets.
 * @param {number} count
 * @param {number} n
 * @returns {number[]}
 */
function distribute(count, n) {
  const base = Math.floor(count / n);
  return Array.from({ length: n }, (_, i) => base + (i < (count % n) ? 1 : 0));
}

/* -------------------------------------------- */
/*  "Number of attacks" part                    */
/* -------------------------------------------- */

/**
 * @typedef CountState
 * @property {number} count                    Default number of attacks.
 * @property {number} max                      Maximum number of attacks.
 * @property {TargetDescriptor5e[]} targets    Targets captured when the dialog opened.
 * @property {number[]} perTarget              Default split when there are 2+ targets.
 * @property {boolean} [showCount=true]        Ask the number here. When false (the usage dialog already asked), the
 *                                             part only shows it.
 */

/**
 * Read the count (or per-target split) through a value getter, falling back to the defaults.
 * @param {function(string): *} get
 * @param {CountState} state
 * @returns {{count?: number, perTarget?: number[]}}
 */
function readCount(get, state) {
  if ( state.targets.length > 1 ) return {
    perTarget: state.targets.map((_, i) => {
      const value = get(`multiAttack.target${i}`);
      return Math.clamp(Number(value ?? state.perTarget[i]) || 0, 0, state.max);
    })
  };
  const value = get("multiAttack.count");
  return { count: Math.clamp(Number(value ?? state.count) || 1, 1, state.max) };
}

/**
 * Rendering context of the part.
 * @param {CountState} state
 * @param {function(string): *} [get]  Previously entered values.
 * @returns {object}
 */
function countContext(state, get=() => undefined) {
  const { count, perTarget } = readCount(get, state);
  if ( !perTarget ) return { count, max: state.max, targets: [] };
  return {
    max: state.max,
    total: perTarget.reduce((t, n) => t + n, 0),
    targets: state.targets.map((t, i) => ({ name: t.name, img: t.img, count: perTarget[i] }))
  };
}

/**
 * Wire the +/- buttons, the live total and Enter in the part.
 * @param {HTMLElement} root  Application element.
 */
function wireCount(root) {
  const part = root?.querySelector(".multi-attack-count");
  if ( !part || part.dataset.wired ) return;
  part.dataset.wired = "true";
  const max = Number(part.dataset.max) || HARD_MAX_ATTACKS;
  const inputs = Array.from(part.querySelectorAll("input[data-count]"));
  const output = part.querySelector("[data-total]");
  const update = () => {
    if ( !output ) return;
    const total = inputs.reduce((t, i) => t + (Number(i.value) || 0), 0);
    output.textContent = `${total} / ${max}`;
    output.classList.toggle("over", total > max);
  };

  part.addEventListener("click", event => {
    const button = event.target.closest(".mam-step");
    if ( !button ) return;
    event.preventDefault();
    const input = button.parentElement.querySelector("input[data-count]");
    const min = Number(input.min) || 0;
    input.value = Math.clamp((Number(input.value) || 0) + Number(button.dataset.step), min, max);
    update();
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  part.addEventListener("input", update);

  // Enter in a count field triggers the dialog's default action instead of the first submit button.
  part.addEventListener("keydown", event => {
    if ( (event.key !== "Enter") || !event.target.matches("input") ) return;
    event.preventDefault();
    const button = root.querySelector('button[data-action="use"]')
      ?? root.querySelector("button[type=submit][autofocus]")
      ?? root.querySelector('button[data-action="normal"]');
    button?.click();
  });
  update();
}

/* -------------------------------------------- */
/*  Dialog classes (native dnd5e subclasses)    */
/* -------------------------------------------- */

let _classes;

/**
 * Lazily built subclasses of the native dnd5e dialogs, with a "Number of attacks" part added.
 * @returns {{ MultiAttackRollDialog, MultiAttackUsageDialog, AttackChoiceDialog }}
 */
function dialogClasses() {
  if ( _classes ) return _classes;
  const { AttackRollConfigurationDialog } = dnd5e.applications.dice;
  const { ActivityChoiceDialog, ActivityUsageDialog } = dnd5e.applications.activity;
  const template = TEMPLATES.dialog;

  /** Native attack roll dialog + number of attacks below the situational bonus + attached features. */
  class MultiAttackRollDialog extends AttackRollConfigurationDialog {
    static DEFAULT_OPTIONS = {
      classes: ["multi-attack-dialog"], multiAttack: null, multiAttackExtras: null, multiAttackFeatures: null,
      multiAttackTemplates: null, multiAttackConfig: null, onMultiAttack: null
    };

    static PARTS = (() => {
      const { formulas, configuration, buttons, ...rest } = AttackRollConfigurationDialog.PARTS;
      return {
        multiAttackTemplate: { template: TEMPLATES.templateSelect },
        formulas, multiAttack: { template }, configuration, ...rest,
        multiAttackExtras: { template: TEMPLATES.extras },
        multiAttackFeatures: { template: TEMPLATES.features },
        buttons
      };
    })();

    /** @inheritDoc */
    _configureRenderParts(options) {
      const parts = super._configureRenderParts(options);
      if ( !this.options.multiAttackFeatures ) delete parts.multiAttackFeatures;
      if ( !this.options.multiAttackExtras ) delete parts.multiAttackExtras;
      if ( !this.options.multiAttackTemplates ) delete parts.multiAttackTemplate;
      return parts;
    }

    /** @inheritDoc */
    async _preparePartContext(partId, context, options) {
      context = await super._preparePartContext(partId, context, options);
      if ( partId === "multiAttack" ) {
        const state = this.options.multiAttack;
        const config = !!this.options.multiAttackConfig;
        if ( state.showCount === false ) context.ma = {
          readonly: true, config, max: state.max, targets: [],
          total: (state.targets.length > 1) ? state.perTarget.reduce((t, n) => t + n, 0) : state.count
        };
        else context.ma = { ...countContext(state), config };
      }
      if ( partId === "multiAttackFeatures" ) context.mf = featuresContext(this.options.multiAttackFeatures);
      if ( partId === "multiAttackExtras" ) context.mx = extrasContext(this.options.multiAttackExtras);
      if ( partId === "multiAttackTemplate" ) context.mt = templateSelectContext(this.options.multiAttackTemplates);
      return context;
    }

    /** @inheritDoc */
    async _prepareButtonsContext(context, options) {
      context = await super._prepareButtonsContext(context, options);
      const cfg = this.options.multiAttackConfig;
      if ( !cfg ) return context;
      // An attack with its own roll mode: what the attack configuration shows is what gets rolled.
      cfg.single = hasModes(this._sequence().cfg);
      if ( cfg.single ) context.buttons = {
        normal: { default: true, label: loc("MULTIATTACK.Config.Roll"), icon: '<i class="fa-solid fa-dice-d20"></i>' }
      };
      return context;
    }

    /**
     * The number of attacks chosen so far.
     * @returns {{count?: number, perTarget?: number[]}}
     */
    _chosenCount() {
      const state = this.options.multiAttack;
      const get = name => this.form?.elements.namedItem(name)?.value;
      return (state.showCount !== false) ? readCount(get, state)
        : ((state.targets.length > 1) ? { perTarget: state.perTarget } : { count: state.count });
    }

    /**
     * What attacks: the main item (one source per target when there are several), then the additional attacks.
     * @returns {(import("./attack-config.mjs").AttackSource&{entry?: object})[]}
     */
    _attackSources() {
      const state = this.options.multiAttack;
      const item = this.options.multiAttackTemplates?.item ?? this.options.multiAttackExtras?.item;
      const targets = state.targets;
      const chosen = this._chosenCount();
      const mode = this.form?.elements.namedItem("attackMode")?.selectedOptions?.[0]?.textContent.trim();
      const main = { index: 0, name: item?.name ?? "", img: item?.img, mode };
      // Several targets: the drawer has a target select per attack. One target: its name is shown.
      const several = targets.length > 1;
      const targetName = several ? undefined : targets[0]?.name;
      const sources = chosen.perTarget
        ? targets.map((t, i) => ({ ...main, key: `main:${i}`, count: chosen.perTarget[i] ?? 0, target: i }))
        : [{ ...main, key: "main", count: chosen.count ?? 1, targetName }];
      (this.options.multiAttackExtras?.list ?? []).forEach((e, i) => sources.push({
        key: `x:${e.uuid}:${e.activity}`, index: i + 1, count: e.count, name: e.name, img: e.img, entry: e,
        target: several ? (e.target ?? 0) : undefined, targetName,
        mode: e.modes?.find(m => m.value === e.mode)?.label
      }));
      return sources;
    }

    /**
     * The attacks in the order they are rolled, with their roll modes, in line with the current numbers.
     * @returns {{ cfg: import("./attack-config.mjs").AttackConfigState, sources: object[] }}
     */
    _sequence() {
      const cfg = this.options.multiAttackConfig;
      const sources = this._attackSources();
      const template = cfg.loading ? null : cfg.pending;
      if ( template ) {
        cfg.pending = null;
        const position = e => (template.extras ?? []).findIndex(x => (x.id === e.id) && (x.activity === e.activity));
        applyTemplate(cfg, template, sources.map(s => ({ ...s, tpl: s.entry ? (position(s.entry) + 1 || -1) : 0 })));
      }
      else reconcile(cfg, sources);
      syncRiders(cfg, this.options.multiAttackFeatures?.list ?? []);
      // A target chosen for one attack of an additional weapon lasts until that weapon's own target is changed.
      for ( const slot of cfg.seq ) {
        if ( slot.target === undefined ) continue;
        const entry = sources.find(s => s.key === slot.key)?.entry;
        if ( entry && ((entry.target ?? 0) === slot.targetBase) ) continue;
        delete slot.target;
        delete slot.targetBase;
      }
      return { cfg, sources };
    }

    /**
     * Choose the target of one attack (several targets). The main item's attacks move between the "Attacks per
     * Target" numbers; an additional weapon's attack gets its own target.
     * @param {number} index   Position in the sequence.
     * @param {number} target  Index of the target.
     */
    _setSlotTarget(index, target) {
      const { cfg, sources } = this._sequence();
      const slot = cfg.seq[index];
      if ( !slot || !Number.isInteger(target) ) return;
      if ( slot.key.startsWith("main:") ) {
        const from = Number(slot.key.slice(5));
        if ( from === target ) return;
        const state = this.options.multiAttack;
        if ( state.showCount === false ) {
          state.perTarget[from]--;
          state.perTarget[target]++;
        }
        else for ( const [i, delta] of [[from, -1], [target, 1]] ) {
          const input = this.form?.elements.namedItem(`multiAttack.target${i}`);
          if ( input ) input.value = Math.max(0, (Number(input.value) || 0) + delta);
        }
        slot.key = `main:${target}`;
      } else if ( slot.key.startsWith("x:") ) {
        const entry = sources.find(s => s.key === slot.key)?.entry;
        slot.target = target;
        slot.targetBase = entry?.target ?? 0;
        // All its attacks on the same target: that simply is the weapon's target (its own select shows it).
        const slots = cfg.seq.filter(s => s.key === slot.key);
        if ( entry && slots.every(s => (s.target ?? entry.target ?? 0) === target) ) {
          entry.target = target;
          for ( const s of slots ) {
            delete s.target;
            delete s.targetBase;
          }
          this.render({ parts: ["multiAttackExtras"] });
        }
      }
      else return;
      // Keep every attack where it is; whether this still is the default order is decided on the next read.
      cfg.custom = true;
    }

    /**
     * The dialog's current setup, in the form a template saves it.
     * @returns {Partial<import("./templates.mjs").MultiAttackTemplate>}
     */
    _currentSetup() {
      const templates = this.options.multiAttackTemplates;
      const chosen = this._chosenCount();
      const count = chosen.count ?? (chosen.perTarget ?? []).reduce((t, n) => t + n, 0);
      // Order as source indices (0: the main item, 1+: additional attacks); empty when it is the default one.
      const { cfg, sources } = this._sequence();
      const indexOf = new Map(sources.map(s => [s.key, s.index]));
      const order = cfg.seq.map(slot => indexOf.get(slot.key));
      const natural = sources.flatMap(s => Array(Math.max(0, s.count)).fill(s.index));
      return {
        order: order.some((v, i) => v !== natural[i]) ? order : [],
        modes: cfg.seq.map(slot => slot.adv),
        riders: cfg.seq.map(slot => (slot.riders ?? []).map(uuid => uuid.split(".").pop())),
        keepModes: !!cfg.keepModes,
        item: templates.item.id,
        activity: templates.activity.id,
        count,
        extras: (this.options.multiAttackExtras?.list ?? []).map(e => {
          // Rule spells at their own number are saved at their base number, so they follow the cast level.
          const spell = (e.auto && (e.count === e.auto)) ? fromUuidSync(e.uuid, { strict: false }) : null;
          return { id: e.id, activity: e.activity, count: spell ? spellCount(spell, 0) : e.count, mode: e.mode || "" };
        }),
        features: (this.options.multiAttackFeatures?.list ?? []).map(f => ({
          id: f.uuid.split(".").pop(), activity: f.activity ?? null, uses: f.limited ? f.uses : 0,
          riderMode: f.riderMode ?? null, moveOnMiss: f.moveOnMiss !== false
        }))
      };
    }

    /**
     * Apply a template. Another main item (or activity) reopens Multi Attack with it.
     * @param {import("./templates.mjs").MultiAttackTemplate} template
     */
    _loadTemplate(template) {
      const templates = this.options.multiAttackTemplates;
      const actor = templates.actor;
      if ( (template.item !== templates.item.id) || (template.activity !== templates.activity.id) ) {
        const item = actor.items.get(template.item);
        if ( !item ) {
          ui.notifications.warn(loc("MULTIATTACK.Templates.MissingItem", { name: template.name }));
          return;
        }
        this.close();
        openMultiAttack(item, { config: { activity: template.activity, template } });
        return;
      }
      warnMissing(actor, template);
      const state = this.options.multiAttack;
      state.count = Math.clamp(Number(template.count) || 1, 1, state.max);
      const n = state.targets.length;
      state.perTarget = n > 1 ? distribute(Math.max(state.count, n), n) : [];
      this.options.multiAttackExtras?.list.splice(0, Infinity, ...templateExtras(actor, template, getAttackActivities));
      this.options.multiAttackFeatures?.list.splice(0, Infinity, ...templateFeatures(actor, template));
      templates.loaded = template.id;
      // Its order and roll modes are applied once the form shows its numbers.
      const cfg = this.options.multiAttackConfig;
      if ( cfg ) Object.assign(cfg, { seq: [], custom: false, ridersCustom: false, pending: template, loading: true });
      this.render({ parts: ["multiAttack", "multiAttackExtras", "multiAttackFeatures", "multiAttackTemplate"] });
    }

    /** @inheritDoc */
    _onRender(context, options) {
      super._onRender(context, options);
      if ( this.options.multiAttackConfig ) this.options.multiAttackConfig.loading = false;
      wireCount(this.element);
      const extras = this.options.multiAttackExtras;
      const features = this.options.multiAttackFeatures;
      if ( extras ) wireExtras(this, extras);
      if ( features ) {
        // Drops on the additional attacks, or of anything that attacks, become additional attacks. Drops on the
        // features' own zone stay features.
        if ( extras ) features.routeDrop = async (event, item, activityId) => {
          if ( event.target.closest?.("[data-feature-drop], .multi-attack-features") ) return false;
          const onExtras = !!event.target.closest?.(".multi-attack-extras");
          const attacks = extras.attackActivities(item ?? null).some(a => a.canUse !== false);
          if ( !onExtras && !attacks ) return false;
          if ( !attacks ) {
            ui.notifications.warn(loc("MULTIATTACK.Extras.NoAttack", { name: item?.name ?? "" }));
            return true;
          }
          if ( await attachExtra(extras, item, activityId) ) this.render({ parts: ["multiAttackExtras"] });
          return true;
        };
        wireFeatures(this, features);
      }
      const templates = this.options.multiAttackTemplates;
      if ( templates ) {
        templates.current = () => this._currentSetup();
        templates.load = template => this._loadTemplate(template);
        wireTemplates(this, templates);
      }
      wireConfig(this);
    }

    /** @inheritDoc */
    _finalizeConfig(config, action) {
      super._finalizeConfig(config, action);
      const cfg = this.options.multiAttackConfig;
      if ( !cfg || !hasModes(this._sequence().cfg) ) return;
      // This dialog's roll is the main item's first attack.
      const first = cfg.seq.find(slot => slot.key.startsWith("main"));
      for ( const roll of config.rolls ?? [] ) {
        roll.options ??= {};
        roll.options.advantageMode = first?.adv ?? 0;
      }
    }

    /** @inheritDoc */
    _finalizeRolls(action) {
      const rolls = super._finalizeRolls(action);
      const state = this.options.multiAttack;
      const form = this.form;
      const get = name => form?.elements.namedItem(name)?.value;
      this.options.onMultiAttack?.({
        ...((state && (state.showCount !== false)) ? readCount(get, state) : {}),
        situational: get("roll.0.situational") ?? "",
        rollMode: this.message.rollMode,
        // The application clones its options: the attached features live in this copy.
        features: this.options.multiAttackFeatures?.list ?? [],
        extras: this.options.multiAttackExtras?.list ?? [],
        sequence: this.options.multiAttackConfig ? this._sequence().cfg.seq.map(slot => ({ ...slot })) : null
      });
      return rolls;
    }
  }

  /** Native activity usage (cast) dialog + number of attacks below the scaling section. */
  class MultiAttackUsageDialog extends ActivityUsageDialog {
    static DEFAULT_OPTIONS = { classes: ["multi-attack-dialog"], multiAttack: null, onMultiAttack: null };

    static PARTS = (() => {
      const { scaling, ...rest } = ActivityUsageDialog.PARTS;
      return { scaling, multiAttack: { template }, ...rest };
    })();

    /** Values entered so far (the usage dialog re-renders and merges the form on every change). */
    #get = name => foundry.utils.getProperty(this.config ?? {}, name);

    /** @inheritDoc */
    async _preparePartContext(partId, context, options) {
      context = await super._preparePartContext(partId, context, options);
      if ( partId === "multiAttack" ) {
        this.#applySpellCount();
        context.ma = { ...countContext(this.options.multiAttack, this.#get), boxed: true };
      }
      return context;
    }

    /**
     * Spells with several attacks (Scorching Ray, Magic Missile): follow the cast level, unless the number was changed
     * by hand.
     */
    #applySpellCount() {
      const state = this.options.multiAttack;
      if ( !state?.item || !spellRule(state.item) ) return;
      const auto = Math.min(spellCount(state.item, this.config.scaling || 0), state.max);
      const set = (name, value) => foundry.utils.setProperty(this.config, name, value);
      const n = state.targets.length;
      if ( n > 1 ) {
        const split = distribute(Math.max(auto, n), n);
        const current = state.targets.map((_, i) => this.#get(`multiAttack.target${i}`));
        const untouched = current.every(v => v === undefined)
          || (state.lastAuto && current.every((v, i) => Number(v) === state.lastAuto[i]));
        if ( untouched ) split.forEach((v, i) => set(`multiAttack.target${i}`, v));
        state.lastAuto = split;
      } else {
        const current = this.#get("multiAttack.count");
        if ( (current === undefined) || (Number(current) === state.lastAuto) ) set("multiAttack.count", auto);
        state.lastAuto = auto;
      }
    }

    /** @inheritDoc */
    _onRender(context, options) {
      super._onRender(context, options);
      wireCount(this.element);
    }

    /** @inheritDoc */
    _onClose(options) {
      super._onClose(options);
      if ( this.used && this.options.multiAttack ) {
        this.options.onMultiAttack?.(readCount(this.#get, this.options.multiAttack));
      }
    }
  }

  /** Native activity choice dialog, limited to attack activities. */
  class AttackChoiceDialog extends ActivityChoiceDialog {
    /** @inheritDoc */
    async _prepareContext(options) {
      const context = await super._prepareContext(options);
      const allowed = new Set(getAttackActivities(this.item).map(a => a.id));
      context.activities = context.activities.filter(a => allowed.has(a.id));
      return context;
    }
  }

  return _classes = { MultiAttackRollDialog, MultiAttackUsageDialog, AttackChoiceDialog };
}

/* -------------------------------------------- */
/*  Flow                                        */
/* -------------------------------------------- */

/**
 * Turn a count or a per-target split into one target index (or null) per attack.
 * @param {CountState} state
 * @param {{count?: number, perTarget?: number[]}} chosen
 * @returns {(number|null)[]}
 */
function buildAssignments(state, chosen={}) {
  let assignments;
  if ( state.targets.length > 1 ) {
    assignments = (chosen.perTarget ?? state.perTarget).flatMap((n, i) => Array(n).fill(i));
  } else {
    const count = Math.max(1, Number(chosen.count ?? state.count) || 1);
    assignments = Array(count).fill(state.targets.length ? 0 : null);
  }
  return assignments.slice(0, state.max);
}

/**
 * Open Multi Attack for an item (or a specific attack activity) and roll.
 *
 * Weapons & co.: the native Attack Roll dialog with a "Number of attacks" field.
 * Spells & limited-use items: the native usage (cast) dialog with that field, then the native Attack Roll dialog.
 *
 * @param {Item5e|AttackActivity} subject
 * @param {object} [options]
 * @param {Partial<import("./roller.mjs").MultiAttackConfig>&{count?: number, activity?: string}} [options.config]
 *   Preset values.
 * @param {boolean} [options.configure=true]  Show the dialogs. When false, `config.count` or assignments are used.
 * @returns {Promise<ChatMessage|null>}
 */
export async function openMultiAttack(subject, { config={}, configure=true }={}) {
  const isActivity = !!subject?.item && !!subject?.type && (subject.documentName !== "Item");
  const item = isActivity ? subject.item : subject;
  const activities = getAttackActivities(item).filter(a => a.canUse !== false);
  if ( !activities.length ) {
    ui.notifications.warn(loc("MULTIATTACK.Warning.NoActivity", { item: item?.name ?? "" }));
    return null;
  }

  // Pick the attack activity.
  const template = config.template ?? null;
  if ( template && configure ) warnMissing(item.actor, template);
  const activityId = config.activity ?? template?.activity;
  let activity = isActivity ? subject : (activityId ? item.system.activities.get(activityId) : null);
  if ( !activity ) {
    if ( configure && (activities.length > 1) ) {
      activity = await dialogClasses().AttackChoiceDialog.create(item);
      if ( !activity ) return null;
    }
    else activity = activities[0];
  }

  const { TargetsField } = dnd5e.dataModels.chatMessage.fields;
  const targets = TargetsField.getDescriptors();
  const max = maxAttacks();
  // Spells with several attacks of their own (Eldritch Blast, Scorching Ray...) count them; others start at 2.
  const ruled = !!spellRule(item);
  const count = Math.clamp(config.count ?? template?.count ?? (ruled ? spellCount(item, 0) : 2), 1, max);
  /** @type {CountState} */
  const state = {
    count, max, targets, item: ruled ? item : null,
    perTarget: targets.length > 1 ? distribute(Math.max(count, targets.length), targets.length) : []
  };
  const use = config.use ?? isLimited(item, activity);

  // No dialogs (API / macros).
  if ( !configure ) {
    const assignments = config.assignments ?? buildAssignments(state);
    if ( !assignments.length ) return null;
    return performMultiAttack(activity, { ...config, assignments, targets, use });
  }

  // 1. Usage (cast) dialog for spells and limited-use items, with the number of attacks.
  let chosen = null;
  let usage = null;
  if ( use ) {
    const { MultiAttackUsageDialog } = dialogClasses();
    // `vanilla`: RSReforged would otherwise mark the usage card for its quick roll and add its own attack.
    usage = await activity.use({ subsequentActions: false, vanilla: true }, {
      applicationClass: MultiAttackUsageDialog,
      options: { multiAttack: state, onMultiAttack: result => chosen = result }
    }, {});
    if ( !usage ) return null;
  }
  const { rollActivity, origin, scaling } = resolveUsage(activity, usage);

  // Spells without attack rolls (Magic Missile): every hit rolls its damage, no attack roll dialog.
  if ( activity.type !== "attack" ) {
    const assignments = buildAssignments(state, chosen ?? { count: spellCount(item, scaling) ?? count });
    if ( !assignments.length ) return null;
    return performMultiAttack(rollActivity, { assignments, targets, origin, scaling });
  }

  // 2. Native attack roll dialog. Its roll is the first attack; the number of attacks is asked here unless the
  //    usage dialog already did.
  const { MultiAttackRollDialog } = dialogClasses();
  let rolled = null;
  const firstRolls = await rollActivity.rollAttack({}, {
    applicationClass: MultiAttackRollDialog,
    options: {
      multiAttack: { ...state, ...(chosen ?? {}), showCount: !chosen },
      multiAttackFeatures: { actor: item.actor, item, list: template ? templateFeatures(item.actor, template) : [] },
      multiAttackExtras: {
        actor: item.actor, item, max, targets,
        list: template ? templateExtras(item.actor, template, getAttackActivities) : [],
        attackActivities: getAttackActivities,
        chooseActivity: extra => dialogClasses().AttackChoiceDialog.create(extra)
      },
      multiAttackTemplates: { actor: item.actor, item, activity, loaded: template?.id ?? null },
      multiAttackConfig: { seq: [], custom: false, open: false, single: false, keepModes: false, pending: template },
      onMultiAttack: result => rolled = result,
      window: { title: loc("MULTIATTACK.Dialog.Title") }
    }
  }, { create: false });
  const firstRoll = firstRolls?.[0];
  if ( !firstRoll || !rolled ) return null;

  // The attack configuration: the order of the attacks and, when some attack has its own, their roll modes.
  const plan = (rolled.sequence ?? []).slice(0, max);
  const perAttack = plan.some(slot => slot.adv);
  const isMain = slot => slot.key.startsWith("main");
  const modesOf = slots => (perAttack ? slots.map(slot => slot.adv) : undefined);
  const ridersOf = slots => slots.map(slot => slot.riders ?? []);

  const assignments = plan.length
    ? plan.filter(isMain).map(slot => (slot.key === "main" ? (targets.length ? 0 : null) : Number(slot.key.slice(5))))
    : buildAssignments(state, { ...(chosen ?? {}), ...rolled });
  if ( !assignments.length ) return null;
  const first = assignments[0];
  firstRoll.options.target = Number.isInteger(first) ? (targets[first]?.ac ?? undefined) : undefined;

  const extras = [];
  const extraIndex = new Map();
  for ( const e of rolled.extras ?? [] ) {
    const key = `x:${e.uuid}:${e.activity}`;
    const slots = plan.filter(slot => slot.key === key);
    if ( plan.length && !slots.length ) continue;
    extraIndex.set(key, extras.length);
    extras.push({
      uuid: e.uuid, activity: e.activity, count: plan.length ? slots.length : e.count, mode: e.mode, slot: e.slot,
      scaling: e.scaling, limited: e.limited, advantageModes: modesOf(slots), riderPlans: ridersOf(slots),
      target: targets.length ? Math.min(e.target ?? 0, targets.length - 1) : null,
      rowTargets: slots.map(slot => slot.target ?? null)
    });
  }
  const order = plan.map(slot => (isMain(slot) ? null : extraIndex.get(slot.key)));

  const { ability, ammunition, attackMode, mastery, advantageMode } = firstRoll.options;
  return performMultiAttack(rollActivity, {
    assignments, targets, origin, scaling, firstRoll, extras, max, order,
    advantageModes: modesOf(plan.filter(isMain)),
    riderPlans: ridersOf(plan.filter(isMain)),
    ability, ammunition, attackMode, mastery, advantageMode,
    situational: rolled.situational,
    rollMode: rolled.rollMode,
    features: rolled.features
  });
}
