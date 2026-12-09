import { MODULE_ID, loc } from "./constants.mjs";
import { describeExtra } from "./extras.mjs";
import { describeFeature } from "./features.mjs";
import { spellCount, spellRule } from "./spell-rules.mjs";

/**
 * Multi Attack templates: a saved turn ("Shortsword x2 + Scimitar off-hand", "Bite + Claw x2", "Eldritch Blast + Hex").
 * Saved on the actor (the base actor for unlinked tokens, so every token of a monster shares them).
 * Only what repeats is saved: main item & count, additional attacks, attached features. Targets, advantage, the
 * situational bonus and spell slots are chosen every time.
 */

/**
 * @typedef MultiAttackTemplate
 * @property {string} id
 * @property {string} name
 * @property {string} item         Main item id.
 * @property {string} activity     Main attack activity id.
 * @property {number} count        Number of main attacks.
 * @property {{ id: string, activity: string, count: number, mode: string }[]} extras
 * @property {{ id: string, activity: string|null, uses: number, riderMode: string|null }[]} features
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
/*  Comparing & loading                         */
/* -------------------------------------------- */

/**
 * The comparable part of a template or of the dialog's current setup.
 * @param {Partial<MultiAttackTemplate>} config
 * @returns {string}
 */
export function signature(config) {
  return JSON.stringify([
    config.item, config.activity, Number(config.count) || 0,
    (config.extras ?? []).map(e => [e.id, e.activity, Number(e.count) || 0, e.mode || ""]),
    (config.features ?? []).map(f => [f.id, f.activity ?? null, Number(f.uses) || 0, f.riderMode ?? null])
  ]);
}

/**
 * Additional attacks of a template, described for the dialog. Missing items are skipped with a warning.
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
    if ( !activity ) {
      ui.notifications.warn(loc("MULTIATTACK.Templates.MissingItem", { name: template.name }));
      continue;
    }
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
 * Attached features of a template, described for the dialog. Missing or spent features are skipped with a warning.
 * @param {Actor5e} actor
 * @param {MultiAttackTemplate} template
 * @returns {import("./features.mjs").AttachedFeature[]}
 */
export function templateFeatures(actor, template) {
  const list = [];
  for ( const saved of template.features ?? [] ) {
    const item = actor.items.get(saved.id);
    if ( !item ) {
      ui.notifications.warn(loc("MULTIATTACK.Templates.MissingItem", { name: template.name }));
      continue;
    }
    const feature = describeFeature(item, saved.activity ?? undefined);
    if ( feature.limited && (feature.available === 0) ) {
      ui.notifications.warn(loc("MULTIATTACK.Features.NoUses", { name: item.name }));
      continue;
    }
    if ( feature.limited && saved.uses ) {
      feature.uses = Math.clamp(Number(saved.uses) || 1, 1, feature.available ?? Infinity);
    }
    if ( feature.riderMode && saved.riderMode ) feature.riderMode = saved.riderMode;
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
 * Rendering context of the template select (top of the dialog).
 * @param {TemplateState} state
 * @returns {object}
 */
export function templateSelectContext(state) {
  const templates = getTemplates(state.actor);
  return {
    loaded: state.loaded,
    canEdit: templateOwner(state.actor)?.isOwner,
    templates: templates.map(t => ({ value: t.id, label: t.name, selected: t.id === state.loaded }))
  };
}

/**
 * What the save row should offer for the current setup.
 * @param {TemplateState} state
 * @returns {{ mode: "hidden"|"new"|"update", name?: string }}
 */
function saveMode(state) {
  if ( !templateOwner(state.actor)?.isOwner ) return { mode: "hidden" };
  const current = signature(state.current());
  const templates = getTemplates(state.actor);
  if ( templates.some(t => signature(t) === current) ) return { mode: "hidden" };
  const loaded = templates.find(t => t.id === state.loaded);
  return loaded ? { mode: "update", name: loaded.name } : { mode: "new" };
}

/**
 * Show the right buttons in the save row for the current setup.
 * @param {HTMLElement} root
 * @param {TemplateState} state
 */
export function refreshSaveRow(root, state) {
  const row = root?.querySelector(".multi-attack-template-save");
  if ( !row ) return;
  const { mode, name } = saveMode(state);
  row.hidden = mode === "hidden";
  row.querySelector('[data-template-action="save"]').hidden = mode !== "new";
  const update = row.querySelector('[data-template-action="update"]');
  update.hidden = mode !== "update";
  if ( name ) update.querySelector("span").textContent = loc("MULTIATTACK.Templates.Update", { name });
  row.querySelector('[data-template-action="saveNew"]').hidden = mode !== "update";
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

  const select = root.querySelector(".multi-attack-template");
  if ( select && !select.dataset.wired ) {
    select.dataset.wired = "true";
    for ( const type of ["change", "input"] ) select.addEventListener(type, event => {
      event.stopPropagation();
      if ( (type !== "change") || !event.target.matches("select[data-template-select]") ) return;
      const template = getTemplates(state.actor).find(t => t.id === event.target.value);
      if ( template ) state.load(template);
      else {
        state.loaded = null;
        refreshSaveRow(root, state);
        rerenderSelect();
      }
    });
    select.addEventListener("click", async event => {
      const button = event.target.closest("button[data-template-action]");
      if ( !button ) return;
      event.preventDefault();
      const template = getTemplates(state.actor).find(t => t.id === state.loaded);
      if ( !template ) return;
      if ( button.dataset.templateAction === "rename" ) {
        const name = await askName(loc("MULTIATTACK.Templates.Rename"), template.name);
        if ( !name ) return;
        await saveTemplate(state.actor, { ...template, name });
      } else if ( button.dataset.templateAction === "delete" ) {
        const ok = await foundry.applications.api.DialogV2.confirm({
          window: { title: loc("MULTIATTACK.Templates.Delete") },
          content: `<p>${loc("MULTIATTACK.Templates.DeleteConfirm", { name: foundry.utils.escapeHTML(template.name) })}</p>`,
          rejectClose: false
        });
        if ( !ok ) return;
        await deleteTemplate(state.actor, template.id);
        state.loaded = null;
      }
      rerenderSelect();
      refreshSaveRow(root, state);
    });
  }

  const save = root.querySelector(".multi-attack-template-save");
  if ( save && !save.dataset.wired ) {
    save.dataset.wired = "true";
    save.addEventListener("click", async event => {
      const button = event.target.closest("button[data-template-action]");
      if ( !button ) return;
      event.preventDefault();
      const action = button.dataset.templateAction;
      const current = state.current();
      let template;
      if ( action === "update" ) {
        const loaded = getTemplates(state.actor).find(t => t.id === state.loaded);
        if ( !loaded ) return;
        template = { ...loaded, ...current };
      } else {
        const name = await askName(loc("MULTIATTACK.Templates.Save"));
        if ( !name ) return;
        template = { id: foundry.utils.randomID(), name, ...current };
      }
      if ( !(await saveTemplate(state.actor, template)) ) return;
      ui.notifications.info(loc("MULTIATTACK.Templates.Saved", { name: template.name }));
      state.loaded = template.id;
      rerenderSelect();
      refreshSaveRow(root, state);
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
