# Duet: Claude + ChatGPT working one task together — design

Approved 2026-12-17.

## Intent
One local web page where the user hands a task to Claude and ChatGPT and watches
them collaborate until it's done. One model drafts, the other reviews, the drafter
revises, until the reviewer approves or a round limit is hit. The point is a better
result than asking either model alone, with the user able to watch and steer.

## Goals
- Type a task, pick which model leads (drafts), set max rounds (default 3), start.
- Draft → review → revise loop. Reviewer either approves or lists fixes. Stops on
  approval or when the round limit is reached.
- Live view: each turn appears as it streams, labelled Claude / ChatGPT and draft / review.
- Final answer pinned at the top with a Copy button.
- User can add a note between rounds; the next turn sees it.
- Per-run spending cap; running cost shown on the page.
- API keys live in a local `.env` file and never leave the user's machine except to
  the two providers.
- Past runs are saved locally and can be reopened.

## Non-goals
- Code execution, file sharing, or tools for the models.
- Hosting it for other people, accounts, logins.
- More than two models.

## Anti-goals
- Endless loops or surprise bills: the round limit and spend cap are hard stops.
- Keys showing up in the browser, logs, or saved runs.

## Constraints
- Needs an Anthropic API key and an OpenAI API key; real runs happen on the user's
  computer (this build environment can't reach either API).
- Must be testable without keys or network: a stand-in ("mock") model provider.

## Approaches
Only one approach was laid out, as part of the proposed design, and the user approved
it ("Build that design"). Alternatives considered and set aside:
- **Debate / both answer then merge**: less useful for producing one finished piece.
- **Shared-workspace agent team (code, files)**: much bigger; out of scope.
- **Draft & review loop (chosen)**: simple, cheap to run, produces one final answer.

## How it gets made (my calls)
- Node.js (v22) + Express server; plain HTML/CSS/JS page, no build step.
- Official SDKs: `@anthropic-ai/sdk` and `openai`, with streaming.
- Server streams turns to the page with Server-Sent Events.
- Model names, prices per million tokens, and spend cap configurable in `.env`.
  Defaults: Claude `claude-opus-5-5` ($4 in / $20 out per 1M tokens), with Anthropic's
  server-side refusal fallback on; ChatGPT `gpt-6.2-sol` (the model the current OpenAI SDK
  docs use; its price couldn't be checked from here, so the default price is a deliberately
  high placeholder the user should correct). Spend cap default $1.00 per run.
- Each turn is one stateless call: instructions + the task + the transcript so far.
- Runs saved as JSON files in `runs/`.
- `MOCK=1` uses a fake provider so the app and tests run offline.
- Tests with Node's built-in test runner.

## Left to the builder
- Exact prompts for drafter and reviewer, and the approval marker format.
- Page styling.
