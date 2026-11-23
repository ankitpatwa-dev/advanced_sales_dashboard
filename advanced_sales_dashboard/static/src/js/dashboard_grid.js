/**
 * DashboardGrid — GridStack-based layout manager
 * Handles drag/resize of tiles and saves positions to backend
 */

import { Component, onMounted, onPatched, onWillUnmount, signal, t, useOnChange, useProps } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";
import { DashboardItem } from "./dashboard_item";

export class DashboardGrid extends Component {
    static template = "advanced_sales_dashboard.Grid";
    static components = { DashboardItem };

    props = useProps({
        board: t.object(),
        editMode: t.boolean(),
        globalDateFilter: t.string().optional(""),
        globalDateStart: t.string().optional(""),
        globalDateEnd: t.string().optional(""),
        refreshTrigger: t.number(),
        onEdit: t.function(),
        onDelete: t.function(),
        onLayoutChange: t.function().optional(),
    });

    setup() {
        this.orm = useService("orm");
        this.gridRef = signal.ref();
        this.gsInstance = null;
        this._pendingBoardChange = false;

        onMounted(() => this._initGrid());
        // onPatched runs after Owl updated the DOM: the place to tell GridStack about it
        onPatched(() => this._onAfterPatch());
        onWillUnmount(() => this._destroyGrid());

        // A different board: GridStack is rebuilt after the next patch
        useOnChange(
            () => [this.props.board.id],
            () => {
                this._pendingBoardChange = true;
            },
            { initialRun: false }
        );
        useOnChange(
            () => [this.props.editMode],
            (editMode) => this.gsInstance?.setStatic(!editMode),
            { initialRun: false }
        );
    }

    // =========================================================================
    // GridStack lifecycle
    // =========================================================================
    _initGrid() {
        const el = this.gridRef();
        if (!el || typeof GridStack === "undefined") {
            return;
        }
        this.gsInstance = GridStack.init(
            {
                column: this.props.board.layout_cols || 12,
                cellHeight: 80,
                margin: 6,
                animate: true,
                handle: ".drag-handle", // dedicated handle, so card buttons stay clickable
                draggable: { cancel: "button, input, textarea, select, .card-action-btn" },
                resizable: { handles: "e,se,s,sw,w" },
                staticGrid: !this.props.editMode,
                // one tile per row on phones
                columnOpts: { breakpointForWindow: true, breakpoints: [{ w: 768, c: 1 }] },
            },
            el
        );
        this.gsInstance.on("dragstop resizestop", () => this._saveLayout());
    }

    _destroyGrid() {
        if (this.gsInstance) {
            this.gsInstance.destroy(false);
            this.gsInstance = null;
        }
    }

    _onAfterPatch() {
        if (!this.gsInstance) {
            this._initGrid();
            return;
        }
        if (this._pendingBoardChange) {
            this._pendingBoardChange = false;
            this._destroyGrid();
            this._initGrid();
            return;
        }
        this.gsInstance.setStatic(!this.props.editMode);
        const el = this.gridRef();
        if (!el) {
            return;
        }
        // Register tiles Owl added, forget the ones it removed
        this.gsInstance.batchUpdate();
        for (const itemEl of el.querySelectorAll(".grid-stack-item")) {
            if (!itemEl.gridstackNode) {
                this.gsInstance.makeWidget(itemEl);
            }
        }
        for (const node of [...this.gsInstance.engine.nodes]) {
            if (!node.el?.isConnected) {
                this.gsInstance.removeWidget(node.el, false, false);
            }
        }
        this.gsInstance.batchUpdate(false);
    }

    // =========================================================================
    // Layout persistence
    // =========================================================================
    async _saveLayout() {
        // positions are only saved on the full grid (not the one-column phone layout)
        if (!this.gsInstance || this.gsInstance.getColumn() !== (this.props.board.layout_cols || 12)) {
            return;
        }
        const layout = this.gsInstance.engine.nodes
            .map((n) => ({
                id: parseInt(n.el?.dataset?.itemId || 0),
                x: n.x,
                y: n.y,
                w: n.w,
                h: n.h,
            }))
            .filter((l) => l.id);
        if (!layout.length) {
            return;
        }
        this.props.onLayoutChange?.(layout);
        try {
            await this.orm.call("advanced.sales.dashboard", "save_layout", [layout]);
        } catch {
            // Layout is cosmetic: a failed save is retried on the next move
        }
    }
}
