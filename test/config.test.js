import { test } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import os from "node:os";
import { loadConfig, publicConfig } from "../src/config.js";

test("loadConfig uses the documented defaults", () => {
  const c = loadConfig({});
  assert.equal(c.claudeModel, "claude-opus-5-5");
  assert.equal(c.openaiModel, "gpt-6.2-sol");
  assert.deepEqual(c.prices, { claude: { in: 4, out: 20 }, openai: { in: 10, out: 40 } });
  assert.equal(c.spendCapUsd, 1);
  assert.equal(c.defaultRounds, 3);
  assert.equal(c.port, 3000);
  assert.equal(c.mock, false);
  assert.equal(c.mockDelayMs, 0);
  assert.ok(c.runsDir.endsWith("runs"));
});

test("loadConfig reads overrides and mock mode", () => {
  const c = loadConfig({ MOCK: "1", SPEND_CAP_USD: "2.5", MOCK_DELAY_MS: "50", RUNS_DIR: "/tmp/x" });
  assert.equal(c.mock, true);
  assert.equal(c.spendCapUsd, 2.5);
  assert.equal(c.mockDelayMs, 50);
  assert.equal(c.runsDir, "/tmp/x");
});

test("loadConfig falls back to defaults on invalid numbers", () => {
  const c = loadConfig({ SPEND_CAP_USD: "lots", CLAUDE_PRICE_IN: "" });
  assert.equal(c.spendCapUsd, 1);
  assert.equal(c.prices.claude.in, 4);
});

test("publicConfig never includes the API keys", () => {
  const c = loadConfig({ ANTHROPIC_API_KEY: "sk-ant-secret", OPENAI_API_KEY: "sk-oai-secret" });
  const pub = publicConfig(c);
  const json = JSON.stringify(pub);
  assert.ok(!json.includes("sk-ant-secret"));
  assert.ok(!json.includes("sk-oai-secret"));
  assert.deepEqual(pub.keysPresent, { claude: true, openai: true });
  assert.deepEqual(publicConfig(loadConfig({})).keysPresent, { claude: false, openai: false });
});

test("a --mock flag turns on mock mode without environment variables", () => {
  assert.equal(loadConfig({}, ["node", "src/index.js", "--mock"]).mock, true);
  assert.equal(loadConfig({}, ["node", "src/index.js"]).mock, false);
});

test("loadConfig reads the Studio settings", () => {
  const d = loadConfig({});
  assert.ok(d.studioDir.endsWith("Super-duet Projects"));
  assert.equal(d.studioDir, path.join(os.homedir(), "Super-duet Projects"));
  assert.equal(d.studioMaxReviews, 3);
  assert.equal(d.claudeBin, "claude");
  assert.equal(d.codexBin, "codex");
  const c = loadConfig({ STUDIO_DIR: "/tmp/studio", CLAUDE_BIN: "/x/claude", CODEX_BIN: "/x/codex" });
  assert.equal(c.studioDir, "/tmp/studio");
  assert.equal(c.claudeBin, "/x/claude");
  assert.equal(c.codexBin, "/x/codex");
});

test("STUDIO_MAX_REVIEWS is clamped to 1-10", () => {
  assert.equal(loadConfig({ STUDIO_MAX_REVIEWS: "0" }).studioMaxReviews, 1);
  assert.equal(loadConfig({ STUDIO_MAX_REVIEWS: "99" }).studioMaxReviews, 10);
  assert.equal(loadConfig({ STUDIO_MAX_REVIEWS: "5" }).studioMaxReviews, 5);
  assert.equal(loadConfig({}).studioMaxReviews, 3);
});
