# Contributing to Super-duet

Thanks for helping. Bug reports, fixes and small improvements are all welcome.

## Reporting a bug or asking for a feature

Open an issue on GitHub. For a bug, include:

- what you did, what you expected, and what happened instead
- your operating system and Node.js version (`node --version`)
- whether it happened in mock mode (`npm run dev`) or with real models
- any error shown on the page or in the terminal

**Never paste API keys**, your `.env` file, or files from `runs/` that hold anything private.
Error messages from Duet already hide key fragments, but check before you post.

## Getting set up

Follow **Set up** in the [README](README.md). You don't need API keys to work on Duet:

```bash
npm run dev
```

This starts Duet with stand-in models: no API calls, no cost. Add `MOCK_DELAY_MS=300` to
`.env` to slow them down so you can see streaming, notes and Stop at work.

## Running the tests

```bash
npm test
```

The tests use Node's built-in test runner and the stand-in models, so they run offline in a
few seconds. GitHub Actions runs them on Linux and Windows for every push to `main` and every
pull request. A pull request needs both to pass.

## How the code is laid out

| Path | What it does |
|------|--------------|
| `src/index.js` | Starts the server. |
| `src/config.js` | Reads settings from `.env`. Keys never leave this object except to the model clients. |
| `src/server.js` | The HTTP API and the live event stream the page listens to. |
| `src/orchestrator.js` | The draft → review loop, round limit, spend cap and notes. |
| `src/prompts.js` | Instructions for the drafter and reviewer, and reading the reviewer's verdict. |
| `src/providers/` | One file per model connection (`claude.js`, `openai.js`) plus `mock.js` for the stand-ins. |
| `src/runStore.js` | Saves finished runs as JSON in `runs/`. |
| `src/cost.js` | Turns token counts into an estimated cost. |
| `src/boss/` | Boss mode: the `ask-chatgpt` command logic (`cli.js`) and the job spend file (`ledger.js`). |
| `bin/ask-chatgpt.js` | The `ask-chatgpt` command Claude Code runs in boss mode. |
| `public/` | The page: plain HTML, CSS and JavaScript, no build step. |
| `test/` | One test file per source file. |

## Making a change

1. Fork the repository and create a branch for your change.
2. Write a test that shows the bug or the new behaviour, and check it fails.
3. Make the change, and run `npm test` until everything passes.
4. For changes to the page, try them in the browser with `npm run dev`, including on a narrow
   window.
5. Open a pull request that says what changed and why, and how you checked it.

Keep pull requests to one change each; small ones are much easier to review.

## Ground rules

- **Keys stay local.** No change may send API keys anywhere except Anthropic and OpenAI, show
  them on the page, write them into `runs/`, or log them.
- **Model text is shown as text.** The page puts model output in with `textContent`, never as
  HTML.
- **Keep it simple to run.** No build step, no frontend framework, and no new dependencies
  unless they clearly earn their place. Say why in the pull request if you add one.
- **Works offline in tests.** Tests must not call real model APIs. Use the stand-in providers
  or a fake client, as `test/providers.test.js` does.
- **Both platforms.** Scripts and paths must work on Windows as well as Mac and Linux.

## License

By contributing, you agree that your contributions are licensed under the
[MIT License](LICENSE) that covers this project.
