import { registry } from "@web/core/registry";

registry.category("web_tour.tours").add("advanced_sales_dashboard_tour", {
    steps: () => [
        {
            content: "Predefined dashboard is shown with its tiles",
            trigger: ".o_asd_tile_kpi .kpi-value",
        },
        {
            content: "Switch to another dashboard",
            trigger: ".sidebar-board-item:contains(Team Performance)",
            run: "click",
        },
        {
            trigger: ".dash-title:contains(Team Performance)",
        },
        {
            trigger: ".o_asd_tile_chart canvas",
        },
        {
            content: "Create a dashboard",
            trigger: ".o_asd_new_board",
            run: "click",
        },
        {
            trigger: ".modal .o_asd_name_input",
            run: "edit Tour board",
        },
        {
            trigger: ".modal .o_asd_name_save",
            run: "click",
        },
        {
            trigger: ".dash-title:contains(Tour board)",
        },
        {
            trigger: ".o_asd_empty_board",
        },
        {
            content: "Edit mode",
            trigger: ".o_asd_edit",
            run: "click",
        },
        {
            trigger: ".o_asd_add_tile",
            run: "click",
        },
        {
            trigger: ".o_asd_configurator.open input[name=name]",
            run: "edit Tour KPI",
        },
        {
            trigger: ".o_asd_configurator.open select[name=date_filter]",
            run: "select none",
        },
        {
            trigger: ".o_asd_configurator.open select[name=measure_operator]",
            run: "select count",
        },
        {
            trigger: ".o_asd_configurator.open .btn-save",
            run: "click",
        },
        {
            content: "The new tile shows its value",
            trigger: ".o_asd_tile[data-tile-name='Tour KPI'] .kpi-value",
        },
        {
            content: "Configure the tile: the panel loads its settings",
            trigger: ".o_asd_tile[data-tile-name='Tour KPI'] .o_asd_configure",
            run: "click",
        },
        {
            trigger: ".o_asd_configurator.open input[name=name]:value(Tour KPI)",
            run: "edit Tour KPI renamed",
        },
        {
            trigger: ".o_asd_configurator.open .btn-save",
            run: "click",
        },
        {
            trigger: ".o_asd_tile[data-tile-name='Tour KPI renamed'] .kpi-value",
        },
        {
            content: "Delete the dashboard",
            trigger: ".o_asd_delete",
            run: "click",
        },
        {
            trigger: ".modal .btn-danger",
            run: "click",
        },
        {
            trigger: ".dash-main:not(:has(.dash-title:contains(Tour board)))",
        },
        {
            trigger: ".sidebar-board-list:not(:has(.sidebar-board-item:contains(Tour board)))",
        },
    ],
});
