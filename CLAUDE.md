# Super-duet: instructions for Claude Code

## Boss mode

Boss mode is for when the user asks for teamwork with ChatGPT, or runs `/duet <task>`.
You (Claude Code) are the boss. ChatGPT is the helper. Only an `OPENAI_API_KEY` is needed;
no Claude API key is used.

`ask-chatgpt` below means `node bin/ask-chatgpt.js` (`npm run ask --` does the same).
Add `--mock` anywhere to use a fake ChatGPT with no key and no cost, for trying things out.

### Steps

1. **Start a job.** `node bin/ask-chatgpt.js new "<short title>"`. This resets the job's spend to $0.00.
2. **Plan briefly.** Say in chat which pieces ChatGPT gets and why.
3. **Send each piece** with `node bin/ask-chatgpt.js ask`, giving the prompt as a quoted heredoc on stdin:

   ```bash
   node bin/ask-chatgpt.js ask <<'EOF'
   Your prompt for ChatGPT here.
   EOF
   ```

   The quotes around `'EOF'` matter: they stop the shell from running anything inside the prompt.
   For a long prompt, write it to a file and use `--file path` instead.
   Add `--role review` when ChatGPT is reviewing (the default role is `draft`).
   Run every `ask` with a long Bash timeout (600000 ms). The default 2 minutes can kill a
   paid call before its cost is recorded.
   For a long piece of work, ask ChatGPT for it section by section rather than in one huge reply.
4. **Show your work in chat.** For every call, show: what you asked (one or two lines),
   ChatGPT's reply (quoted, or summarised if long), and what you keep, change or overrule, with reasons.
5. **Get a review.** Have ChatGPT review your own draft at least once with `--role review`,
   and say which of its points you took.
6. **Finish.** Give the final answer, then the job's total from `node bin/ask-chatgpt.js status`.

### Rules

- **Always give the prompt** as a quoted heredoc on stdin, or with `--file`.
  Never run bare `ask` with nothing piped in: it waits for input that never comes.
- **One call at a time.** Never run ChatGPT calls in parallel. The spend ledger
  (`runs/boss-job.json`) isn't safe for simultaneous writes, and the cap check could be passed twice.
- **Exit code 3** means the spending cap is reached (`SPEND_CAP_USD`, default $1.00).
  Stop and ask the user whether to raise it or start a new job. To raise it:
  on their computer, set `SPEND_CAP_USD=2` (for example) in `.env`; in a Claude cloud
  session, add `SPEND_CAP_USD` as an environment variable in the environment's settings,
  or, once the user says yes, run the one command with `SPEND_CAP_USD=2` in front of it
  (for example `SPEND_CAP_USD=2 node bin/ask-chatgpt.js ask <<'EOF'`).
- **Exit code 1 with "ChatGPT rejected the API key…"**: tell the user how to add the key.
  See "Claude as the boss (only an OpenAI key)" in README.md.
- **Any other exit code 1** (reply cut off, request declined, network error, missing
  `--file`, no text returned): show the error to the user. Don't retry the same prompt more
  than once. If the reply was cut off, ask for a smaller piece instead.
- **Exit code 2** means a usage problem (empty prompt, unknown role). Fix the command and retry.
- **Never print, echo or write `OPENAI_API_KEY`.**
