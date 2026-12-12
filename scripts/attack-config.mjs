import { loc } from "./constants.mjs";
import { riderLimit } from "./features.mjs";

/**
 * Attack configuration: a drawer on the right of the Multi Attack dialog with one row per attack.
 * Rows can be dragged to change the order the attacks are rolled and listed in, and each has an advantage and a
 * disadvantage toggle. How many attacks there are is still decided in the dialog itself.
 *
 * @typedef AttackSlot
 * @property {string} key   Where the attack comes from: "main", "main:<target index>" or "x:<item uuid>:<activity id>".
 * @property {number} adv   1 advantage, -1 disadvantage, 0 normal.
 * @property {number} [target]      Additional attacks: this attack's own target, when it is not the entry's.
 * @property {number} [targetBase]  The entry's target when that was chosen (changing the entry drops the choice).
 * @property {string[]} [riders]    Uuids of the attached features whose extra damage is planned for this attack.
 * @property {string[]} [riderIds]  From a template: item ids of those features (turned into `riders` by syncRiders).
 * @property {boolean} [init]       The default extra damage was given to this attack.
 *
 * @typedef AttackSource
 * @property {string} key
 * @property {number} index   0 for the main item, 1 + position for additional attacks.
 * @property {number} count   Attacks it currently makes.
 * @property {string} name
 * @property {string} img
 * @property {string} [mode]        Label of its attack mode.
 * @property {string} [targetName]  Name of the target, when there is exactly one.
 * @property {number} [target]  Index of its target (several targets).
 *
 * @typedef AttackConfigState
 * @property {AttackSlot[]} seq
 * @property {boolean} custom     The order was changed by hand.
 * @property {boolean} open       Is the drawer shown?
 * @property {boolean} keepModes  Templates saved from this dialog include the roll modes per attack.
 * @property {boolean} single     The dialog shows a single Roll button (some attack has its own roll mode).
 * @property {object|null} pending  Template whose order and roll modes are applied on the next read.
 * @property {boolean} [loading]  A template is being loaded: the form is not up to date yet.
 * @property {Object<string, string>} [riderModes]  Rider mode of each damage feature when the defaults were given.
 * @property {boolean} [ridersCustom]  Extra damage was chosen by hand.
 */

const DRAWER_WIDTH = 320;

/* -------------------------------------------- */
/*  Sequence                                    */
/* -------------------------------------------- */

/**
 * Keys of the attacks in their default order: the main item's, then each additional attack's.
 * @param {AttackSource[]} sources
 * @returns {string[]}
 */
function naturalKeys(sources) {
  return sources.flatMap(s => Array(Math.max(0, s.count)).fill(s.key));
}

/**
 * Bring the sequence in line with the number of attacks of each source.
 * Default order: rebuilt, keeping each attack's roll mode. Custom order: surplus attacks are removed from the end,
 * new ones are added at the end.
 * @param {AttackConfigState} cfg
 * @param {AttackSource[]} sources
 */
export function reconcile(cfg, sources) {
  const natural = naturalKeys(sources);
  if ( !cfg.custom ) {
    const previous = {};
    for ( const slot of cfg.seq ) (previous[slot.key] ??= []).push(slot);
    const seen = {};
    cfg.seq = natural.map(key => {
      const n = seen[key] = (seen[key] ?? -1) + 1;
      return previous[key]?.[n] ?? { key, adv: 0 };
    });
    return;
  }
  const want = new Map(sources.map(s => [s.key, Math.max(0, s.count)]));
  const have = new Map();
  for ( const slot of cfg.seq ) have.set(slot.key, (have.get(slot.key) ?? 0) + 1);
  for ( let i = cfg.seq.length - 1; i >= 0; i-- ) {
    const key = cfg.seq[i].key;
    if ( have.get(key) > (want.get(key) ?? 0) ) {
      cfg.seq.splice(i, 1);
      have.set(key, have.get(key) - 1);
    }
  }
  for ( const [key, count] of want ) {
    for ( let n = have.get(key) ?? 0; n < count; n++ ) cfg.seq.push({ key, adv: 0 });
  }
  cfg.custom = cfg.seq.some((slot, i) => slot.key !== natural[i]);
}

/**
 * Does some attack have its own roll mode?
 * @param {AttackConfigState} cfg
 * @returns {boolean}
 */
export function hasModes(cfg) {
  return cfg.seq.some(slot => slot.adv);
}

/**
 * Was anything changed in the attack configuration (order, a roll mode, a target of an additional attack)?
 * @param {AttackConfigState} cfg
 * @returns {boolean}
 */
function isCustomised(cfg) {
  return cfg.custom || cfg.ridersCustom || cfg.seq.some(slot => slot.adv || (slot.target !== undefined));
}

/**
 * Apply a template's order and (when it keeps them) roll modes.
 * @param {AttackConfigState} cfg
 * @param {import("./templates.mjs").MultiAttackTemplate} template
 * @param {(AttackSource&{tpl: number})[]} sources  `tpl`: the source's index in the template (0 main, 1 + extra).
 */
export function applyTemplate(cfg, template, sources) {
  const natural = [
    ...Array(Math.max(0, Number(template.count) || 0)).fill(0),
    ...(template.extras ?? []).flatMap((e, i) => Array(Math.max(0, Number(e.count) || 0)).fill(i + 1))
  ];
  const order = template.order?.length ? template.order : natural;
  const modes = template.keepModes ? (template.modes ?? []) : [];
  const riders = template.keepModes ? template.riders : null;
  const queues = new Map();
  for ( const source of sources ) {
    if ( !queues.has(source.tpl) ) queues.set(source.tpl, []);
    queues.get(source.tpl).push(...Array(Math.max(0, source.count)).fill(source.key));
  }
  cfg.seq = [];
  order.forEach((index, i) => {
    const key = queues.get(index)?.shift();
    if ( !key ) return;
    const slot = { key, adv: Math.sign(Number(modes[i]) || 0) };
    if ( riders ) slot.riderIds = Array.from(riders[i] ?? []);
    cfg.seq.push(slot);
  });
  cfg.custom = !!template.order?.length;
  cfg.keepModes = !!template.keepModes;
  reconcile(cfg, sources);
}

/* -------------------------------------------- */
/*  Extra damage                                */
/* -------------------------------------------- */

/**
 * Attached features that add damage (Sneak Attack, Hunter's Mark...).
 * @param {object[]} features
 * @returns {object[]}
 */
function damageFeatures(features) {
  return (features ?? []).filter(f => f.riderMode);
}

/**
 * Bring the extra damage planned per attack in line with the attached features: removed features go, a feature
 * attached (or switched) to "All attacks" is planned for every attack, one switched to "Per use" for none, and no
 * feature is planned for more attacks than it may be added to.
 * @param {AttackConfigState} cfg
 * @param {object[]} features  The dialog's attached features.
 */
export function syncRiders(cfg, features) {
  const damage = damageFeatures(features);
  const uuids = new Set(damage.map(f => f.uuid));
  const known = cfg.riderModes ??= {};
  // A template's choices replace the defaults.
  if ( cfg.seq.some(slot => slot.riderIds) ) {
    for ( const slot of cfg.seq ) {
      const ids = slot.riderIds ?? [];
      slot.riders = damage.filter(f => ids.includes(f.uuid.split(".").pop())).map(f => f.uuid);
      slot.init = true;
      delete slot.riderIds;
    }
    for ( const f of damage ) known[f.uuid] = f.riderMode;
  }
  for ( const uuid of Object.keys(known) ) if ( !uuids.has(uuid) ) delete known[uuid];
  for ( const slot of cfg.seq ) slot.riders = (slot.riders ?? []).filter(uuid => uuids.has(uuid));
  for ( const f of damage ) {
    const changed = known[f.uuid] !== f.riderMode;
    known[f.uuid] = f.riderMode;
    const every = f.riderMode === "every";
    for ( const slot of cfg.seq ) {
      const has = slot.riders.includes(f.uuid);
      if ( (changed || !slot.init) && every && !has ) slot.riders.push(f.uuid);
      else if ( changed && !every && has ) slot.riders = slot.riders.filter(u => u !== f.uuid);
    }
    let room = riderLimit(f);
    for ( const slot of cfg.seq ) {
      if ( !slot.riders.includes(f.uuid) ) continue;
      if ( room > 0 ) room--;
      else slot.riders = slot.riders.filter(u => u !== f.uuid);
    }
  }
  for ( const slot of cfg.seq ) slot.init = true;
}

/**
 * The extra damage buttons of a row: one per damage feature, pressed when planned for this attack.
 * @param {AttackSlot} slot
 * @param {object[]} features  Damage features.
 * @param {Map<string, number>} counts  Attacks each feature is planned for.
 * @returns {HTMLDivElement|null}
 */
function buildRiders(slot, features, counts) {
  if ( !features.length ) return null;
  const line = document.createElement("div");
  line.className = "mam-config-riders";
  for ( const f of features ) {
    const pressed = slot.riders?.includes(f.uuid) ?? false;
    const button = document.createElement("button");
    button.type = "button";
    button.className = "mam-config-rider";
    button.dataset.configRider = f.uuid;
    button.setAttribute("aria-pressed", String(pressed));
    // Not `disabled`: disabled buttons get no pointer events, so their tooltip would never show.
    const full = !pressed && ((counts.get(f.uuid) ?? 0) >= riderLimit(f));
    if ( full ) button.setAttribute("aria-disabled", "true");
    const label = loc("MULTIATTACK.Config.Rider", { name: f.name });
    button.setAttribute("aria-label", label);
    button.dataset.tooltip = full ? loc("MULTIATTACK.Config.RiderFull") : label;
    const img = document.createElement("img");
    img.src = f.img;
    img.alt = "";
    img.draggable = false;
    button.append(img);
    line.append(button);
  }
  return line;
}

/**
 * The extra damage summary below the attacks: per damage feature, on how many attacks it is planned and whether it
 * goes to the next hit when its attack misses.
 * @param {object[]} features  Damage features.
 * @param {Map<string, number>} counts
 * @returns {HTMLElement[]}
 */
function buildRiderSummary(features, counts) {
  return features.map(f => {
    const li = document.createElement("li");
    li.className = "mam-config-feature";
    li.dataset.featureUuid = f.uuid;
    const img = document.createElement("img");
    img.src = f.img;
    img.alt = "";
    const name = document.createElement("span");
    name.className = "mam-config-feature-name";
    name.textContent = f.name;
    const limit = riderLimit(f);
    const count = document.createElement("span");
    count.className = "mam-config-feature-count";
    count.textContent = Number.isFinite(limit) ? `${counts.get(f.uuid) ?? 0}/${limit}`
      : loc("MULTIATTACK.Config.RiderCount", { n: counts.get(f.uuid) ?? 0 });
    li.append(img, name, count);
    // Damage on every attack has nowhere to move.
    if ( f.riderMode !== "every" ) {
      const move = document.createElement("button");
      move.type = "button";
      move.className = "mam-config-move";
      move.dataset.configMove = f.uuid;
      move.setAttribute("aria-pressed", String(f.moveOnMiss !== false));
      move.setAttribute("aria-label", loc("MULTIATTACK.Config.MoveOnMiss"));
      move.dataset.tooltip = loc("MULTIATTACK.Config.MoveOnMissHint");
      move.innerHTML = `<i class="fa-solid fa-share" inert></i><span>${loc("MULTIATTACK.Config.MoveOnMiss")}</span>`;
      li.append(move);
    }
    return li;
  });
}

/* -------------------------------------------- */
/*  Drawer                                      */
/* -------------------------------------------- */

let dragged = null;

/**
 * Build one row of the drawer.
 * @param {AttackSlot} slot
 * @param {number} index
 * @param {AttackSource|undefined} source
 * @param {TargetDescriptor5e[]} targets  Targets to choose from (several targets only).
 * @param {object[]} features  Damage features.
 * @param {Map<string, number>} counts  Attacks each of them is planned for.
 * @returns {HTMLLIElement}
 */
function buildRow(slot, index, source, targets, features, counts) {
  const li = document.createElement("li");
  li.className = "mam-config-row";
  li.draggable = true;
  li.dataset.index = String(index);
  if ( slot.adv > 0 ) li.classList.add("advantage");
  else if ( slot.adv < 0 ) li.classList.add("disadvantage");

  const grip = document.createElement("i");
  grip.className = "fa-solid fa-grip-vertical mam-config-grip";
  grip.dataset.tooltip = loc("MULTIATTACK.Config.Drag");

  const n = document.createElement("span");
  n.className = "mam-config-n";
  n.textContent = String(index + 1);

  const img = document.createElement("img");
  img.src = source?.img ?? "icons/svg/sword.svg";
  img.alt = "";
  img.draggable = false;

  // First line: the weapon's name; its attack mode in the tooltip of an info icon, in its own column right before the
  // roll mode buttons so the icons of all rows line up.
  const name = document.createElement("span");
  name.className = "mam-config-name";
  const label = document.createElement("span");
  label.textContent = source?.name ?? "";
  name.append(label);
  let info = null;
  if ( source?.mode ) {
    info = document.createElement("i");
    info.className = "fa-solid fa-circle-info mam-config-attack-mode";
    info.dataset.tooltip = source.mode;
    info.setAttribute("aria-label", source.mode);
  }

  // Second line: the target on the left (a select when there are several), the extra damage on the right.
  let target = null;
  if ( (targets.length > 1) || source?.targetName ) {
    target = document.createElement(targets.length > 1 ? "label" : "span");
    target.className = "mam-config-target";
    target.innerHTML = '<i class="fa-solid fa-crosshairs" inert></i>';
    if ( targets.length > 1 ) {
      const select = document.createElement("select");
      select.dataset.configTarget = "";
      select.setAttribute("aria-label", loc("MULTIATTACK.Context.TargetMenu"));
      const current = slot.target ?? source?.target ?? 0;
      targets.forEach((t, i) => select.add(new Option(t.name, String(i), false, i === current)));
      target.append(select);
    } else {
      const label = document.createElement("span");
      label.textContent = source.targetName;
      target.append(label);
    }
  }

  const toggle = (adv, icon, label) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `mam-config-mode ${adv > 0 ? "adv" : "dis"}`;
    button.dataset.configAdv = String(adv);
    button.setAttribute("aria-pressed", String(slot.adv === adv));
    button.setAttribute("aria-label", loc(label));
    button.dataset.tooltip = loc(label);
    button.innerHTML = `<i class="fa-solid ${icon}" inert></i>`;
    return button;
  };

  li.append(grip, n, img, name, ...(info ? [info] : []),
    toggle(1, "fa-angles-up", "MULTIATTACK.Context.Advantage"),
    toggle(-1, "fa-angles-down", "MULTIATTACK.Context.Disadvantage"));
  if ( target ) li.append(target);
  const riders = buildRiders(slot, features, counts);
  if ( riders ) li.append(riders);
  // Extra damage sits under the roll mode buttons: the target keeps the rest of the line.
  if ( riders ) li.classList.add("mam-config-has-riders");
  if ( !target && !riders ) li.classList.add("mam-config-plain");
  return li;
}

/**
 * Create the drawer once per dialog and wire it.
 * @param {ApplicationV2} app  The Multi Attack roll dialog (has `_sequence()` and `options.multiAttackConfig`).
 * @returns {HTMLElement}
 */
function ensureDrawer(app) {
  const root = app.element;
  let drawer = root.querySelector(":scope > .mam-config");
  if ( drawer ) return drawer;

  drawer = document.createElement("aside");
  drawer.className = "mam-config";
  drawer.hidden = true;
  drawer.innerHTML = `
    <header>
      <h4>${loc("MULTIATTACK.Config.Title")}</h4>
      <button type="button" class="mam-config-keep" data-config-action="keep" aria-pressed="false"
              data-tooltip="${loc("MULTIATTACK.Config.KeepModes")}" aria-label="${loc("MULTIATTACK.Config.KeepModes")}">
        <i class="fa-solid fa-floppy-disk" inert></i>
      </button>
      <button type="button" class="mam-config-reset" data-config-action="reset"
              data-tooltip="${loc("MULTIATTACK.Config.Reset")}" aria-label="${loc("MULTIATTACK.Config.Reset")}">
        <i class="fa-solid fa-rotate-left" inert></i>
      </button>
    </header>
    <ol class="mam-config-list"></ol>
    <section class="mam-config-extra" hidden>
      <h5>${loc("MULTIATTACK.Config.ExtraDamage")}</h5>
      <ul class="mam-config-features"></ul>
    </section>`;
  root.append(drawer);
  const cfg = () => app.options.multiAttackConfig;

  const features = () => app.options.multiAttackFeatures?.list ?? [];
  drawer.addEventListener("click", event => {
    const rider = event.target.closest("button[data-config-rider]");
    if ( rider ) {
      event.preventDefault();
      if ( rider.getAttribute("aria-disabled") === "true" ) return;
      const slot = cfg().seq[Number(rider.closest("[data-index]").dataset.index)];
      const uuid = rider.dataset.configRider;
      if ( slot ) {
        slot.riders ??= [];
        if ( slot.riders.includes(uuid) ) slot.riders = slot.riders.filter(u => u !== uuid);
        else slot.riders.push(uuid);
        cfg().ridersCustom = true;
      }
      return refreshConfig(app);
    }
    const move = event.target.closest("button[data-config-move]");
    if ( move ) {
      event.preventDefault();
      const feature = features().find(f => f.uuid === move.dataset.configMove);
      if ( feature ) feature.moveOnMiss = feature.moveOnMiss === false;
      return refreshConfig(app);
    }
    const mode = event.target.closest("button[data-config-adv]");
    if ( mode ) {
      event.preventDefault();
      const slot = cfg().seq[Number(mode.closest("[data-index]").dataset.index)];
      const adv = Number(mode.dataset.configAdv);
      if ( slot ) slot.adv = (slot.adv === adv) ? 0 : adv;
      return refreshConfig(app);
    }
    if ( event.target.closest('[data-config-action="keep"]') ) {
      event.preventDefault();
      cfg().keepModes = !cfg().keepModes;
      return refreshConfig(app);
    }
    if ( event.target.closest('[data-config-action="reset"]') ) {
      event.preventDefault();
      cfg().custom = false;
      // Extra damage back to the defaults (every attack for "All attacks" features), given on the next read.
      cfg().ridersCustom = false;
      cfg().riderModes = {};
      for ( const slot of cfg().seq ) {
        slot.adv = 0;
        slot.riders = [];
        delete slot.target;
      }
      refreshConfig(app);
    }
  });
  drawer.addEventListener("change", event => {
    const select = event.target.closest("select[data-config-target]");
    if ( !select ) return;
    app._setSlotTarget(Number(select.closest("[data-index]").dataset.index), Number(select.value));
    refreshConfig(app);
  });

  // Reordering by drag & drop. Nothing here is an item drop: keep it away from the dialog's own drop handling.
  const clearMarks = () => drawer.querySelectorAll(".drop-before, .drop-after, .dragging").forEach(el => {
    el.classList.remove("drop-before", "drop-after", "dragging");
  });
  drawer.addEventListener("dragstart", event => {
    const row = event.target.closest?.(".mam-config-row");
    if ( !row ) return;
    dragged = { app, index: Number(row.dataset.index) };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("text/plain", "");
    row.classList.add("dragging");
  });
  drawer.addEventListener("dragend", () => {
    dragged = null;
    clearMarks();
  });
  drawer.addEventListener("dragover", event => {
    event.stopPropagation();
    if ( dragged?.app !== app ) return;
    event.preventDefault();
    const row = event.target.closest?.(".mam-config-row");
    drawer.querySelectorAll(".drop-before, .drop-after").forEach(el => el.classList.remove("drop-before", "drop-after"));
    if ( !row ) return;
    const rect = row.getBoundingClientRect();
    row.classList.add(event.clientY < rect.top + (rect.height / 2) ? "drop-before" : "drop-after");
  });
  drawer.addEventListener("drop", event => {
    event.stopPropagation();
    event.preventDefault();
    if ( dragged?.app !== app ) return;
    const from = dragged.index;
    dragged = null;
    const row = event.target.closest?.(".mam-config-row");
    const seq = cfg().seq;
    let to = seq.length;
    if ( row ) {
      const rect = row.getBoundingClientRect();
      to = Number(row.dataset.index) + (event.clientY < rect.top + (rect.height / 2) ? 0 : 1);
    }
    clearMarks();
    if ( !seq[from] ) return;
    const [slot] = seq.splice(from, 1);
    seq.splice(to > from ? to - 1 : to, 0, slot);
    // Whether this still is the default order is decided when the sequence is next read.
    cfg().custom = true;
    refreshConfig(app);
  });
  return drawer;
}

/**
 * Show or hide the drawer. The window grows by the drawer's width.
 * @param {ApplicationV2} app
 * @param {boolean} open
 */
function setOpen(app, open) {
  const cfg = app.options.multiAttackConfig;
  cfg.baseWidth ??= Number(app.position.width) || 400;
  cfg.open = open;
  // The window's height is measured when it is resized: the form must already have its final width then, or the
  // window is taken for a much taller one and pushed up the screen.
  if ( !open ) refreshConfig(app);
  app.setPosition({ width: cfg.baseWidth + (open ? DRAWER_WIDTH : 0) });
  if ( open ) refreshConfig(app);
}

/**
 * Bring the drawer, the gear button and the dialog's buttons in line with the current setup.
 * @param {ApplicationV2} app
 */
export function refreshConfig(app) {
  const root = app.element;
  const cfg = app.options.multiAttackConfig;
  if ( !root || !cfg ) return;
  const { sources } = app._sequence();
  const drawer = ensureDrawer(app);

  root.classList.toggle("mam-config-open", cfg.open);
  drawer.hidden = !cfg.open;
  // Beside the form, below the header: dnd5e's title and subtitle hang below the header bar.
  const content = root.querySelector(":scope > .window-content");
  root.style.setProperty("--mam-drawer", `${DRAWER_WIDTH}px`);
  drawer.style.insetBlockStart = `${content?.offsetTop ?? 0}px`;
  drawer.style.inlineSize = `${DRAWER_WIDTH}px`;
  if ( content ) content.style.marginInlineEnd = cfg.open ? `${DRAWER_WIDTH}px` : "";

  if ( cfg.open ) {
    const byKey = new Map(sources.map(s => [s.key, s]));
    const features = damageFeatures(app.options.multiAttackFeatures?.list);
    const counts = new Map(features.map(f => [f.uuid, cfg.seq.filter(slot => slot.riders?.includes(f.uuid)).length]));
    drawer.querySelector(".mam-config-list").replaceChildren(...cfg.seq.map((slot, index) => buildRow(
      slot, index, byKey.get(slot.key), app.options.multiAttack?.targets ?? [], features, counts
    )));
    drawer.querySelector(".mam-config-extra").hidden = !features.length;
    drawer.querySelector(".mam-config-features").replaceChildren(...buildRiderSummary(features, counts));
    drawer.querySelector(".mam-config-reset").disabled = !isCustomised(cfg);
    // Saving roll modes with a template: only for those who may save templates.
    const keep = drawer.querySelector(".mam-config-keep");
    keep.hidden = !root.querySelector(".multi-attack-template [data-template-action]");
    keep.setAttribute("aria-pressed", String(!!cfg.keepModes));
  }

  for ( const button of root.querySelectorAll("[data-mam-config]") ) {
    button.classList.toggle("customised", isCustomised(cfg));
    button.setAttribute("aria-pressed", String(cfg.open));
  }

  // Three buttons (advantage, normal, disadvantage) or a single Roll.
  const single = hasModes(cfg);
  if ( single !== cfg.single ) {
    cfg.single = single;
    app.render({ parts: ["buttons"] });
  }
}

/**
 * Wire the gear button and keep the drawer up to date. Call on every render of the dialog.
 * @param {ApplicationV2} app
 */
export function wireConfig(app) {
  const root = app.element;
  if ( !root || !app.options.multiAttackConfig ) return;
  if ( !root.dataset.mamConfigWired ) {
    root.dataset.mamConfigWired = "true";
    root.addEventListener("click", event => {
      if ( !event.target.closest?.("[data-mam-config]") ) return;
      event.preventDefault();
      setOpen(app, !app.options.multiAttackConfig.open);
    });
    // Counts, targets, attack modes and additional attacks all change the rows. Capture: some parts stop their events.
    let timer;
    const refresh = event => {
      if ( event.target.closest?.(".mam-config") ) return;
      clearTimeout(timer);
      timer = setTimeout(() => refreshConfig(app), 20);
    };
    for ( const type of ["change", "input", "click", "drop"] ) root.addEventListener(type, refresh, true);
  }
  refreshConfig(app);
}
