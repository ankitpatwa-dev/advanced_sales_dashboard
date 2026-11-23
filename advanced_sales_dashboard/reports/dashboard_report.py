# -*- coding: utf-8 -*-
from odoo import api, fields, models


class ReportAdvancedSalesDashboard(models.AbstractModel):
    _name = 'report.advanced_sales_dashboard.report_advanced_sales_dashboard'
    _description = 'Weekly Sales Dashboard Report'

    @api.model
    def _get_report_values(self, docids, data=None):
        companies = self.env['res.company'].browse(docids)
        Dashboard = self.env['advanced.sales.dashboard']
        today = fields.Date.context_today(self)
        report_data = {
            company.id: Dashboard.with_company(company).get_dashboard_data(
                date_filter='week', company_id=company.id,
            )
            for company in companies
        }
        return {
            'doc_ids': companies.ids,
            'doc_model': 'res.company',
            'docs': companies,
            'report_data': report_data,
            'date_range': today,
        }
