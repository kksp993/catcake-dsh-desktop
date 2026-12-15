"""Check the installed ComfyUI registry, a real pin and streamed test frames without model inference."""

import json
import os
import sys
from pathlib import Path

assert '--cpu' in sys.argv and os.environ['CUDA_VISIBLE_DEVICES'] == '-1'
import main
import execution
import nodes
import torch
import folder_paths
from comfy_extras.nodes_minimax_h3 import _empty_av_latent

torch.set_num_threads(2)
loop, server, start_server = main.start_comfyui()  # never listen on a port
registry = nodes.NODE_CLASS_MAPPINGS
for workflow in json.load(sys.stdin):
    validation = loop.run_until_complete(execution.validate_prompt('catcake-test', workflow, None))
    assert validation[0] and not validation[3], validation
    if workflow['15']['class_type'] != 'CatCakeH3Output':
        continue
    count, window, total, summary = registry['H3ExtendTake']().plan(**workflow['6']['inputs'])
    assert total >= 24 * workflow['6']['inputs']['take_seconds']

latent, frames = _empty_av_latent(128, 128, 141)
conditioning, trim = registry['MiniMaxH3MotionContext']().apply(
    conditioning=[[torch.zeros(1, 1, 1), {}]], vae=None, latent=latent,
    context_length='22', audio_context_length=18, context_latent=latent)
assert trim == 22, trim
package = sys.modules[registry['CatCakeH3Output'].__module__]
output = Path(folder_paths.get_output_directory()) / 'video' / 'H3CHAIN_STREAM'
master = output / 'master_00001.mp4'
writer = package.TimedStreamWriter(str(output / 'fixture'), fps=24)
sample_rate = 32000
audio_parts = []
assert count == int(os.environ['CATCAKE_H3_WINDOWS'])
for index in range(count):
    length = window if index == 0 else window - trim
    writer.add(torch.full((length, 32, 32, 3), (index + 1) / count))
    audio_parts.append(torch.zeros((1, 2, round(length * sample_rate / 24))))
writer.finalize(str(master), 'luma+contrast', package.join_audio(audio_parts, sample_rate), sample_rate)
package.CatCakeH3Output().publish(str(master), count)
assert not torch.cuda.is_initialized()
print('CATCAKE_CPU_TAKE_OK')
