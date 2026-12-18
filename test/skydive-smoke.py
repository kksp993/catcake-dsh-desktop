"""Run with the v0.1.3 bundled Python; only the upstream fake desktop is used."""

import asyncio
import runpy
from pathlib import Path

adapter = runpy.run_path(str(Path(__file__).resolve().parents[1] /
                            'runtime/qwen4-agent-harness/openskydive/private_mcp.py'))


class FixtureBridge(adapter['PrivateBridge']):
    def client_command(self, port):
        return super().client_command(port) + ['--fake']


async def verify():
    bridge = FixtureBridge('FixtureApp')
    server = adapter['create_server'](bridge)
    try:
        assert {tool.name for tool in await server.list_tools()} == {
            'openskydive_observe', 'openskydive_act', 'openskydive_stop'}
        response = await bridge.call('observe')
        assert response['mode'] == 'background' and response['jpeg'] and not response['tasks']
        assert bridge.session.private_capture and bridge.session.target_app == 'FixtureApp'
        result = await bridge.call('act', lines=['click 60 60'])
        assert bridge.session.acted, result
        assert await bridge.call('stop') == {'stopped': True}
        assert bridge.client.returncode is not None
        try:
            await bridge.call('observe')
        except ValueError:
            pass
        else:
            raise AssertionError('Unexpected capture after stop')
    finally:
        await bridge.close()
    print('Open Skydive: fake private capture, action, stop and no fallback passed')


asyncio.run(verify())
