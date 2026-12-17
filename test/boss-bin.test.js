import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const bin = path.join(root, "bin", "ask-chatgpt.js");

function run(args, { input = "", runsDir } = {}) {
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: root,
    input,
    encoding: "utf8",
    env: { ...process.env, RUNS_DIR: runsDir },
  });
}

test("ask-chatgpt --mock ask reads the prompt from stdin", () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-bin-"));
  const r = run(["--mock", "ask"], { input: "Say hi", runsDir });
  assert.equal(r.status, 0, r.stderr);
  assert.ok(r.stdout.trim().length > 0);
  assert.match(r.stderr, /ChatGPT · \d+ in \/ \d+ out tokens · \$\d+\.\d\d this call · \$\d+\.\d\d of \$\d+\.\d\d this job/);
});

test("ask-chatgpt --mock status works", () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-bin-"));
  const r = run(["--mock", "status"], { runsDir });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /Job: /);
});

test("--mock keeps its spend apart from the real ledger", () => {
  const runsDir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-bin-"));
  assert.equal(run(["--mock", "ask", "hi"], { runsDir }).status, 0);
  assert.ok(fs.existsSync(path.join(runsDir, "boss-job-mock.json")));
  assert.ok(!fs.existsSync(path.join(runsDir, "boss-job.json")));
  const real = run(["status"], { runsDir });
  assert.equal(real.status, 0, real.stderr);
  assert.match(real.stdout, /0 calls · \$0\.00/);
});
