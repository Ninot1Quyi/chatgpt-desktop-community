import assert from "node:assert/strict";
import test from "node:test";
import { commandBatch, displayCommand, shellCommand } from "../renderer/src/lib/commandActivity.mjs";
import { translate } from "../renderer/src/lib/i18n.mjs";

const t = translate.bind(null, "zh-CN");
const command = (value, status = "inProgress") => ({ type: "commandExecution", command: value, status });

test("live shell batches follow the latest pending command, including out-of-order completion", () => {
  const items = [command("npm test"), command("rg -n useStore src")];
  const search = commandBatch(items, true, t);
  assert.equal(search.label, "正在执行 2 条命令");
  assert.equal(search.kind, "code-searching");
  items[1].status = "completed";
  const first = commandBatch(items, true, t);
  assert.equal(first.kind, "run-command");
  assert.equal(first.item.command, "npm test");
  items[0].status = "failed";
  const done = commandBatch(items, true, t);
  assert.equal(done.label, "已运行 2 条命令");
  assert.equal(done.failed, true);
  assert.equal(done.running, false);
  assert.equal(commandBatch([command("npm test")], false).label, "Ran npm test");
  assert.equal(commandBatch([{ ...command("npm test", "completed"), exitCode: 1 }], false).failed, true);
});

test("native actions override suggestions and PowerShell switches are not file names", () => {
  const ps = 'powershell.exe -NoProfile -Command "Get-Content -Encoding UTF8 -TotalCount 5 src/app.ts"';
  assert.equal(commandBatch([command(ps)], true, t).label, "正在读取 app.ts");
  const quoted = command("Get-Content -Raw -LiteralPath 'C:\\source code\\app index.js' -Encoding utf8");
  assert.equal(commandBatch([quoted], true).label, "Reading app index.js");
  assert.equal(commandBatch([command("Get-ChildItem -Filter *.ts -Path src")], true).label, "Listing files in src folder");
  assert.equal(displayCommand("/bin/bash -lc 'npm test'"), "npm test");
  assert.equal(commandBatch([{ ...command("rg test"), commandActions: [{ type: "read", path: "file.txt" }] }], true).kind, "read-files");
});

test("only recognized shell calls join a batch, preserving command output", () => {
  const tool = { type: "dynamicToolCall", tool: "Shell", arguments: { command: "npm test" }, status: "inProgress" };
  assert.equal(commandBatch([tool], true).label, "Running npm test");
  const acp = { ...tool, kind: "execute", tool: "Run in terminal", arguments: { CommandLine: "git status" }, result: { content: "clean" } };
  assert.equal(shellCommand(acp).command, "git status");
  assert.equal(shellCommand(acp).aggregatedOutput, "clean");
  assert.equal(shellCommand({ ...tool, namespace: "external" }), null);
  assert.equal(shellCommand({ ...tool, type: "mcpToolCall" }), null);
  assert.equal(commandBatch([tool, { ...tool, tool: "CreateIssue" }], true), null);
  assert.equal(commandBatch([], true), null);
});
