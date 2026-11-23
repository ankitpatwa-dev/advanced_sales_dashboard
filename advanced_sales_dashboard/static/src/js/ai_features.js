/**
 * AI Features — dialog for AI dashboard / tile suggestions, and the date range filter
 */

import { _t } from "@web/core/l10n/translation";
import { Component, proxy, t, useOnChange, useProps } from "@odoo/owl";
import { useService } from "@web/core/utils/hooks";

export class AIDialog extends Component {
    static template = "advanced_sales_dashboard.AIDialog";

    props = useProps({
        open: t.boolean(),
        mode: t.string(),
        boardId: t.any().optional(),
        onClose: t.function(),
        onApply: t.function(),
    });

    setup() {
        this.orm = useService("orm");
        this.state = proxy({
            prompt: "",
            keywords: "",
            loading: false,
            result: null,
            error: null,
        });
    }

    async sendPrompt() {
        const prompt = this.state.prompt.trim();
        if (!prompt) {
            return;
        }
        this.state.loading = true;
        this.state.result = null;
        this.state.error = null;
        try {
            let res;
            if (this.props.mode === "dashboard") {
                res = await this.orm.call("advanced.sales.dashboard", "ai_generate_dashboard", [prompt]);
            } else {
                res = await this.orm.call("advanced.sales.dashboard", "ai_generate_item", [
                    prompt,
                    this.state.keywords,
                ]);
            }
            if (res.error) {
                this.state.error = res.message || _t("AI error");
            } else {
                this.state.result = res.text || _t("No response");
            }
        } catch (e) {
            this.state.error = e?.data?.message || e?.message || _t("Request failed");
        } finally {
            this.state.loading = false;
        }
    }

    apply() {
        this.props.onApply(this.state.result, this.props.mode);
        this.close();
    }

    close() {
        this.state.prompt = "";
        this.state.keywords = "";
        this.state.result = null;
        this.state.error = null;
        this.state.loading = false;
        this.props.onClose();
    }

    get modeLabel() {
        return this.props.mode === "dashboard"
            ? _t("Generate Complete Dashboard with AI")
            : _t("Generate Dashboard Item with AI");
    }

    get modeSubtitle() {
        return this.props.mode === "dashboard"
            ? _t("Describe the dashboard you want. AI will suggest tiles and layout.")
            : _t("Describe the metric or insight you want to visualise.");
    }

    get promptPlaceholder() {
        return this.props.mode === "dashboard"
            ? _t('e.g. "Sales executive dashboard with monthly revenue, top 5 products, and regional breakdown"')
            : _t('e.g. "Bar chart showing top 10 customers by revenue this quarter"');
    }
}

/**
 * DateRangeFilter — period selector for the dashboard sidebar
 */
export class DateRangeFilter extends Component {
    static template = "advanced_sales_dashboard.DateRangeFilter";

    props = useProps({
        value: t.string().optional(""),
        dateStart: t.string().optional(""),
        dateEnd: t.string().optional(""),
        onChange: t.function(),
    });

    setup() {
        this.state = proxy({ filter: "", start: "", end: "" });
        useOnChange(
            () => [this.props.value, this.props.dateStart, this.props.dateEnd],
            (value, start, end) => Object.assign(this.state, { filter: value || "", start: start || "", end: end || "" })
        );
        this.options = [
            { value: "", label: _t("Per-Item") },
            { value: "today", label: _t("Today") },
            { value: "week", label: _t("Last 7 Days") },
            { value: "month", label: _t("This Month") },
            { value: "quarter", label: _t("This Quarter") },
            { value: "year", label: _t("This Year") },
            { value: "custom", label: _t("Custom...") },
        ];
    }

    onFilterChange(ev) {
        this.state.filter = ev.target.value;
        if (this.state.filter !== "custom") {
            this._emit();
        }
    }

    onStartChange(ev) {
        this.state.start = ev.target.value;
        this._emit();
    }

    onEndChange(ev) {
        this.state.end = ev.target.value;
        this._emit();
    }

    _emit() {
        const { filter, start, end } = this.state;
        if (filter === "custom" && !start && !end) {
            return;
        }
        this.props.onChange(filter, filter === "custom" ? start : "", filter === "custom" ? end : "");
    }

    get isCustom() {
        return this.state.filter === "custom";
    }
}
