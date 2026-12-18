"""Use Open Skydive's MCP tools without its disconnected full-display fallback."""

import asyncio
import json
import re
import secrets
import subprocess
import sys
from importlib.metadata import version
from pathlib import Path

from openskydive.config import Config
from openskydive.mcp import build
from openskydive.server import Session
from websockets.asyncio.server import serve
from websockets.exceptions import ConnectionClosed

CLIENT_EVENTS = {
    'media.frame.meta', 'client.state', 'computer.command.results', 'computer.input.nack',
    'confirm.reply', 'ax.elements', 'ax.result',
}


class PrivateBridge:
    def __init__(self, target):
        if not re.fullmatch(r'[A-Za-z0-9_][A-Za-z0-9_.-]{0,79}', target):
            raise ValueError('Invalid executable name')
        self.target = target
        self.marker = secrets.token_hex(32)
        self.ready = asyncio.Event()
        self.session = self.server = self.client = None
        self.observed_controls = {}
        self.stopped = False

    async def connect(self, socket):
        if self.session or self.stopped or socket.request.path != '/v1/session':
            return
        # DSH supplies validated lines, not a second planner or cloud decider.
        session = Session(Config(provider='fake:', decider='local', coordinate_space='pixels'), socket)
        self.session = session
        try:
            first = json.loads(await asyncio.wait_for(socket.recv(), 5))
            if first['type'] != 'session.create':
                return
            await session.create(first['data'])
            if not session.private_capture or session.target_app != self.target or session.mode != 'background':
                return
            async for message in socket:
                if isinstance(message, str):
                    event = json.loads(message)
                    # v0.1.3 exits immediately without --text. Consume our launch
                    # marker here, never as a task. Remove when it has a listen flag.
                    if event['type'] == 'input.text.append':
                        if self.ready.is_set() or event['data']['text'] != self.marker:
                            return
                        self.ready.set()
                        continue
                    if event['type'] not in CLIENT_EVENTS:
                        return
                elif message[:1] != b'\x01':
                    return
                await session.receive(message)
        except ConnectionClosed:
            # The Windows client exits without a WebSocket close frame on Esc.
            pass
        finally:
            self.stopped = True
            self.ready.set()
            await session.close()

    def client_command(self, port):
        executable = Path(sys.executable).parents[2] / 'bin' / 'openskydive-windows.exe'
        return [str(executable), '--brain', f'ws://127.0.0.1:{port}/v1/session',
                '--private', self.target, '--mode', 'background', '--seconds', '180', '--text', self.marker]

    async def start(self):
        self.server = await serve(self.connect, '127.0.0.1', 0, origins=[None], max_size=16 << 20, close_timeout=1)
        self.client = await asyncio.create_subprocess_exec(
            *self.client_command(self.server.sockets[0].getsockname()[1]),
            stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            await asyncio.wait_for(self.ready.wait(), 10)
        except TimeoutError:
            raise ValueError('Open Skydive: open the requested app and keep its window visible.') from None

    async def call(self, operation, **arguments):
        if operation == 'stop':
            await self.close()
            return {'stopped': True}
        if self.stopped or operation not in ('observe', 'act'):
            raise ValueError('Open Skydive: unavailable for this turn')
        if not self.client and operation != 'observe':
            raise ValueError('Call openskydive_observe before acting')
        try:
            if not self.client:
                await self.start()
            elif operation == 'observe':
                # A hidden or closed window must not look like a successful re-read.
                previous_sequence = self.session.ring.seq
                if not await self.session.ring.wait_for(lambda frame: frame.seq > previous_sequence, 5):
                    raise ValueError('Open Skydive: no fresh private window frame')
            if self.stopped or self.client.returncode is not None or self.session.mode != 'background':
                raise ValueError('Open Skydive: private window disconnected')
            if operation == 'observe':
                result = await self.session.call('observe')
                frame = self.session.ring.newest()
                table = await self.session.elements.wait_for(frame.seq, frame.width, frame.height)
                self.observed_controls = {}
                if table and table.frame_seq == result['seq']:
                    result['controls'] = table.lines()
                    self.observed_controls = table.elements.copy()
                return result
            # Element numbers can be reused while the approval dialog is open.
            for line in arguments['lines']:
                target = re.match(r'(?:press|type) #(\d+)', line)
                if target:
                    number = int(target[1])
                    current = self.session.elements.latest
                    if not current or number not in self.observed_controls or current.get(number) != self.observed_controls[number]:
                        raise ValueError('Open Skydive: control changed since observation')
            return await self.session.call('act', **arguments)
        except BaseException:
            await self.close()
            raise

    async def close(self):
        self.stopped = True
        if self.server:
            self.server.close()
        if self.client and self.client.returncode is None:
            self.client.terminate()
            await self.client.wait()
        if self.server:
            await self.server.wait_closed()


def create_server(bridge):
    if version('openskydive') != '0.1.3':
        raise RuntimeError('Expected Open Skydive 0.1.3')
    server = build(bridge)
    for operation in ('run_task', 'tasks', 'task_status', 'set_mode', 'point', 'decide'):
        server.remove_tool(f'openskydive_{operation}')
    return server


if __name__ == '__main__':
    create_server(PrivateBridge(sys.argv[1])).run()
