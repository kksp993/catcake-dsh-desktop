"""Install the pinned Basalt runtime without downloading model weights."""

import argparse
import hashlib
import json
import shutil
import subprocess
import zipfile
from pathlib import Path

PROJECT_DIRECTORY = Path(__file__).resolve().parent
ARCHIVE_NAME = "basalt-v0.7.1-windows-x64.zip"
ARCHIVE_SHA256 = "bc39b60e2929ca274f693b7c7a76e988698a052a37c36f90765d9bac1aebe65c"


def install_runtime(cuda_directory):
    archive_path = PROJECT_DIRECTORY / ARCHIVE_NAME
    if not archive_path.exists():
        subprocess.run([
            "gh", "release", "download", "v0.7.1", "--repo", "jesdga95/basalt",
            "--pattern", ARCHIVE_NAME, "--dir", str(PROJECT_DIRECTORY),
        ], check=True)
    with archive_path.open("rb") as archive_file:
        actual_digest = hashlib.file_digest(archive_file, "sha256").hexdigest()
    if actual_digest != ARCHIVE_SHA256:
        raise RuntimeError("Basalt release SHA-256 mismatch; refusing extraction")

    runtime_directory = PROJECT_DIRECTORY / "runtime"
    runtime_directory.mkdir(exist_ok=True)
    with zipfile.ZipFile(archive_path) as archive:
        for member in archive.infolist():
            destination = (runtime_directory / member.filename).resolve()
            if not destination.is_relative_to(runtime_directory.resolve()):
                raise RuntimeError("Archive contains a path outside runtime")
        executables = [member.filename for member in archive.infolist() if member.filename.endswith("bin/basalt.exe")]
        if len(executables) != 1:
            raise RuntimeError("Archive must contain exactly one Basalt executable")
        engine_path = runtime_directory / executables[0]
        if not engine_path.exists():
            archive.extractall(runtime_directory)

    engine_directory = engine_path.parent.parent
    copied_libraries = []
    for library_name in ["cudart64_13.dll", "cublas64_13.dll", "cublasLt64_13.dll"]:
        source_path = cuda_directory / library_name
        if not source_path.is_file():
            raise FileNotFoundError(f"CUDA 13 runtime library missing: {source_path}")
        destination = engine_path.parent / library_name
        if not destination.exists():
            shutil.copy2(source_path, destination)
        with destination.open("rb") as library_file:
            library_digest = hashlib.file_digest(library_file, "sha256").hexdigest()
        copied_libraries.append({"name": library_name, "source": str(source_path), "sha256": library_digest})

    python_path = engine_directory / ".venv" / "Scripts" / "python.exe"
    if not python_path.exists():
        subprocess.run(["uv", "venv", "--python", "3.12", str(engine_directory / ".venv")], check=True)
    subprocess.run([
        "uv", "pip", "install", "--python", str(python_path),
        "-r", str(engine_directory / "requirements.txt"),
    ], check=True)
    subprocess.run([str(engine_path), "--list-flags"], check=True)
    manifest = {
        "release": "v0.7.1", "archive_sha256": actual_digest,
        "executable": str(engine_path.relative_to(PROJECT_DIRECTORY)),
        "python": str(python_path.relative_to(PROJECT_DIRECTORY)),
        "cuda_libraries": copied_libraries,
        "model_downloaded": False,
    }
    (PROJECT_DIRECTORY / "runtime-install.json").write_text(json.dumps(manifest, indent=2), encoding="utf-8")
    print("Runtime installed and flag listing verified. No model weights downloaded.")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--cuda-bin", type=Path, required=True, help="Trusted local CUDA 13 runtime directory; copied, never modified")
    install_runtime(parser.parse_args().cuda_bin.resolve())
