import { MODULE_ID, loc } from "./constants.mjs";
import { describeExtra } from "./extras.mjs";
import { describeFeature } from "./features.mjs";
import { spellCount, spellRule } from "./spell-rules.mjs";

/**
 * Multi Attack templates: a saved turn ("Shortsword x2 + Scimitar off-hand", "Bite + Claw x2", "Eldritch Blast + Hex").
 * Saved on the actor (the base actor for unlinked tokens, so every token of a monster shares them).
 * Only what repeats is saved: main item & count, additional attacks, their order, attached features. Targets, the
 * situational bonus and spell slots are chosen every time. Advantage / disadvantage per attack is saved only when
 * the attack configuration's save button is on (`keepModes`).
 */

/**
 * @typedef MultiAttackTemplate
 * @property {string} id
 * @property {string} name
 * @property {string} item         Main item id.
 * @property {string} activity     Main attack activity id.
 * @property {number} count        Number of main attacks.
 * @property {{ id: string, activity: string, count: number, mode: string }[]} extras
 * @property {{ id: string, activity: string|null, uses: number, riderMode: string|null, moveOnMiss?: boolean }[]} features
 * @property {number[]} [order]      Order of the attacks when it is not the default one: per attack, 0 for the main
 *                                   item or 1 + the position of an additional attack.
 * @property {boolean} [keepModes]   Does the template save advantage / disadvantage per attack?
 * @property {number[]} [modes]      With `keepModes`: per attack, in order, 1 advantage, -1 disadvantage, 0 normal.
 * @property {string[][]} [riders]   With `keepModes`: per attack, in order, ids of the features whose extra damage is
 *                                   planned for it.
 */

const FLAG = "templates";

/* -------------------------------------------- */
/*  Storage                                     */
/* -------------------------------------------- */

/**
 * The actor templates are saved on: the base actor of an unlinked token, the actor itself otherwise.
 * @param {Actor5e} actor
 * @returns {Actor5e}
 */
export function templateOwner(actor) {
  if ( actor?.isToken && !actor.token?.actorLink ) return actor.token?.baseActor ?? game.actors.get(actor.id) ?? actor;
  return actor;
}

/**
 * Templates of an actor.
 * @param {Actor5e} actor
 * @returns {MultiAttackTemplate[]}
 */
export function getTemplates(actor) {
  return foundry.utils.deepClone(templateOwner(actor)?.getFlag(MODULE_ID, FLAG) ?? []);
}

/**
 * Templates of an actor that use an item (as the main attack or an additional one).
 * @param {Item5e} item
 * @returns {MultiAttackTemplate[]}
 */
export function templatesForItem(item) {
  return getTemplates(item?.actor).filter(t => (t.item === item.id) || t.extras.some(e => e.id === item.id));
}

/**
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate[]} templates
 */
async function setTemplates(actor, templates) {
  const owner = templateOwner(actor);
  if ( !owner?.isOwner ) {
    ui.notifications.warn("MULTIATTACK.Warning.NoPermission", { localize: true });
    return false;
  }
  await owner.setFlag(MODULE_ID, FLAG, templates);
  return true;
}

/**
 * Save a new template, or replace an existing one (same id).
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {Promise<MultiAttackTemplate|null>}
 */
export async function saveTemplate(actor, template) {
  const templates = getTemplates(actor);
  const index = templates.findIndex(t => t.id === template.id);
  if ( index >= 0 ) templates[index] = template;
  else templates.push(template);
  return (await setTemplates(actor, templates)) ? template : null;
}

/**
 * @param {Actor5e} actor
 * @param {string} id
 */
export async function deleteTemplate(actor, id) {
  return setTemplates(actor, getTemplates(actor).filter(t => t.id !== id));
}

/* -------------------------------------------- */
/*  Hotbar macros                               */
/* -------------------------------------------- */

/**
 * Find a template of an actor by id or by name.
 * @param {Actor5e} actor
 * @param {string} ref
 * @returns {MultiAttackTemplate|undefined}
 */
export function findTemplate(actor, ref) {
  const templates = getTemplates(actor);
  return templates.find(t => t.id === ref) ?? templates.find(t => t.name === ref);
}

/**
 * May the user create script macros?
 * @returns {boolean}
 */
export function canCreateMacro() {
  return game.user.can("MACRO_SCRIPT");
}

/**
 * Create a hotbar macro that opens Multi Attack with a template (or reuse the one the user already has) and put it in
 * the first free hotbar slot. The macro refers to the template by id, so renaming or updating the template keeps it
 * working.
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {Promise<Macro|null>}
 */
export async function createTemplateMacro(actor, template) {
  const owner = templateOwner(actor);
  if ( !owner || !template ) return null;
  const command = `game.modules.get("${MODULE_ID}")?.api.openTemplate("${owner.uuid}", "${template.id}");`;
  let macro = game.macros.find(m => (m.command === command) && m.isAuthor);
  if ( macro && Object.values(game.user.hotbar).includes(macro.id) ) {
    ui.notifications.info(loc("MULTIATTACK.Templates.MacroExists", { name: macro.name }));
    return macro;
  }
  macro ??= await Macro.implementation.create({
    name: template.name,
    type: "script",
    img: owner.items.get(template.item)?.img ?? "icons/svg/sword.svg",
    command,
    flags: { [MODULE_ID]: { template: template.id, actor: owner.uuid } }
  });
  if ( !macro ) return null;
  try {
    await game.user.assignHotbarMacro(macro);
    ui.notifications.info(loc("MULTIATTACK.Templates.MacroCreated", { name: macro.name }));
  } catch(err) {
    // No free hotbar slot: the macro still exists in the Macro Directory.
    ui.notifications.warn(loc("MULTIATTACK.Templates.MacroNoSlot", { name: macro.name }));
  }
  return macro;
}

/* -------------------------------------------- */
/*  Comparing & loading                         */
/* -------------------------------------------- */

/**
 * The comparable part of a template or of the dialog's current setup. Roll modes per attack only count when they are
 * saved (`keepModes`) and some attack has one.
 * @param {Partial<MultiAttackTemplate>} config
 * @returns {string}
 */
export function signature(config) {
  const modes = config.keepModes ? (config.modes ?? []).map(m => Math.sign(Number(m) || 0)) : [];
  const riders = config.keepModes ? (config.riders ?? []).map(r => [...(r ?? [])].sort()) : [];
  return JSON.stringify([
    config.order ?? [], modes.some(m => m) ? modes : [], riders.some(r => r.length) ? riders : [],
    config.item, config.activity, Number(config.count) || 0,
    (config.extras ?? []).map(e => [e.id, e.activity, Number(e.count) || 0, e.mode || ""]),
    (config.features ?? []).map(f => [f.id, f.activity ?? null, Number(f.uses) || 0, f.riderMode ?? null,
      f.riderMode ? (f.moveOnMiss !== false) : null])
  ]);
}

/**
 * How many items of a template are no longer on the actor (the main item, additional attacks, features).
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {number}
 */
export function missingParts(actor, template) {
  const has = id => !!actor?.items.get(id);
  return [template.item, ...(template.extras ?? []).map(e => e.id), ...(template.features ?? []).map(f => f.id)]
    .filter(id => !has(id)).length;
}

/**
 * Warn once that a template refers to items that are gone. They are left out when it loads, so updating the template
 * removes them.
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 */
export function warnMissing(actor, template) {
  const n = missingParts(actor, template);
  if ( n ) ui.notifications.warn(loc("MULTIATTACK.Templates.Missing", { name: template.name, n }));
}

/**
 * A template's name as shown in lists: marked when some of its items are gone.
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {string}
 */
export function templateLabel(actor, template) {
  return missingParts(actor, template) ? `⚠ ${template.name}` : template.name;
}

/**
 * Additional attacks of a template, described for the dialog. Missing items are skipped (see warnMissing).
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @param {function(Item5e): Activity[]} attackActivities
 * @returns {import("./extras.mjs").ExtraEntry[]}
 */
export function templateExtras(actor, template, attackActivities) {
  const list = [];
  for ( const saved of template.extras ?? [] ) {
    const item = actor.items.get(saved.id);
    const activity = item && attackActivities(item).find(a => a.id === saved.activity);
    if ( !activity ) continue;
    const entry = describeExtra(item, activity);
    if ( entry.modes.some(m => m.value === saved.mode) ) entry.mode = saved.mode;
    // Rule spells saved at their base number follow the cast level.
    const atBase = spellRule(item) && (Number(saved.count) === spellCount(item, 0));
    if ( !atBase ) entry.count = Math.max(1, Number(saved.count) || 1);
    list.push(entry);
  }
  return list;
}

/**
 * Attached features of a template, described for the dialog. Missing items are skipped (see warnMissing), spent
 * features with a warning.
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {import("./features.mjs").AttachedFeature[]}
 */
export function templateFeatures(actor, template) {
  const list = [];
  for ( const saved of template.features ?? [] ) {
    const item = actor.items.get(saved.id);
    if ( !item ) continue;
    const feature = describeFeature(item, saved.activity ?? undefined);
    if ( feature.limited && (feature.available === 0) ) {
      ui.notifications.warn(loc("MULTIATTACK.Features.NoUses", { name: item.name }));
      continue;
    }
    if ( feature.limited && saved.uses ) {
      feature.uses = Math.clamp(Number(saved.uses) || 1, 1, feature.available ?? Infinity);
    }
    if ( feature.riderMode && saved.riderMode ) feature.riderMode = saved.riderMode;
    if ( saved.moveOnMiss !== undefined ) feature.moveOnMiss = !!saved.moveOnMiss;
    list.push(feature);
  }
  return list;
}

/* -------------------------------------------- */
/*  Dialog parts                                */
/* -------------------------------------------- */

/**
 * @typedef TemplateState
 * @property {Actor5e} actor
 * @property {Item5e} item           Main item of the dialog.
 * @property {Activity} activity     Main activity of the dialog.
 * @property {string|null} loaded    Id of the template loaded in the dialog.
 * @property {function(): Partial<MultiAttackTemplate>} current  The dialog's current setup.
 * @property {function(MultiAttackTemplate): void} load           Apply a template to the dialog.
 */

/**
 * Rendering context of the template row (top of the dialog). Shown when the actor has templates, or when the user may
 * save one.
 * @param {TemplateState} state
 * @returns {object}
 */
export function templateSelectContext(state) {
  const templates = getTemplates(state.actor);
  const canEdit = !!templateOwner(state.actor)?.isOwner;
  return {
    loaded: state.loaded,
    canEdit,
    visible: canEdit || (templates.length > 0),
    templates: templates.map(t => ({ value: t.id, label: templateLabel(state.actor, t), selected: t.id === state.loaded }))
  };
}

/**
 * What can be saved for the current setup.
 * @param {TemplateState} state
 * @returns {{ mode: "hidden"|"new"|"update", name?: string }}
 */
function saveMode(state) {
  if ( !templateOwner(state.actor)?.isOwner ) return { mode: "hidden" };
  const current = signature(state.current());
  const templates = getTemplates(state.actor);
  // A loaded template is compared with itself only: changing it into a copy of another one is still a change.
  const loaded = templates.find(t => t.id === state.loaded);
  if ( loaded ) return (signature(loaded) === current) ? { mode: "hidden" } : { mode: "update", name: loaded.name };
  return templates.some(t => signature(t) === current) ? { mode: "hidden" } : { mode: "new" };
}

/**
 * Show the template row's buttons for the current setup: a save button when saving is the only action (nothing
 * loaded, setup not saved), the menu button (⋮) when a template is loaded, nothing when the setup matches a saved
 * template that is not loaded.
 * @param {HTMLElement} root
 * @param {TemplateState} state
 */
export function refreshSaveRow(root, state) {
  const row = root?.querySelector(".multi-attack-template");
  if ( !row ) return;
  const { mode } = saveMode(state);
  const save = row.querySelector('[data-template-action="save"]');
  if ( save ) save.hidden = mode !== "new";
  const menu = row.querySelector('[data-template-action="menu"]');
  if ( menu ) menu.hidden = !getTemplates(state.actor).some(t => t.id === state.loaded);
  row.classList.toggle("modified", mode === "update");
}

/**
 * Entries of the loaded template's menu (⋮): Update and Save as new when it was changed, Rename, Delete.
 * @param {TemplateState} state
 * @param {function(string): Promise} run
 * @returns {object[]}
 */
function menuEntries(state, run) {
  const changed = () => saveMode(state).mode === "update";
  return [
    { label: "MULTIATTACK.Templates.UpdateShort", icon: '<i class="fa-solid fa-floppy-disk fa-fw"></i>',
      visible: changed, onClick: () => run("update") },
    { label: "MULTIATTACK.Templates.SaveNew", icon: '<i class="fa-solid fa-copy fa-fw"></i>',
      visible: changed, onClick: () => run("saveNew") },
    { label: "MULTIATTACK.Templates.RenameShort", icon: '<i class="fa-solid fa-pen fa-fw"></i>',
      onClick: () => run("rename") },
    { label: "MULTIATTACK.Templates.Macro", icon: '<i class="fa-solid fa-code fa-fw"></i>',
      visible: canCreateMacro, onClick: () => run("macro") },
    { label: "MULTIATTACK.Templates.DeleteShort", icon: '<i class="fa-solid fa-trash fa-fw"></i>',
      onClick: () => run("delete") }
  ].map(e => ({ ...e, group: "template" }));
}

/**
 * Ask for a template name.
 * @param {string} title
 * @param {string} [value]
 * @returns {Promise<string|null>}
 */
async function askName(title, value="") {
  const input = document.createElement("input");
  input.type = "text";
  input.name = "name";
  // Attributes, not properties: the prompt is built from the HTML.
  input.setAttribute("value", value);
  input.setAttribute("required", "");
  input.setAttribute("autofocus", "");
  const group = document.createElement("div");
  group.className = "form-group";
  group.innerHTML = `<label>${loc("MULTIATTACK.Templates.Name")}</label><div class="form-fields"></div>`;
  group.querySelector(".form-fields").append(input);
  const name = await foundry.applications.api.DialogV2.prompt({
    window: { title },
    content: group.outerHTML,
    ok: { label: loc("MULTIATTACK.Templates.SaveButton"), callback: (event, button) => button.form.elements.name.value },
    rejectClose: false
  });
  return name?.trim() || null;
}

/**
 * Wire the template select, its rename & delete icons and the save row. Call on every render of the dialog.
 * @param {ApplicationV2} app
 * @param {TemplateState} state
 */
export function wireTemplates(app, state) {
  const root = app.element;
  if ( !root ) return;
  const rerenderSelect = () => app.render({ parts: ["multiAttackTemplate"] });

  const row = root.querySelector(".multi-attack-template");
  if ( row && !row.dataset.wired ) {
    row.dataset.wired = "true";
    for ( const type of ["change", "input"] ) row.addEventListener(type, event => {
      event.stopPropagation();
      if ( (type !== "change") || !event.target.matches("select[data-template-select]") ) return;
      const template = getTemplates(state.actor).find(t => t.id === event.target.value);
      if ( template ) state.load(template);
      else {
        state.loaded = null;
        rerenderSelect();
      }
    });
    const run = async action => {
      const loaded = getTemplates(state.actor).find(t => t.id === state.loaded);
      switch ( action ) {
        case "save":
        case "saveNew":
        case "update": {
          const current = state.current();
          let template;
          if ( action === "update" ) {
            if ( !loaded ) return;
            template = { ...loaded, ...current };
          } else {
            const name = await askName(loc("MULTIATTACK.Templates.Save"));
            if ( !name ) return;
            template = { id: foundry.utils.randomID(), name, ...current };
          }
          // Roll modes per attack are saved when the attack configuration says so (its save button).
          if ( !template.keepModes ) {
            delete template.modes;
            delete template.riders;
          }
          if ( !(await saveTemplate(state.actor, template)) ) return;
          ui.notifications.info(loc("MULTIATTACK.Templates.Saved", { name: template.name }));
          state.loaded = template.id;
          break;
        }
        case "rename": {
          if ( !loaded ) return;
          const name = await askName(loc("MULTIATTACK.Templates.Rename"), loaded.name);
          if ( !name ) return;
          await saveTemplate(state.actor, { ...loaded, name });
          break;
        }
        case "macro": {
          if ( loaded ) await createTemplateMacro(state.actor, loaded);
          return;
        }
        case "delete": {
          if ( !loaded ) return;
          const ok = await foundry.applications.api.DialogV2.confirm({
            window: { title: loc("MULTIATTACK.Templates.Delete") },
            content: `<p>${loc("MULTIATTACK.Templates.DeleteConfirm", { name: foundry.utils.escapeHTML(loaded.name) })}</p>`,
            rejectClose: false
          });
          if ( !ok ) return;
          await deleteTemplate(state.actor, loaded.id);
          state.loaded = null;
          break;
        }
      }
      rerenderSelect();
    };
    row.addEventListener("click", event => {
      const button = event.target.closest('button[data-template-action="save"]');
      if ( !button ) return;
      event.preventDefault();
      run("save");
    });
    const Menu = dnd5e.applications.ContextMenu5e ?? foundry.applications.ux.ContextMenu;
    new Menu(row, '[data-template-action="menu"]', menuEntries(state, run), {
      eventName: "click", jQuery: false, fixed: true
    });
  }

  // Anything changed in the dialog may change what can be saved. Capture: some parts stop their events.
  if ( !root.dataset.mamTemplateWatch ) {
    root.dataset.mamTemplateWatch = "true";
    let timer;
    const refresh = () => {
      clearTimeout(timer);
      timer = setTimeout(() => refreshSaveRow(root, state), 50);
    };
    for ( const type of ["change", "input", "click", "drop"] ) root.addEventListener(type, refresh, true);
  }
  refreshSaveRow(root, state);
}
