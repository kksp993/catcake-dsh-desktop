"""Download the pinned public model in resumable verified byte ranges."""

from concurrent.futures import ThreadPoolExecutor, as_completed
import argparse
import hashlib
from pathlib import Path
import time

import httpx

from download_model import MODEL_FILENAME, MODEL_REPOSITORY, MODEL_REVISION, MODEL_SHA256

MODEL_BYTES = 34384266513
CHUNK_BYTES = 64 * 1024 * 1024
MODEL_DIRECTORY = Path(__file__).resolve().parent / "models"
PARTS_DIRECTORY = MODEL_DIRECTORY / "parts"
MODEL_URL = f"https://huggingface.co/{MODEL_REPOSITORY}/resolve/{MODEL_REVISION}/{MODEL_FILENAME}"


def fetch_part(part_index):
    start = part_index * CHUNK_BYTES
    end = min(start + CHUNK_BYTES, MODEL_BYTES) - 1
    expected_bytes = end - start + 1
    destination = PARTS_DIRECTORY / f"{part_index:04d}.part"
    if destination.exists() and destination.stat().st_size == expected_bytes:
        return expected_bytes
    temporary = destination.with_suffix(".pending")
    for attempt in range(4):
        try:
            existing_bytes = temporary.stat().st_size if temporary.exists() else 0
            if existing_bytes == expected_bytes:
                temporary.replace(destination)
                return expected_bytes
            if existing_bytes > expected_bytes:
                raise RuntimeError("Unexpected partial chunk size")
            resume_start = start + existing_bytes
            with httpx.Client(follow_redirects=True, timeout=120) as client:
                with client.stream("GET", MODEL_URL, headers={"Range": f"bytes={resume_start}-{end}"}) as response:
                    response.raise_for_status()
                    if response.status_code != 206 or response.headers.get("content-range") != f"bytes {resume_start}-{end}/{MODEL_BYTES}":
                        raise RuntimeError("Unexpected model byte range")
                    with temporary.open("ab") as output:
                        for chunk in response.iter_bytes(1024 * 1024):
                            output.write(chunk)
            if temporary.stat().st_size != expected_bytes:
                raise RuntimeError("Incomplete model chunk")
            temporary.replace(destination)
            return expected_bytes
        except Exception:
            if attempt == 3:
                raise RuntimeError(f"Download failed for chunk {part_index}; completed parts preserved") from None
            time.sleep(2 ** attempt)


def download_parallel(workers):
    PARTS_DIRECTORY.mkdir(parents=True, exist_ok=True)
    destination = MODEL_DIRECTORY / MODEL_FILENAME
    if destination.exists():
        raise RuntimeError("Model already exists; refusing to replace it")
    part_count = (MODEL_BYTES + CHUNK_BYTES - 1) // CHUNK_BYTES
    completed_bytes = 0
    started = time.monotonic()
    with ThreadPoolExecutor(max_workers=workers) as executor:
        futures = [executor.submit(fetch_part, part_index) for part_index in range(part_count)]
        for completed in as_completed(futures):
            completed_bytes += completed.result()
            elapsed = max(1, time.monotonic() - started)
            print(f"Completed {completed_bytes / 1024**3:.2f}/32.02 GiB; average {completed_bytes / 1024**2 / elapsed:.1f} MiB/s", flush=True)
    combined = MODEL_DIRECTORY / (MODEL_FILENAME + ".assembling")
    digest = hashlib.sha256()
    with combined.open("wb") as output:
        for part_index in range(part_count):
            with (PARTS_DIRECTORY / f"{part_index:04d}.part").open("rb") as source:
                while chunk := source.read(8 * 1024 * 1024):
                    digest.update(chunk)
                    output.write(chunk)
    if digest.hexdigest() != MODEL_SHA256:
        raise RuntimeError("Full model checksum mismatch; model will not be activated")
    combined.rename(destination)
    for part_index in range(part_count):
        (PARTS_DIRECTORY / f"{part_index:04d}.part").unlink()
    print("MODEL VERIFIED AND READY", flush=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workers", type=int, default=16, choices=range(1, 65))
    download_parallel(parser.parse_args().workers)
