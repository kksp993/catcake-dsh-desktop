"""Resume the pinned Compact weight download using verified HTTP byte ranges."""

from concurrent.futures import ThreadPoolExecutor
import hashlib
from pathlib import Path
import threading
import time

import requests


MODEL_NAME = "Qwen4-35B-A3B-Compact.strata"
MODEL_BYTES = 11_489_329_152
MODEL_SHA256 = "57bd0ebba1813cbbc0677803fe63ea35a09bb6131273da765a8a2dde979a4829"
MODEL_URL = ("https://huggingface.co/strata-engine/Qwen4-35B-A3B-Strata/"
             "resolve/be0314cb8e869650794a139c336a62af475ec561/" + MODEL_NAME)
PART_BYTES = 32 * 1024 * 1024
PART_COUNT = (MODEL_BYTES + PART_BYTES - 1) // PART_BYTES
MODEL_FOLDER = Path(__file__).resolve().parent / "models"
PART_FOLDER = MODEL_FOLDER / "compact-be0314cb-parts"
STOP = threading.Event()


def download_part(part_index):
    first_byte = part_index * PART_BYTES
    last_byte = min(first_byte + PART_BYTES, MODEL_BYTES) - 1
    expected_size = last_byte - first_byte + 1
    destination = PART_FOLDER / f"{part_index:04d}.part"
    if destination.exists():
        if destination.stat().st_size != expected_size:
            raise RuntimeError(f"Invalid completed part {part_index}")
        return expected_size

    pending = destination.with_suffix(".pending")
    last_failure = None
    for attempt_number in range(5):
        if STOP.is_set():
            raise RuntimeError("Download stopped")
        try:
            current_size = pending.stat().st_size if pending.exists() else 0
            if current_size > expected_size:
                raise RuntimeError("Partial file exceeds its expected size")
            if current_size < expected_size:
                start_byte = first_byte + current_size
                expected_range = f"bytes {start_byte}-{last_byte}/{MODEL_BYTES}"
                with requests.get(MODEL_URL, headers={"Range": f"bytes={start_byte}-{last_byte}",
                                                     "Accept-Encoding": "identity"},
                                  stream=True, timeout=(20, 45)) as response:
                    if response.status_code != 206 or response.headers.get("Content-Range") != expected_range:
                        raise RuntimeError(f"Unexpected HTTP range response ({response.status_code})")
                    with pending.open("ab") as output:
                        for block in response.iter_content(chunk_size=1024 * 1024):
                            if STOP.is_set():
                                raise RuntimeError("Download stopped")
                            if output.tell() + len(block) > expected_size:
                                raise RuntimeError("HTTP response exceeded the requested byte range")
                            output.write(block)
            if pending.stat().st_size != expected_size:
                raise RuntimeError("Incomplete HTTP response")
            pending.rename(destination)
            return expected_size
        except (requests.RequestException, OSError, RuntimeError) as error:
            last_failure = type(error).__name__ if isinstance(error, requests.RequestException) else str(error)
            if attempt_number < 4:
                STOP.wait(2 ** attempt_number)
    raise RuntimeError(f"Part {part_index} failed: {last_failure}. Downloaded bytes retained.")


def download_model():
    model_path = MODEL_FOLDER / MODEL_NAME
    if model_path.exists():
        with model_path.open("rb") as model_file:
            if hashlib.file_digest(model_file, "sha256").hexdigest() != MODEL_SHA256:
                raise RuntimeError("Existing model failed checksum; not overwriting it")
        print("COMPACT_MODEL_VERIFIED", flush=True)
        return

    PART_FOLDER.mkdir(exist_ok=True)
    downloaded_bytes = 0
    started_at = time.monotonic()
    print(f"Downloading {MODEL_BYTES / 1e9:.2f} GB in {PART_COUNT} resumable ranges.", flush=True)
    with ThreadPoolExecutor(max_workers=16) as pool:
        try:
            # Use completion order so one slow part does not block progress reporting.
            from concurrent.futures import as_completed
            operations = [pool.submit(download_part, part_index) for part_index in range(PART_COUNT)]
            for completed_count, operation in enumerate(as_completed(operations), start=1):
                downloaded_bytes += operation.result()
                if completed_count == 1 or completed_count % 8 == 0 or completed_count == PART_COUNT:
                    elapsed = max(1, time.monotonic() - started_at)
                    print(f"{downloaded_bytes / 1e9:.2f}/{MODEL_BYTES / 1e9:.2f} GB ready "
                          f"({downloaded_bytes / elapsed / 1e6:.1f} MB/s including reused parts)", flush=True)
        except BaseException:
            STOP.set()
            raise

    temporary_model = PART_FOLDER / "verified-model.assembling"
    digest = hashlib.sha256()
    with temporary_model.open("wb") as output:
        for part_index in range(PART_COUNT):
            with (PART_FOLDER / f"{part_index:04d}.part").open("rb") as source:
                while block := source.read(4 * 1024 * 1024):
                    digest.update(block)
                    output.write(block)
    if digest.hexdigest() != MODEL_SHA256 or temporary_model.stat().st_size != MODEL_BYTES:
        raise RuntimeError("Assembled file did not match the pinned SHA-256; it will not be used")
    temporary_model.rename(model_path)
    for part_index in range(PART_COUNT):
        (PART_FOLDER / f"{part_index:04d}.part").unlink()
    print("COMPACT_MODEL_VERIFIED", flush=True)


if __name__ == "__main__":
    download_model()
