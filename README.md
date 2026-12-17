# Super-duet

Give Claude and ChatGPT one task and watch them work on it together. One drafts,
the other reviews, the first revises, until the reviewer approves or a limit stops them.
Everything runs on your own computer.

## Set up

You need Node.js 22 or newer.

```bash
npm install
```

```bash
cp .env.example .env
```

Then give Duet access to both models:

- **Claude:** run `ant auth login` once (signs in through your browser, no key to copy),
  or put an Anthropic API key in `ANTHROPIC_API_KEY` in `.env`.
- **ChatGPT:** put an OpenAI API key in `OPENAI_API_KEY` in `.env`.

**Check the ChatGPT price.** `OPENAI_PRICE_IN` and `OPENAI_PRICE_OUT` in `.env` are
placeholders. Look up the real per-million-token prices for your model on OpenAI's
pricing page and put them in, so the cost display and the spend cap are accurate.
Claude's defaults ($4 in / $20 out for `claude-opus-5-5`) are current as of December 2026.

## Run it

```bash
npm start
```

Open http://127.0.0.1:3000.

To try it without keys or cost, use the stand-in models:

```bash
npm run dev
```

## How a run works

1. Type the task, pick who drafts first, and set the number of rounds (1–10, default 3).
2. Each round, the lead writes a full draft and the other model reviews it. The reviewer
   either approves it or lists what to change.
3. The run stops when the reviewer approves, the round limit is reached, the spend cap is
   reached, you press **Stop**, or a model returns an error. You always keep the latest draft.
4. While a run is going, you can send a note. It goes into the next turn, and every turn
   after that.

The final answer sits at the top with a **Copy** button.

### Spend cap

`SPEND_CAP_USD` (default $1.00) is checked before each turn starts. Once a run's
estimated cost reaches it, no new turn starts. A turn that's already running finishes,
so a run can end slightly over the cap. Each turn is limited to 16,000 output tokens.

### Models

Set `CLAUDE_MODEL` and `OPENAI_MODEL` in `.env`. Claude runs with Anthropic's automatic
fallback switched on, so if Claude declines a request, the API retries it on another
Claude model.

## Your data

- Keys stay in `.env` on your computer. They're sent only to Anthropic and OpenAI and are
  never shown in the page or written into saved runs.
- Finished runs are saved as JSON files in `runs/`. Delete a file to remove it from
  **Past runs**.
- The server only accepts connections from this computer (`127.0.0.1`).

## Tests

```bash
npm test
```
