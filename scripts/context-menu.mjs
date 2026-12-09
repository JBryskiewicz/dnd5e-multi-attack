/**
 * dnd5e's context menu with one level of submenus.
 *
 * An entry with a `submenu` function becomes a category: hovering (or clicking) it opens a small menu beside it.
 *
 * @typedef SubmenuEntry
 * @property {string} label           Localized or localizable label.
 * @property {string} [icon]          Font Awesome classes.
 * @property {boolean} [checked]      Show a check mark instead of the icon (current choice).
 * @property {boolean} [visible=true]
 * @property {boolean} [disabled=false]  Shown but not clickable (e.g. a limit was reached).
 * @property {(event: PointerEvent, target: HTMLElement) => unknown} onClick
 *
 * Category entries: `{ label, icon, group, visible, submenu: (target: HTMLElement) => SubmenuEntry[] }`.
 * A category whose submenu is empty is hidden.
 */

let _class;

/**
 * Build the class lazily: it extends a dnd5e class.
 * @returns {typeof foundry.applications.ux.ContextMenu}
 */
export function submenuContextMenuClass() {
  if ( _class ) return _class;
  const Base = dnd5e.applications.ContextMenu5e ?? foundry.applications.ux.ContextMenu;

  _class = class MultiAttackContextMenu extends Base {
    constructor(container, selector, menuItems, options={}) {
      // Remember the target: submenus are built after the native entries rendered.
      const onOpen = options.onOpen;
      super(container, selector, menuItems.map(MultiAttackContextMenu.#wrap), {
        ...options,
        onOpen: target => {
          this._mamTarget = target;
          return onOpen?.(target);
        }
      });
    }

    /** @type {HTMLElement|null} */
    _mamTarget = null;

    /** Pending close of a submenu. */
    _mamCloseTimer = null;

    /**
     * Hide categories with nothing in them.
     * @param {object} entry
     * @returns {object}
     */
    static #wrap(entry) {
      if ( typeof entry.submenu !== "function" ) return entry;
      const visible = entry.visible;
      return {
        ...entry,
        visible: target => {
          if ( (typeof visible === "function") && !visible(target) ) return false;
          if ( visible === false ) return false;
          return entry.submenu(target).some(c => c.visible !== false);
        }
      };
    }

    /** @inheritDoc */
    async _onRenderEntries(menu, options) {
      await super._onRenderEntries?.(menu, options);
      for ( const item of this.menuItems ) {
        if ( (typeof item.submenu !== "function") || !menu.contains(item.element) ) continue;
        const children = item.submenu(this._mamTarget).filter(c => c.visible !== false);
        const li = item.element;
        li.classList.add("mam-has-submenu");
        li.insertAdjacentHTML("beforeend", '<i class="fa-solid fa-caret-left mam-sub-caret" inert></i>');

        const sub = document.createElement("menu");
        sub.className = "context-items mam-submenu";
        sub.setAttribute("popover", "manual");
        children.forEach((child, index) => {
          const entry = document.createElement("li");
          entry.className = "context-item";
          entry.dataset.mamSub = String(index);
          if ( child.checked ) entry.classList.add("mam-checked");
          if ( child.disabled ) entry.classList.add("mam-disabled");
          const icon = document.createElement("i");
          icon.className = `fa-fw ${child.checked ? "fa-solid fa-check" : (child.icon ?? "")}`;
          icon.inert = true;
          const span = document.createElement("span");
          span.append(game.i18n.localize(child.label));
          entry.append(icon, span);
          sub.append(entry);
        });
        li._mamChildren = children;
        li.append(sub);

        li.addEventListener("pointerenter", () => this._mamOpen(li));
        li.addEventListener("pointerleave", () => this._mamScheduleClose(li));
      }
      // Once the menu is placed: point each caret to the side its submenu will open on.
      requestAnimationFrame(() => {
        for ( const li of menu.querySelectorAll(".mam-has-submenu") ) this._mamPointCaret(li, this._mamOpensRight(menu));
      });
    }

    /**
     * Is there room for a submenu on the right of the menu? (The chat sidebar is on the right, sheets usually not.)
     * @param {HTMLElement} menu
     * @param {number} [width]  Width of the submenu; its minimum width before it was shown.
     * @returns {boolean}
     */
    _mamOpensRight(menu, width=150) {
      return (document.documentElement.clientWidth - menu.getBoundingClientRect().right) >= width;
    }

    /**
     * @param {HTMLElement} li
     * @param {boolean} right
     */
    _mamPointCaret(li, right) {
      const caret = li.querySelector(":scope > .mam-sub-caret");
      caret?.classList.toggle("fa-caret-right", right);
      caret?.classList.toggle("fa-caret-left", !right);
    }

    /**
     * Show a category's submenu beside it, on the side with room (the chat sidebar is on the right).
     * @param {HTMLElement} li
     */
    _mamOpen(li) {
      clearTimeout(this._mamCloseTimer);
      const menu = li.closest("#context-menu");
      for ( const other of menu?.querySelectorAll(".mam-has-submenu.open") ?? [] ) {
        if ( other !== li ) this._mamHide(other);
      }
      const sub = li.querySelector(":scope > .mam-submenu");
      if ( !sub || !menu ) return;
      if ( !sub.matches(":popover-open") ) {
        // Same look as the main menu, which the submenu is not visually inside of (top layer).
        const style = getComputedStyle(menu);
        for ( const p of ["background", "border", "borderRadius", "boxShadow", "color", "fontFamily", "fontSize"] ) {
          sub.style[p] = style[p];
        }
        sub.showPopover();
      }
      li.classList.add("open");
      const menuRect = menu.getBoundingClientRect();
      const itemRect = li.getBoundingClientRect();
      const { width, height } = sub.getBoundingClientRect();
      const { clientHeight } = document.documentElement;
      const right = this._mamOpensRight(menu, width);
      this._mamPointCaret(li, right);
      const left = right ? menuRect.right - 2 : Math.max(0, menuRect.left - width + 2);
      const top = Math.max(0, Math.min(itemRect.top - 4, clientHeight - height));
      Object.assign(sub.style, { left: `${left}px`, top: `${top}px` });
    }

    /**
     * Close a submenu after a short delay, unless the pointer comes back.
     * @param {HTMLElement} li
     */
    _mamScheduleClose(li) {
      clearTimeout(this._mamCloseTimer);
      this._mamCloseTimer = setTimeout(() => this._mamHide(li), 250);
    }

    /**
     * @param {HTMLElement} li
     */
    _mamHide(li) {
      li.classList.remove("open");
      const sub = li.querySelector(":scope > .mam-submenu");
      if ( sub?.matches(":popover-open") ) sub.hidePopover();
    }

    /** @inheritDoc */
    _onClickItem(event, options) {
      const child = event.target.closest("[data-mam-sub]");
      const category = event.target.closest(".mam-has-submenu");
      if ( !category ) return super._onClickItem(event, options);
      event.preventDefault();
      event.stopPropagation();
      // A click on the category itself (touch screens): open its submenu.
      if ( !child ) return this._mamOpen(category);
      const entry = category._mamChildren?.[Number(child.dataset.mamSub)];
      if ( entry?.disabled ) return;
      entry?.onClick?.(event, this._mamTarget);
      this.close();
    }

    /** @inheritDoc */
    async close(options) {
      clearTimeout(this._mamCloseTimer);
      for ( const sub of document.querySelectorAll("#context-menu .mam-submenu:popover-open") ) sub.hidePopover();
      return super.close(options);
    }
  };
  return _class;
}

/**
 * Give an existing dnd5e context menu (the actor sheet's item menu) submenu support for this opening: entries with a
 * `submenu` function become categories. The instance only borrows the methods; its own entries are unchanged.
 * @param {ContextMenu} menu
 */
export function enableSubmenus(menu) {
  const Class = submenuContextMenuClass();
  if ( !menu || (menu instanceof Class) ) return;
  if ( !(menu instanceof Object.getPrototypeOf(Class.prototype).constructor) ) return;
  Object.setPrototypeOf(menu, Class.prototype);
}
