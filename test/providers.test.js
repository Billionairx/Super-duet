import { test } from "node:test";
import assert from "node:assert/strict";
import { createMockProvider } from "../src/providers/mock.js";
import { createClaudeProvider } from "../src/providers/claude.js";
import { createOpenAIProvider } from "../src/providers/openai.js";
import { createProviders } from "../src/providers/index.js";
import { loadConfig } from "../src/config.js";

const DRAFT = { system: "You write the drafts", user: "## Task\n\nT\n\nWrite the first draft." };
const REVIEW = { system: "first line must be exactly `VERDICT: APPROVED` or `VERDICT: REVISE`", user: "Review" };

test("mock drafts stream in chunks that join to the full text", async () => {
  const p = createMockProvider("claude");
  const chunks = [];
  const r = await p.streamTurn({ ...DRAFT, onDelta: (t) => chunks.push(t) });
  assert.equal(r.text, "Draft 1 for the task.");
  assert.ok(chunks.length >= 2);
  assert.equal(chunks.join(""), r.text);
  assert.deepEqual(r.usage, { inputTokens: 1000, outputTokens: 200 });
  assert.equal(p.label, "Claude");
});

test("mock reviewer asks for a revision first, then approves", async () => {
  const p = createMockProvider("openai");
  assert.equal(p.label, "ChatGPT");
  const a = await p.streamTurn({ ...REVIEW, onDelta() {} });
  const b = await p.streamTurn({ ...REVIEW, onDelta() {} });
  assert.match(a.text, /^VERDICT: REVISE/);
  assert.match(b.text, /^VERDICT: APPROVED/);
});

test("mock failOn rejects on that call", async () => {
  const p = createMockProvider("claude", { failOn: 2 });
  await p.streamTurn({ ...DRAFT, onDelta() {} });
  await assert.rejects(p.streamTurn({ ...DRAFT, onDelta() {} }), /Mock failure/);
});

function fakeAnthropic({
  stopReason = "end_turn",
  events: customEvents,
  content = [{ type: "text", text: "hi" }],
} = {}) {
  const captured = {};
  const client = {
    beta: {
      messages: {
        stream(params, options) {
          captured.params = params;
          captured.options = options;
          const events = customEvents ?? [
            { type: "content_block_delta", delta: { type: "text_delta", text: "h" } },
            { type: "content_block_delta", delta: { type: "text_delta", text: "i" } },
          ];
          return {
            async *[Symbol.asyncIterator]() { yield* events; },
            async finalMessage() {
              return { stop_reason: stopReason, content, usage: { input_tokens: 5, output_tokens: 2 } };
            },
          };
        },
      },
    },
  };
  return { client, captured };
}

test("Claude provider streams text and reports usage", async () => {
  const { client, captured } = fakeAnthropic();
  const p = createClaudeProvider({ client, model: "claude-opus-5-5" });
  const chunks = [];
  const r = await p.streamTurn({ system: "S", user: "U", onDelta: (t) => chunks.push(t) });
  assert.deepEqual(r, { text: "hi", usage: { inputTokens: 5, outputTokens: 2 } });
  assert.equal(chunks.join(""), "hi");
  assert.equal(captured.params.model, "claude-opus-5-5");
  assert.equal(captured.params.system, "S");
  assert.equal(captured.params.fallbacks, "default");
  assert.ok(captured.params.betas.includes("server-side-fallback-2026-07-01"));
  assert.equal(captured.params.output_config.effort, "medium");
  assert.equal(captured.params.thinking, undefined);
  assert.deepEqual(captured.params.messages, [{ role: "user", content: "U" }]);
});

test("Claude provider turns a refusal into an error", async () => {
  const { client } = fakeAnthropic({ stopReason: "refusal" });
  const p = createClaudeProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), /declined/);
});

test("OpenAI provider streams text and reports usage", async () => {
  const captured = {};
  const client = {
    responses: {
      async create(params, options) {
        captured.params = params;
        captured.options = options;
        return (async function* () {
          yield { type: "response.output_text.delta", delta: "h" };
          yield { type: "response.output_text.delta", delta: "i" };
          yield { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 3 } } };
        })();
      },
    },
  };
  const p = createOpenAIProvider({ client, model: "gpt-6.2-sol" });
  const chunks = [];
  const r = await p.streamTurn({ system: "S", user: "U", onDelta: (t) => chunks.push(t) });
  assert.deepEqual(r, { text: "hi", usage: { inputTokens: 7, outputTokens: 3 } });
  assert.equal(chunks.join(""), "hi");
  assert.equal(captured.params.instructions, "S");
  assert.equal(captured.params.input, "U");
  assert.equal(captured.params.stream, true);
  assert.equal(captured.params.model, "gpt-6.2-sol");
});

test("OpenAI provider surfaces a failed response as an error", async () => {
  const client = {
    responses: {
      async create() {
        return (async function* () {
          yield { type: "response.failed", response: { error: { message: "quota exceeded" } } };
        })();
      },
    },
  };
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), /quota exceeded/);
});

test("createProviders gives mocks in mock mode", () => {
  const ps = createProviders(loadConfig({ MOCK: "1" }));
  assert.equal(ps.claude.id, "claude");
  assert.equal(ps.openai.id, "openai");
  assert.equal(ps.claude.isMock, true);
});

test("Claude provider keeps only the fallback model's text after a mid-reply fallback", async () => {
  const delta = (text) => ({ type: "content_block_delta", delta: { type: "text_delta", text } });
  const { client } = fakeAnthropic({
    events: [
      { type: "content_block_start", content_block: { type: "text", text: "" } },
      delta("VERDICT: APPROVED\nhalf"),
      { type: "content_block_start", content_block: { type: "fallback" } },
      { type: "content_block_start", content_block: { type: "text", text: "" } },
      delta("VERDICT: REVISE\nfix x"),
    ],
    content: [
      { type: "text", text: "VERDICT: APPROVED\nhalf" },
      { type: "fallback", from: { model: "a" }, to: { model: "b" } },
      { type: "text", text: "VERDICT: REVISE\nfix x" },
    ],
  });
  const p = createClaudeProvider({ client, model: "m" });
  let resets = 0;
  let shown = "";
  const r = await p.streamTurn({
    system: "S", user: "U",
    onDelta: (t) => { shown += t; },
    onReset: () => { resets += 1; shown = ""; },
  });
  assert.equal(r.text, "VERDICT: REVISE\nfix x");
  assert.equal(resets, 1);
  assert.equal(shown, "VERDICT: REVISE\nfix x");
});

test("Claude provider treats a cut-off reply as an error", async () => {
  const { client } = fakeAnthropic({ stopReason: "max_tokens" });
  const p = createClaudeProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), /cut off/);
});

function fakeOpenAI(events) {
  return {
    responses: {
      async create() {
        return (async function* () { yield* events; })();
      },
    },
  };
}

test("OpenAI provider turns a refusal into an error", async () => {
  const client = fakeOpenAI([
    { type: "response.refusal.delta", delta: "I can't help " },
    { type: "response.refusal.delta", delta: "with that." },
    { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 3 } } },
  ]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), /declined.*I can't help with that\./);
});

test("OpenAI provider treats an incomplete reply as an error", async () => {
  const client = fakeOpenAI([
    { type: "response.output_text.delta", delta: "half" },
    { type: "response.incomplete", response: { incomplete_details: { reason: "max_output_tokens" }, usage: { input_tokens: 1, output_tokens: 1 } } },
  ]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), /cut off/);
});

test("a rejected Claude key gives a fixed, key-free message", async () => {
  const err = Object.assign(new Error("401 invalid x-api-key sk-ant-****wxyz"), { status: 401 });
  const client = { beta: { messages: { stream() { throw err; } } } };
  const p = createClaudeProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.match(e.message, /Claude rejected the credentials/);
    assert.ok(!e.message.includes("sk-"));
    return true;
  });
});

test("a rejected OpenAI key gives a fixed, key-free message", async () => {
  const err = Object.assign(new Error("401 Incorrect API key provided: sk-proj-****abcd"), { status: 401 });
  const client = { responses: { async create() { throw err; } } };
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.match(e.message, /ChatGPT rejected the API key/);
    assert.ok(!e.message.includes("sk-"));
    return true;
  });
});

test("OpenAI provider's cut-off error carries the usage so far", async () => {
  const client = fakeOpenAI([
    { type: "response.output_text.delta", delta: "half" },
    { type: "response.incomplete", response: { usage: { input_tokens: 1000, output_tokens: 500 } } },
  ]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.match(e.message, /cut off/);
    assert.deepEqual(e.usage, { inputTokens: 1000, outputTokens: 500 });
    return true;
  });
});

test("OpenAI provider's refusal error carries the usage", async () => {
  const client = fakeOpenAI([
    { type: "response.refusal.delta", delta: "No." },
    { type: "response.completed", response: { usage: { input_tokens: 7, output_tokens: 3 } } },
  ]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.match(e.message, /declined/);
    assert.deepEqual(e.usage, { inputTokens: 7, outputTokens: 3 });
    return true;
  });
});

test("OpenAI provider's failed error keeps its message and carries the usage", async () => {
  const client = fakeOpenAI([
    { type: "response.output_text.delta", delta: "part" },
    { type: "response.failed", response: { error: { message: "Server broke" }, usage: { input_tokens: 20, output_tokens: 5 } } },
  ]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.equal(e.message, "Server broke");
    assert.deepEqual(e.usage, { inputTokens: 20, outputTokens: 5 });
    return true;
  });
});

test("OpenAI provider's failed error without usage keeps the default message", async () => {
  const client = fakeOpenAI([{ type: "response.failed", response: {} }]);
  const p = createOpenAIProvider({ client, model: "m" });
  await assert.rejects(p.streamTurn({ system: "S", user: "U", onDelta() {} }), (e) => {
    assert.equal(e.message, "ChatGPT request failed.");
    assert.deepEqual(e.usage, { inputTokens: 0, outputTokens: 0 });
    return true;
  });
});
