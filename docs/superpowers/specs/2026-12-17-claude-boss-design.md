# Claude as the boss: design (short)

Date: 2026-12-17. Status: approved in conversation.

## Intent

The user has an OpenAI key but no Claude API key, and a Claude key costs
money they don't want to spend. The two AIs should still work together,
with Claude as the boss. The boss is Claude Code itself (the chat the user
already talks to), which their Claude plan covers. ChatGPT works through a
small tool that needs only `OPENAI_API_KEY`.

## Goals

- A command-line tool, `ask-chatgpt`, that Claude Code runs to send ChatGPT
  a request (draft something, review something) and get the reply back.
- A `/duet <task>` command and a written playbook, so any Claude Code session
  in this repo knows how to boss: split the task, hand pieces to ChatGPT,
  check what comes back, and write the final answer.
- Each step is visible in the chat: what Claude asked, what ChatGPT said, and
  what Claude kept or overruled.
- A running cost after each call, and a spending cap ($1 by default, the same
  setting as Duet: `SPEND_CAP_USD`).
- The key is never printed, logged or saved.

## Non-goals

- No change to the Duet web page. It stays as it is for people with both keys.
- No Claude API calls anywhere in the new path.

## Anti-goals

- Anything that asks the user for a Claude API key.
- Claude silently ignoring ChatGPT. Disagreements are shown, not hidden.

## Approaches

1. **Claude Code as boss plus an `ask-chatgpt` CLI (picked).** Works with the
   user's Claude plan and one OpenAI key. The teamwork shows up in chat, not
   on the Duet page.
2. Duet page with ChatGPT in both seats. Needs only the OpenAI key, but Claude
   isn't involved, which defeats the point.
3. Duet page with Claude as boss. Needs a Claude API key, which is what the
   user can't get.

## Decisions (my calls, stated to the user)

- Built in Node, inside the Super-duet repo, reusing the existing ChatGPT code
  (`src/providers/openai.js`), cost maths (`src/cost.js`) and key hiding
  (`hideKeys`).
- Where the key comes from: `OPENAI_API_KEY` in the environment or `.env`.
  In a Claude cloud session the user saves the key as a network secret for
  `api.openai.com` instead, and the tool sends a placeholder key that the
  network fills in. If that fails, the tool says plainly that ChatGPT
  rejected the key.
- Spend is tracked per "job" in a small local file under `runs/` (already
  ignored by git), so the cap holds across many calls in one task. Starting a
  new job resets it.
- The playbook lives in `CLAUDE.md`, which Claude Code reads automatically,
  and `/duet` lives in `.claude/commands/duet.md`.

## Left to the builder

- Exact command-line flags, file names for the job ledger, output format.
- `--mock` mode so it can be tested and demoed without a key.
