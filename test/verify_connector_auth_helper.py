"""Run the connector login protocol against simulated providers, never real accounts."""

import json
from pathlib import Path
import sys
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import MagicMock, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'runtime' / 'qwen4-agent-harness'))
import connector_auth_helper as helper


class ConnectorLoginTests(unittest.TestCase):
    def setUp(self):
        self.events = []
        self.enterContext(patch.object(helper, 'emit', self.events.append))
        self.enterContext(patch.object(helper.time, 'sleep'))
        self.enterContext(patch.object(helper, 'make_qr_svg_data_url', return_value='fixture-image'))

    def install_xhs_fixture(self, change_account=True, readable=True):
        client_factory = MagicMock()
        client = client_factory.return_value.__enter__.return_value
        client.cookies = {'web_session': 'guest'}
        client.create_qr_login.return_value = {'url': 'fixture-url', 'qr_id': 'fixture-id', 'code': 'fixture-code'}
        client.check_qr_status.side_effect = [
            {'codeStatus': 0}, {'codeStatus': 1}, {'code_status': 1}, {'code_status': 2, 'user_id': 'test-user'},
        ]
        stored = {}

        def confirm_account(current_client, identifier, code, account):
            self.assertIs(current_client, client)
            self.assertEqual((identifier, code, account), ('fixture-id', 'fixture-code', 'test-user'))
            if change_account:
                current_client.cookies['web_session'] = 'verified-fixture'

        storage = SimpleNamespace(save_cookies=stored.update, load_saved_cookies=lambda: stored.copy() if readable else {})
        provider = SimpleNamespace(
            QR_CONFIRMED=2, QR_SCANNED=1, QR_WAITING=0, _apply_session_cookies=Mock(),
            _build_saved_cookies=lambda first, second, values: values.copy(),
            _complete_confirmed_session=confirm_account, _generate_a1=Mock(), _generate_webid=Mock(),
        )
        self.enterContext(patch.dict(sys.modules, {
            'xhs_cli.client': SimpleNamespace(XhsClient=client_factory),
            'xhs_cli.cookies': storage, 'xhs_cli.qr_login': provider,
        }))
        self.enterContext(patch.object(sys, 'argv', ['helper', 'xhs-qr']))
        return client_factory, stored

    def test_confirmation_uses_one_client_and_publishes_only_progress(self):
        client_factory, stored = self.install_xhs_fixture()
        helper.main()
        client_factory.assert_called_once()
        self.assertEqual(stored, {'web_session': 'verified-fixture'})
        self.assertEqual([event['state'] for event in self.events], ['waiting', 'scanned', 'saving', 'saved'])
        self.assertNotIn('verified-fixture', json.dumps(self.events))

    def test_guest_session_never_overwrites_saved_login(self):
        _, stored = self.install_xhs_fixture(change_account=False)
        with self.assertRaises(SystemExit):
            helper.main()
        self.assertEqual(stored, {})
        self.assertFalse(self.events[-1]['ok'])

    def test_missing_readback_is_not_a_success(self):
        self.install_xhs_fixture(readable=False)
        with self.assertRaises(SystemExit):
            helper.main()
        self.assertFalse(self.events[-1]['ok'])
        self.assertNotIn('saved', [event.get('state') for event in self.events])

    def test_polling_failure_is_bounded_and_scrubbed(self):
        failing_probe = Mock(side_effect=ConnectionError('private-response'))
        with self.assertRaises(helper.LoginError) as raised:
            helper.wait_for_confirmation('fixture-url', failing_probe, 60)
        self.assertEqual(failing_probe.call_count, 3)
        self.assertNotIn('private-response', str(raised.exception))
        with self.assertRaises(helper.LoginError):
            helper.wait_for_confirmation('fixture-url', failing_probe, 0)
        self.assertEqual(failing_probe.call_count, 3)

    def test_bilibili_logout_is_scoped_to_default_account(self):
        with tempfile.TemporaryDirectory() as directory:
            home = Path(directory)
            selected = home / 'bilibili.session.json'
            backup = home / 'bilibili-other.session.json'
            selected.touch()
            backup.touch()
            vault = SimpleNamespace(get_default_session_path=lambda: selected, get_credentials_dir=lambda: home)
            with patch.dict(sys.modules, {'credential_vault': vault}), patch.object(Path, 'home', return_value=home):
                helper.cmd_bili_logout()
            self.assertFalse(selected.exists())
            self.assertTrue(backup.exists())


if __name__ == '__main__':
    unittest.main()
