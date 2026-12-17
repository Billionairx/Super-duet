import { test } from "node:test";
import assert from "node:assert/strict";
import { turnCostUsd } from "../src/cost.js";

test("turnCostUsd prices tokens per million", () => {
  assert.equal(turnCostUsd({ inputTokens: 1_000_000, outputTokens: 500_000 }, { in: 4, out: 20 }), 14);
});

test("turnCostUsd is zero for zero usage", () => {
  assert.equal(turnCostUsd({ inputTokens: 0, outputTokens: 0 }, { in: 4, out: 20 }), 0);
});
