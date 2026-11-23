# -*- coding: utf-8 -*-
"""Convert tile icons saved by the 19.0 version (Font Awesome classes) to
Material Symbols names, which is what the Odoo 20 backend can display, and
fix the date field of tiles on order lines (order lines have no date_order)."""
from odoo import api, SUPERUSER_ID

from odoo.addons.advanced_sales_dashboard.models.dashboard_item import normalize_icon


def migrate(cr, version):
    env = api.Environment(cr, SUPERUSER_ID, {'active_test': False})
    items = env['dashboard.item'].search([('icon', '=like', 'fa%')])
    for item in items:
        item.icon = normalize_icon(item.icon)

    lines = env['dashboard.item'].search([
        ('model_name', '=', 'sale.order.line'), ('filter_date_field', '=', 'date_order'),
    ])
    lines.filter_date_field = 'order_id.date_order'
