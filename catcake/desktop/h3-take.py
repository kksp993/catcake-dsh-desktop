"""Private ComfyUI package for one approved CatCake Multishot run."""

import os
from pathlib import Path

import folder_paths
import torch

from . import h3_multishot_utils, h3_stream_master
from .h3_extend import H3ExtendTake
from .nodes import MiniMaxH3MotionContext


class PinnedMotionContext(MiniMaxH3MotionContext):
    # Multishot 2.7.2 expects the two-output API, not the newer masked latent.
    RETURN_TYPES = ('CONDITIONING', 'INT')
    RETURN_NAMES = ('conditioning', 'trim_frames')

    def apply(self, **inputs):
        inputs.update(hold='pinned', geiru_drop=False)
        conditioning, trim, _, _ = super().apply(**inputs)
        return conditioning, trim


class TimedStreamWriter(h3_stream_master.ShotStreamWriter):
    """Trim before H.264 encoding and omit the upstream prompt metadata."""

    def _stage(self, images):
        remaining = int(os.environ['CATCAKE_H3_SECONDS']) * 24 - sum(shot['frames'] for shot in self.shots)
        if remaining <= 0:
            raise ValueError('H3 produced an extra window')
        super()._stage(images[:remaining])

    def finalize(self, master_path, mode, waveform, sr, **metadata):
        samples = int(os.environ['CATCAKE_H3_SECONDS']) * sr
        if waveform.shape[-1] < samples:
            raise ValueError('H3 audio shorter than requested')
        print('CATCAKE_H3_ASSEMBLY', flush=True)
        return super().finalize(master_path, mode, waveform[..., :samples], sr)


def join_audio(parts, sr, ms=40):
    # Each upstream crossfade consumes 40 ms. Keep each boundary on its exact
    # frame instead; otherwise a minute-long take drifts by almost half a second.
    overlap = int(os.environ['CATCAKE_H3_OVERLAP'])
    window = int(os.environ['CATCAKE_H3_WINDOW'])
    previous_end = 0
    aligned = []
    for index, audio in enumerate(parts):
        end = round((window + index * (window - overlap)) * sr / 24)
        length = end - previous_end
        if abs(audio.shape[-1] - length) > sr // 4:
            raise ValueError('H3 audio and video window lengths disagree')
        audio = torch.nn.functional.pad(audio, (0, length - audio.shape[-1]))
        fade = min(length // 2, round(sr * min(ms, 10) / 1000))
        ramp = torch.linspace(0, 1, fade, dtype=audio.dtype, device=audio.device)
        if index:
            audio[..., :fade] *= ramp
        if index + 1 < len(parts):
            audio[..., -fade:] *= ramp.flip(0)
        aligned.append(audio)
        previous_end = end
    return torch.cat(aligned, dim=-1)


# These modules belong to the random per-job package, never the user's install.
h3_stream_master.ShotStreamWriter = TimedStreamWriter
h3_multishot_utils._xfade_audio = join_audio


class CatCakeH3Output:
    OUTPUT_NODE = True
    RETURN_TYPES = ()
    FUNCTION = 'publish'
    CATEGORY = 'CatCake'

    @classmethod
    def INPUT_TYPES(cls):
        return {'required': {'master': ('STRING', {'forceInput': True}), 'shots': ('INT', {'forceInput': True})}}

    def publish(self, master, shots):
        output = Path(folder_paths.get_output_directory()).resolve(strict=True)
        expected = output / 'video' / 'H3CHAIN_STREAM' / 'master_00001.mp4'
        if not master or Path(master).resolve(strict=True) != expected or shots != int(os.environ['CATCAKE_H3_WINDOWS']):
            raise ValueError('Missing streamed H3 master or unexpected window count')
        filename = 'catcake_h3_00001_.mp4'
        expected.rename(output / filename)
        return {'ui': {'videos': [{'type': 'output', 'filename': filename, 'subfolder': ''}]}}


NODE_CLASS_MAPPINGS = {
    'H3ExtendTake': H3ExtendTake,
    'H3MultishotMemorySampler': h3_multishot_utils.H3MultishotMemorySampler,
    'MiniMaxH3MotionContext': PinnedMotionContext,
    'CatCakeH3Output': CatCakeH3Output,
}
