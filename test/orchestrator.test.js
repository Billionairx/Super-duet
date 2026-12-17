import { test } from "node:test";
import assert from "node:assert/strict";
import { runCollaboration } from "../src/orchestrator.js";
import { createMockProvider } from "../src/providers/mock.js";

const PRICES = { claude: { in: 4, out: 20 }, openai: { in: 10, out: 40 } };

function setup(opts = {}) {
  const providers = {
    claude: createMockProvider("claude", opts.claude),
    openai: createMockProvider("openai", opts.openai),
  };
  const events = [];
  return {
    providers,
    events,
    args: {
      task: "Write a slogan",
      lead: "claude",
      maxRounds: 3,
      providers,
      prices: PRICES,
      spendCapUsd: 100,
      takeNotes: () => [],
      emit: (e) => events.push(e),
      ...opts.args,
    },
  };
}

test("runs draft/review rounds until the reviewer approves", async () => {
  const { args, events } = setup();
  const r = await runCollaboration(args);
  assert.equal(r.status, "approved");
  assert.deepEqual(r.turns.map((t) => [t.model, t.role, t.round]), [
    ["claude", "draft", 1], ["openai", "review", 1], ["claude", "draft", 2], ["openai", "review", 2],
  ]);
  assert.equal(r.final, "Draft 2 for the task.");
  assert.ok(r.totalUsd > 0);
  assert.equal(events.at(-1).type, "done");
  assert.equal(events.filter((e) => e.type === "done").length, 1);
  assert.ok(events.some((e) => e.type === "delta"));
});

test("the chosen lead writes the first draft", async () => {
  const { args, events } = setup({ args: { lead: "openai" } });
  await runCollaboration(args);
  const first = events.find((e) => e.type === "turn_start");
  assert.equal(first.model, "openai");
  assert.equal(first.role, "draft");
});

test("stops at the round limit if never approved", async () => {
  const { args } = setup({ openai: { replies: ["VERDICT: REVISE\nMore."] }, args: { maxRounds: 2 } });
  const r = await runCollaboration(args);
  assert.equal(r.status, "max_rounds");
  assert.equal(r.turns.length, 4);
  assert.equal(r.final, "Draft 2 for the task.");
});

test("stops starting turns once the spend cap is reached", async () => {
  const { args } = setup({ args: { prices: { claude: { in: 1000, out: 0 }, openai: { in: 1000, out: 0 } }, spendCapUsd: 1.5 } });
  const r = await runCollaboration(args);
  assert.equal(r.status, "spend_cap");
  assert.equal(r.turns.length, 2);
  assert.equal(r.final, "Draft 1 for the task.");
  assert.equal(r.totalUsd, 2);
});

test("a provider failure ends the run with an error and keeps the draft", async () => {
  const { args, events } = setup({ openai: { failOn: 1 } });
  const r = await runCollaboration(args);
  assert.equal(r.status, "error");
  assert.match(r.error, /Mock failure/);
  assert.equal(r.final, "Draft 1 for the task.");
  assert.equal(r.turns.length, 1);
  assert.equal(events.at(-1).type, "done");
});

test("notes from the person reach the next turn", async () => {
  let given = false;
  const { args, providers } = setup({
    args: { takeNotes: () => (args.__turns++ === 1 && !given ? ((given = true), ["Make it shorter"]) : []) },
  });
  args.__turns = 0;
  const r = await runCollaboration(args);
  assert.ok(providers.openai.prompts[0].user.includes("Make it shorter"));
  assert.ok(providers.claude.prompts.at(-1).user.includes("Make it shorter"));
  assert.equal(r.notes[0].text, "Make it shorter");
  assert.equal(r.notes[0].afterTurn, 1);
});

test("aborting stops the run", async () => {
  const controller = new AbortController();
  const { args } = setup({
    args: { signal: controller.signal, emit: (e) => { if (e.type === "turn_end") controller.abort(); } },
  });
  const r = await runCollaboration(args);
  assert.equal(r.status, "stopped");
  assert.equal(r.turns.length, 1);
  assert.equal(r.final, "Draft 1 for the task.");
});

test("an empty reply ends the run with an error", async () => {
  const { args } = setup({ claude: { replies: ["   "] } });
  const r = await runCollaboration(args);
  assert.equal(r.status, "error");
  assert.match(r.error, /no text/);
  assert.equal(r.final, null);
});

test("a provider reset is passed on as a reset event", async () => {
  const resetting = {
    id: "claude",
    label: "Claude",
    async streamTurn({ onDelta, onReset }) {
      onDelta("junk");
      onReset();
      onDelta("Clean draft");
      return { text: "Clean draft", usage: { inputTokens: 1, outputTokens: 1 } };
    },
  };
  const { args, events } = setup({ args: { maxRounds: 1 } });
  args.providers = { ...args.providers, claude: resetting };
  await runCollaboration(args);
  const kinds = events.filter((e) => e.index === 0 && ["delta", "reset"].includes(e.type)).map((e) => e.type);
  assert.deepEqual(kinds, ["delta", "reset", "delta"]);
});

test("a note that arrives after the last turn is still recorded", async () => {
  let calls = 0;
  const { args, events } = setup({ args: { takeNotes: () => (++calls === 5 ? ["Too late"] : []) } });
  const r = await runCollaboration(args);
  assert.equal(r.status, "approved");
  assert.deepEqual(r.notes, [{ afterTurn: 4, text: "Too late" }]);
  assert.equal(events.at(-2).type, "note");
});

test("error messages never carry API key fragments", async () => {
  const leaky = {
    id: "openai",
    label: "ChatGPT",
    async streamTurn() {
      throw new Error("Incorrect API key provided: sk-proj-****abcd. You can find your key at platform.openai.com.");
    },
  };
  const { args } = setup({ args: { lead: "openai" } });
  args.providers = { ...args.providers, openai: leaky };
  const r = await runCollaboration(args);
  assert.equal(r.status, "error");
  assert.ok(!r.error.includes("sk-"), r.error);
  assert.ok(!r.error.includes("abcd"), r.error);
  assert.match(r.error, /\[key hidden\]/);
});
