# Claude as the boss: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Let Claude Code boss ChatGPT through an `ask-chatgpt` command that needs only `OPENAI_API_KEY`.

**Architecture:** A small Node CLI (`bin/ask-chatgpt.js`) wraps a testable `runCli()` in `src/boss/cli.js`. It reuses the existing ChatGPT provider, cost maths and key hiding. A job ledger file (`runs/boss-job.json`) keeps spend across calls so the cap holds for a whole task. A playbook in `CLAUDE.md` and a `/duet` command tell Claude Code how to run the teamwork.

**Tech Stack:** Node 22 ES modules, `openai` SDK, `dotenv`, `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-17-claude-boss-design.md`

## Global Constraints

- Needs only `OPENAI_API_KEY`. No Claude API calls anywhere in the new path.
- Spending cap: `SPEND_CAP_USD`, default `1.00`, checked before each call (as Duet does).
- Prices: `OPENAI_PRICE_IN` / `OPENAI_PRICE_OUT` from `loadConfig` (defaults 10 / 40 per 1M tokens).
- The key is never printed, logged or saved; every error message goes through `hideKeys`.
- When `OPENAI_API_KEY` is unset, send the placeholder key `"missing"` (a cloud network secret may fill it in).
- No change to the Duet web page or its server.

## Review Focus

- Ledger file missing, empty or not valid JSON: treat it as a fresh job, never crash. (Task 1 test.)
- Spend already at or over the cap: refuse before calling ChatGPT, exit code 3, message names `ask-chatgpt new` and `SPEND_CAP_USD`. (Task 2 test.)
- Empty prompt (no text, empty stdin, whitespace only): exit code 2 with usage, no API call. (Task 2 test.)
- ChatGPT error text that contains a key fragment (`sk-…`): printed as `[key hidden]`. (Task 2 test.)
- Wrong or missing key: exit 1 with "ChatGPT rejected the API key…" (the provider's existing 401 message), not a stack trace. (Task 2 test.)

---

### Task 1: Job ledger

**Files:**
- Create: `src/boss/ledger.js`
- Test: `test/boss-ledger.test.js`

**Interfaces:**
- Produces:
  - `readLedger(file: string) -> { title: string, spentUsd: number, calls: number, startedAt: string }`. Missing or unreadable or invalid file returns a fresh ledger `{ title: "", spentUsd: 0, calls: 0, startedAt: <now ISO> }`.
  - `startJob(file: string, title?: string) -> ledger` writes a fresh ledger (creating the folder) and returns it.
  - `recordCall(file: string, costUsd: number) -> ledger` reads, adds cost and 1 call, writes, returns.

- [ ] **Step 1: Write the failing tests** in `test/boss-ledger.test.js`, each using a temp dir (`fs.mkdtempSync(path.join(os.tmpdir(), "ledger-"))`):
  - `readLedger on a missing file gives a fresh job`: `spentUsd === 0`, `calls === 0`.
  - `readLedger on a broken file gives a fresh job`: write `"{not json"` then same assertions; also for an empty file.
  - `recordCall adds up across calls`: `recordCall(f, 0.02)`, `recordCall(f, 0.03)` → `readLedger(f).spentUsd` ≈ `0.05` (compare with `Math.abs(x - 0.05) < 1e-9`), `calls === 2`.
  - `startJob resets spend and keeps the title`: after two calls, `startJob(f, "Essay")` → `spentUsd 0`, `calls 0`, `title "Essay"`; the folder is created if missing (`f` inside a not-yet-existing subfolder).
- [ ] **Step 2: Run** `node --test test/boss-ledger.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `src/boss/ledger.js` with `node:fs` sync calls; a non-number `spentUsd` in the file counts as broken.
- [ ] **Step 4: Run** `node --test test/boss-ledger.test.js`. Expected: 4 pass.
- [ ] **Step 5: Commit** `git add src/boss/ledger.js test/boss-ledger.test.js && git commit -m "Add a job ledger for ask-chatgpt spend"`

### Task 2: `ask-chatgpt` command

**Files:**
- Create: `src/boss/cli.js`, `bin/ask-chatgpt.js`
- Modify: `package.json` (add `"bin": { "ask-chatgpt": "bin/ask-chatgpt.js" }` and script `"ask": "node bin/ask-chatgpt.js"`)
- Test: `test/boss-cli.test.js`

**Interfaces:**
- Consumes: Task 1 ledger functions; `createOpenAIProvider({client, model})` and its `streamTurn({system, user, onDelta, signal}) -> {text, usage:{inputTokens, outputTokens}}`; `turnCostUsd(usage, price)` from `src/cost.js`; `hideKeys` from `src/orchestrator.js`; `loadConfig`.
- Produces: `runCli({ argv: string[], stdinText: string, config, provider, ledgerFile, out: (s)=>void, err: (s)=>void }) -> Promise<number>` (exit code). `argv` is the args after the script name.

Commands and output (exact copy):
- `new [title...]`: `startJob`; prints to `out` `New job started: <title or "untitled">. Spend reset to $0.00 (cap $<cap 2dp>).`; exit 0.
- `status`: prints `Job: <title or "untitled"> · <calls> calls · $<spent 2dp> of $<cap 2dp> spent.`; exit 0.
- `ask [--role draft|review] [--file path] [text...]`: prompt is the joined text, else the file's contents, else `stdinText`. Trimmed empty → `err` usage text, exit 2, no call. If `spentUsd >= cap` → `err` `Spending cap reached ($<spent 2dp> of $<cap 2dp>). Start a new job with "ask-chatgpt new" or raise SPEND_CAP_USD.`, exit 3, no call. Otherwise call `provider.streamTurn` with the role's system prompt, `out` the reply text, `recordCall`, then `err` one line: `ChatGPT · <in> in / <out> out tokens · $<cost 2dp> this call · $<spent 2dp> of $<cap 2dp> this job`. Exit 0.
- Empty reply → `err` `ChatGPT returned no text.`, exit 1 (still record the cost). Any thrown error → `err` `hideKeys(message)`, exit 1.
- Unknown command or none → usage to `err`, exit 2.
- System prompts: draft: `You are ChatGPT, working on a task led by Claude. Do the piece of work you are given, completely and directly. Don't ask questions back; state any assumption you make.` review: `You are ChatGPT, reviewing work for Claude, who leads this task. List the real problems, most important first, each with a concrete fix. If you find none, say "Looks good" and why.` Default role is draft.

- [ ] **Step 1: Write the failing tests** in `test/boss-cli.test.js` with a fake provider `{ streamTurn: async (a) => { calls.push(a); return { text: "Reply", usage: { inputTokens: 1000, outputTokens: 500 } }; } }`, `config = loadConfig({ SPEND_CAP_USD: "1" }, [])`, a temp ledger file, and `out`/`err` collecting strings:
  - `ask sends the text and prints the reply and cost`: `["ask", "Write", "a", "haiku"]` → code 0, `calls[0].user === "Write a haiku"`, `calls[0].system` contains `led by Claude`, out has `Reply`, err line matches `/ChatGPT · 1000 in \/ 500 out tokens · \$0\.03 this call · \$0\.03 of \$1\.00 this job/` (1000×10 + 500×40 = 30,000 / 1e6 = $0.03).
  - `ask reads stdin when no text is given`: `["ask"]`, `stdinText: "From stdin"` → `calls[0].user === "From stdin"`.
  - `ask --role review uses the review prompt`: system contains `reviewing work for Claude`.
  - `empty prompt is refused without a call`: `["ask"]`, `stdinText: "  \n"` → code 2, `calls.length === 0`.
  - `cap reached refuses before calling`: `recordCall(ledger, 1.0)` first → code 3, no calls, err contains `ask-chatgpt new` and `SPEND_CAP_USD`.
  - `errors hide key fragments`: provider throws `new Error("bad key sk-abc123XYZ")` → code 1, err contains `[key hidden]`, not `sk-abc123XYZ`.
  - `a rejected key gives the plain message`: use the real `createOpenAIProvider` with a fake client whose `responses.create` throws `Object.assign(new Error("401"), { status: 401 })` → code 1, err contains `ChatGPT rejected the API key`.
  - `empty reply is an error`: provider returns `text: ""` → code 1, err contains `ChatGPT returned no text.`
  - `new resets spend; status reports it`: after one ask, `["new", "Essay"]` → out contains `New job started: Essay`; `["status"]` → out contains `Job: Essay · 0 calls · $0.00 of $1.00 spent.`
- [ ] **Step 2: Run** `node --test test/boss-cli.test.js`. Expected: FAIL, module not found.
- [ ] **Step 3: Implement** `runCli` in `src/boss/cli.js` (simple hand-rolled arg parsing; no new dependency).
- [ ] **Step 4: Implement** `bin/ask-chatgpt.js`: `import "dotenv/config"`; `loadConfig()`; `--mock` anywhere in argv (strip it before `runCli`) uses `createMockProvider("openai")` from `src/providers/mock.js`, otherwise `createOpenAIProvider({ client: new OpenAI({ apiKey: config.openaiKey || "missing" }), model: config.openaiModel })`; read stdin only when `!process.stdin.isTTY`; ledger at `path.join(config.runsDir, "boss-job.json")`; `process.exitCode = await runCli(...)`.
- [ ] **Step 5: Run** `node --test test/boss-cli.test.js` (9 pass), then `npm test` (all pass), then the smoke checks:
  - `node bin/ask-chatgpt.js --mock new Demo` prints `New job started: Demo…`
  - `echo "Say hi" | node bin/ask-chatgpt.js --mock ask` prints a mock reply and a cost line.
  - `node bin/ask-chatgpt.js ask` with no stdin piped and no text exits 2 (`echo $?`).
- [ ] **Step 6: Commit** `git add src/boss/cli.js bin/ask-chatgpt.js package.json test/boss-cli.test.js && git commit -m "Add ask-chatgpt, a command Claude uses to hand work to ChatGPT"`

### Task 3: Boss playbook, `/duet` command and README

**Files:**
- Create: `CLAUDE.md`, `.claude/commands/duet.md`
- Modify: `README.md` (new section "Claude as the boss (only an OpenAI key)" after "How a run works"), `CONTRIBUTING.md` (add `src/boss/` and `bin/` to the code layout table)

**Interfaces:**
- Consumes: the commands and messages from Task 2.

- [ ] **Step 1: Write `CLAUDE.md`** with a "Boss mode" section. It tells Claude Code, when the user asks for teamwork or runs `/duet`:
  1. Start a job: `node bin/ask-chatgpt.js new "<short title>"`.
  2. Plan briefly and say in chat which pieces ChatGPT gets and why.
  3. Send each piece with `node bin/ask-chatgpt.js ask` and a quoted heredoc on stdin (`<<'EOF'`), so the prompt text is never run by the shell.
  4. In chat, for each call show: what was asked (one or two lines), ChatGPT's reply (quoted, or summarised if long), and what Claude keeps, changes or overrules, with reasons.
  5. Have ChatGPT review Claude's own draft at least once with `--role review`, and say which points were taken.
  6. Finish with the final answer, then the job's total from `node bin/ask-chatgpt.js status`.
  7. Exit code 3 means the cap is reached: stop and ask the user. Exit code 1 with "rejected the API key": tell the user how to add the key (README section).
  8. Never print, echo or write `OPENAI_API_KEY`.
- [ ] **Step 2: Write `.claude/commands/duet.md`**: front matter `description: Team up with ChatGPT on a task, with Claude as the boss`; body: "Run boss mode from CLAUDE.md on this task: $ARGUMENTS".
- [ ] **Step 3: Update `README.md`**: what boss mode is (no Claude API key; the Claude Code chat is the boss), how to set the key (on your computer: `OPENAI_API_KEY` in `.env`; in a Claude cloud session: save it as a network secret for `api.openai.com` in the environment's settings, then start a new session), how to use it (`/duet <task>` in Claude Code, or just ask), the cap, and `--mock` to try it without a key. Mention OpenAI API use needs prepaid credit on OpenAI's site, separate from a ChatGPT subscription.
- [ ] **Step 4: Verify**: `npm test` all pass; read `CLAUDE.md` and `README.md` once through for commands that match Task 2 exactly.
- [ ] **Step 5: Commit** `git add CLAUDE.md .claude/commands/duet.md README.md CONTRIBUTING.md && git commit -m "Add boss mode playbook, /duet command and README steps"`
