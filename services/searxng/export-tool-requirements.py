"""Export a deduplicated local Cursor and DSH installation inventory without secrets."""

import argparse
from collections import defaultdict
from datetime import datetime
from importlib.metadata import distributions, version
import json
import os
from pathlib import Path
import re
from shutil import which
import tomllib
from urllib.parse import unquote, urlsplit


def read_json(path: Path):
    if not path.is_file():
        return None
    text = path.read_text(encoding="utf-8-sig")
    try:
        return json.loads(text)
    except json.JSONDecodeError:
        # Preserve strings while removing JSONC comments and trailing commas.
        tokens = re.compile(r'"(?:\\.|[^"\\])*"|//[^\r\n]*|/\*[\s\S]*?\*/')
        without_comments = tokens.sub(lambda match: match[0] if match[0].startswith('"') else "", text)
        trailing_commas = re.compile(r'"(?:\\.|[^"\\])*"|,(?=\s*[}\]])')
        return json.loads(trailing_commas.sub(lambda match: "" if match[0] == "," else match[0], without_comments))


def get_local_path(uri: str) -> Path | None:
    parsed = urlsplit(uri)
    if parsed.scheme != "file" or parsed.netloc not in ("", "localhost"):
        return None
    path = Path(unquote(parsed.path).lstrip("/"))
    return path if path.is_absolute() else None


def find_workspace_folders(storage: Path, current_workspace: Path):
    folders = {current_workspace}
    for registration in storage.glob("*/workspace.json"):
        try:
            metadata = read_json(registration) or {}
            if metadata.get("folder"):
                folder = get_local_path(metadata["folder"])
                if folder is not None and folder.is_dir():
                    folders.add(folder)
            elif metadata.get("workspace"):
                settings_path = get_local_path(metadata["workspace"])
                if settings_path is None:
                    continue
                workspace_settings = read_json(settings_path) or {}
                for folder_settings in workspace_settings.get("folders", []):
                    if folder_settings.get("path"):
                        folder = (settings_path.parent / folder_settings["path"]).resolve()
                    else:
                        folder = get_local_path(folder_settings.get("uri", ""))
                    if folder is not None and folder.is_dir():
                        folders.add(folder)
        except (OSError, ValueError, TypeError):
            continue
    return sorted(folders)


def collect_inventory(workspace: Path, custom_dsh: Path) -> str:
    home = Path.home()
    cursor_root = home / ".cursor"
    desktop_settings = Path(os.environ["APPDATA"]) / "Cursor" / "User"
    desktop_runtime = Path(os.environ["LOCALAPPDATA"]) / "Programs" / "cursor" / "_" / "resources" / "app"
    npm_modules = Path(os.environ["APPDATA"]) / "npm" / "node_modules"
    search_root = Path(__file__).resolve().parent
    default_dsh = home / ".dsh"
    custom_home = custom_dsh / "dsh-home"
    records = defaultdict(set)
    inventory_notes = []

    def add(kind: str, name: str, installed_version: str, scope: str, path: Path) -> None:
        records[(kind, name, installed_version)].add(f"{scope} | {path}")

    def add_package(path: Path, scope: str, kind: str = "npm") -> None:
        package = read_json(path)
        if package and package.get("name") and package.get("version"):
            add(kind, package["name"], package["version"], scope, path)

    def add_mcp_servers(path: Path, scope: str) -> None:
        try:
            config = read_json(path) or {}
            for name in config.get("mcpServers", {}):
                if name not in ("ask-search", "academic-search"):
                    add("MCP declaration", name, "", scope, path)
        except (OSError, ValueError):
            inventory_notes.append(f"Unreadable MCP declaration: {path}")

    def add_skills(folder: Path, scope: str, kind: str = "Skill") -> None:
        for skill in sorted(folder.glob("*/SKILL.md")):
            frontmatter = skill.read_text(encoding="utf-8-sig", errors="replace").split("---", 2)
            version_match = re.search(r"(?m)^version:\s*([^\r\n]+)", frontmatter[1]) if len(frontmatter) >= 3 else None
            skill_version = version_match[1].strip().strip('"\'') if version_match else ""
            add(kind, skill.parent.name, skill_version, scope, skill)

    cursor_package = read_json(desktop_runtime / "package.json") or {}
    add("Application", "Cursor", cursor_package.get("version", "unknown"), "Windows IDE", desktop_runtime)
    extension_registry = cursor_root / "extensions" / "extensions.json"
    for registration in [extension_registry, *desktop_settings.glob("profiles/*/extensions.json")]:
        for extension in read_json(registration) or []:
            source = extension.get("metadata", {}).get("source", "unknown")
            installation = cursor_root / "extensions" / extension.get("relativeLocation", "")
            add("Cursor extension", extension["identifier"]["id"], extension["version"], f"Cursor ({source})", installation)

    for bundle in sorted((desktop_runtime / "extensions").glob("*/package.json")):
        metadata = read_json(bundle) or {}
        if metadata.get("name") and metadata.get("publisher"):
            identity = f"{metadata['publisher']}.{metadata['name']}"
            add("Cursor bundled extension", identity, metadata.get("version", ""), "Bundled with Cursor", bundle.parent)

    for location, kind in (("local", "Cursor plugin"), ("cache", "Cursor plugin cache")):
        for manifest in sorted((cursor_root / "plugins" / location).glob("**/.cursor-plugin/plugin.json")):
            metadata = read_json(manifest) or {}
            plugin_directory = manifest.parent.parent
            add(kind, metadata.get("name", plugin_directory.name), metadata.get("version", ""), "Cursor", plugin_directory)
            mcp_declaration = metadata.get("mcpServers")
            if location == "local" and isinstance(mcp_declaration, str):
                add_mcp_servers((plugin_directory / mcp_declaration).resolve(), f"Cursor plugin:{metadata['name']}")

    add_mcp_servers(cursor_root / "mcp.json", "Cursor global")
    folders = find_workspace_folders(desktop_settings / "workspaceStorage", workspace)
    for workspace_folder in folders:
        add_mcp_servers(workspace_folder / ".cursor" / "mcp.json", "Cursor workspace")
        add_skills(workspace_folder / ".cursor" / "skills", "Cursor workspace")
    add_skills(cursor_root / "skills", "Cursor global")
    add_skills(cursor_root / "skills-cursor", "Bundled with Cursor", "Cursor bundled skill")
    add_skills(custom_dsh / "work-skills", "Qwen4 DSH work profile")
    add_skills(default_dsh / "skills", "DSH global")
    add_skills(custom_home / "skills", "Qwen4 DSH global")

    for name in ("@deepseek-ai/dsh", "@jackwener/opencli", "mcporter", "pnpm", "wx-search-cli"):
        add_package(npm_modules / name / "package.json", "Windows global npm")
    uv_tools = Path(os.environ.get("UV_TOOL_DIR") or Path(os.environ["APPDATA"]) / "uv" / "tools")
    for tool_name in ("bilibili-cli", "rdt-cli", "xiaohongshu-cli", "pyzhihu-cli", "twitter-cli", "omnireach"):
        tool_directory = uv_tools / tool_name
        receipt_path = tool_directory / "uv-receipt.toml"
        if not receipt_path.is_file():
            continue
        installed = next((distribution for distribution in distributions(path=[str(tool_directory / "Lib" / "site-packages")])
                          if distribution.name.lower() == tool_name), None)
        if installed is None:
            continue
        receipt = tomllib.loads(receipt_path.read_text(encoding="utf-8"))
        add("Search CLI (uv)", tool_name, installed.version, "Installed tool receipt", receipt_path)
        for entrypoint in receipt.get("tool", {}).get("entrypoints", []):
            executable = Path(entrypoint.get("install-path", ""))
            if executable.is_absolute() and executable.is_file():
                add("Search CLI (uv)", tool_name, installed.version, "Command", executable)
    for command, known_version in (("tanso", "2.0.2"), ("gh", "2.96.0"), ("yt-dlp", "2026.08.19")):
        executable = which(f"{command}.exe")
        if executable is not None:
            add("Search CLI (Windows)", command, known_version, "Last verified version", Path(executable).resolve())
    for name in (read_json(custom_dsh / "package.json") or {}).get("dependencies", {}):
        scope = "Qwen4 DSH + Cursor isolated-playwright" if name == "@playwright/mcp" else "Qwen4 DSH project"
        add_package(custom_dsh / "node_modules" / name / "package.json", scope)
    for dsh_home in (default_dsh, custom_home):
        for profile_manifest in sorted(dsh_home.glob("profiles/*/package.json")):
            profile_settings = read_json(profile_manifest) or {}
            scope = f"DSH profile:{profile_manifest.parent.name}"
            for dependency in profile_settings.get("dependencies", {}):
                add_package(profile_manifest.parent / "node_modules" / dependency / "package.json", scope)
            for bundle in profile_settings.get("dsh", {}).get("profile", {}).get("bundles", []):
                install_root = npm_modules if dsh_home == default_dsh else custom_dsh / "node_modules"
                add_package(install_root / "@deepseek-ai" / "dsh" / "node_modules" / bundle / "package.json", scope, "DSH bundled profile component")
                add_package(install_root / bundle / "package.json", scope, "DSH bundled profile component")

    for shared_name, identifier, entry_point in (
        ("ask-search", "901c1ec1f80704a0b0556c9281826d8b047ac581", search_root / "ask-search" / "mcp" / "server.py"),
        ("academic-search", "local-1.0", search_root / "academic-search.py"),
    ):
        add("Shared MCP", shared_name, identifier, "Runtime", entry_point)
        add("Shared MCP", shared_name, identifier, "Cursor global config", cursor_root / "mcp.json")
        add("Shared MCP", shared_name, identifier, "DSH global config", default_dsh / "cordis.patch.yml")
        add("Shared MCP", shared_name, identifier, "Qwen4 DSH config", custom_home / "cordis.patch.yml")
    add("Search backend", "SearXNG", "41017942909eb759cf3f0ed820d7b8001582ef0a", "Localhost only: 18754", search_root / "start-searxng.py")
    add("Search backend", "SearXNG", "41017942909eb759cf3f0ed820d7b8001582ef0a", "Windows compatibility patch", search_root / "searxng-runtime" / "searxng-searxng-4101794" / "searx" / "valkeydb.py")
    add_mcp_servers(home / ".mcporter" / "mcporter.json", "mcporter (Exa MCP backend used by both DSH profiles)")
    add("Package compatibility patch", "dsh-web-search-pro", "0.2.4", "DSH Web and CatCake headless", default_dsh / "profiles" / "web" / "patches" / "dsh-web-search-pro@0.2.4.patch")
    desktop_root = custom_dsh.parent / "catcake-dsh-desktop"
    add_package(desktop_root / "desktop" / "package.json", "CatCake Desktop", "Application")
    add("Local launcher", "CatCake DSH", "", "Starts CatCake and reuses or starts SearXNG", desktop_root / "Start-CatCake-DSH.cmd")
    add("Local verification", "CatCake search and MCP verification evidence", "", "Per-run JSON; no secrets or browser screenshots", Path(os.environ["APPDATA"]) / "CatCakeDSH" / "dsh" / "verification-evidence")
    for name in ("mcp", "httpx", "waitress"):
        add("Python runtime dependency", name, version(name), "Shared search environment", search_root / ".venv")
    add("Local DSH plugin", "work-environment", "", "Qwen4 DSH", custom_dsh / "work-environment.mjs")
    add("Local DSH plugin", "parallel-web-search", "", "Qwen4 DSH work", custom_dsh / "dsh-work.patch.yml")
    for connector in ("browser", "media", "documents"):
        add("MCP declaration", connector, "", "CatCake work profile; tools/list verified", custom_dsh / "dsh-work.patch.yml")
    bilibili_environment = search_root / ".bilibili-venv"
    add("Runtime environment", "Bilibili skill Python dependencies", "", "Cursor skill; packages installed, no account attached", bilibili_environment)
    bilibili_dependencies = {"bilibili-api-python", "httpx", "qrcode", "pillow"}
    for distribution in distributions(path=[str(bilibili_environment / "Lib" / "site-packages")]):
        if distribution.name.lower() in bilibili_dependencies:
            add("Python runtime dependency", distribution.name.lower(), distribution.version, "Bilibili skill", bilibili_environment)
    add("Python runtime dependency", "waitress", "3.0.2", "SearXNG WSGI runtime", search_root / ".searxng-venv")

    rows = [
        "# Cursor + DeepSeek Harness requirements / inventory (Windows)",
        f"# Snapshot: {datetime.now().astimezone().isoformat(timespec='seconds')}",
        "# Human-readable manifest, not a pip requirements file. One entry per component and version.",
        f"# Scope: Cursor user and {len(folders)} known local workspace folders; Windows DSH and Qwen4 project DSH.",
        "# Includes direct installs, MCP declarations, skills and bundled extensions; not all transitive libraries.",
        "# Caches and external providers are explicitly separated from verified availability. No credentials copied.",
    ]
    previous_kind = None
    for (kind, name, installed_version), locations in sorted(records.items(), key=lambda item: tuple(str(part).lower() for part in item[0])):
        if previous_kind != kind:
            rows.extend(("", f"[{kind}]"))
            previous_kind = kind
        rows.append(f"{name}{'@' + installed_version if installed_version else ''}")
        rows.extend(f"  {location}" for location in sorted(locations))
    rows.extend((
        "", "[Verification and optional providers]",
        "Cursor: ask-search and academic-search connected in the IDE and both returned live data.",
        "DSH Web and CatCake: ctx.web search and fetch both pinned to web-search-pro; live search and public page fetch succeeded.",
        "CatCake: 5 configured MCP servers passed representative tool calls (search, DOI lookup, local document, public media metadata and isolated browser page). DSH fetched the MiniMax H3 documentation over HTTP.",
        "CatCake settings: 44 built-in Web Search Pro sources have individual verification plans. Each batch saves the result, missing authorization or unavailable state separately; only approved public sample links auto-open.",
        "arXiv, Crossref and OpenAlex: live sample calls succeeded; Semantic Scholar: anonymous HTTP 429, optional SEMANTIC_SCHOLAR_API_KEY.",
        "SearXNG: Bing and Bilibili returned results; Google / DuckDuckGo CAPTCHA, Brave rate-limited on test. No bypass is assumed.",
        "Exa anonymous MCP search returned results. Jina and other API-key sources were not activated with paid keys; DeepSeek search/fetch remain off.",
        "OpenCLI 2.1.0 read-only search contracts detected. The final live diagnostics did not find an active paired bridge; social platform authorizations were not inferred from an installed adapter.",
        "GitHub code search returned live results through the DSH github-code route using the existing gh authorization. No separate token was copied or saved.",
        "Bilibili public video search and media metadata worked. Account-only tools remain behind the existing encrypted vault; no private pages or logged-in content were captured.",
        "Context7 is an existing OAuth declaration; Datadog and Notion marketplace cache entries do not prove activation.",
        "Selected search MCP: ask-search. Kindly, one-search-mcp and agent-search are alternatives and were not installed.",
        "The DSH native search plugins are DSH-only; Cursor uses the shared MCP servers, not the DSH native advance_fetch tool.",
        "", "[Restart commands (PowerShell)]",
        f"& '{desktop_root / 'Start-CatCake-DSH.cmd'}'",
        f"& '{search_root / '.searxng-venv' / 'Scripts' / 'python.exe'}' -X utf8 -u '{search_root / 'start-searxng.py'}'",
        f"& '{npm_modules.parent / 'dsh.cmd'}' web",
        f"& '{custom_dsh / 'dsh.cmd'}'",
        "", *inventory_notes,
    ))
    return "\n".join(rows) + "\n"


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--workspace", type=Path, required=True)
    parser.add_argument("--custom-dsh", type=Path, required=True)
    parser.add_argument("--output", type=Path, required=True)
    parser.add_argument("--refresh", action="store_true", help="Replace an existing inventory snapshot.")
    arguments = parser.parse_args()
    destination = arguments.output.resolve()
    inventory = collect_inventory(arguments.workspace.resolve(), arguments.custom_dsh.resolve())
    with destination.open("w" if arguments.refresh else "x", encoding="utf-8") as output_file:
        output_file.write(inventory)
    print(f"Wrote {len(inventory.splitlines())} lines to {destination}")


if __name__ == "__main__":
    main()
