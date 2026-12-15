"""Validate engine options and client agreement without running inference."""

import ast
import json
import subprocess
import sys
from pathlib import Path

PROJECT_DIRECTORY = Path(__file__).resolve().parent
HARNESS_DIRECTORY = PROJECT_DIRECTORY.parents[1] / "qwen4-agent-harness"


def check_installation():
    installation = json.loads((PROJECT_DIRECTORY / "runtime-install.json").read_text(encoding="utf-8"))
    engine_path = PROJECT_DIRECTORY / installation["executable"]
    sys.path.insert(0, str(engine_path.parent.parent))
    from serve.config import build_parser, engine_flags_of, load_config_file, model_settings

    parser = build_parser()
    config_path = PROJECT_DIRECTORY / "basalt-config.json"
    parsed_config = load_config_file(str(config_path), parser)
    model_settings(parser, ["--config", str(config_path)])
    native_flags = engine_flags_of(str(engine_path))
    if not native_flags:
        raise RuntimeError("Could not inspect installed engine flags")
    for entry in parsed_config.models:
        configured_flags = {word for word in entry.own_words + entry.shared_words if word.startswith("--")}
        unknown_flags = configured_flags - native_flags
        if unknown_flags:
            raise RuntimeError(f"Unsupported engine options: {sorted(unknown_flags)}")

    engine_config = json.loads(config_path.read_text(encoding="utf-8"))
    client_config = json.loads((HARNESS_DIRECTORY / "pi-config" / "models.json").read_text(encoding="utf-8"))
    provider = client_config["providers"]["qwen4-local"]
    model = provider["models"][0]
    engine_model = engine_config["models"][0]
    if model["contextWindow"] != engine_model["max-context"] or model["id"] != engine_model["alias"]:
        raise RuntimeError("Client context or model ID disagrees with engine configuration")
    expected_endpoint = f"http://127.0.0.1:{engine_config['server']['port']}/v1"
    if provider["baseUrl"] != expected_endpoint:
        raise RuntimeError("Client endpoint disagrees with loopback engine endpoint")
    for source_path in PROJECT_DIRECTORY.glob("*.py"):
        ast.parse(source_path.read_text(encoding="utf-8"), filename=str(source_path))
    subprocess.run([str(engine_path), "--version"], check=True)
    print("PASS: installed engine flags, server schema, Python syntax, client model/context/endpoint agreement")
    print(f"Model file present: {Path(parsed_config.models[0].path).is_file()}")
    print("Inference, quality, speed, streaming and tool execution have NOT been tested by this check.")


if __name__ == "__main__":
    check_installation()
