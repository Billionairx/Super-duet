import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runCli, askNeedsStdin } from "../src/boss/cli.js";
import { readLedger, recordCall } from "../src/boss/ledger.js";
import { createOpenAIProvider } from "../src/providers/openai.js";
import { loadConfig } from "../src/config.js";

function setup(providerOverride) {
  const calls = [];
  const provider = providerOverride ?? {
    streamTurn: async (a) => {
      calls.push(a);
      return { text: "Reply", usage: { inputTokens: 1000, outputTokens: 500 } };
    },
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "boss-cli-"));
  const ledgerFile = path.join(dir, "boss-job.json");
  const config = loadConfig({ SPEND_CAP_USD: "1" }, []);
  const outs = [];
  const errs = [];
  const run = (argv, stdinText = "") =>
    runCli({ argv, stdinText, config, provider, ledgerFile, out: (s) => outs.push(s), err: (s) => errs.push(s) });
  return { calls, run, ledgerFile, out: () => outs.join(""), err: () => errs.join("") };
}

test("ask sends the text and prints the reply and cost", async () => {
  const t = setup();
  const code = await t.run(["ask", "Write", "a", "haiku"]);
  assert.equal(code, 0);
  assert.equal(t.calls[0].user, "Write a haiku");
  assert.match(t.calls[0].system, /led by Claude/);
  assert.match(t.out(), /Reply/);
  assert.match(t.err(), /ChatGPT · 1000 in \/ 500 out tokens · \$0\.03 this call · \$0\.03 of \$1\.00 this job/);
});

test("ask reads stdin when no text is given", async () => {
  const t = setup();
  assert.equal(await t.run(["ask"], "From stdin"), 0);
  assert.equal(t.calls[0].user, "From stdin");
});

test("ask --role review uses the review prompt", async () => {
  const t = setup();
  assert.equal(await t.run(["ask", "--role", "review", "Check this"]), 0);
  assert.match(t.calls[0].system, /reviewing work for Claude/);
});

test("ask --file reads the prompt from a file", async () => {
  const t = setup();
  const f = path.join(path.dirname(t.ledgerFile), "p.txt");
  fs.writeFileSync(f, "File prompt\n");
  assert.equal(await t.run(["ask", "--file", f]), 0);
  assert.equal(t.calls[0].user, "File prompt");
});

test("empty prompt is refused without a call", async () => {
  const t = setup();
  assert.equal(await t.run(["ask"], "  \n"), 2);
  assert.equal(t.calls.length, 0);
  assert.match(t.err(), /Usage/);
});

test("cap reached refuses before calling", async () => {
  const t = setup();
  recordCall(t.ledgerFile, 1.0);
  assert.equal(await t.run(["ask", "hi"]), 3);
  assert.equal(t.calls.length, 0);
  assert.match(t.err(), /ask-chatgpt new/);
  assert.match(t.err(), /SPEND_CAP_USD/);
});

test("errors hide key fragments", async () => {
  const t = setup({ streamTurn: async () => { throw new Error("bad key sk-abc123XYZ"); } });
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.match(t.err(), /\[key hidden\]/);
  assert.doesNotMatch(t.err(), /sk-abc123XYZ/);
});

test("a rejected key gives the plain message", async () => {
  const client = { responses: { create: async () => { throw Object.assign(new Error("401"), { status: 401 }); } } };
  const t = setup(createOpenAIProvider({ client, model: "m" }));
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.match(t.err(), /ChatGPT rejected the API key/);
});

test("empty reply is an error", async () => {
  const t = setup({ streamTurn: async () => ({ text: "", usage: { inputTokens: 10, outputTokens: 0 } }) });
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.match(t.err(), /ChatGPT returned no text\./);
});

test("empty reply still records its cost", async () => {
  const t = setup({ streamTurn: async () => ({ text: "", usage: { inputTokens: 1000, outputTokens: 500 } }) });
  assert.equal(await t.run(["ask", "hi"]), 1);
  const l = readLedger(t.ledgerFile);
  assert.equal(l.calls, 1);
  assert.ok(Math.abs(l.spentUsd - 0.03) < 1e-9);
  assert.match(t.err(), /ChatGPT · 1000 in \/ 500 out tokens · \$0\.03 this call · \$0\.03 of \$1\.00 this job/);
  assert.match(t.err(), /ChatGPT returned no text\./);
});

function fakeStream(events) {
  return { responses: { create: async () => (async function* () { yield* events; })() } };
}

test("a cut-off reply still counts against the cap", async () => {
  const client = fakeStream([
    { type: "response.output_text.delta", delta: "partial" },
    { type: "response.incomplete", response: { usage: { input_tokens: 1000, output_tokens: 500 } } },
  ]);
  const t = setup(createOpenAIProvider({ client, model: "m" }));
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.match(t.err(), /cut off/);
  assert.match(t.err(), /ChatGPT · 1000 in \/ 500 out tokens · \$0\.03 this call · \$0\.03 of \$1\.00 this job/);
  assert.ok(t.err().indexOf("this job") < t.err().indexOf("cut off"), "cost line comes before the error");
  const l = readLedger(t.ledgerFile);
  assert.equal(l.calls, 1);
  assert.ok(Math.abs(l.spentUsd - 0.03) < 1e-9);
});

test("a failed call with usage hides keys after the cost line", async () => {
  const t = setup({
    streamTurn: async () => {
      throw Object.assign(new Error("broke sk-abc123XYZ"), { usage: { inputTokens: 1000, outputTokens: 500 } });
    },
  });
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.match(t.err(), /\$0\.03 this call/);
  assert.match(t.err(), /\[key hidden\]/);
  assert.doesNotMatch(t.err(), /sk-abc123XYZ/);
  assert.equal(readLedger(t.ledgerFile).calls, 1);
});

test("an error without usage records nothing", async () => {
  const t = setup({ streamTurn: async () => { throw new Error("network down"); } });
  assert.equal(await t.run(["ask", "hi"]), 1);
  assert.equal(readLedger(t.ledgerFile).calls, 0);
  assert.doesNotMatch(t.err(), /this call/);
});

test("spend just under the cap still allows a call", async () => {
  const t = setup();
  recordCall(t.ledgerFile, 0.99);
  assert.equal(await t.run(["ask", "hi"]), 0);
  assert.equal(t.calls.length, 1);
});

test("unknown command prints usage and exits 2", async () => {
  const t = setup();
  assert.equal(await t.run(["bogus"]), 2);
  assert.match(t.err(), /Usage/);
});

test("new resets spend; status reports it", async () => {
  const t = setup();
  await t.run(["ask", "hi"]);
  assert.equal(await t.run(["new", "Essay"]), 0);
  assert.match(t.out(), /New job started: Essay/);
  assert.equal(await t.run(["status"]), 0);
  assert.match(t.out(), /Job: Essay · 0 calls · \$0\.00 of \$1\.00 spent\./);
});

test("askNeedsStdin is true only for an ask with no text and no --file", () => {
  assert.equal(askNeedsStdin(["ask"]), true);
  assert.equal(askNeedsStdin(["ask", "--role", "review"]), true);
  assert.equal(askNeedsStdin(["ask", "hi"]), false);
  assert.equal(askNeedsStdin(["ask", "--role", "review", "hi"]), false);
  assert.equal(askNeedsStdin(["ask", "--file", "p.txt"]), false);
  assert.equal(askNeedsStdin(["ask", "--role", "review", "--file", "p.txt"]), false);
  assert.equal(askNeedsStdin(["status"]), false);
  assert.equal(askNeedsStdin(["new"]), false);
  assert.equal(askNeedsStdin([]), false);
});
