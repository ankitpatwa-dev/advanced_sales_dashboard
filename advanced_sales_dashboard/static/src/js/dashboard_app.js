/**
 * Advanced Sales Dashboard — Root Application (client action)
 * Handles: board management, theme switching, real-time polling, edit mode, sidebar
 */

import { _t } from "@web/core/l10n/translation";
import { loadBundle } from "@web/core/assets";
import { registry } from "@web/core/registry";
import { useService } from "@web/core/utils/hooks";
import { Component, onMounted, onWillStart, onWillUnmount, proxy, useProps } from "@odoo/owl";
import { ConfirmationDialog } from "@web/core/confirmation_dialog/confirmation_dialog";
import { standardActionServiceProps } from "@web/webclient/actions/action_plugin";

import { DashboardGrid } from "./dashboard_grid";
import { ItemConfigurator } from "./item_configurator";
import { AIDialog, DateRangeFilter } from "./ai_features";
import { NameDialog } from "./name_dialog";

// ── Theme color map for the swatch picker ──────────────────────────────────
const THEMES = [
    { id: "default", color: "#6d28d9", label: "Default" },
    { id: "dark", color: "#1a1a2e", label: "Dark" },
    { id: "ocean", color: "#0ea5e9", label: "Ocean" },
    { id: "sunset", color: "#f97316", label: "Sunset" },
    { id: "forest", color: "#22c55e", label: "Forest" },
    { id: "corporate", color: "#1d4ed8", label: "Corporate" },
];

export class AdvancedSalesDashboard extends Component {
    static template = "advanced_sales_dashboard.App";
    static components = { DashboardGrid, ItemConfigurator, AIDialog, DateRangeFilter };

    props = useProps(standardActionServiceProps);

    setup() {
        this.orm = useService("orm");
        this.notification = useService("notification");
        this.dialogService = useService("dialog");

        this.themes = THEMES;

        this.state = proxy({
            // Board list
            boards: [],
            activeBoardId: null,
            activeBoard: null,

            // UI
            sidebarCollapsed: window.innerWidth < 768,
            editMode: false,
            loading: true,
            hasError: false,
            errorMessage: "",

            // Filters (global, override per-item)
            globalDateFilter: "", // "" = use per-item setting
            globalDateStart: "",
            globalDateEnd: "",

            // Panels
            configuratorOpen: false,
            configuratorItemId: null,
            aiDialogOpen: false,
            aiDialogMode: "dashboard", // "dashboard" | "item"

            // Real-time polling
            polling: false,
            refreshTrigger: 0,
        });

        // Callbacks passed as props to child components
        this.onGlobalDateChange = this.onGlobalDateChange.bind(this);
        this.openConfigurator = this.openConfigurator.bind(this);
        this.closeConfigurator = this.closeConfigurator.bind(this);
        this.onItemSaved = this.onItemSaved.bind(this);
        this.onItemDeleted = this.onItemDeleted.bind(this);
        this.closeAIDialog = this.closeAIDialog.bind(this);
        this.onAIApply = this.onAIApply.bind(this);
        this.onLayoutChange = this.onLayoutChange.bind(this);

        this._pollTimer = null;
        this._autoRefreshToggling = false;
        this._boardParams = this.props.action?.params || {};

        onWillStart(async () => {
            await Promise.all([
                loadBundle("web.chartjs_lib"),
                loadBundle("advanced_sales_dashboard.gridstack_lib"),
            ]);
            await this._loadBoards();
        });

        onMounted(() => this._startPollingIfNeeded());
        onWillUnmount(() => this._stopPolling());
    }

    // =========================================================================
    // Board loading
    // =========================================================================
    async _loadBoards(preferredId = null) {
        this.state.loading = true;
        try {
            const boards = await this.orm.call("dashboard.board", "get_user_boards", []);
            this.state.boards = boards;
            const ids = boards.map((b) => b.id);
            let targetId = preferredId || this._boardParams.board_id || this.state.activeBoardId;
            if (!ids.includes(targetId)) {
                targetId = ids[0] || null;
            }
            if (targetId) {
                await this._activateBoard(targetId);
            } else {
                this.state.activeBoardId = null;
                this.state.activeBoard = null;
                this.state.loading = false;
            }
        } catch (e) {
            this._onError(e, _t("Failed to load dashboards"));
        }
    }

    async _activateBoard(boardId) {
        this.state.loading = true;
        try {
            const board = await this.orm.call("dashboard.board", "get_board_config", [[boardId]]);
            this.state.activeBoardId = boardId;
            if (this.state.activeBoard && this.state.activeBoard.id === boardId) {
                // Same board: update in place so the grid is not re-initialised
                Object.assign(this.state.activeBoard, board);
            } else {
                this.state.activeBoard = board;
                if (!board.can_edit) {
                    this.state.editMode = false;
                }
            }
        } catch (e) {
            this._onError(e, _t("Failed to load board"));
        } finally {
            this.state.loading = false;
        }
        this._stopPolling();
        this._startPollingIfNeeded();
    }

    get canEdit() {
        return Boolean(this.state.activeBoard?.can_edit);
    }

    get canDelete() {
        return Boolean(this.state.activeBoard?.can_delete);
    }

    // =========================================================================
    // Board CRUD
    // =========================================================================
    _askName(title, defaultName) {
        return new Promise((resolve) => {
            this.dialogService.add(
                NameDialog,
                { title, defaultName, confirm: (name) => resolve(name) },
                { onClose: () => resolve(null) }
            );
        });
    }

    async createBoard() {
        const name = await this._askName(_t("New dashboard"), _t("New Dashboard"));
        if (!name) {
            return;
        }
        try {
            const [newId] = await this.orm.create("dashboard.board", [{ name }]);
            await this._loadBoards(newId);
        } catch (e) {
            this._onError(e, _t("Could not create dashboard"));
        }
    }

    async renameBoard() {
        if (!this.state.activeBoardId || !this.canEdit) {
            return;
        }
        const name = await this._askName(_t("Rename dashboard"), this.state.activeBoard?.name || "");
        if (!name) {
            return;
        }
        await this.orm.write("dashboard.board", [this.state.activeBoardId], { name });
        this.state.activeBoard.name = name;
        const b = this.state.boards.find((x) => x.id === this.state.activeBoardId);
        if (b) {
            b.name = name;
        }
    }

    async duplicateBoard() {
        if (!this.state.activeBoardId) {
            return;
        }
        try {
            const [newId] = await this.orm.call("dashboard.board", "copy", [[this.state.activeBoardId]]);
            await this._loadBoards(newId);
            this.notification.add(_t("Dashboard duplicated!"), { type: "success" });
        } catch (e) {
            this._onError(e, _t("Could not duplicate dashboard"));
        }
    }

    deleteBoard() {
        if (!this.state.activeBoardId || !this.canDelete) {
            return;
        }
        const boardId = this.state.activeBoardId;
        this.dialogService.add(ConfirmationDialog, {
            body: _t("Delete this dashboard completely?"),
            confirmLabel: _t("Delete"),
            confirmClass: "btn-danger",
            confirm: async () => {
                await this.orm.unlink("dashboard.board", [boardId]);
                this.state.activeBoardId = null;
                this.state.activeBoard = null;
                await this._loadBoards();
            },
            cancel: () => {},
        });
    }

    async selectBoard(boardId) {
        if (boardId === this.state.activeBoardId) {
            return;
        }
        this.closeConfigurator();
        await this._activateBoard(boardId);
    }

    // =========================================================================
    // Theme
    // =========================================================================
    async setTheme(themeId) {
        if (!this.state.activeBoardId || !this.canEdit) {
            return;
        }
        await this.orm.write("dashboard.board", [this.state.activeBoardId], { theme: themeId });
        this.state.activeBoard.theme = themeId;
        const b = this.state.boards.find((x) => x.id === this.state.activeBoardId);
        if (b) {
            b.theme = themeId;
        }
    }

    get themeClass() {
        return `theme-${this.state.activeBoard?.theme || "default"}`;
    }

    // =========================================================================
    // Edit mode
    // =========================================================================
    toggleEditMode() {
        if (!this.canEdit) {
            return;
        }
        this.state.editMode = !this.state.editMode;
    }

    // =========================================================================
    // Configurator (item config panel)
    // =========================================================================
    openConfigurator(itemId) {
        this.state.configuratorItemId = itemId;
        this.state.configuratorOpen = true;
    }

    openNewItemConfigurator() {
        this.state.configuratorItemId = null; // null = creating new
        this.state.configuratorOpen = true;
    }

    closeConfigurator() {
        this.state.configuratorOpen = false;
        this.state.configuratorItemId = null;
    }

    async onItemSaved() {
        this.closeConfigurator();
        await this._activateBoard(this.state.activeBoardId);
        const b = this.state.boards.find((x) => x.id === this.state.activeBoardId);
        if (b && this.state.activeBoard) {
            b.item_count = this.state.activeBoard.item_ids.length;
        }
    }

    onItemDeleted(itemId) {
        if (!itemId) {
            return;
        }
        this.dialogService.add(ConfirmationDialog, {
            body: _t("Delete this tile permanently?"),
            confirmLabel: _t("Delete"),
            confirmClass: "btn-danger",
            confirm: async () => {
                try {
                    await this.orm.unlink("dashboard.item", [itemId]);
                    this.notification.add(_t("Tile deleted"), { type: "info" });
                    await this.onItemSaved();
                } catch (e) {
                    this._onError(e, _t("Could not delete tile"));
                }
            },
            cancel: () => {},
        });
    }

    onLayoutChange(layout) {
        // Keep the local configuration in line with what GridStack shows
        for (const tile of layout) {
            const item = this.state.activeBoard?.item_ids.find((i) => i.id === tile.id);
            if (item) {
                Object.assign(item, { grid_x: tile.x, grid_y: tile.y, grid_w: tile.w, grid_h: tile.h });
            }
        }
    }

    // =========================================================================
    // AI Dialog
    // =========================================================================
    openAIDialog(mode = "dashboard") {
        this.state.aiDialogMode = mode;
        this.state.aiDialogOpen = true;
    }

    closeAIDialog() {
        this.state.aiDialogOpen = false;
    }

    onAIApply() {
        // The AI answer is a suggestion shown to the user; nothing is created automatically.
    }

    // =========================================================================
    // Real-time polling
    // =========================================================================
    _startPollingIfNeeded() {
        if (this._pollTimer) {
            return;
        }
        const board = this.state.activeBoard;
        if (!board?.auto_refresh) {
            return;
        }
        const interval = Math.max(board.refresh_interval || 30, 5) * 1000;
        this._pollTimer = setInterval(() => {
            this._refreshBoardData().catch(() => {});
        }, interval);
        this.state.polling = true;
    }

    _stopPolling() {
        if (this._pollTimer) {
            clearInterval(this._pollTimer);
            this._pollTimer = null;
        }
        this.state.polling = false;
    }

    async _refreshBoardData() {
        if (!this.state.activeBoardId) {
            return;
        }
        try {
            const board = await this.orm.call("dashboard.board", "get_board_config", [
                [this.state.activeBoardId],
            ]);
            if (this.state.activeBoard && this.state.activeBoard.id === board.id) {
                Object.assign(this.state.activeBoard, board);
            }
        } catch {
            // Items still refresh their own data below
        } finally {
            this.state.refreshTrigger++;
        }
    }

    async manualRefresh() {
        if (!this.state.activeBoardId || this.state.loading) {
            return;
        }
        this.state.loading = true;
        try {
            const board = await this.orm.call("dashboard.board", "get_board_config", [
                [this.state.activeBoardId],
            ]);
            if (this.state.activeBoard && this.state.activeBoard.id === board.id) {
                Object.assign(this.state.activeBoard, board);
            } else {
                this.state.activeBoard = board;
            }
        } catch (e) {
            this.notification.add(
                e?.data?.message || _t("Could not reload board config. Item data will still refresh."),
                { type: "warning" }
            );
        } finally {
            // Always increment: this makes every DashboardItem fetch its data again
            this.state.refreshTrigger++;
            this.state.loading = false;
        }
    }

    // =========================================================================
    // Export / Import
    // =========================================================================
    async exportBoard() {
        if (!this.state.activeBoardId) {
            return;
        }
        try {
            const res = await this.orm.call("dashboard.board", "export_to_json", [
                [this.state.activeBoardId],
            ]);
            const blob = new Blob([res], { type: "application/json" });
            const url = URL.createObjectURL(blob);
            const a = document.createElement("a");
            a.href = url;
            a.download = `${this.state.activeBoard?.name || "dashboard"}.json`;
            a.click();
            URL.revokeObjectURL(url);
        } catch (e) {
            this._onError(e, _t("Export failed"));
        }
    }

    importBoard() {
        const input = document.createElement("input");
        input.type = "file";
        input.accept = ".json,application/json";
        input.onchange = async (ev) => {
            const file = ev.target.files[0];
            if (!file) {
                return;
            }
            await this.importBoardFromText(await file.text());
        };
        input.click();
    }

    async importBoardFromText(text) {
        try {
            const newId = await this.orm.call("dashboard.board", "import_from_json", [text]);
            await this._loadBoards(newId);
            this.notification.add(_t("Dashboard imported!"), { type: "success" });
        } catch (err) {
            this.notification.add(err?.data?.message || _t("Import failed"), { type: "danger" });
        }
    }

    // =========================================================================
    // Auto-refresh toggle
    // =========================================================================
    async toggleAutoRefresh() {
        if (!this.state.activeBoardId || !this.canEdit || this._autoRefreshToggling) {
            return;
        }
        this._autoRefreshToggling = true;

        const newVal = !this.state.activeBoard.auto_refresh;
        // Optimistic update: the button reacts at once
        this.state.activeBoard.auto_refresh = newVal;

        try {
            await this.orm.write("dashboard.board", [this.state.activeBoardId], {
                auto_refresh: newVal,
            });
            if (newVal) {
                this._startPollingIfNeeded();
                this.notification.add(_t("Auto-refresh enabled"), { type: "info" });
            } else {
                this._stopPolling();
                this.notification.add(_t("Auto-refresh disabled"), { type: "info" });
            }
        } catch (e) {
            this.state.activeBoard.auto_refresh = !newVal;
            this.notification.add(e?.data?.message || _t("Could not save auto-refresh setting."), {
                type: "danger",
            });
        } finally {
            this._autoRefreshToggling = false;
        }
    }

    // =========================================================================
    // Global date filter
    // =========================================================================
    onGlobalDateChange(filter, dateStart, dateEnd) {
        this.state.globalDateFilter = filter;
        this.state.globalDateStart = dateStart;
        this.state.globalDateEnd = dateEnd;
    }

    // =========================================================================
    // Error
    // =========================================================================
    _onError(e, msg) {
        console.error(msg, e);
        this.state.hasError = true;
        this.state.errorMessage = e?.data?.message || e?.message || msg;
        this.state.loading = false;
    }

    retryLoad() {
        this.state.hasError = false;
        this._loadBoards();
    }
}

registry.category("actions").add("advanced_sales_dashboard.action_dashboard", AdvancedSalesDashboard);
