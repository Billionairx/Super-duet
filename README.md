# Super-duet Studio

[![Tests](https://github.com/Billionairx/Super-duet/actions/workflows/test.yml/badge.svg?branch=main)](https://github.com/Billionairx/Super-duet/actions/workflows/test.yml)

Describe an app in plain words. ChatGPT (through Codex) and Claude (through Claude Code)
plan it, build it, check it, review it and fix it together, and you end up with a working
web app on your own computer. Every project is saved.

**It needs no API keys and no per-use billing.** Studio only uses the Claude Code and Codex
programs on your computer, signed in with the plans you already pay for (a Claude plan and
ChatGPT Plus). Studio never stores your sign-ins.

![Studio showing a project: its status, the timeline of steps, and the running app](docs/studio-screenshot.png)

## Set up (once)

### 1. Install Node.js and Git

- **Node.js 22.13 or newer**: https://nodejs.org (the LTS version is fine).
- **Git**: https://git-scm.com. Studio uses Git to save every step of every project.

### 2. Install Claude Code and Codex, and sign in

Open **PowerShell** (Windows) or a terminal (Mac, Linux). Install Claude Code:

```bash
npm install -g @anthropic-ai/claude-code
```

Sign in. Run this, then follow the prompts:

```bash
claude
```

Install Codex:

```bash
npm install -g @openai/codex
```

Sign in. Run this, and choose "Sign in with ChatGPT":

```bash
codex login
```

If PowerShell says "running scripts is disabled on this system" when you type `npm`, run
this once, then try again (or use Command Prompt instead):

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### 3. Get Studio

```bash
git clone https://github.com/Billionairx/Super-duet.git
```

```bash
cd Super-duet
```

```bash
npm install
```

### 4. Start it

```bash
npm start
```

Studio opens in your browser at http://127.0.0.1:3000/ (the number is `PORT` in `.env`,
default 3000). If no browser opens, copy that address into one yourself. Press Ctrl+C in the
terminal to stop Studio. It also stops any app it started.

If Claude Code or Codex is missing or not signed in, Studio shows a **Set up Studio** page
with the same steps. Do them, then press **Check again**.

To get the latest version later, run `git pull` and then `npm install` in the `Super-duet`
folder.

## Build an app

1. Press **New project**, describe the app, and press **Build**.
2. Studio works through these steps, and you can watch each one in the timeline:
   1. **Plan:** ChatGPT drafts a plan, and Claude decides on the final plan.
   2. **Build:** Claude writes the app.
   3. **Check:** Studio starts the app and makes sure it answers.
   4. **Review:** ChatGPT reads the code and either approves it or lists what to fix.
   5. **Fix:** Claude fixes what the review found, and Studio checks again.
3. Review and fix repeat up to 3 times. After that the project is `Done` if the reviewer
   approved, or `Done, with open issues` if some problems are left. Change the limit with
   `STUDIO_MAX_REVIEWS` (1 to 10) in `.env`.
4. If Claude is truly stuck and needs your decision, the project shows `Needs you` and asks
   one question. Answer it and the work carries on.
5. When it is done, press **Open app** to try it, **Files** to look at the code, or
   **Download** for a zip. Use **Ask for a change** to request more work, or **Another round**
   for another review.

A project shows one of these: `Working`, `Needs you`, `Paused`, `Done`,
`Done, with open issues`, `Stopped`, `Failed`. **Stop** ends the current step. **Try again**
repeats a failed step.

### Where your projects are saved

In a folder called `Super-duet Projects` inside your home folder (on Windows,
`C:\Users\<you>\Super-duet Projects`). Each project has its own folder; the app itself is
in its `app` subfolder. To keep them somewhere else, set `STUDIO_DIR` in `.env`:

```bash
cp .env.example .env
```

On Windows, use `copy .env.example .env` instead, then open `.env` in a text editor (for
example `notepad .env`) and set the line `STUDIO_DIR=`. Restart Studio afterwards.

### Usage limits, Stop and Resume

Claude and ChatGPT plans have usage limits. When one is reached, the project shows `Paused`
and your work is saved. Press **Resume** once the limit resets. Closing Studio or pressing
**Stop** is safe too: the project shows `Stopped`, and **Resume** carries on from the last
finished step.

### The safety fence

Studio keeps the AIs on a short lead. This is a best-effort fence, not a locked box:

- Claude is told to work only inside the project's `app` folder, and only that folder is its
  working folder. It may use only a short list of tools: reading and editing files, and the
  `npm`, `npx`, `node` and read-only `git` commands.
- Codex is read-only. It can read the code but not change it.
- After every step Studio checks Git, and it commits the step to the project's own Git
  history in `app`. Every step can be undone, because the history is kept.

It is **not a sandbox.** The commands Claude is allowed to run can still do things (a
program Claude writes could in principle touch other files on your computer). If a project
worries you, watch the timeline while it works and press **Stop**.

### Try it without the real AIs

```bash
npm run dev
```

This starts Studio with stand-in AIs: no Claude Code, no Codex, no sign-ins, no cost. The
plans and apps are made-up, so it is only for looking around.

## Also in this repo

These were here first and still work. Studio did not change them.

### Duet

Duet is the older two-model page: one model drafts, the other reviews, until the reviewer
approves or a limit stops them. It is at http://127.0.0.1:3000/duet/ (while Studio is running)
and, unlike Studio, **it does use API keys** and costs money per use.

![Duet after a finished run: the task at the top, the approved final answer with a Copy button, and below it Claude's drafts on the left and ChatGPT's reviews on the right, round by round](docs/screenshot.png)

*A finished run in mock mode. The drafts and reviews shown are stand-in text, not real model output.*

#### Set up Duet

You need **Node.js 22 or newer** (https://nodejs.org, the LTS version is fine) and **Git**
(https://git-scm.com). On Windows, the Git installer also gives you Git Bash.

Download the code and install its packages:

```bash
git clone https://github.com/Billionairx/Super-duet.git
```

```bash
cd Super-duet
```

```bash
npm install
```

Make your settings file from the example.

On Mac or Linux:

```bash
cp .env.example .env
```

On Windows (Command Prompt or PowerShell):

```bash
copy .env.example .env
```

Open `.env` in any text editor (on Windows, `notepad .env` works) and give Duet access to
both models:

- **Claude:** run `ant auth login` once (signs in through your browser, no key to copy),
  or put an Anthropic API key in `ANTHROPIC_API_KEY` in `.env`.
- **ChatGPT:** put an OpenAI API key in `OPENAI_API_KEY` in `.env`.

**Check the ChatGPT price.** `OPENAI_PRICE_IN` and `OPENAI_PRICE_OUT` in `.env` are
placeholders. Look up the real per-million-token prices for your model on OpenAI's
pricing page and put them in, so the cost display and the spend cap are accurate.
Claude's defaults ($4 in / $20 out for `claude-opus-5-5`) are current as of December 2026.

### Run Duet

These commands are the same on Windows, Mac and Linux.

```bash
npm start
```

Open http://127.0.0.1:3000/duet/. Press Ctrl+C in the terminal to stop.

To try it without keys or cost, use the stand-in models:

```bash
npm run dev
```

You can also turn the stand-in models on with `MOCK=1` in `.env` (set it back to `MOCK=0`
for real runs).

To get the latest version later, run `git pull` and then `npm install` in the `Super-duet`
folder.

#### Windows: "running scripts is disabled on this system"

If PowerShell shows this error when you type `npm`, its script policy is blocking npm.
Either use **Command Prompt** instead, or allow scripts for your account once:

```bash
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

### How a Duet run works

1. Type the task, pick who drafts first, and set the number of rounds (1–10, default 3).
2. Each round, the lead writes a full draft and the other model reviews it. The reviewer
   either approves it or lists what to change.
3. The run stops when the reviewer approves, the round limit is reached, the spend cap is
   reached, you press **Stop**, or a model returns an error. You always keep the latest draft.
4. While a run is going, you can send a note. It goes into the next turn, and every turn
   after that.

The final answer sits at the top with a **Copy** button.

#### Spend cap

`SPEND_CAP_USD` (default $1.00) is checked before each turn starts. Once a run's
estimated cost reaches it, no new turn starts. A turn that's already running finishes,
so a run can end slightly over the cap. Each turn is limited to 16,000 output tokens.

#### Models

Set `CLAUDE_MODEL` and `OPENAI_MODEL` in `.env`. Claude runs with Anthropic's automatic
fallback switched on, so if Claude declines a request, the API retries it on another
Claude model.

### Claude as the boss (only an OpenAI key)

Boss mode lets the Claude Code chat lead the work and use ChatGPT as a helper. Claude
plans, sends pieces to ChatGPT, checks what comes back, and keeps or changes it, and you
see all of that in the chat. You don't need a Claude API key for this, only an OpenAI one.

#### Add your OpenAI key

- **On your computer:** put your key in `OPENAI_API_KEY` in `.env` (see **Set up** above).
- **In a Claude cloud session:** save the key as a network secret for `api.openai.com` in
  your Claude environment's settings, then start a new session so it takes effect.

Using OpenAI's API needs prepaid credit on OpenAI's website. This is separate from a
ChatGPT subscription, which doesn't cover it.

#### Use it

In Claude Code, type `/duet` followed by your task, or just ask Claude to team up with
ChatGPT. For example: `/duet write a short welcome email for new customers`.

Claude starts a job, sends ChatGPT the pieces it chooses, and finishes with the answer and
the job's total cost.

#### Spend cap

The same `SPEND_CAP_USD` setting (default $1.00) limits each job. It's checked before each
call to ChatGPT starts, so a single call can take the job slightly over the cap. Every call
counts, even one whose reply was cut off or failed part-way. When the cap is reached, Claude
stops and asks you. Starting a new job resets the count.

To raise the cap:

- **On your computer:** set `SPEND_CAP_USD=2` (for example) in `.env`.
- **In a Claude cloud session:** add `SPEND_CAP_USD` as an environment variable in your
  Claude environment's settings. Or, once you say yes, Claude can run a single command with
  `SPEND_CAP_USD=2` in front of it.

#### Try it without a key

Add `--mock` to any command to use a fake ChatGPT. No key, no cost. Its replies are
made-up stand-in text, and its spend is pretend and kept separate from your real spend:

```bash
node bin/ask-chatgpt.js --mock new "Try it out"
```

```bash
node bin/ask-chatgpt.js --mock ask "Say hello"
```

```bash
node bin/ask-chatgpt.js --mock status
```

### Duet data and keys

- Keys stay in `.env` on your computer. They're sent only to Anthropic and OpenAI and are
  never shown in the page or written into saved runs.
- Finished runs are saved as JSON files in `runs/`. Delete a file to remove it from
  **Past runs**.
- The server only accepts connections from this computer (`127.0.0.1`).

## Tests

```bash
npm test
```

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to set up, run the tests and send a change.

## License

MIT. See [LICENSE](LICENSE).
