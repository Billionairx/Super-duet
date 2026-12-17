import { test } from "node:test";
import assert from "node:assert/strict";
import { buildDraftPrompt, buildReviewPrompt, parseReview } from "../src/prompts.js";

test("parseReview reads an approval and its feedback", () => {
  assert.deepEqual(parseReview("VERDICT: APPROVED\nLooks good"), { approved: true, feedback: "Looks good" });
});

test("parseReview tolerates case and leading whitespace/blank lines", () => {
  assert.equal(parseReview("\n  verdict: approved").approved, true);
});

test("parseReview reads a revise verdict", () => {
  assert.deepEqual(parseReview("VERDICT: REVISE\n- fix intro"), { approved: false, feedback: "- fix intro" });
});

test("parseReview never mistakes unclear replies for approval", () => {
  for (const text of ["NOT APPROVED yet", "I'd say approved overall", "", "VERDICT: APPROVED, mostly but fix X"]) {
    const r = parseReview(text);
    assert.equal(r.approved, false, text);
    assert.equal(r.feedback, text.trim());
  }
});

test("buildDraftPrompt includes the task, transcript and notes", () => {
  const empty = buildDraftPrompt({ task: "Write a haiku", turns: [], notes: [], partnerLabel: "ChatGPT" });
  assert.ok(empty.user.includes("Write a haiku"));
  assert.ok(empty.system.includes("ChatGPT"));

  const p = buildDraftPrompt({
    task: "Write a haiku",
    turns: [{ round: 1, role: "draft", model: "claude", text: "Old pond, frog" }],
    notes: ["Make it about autumn"],
    partnerLabel: "ChatGPT",
  });
  assert.ok(p.user.includes("Round 1"));
  assert.ok(p.user.includes("Old pond, frog"));
  assert.ok(p.user.includes("Make it about autumn"));
});

test("buildReviewPrompt asks for the verdict line", () => {
  const p = buildReviewPrompt({
    task: "T",
    turns: [{ round: 1, role: "draft", model: "openai", text: "D" }],
    notes: [],
    partnerLabel: "ChatGPT",
  });
  assert.ok(p.system.includes("VERDICT: APPROVED"));
  assert.ok(p.system.includes("VERDICT: REVISE"));
  assert.ok(p.user.includes("D"));
});
