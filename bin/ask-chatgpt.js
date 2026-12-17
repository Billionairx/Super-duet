#!/usr/bin/env node
import "dotenv/config";
import path from "node:path";
import OpenAI from "openai";
import { loadConfig } from "../src/config.js";
import { createMockProvider } from "../src/providers/mock.js";
import { createOpenAIProvider } from "../src/providers/openai.js";
import { runCli, askNeedsStdin } from "../src/boss/cli.js";

const config = loadConfig();
const args = process.argv.slice(2);
const mock = args.includes("--mock");
const argv = args.filter((a) => a !== "--mock");

const provider = mock
  ? createMockProvider("openai")
  : createOpenAIProvider({
      client: new OpenAI({ apiKey: config.openaiKey || "missing" }),
      model: config.openaiModel,
    });

// Read stdin only when an ask has no text or file to use, so other commands never touch it.
async function readStdin() {
  if (process.stdin.isTTY) return "";
  try {
    let text = "";
    for await (const chunk of process.stdin) text += chunk;
    return text;
  } catch {
    return "";
  }
}
const stdinText = askNeedsStdin(argv) ? await readStdin() : "";

process.exitCode = await runCli({
  argv,
  stdinText,
  config,
  provider,
  // Mock spend is pretend, so it is kept in its own file, apart from real spend.
  ledgerFile: path.join(config.runsDir, mock ? "boss-job-mock.json" : "boss-job.json"),
  out: (s) => process.stdout.write(s),
  err: (s) => process.stderr.write(s),
});
