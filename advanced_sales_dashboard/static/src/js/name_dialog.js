/**
 * NameDialog — asks for a dashboard name (replaces window.prompt)
 */

import { _t } from "@web/core/l10n/translation";
import { Dialog } from "@web/core/dialog/dialog";
import { useAutofocus } from "@web/core/utils/hooks";
import { Component, signal, t, useProps } from "@odoo/owl";

export class NameDialog extends Component {
    static template = "advanced_sales_dashboard.NameDialog";
    static components = { Dialog };

    props = useProps({
        close: t.function(),
        title: t.string(),
        defaultName: t.string().optional(""),
        confirm: t.function(),
    });

    setup() {
        this.name = signal(this.props.defaultName || "");
        this.inputRef = useAutofocus({ ref: signal.ref(), selectAll: true });
        this.placeholder = _t("Dashboard name");
    }

    onInput(ev) {
        this.name.set(ev.target.value);
    }

    onKeydown(ev) {
        if (ev.key === "Enter") {
            ev.preventDefault();
            this.save();
        }
    }

    save() {
        const name = this.name().trim();
        if (!name) {
            return;
        }
        this.props.confirm(name);
        this.props.close();
    }
}
