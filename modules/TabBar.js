// modules/TabBar.js
import St from 'gi://St';
import GObject from 'gi://GObject';
import Clutter from 'gi://Clutter';
import Shell from 'gi://Shell';
import GLib from 'gi://GLib';
import Gio from 'gi://Gio';

import { Tab } from './Tab.js';

// The correct way to get the extension's root path from within an ES module.
let extensionPath = '';
try {
    const Me = Gio.File.new_for_uri(import.meta.url).get_parent().get_parent();
    extensionPath = Me.get_path();
} catch (e) {
    logError(e, 'TabbedTiling: Failed to get extension path');
}

// Set DEBUG = true to restore per-event diagnostics (quiet by default).
const DEBUG = false;
const log = msg => { if (DEBUG) console.log(`[TabbedTiling.TabBar] ${msg}`); };

export const TabBar = GObject.registerClass({
    GTypeName: 'TabbedTiling_TabBar',
    Signals: {
        'tab-clicked': { param_types: [GObject.TYPE_OBJECT] }, // Meta.Window
        'tab-removed': { param_types: [GObject.TYPE_OBJECT] }, // Meta.Window
        'split-clicked': { param_types: [GObject.TYPE_STRING] }, // direction
        'merge-clicked': {},
        'tab-moved':   { param_types: [GObject.TYPE_OBJECT] }, // Custom object
    },
}, class TabBar extends St.BoxLayout {
    _init(tabBarConfig) {
        super._init({
            style_class: 'zone-tab-bar',
            reactive: true,
            visible: false,
        });

        this._destroyed = false;
        const configuredHeight = Number(tabBarConfig?.height);
        this.set_height((Number.isFinite(configuredHeight) && configuredHeight > 0) ? configuredHeight : 32);
        this.style = `background-color: ${tabBarConfig.backgroundColor};`;
        this._config = tabBarConfig;
        this._tabs = new Map();
        this._windowTracker = Shell.WindowTracker.get_default();

        // Settings-driven colors (with sensible fallbacks)
        this._activeBgColor = String(this._config.activeBgColor ?? 'rgba(0, 110, 200, 0.8)');
        this._groupBorderColor = String(this._config.groupBorderColor ?? '#4A90E2');
        this._globalActiveBgColor = String(this._config.globalActiveBgColor ?? 'rgba(255, 230, 0, 0.9)');

        this._tabContainer = new St.BoxLayout({
            style_class: 'zone-tab-container',
            style: `spacing: ${this._config.spacing ?? 4}px;`
        });
        this.add_child(this._tabContainer);

        // Spacer to push action buttons to the right
        const spacer = new St.Bin({ x_expand: true });
        this.add_child(spacer);

        // Action buttons (split/merge)
        const btnStyle = 'zone-tab-close-button'; // Re-use style for consistent look
        const iconSize = 14;
        this._splitHorizontalButton = new St.Button({ style_class: btnStyle });
        const horIconFile = Gio.File.new_for_path(extensionPath + '/icons/split-hor.png');
        this._splitHorizontalButton.set_child(new St.Icon({
            gicon: new Gio.FileIcon({ file: horIconFile }),
            icon_size: iconSize
        }));
        this._splitHorizontalButton.connect('clicked', () => {
            try {
                this.emit('split-clicked', 'horizontal');
            } catch (e) {
                logError(e, 'TabbedTiling: Error emitting split-clicked horizontal');
            }
        });
        this.add_child(this._splitHorizontalButton);

        this._splitVerticalButton = new St.Button({ style_class: btnStyle, style: 'margin-left: 4px;' });
        const verIconFile = Gio.File.new_for_path(extensionPath + '/icons/split-ver.png');
        this._splitVerticalButton.set_child(new St.Icon({
            gicon: new Gio.FileIcon({ file: verIconFile }),
            icon_size: iconSize
        }));
        this._splitVerticalButton.connect('clicked', () => {
            try {
                this.emit('split-clicked', 'vertical');
            } catch (e) {
                logError(e, 'TabbedTiling: Error emitting split-clicked vertical');
            }
        });
        this.add_child(this._splitVerticalButton);

        this._mergeButton = new St.Button({ style_class: btnStyle, visible: false });
        const fullIconFile = Gio.File.new_for_path(extensionPath + '/icons/full.png');
        this._mergeButton.set_child(new St.Icon({
            gicon: new Gio.FileIcon({ file: fullIconFile }),
            icon_size: iconSize
        }));
        this._mergeButton.connect('clicked', () => {
            try {
                this.emit('merge-clicked');
            } catch (e) {
                logError(e, 'TabbedTiling: Error emitting merge-clicked');
            }
        });
        this.add_child(this._mergeButton);
    }

    updateActionButtons(isSplit, isChild) {
        try {
            const canSplit = !isSplit; // A zone can be split as long as it's not already a parent.
            this._splitHorizontalButton.visible = canSplit;
            this._splitVerticalButton.visible = canSplit;
            // The merge button is available on any child of a split.
            this._mergeButton.visible = isChild;
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.updateActionButtons');
        }
    }

    /* ---------- tiny helpers to compose inline styles without clobbering ---------- */

    _ensureStyleSlots(tab) {
        // Keep separate parts and join them so set_style never overwrites others
        if (!tab.__ttStyleParts) {
            tab.__ttStyleParts = {
                radius: '',     // e.g., 'border-radius: 8px 8px 0 0;'
                bg: '',         // e.g., 'background-color: rgba(...);'
                border: '',     // e.g., 'border-color: #4A90E2;'
            };
        }
        return tab.__ttStyleParts;
    }

    _applyInlineStyle(tab) {
        const p = this._ensureStyleSlots(tab);
        tab.set_style(`${p.radius}${p.bg}${p.border}`);
    }

    _setRadius(tab, css) {
        const p = this._ensureStyleSlots(tab);
        p.radius = css ? `border-radius: ${css};` : '';
        this._applyInlineStyle(tab);
    }

    _setBg(tab, css) {
        const p = this._ensureStyleSlots(tab);
        p.bg = css ? `background-color: ${css};` : '';
        this._applyInlineStyle(tab);
    }

    _setBorderColor(tab, css) {
        const p = this._ensureStyleSlots(tab);
        p.border = css ? `border-color: ${css};` : '';
        this._applyInlineStyle(tab);
    }

    /* ----------------------------------------------------------------------------- */

    addTab(window) {
        try {
            if (this._tabs.has(window)) {
                this.setActiveTab(window);
                return;
            }

            const app = this._windowTracker.get_window_app(window);
            const tab = new Tab(window, app, this._config);

            tab.connect('close-clicked', () => {
                try {
                    this.emit('tab-removed', window);
                } catch (e) {
                    logError(e, 'TabbedTiling: Error emitting tab-removed');
                }
            });
            tab.connect('button-press-event', (_actor, _event) => {
                try {
                    // Instantly reflect intended focus so the clicked tab turns yellow right away.
                    // The real focus signal may arrive a bit later from Mutter.
                    this.reflectGlobalFocus(window);
                    this.emit('tab-clicked', window);
                } catch (e) {
                    logError(e, 'TabbedTiling: Error in tab button-press-event');
                }
                return Clutter.EVENT_STOP;
            });

            this._tabs.set(window, tab);
            this._tabContainer.add_child(tab);

            this.reorderTabs();
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.addTab');
        }
    }

    removeTab(window) {
        try {
            const title = (() => { try { return window.get_title(); } catch(e) { return '<destroyed>'; } })();
            const wmClass = (() => { try { return window.get_wm_class(); } catch(e) { return '<unknown>'; } })();
            log(`removeTab: Window "${title}" (wmClass=${wmClass}) - _tabs.has(window) = ${this._tabs.has(window)}`);
            log(`removeTab: Current tabs in map: ${this._tabs.size}`);
            
            if (this._tabs.has(window)) {
                const tab = this._tabs.get(window);
                log(`removeTab: Found tab, removing from container and destroying`);
                this._tabContainer.remove_child(tab);
                tab.destroy();
                this._tabs.delete(window);
                log(`removeTab: Deleted from map. New tab count: ${this._tabs.size}`);
                this.reorderTabs();
                log(`removeTab: reorderTabs completed`);
            } else {
                log(`removeTab: WARNING - Tab NOT found for window! This may indicate a bug.`);
                // Debug: list all current tab windows
                log(`removeTab: Current tabs in map:`);
                this._tabs.forEach((t, w) => {
                    const tTitle = (() => { try { return w.get_title(); } catch(e) { return '<destroyed>'; } })();
                    log(`  - "${tTitle}"`);
                });
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.removeTab');
        }
    }

    setActiveTab(window) {
        try {
            for (const [win, tab] of this._tabs.entries()) {
                if (win === window) {
                    tab.add_style_class_name('active');
                    // settings-defined active bg
                    this._setBg(tab, this._activeBgColor);
                } else {
                    tab.remove_style_class_name('active');
                    // clear bg override; fall back to CSS default
                    this._setBg(tab, '');
                }
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.setActiveTab');
        }
    }

    /**
     * Reflect global keyboard focus: the truly-focused window's tab gets full color.
     * Other zones' active tabs are dimmed to 50% opacity with the same color.
     */
    reflectGlobalFocus(focusedWindow) {
        try {
            for (const [win, tab] of this._tabs.entries()) {
                const isActiveInZone = tab.has_style_class_name('active');
                if (win === focusedWindow) {
                    // Globally focused window → configured highlight color
                    this._setBg(tab, this._globalActiveBgColor);
                } else if (isActiveInZone) {
                    // Active in its zone but not globally focused -> dim
                    this._setBg(tab, this._activeBgColor);
                } else {
                    // Not active at all
                    this._setBg(tab, '');
                }
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.reflectGlobalFocus');
        }
    }

    reorderTabs(zoneName = 'Unknown') {
        if (this._destroyed) return;
        try {
            const tabs = this._tabContainer.get_children();

            if (tabs.length < 2) {
                this._updateGroupStyles();
                return;
            }

            const sortOrder = (this._config.sortingOrder === 'DESC') ? -1 : 1;

            tabs.sort((a, b) => {
                try {
                    const groupA = a.getGroupSortKey()?.toLowerCase() ?? '';
                    const groupB = b.getGroupSortKey()?.toLowerCase() ?? '';

                    if (groupA < groupB) return -1 * sortOrder;
                    if (groupA > groupB) return 1 * sortOrder;

                    const keyA = a.getSortKey()?.toLowerCase() ?? '';
                    const keyB = b.getSortKey()?.toLowerCase() ?? '';

                    let result = 0;
                    if (keyA < keyB) result = -1;
                    if (keyA > keyB) result = 1;

                    return result * sortOrder;
                } catch (e) {
                    return 0; // Treat as equal on error
                }
            });

            tabs.forEach((tab, index) => {
                try {
                    this._tabContainer.set_child_at_index(tab, index);
                } catch (e) {
                    logError(e, 'TabbedTiling: Error in set_child_at_index during reorderTabs');
                }
            });

            this._updateGroupStyles();
            this._updateTabSizes();
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.reorderTabs');
        }
    }

    getTabs() {
        return this._tabContainer.get_children();
    }

    _updateTabSizes() {
        try {
            const children = this._tabContainer.get_children();
            if (children.length === 0) return;

            const availableWidth = Number(this.get_width());
            // NaN <= 0 is false, so check finiteness explicitly: a NaN width
            // here propagates NaN into every set_width() and poisons the
            // compositor's layout pass.
            if (!Number.isFinite(availableWidth) || availableWidth <= 0) return;

            const maxWidth = Number(this._config?.maxWidth ?? 250);
            const cap = (Number.isFinite(maxWidth) && maxWidth > 0) ? maxWidth : 250;

            const widestPreferred = children.reduce((max, c) => {
                const natural = Number(c.get_preferred_width(-1)[1]);
                return Number.isFinite(natural) ? Math.max(max, natural) : max;
            }, 0);

            const idealWidth = Math.min(widestPreferred, cap);
            if (!Number.isFinite(idealWidth) || idealWidth <= 0) return;

            if (idealWidth * children.length > availableWidth) {
                const newWidth = Math.floor(availableWidth / children.length);
                if (!Number.isFinite(newWidth) || newWidth <= 0) return;
                children.forEach(c => c.set_width(newWidth));
            } else {
                children.forEach(c => c.set_width(idealWidth));
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar._updateTabSizes');
        }
    }

    _updateGroupStyles() {
        try {
            const children = this._tabContainer.get_children();
            const baseR = Number(this._config.cornerRadius ?? 8);

            if (children.length <= 1) {
                children.forEach(c => {
                    c.remove_style_class_name('grouped-start');
                    c.remove_style_class_name('grouped-middle');
                    c.remove_style_class_name('grouped-end');
                    // (1) Single tab → both corners rounded
                    this._setRadius(c, `${baseR}px ${baseR}px 0 0`);
                    // Not grouped → default border color from CSS, so clear any inline
                    this._setBorderColor(c, '');
                });
                return;
            }

            for (let i = 0; i < children.length; i++) {
                const currentTab = children[i];
                const prevTab = children[i - 1] ?? null;
                const nextTab = children[i + 1] ?? null;

                const currentId = currentTab.getGroupingId();
                const prevId = prevTab ? prevTab.getGroupingId() : null;
                const nextId = nextTab ? nextTab.getGroupingId() : null;

                currentTab.remove_style_class_name('grouped-start');
                currentTab.remove_style_class_name('grouped-middle');
                currentTab.remove_style_class_name('grouped-end');

                // Default (solo) → both rounded + default border
                let radiusCss = `${baseR}px ${baseR}px 0 0`;
                let borderColorCss = '';

                if (currentId && currentId === nextId && currentId !== prevId) {
                    currentTab.add_style_class_name('grouped-start');
                    // (2)(3) First in group → only top-left
                    radiusCss = `${baseR}px 0 0 0`;
                    borderColorCss = this._groupBorderColor;
                } else if (currentId && currentId === prevId && currentId === nextId) {
                    currentTab.add_style_class_name('grouped-middle');
                    // (6) Middle in group → no radii
                    radiusCss = `0`;
                    borderColorCss = this._groupBorderColor;
                } else if (currentId && currentId === prevId && currentId !== nextId) {
                    currentTab.add_style_class_name('grouped-end');
                    // (4)(5) Last in group → only top-right
                    radiusCss = `0 ${baseR}px 0 0`;
                    borderColorCss = this._groupBorderColor;
                }

                this._setRadius(currentTab, radiusCss);
                this._setBorderColor(currentTab, borderColorCss);
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar._updateGroupStyles');
        }
    }

    updateTabTitles() {
        if (this._destroyed) return;
        try {
            for (const [_win, tab] of this._tabs.entries()) {
                try {
                    const label = tab.get_child()?.get_children()?.find(
                        c => c instanceof St.Label
                    );
                    if (label) {
                        label.set_text(tab.getTabTitle());
                    }
                } catch (e) {
                    // skip individual tab errors
                }
            }
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.updateTabTitles');
        }
    }

    destroy() {
        if (this._destroyed) return;
        this._destroyed = true;
        try {
            this._tabs.forEach(tab => {
                if (tab && !tab._destroyed) {
                    try { tab.destroy(); } catch(e) {}
                }
            });
            this._tabs.clear();
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.destroy');
        }
        try {
            super.destroy();
        } catch (e) {
            logError(e, 'TabbedTiling: Error in TabBar.super.destroy');
        }
    }
});
