import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

const projectDirectory = fileURLToPath(new URL('../runtime/qwen4-agent-harness/', import.meta.url));
const acceptanceDirectory = path.join(homedir(), "qwen4-dsh-workspace", `acceptance-${Date.now()}`);
await mkdir(acceptanceDirectory, { recursive: true });
await writeFile(path.join(acceptanceDirectory, "orders.csv"), [
  "order_id,status,quantity,unit_price",
  "A001,paid,2,19.90",
  "A002,cancelled,10,99.00",
  "A003,paid,3,12.50",
  "A004,paid,1,0.10",
].join("\n"), "utf8");

const response = await fetch("http://127.0.0.1:18180/v1/chat/completions", {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify({
    model: "qwen4-local",
    messages: [{ role: "user", content: "Reply with LOCAL_READY only." }],
    reasoning_effort: "off", temperature: 0, max_tokens: 32,
  }),
  signal: AbortSignal.timeout(300000),
});
const responseBody = await response.text();
assert.equal(response.status, 200, responseBody);
const answer = JSON.parse(responseBody);
assert.match(answer.choices[0].message.content, /LOCAL_READY/);
console.log("PASS: live local model response");

const task = "Use your file tools to read orders.csv in the current workspace. "
  + "Exclude cancelled orders. Compute paid order count, total paid quantity, and revenue in integer cents. "
  + "Write summary.json with exactly the keys paid_orders, total_quantity, revenue_cents. "
  + "Create verify.mjs using node:assert/strict to read summary.json and assert your calculated values. "
  + "If your PowerShell tool is available, run node verify.mjs. Do not use subagents, web, external paths or package installation. "
  + "Report which tools actually ran and any blocked execution. Do not only describe files: create them.";
const child = spawn(process.execPath, [path.join(projectDirectory, "dsh-cli.mjs"), "--workspace", acceptanceDirectory, task], {
  stdio: "inherit", cwd: projectDirectory,
});
const exitCode = await new Promise((resolve, reject) => {
  child.once("error", reject);
  child.once("exit", resolve);
});
assert.equal(exitCode, 0, "DSH task must exit successfully");
const summary = JSON.parse(await readFile(path.join(acceptanceDirectory, "summary.json"), "utf8"));
assert.deepEqual(summary, { paid_orders: 3, total_quantity: 6, revenue_cents: 7740 });
const verifier = await readFile(path.join(acceptanceDirectory, "verify.mjs"), "utf8");
assert.ok(verifier.includes("assert"), "Agent must produce its verification script");
const logDirectory = path.join(projectDirectory, "logs", "dsh");
const logNames = (await readdir(logDirectory)).filter((name) => /^\d+\.jsonl$/.test(name)).sort();
const eventLogPath = path.join(logDirectory, logNames.at(-1));
const events = (await readFile(eventLogPath, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
assert.equal(events[0].cwd, acceptanceDirectory, "Event log must belong to this acceptance task");
const shellCalls = events.filter((event) => event.type === "tool_call" && event.tool === "pwsh");
assert.ok(shellCalls.length > 0, "Agent must actually call the shell");
const successfulShell = events.find((event) => event.type === "tool_result"
  && shellCalls.some((call) => call.callId === event.callId)
  && event.status === "completed" && !/\[exit code: [1-9]|AssertionError|SANDBOX_/.test(event.result));
assert.ok(successfulShell, "Shell verification must complete without nonzero exit or sandbox errors");
const evidence = {
  checkedAt: new Date().toISOString(),
  model: "qwen4-local",
  harness: "@deepseek-ai/dsh",
  inference: "passed",
  fileToolRoundTrip: "passed",
  calculation: "passed",
  workspace: acceptanceDirectory,
  shellExecution: "passed",
  eventLog: eventLogPath,
};
await writeFile(path.join(acceptanceDirectory, "deployment-verification.json"), JSON.stringify(evidence, null, 2));
console.log("PASS: DSH read/write tool loop and independently checked calculation");
console.log(`Evidence: ${acceptanceDirectory}`);
