import { test } from "node:test";
import assert from "node:assert/strict";
import {
  planDraftPrompt,
  planDecidePrompt,
  buildPrompt,
  fixPrompt,
  startFixPrompt,
  reviewPrompt,
  parseSummary,
  parseQuestion,
} from "../src/studio/prompts.js";

const claudePrompts = {
  planDecide: planDecidePrompt({ request: "A salon booking app", draft: "1. Pages" }),
  build: buildPrompt({ plan: "1. Pages\n2. Storage" }),
  fix: fixPrompt({ feedback: "1. Add a title." }),
  startFix: startFixPrompt({ error: "Port 4100 never opened." }),
};

test("every Claude prompt carries the house rules", () => {
  for (const [name, p] of Object.entries(claudePrompts)) {
    assert.match(p, /only inside the current folder/i, name);
    assert.match(p, /Node\.js web app/, name);
    assert.match(p, /file-based storage|store data in files/i, name);
    assert.match(p, /studio\.json/, name);
    assert.match(p, /4100/, name);
    assert.match(p, /4999/, name);
    assert.match(p, /README\.md/, name);
    assert.match(p, /git commit/, name);
    assert.match(p, /reset/, name);
    assert.match(p, /push/, name);
    assert.match(p, /SUMMARY:/, name);
    assert.match(p, /QUESTION FOR YOU:/, name);
  }
});

test("Claude prompts include their inputs", () => {
  assert.ok(claudePrompts.planDecide.includes("A salon booking app"));
  assert.ok(claudePrompts.planDecide.includes("1. Pages"));
  assert.ok(claudePrompts.build.includes("2. Storage"));
  assert.ok(claudePrompts.fix.includes("1. Add a title."));
  assert.ok(claudePrompts.startFix.includes("Port 4100 never opened."));
});

test("an owner's answer is passed on when given, and left out otherwise", () => {
  assert.ok(buildPrompt({ plan: "p", answer: "Use PayPal." }).includes("Use PayPal."));
  assert.ok(fixPrompt({ feedback: "f", answer: "Keep it blue." }).includes("Keep it blue."));
  // Claude can ask in any of its steps, so every Claude prompt takes the answer.
  assert.ok(planDecidePrompt({ request: "r", draft: "d", answer: "Cards only." }).includes("Cards only."));
  assert.ok(startFixPrompt({ error: "e", answer: "Use port 4200." }).includes("Use port 4200."));
  assert.doesNotMatch(buildPrompt({ plan: "p" }), /answered/i);
  assert.doesNotMatch(planDecidePrompt({ request: "r", draft: "d" }), /answered/i);
  assert.doesNotMatch(startFixPrompt({ error: "e" }), /answered/i);
});

test("buildPrompt mentions studio.json and QUESTION FOR YOU:", () => {
  const p = buildPrompt({ plan: "1. Pages" });
  assert.ok(p.includes("studio.json"));
  assert.ok(p.includes("QUESTION FOR YOU:"));
});

test("reviewPrompt asks for the verdict line and numbered problems", () => {
  const p = reviewPrompt({ request: "Salon app", plan: "1. Pages", testOutput: "3 tests passed" });
  assert.ok(p.includes("VERDICT: APPROVED"));
  assert.ok(p.includes("VERDICT: REVISE"));
  assert.match(p, /first line/i);
  assert.match(p, /numbered/i);
  assert.ok(p.includes("Salon app"));
  assert.ok(p.includes("1. Pages"));
  assert.ok(p.includes("3 tests passed"));
});

test("plan draft prompts are not mistaken for review prompts", () => {
  for (const kind of ["new", "change"]) {
    const p = planDraftPrompt({ request: "Salon app", kind });
    assert.ok(p.includes("Salon app"));
    assert.ok(!p.includes("VERDICT:"));
  }
  assert.notEqual(planDraftPrompt({ request: "x", kind: "new" }), planDraftPrompt({ request: "x", kind: "change" }));
});

test("parseSummary takes the last SUMMARY line, else the first line, max 120 chars", () => {
  assert.equal(parseSummary("x\nSUMMARY: Built it"), "Built it");
  assert.equal(parseSummary("SUMMARY: one\nwork\nSUMMARY: two\n"), "two");
  assert.equal(parseSummary("\n\n  First real line  \nsecond"), "First real line");
  assert.ok(parseSummary(`SUMMARY: ${"z".repeat(300)}`).length <= 120);
  assert.equal(parseSummary(""), "");
});

test("parseQuestion finds the owner question, else null", () => {
  assert.equal(parseQuestion("a\nQUESTION FOR YOU: Stripe or PayPal?"), "Stripe or PayPal?");
  assert.equal(parseQuestion("QUESTION FOR YOU: Which colour?\nSUMMARY: Waiting."), "Which colour?");
  assert.equal(parseQuestion("No questions here.\nSUMMARY: Done."), null);
  assert.equal(parseQuestion(""), null);
});

test("markers wrapped in markdown are still found, and the markdown is trimmed", () => {
  assert.equal(parseQuestion("a\n**QUESTION FOR YOU:** Stripe or PayPal?"), "Stripe or PayPal?");
  assert.equal(parseQuestion("`QUESTION FOR YOU:` Stripe or PayPal?"), "Stripe or PayPal?");
  assert.equal(parseQuestion("**QUESTION FOR YOU: Stripe or PayPal?**"), "Stripe or PayPal?");
  assert.equal(parseQuestion("`QUESTION FOR YOU: Stripe or PayPal?`"), "Stripe or PayPal?");
  assert.equal(parseQuestion("> __QUESTION FOR YOU:__ Stripe or PayPal?"), "Stripe or PayPal?");
  assert.equal(parseQuestion("## QUESTION FOR YOU: Which colour?\n**SUMMARY:** Waiting."), "Which colour?");

  assert.equal(parseSummary("x\n**SUMMARY:** Built it"), "Built it");
  assert.equal(parseSummary("x\n`SUMMARY:` Built it"), "Built it");
  assert.equal(parseSummary("x\n**SUMMARY: Built it**"), "Built it");
  assert.equal(parseSummary("x\n_SUMMARY:_ Built it"), "Built it");
});

test("balanced inline code at the end of a marker line is kept", () => {
  assert.equal(parseSummary("SUMMARY: Stored bookings in `data.json`"), "Stored bookings in `data.json`");
  assert.equal(parseQuestion("QUESTION FOR YOU: Keep `db.json`?"), "Keep `db.json`?");
  assert.equal(parseSummary("**SUMMARY:** Stored bookings in `data.json`"), "Stored bookings in `data.json`");
});
