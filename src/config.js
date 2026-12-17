import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function num(value, fallback) {
  if (value === undefined || value === null || String(value).trim() === "") return fallback;
  const n = Number(value);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function loadConfig(env = process.env, argv = process.argv) {
  return {
    anthropicKey: env.ANTHROPIC_API_KEY || "",
    openaiKey: env.OPENAI_API_KEY || "",
    claudeModel: env.CLAUDE_MODEL || "claude-opus-5-5",
    openaiModel: env.OPENAI_MODEL || "gpt-6.2-sol",
    prices: {
      claude: { in: num(env.CLAUDE_PRICE_IN, 4), out: num(env.CLAUDE_PRICE_OUT, 20) },
      openai: { in: num(env.OPENAI_PRICE_IN, 10), out: num(env.OPENAI_PRICE_OUT, 40) },
    },
    spendCapUsd: num(env.SPEND_CAP_USD, 1),
    defaultRounds: Math.min(10, Math.max(1, Math.round(num(env.DEFAULT_ROUNDS, 3)) || 3)),
    mock: env.MOCK === "1" || env.MOCK === "true" || argv.includes("--mock"),
    mockDelayMs: num(env.MOCK_DELAY_MS, 0),
    port: num(env.PORT, 3000),
    runsDir: env.RUNS_DIR || path.join(projectRoot, "runs"),
    studioDir: env.STUDIO_DIR || path.join(os.homedir(), "Super-duet Projects"),
    studioMaxReviews: Math.min(10, Math.max(1, Math.round(num(env.STUDIO_MAX_REVIEWS, 3)))),
    claudeBin: env.CLAUDE_BIN || "claude",
    codexBin: env.CODEX_BIN || "codex",
  };
}

export function publicConfig(config) {
  return {
    claudeModel: config.claudeModel,
    openaiModel: config.openaiModel,
    spendCapUsd: config.spendCapUsd,
    defaultRounds: config.defaultRounds,
    mock: config.mock,
    keysPresent: { claude: Boolean(config.anthropicKey), openai: Boolean(config.openaiKey) },
  };
}
