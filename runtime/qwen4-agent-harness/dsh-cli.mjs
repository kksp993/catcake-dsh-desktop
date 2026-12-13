import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { createInterface as createPrompt } from "node:readline/promises";
import { mkdir, appendFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const projectDirectory = path.dirname(fileURLToPath(import.meta.url));
const argumentsList = process.argv.slice(2);
const defaultWorkspace = path.join(homedir(), "qwen4-dsh-workspace");
let workspaceDirectory = defaultWorkspace;
let sessionIdentifier;
let permissionMode = "workspace-write";
let basicMode = false;
let contextWindow;
const taskWords = [];
for (let argumentIndex = 0; argumentIndex < argumentsList.length; argumentIndex += 1) {
  const argument = argumentsList[argumentIndex];
  if (["--workspace", "--session"].includes(argument)) {
    const value = argumentsList[++argumentIndex];
    if (!value) throw new Error(`Missing value for ${argument}`);
    if (argument === "--workspace") workspaceDirectory = path.resolve(value);
    else sessionIdentifier = value;
  } else if (argument === "--read-only") {
    permissionMode = "read-only";
  } else if (argument === "--basic") {
    basicMode = true;
  } else if (argument === "--help") {
    console.log('Usage: dsh.cmd [--workspace PATH] [--session ID] [--read-only] [--basic] ["task"]');
    console.log("No task: interactive prompt over official DSH headless sessions.");
    console.log("Default: web research, isolated browser, documents, Office and local media tools. --basic skips these extensions.");
    console.log("Commands: /new, /session, /exit. Escalation requests are denied, not auto-approved.");
    process.exit(0);
  } else {
    taskWords.push(argument);
  }
}

if (workspaceDirectory === defaultWorkspace) await mkdir(workspaceDirectory, { recursive: true });
if (!existsSync(workspaceDirectory)) throw new Error(`Workspace does not exist: ${workspaceDirectory}`);
const logDirectory = path.join(projectDirectory, "logs", "dsh");
await mkdir(logDirectory, { recursive: true });

async function runTask(task) {
  const commandArguments = [
    path.join(projectDirectory, "node_modules", "@deepseek-ai", "dsh", "lib", "bin.js"),
    "headless", "--patch", path.join(projectDirectory, "dsh-qwen4.patch.yml"),
  ];
  if (!basicMode) {
    commandArguments.push("--patch", path.join(projectDirectory, "dsh-work.patch.yml"));
    if (permissionMode === "read-only") {
      commandArguments.push("--patch", path.join(projectDirectory, "dsh-readonly.patch.yml"));
    }
  }
  commandArguments.push("--permission-mode", permissionMode, "--approval-policy", "never", "--json");
  if (sessionIdentifier) commandArguments.push("--session-id", sessionIdentifier);
  commandArguments.push("-");
  const child = spawn(process.execPath, commandArguments, {
    cwd: workspaceDirectory,
    env: {
      ...process.env,
      DSH_HOME: path.join(projectDirectory, "dsh-home"),
      QWEN4_LOCAL_API_KEY: "local-only",
      DSH_CONTEXT_WINDOW: String(contextWindow),
      DSH_PROJECT_ROOT: projectDirectory,
      DSH_WORK_PYTHON: path.join(projectDirectory, ".venv-work", "Scripts", "python.exe"),
    },
    stdio: ["pipe", "pipe", "inherit"],
  });
  const childExit = new Promise((resolve, reject) => {
    child.once("error", reject);
    child.once("close", (code) => resolve(code));
  });
  child.stdin.on("error", () => {});
  child.stdin.end(task);
  const logPath = path.join(logDirectory, `${Date.now()}.jsonl`);
  let finalEvent;
  for await (const line of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    await appendFile(logPath, `${line}\n`, "utf8");
    let event;
    try { event = JSON.parse(line); } catch { console.log(line); continue; }
    if (event.type === "session") {
      sessionIdentifier = event.sessionId;
      console.log(`Session: ${sessionIdentifier}`);
    } else if (event.type === "tool_call") {
      console.log(`[tool] ${event.tool ?? "running"}`);
    } else if (event.type === "tool_result") {
      console.log(`[tool result] ${event.status ?? "returned"}`);
    } else if (event.type === "status" && event.phase === "step_start") {
      console.log(`[thinking / tools] step ${event.step}`);
    } else if (event.type === "final") {
      finalEvent = event;
      console.log(event.text ?? "");
    } else if (event.type === "error") {
      console.error(event);
    }
  }
  const exitCode = await childExit;
  console.log(`Log: ${logPath}`);
  if (exitCode !== 0 || finalEvent?.reason?.kind !== "completed") {
    console.error("Task did not complete successfully. Review the log; do not treat partial output as success.");
    return false;
  }
  return true;
}

try {
  const response = await fetch("http://127.0.0.1:18180/v1/models", { signal: AbortSignal.timeout(5000) });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  const inventory = await response.json();
  const reportedContext = Number(inventory.data?.find((model) => model.id === "qwen4-local")?.meta?.n_ctx);
  const serverContext = Number.isSafeInteger(reportedContext) && reportedContext > 0 ? reportedContext : 131072;
  const requestedContext = Math.round(Number(process.env.DSH_CONTEXT_WINDOW)) || serverContext;
  contextWindow = Math.min(262144, serverContext, Math.max(16384, requestedContext));
} catch {
  console.error("Qwen4 server is not ready. Run Start-Engine.ps1 first and wait for model loading.");
  process.exit(1);
}

console.log(`DSH + local Qwen4 | ${contextWindow} tokens | ${permissionMode} | ${workspaceDirectory}`);
console.log("No cloud model fallback. No delegation tools enabled. File access is governed by DSH's experimental sandbox.");
console.log(basicMode ? "Basic profile: work extensions disabled." : "Work profile: public search, local documents, media tools and curated skills enabled. Search queries leave this computer.");
if (!basicMode) console.log(permissionMode === "read-only" ? "Read-only mode: browser and media MCP disabled." : "Browser: isolated Edge session; not your personal login. MCP plugins are not shell-sandboxed.");
if (taskWords.length) {
  process.exitCode = (await runTask(taskWords.join(" "))) ? 0 : 1;
} else {
  const prompt = createPrompt({ input: process.stdin, output: process.stdout });
  try {
    while (true) {
      const task = (await prompt.question("\nYou> ")).trim();
      if (task === "/exit") break;
      if (task === "/new") { sessionIdentifier = undefined; continue; }
      if (task === "/session") { console.log(sessionIdentifier ?? "No session yet"); continue; }
      if (task) await runTask(task);
    }
  } finally {
    prompt.close();
  }
}
