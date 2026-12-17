# Super-duet Studio: design

Date: 2026-12-17. Status: draft for the owner's approval. Safety level chosen by the owner: simple safety fence.

## Intent

The owner pays for a Claude plan and a ChatGPT Plus subscription, and has no
API credit for either. They want one clean, professional workspace on their
own computer. They type a single prompt ("build me a booking app for my
salon") and Claude and ChatGPT build the app together, until they hand back
a working app. Every project, prompt, conversation and file is kept, so the
owner can come back later and ask for changes.

Why this shape: neither subscription can be called from a web page. Each one
can be used from its own coding tool on the owner's computer: Claude Code,
signed in with the Claude plan, and Codex, OpenAI's coding tool, signed in
with ChatGPT. Studio is a quiet local web interface that drives those two
tools. It needs no API keys and has no per-use charges, only each plan's
usage limits.

## Goals

- One prompt in, a working web app out, with no terminal for the owner after
  the one-time setup.
- The two AIs really work together, with these roles:
  - **Plan:** ChatGPT (Codex) drafts a plan. Claude decides on it and writes
    the final plan.
  - **Build:** Claude (Claude Code) writes the app and runs it to check it.
  - **Review:** ChatGPT (Codex) reads the code, runs it or its tests, and
    reports problems with a clear verdict.
  - **Fix:** Claude fixes the problems. Review and fix repeat until ChatGPT
    approves, up to 3 review rounds by default (`STUDIO_MAX_REVIEWS`).
- Follow-up prompts on an existing project ("add online payments") run the
  same plan → build → review → fix loop on the existing code.
- Everything is saved:
  - each project's code, with every step committed to the project's own git
    history;
  - the full timeline of what each AI said and did;
  - the prompts the owner gave.
- **When it's done:** an "Open app" button runs the app and opens it in the
  browser. There are also "Files" (browse and read the code) and "Download"
  (a zip of the app).
- **Questions:** when an AI truly needs the owner's decision, the run pauses
  and shows the question. The owner answers, and the run continues.
- **Stop:** the owner can stop a run at any time. Work done so far is kept.
- **Usage limits:** when either plan's limit is hit, the run pauses with a
  plain message (which AI, and when it resets if the tool says). It shows a
  Resume button and loses no work.
- **Setup check:** on first open, Studio checks that both tools are
  installed and signed in. If not, it shows the exact steps, in plain words,
  for the owner's system.
- **Platforms:** works on Windows, macOS and Linux. The owner uses Windows.

## The interface

Quiet, neutral and professional. It has one accent colour, the system font,
no chat bubbles, no emojis and no decorative clutter. Each step of the
timeline is one line, and a line expands to show the detail.

```
┌──────────────┬───────────────────────────────────────────┐
│ Projects     │  Salon booking app                        │
│              │                                           │
│ + New        │  ✓ Plan     ChatGPT proposed · Claude ok  │
│ Salon app  • │  ✓ Build    Claude wrote 14 files         │
│ Invoices     │  ● Review   ChatGPT testing…              │
│              │                                           │
│              │  [ Open app ]  [ Files ]  [ Download ]    │
│              │  ┌─────────────────────────────────────┐  │
│              │  │ Ask for a change…                   │  │
└──────────────┴───────────────────────────────────────────┘
```

- **New project:** a single large prompt box and a Build button.
- **While running:** the current step shows a short live line of what the AI
  is doing ("Writing booking form…"), plus a Stop button.
- **Timeline lines:** each line shows the step, who did it and a one-line
  result. Expanded, it shows the plan, the review findings and what Claude
  changed in reply. The summary is written by the AIs themselves; it is not
  raw tool output.
- **Project list:** newest first, with a status dot (running, needs you,
  done, stopped, failed).

## Non-goals

- Phone-store apps, desktop apps or games that need special tooling. It
  builds web apps that run on the owner's computer.
- Putting apps online (hosting or deployment).
- Accounts, several users, or access from other computers.
- API keys or per-use billing of any kind.
- Replacing Duet or boss mode. Both stay as they are.

## Anti-goals

- Clutter, filler text, or showing raw logs by default.
- An AI changing anything outside the project's folder, or pushing,
  publishing or installing things system-wide.
- Losing work: every step is committed, and a failed or stopped run leaves
  the last good state in place.
- Silent failures. Every failure says plainly what happened and what the
  owner can do.

## Constraints

- Runs locally only, served on `127.0.0.1` with the same Host-header check
  as Duet.
- Uses the owner's installed `claude` CLI (`claude -p` with
  `--output-format stream-json`, `--resume`) and `codex` CLI (`codex exec`,
  including its JSON output and sandbox options), each signed in with the
  owner's subscription. Studio never stores credentials.
- Each AI runs with its working folder set to the project's app folder.
  Write access stays inside that folder:
  - Claude Code uses accept-edits mode plus a short allowlist of commands
    (node/npm/npx/git and the app's own test or start commands).
  - **Safety level (owner's choice): the simple safety fence.** It is best
    effort, not airtight:
    - the command allowlist;
    - firm instructions to stay inside `app/`;
    - after each step, Studio checks the project's git state and flags
      anything unexpected;
    - every step is committed, so the owner can undo it.

    No WSL or container is used.
  - Codex runs read-only and never writes files. Studio saves its plans and
    reviews itself. For the review, Studio runs the app's own test and start
    commands and gives Codex the results. This also avoids depending on
    Codex's write sandbox, which may be unreliable on native Windows.
- Built on the existing Super-duet stack: Node 22, Express, plain
  HTML/CSS/JS, `node:test`. There is no build step.
- The real CLIs can't run in CI. Each tool sits behind an adapter with a
  fake used in tests, and `--mock` runs Studio with fake AIs for demos.

## Approaches

1. **A local web app that drives Claude Code and Codex (picked).** This is
   the only way both subscriptions can be used without API keys. The owner
   gets a browser interface and never sees a terminal.
2. *A desktop app (Electron) wrapping the same thing.* This would add an
   installer and an icon, but it means much more to build and maintain, and
   gives no gain in what it can do. It could come later.
3. *A hosted website.* This is ruled out: hosted servers can't use either
   subscription.

## Decisions (my calls, stated to the owner)

- **Where it lives:** Studio lives in the Super-duet repo. `npm start` opens
  Studio, and Duet moves to `/duet`.
- **Where projects live:** a `Super-duet Projects` folder in the owner's
  home folder (`STUDIO_DIR` to change it). Each project has `app/` (the
  code, with its own git) and `studio/` (timeline, prompts, plans and
  reviews as JSON and Markdown files).
- **What the AIs must leave behind:** the build instructions require a
  `studio.json` in `app/` with the app's start command and port. Claude must
  also leave a short README in the app.
- **How the review verdict works:** ChatGPT's review starts with a verdict
  line (`VERDICT: APPROVED` or `VERDICT: REVISE`), the same rule Duet uses.
  Anything unclear counts as revise.
- **What "Open app" does:** it starts the app with its start command, waits
  for the port, opens it, and stops it when Studio stops.
- **What can be built:** Node.js web apps only. Storage is file-based (JSON
  files or SQLite through an npm package), so there are no database servers
  to install. `npm install` may fetch packages from the internet into the
  app's folder; nothing is installed system-wide.
- **Paused runs survive a restart.** A run's state is saved to disk after
  every step: current step, review round, each tool's session id for
  resuming, and any pending question. When Studio opens, a paused run shows
  "Resume" and continues where it stopped. A run that was mid-step when
  Studio closed is shown as stopped at its last committed step.
- **When review rounds run out:**
  - If ChatGPT still says REVISE after the last round, the project ends as
    "Done, with open issues". The open issues are listed, with a one-click
    "Another round".
  - Before any project counts as done, Studio checks for itself that the app
    starts and its port answers.
  - If `studio.json` is missing or the app won't start, Claude gets one more
    try to fix it. If it still won't start, the project shows "Needs you",
    with the error in plain words and "Try again".

## Left to the builder

- Exact prompts for each step, timeline file format, and route names.
- Exact command allowlist and CLI flags for each tool and platform,
  including how child processes are spawned on Windows.
- How live progress lines are drawn from each tool's JSON stream.
- Visual details within the stated look.
