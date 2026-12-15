"""Start the portable ComfyUI entry point, gating device imports on the desktop."""

import os
import sys

if os.environ.get('CUDA_VISIBLE_DEVICES') != '-1' or 'torch' in sys.modules:
    raise SystemExit('H3 bootstrap requires an isolated CPU-only interpreter')

import runpy
import threading
from pathlib import Path


def wait_for_gpu():
    print('CATCAKE_H3_CPU_READY', flush=True)
    if sys.stdin.buffer.readline(16) != b'GPU_READY\n':
        raise SystemExit('H3 GPU handoff cancelled')
    os.environ['CUDA_VISIBLE_DEVICES'] = '0'
    print('CATCAKE_H3_GPU_READY', flush=True)


class DeviceImportGate:
    # ComfyUI 0.48 imports its CLI, database and server utilities before cuda_malloc.
    # Do not import torch early: ComfyUI must configure its allocator first.
    device_modules = {'cuda_malloc', 'comfy_aimdo', 'comfy_kitchen', 'torch', 'cupy', 'cuda'}
    lock = threading.Lock()

    def find_spec(self, fullname, path=None, target=None):
        if fullname in self.device_modules:
            with self.lock:
                if self in sys.meta_path:
                    wait_for_gpu()
                    sys.meta_path.remove(self)
        return None


main_script = Path(sys.argv[1]).resolve(strict=True)
sys.argv = sys.argv[1:]
sys.path.insert(0, str(main_script.parent))
if '--disable-all-custom-nodes' in sys.argv and (main_script.parent / 'cuda_malloc.py').is_file():
    if DeviceImportGate.device_modules.intersection(sys.modules):
        raise SystemExit('Device module loaded before H3 bootstrap')
    sys.meta_path.insert(0, DeviceImportGate())
    print('CATCAKE_H3_COMFY_START', flush=True)
else:
    wait_for_gpu()
runpy.run_path(str(main_script), run_name='__main__')
