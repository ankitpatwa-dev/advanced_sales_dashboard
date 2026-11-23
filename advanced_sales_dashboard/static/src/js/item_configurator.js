/**
 * ItemConfigurator — slide-in panel for creating/editing dashboard tiles
 */

import { _t } from "@web/core/l10n/translation";
import { Component, onWillStart, proxy, t, useOnChange, useProps } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

const ITEM_TYPES  = [
    { value: "kpi",   label: "KPI Card" },
    { value: "chart", label: "Chart" },
    { value: "list",  label: "List View" },
    { value: "gauge", label: "Gauge / Target" },
    { value: "todo",  label: "To-Do List" },
    { value: "note",  label: "Note" },
];

const CHART_TYPES = [
    { value: "line",          label: "Line" },
    { value: "bar",           label: "Bar" },
    { value: "doughnut",      label: "Doughnut" },
    { value: "pie",           label: "Pie" },
    { value: "radar",         label: "Radar" },
    { value: "polarArea",     label: "Polar Area" },
    { value: "horizontalBar", label: "Horizontal Bar" },
];

const DATE_FILTERS = [
    { value: "none",    label: "No Date Filter" },
    { value: "today",   label: "Today" },
    { value: "week",    label: "This Week" },
    { value: "month",   label: "This Month" },
    { value: "quarter", label: "This Quarter" },
    { value: "year",    label: "This Year" },
    { value: "custom",  label: "Custom Range" },
];

const MEASURE_OPS = [
    { value: "sum",   label: "Sum" },
    { value: "count", label: "Count" },
    { value: "avg",   label: "Average" },
    { value: "min",   label: "Minimum" },
    { value: "max",   label: "Maximum" },
];

const COLORS = [
    { value: "primary",  hex: "#6d28d9" },
    { value: "success",  hex: "#10b981" },
    { value: "warning",  hex: "#f59e0b" },
    { value: "danger",   hex: "#ef4444" },
    { value: "info",     hex: "#3b82f6" },
    { value: "purple",   hex: "#8b5cf6" },
    { value: "pink",     hex: "#ec4899" },
    { value: "teal",     hex: "#14b8a6" },
    { value: "indigo",   hex: "#4f46e5" },
    { value: "dark",     hex: "#1f2937" },
];

const PALETTES = [
    { value: "default",    label: "Default" },
    { value: "blues",      label: "Blues" },
    { value: "greens",     label: "Greens" },
    { value: "warm",       label: "Warm" },
    { value: "cool",       label: "Cool" },
    { value: "monochrome", label: "Monochrome" },
    { value: "pastel",     label: "Pastel" },
];

const NUMBER_SYSTEMS = [
    { value: "standard",    label: "Standard (1,000,000)" },
    { value: "indian",      label: "Indian (10,00,000)" },
    { value: "abbreviated", label: "Short (1M / 1K)" },
];

const UNIT_TYPES = [
    { value: "number",     label: "Number" },
    { value: "monetary",   label: "Monetary" },
    { value: "percentage", label: "Percentage (%)" },
    { value: "custom",     label: "Custom" },
];

// A few common Material Symbols names offered as one-click choices
const ICON_CHOICES = [
    "bar_chart", "show_chart", "pie_chart", "attach_money", "payments", "shopping_cart",
    "person", "group", "trophy", "crisis_alert", "speed", "checklist", "inventory_2",
    "local_shipping", "public", "star",
];

const DEFAULT_ITEM = {
    name:             "New Tile",
    item_type:        "kpi",
    model_name:       "sale.order",
    domain:           "[]",
    filter_date_field:"date_order",
    date_filter:      "month",
    date_start:       "",
    date_end:         "",
    measure_field:    "amount_untaxed",
    measure_operator: "sum",
    group_by_field:   "",
    sort_by:          "",
    sort_order:       "desc",
    record_limit:     10,
    compare_period:   false,
    chart_type:       "bar",
    chart_color_palette: "default",
    show_data_values: false,
    show_legend:      true,
    fill_area:        true,
    smooth_line:      true,
    color_theme:      "primary",
    icon:             "bar_chart",
    unit_type:        "number",
    custom_unit:      "",
    currency_id:      false,
    has_target:       false,
    target_value:     0,
    target_label:     "Target",
    number_system:    "standard",
    list_style:       "compact",
    list_fields:      "[]",
    todo_items:       "[]",
    note_content:     "",
    note_bg_color:    "#fff9c4",
    grid_w:           4,
    grid_h:           3,
    ai_keywords:      "",
};

export class ItemConfigurator extends Component {
    static template = "advanced_sales_dashboard.ItemConfigurator";

    props = useProps({
        open: t.boolean(),
        boardId: t.any().optional(),
        itemId: t.any().optional(),
        onSave: t.function(),
        onClose: t.function(),
        onDelete: t.function(),
        canDelete: t.boolean().optional(false),
    });

    setup() {
        this.orm = useService("orm");
        this.notification = useService("notification");

        this.itemTypes = ITEM_TYPES;
        this.chartTypes = CHART_TYPES;
        this.dateFilters = DATE_FILTERS;
        this.measureOps = MEASURE_OPS;
        this.colors = COLORS;
        this.palettes = PALETTES;
        this.numberSystems = NUMBER_SYSTEMS;
        this.unitTypes = UNIT_TYPES;
        this.iconChoices = ICON_CHOICES;

        this.state = proxy({
            form: { ...DEFAULT_ITEM },
            saving: false,
            modelFields: [],
            currencies: [],
        });

        onWillStart(() => this._loadMeta());

        // (Re)load the form each time the panel opens or targets another tile
        useOnChange(
            () => [this.props.open, this.props.itemId],
            (open, itemId) => {
                if (!open) {
                    return;
                }
                if (itemId) {
                    this._loadItem(itemId);
                } else {
                    this.state.form = { ...DEFAULT_ITEM };
                }
            }
        );
    }

    async _loadMeta() {
        try {
            const filters = await this.orm.call("advanced.sales.dashboard", "get_available_filters", []);
            this.state.currencies = filters.currencies || [];
        } catch {
            this.state.currencies = [];
        }
    }

    async _loadItem(id) {
        try {
            const [rec] = await this.orm.read("dashboard.item", [id], Object.keys(DEFAULT_ITEM));
            if (rec && id === this.props.itemId) {
                if (Array.isArray(rec.currency_id)) {
                    rec.currency_id = rec.currency_id[0];
                }
                for (const key of ["date_start", "date_end"]) {
                    rec[key] = rec[key] || "";
                }
                this.state.form = { ...DEFAULT_ITEM, ...rec };
            }
        } catch (e) {
            this.notification.add(e?.data?.message || _t("Could not load the tile."), { type: "danger" });
        }
    }

    onModelChange(ev) {
        this.state.form.model_name = ev.target.value.trim();
    }

    // =========================================================================
    // Save / Delete
    // =========================================================================
    async save() {
        this.state.saving = true;
        try {
            const vals = { ...this.state.form };
            delete vals.id;
            vals.currency_id = vals.currency_id ? Number(vals.currency_id) : false;
            vals.date_start = vals.date_start || false;
            vals.date_end = vals.date_end || false;
            vals.record_limit = Number(vals.record_limit) || 10;
            vals.target_value = Number(vals.target_value) || 0;
            vals.grid_w = Math.min(Math.max(Number(vals.grid_w) || 4, 1), 12);
            vals.grid_h = Math.min(Math.max(Number(vals.grid_h) || 3, 1), 20);

            if (this.props.itemId) {
                await this.orm.write("dashboard.item", [this.props.itemId], vals);
            } else {
                vals.board_id = this.props.boardId;
                await this.orm.create("dashboard.item", [vals]);
            }
            this.notification.add(_t("Tile saved!"), { type: "success" });
            await this.props.onSave();
        } catch (e) {
            this.notification.add(e?.data?.message || _t("Save failed"), { type: "danger" });
        } finally {
            this.state.saving = false;
        }
    }

    deleteItem() {
        if (this.props.itemId) {
            this.props.onDelete(this.props.itemId);
        }
    }

    set(key, ev) {
        this.state.form[key] = ev.target.value;
    }

    setCheck(key, ev) {
        this.state.form[key] = ev.target.checked;
    }

    setNum(key, ev) {
        this.state.form[key] = Number(ev.target.value);
    }

    setColor(val) {
        this.state.form.color_theme = val;
    }

    setIcon(val) {
        this.state.form.icon = val;
    }

    close() {
        this.props.onClose();
    }

    get isNew() {
        return !this.props.itemId;
    }

    get itemType() {
        return this.state.form.item_type;
    }

    get isChart() {
        return this.itemType === "chart";
    }

    get isKPIOrGauge() {
        return ["kpi", "gauge"].includes(this.itemType);
    }

    get isData() {
        return !["todo", "note"].includes(this.itemType);
    }

    get isCustomDate() {
        return this.state.form.date_filter === "custom";
    }

    get isCustomUnit() {
        return this.state.form.unit_type === "custom";
    }

    get isMonetary() {
        return this.state.form.unit_type === "monetary";
    }

    get previewIcon() {
        const icon = (this.state.form.icon || "").trim();
        return icon && !icon.startsWith("fa") ? icon : "bar_chart";
    }
}
