/**
 * DashboardItem — renders any tile type and manages its own data lifecycle
 * Types: kpi, chart, list, gauge, todo, note
 */

import { _t } from "@web/core/l10n/translation";
import { loadBundle } from "@web/core/assets";
import { useService } from "@web/core/utils/hooks";
import {
    Component,
    onWillStart,
    onWillUnmount,
    proxy,
    signal,
    t,
    toRaw,
    untrack,
    useEffect,
    useOnChange,
    useProps,
} from "@odoo/owl";
import { downloadItem } from "./download_utils";

// ── Chart color palettes ───────────────────────────────────────────────────
const PALETTES = {
    default: ["#6d28d9", "#06b6d4", "#10b981", "#f59e0b", "#ef4444", "#8b5cf6", "#ec4899", "#14b8a6"],
    blues: ["#003f88", "#00509d", "#0077b6", "#0096c7", "#00b4d8", "#48cae4", "#90e0ef", "#ade8f4"],
    greens: ["#1b4332", "#2d6a4f", "#40916c", "#52b788", "#74c69d", "#95d5b2", "#b7e4c7", "#d8f3dc"],
    warm: ["#d62828", "#f77f00", "#fcbf49", "#e76f51", "#f4a261", "#e9c46a", "#264653", "#2a9d8f"],
    cool: ["#03045e", "#023e8a", "#0077b6", "#0096c7", "#48cae4", "#ade8f4", "#caf0f8", "#90e0ef"],
    monochrome: ["#212529", "#343a40", "#495057", "#6c757d", "#adb5bd", "#ced4da", "#dee2e6", "#e9ecef"],
    pastel: ["#ffadad", "#ffd6a5", "#fdffb6", "#caffbf", "#9bf6ff", "#a0c4ff", "#bdb2ff", "#ffc6ff"],
};

// ── Color theme CSS variable map ───────────────────────────────────────────
const COLOR_VARS = {
    primary: "#6d28d9",
    success: "#10b981",
    warning: "#f59e0b",
    danger: "#ef4444",
    info: "#3b82f6",
    purple: "#8b5cf6",
    pink: "#ec4899",
    indigo: "#4f46e5",
    teal: "#14b8a6",
    dark: "#1f2937",
};

// Item settings that do not change the data shown (layout only)
const LAYOUT_KEYS = new Set(["grid_x", "grid_y", "grid_w", "grid_h", "sequence"]);

export class DashboardItem extends Component {
    static template = "advanced_sales_dashboard.Item";

    props = useProps({
        config: t.object(),
        editMode: t.boolean(),
        canEdit: t.boolean().optional(false),
        canDelete: t.boolean().optional(false),
        globalDateFilter: t.string().optional(""),
        globalDateStart: t.string().optional(""),
        globalDateEnd: t.string().optional(""),
        refreshTrigger: t.number(),
        onEdit: t.function(),
        onDelete: t.function(),
    });

    setup() {
        this.orm = useService("orm");
        this.actionService = useService("action");
        this.notification = useService("notification");
        this.chartRef = signal.ref();
        this._chartInst = null;
        this._fetchId = 0;

        this.state = proxy({
            loading: true,
            data: null,
            error: null,
            // drill-down breadcrumb
            drillStack: [], // [{label, domain}]
            // ai insights display
            showAIInsights: false,
            aiLoading: false,
            aiText: "",
            // list view style toggle
            listStyle: this.props.config.list_style || "compact",
        });

        onWillStart(() => this.fetchData());

        // Data refresh: manual / auto refresh, global date filter, or a tile setting changed.
        // Background refreshes keep the current content on screen (no spinner).
        useOnChange(
            () => [
                this.props.refreshTrigger,
                this.props.globalDateFilter,
                this.props.globalDateStart,
                this.props.globalDateEnd,
                this.configSignature,
            ],
            () => this.fetchData({ silent: true }),
            { initialRun: false }
        );

        // Chart.js instance follows the canvas element and the data
        useEffect(() => {
            const canvas = this.chartRef();
            const data = this.state.data;
            const config = this.props.config;
            untrack(() => this._renderChart(canvas, data, config));
        });
        onWillUnmount(() => this._destroyChart());
    }

    get configSignature() {
        const cfg = this.props.config;
        return JSON.stringify(
            Object.keys(cfg)
                .filter((k) => !LAYOUT_KEYS.has(k))
                .sort()
                .map((k) => [k, cfg[k]])
        );
    }

    // =========================================================================
    // Data fetching
    // =========================================================================
    async fetchData({ silent = false } = {}) {
        const fetchId = ++this._fetchId;
        if (!silent || !this.state.data) {
            this.state.loading = true;
        }
        let data = null;
        let error = null;
        try {
            const drill = this.state.drillStack.length
                ? this.state.drillStack[this.state.drillStack.length - 1].domain
                : null;
            const params = {};
            if (this.props.globalDateFilter) {
                params.date_filter = this.props.globalDateFilter;
                params.date_start = this.props.globalDateStart || undefined;
                params.date_end = this.props.globalDateEnd || undefined;
            }
            if (drill) {
                params.drill_domain = JSON.stringify(toRaw(drill));
            }
            data = await this.orm.call("advanced.sales.dashboard", "get_item_data", [
                this.props.config.id,
            ], { params });
            if (data?.error) {
                error = data.error;
            }
        } catch (e) {
            error = e?.data?.message || _t("Data load failed");
        }
        if (fetchId !== this._fetchId) {
            return; // a newer request superseded this one
        }
        this.state.data = error ? null : data;
        this.state.error = error;
        this.state.loading = false;
    }

    retry() {
        this.fetchData();
    }

    // =========================================================================
    // Chart rendering
    // =========================================================================
    _destroyChart() {
        if (this._chartInst) {
            this._chartInst.destroy();
            this._chartInst = null;
        }
    }

    _renderChart(canvas, rawData, cfg) {
        this._destroyChart();
        if (!canvas || !rawData || cfg.item_type !== "chart" || typeof Chart === "undefined") {
            return;
        }
        // Chart.js mutates the arrays it is given: work on plain copies, never on reactive state
        const d = JSON.parse(JSON.stringify(toRaw(rawData)));
        const type = cfg.chart_type || "bar";
        const palette = PALETTES[cfg.chart_color_palette || "default"] || PALETTES.default;
        const count = d.datasets?.[0]?.data?.length || 1;
        const colors =
            d.datasets?.[0]?.backgroundColor ||
            Array.from({ length: count }, (_, i) => palette[i % palette.length]);

        // Chart.js v3+ has no "horizontalBar": it is a bar chart on the y axis
        const chartType = type === "horizontalBar" ? "bar" : type;
        const indexAxis = type === "horizontalBar" ? "y" : "x";
        const isLine = type === "line" || type === "radar";

        const datasets = (d.datasets || []).map((ds) => ({
            label: ds.label || cfg.name,
            data: ds.data || [],
            backgroundColor: isLine ? `${palette[0]}33` : ds.backgroundColor || colors,
            borderColor: isLine ? palette[0] || "#6d28d9" : undefined,
            pointBackgroundColor: isLine ? palette[0] : undefined,
            borderWidth: isLine ? 2 : 0,
            fill: Boolean(cfg.fill_area) && isLine,
            tension: cfg.smooth_line ? 0.4 : 0,
            borderRadius: chartType === "bar" ? 6 : undefined,
        }));

        const circular = ["doughnut", "pie", "polarArea", "radar"].includes(type);
        this._chartInst = new Chart(canvas, {
            type: chartType,
            data: { labels: d.labels || [], datasets },
            options: {
                indexAxis,
                responsive: true,
                maintainAspectRatio: false,
                animation: { duration: 600, easing: "easeInOutQuart" },
                plugins: {
                    legend: { display: Boolean(cfg.show_legend) },
                    tooltip: { mode: "index", intersect: false },
                },
                scales: circular
                    ? {}
                    : {
                          y: { beginAtZero: true, grid: { color: "rgba(128,128,128,.08)" } },
                          x: { grid: { display: false } },
                      },
                onClick: (evt, elements) => this._handleChartClick(elements, d),
            },
        });
    }

    _handleChartClick(elements, data) {
        if (!elements.length) {
            return;
        }
        const idx = elements[0].index;
        const label = data.labels?.[idx];
        const domain = data.drill_domains?.[idx];
        if (label === undefined || !domain) {
            return;
        }
        this.state.drillStack.push({ label, domain });
        this.fetchData();
    }

    drillUp() {
        if (!this.state.drillStack.length) {
            return;
        }
        this.state.drillStack.pop();
        this.fetchData();
    }

    // =========================================================================
    // Gauge
    // =========================================================================
    get gaugeDashOffset() {
        const progress = this.state.data?.target_progress || 0;
        return 172.78 * (1 - progress / 100);
    }

    // =========================================================================
    // Number formatting
    // =========================================================================
    formatValue(val) {
        const ns = this.props.config.number_system || "standard";
        const num = Number(val) || 0;
        if (ns === "abbreviated") {
            const abs = Math.abs(num);
            if (abs >= 1e9) {
                return (num / 1e9).toFixed(2) + "B";
            }
            if (abs >= 1e6) {
                return (num / 1e6).toFixed(2) + "M";
            }
            if (abs >= 1e3) {
                return (num / 1e3).toFixed(2) + "K";
            }
            return num.toFixed(2);
        }
        if (ns === "indian") {
            return this._indianFormat(num);
        }
        // Counts are whole numbers: no decimals
        const digits = this.props.config.measure_operator === "count" && Number.isInteger(num) ? 0 : 2;
        return num.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    }

    _indianFormat(num) {
        const s = Math.abs(num).toFixed(2).split(".");
        let int = s[0];
        if (int.length > 3) {
            const last3 = int.slice(-3);
            const rest = int.slice(0, -3);
            int = rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",") + "," + last3;
        }
        return (num < 0 ? "-" : "") + int + "." + s[1];
    }

    formatDisplay(val) {
        const cfg = this.props.config;
        const formatted = this.formatValue(val);
        if (cfg.unit_type === "monetary") {
            return `${cfg.currency_symbol || ""}${formatted}`;
        }
        if (cfg.unit_type === "percentage") {
            return `${formatted}%`;
        }
        if (cfg.unit_type === "custom") {
            return `${formatted} ${cfg.custom_unit || ""}`;
        }
        return formatted;
    }

    formatCell(value) {
        if (value === undefined || value === null || value === false) {
            return "";
        }
        return String(value);
    }

    // =========================================================================
    // Actions
    // =========================================================================
    editItem() {
        this.props.onEdit(this.props.config.id);
    }

    deleteItem() {
        this.props.onDelete(this.props.config.id);
    }

    openFullView() {
        const cfg = this.props.config;
        if (!cfg.model_name) {
            return;
        }
        this.actionService.doAction({
            type: "ir.actions.act_window",
            name: cfg.name,
            res_model: cfg.model_name,
            views: [
                [false, "list"],
                [false, "form"],
            ],
            target: "current",
        });
    }

    // =========================================================================
    // Download helpers
    // =========================================================================
    async _download(format) {
        if (!this.state.data) {
            this.notification.add(_t("No data to export."), { type: "warning" });
            return;
        }
        if (format !== "csv") {
            await loadBundle("advanced_sales_dashboard.export_lib");
        }
        const result = downloadItem(toRaw(this.props.config), toRaw(this.state.data), format);
        if (result === false) {
            this.notification.add(_t("No data to export."), { type: "warning" });
        }
    }

    downloadCSV() {
        return this._download("csv");
    }

    downloadExcel() {
        return this._download("excel");
    }

    downloadPDF() {
        return this._download("pdf");
    }

    downloadPNG() {
        const el = this.chartRef();
        if (el) {
            const a = document.createElement("a");
            a.href = el.toDataURL("image/png");
            a.download = `${this.props.config.name || "chart"}.png`;
            a.click();
        }
    }

    // =========================================================================
    // AI Insights
    // =========================================================================
    async loadAIInsights() {
        if (this.state.aiLoading) {
            return;
        }
        this.state.showAIInsights = true;
        this.state.aiLoading = true;
        this.state.aiText = "";
        try {
            const res = await this.orm.call("advanced.sales.dashboard", "ai_extract_chart_insights", [
                this.props.config.id,
                toRaw(this.state.data) || {},
            ]);
            this.state.aiText = res.text || res.message || _t("No insights available.");
        } catch (e) {
            this.state.aiText = _t("AI insight failed: %s", e?.data?.message || e?.message || "?");
        } finally {
            this.state.aiLoading = false;
        }
    }

    closeAIInsights() {
        this.state.showAIInsights = false;
    }

    // =========================================================================
    // To-Do
    // =========================================================================
    get todoItems() {
        if (this.state.data?.todo_items !== undefined) {
            return this.state.data.todo_items;
        }
        try {
            return JSON.parse(this.props.config.todo_items || "[]");
        } catch {
            return [];
        }
    }

    async _todoCall(method, args) {
        try {
            const res = await this.orm.call("dashboard.item", method, [[this.props.config.id], ...args]);
            this.state.data = { ...(this.state.data || {}), todo_items: res };
        } catch (e) {
            this.notification.add(e?.data?.message || _t("Could not update the to-do list."), {
                type: "danger",
            });
        }
    }

    toggleTodo(idx) {
        return this._todoCall("toggle_todo", [idx]);
    }

    async addTodo(ev) {
        const input = ev.target.closest(".todo-add")?.querySelector("input");
        const text = input?.value?.trim();
        if (!text) {
            return;
        }
        await this._todoCall("add_todo", [text]);
        input.value = "";
    }

    onTodoKeydown(ev) {
        if (ev.key === "Enter") {
            this.addTodo(ev);
        }
    }

    deleteTodo(idx) {
        return this._todoCall("delete_todo", [idx]);
    }

    // =========================================================================
    // Note
    // =========================================================================
    async saveNote(ev) {
        const text = ev.target.value;
        try {
            await this.orm.write("dashboard.item", [this.props.config.id], { note_content: text });
            this.state.data = { ...(this.state.data || {}), note_content: text };
        } catch (e) {
            this.notification.add(e?.data?.message || _t("Could not save the note."), {
                type: "danger",
            });
        }
    }

    // =========================================================================
    // List view style toggle
    // =========================================================================
    toggleListStyle() {
        this.state.listStyle = this.state.listStyle === "compact" ? "card" : "compact";
    }

    // =========================================================================
    // CSS helpers
    // =========================================================================
    get kpiColor() {
        return COLOR_VARS[this.props.config.color_theme || "primary"] || "#6d28d9";
    }

    get isDataItem() {
        return !["todo", "note"].includes(this.props.config.item_type);
    }

    get growthClass() {
        const g = this.state.data?.growth;
        if (g > 0) {
            return "positive";
        }
        if (g < 0) {
            return "negative";
        }
        return "neutral";
    }
}
