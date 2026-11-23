# -*- coding: utf-8 -*-
import json
from datetime import timedelta
from unittest.mock import patch

from odoo import fields
from odoo.exceptions import AccessError, UserError
from odoo.fields import Command
from odoo.tests import HttpCase, TransactionCase, new_test_user, tagged

from odoo.addons.advanced_sales_dashboard.models.dashboard_item import normalize_icon


class DashboardCommon(TransactionCase):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.Dashboard = cls.env['advanced.sales.dashboard']
        cls.Board = cls.env['dashboard.board']
        cls.Item = cls.env['dashboard.item']

        cls.partner_a = cls.env['res.partner'].create({'name': 'ASD Customer A'})
        cls.partner_b = cls.env['res.partner'].create({'name': 'ASD Customer B'})
        cls.product_x = cls.env['product.product'].create({
            'name': 'ASD Product X', 'list_price': 100.0, 'type': 'consu', 'taxes_id': [Command.clear()],
        })
        cls.product_y = cls.env['product.product'].create({
            'name': 'ASD Product Y', 'list_price': 40.0, 'type': 'consu', 'taxes_id': [Command.clear()],
        })
        cls.salesman = new_test_user(
            cls.env, login='asd_salesman', groups='sales_team.group_sale_salesman_all_leads',
        )

        def order(partner, lines, user=None):
            so = cls.env['sale.order'].create({
                'partner_id': partner.id,
                'user_id': (user or cls.env.user).id,
                'order_line': [
                    Command.create({'product_id': p.id, 'product_uom_qty': qty, 'price_unit': p.list_price})
                    for p, qty in lines
                ],
            })
            so.action_confirm()
            return so

        # Confirmed today: 3 orders, 300 + 100 + 80 = 480 untaxed
        cls.so_1 = order(cls.partner_a, [(cls.product_x, 3)])
        cls.so_2 = order(cls.partner_a, [(cls.product_x, 1)], user=cls.salesman)
        cls.so_3 = order(cls.partner_b, [(cls.product_y, 2)])
        # A quotation (not confirmed) must not count in "confirmed" tiles
        cls.quote = cls.env['sale.order'].create({
            'partner_id': cls.partner_b.id,
            'order_line': [Command.create({'product_id': cls.product_y.id, 'product_uom_qty': 10})],
        })
        cls.our_orders = cls.so_1 | cls.so_2 | cls.so_3
        cls.our_domain = f"[('state', '=', 'sale'), ('id', 'in', {cls.our_orders.ids})]"

        cls.board = cls.Board.create({'name': 'Test Board'})

    @classmethod
    def _item(cls, **vals):
        values = {
            'board_id': cls.board.id,
            'name': 'Tile',
            'model_name': 'sale.order',
            'domain': cls.our_domain,
            'date_filter': 'today',
        }
        values.update(vals)
        return cls.Item.create(values)


@tagged('post_install', '-at_install')
class TestDashboardEngine(DashboardCommon):

    def test_predefined_dashboards_installed(self):
        for xmlid in ('board_predefined_sales_overview', 'board_predefined_team_performance',
                      'board_predefined_executive'):
            board = self.env.ref(f'advanced_sales_dashboard.{xmlid}', raise_if_not_found=False)
            if board:
                self.assertTrue(board.is_predefined)
                self.assertFalse(board.company_id, "predefined dashboards are shared by all companies")
        admin_group = self.env.ref('advanced_sales_dashboard.group_dashboard_admin')
        self.assertIn(self.env.ref('base.user_admin'), admin_group.all_user_ids)

    def test_predefined_tiles_load_without_error(self):
        boards = self.Board.search([('is_predefined', '=', True)])
        self.assertTrue(boards)
        for item in boards.item_ids:
            for date_filter in (None, 'year'):
                params = {'date_filter': date_filter} if date_filter else {}
                data = self.Dashboard.get_item_data(item.id, params)
                self.assertNotIn('error', data, f"{item.name}: {data}")
                self.assertFalse(item.icon.startswith('fa'), "tile icons are Material Symbols names")

    def test_kpi_aggregates(self):
        expected = {'sum': 480.0, 'avg': 160.0, 'min': 80.0, 'max': 300.0, 'count': 3}
        for operator, value in expected.items():
            item = self._item(item_type='kpi', measure_field='amount_untaxed', measure_operator=operator)
            data = self.Dashboard.get_item_data(item.id)
            self.assertNotIn('error', data)
            self.assertAlmostEqual(data['value'], value, msg=operator)

    def test_kpi_target_and_compare(self):
        item = self._item(
            item_type='kpi', measure_field='amount_untaxed', measure_operator='sum',
            has_target=True, target_value=960, compare_period=True,
        )
        data = self.Dashboard.get_item_data(item.id)
        self.assertEqual(data['target_progress'], 50.0)
        self.assertEqual(data['prev_value'], 0)
        self.assertEqual(data['growth'], 100.0)
        gauge = self.Dashboard.get_item_data(item.copy({'item_type': 'gauge'}).id)
        self.assertEqual(gauge['target'], 960)

    def test_orders_of_today_are_counted(self):
        """date_order is a datetime: the period must include the whole current day."""
        for date_filter in ('today', 'week', 'month', 'quarter', 'year'):
            item = self._item(item_type='kpi', measure_operator='count', date_filter=date_filter)
            self.assertEqual(self.Dashboard.get_item_data(item.id)['value'], 3, date_filter)
        today = fields.Date.context_today(self.board)
        item = self._item(item_type='kpi', measure_operator='count', date_filter='custom',
                          date_start=today, date_end=today)
        self.assertEqual(self.Dashboard.get_item_data(item.id)['value'], 3)

    def test_global_date_filter_overrides_item(self):
        item = self._item(item_type='kpi', measure_operator='count', date_filter='none')
        tomorrow = fields.Date.context_today(self.board) + timedelta(days=1)
        data = self.Dashboard.get_item_data(item.id, {
            'date_filter': 'custom', 'date_start': str(tomorrow), 'date_end': str(tomorrow),
        })
        self.assertEqual(data['value'], 0)
        data = self.Dashboard.get_item_data(item.id, {'date_filter': 'month'})
        self.assertEqual(data['value'], 3)

    def test_chart_groups_and_drill_down(self):
        item = self._item(
            item_type='chart', measure_field='amount_untaxed', measure_operator='sum',
            group_by_field='partner_id', sort_order='desc',
        )
        data = self.Dashboard.get_item_data(item.id)
        self.assertNotIn('error', data)
        self.assertEqual(data['labels'], ['ASD Customer A', 'ASD Customer B'])
        self.assertEqual(data['datasets'][0]['data'], [400.0, 80.0])
        # drill into customer B: only its order remains
        drill = data['drill_domains'][1]
        self.assertEqual(drill, [('partner_id', '=', self.partner_b.id)])
        sub = self.Dashboard.get_item_data(item.id, {'drill_domain': json.dumps(drill)})
        self.assertEqual(sub['labels'], ['ASD Customer B'])

    def test_chart_count_and_date_groups(self):
        item = self._item(item_type='chart', measure_operator='count', group_by_field='user_id')
        data = self.Dashboard.get_item_data(item.id)
        self.assertEqual(sorted(data['datasets'][0]['data']), [1, 2])
        item = self._item(item_type='chart', measure_field='amount_untaxed', group_by_field='date_order:month')
        data = self.Dashboard.get_item_data(item.id)
        self.assertEqual(len(data['labels']), 1)
        self.assertEqual(data['datasets'][0]['data'], [480.0])
        sub = self.Dashboard.get_item_data(item.id, {'drill_domain': json.dumps(data['drill_domains'][0])})
        self.assertEqual(sub['datasets'][0]['data'], [480.0])
        item = self._item(item_type='chart', measure_operator='count', group_by_field='state')
        self.assertEqual(self.Dashboard.get_item_data(item.id)['labels'], ['Sales Order'])

    def test_chart_on_order_lines(self):
        item = self._item(
            item_type='chart', model_name='sale.order.line', domain=f"[('order_id', 'in', {self.our_orders.ids})]",
            filter_date_field='order_id.date_order', measure_field='price_subtotal', group_by_field='product_id',
        )
        data = self.Dashboard.get_item_data(item.id)
        self.assertNotIn('error', data)
        self.assertEqual(dict(zip(data['labels'], data['datasets'][0]['data'])),
                         {'ASD Product X': 400.0, 'ASD Product Y': 80.0})

    def test_list_tile(self):
        item = self._item(item_type='list', list_fields='["name", "partner_id", "amount_untaxed"]',
                          sort_by='amount_untaxed', sort_order='desc', record_limit=2)
        data = self.Dashboard.get_item_data(item.id)
        self.assertEqual([r['partner_id'] for r in data['records']], ['ASD Customer A', 'ASD Customer A'])
        self.assertEqual(data['records'][0]['amount_untaxed'], 300.0)

    def test_errors_are_reported_on_the_tile(self):
        item = self._item(item_type='kpi', model_name='no.such.model')
        self.assertIn('error', self.Dashboard.get_item_data(item.id))
        item = self._item(item_type='kpi', measure_field='no_such_field')
        self.assertIn('error', self.Dashboard.get_item_data(item.id))
        # an unreadable domain must not widen the tile to every record
        item = self._item(item_type='kpi', measure_operator='count', domain="[('state', '=',")
        self.assertEqual(self.Dashboard.get_item_data(item.id)['value'], 0)
        self.assertEqual(self.Dashboard.get_item_data(0), {'error': 'Item not found'})

    def test_domain_macros(self):
        item = self._item(item_type='kpi', measure_operator='count',
                          domain=f"[('id', 'in', {self.our_orders.ids}), ('user_id', '=', %UID)]")
        self.assertEqual(self.Dashboard.get_item_data(item.id)['value'], 2)
        item = self._item(item_type='kpi', measure_operator='count',
                          domain=f"[('id', 'in', {self.our_orders.ids}), ('company_id', 'in', [%MYCOMPANY])]")
        self.assertEqual(self.Dashboard.get_item_data(item.id)['value'], 3)

    def test_todo_and_note(self):
        item = self._item(item_type='todo', todo_items='[]')
        item.add_todo('Call customer')
        item.add_todo('Send quote')
        self.assertEqual(item.toggle_todo(0)[0]['done'], True)
        self.assertEqual(item.delete_todo(1), [{'text': 'Call customer', 'done': True}])
        self.assertEqual(self.Dashboard.get_item_data(item.id)['todo_items'], [{'text': 'Call customer', 'done': True}])
        note = self._item(item_type='note', note_content='Hello')
        self.assertEqual(self.Dashboard.get_item_data(note.id)['note_content'], 'Hello')

    def test_save_layout(self):
        item = self._item(item_type='kpi')
        self.Dashboard.save_layout([{'id': item.id, 'x': 4, 'y': 2, 'w': 6, 'h': 5}])
        self.assertEqual((item.grid_x, item.grid_y, item.grid_w, item.grid_h), (4, 2, 6, 5))

    def test_icons(self):
        self.assertEqual(normalize_icon('fa-dollar'), 'attach_money')
        self.assertEqual(normalize_icon('fa fa-trophy'), 'trophy')
        self.assertEqual(normalize_icon('fa-unknown-thing'), 'bar_chart')
        self.assertEqual(normalize_icon(''), 'bar_chart')
        self.assertEqual(normalize_icon('payments'), 'payments')
        item = self._item(icon='fa-shopping-cart')
        self.assertEqual(item.icon, 'shopping_cart')
        item.icon = 'fa-user'
        self.assertEqual(item.get_item_config()['icon'], 'person')

    def test_export_import_roundtrip(self):
        self.env.ref('base.EUR').active = True
        self._item(item_type='chart', name='By customer', group_by_field='partner_id', icon='fa-trophy',
                   unit_type='monetary', currency_id=self.env.ref('base.EUR').id)
        self._item(item_type='todo', name='Todo', todo_items='[{"text": "a", "done": false}]')
        payload = self.board.export_to_json()
        new_board = self.Board.import_from_json(payload, name='Imported')
        self.assertEqual(new_board.name, 'Imported')
        self.assertEqual(new_board.item_ids.mapped('name'), ['By customer', 'Todo'])
        chart = new_board.item_ids[0]
        self.assertEqual(chart.icon, 'trophy')
        self.assertEqual(chart.currency_id, self.env.ref('base.EUR'))
        # a 19.0 export with Font Awesome icons and display-only keys still imports
        legacy = json.loads(payload)
        legacy['items'][0].update(icon='fa-dollar', currency_symbol='€', unknown_key=1, id=99)
        board = self.Board.import_from_json(json.dumps(legacy))
        self.assertEqual(board.item_ids[0].icon, 'attach_money')
        with self.assertRaises(UserError):
            self.Board.import_from_json('not json')
        with self.assertRaises(UserError):
            self.Board.import_from_json('[1, 2]')

    def test_copy_board(self):
        self._item(item_type='kpi', name='Copied tile')
        copy = self.board.copy()
        self.assertEqual(copy.name, 'Test Board (Copy)')
        self.assertEqual(copy.item_ids.mapped('name'), ['Copied tile'])
        self.assertFalse(copy.is_predefined)

    def test_board_config_flags(self):
        config = self.board.get_board_config()
        self.assertTrue(config['can_edit'])
        self.assertTrue(config['can_delete'])
        self.assertTrue(config['is_owner'])

    def test_legacy_dashboard_data_and_report(self):
        data = self.Dashboard.get_dashboard_data(date_filter='today')
        self.assertGreaterEqual(data['kpi']['orders'], 3)
        self.assertGreaterEqual(data['kpi']['revenue'], 480.0)
        names = [p['name'] for p in data['top_performers']['customers']]
        self.assertIn('ASD Customer A', names)
        self.assertTrue(data['charts']['products']['labels'])
        report = self.env['ir.actions.report']._get_report_from_name(
            'advanced_sales_dashboard.report_advanced_sales_dashboard')
        html = self.env['ir.actions.report']._render_qweb_html(report, self.env.company.ids)[0]
        self.assertIn(b'Weekly Sales Dashboard Report', html)
        self.assertIn(b'Top Salespersons', html)

    def test_weekly_report_cron(self):
        manager = new_test_user(self.env, login='asd_mgr', groups='sales_team.group_sale_manager',
                                email='asd.manager@example.com')
        mails_before = self.env['mail.mail'].search([])
        self.assertTrue(self.Dashboard._cron_send_weekly_report())
        mail = self.env['mail.mail'].search([]) - mails_before
        self.assertEqual(len(mail), 1)
        self.assertIn(manager.email, mail.email_to)
        self.assertEqual(len(mail.attachment_ids), 1, "the weekly PDF is attached")

    def test_ai_without_key(self):
        self.env['ir.config_parameter'].sudo().set_str('advanced_sales_dashboard.ai_api_key', '')
        self.assertTrue(self.Dashboard.ai_generate_dashboard('anything')['error'])
        self.assertTrue(self.Dashboard.ai_generate_item('anything', 'kw')['error'])

    def test_ai_with_key(self):
        settings = self.env['res.config.settings'].create({
            'dashboard_ai_api_key': 'secret-key', 'dashboard_ai_provider': 'openai',
        })
        settings.execute()
        self.assertEqual(
            self.env['ir.config_parameter'].sudo().get_str('advanced_sales_dashboard.ai_api_key'), 'secret-key')
        self.assertEqual(self.env.company.dashboard_ai_provider, 'openai')
        item = self._item(item_type='chart', group_by_field='partner_id')

        class FakeResponse:
            def __init__(self, payload):
                self.payload = payload

            def read(self):
                return json.dumps(self.payload).encode()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        calls = []

        def fake_urlopen(request, timeout=None):
            calls.append(request)
            if 'openai' in request.full_url:
                return FakeResponse({'choices': [{'message': {'content': '- Customer A leads'}}]})
            return FakeResponse({'candidates': [{'content': {'parts': [{'text': 'gemini says hi'}]}}]})

        with patch('urllib.request.urlopen', fake_urlopen):
            res = self.Dashboard.ai_extract_chart_insights(item.id, {'labels': ['A'], 'datasets': []})
            self.assertEqual(res, {'text': '- Customer A leads'})
            self.assertEqual(item.ai_insights, '- Customer A leads')
            self.assertEqual(calls[-1].get_header('Authorization'), 'Bearer secret-key')
            self.env.company.dashboard_ai_provider = 'gemini'
            self.assertEqual(self.Dashboard.ai_generate_dashboard('sales')['text'], 'gemini says hi')

        def failing_urlopen(request, timeout=None):
            raise OSError('network down')

        with patch('urllib.request.urlopen', failing_urlopen), self.assertLogs(
                'odoo.addons.advanced_sales_dashboard.models.sales_dashboard', 'ERROR'):
            res = self.Dashboard.ai_generate_item('x')
        self.assertEqual(res, {'error': True, 'message': 'network down'})


@tagged('post_install', '-at_install')
class TestDashboardAccess(DashboardCommon):

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.viewer = new_test_user(
            cls.env, login='asd_viewer',
            groups='advanced_sales_dashboard.group_dashboard_user,sales_team.group_sale_salesman_all_leads',
        )
        cls.viewer_2 = new_test_user(
            cls.env, login='asd_viewer2',
            groups='advanced_sales_dashboard.group_dashboard_user,sales_team.group_sale_salesman_all_leads',
        )
        cls.manager = new_test_user(
            cls.env, login='asd_manager',
            groups='advanced_sales_dashboard.group_dashboard_manager,sales_team.group_sale_salesman_all_leads',
        )
        cls.outsider = new_test_user(cls.env, login='asd_outsider', groups='base.group_user')
        cls.predefined = cls.Board.create({'name': 'Predefined', 'is_predefined': True, 'company_id': False})
        cls.predefined_item = cls.Item.create({'board_id': cls.predefined.id, 'name': 'Shared KPI',
                                               'item_type': 'kpi', 'domain': cls.our_domain})
        cls.private = cls.Board.create({'name': 'Private of viewer 2', 'user_id': cls.viewer_2.id})
        cls.private_item = cls.Item.create({'board_id': cls.private.id, 'name': 'Secret', 'item_type': 'note'})

    def setUp(self):
        super().setUp()
        self.env.invalidate_all()

    def test_user_sees_own_shared_and_predefined_only(self):
        Board = self.Board.with_user(self.viewer)
        own = Board.create({'name': 'Mine'})
        self.assertEqual(own.user_id, self.viewer)
        visible = {b['id'] for b in Board.get_user_boards()}
        self.assertIn(own.id, visible)
        self.assertIn(self.predefined.id, visible)
        self.assertNotIn(self.private.id, visible)
        with self.assertRaises(AccessError):
            self.private.with_user(self.viewer).name
        with self.assertRaises(AccessError):
            self.private_item.with_user(self.viewer).note_content
        # sharing makes it visible, read only
        self.private.shared_user_ids = [Command.link(self.viewer.id)]
        self.env.invalidate_all()
        self.assertEqual(self.private.with_user(self.viewer).name, 'Private of viewer 2')
        self.assertFalse(self.private.with_user(self.viewer).get_board_config()['can_edit'])
        with self.assertRaises(AccessError):
            self.private.with_user(self.viewer).write({'theme': 'dark'})

    def test_hidden_tile_data_is_refused(self):
        with self.assertRaises(AccessError):
            self.Dashboard.with_user(self.viewer).get_item_data(self.private_item.id)

    def test_user_cannot_change_or_delete_predefined(self):
        board = self.predefined.with_user(self.viewer)
        self.assertEqual(board.name, 'Predefined')
        config = board.get_board_config()
        self.assertFalse(config['can_edit'])
        self.assertFalse(config['can_delete'])
        with self.assertRaises(AccessError):
            board.write({'theme': 'dark'})
        with self.assertRaises(AccessError):
            self.predefined_item.with_user(self.viewer).write({'name': 'x'})
        with self.assertRaises(AccessError):
            board.unlink()
        # tiles of a predefined board still compute for the user
        data = self.Dashboard.with_user(self.viewer).get_item_data(self.predefined_item.id)
        self.assertEqual(data['value'], 480.0)

    def test_user_manages_own_board_but_cannot_delete_it(self):
        board = self.Board.with_user(self.viewer).create({'name': 'Mine'})
        item = self.Item.with_user(self.viewer).create({'board_id': board.id, 'name': 'T', 'item_type': 'todo'})
        item.add_todo('x')
        board.write({'theme': 'ocean'})
        self.assertTrue(board.get_board_config()['can_edit'])
        self.assertFalse(board.get_board_config()['can_delete'])
        with self.assertRaises(AccessError):
            board.unlink()
        # deleting tiles and dashboards is a Dashboard Manager right (as in 19.0)
        with self.assertRaises(AccessError):
            item.unlink()

    def test_user_duplicates_predefined_board(self):
        copy = self.predefined.with_user(self.viewer).copy()
        self.assertEqual(copy.user_id, self.viewer)
        self.assertFalse(copy.is_predefined)
        self.assertEqual(copy.item_ids.mapped('name'), ['Shared KPI'])

    def test_user_cannot_create_board_for_someone_else(self):
        with self.assertRaises(AccessError):
            self.Board.with_user(self.viewer).create({'name': 'x', 'user_id': self.viewer_2.id})
        with self.assertRaises(AccessError):
            self.Item.with_user(self.viewer).create({'board_id': self.private.id, 'name': 'x'})

    def test_manager_and_admin(self):
        board = self.predefined.with_user(self.manager)
        board.write({'theme': 'dark'})
        self.assertTrue(board.get_board_config()['can_delete'])
        with self.assertRaises(AccessError):
            self.private.with_user(self.manager).name
        admin = self.env.ref('base.user_admin')
        self.assertEqual(self.private.with_user(admin).name, 'Private of viewer 2')

    def test_non_dashboard_user_has_no_access(self):
        with self.assertRaises(AccessError):
            self.Board.with_user(self.outsider).search([])

    def test_multi_company(self):
        company_2 = self.env['res.company'].create({'name': 'ASD Company 2'})
        board_c2 = self.Board.create({'name': 'C2 board', 'company_id': company_2.id, 'is_predefined': True})
        visible = {b['id'] for b in self.Board.with_user(self.viewer).get_user_boards()}
        self.assertNotIn(board_c2.id, visible)
        self.assertIn(self.predefined.id, visible)


@tagged('post_install', '-at_install')
class TestDashboardHttp(HttpCase):

    def test_json_routes(self):
        self.authenticate('admin', 'admin')
        boards = self.make_jsonrpc_request('/dashboard/boards')
        self.assertTrue(any(b['is_predefined'] for b in boards))
        created = self.make_jsonrpc_request('/dashboard/board/create', {'name': 'Via route'})
        config = self.make_jsonrpc_request('/dashboard/board/get', {'board_id': created['id']})
        self.assertEqual(config['name'], 'Via route')
        item = self.make_jsonrpc_request('/dashboard/item/create', {
            'board_id': created['id'], 'vals': {'name': 'Count', 'item_type': 'kpi', 'measure_operator': 'count'},
        })
        data = self.make_jsonrpc_request('/dashboard/item/data', {'item_id': item['id']})
        self.assertIn('value', data)
        exported = self.make_jsonrpc_request('/dashboard/board/export', {'board_id': created['id']})
        imported = self.make_jsonrpc_request('/dashboard/board/import', {'json_str': exported['json']})
        self.assertEqual(imported['name'], 'Via route')
        self.assertEqual(self.make_jsonrpc_request('/dashboard/board/delete', {'board_id': imported['id']}),
                         {'success': True})

    def test_dashboard_tour(self):
        self.start_tour('/odoo/action-advanced_sales_dashboard.action_advanced_sales_dashboard',
                        'advanced_sales_dashboard_tour', login='admin', timeout=120)
