import fs from "node:fs";
import { readLedger, startJob, recordCall } from "./ledger.js";
import { turnCostUsd } from "../cost.js";
import { hideKeys } from "../orchestrator.js";

const SYSTEMS = {
  draft:
    "You are ChatGPT, working on a task led by Claude. Do the piece of work you are given, completely and directly. Don't ask questions back; state any assumption you make.",
  review:
    'You are ChatGPT, reviewing work for Claude, who leads this task. List the real problems, most important first, each with a concrete fix. If you find none, say "Looks good" and why.',
};

const USAGE = `Usage:
  ask-chatgpt new [title...]                      start a job and reset spend
  ask-chatgpt status                              show the job and spend so far
  ask-chatgpt ask [--role draft|review] [--file path] [text...]
                                                  send a prompt (text, file, or stdin)`;

const usd = (n) => `$${n.toFixed(2)}`;
const num = (n) => (Number.isFinite(n) ? n : 0);

function costLine(usage, cost, ledger, cap) {
  return `ChatGPT · ${usage.inputTokens} in / ${usage.outputTokens} out tokens · ${usd(cost)} this call · ${usd(ledger.spentUsd)} of ${usd(cap)} this job\n`;
}

// Record what a call cost (even one that failed) and return the cost line to print.
function charge({ usage: u, prices, ledgerFile, cap }) {
  const usage = { inputTokens: num(u?.inputTokens), outputTokens: num(u?.outputTokens) };
  const cost = num(turnCostUsd(usage, prices));
  const after = recordCall(ledgerFile, cost);
  return costLine(usage, cost, after, cap);
}

function parseAsk(args) {
  const opts = { role: "draft", file: "", words: [] };
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--role") opts.role = args[++i] ?? "";
    else if (args[i] === "--file") opts.file = args[++i] ?? "";
    else opts.words.push(args[i]);
  }
  return opts;
}

// True only for an ask with no text words and no --file, i.e. one whose prompt must come from stdin.
export function askNeedsStdin(argv) {
  const [command, ...rest] = argv;
  if (command !== "ask") return false;
  const { file, words } = parseAsk(rest);
  return !words.join(" ").trim() && !file;
}

export async function runCli({ argv, stdinText = "", config, provider, ledgerFile, out, err }) {
  const [command, ...rest] = argv;
  const cap = config.spendCapUsd;

  if (command === "new") {
    const title = rest.join(" ").trim();
    startJob(ledgerFile, title);
    out(`New job started: ${title || "untitled"}. Spend reset to $0.00 (cap ${usd(cap)}).\n`);
    return 0;
  }

  if (command === "status") {
    const l = readLedger(ledgerFile);
    out(`Job: ${l.title || "untitled"} · ${l.calls} calls · ${usd(l.spentUsd)} of ${usd(cap)} spent.\n`);
    return 0;
  }

  if (command === "ask") {
    try {
      const { role, file, words } = parseAsk(rest);
      if (!SYSTEMS[role]) {
        err(`Unknown role "${role}". Use draft or review.\n${USAGE}\n`);
        return 2;
      }
      let prompt = words.join(" ");
      if (!prompt.trim() && file) prompt = fs.readFileSync(file, "utf8");
      if (!prompt.trim()) prompt = stdinText;
      prompt = prompt.trim();
      if (!prompt) {
        err(`No prompt given.\n${USAGE}\n`);
        return 2;
      }
      const before = readLedger(ledgerFile);
      if (before.spentUsd >= cap) {
        err(
          `Spending cap reached (${usd(before.spentUsd)} of ${usd(cap)}). Start a new job with "ask-chatgpt new" or raise SPEND_CAP_USD.\n`
        );
        return 3;
      }
      const charged = { prices: config.prices.openai, ledgerFile, cap };
      let result;
      try {
        result = await provider.streamTurn({ system: SYSTEMS[role], user: prompt, onDelta: () => {} });
      } catch (e) {
        // A call that fails part-way can still cost money; count it before reporting the error.
        if (e?.usage) err(charge({ ...charged, usage: e.usage }));
        throw e;
      }
      const line = charge({ ...charged, usage: result?.usage });
      const text = result?.text ?? "";
      if (!text.trim()) {
        err(line);
        err("ChatGPT returned no text.\n");
        return 1;
      }
      out(text.endsWith("\n") ? text : `${text}\n`);
      err(line);
      return 0;
    } catch (e) {
      err(`${hideKeys(e?.message || e)}\n`);
      return 1;
    }
  }

  err(`${USAGE}\n`);
  return 2;
}
