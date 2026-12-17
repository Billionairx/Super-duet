import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createClaudeEngine } from "../src/studio/engines/claude.js";
import { createCodexEngine } from "../src/studio/engines/codex.js";
import { createFakeEngines } from "../src/studio/engines/fake.js";

const CLAUDE_ARGS = [
  "-p",
  "--output-format",
  "stream-json",
  "--verbose",
  "--permission-mode",
  "acceptEdits",
  "--allowedTools",
  "Read Edit Write Glob Grep Bash(npm:*) Bash(npx:*) Bash(node:*) Bash(git status:*) Bash(git diff:*) Bash(git log:*)",
];

// A stand-in for runProcess: records each call, replays canned stdout lines, then resolves.
function fakeRun({ lines = [], code = 0, stderr = "", killed = false, before } = {}) {
  const calls = [];
  const run = async (opts) => {
    calls.push(opts);
    if (before) await before(opts);
    for (const line of lines) opts.onLine?.(line);
    return { code, stdout: lines.join("\n"), stderr, killed };
  };
  return { run, calls };
}

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), "studio-engines-"));

// ---- Claude ----

test("claude: exact args, prompt only on stdin", async () => {
  const { run, calls } = fakeRun({ lines: ['{"type":"result","result":"ok","is_error":false}'] });
  const prompt = 'a "b" $c';
  await createClaudeEngine({ bin: "claude", run }).run({ prompt, cwd: "/w" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].cmd, "claude");
  assert.equal(calls[0].cwd, "/w");
  assert.deepEqual(calls[0].args, CLAUDE_ARGS);
  assert.equal(calls[0].input, prompt);
  assert.ok(calls[0].args.every((a) => !a.includes(prompt)));
  assert.ok(!calls[0].shell);
});

test("claude: a session id adds --resume at the end", async () => {
  const { run, calls } = fakeRun({ lines: ['{"type":"result","result":"ok","is_error":false}'] });
  await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w", sessionId: "S1" });
  assert.deepEqual(calls[0].args, [...CLAUDE_ARGS, "--resume", "S1"]);
});

test("claude: stream-json gives text, session id and activity", async () => {
  const lines = [
    '{"type":"system","subtype":"init","session_id":"S1"}',
    JSON.stringify({
      type: "assistant",
      message: { content: [{ type: "tool_use", name: "Write", input: { file_path: "index.html" } }] },
      session_id: "S1",
    }),
    "not json at all",
    '{"type":"result","result":"Done\\nSUMMARY: ok","is_error":false,"session_id":"S1"}',
  ];
  const { run } = fakeRun({ lines });
  const activity = [];
  const r = await createClaudeEngine({ bin: "claude", run }).run({
    prompt: "p",
    cwd: "/w",
    onActivity: (a) => activity.push(a),
  });
  assert.deepEqual(r, { ok: true, text: "Done\nSUMMARY: ok", sessionId: "S1" });
  assert.ok(activity.some((a) => a.includes("index.html")), JSON.stringify(activity));
});

test("claude: activity for a command is short and on one line", async () => {
  const command = `npm test && ${"x".repeat(200)}\nsecond line`;
  const lines = [
    JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name: "Bash", input: { command } }] } }),
    '{"type":"result","result":"ok","is_error":false,"session_id":"S1"}',
  ];
  const { run } = fakeRun({ lines });
  const activity = [];
  await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w", onActivity: (a) => activity.push(a) });
  assert.equal(activity.length, 1);
  assert.match(activity[0], /^Bash npm test/);
  assert.ok(!activity[0].includes("\n"));
  assert.ok(activity[0].length <= "Bash ".length + 80);
});

test("claude: usage limit on stderr gives limit", async () => {
  const { run } = fakeRun({ code: 1, stderr: "Claude usage limit reached. Try again at 5pm" });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(r.ok, false);
  assert.equal(r.kind, "limit");
  assert.equal(r.message, "Claude usage limit reached. Try again at 5pm");
});

test("claude: is_error result mentioning a limit gives limit", async () => {
  const { run } = fakeRun({
    lines: ['{"type":"result","result":"Claude AI usage limit reached|1700000000","is_error":true,"session_id":"S1"}'],
  });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(r.kind, "limit");
});

test("claude: a successful reply mentioning quota is not a limit", async () => {
  const { run } = fakeRun({ lines: ['{"type":"result","result":"Added a quota page","is_error":false,"session_id":"S1"}'] });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(r.ok, true);
});

test("claude: other failure gives error from stderr, at most 300 chars", async () => {
  const { run } = fakeRun({ code: 2, stderr: `Something broke: ${"y".repeat(500)}` });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(r.ok, false);
  assert.equal(r.kind, "error");
  assert.match(r.message, /^Something broke/);
  assert.ok(r.message.length <= 300);
});

test("claude: is_error with exit 0 gives error", async () => {
  const { run } = fakeRun({ lines: ['{"type":"result","result":"Bad thing","is_error":true}'] });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.deepEqual(r, { ok: false, kind: "error", message: "Bad thing" });
});

test("claude: killed gives stopped", async () => {
  const { run } = fakeRun({ code: null, killed: true });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.deepEqual(r, { ok: false, kind: "stopped", message: "Stopped." });
});

test("claude: missing binary gives the not-installed message", async () => {
  const { run } = fakeRun({ code: null, stderr: "claude: command not found" });
  const r = await createClaudeEngine({ bin: "claude", run }).run({ prompt: "p", cwd: "/w" });
  assert.deepEqual(r, { ok: false, kind: "error", message: "Claude Code isn't installed or can't be found." });
});

// ---- Codex ----

const outPath = (args) => args[args.indexOf("-o") + 1];

test("codex: exact args, prompt on stdin, reply from the -o file, file removed", async () => {
  const prompt = 'review "this" $x `y`\n& more';
  const lines = ['{"type":"thread.started","thread_id":"T1"}'];
  const { run, calls } = fakeRun({ lines, before: (o) => fs.writeFileSync(outPath(o.args), "VERDICT: APPROVED\nFine.") });
  const r = await createCodexEngine({ bin: "codex", run }).run({ prompt, cwd: "/proj/app" });
  const args = calls[0].args;
  const file = outPath(args);
  assert.equal(calls[0].cmd, "codex");
  assert.deepEqual(args, ["exec", "--json", "--sandbox", "read-only", "--skip-git-repo-check", "-C", "/proj/app", "-o", file, "-"]);
  assert.ok(path.isAbsolute(file));
  assert.ok(file.startsWith(os.tmpdir()));
  assert.equal(calls[0].input, prompt);
  assert.ok(args.every((a) => !a.includes(prompt)));
  assert.deepEqual(r, { ok: true, text: "VERDICT: APPROVED\nFine.", sessionId: "T1" });
  assert.equal(fs.existsSync(file), false);
});

test("codex: each run uses its own -o file", async () => {
  const { run, calls } = fakeRun({ before: (o) => fs.writeFileSync(outPath(o.args), "x") });
  const engine = createCodexEngine({ bin: "codex", run });
  await engine.run({ prompt: "p", cwd: "/w" });
  await engine.run({ prompt: "p", cwd: "/w" });
  assert.notEqual(outPath(calls[0].args), outPath(calls[1].args));
});

test("codex: the -o file is removed on failure too", async () => {
  const { run, calls } = fakeRun({
    code: 1,
    stderr: "boom",
    before: (o) => fs.writeFileSync(outPath(o.args), "partial"),
  });
  const r = await createCodexEngine({ bin: "codex", run }).run({ prompt: "p", cwd: "/w" });
  assert.deepEqual(r, { ok: false, kind: "error", message: "boom" });
  assert.equal(fs.existsSync(outPath(calls[0].args)), false);
});

test("codex: the -o file is removed even if run throws", async () => {
  let file;
  const run = async (o) => {
    file = outPath(o.args);
    fs.writeFileSync(file, "x");
    throw new Error("unexpected");
  };
  await assert.rejects(createCodexEngine({ bin: "codex", run }).run({ prompt: "p", cwd: "/w" }));
  assert.equal(fs.existsSync(file), false);
});

test("codex: activity from JSON lines that carry a short text", async () => {
  const lines = [
    JSON.stringify({ type: "item.started", item: { type: "command_execution", command: "bash -lc 'npm test'" } }),
    JSON.stringify({ type: "item.completed", item: { type: "reasoning", text: "**Reading server.js**\nmore detail" } }),
    JSON.stringify({ type: "turn.started" }),
  ];
  const { run } = fakeRun({ lines, before: (o) => fs.writeFileSync(outPath(o.args), "ok") });
  const activity = [];
  await createCodexEngine({ bin: "codex", run }).run({ prompt: "p", cwd: "/w", onActivity: (a) => activity.push(a) });
  assert.deepEqual(activity, ["bash -lc 'npm test'", "**Reading server.js**"]);
});

test("codex: usage limit gives limit, from stderr or a JSON error event", async () => {
  const a = fakeRun({ code: 1, stderr: "You've hit your usage limit. Try again in 3 hours." });
  const ra = await createCodexEngine({ bin: "codex", run: a.run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(ra.kind, "limit");
  assert.equal(ra.message, "You've hit your usage limit. Try again in 3 hours.");

  const b = fakeRun({ code: 1, lines: ['{"type":"turn.failed","error":{"message":"Rate limit reached for requests"}}'] });
  const rb = await createCodexEngine({ bin: "codex", run: b.run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(rb.kind, "limit");
  assert.equal(rb.message, "Rate limit reached for requests");
});

test("codex: killed gives stopped; missing binary gives not-installed", async () => {
  const k = fakeRun({ code: null, killed: true });
  assert.deepEqual(await createCodexEngine({ bin: "codex", run: k.run }).run({ prompt: "p", cwd: "/w" }), {
    ok: false,
    kind: "stopped",
    message: "Stopped.",
  });
  const m = fakeRun({ code: null, stderr: "codex: command not found" });
  assert.deepEqual(await createCodexEngine({ bin: "codex", run: m.run }).run({ prompt: "p", cwd: "/w" }), {
    ok: false,
    kind: "error",
    message: "Codex isn't installed or can't be found.",
  });
});

test("codex: exit 0 with no reply is an error", async () => {
  const { run } = fakeRun();
  const r = await createCodexEngine({ bin: "codex", run }).run({ prompt: "p", cwd: "/w" });
  assert.equal(r.ok, false);
  assert.equal(r.kind, "error");
});

// ---- Fakes ----

test("fake claude writes a working app with a free port in 4100-4999", async () => {
  const dir = tmp();
  const { claude } = createFakeEngines();
  const activity = [];
  const r = await claude.run({ prompt: "build", cwd: dir, onActivity: (a) => activity.push(a) });
  assert.equal(r.ok, true);
  assert.match(r.text, /SUMMARY: Built a starter app\.$/);
  assert.ok(r.sessionId);
  const studio = JSON.parse(fs.readFileSync(path.join(dir, "studio.json"), "utf8"));
  assert.equal(studio.start, "node server.js");
  assert.ok(Number.isInteger(studio.port) && studio.port >= 4100 && studio.port <= 4999, String(studio.port));
  assert.ok(fs.existsSync(path.join(dir, "index.html")));
  const server = fs.readFileSync(path.join(dir, "server.js"), "utf8");
  assert.ok(server.includes("process.env.PORT"));
  assert.ok(server.includes(String(studio.port)));
  assert.ok(activity.length > 0);
});

test("the fake app starts and serves its page on the studio.json port", async () => {
  const dir = tmp();
  await createFakeEngines().claude.run({ prompt: "build", cwd: dir });
  const { port } = JSON.parse(fs.readFileSync(path.join(dir, "studio.json"), "utf8"));
  const env = { ...process.env };
  delete env.PORT;
  const child = spawn(process.execPath, ["server.js"], { cwd: dir, env, stdio: ["ignore", "pipe", "inherit"] });
  try {
    await new Promise((resolve, reject) => {
      child.stdout.once("data", resolve);
      child.once("exit", (code) => reject(new Error(`server exited with ${code}`)));
    });
    const res = await fetch(`http://127.0.0.1:${port}/`);
    assert.equal(res.status, 200);
    assert.match(await res.text(), /<title>Starter app<\/title>/);
  } finally {
    child.kill();
  }
});

test("fake codex returns REVISE then APPROVED for reviews, and a plan otherwise", async () => {
  const { codex } = createFakeEngines();
  const plan = await codex.run({ prompt: "Plan this app", cwd: "/w" });
  assert.equal(plan.text, "1. Pages\n2. Storage");
  const first = await codex.run({ prompt: "Start with VERDICT: ...", cwd: "/w" });
  const second = await codex.run({ prompt: "Start with VERDICT: ...", cwd: "/w" });
  const third = await codex.run({ prompt: "Start with VERDICT: ...", cwd: "/w" });
  assert.match(first.text, /^VERDICT: REVISE/);
  assert.match(second.text, /^VERDICT: APPROVED/);
  assert.match(third.text, /^VERDICT: APPROVED/);
});

test("fakes honour an abort before and during the delay", async () => {
  const stopped = { ok: false, kind: "stopped", message: "Stopped." };
  const { claude, codex } = createFakeEngines({ delayMs: 5000 });
  const done = new AbortController();
  done.abort();
  const dir = tmp();
  assert.deepEqual(await claude.run({ prompt: "p", cwd: dir, signal: done.signal }), stopped);
  assert.equal(fs.existsSync(path.join(dir, "studio.json")), false);

  const later = new AbortController();
  const t0 = Date.now();
  const pending = codex.run({ prompt: "p", cwd: dir, signal: later.signal });
  setTimeout(() => later.abort(), 20);
  assert.deepEqual(await pending, stopped);
  assert.ok(Date.now() - t0 < 2000);
});
