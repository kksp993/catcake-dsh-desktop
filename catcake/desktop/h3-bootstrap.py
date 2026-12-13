"""Warm only Python's standard library until the desktop grants the GPU."""

import os
import sys

if os.environ.get('CUDA_VISIBLE_DEVICES') != '-1' or 'torch' in sys.modules:
    raise SystemExit('H3 bootstrap requires an isolated CPU-only interpreter')

import asyncio
import json
import logging
import runpy
import ssl
from pathlib import Path

main_script = Path(sys.argv[1]).resolve(strict=True)
print('CATCAKE_H3_CPU_READY', flush=True)
if sys.stdin.buffer.readline(16) != b'GPU_READY\n':
    raise SystemExit('H3 GPU handoff cancelled')

os.environ['CUDA_VISIBLE_DEVICES'] = '0'
sys.argv = sys.argv[1:]
sys.path.insert(0, str(main_script.parent))
runpy.run_path(str(main_script), run_name='__main__')
