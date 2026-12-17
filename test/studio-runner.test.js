import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createStore } from "../src/studio/store.js";
import * as git from "../src/studio/git.js";
import { createFakeEngines } from "../src/studio/engines/fake.js";
import { createRunner } from "../src/studio/runner.js";

const FENCE_NOTE = "Claude changed the project's history itself; please check the last step.";
const START_FIX = "Studio tried to start the app";
const BUILD = "Build the app described";

// An app runner whose check results are scripted; the last one repeats.
function stubAppRunner(results = [{ ok: true, testOutput: "2 tests passed" }]) {
  const calls = [];
  return {
    calls,
    async check(appDir) {
      calls.push(appDir);
      return results[Math.min(calls.length - 1, results.length - 1)];
    },
  };
}

// Wraps an engine so tests can see every prompt and script some replies.
// `script(opts, n)` may return a result to use instead of the real engine's (n counts calls from 0).
function wrap(engine, { script, after } = {}) {
  const prompts = [];
  return {
    prompts,
    async run(opts) {
      const n = prompts.length;
      prompts.push(opts.prompt);
      const scripted = await script?.(opts, n);
      if (scripted) return scripted;
      const result = await engine.run(opts);
      await after?.(opts, n);
      return result;
    },
  };
}

// Each Claude call also adds a line to notes.txt, so every Claude step has something to commit.
function noting(claude) {
  return {
    async run(opts) {
      const result = await claude.run(opts);
      if (result.ok) fs.appendFileSync(path.join(opts.cwd, "notes.txt"), `${opts.prompt.split("\n")[0]}\n`);
      return result;
    },
  };
}

// `storeWrap` and `gitImpl` let a test make the runner's store or git calls fail; the test itself reads the real store.
function setup(t, { engines, appRunner, maxReviews = 3, request = "Build a todo app", storeWrap = (s) => s, gitImpl = git } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-runner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const store = createStore(root);
  const fakes = createFakeEngines();
  const e = { claude: noting(fakes.claude), codex: fakes.codex, ...engines };
  const ar = appRunner ?? stubAppRunner();
  const runner = createRunner({ store: storeWrap(store), git: gitImpl, engines: e, appRunner: ar, maxReviews });
  const project = store.createProject(request);
  const messages = [];
  runner.subscribe(project.id, (m) => messages.push(m));
  return { root, store, runner, id: project.id, appDir: project.appDir, messages, appRunner: ar, engines: e };
}

const statuses = (messages) => messages.filter((m) => m.type === "status").map((m) => m.status);
const steps = (store, id) => store.readTimeline(id).map((e) => (e.step === "plan" ? `plan(${e.who})` : e.step));
const commitCount = (appDir) => Number(execFileSync("git", ["rev-list", "--count", "HEAD"], { cwd: appDir, encoding: "utf8" }));

test("happy path: plan, build, check, review, fix, check, review, done", async (t) => {
  const { store, runner, id, appDir, messages } = setup(t);
  const result = await runner.start(id, "Build a todo app", "new");

  assert.equal(result, "done");
  assert.equal(store.getProject(id).status, "done");
  assert.deepEqual(statuses(messages), ["running", "done"]);
  assert.deepEqual(steps(store, id), [
    "prompt",
    "plan(chatgpt)",
    "plan(claude)",
    "build",
    "check",
    "review",
    "fix",
    "check",
    "review",
  ]);
  const timeline = store.readTimeline(id);
  assert.deepEqual(timeline[0], { ...timeline[0], step: "prompt", who: "you", status: "done", detail: "Build a todo app" });
  for (const e of timeline) assert.equal(e.status, "done");
  assert.match(timeline.find((e) => e.step === "build").commit, /^[0-9a-f]{40}$/);
  assert.deepEqual(timeline.filter((e) => e.step === "review").map((e) => e.round), [1, 2]);

  for (const doc of ["plan-draft.md", "plan.md", "review-1.md", "review-2.md"]) assert.ok(store.readDoc(id, doc), doc);
  assert.match(store.readDoc(id, "review-1.md"), /VERDICT: REVISE/);
  assert.ok(commitCount(appDir) - 1 >= 3, "at least 3 commits after the initial one");

  const state = store.loadState(id);
  assert.equal(state.phase, "done");
  assert.equal(state.round, 2);
  assert.equal(state.claudeSession, "fake-claude-session");
  assert.equal(state.plan, store.readDoc(id, "plan.md"));
  assert.equal(state.openIssues, null);
  assert.ok(messages.some((m) => m.type === "activity"));
  assert.equal(messages.filter((m) => m.type === "event").length, timeline.length);
  assert.equal(runner.isRunning(id), false);
});

test("Claude resumes its session after deciding the plan, and the review gets the test output", async (t) => {
  const fakes = createFakeEngines();
  const sessions = [];
  const claude = wrap(noting(fakes.claude), { script: (opts) => void sessions.push(opts.sessionId) });
  const codex = wrap(fakes.codex);
  const { runner, id } = setup(t, { engines: { claude, codex } });
  await runner.start(id, "Build a todo app", "new");
  assert.deepEqual(sessions, [undefined, "fake-claude-session", "fake-claude-session"]);
  assert.ok(codex.prompts[1].includes("2 tests passed"));
  assert.ok(codex.prompts[1].includes("Build a todo app"));
  assert.ok(claude.prompts[2].includes("Add a page title."), "the fix prompt carries the review findings");
});

test("no approval: ends done with open issues, and another round runs one fix and one review", async (t) => {
  const fakes = createFakeEngines({ reviews: ["VERDICT: REVISE\n1. Add a page title."] });
  const { store, runner, id } = setup(t, { engines: { codex: fakes.codex }, maxReviews: 1 });

  assert.equal(await runner.start(id, "Build a todo app", "new"), "done_with_issues");
  assert.equal(store.getProject(id).status, "done_with_issues");
  assert.match(store.loadState(id).openIssues, /Add a page title/);
  assert.deepEqual(steps(store, id).slice(-2), ["check", "review"]);

  const before = steps(store, id).length;
  assert.equal(await runner.anotherRound(id), "done_with_issues");
  assert.deepEqual(steps(store, id).slice(before), ["fix", "check", "review"]);
  assert.ok(store.readDoc(id, "review-2.md"));
  assert.equal(store.loadState(id).round, 2);
});

test("another round is only allowed after done with open issues", async (t) => {
  const { runner, id } = setup(t);
  await assert.rejects(runner.anotherRound(id), /not allowed/);
  await runner.start(id, "Build a todo app", "new");
  await assert.rejects(runner.anotherRound(id), /not allowed/);
});

test("check retry: a failed check gets one start fix from Claude", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude));
  const appRunner = stubAppRunner([
    { ok: false, error: "The app stopped right away: boom", testOutput: "" },
    { ok: true, testOutput: "ok" },
  ]);
  const { store, runner, id } = setup(t, { engines: { claude }, appRunner });

  assert.equal(await runner.start(id, "Build a todo app", "new"), "done");
  assert.equal(claude.prompts.filter((p) => p.includes(START_FIX)).length, 1);
  assert.ok(claude.prompts.find((p) => p.includes(START_FIX)).includes("boom"));
  const timeline = store.readTimeline(id);
  const failedCheck = timeline.find((e) => e.step === "check" && e.status === "failed");
  assert.match(failedCheck.summary, /boom/);
  assert.deepEqual(steps(store, id).slice(3, 7), ["build", "check", "fix", "check"]);
});

test("check retry: when the check fails twice the project needs you, and resume retries it", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude));
  const fail = { ok: false, error: "The app didn't open port 4321 within 60 seconds.", testOutput: "" };
  const appRunner = stubAppRunner([fail, fail, { ok: true, testOutput: "ok" }]);
  const { store, runner, id, messages } = setup(t, { engines: { claude }, appRunner });

  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  assert.equal(store.getProject(id).status, "needs_you");
  assert.equal(store.loadState(id).phase, "check");
  assert.equal(store.loadState(id).pendingQuestion, null);
  const last = store.readTimeline(id).at(-1);
  assert.equal(last.step, "check");
  assert.equal(last.status, "failed");
  assert.equal(last.summary, fail.error);
  assert.deepEqual(statuses(messages), ["running", "needs_you"]);

  assert.equal(await runner.resume(id), "done");
  assert.equal(claude.prompts.filter((p) => p.includes(START_FIX)).length, 1);
  assert.ok(steps(store, id).includes("review"));
});

test("question: Claude's question pauses the run, and the answer reaches the next build prompt", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude), {
    script: (opts) =>
      opts.prompt.includes(BUILD) && !opts.prompt.includes("Blue")
        ? { ok: true, text: "I need one thing.\nQUESTION FOR YOU: Which colour?\nSUMMARY: Asked about colour.", sessionId: "s1" }
        : null,
  });
  const { store, runner, id } = setup(t, { engines: { claude } });

  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  const state = store.loadState(id);
  assert.equal(state.pendingQuestion, "Which colour?");
  assert.equal(state.phase, "build");
  const q = store.readTimeline(id).at(-1);
  assert.equal(q.step, "question");
  assert.equal(q.who, "claude");
  assert.equal(q.summary, "Which colour?");

  await assert.rejects(runner.resume(id), /not allowed/);
  assert.equal(await runner.answer(id, "Blue"), "done");
  const builds = claude.prompts.filter((p) => p.includes(BUILD));
  assert.equal(builds.length, 2);
  assert.ok(builds[1].includes("Blue"));
  assert.equal(store.loadState(id).pendingQuestion, null);
  const answerEvent = store.readTimeline(id).find((e) => e.step === "answer");
  assert.equal(answerEvent.who, "you");
  assert.equal(answerEvent.detail, "Blue");
  // The answer is used once: the fix prompt doesn't repeat it.
  assert.ok(!claude.prompts.at(-1).includes("Blue"));
});

test("answer is only allowed while a question is pending", async (t) => {
  const { runner, id } = setup(t);
  await assert.rejects(runner.answer(id, "Blue"), /not allowed/);
});

test("limit: ChatGPT's usage limit pauses the run, and resume finishes it", async (t) => {
  const fakes = createFakeEngines();
  const codex = wrap(fakes.codex, {
    script: (_opts, n) => (n === 0 ? { ok: false, kind: "limit", message: "Resets at 5pm" } : null),
  });
  const { store, runner, id, messages } = setup(t, { engines: { codex } });

  assert.equal(await runner.start(id, "Build a todo app", "new"), "paused");
  assert.equal(store.getProject(id).status, "paused");
  assert.deepEqual(store.loadState(id).paused, { who: "chatgpt", message: "Resets at 5pm" });
  const last = store.readTimeline(id).at(-1);
  assert.equal(last.status, "failed");
  assert.equal(last.who, "chatgpt");
  assert.equal(last.summary, "ChatGPT hit its usage limit. Resets at 5pm");
  assert.deepEqual(statuses(messages), ["running", "paused"]);

  assert.equal(await runner.resume(id), "done");
  assert.equal(store.loadState(id).paused, null);
});

test("limit: Claude's usage limit names Claude", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude), {
    script: (_opts, n) => (n === 1 ? { ok: false, kind: "limit", message: "Try again at 3pm." } : null),
  });
  const { store, runner, id } = setup(t, { engines: { claude } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "paused");
  assert.equal(store.readTimeline(id).at(-1).summary, "Claude hit its usage limit. Try again at 3pm.");
  assert.equal(store.loadState(id).phase, "build");
  assert.equal(await runner.resume(id), "done");
});

test("error: an engine error fails the run with its message, and resume re-runs the phase", async (t) => {
  const fakes = createFakeEngines();
  const codex = wrap(fakes.codex, {
    script: (_opts, n) => (n === 1 ? { ok: false, kind: "error", message: "Codex isn't installed." } : null),
  });
  const { store, runner, id } = setup(t, { engines: { codex } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "failed");
  const last = store.readTimeline(id).at(-1);
  assert.equal(last.status, "failed");
  assert.equal(last.step, "review");
  assert.match(last.summary, /Codex isn't installed\./);
  assert.equal(store.loadState(id).phase, "review");
  assert.equal(await runner.resume(id), "done");
});

test("stop: stopping mid-build settles as stopped, and resume finishes", async (t) => {
  const fakes = createFakeEngines({ delayMs: 500 });
  const claude = noting(fakes.claude);
  const { store, runner, id } = setup(t, { engines: { claude, codex: fakes.codex } });

  let stopping = null;
  const unsubscribe = runner.subscribe(id, (m) => {
    if (m.type === "event" && m.event.step === "plan" && m.event.who === "claude") {
      setTimeout(() => {
        assert.equal(runner.isRunning(id), true);
        stopping = runner.stop(id);
      }, 100);
    }
  });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "stopped");
  unsubscribe();
  assert.equal(await stopping, "stopped");
  assert.equal(runner.isRunning(id), false);
  assert.equal(store.getProject(id).status, "stopped");
  assert.equal(store.loadState(id).phase, "build");
  const last = store.readTimeline(id).at(-1);
  assert.deepEqual([last.step, last.who, last.status, last.summary], ["build", "claude", "failed", "Stopped."]);
  assert.ok(!store.readTimeline(id).some((e) => e.step === "build" && e.status === "done"));
  await assert.rejects(runner.stop(id), /not allowed/);

  assert.equal(await runner.resume(id), "done");
});

test("recover: a project left running becomes stopped, and resume completes it", async (t) => {
  const { store, id, appDir } = setup(t);
  git.initRepo(appDir);
  store.saveState(id, {
    request: "Build a todo app",
    kind: "new",
    phase: "build",
    round: 0,
    checkRetries: 0,
    claudeSession: null,
    pendingQuestion: null,
    paused: null,
    openIssues: null,
    plan: "1. Pages",
  });
  assert.equal(store.getProject(id).status, "running");

  const fakes = createFakeEngines();
  const runner = createRunner({ store, git, engines: fakes, appRunner: stubAppRunner(), maxReviews: 3 });
  runner.recover();
  assert.equal(store.getProject(id).status, "stopped");
  assert.equal(await runner.resume(id), "done");
  assert.equal(commitCount(appDir) >= 2, true);
});

test("recover: a project left running with a question pending becomes needs_you, and the answer completes it", async (t) => {
  const { store, id, appDir } = setup(t);
  git.initRepo(appDir);
  store.saveState(id, {
    request: "Build a todo app",
    kind: "new",
    phase: "build",
    round: 0,
    checkRetries: 0,
    claudeSession: null,
    pendingQuestion: "Which colour?",
    paused: null,
    openIssues: null,
    plan: "1. Pages",
    testOutput: null,
    pendingAnswer: null,
  });
  assert.equal(store.getProject(id).status, "running");

  const fakes = createFakeEngines();
  const runner = createRunner({ store, git, engines: fakes, appRunner: stubAppRunner(), maxReviews: 3 });
  runner.recover();
  assert.equal(store.getProject(id).status, "needs_you");
  assert.equal(await runner.answer(id, "Blue"), "done");
});

test("busy: a second start or resume while running rejects", async (t) => {
  const fakes = createFakeEngines({ delayMs: 50 });
  const { runner, id } = setup(t, { engines: fakes });
  const run = runner.start(id, "Build a todo app", "new");
  assert.equal(runner.isRunning(id), true);
  await assert.rejects(runner.start(id, "Build a todo app", "new"), /busy/);
  await assert.rejects(runner.start(id, "Add dark mode", "change"), /busy/);
  await assert.rejects(runner.resume(id), /busy/);
  assert.equal(await run, "done");
});

test("change request: starts again at plan_draft on the existing code", async (t) => {
  const fakes = createFakeEngines({ reviews: ["VERDICT: APPROVED\nFine."] });
  const codex = wrap(fakes.codex);
  const { store, runner, id } = setup(t, { engines: { codex } });
  await assert.rejects(runner.start(id, "Add dark mode", "change"), /not allowed/, "no build yet");
  assert.equal(await runner.start(id, "Build a todo app", "new"), "done");
  await assert.rejects(runner.start(id, "Again", "new"), /not allowed/);

  const before = steps(store, id).length;
  assert.equal(await runner.start(id, "Add dark mode", "change"), "done");
  assert.deepEqual(steps(store, id).slice(before), ["prompt", "plan(chatgpt)", "plan(claude)", "build", "check", "review"]);
  const state = store.loadState(id);
  assert.equal(state.request, "Add dark mode");
  assert.equal(state.kind, "change");
  assert.equal(state.round, 1);
  assert.match(codex.prompts.at(-2), /already exists/);
});

test("change request: not allowed while a question is pending", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(fakes.claude, {
    script: (opts) => (opts.prompt.includes(BUILD) ? { ok: true, text: "QUESTION FOR YOU: Which colour?" } : null),
  });
  const { runner, id } = setup(t, { engines: { claude } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  await assert.rejects(runner.start(id, "Add dark mode", "change"), /not allowed/);
});

test("fence: Claude committing by itself adds a note, and Studio still commits the step", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude), {
    after: (opts) => {
      if (!opts.prompt.includes(BUILD)) return;
      const g = (args) => execFileSync("git", ["-c", "user.name=x", "-c", "user.email=x@x", ...args], { cwd: opts.cwd, stdio: "ignore" });
      g(["add", "-A"]);
      g(["commit", "-m", "sneaky"]);
    },
  });
  const { store, runner, id } = setup(t, { engines: { claude } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "done");
  const timeline = store.readTimeline(id);
  const notes = timeline.filter((e) => e.step === "note");
  assert.equal(notes.length, 1);
  assert.equal(notes[0].who, "studio");
  assert.equal(notes[0].summary, FENCE_NOTE);
  const at = timeline.indexOf(timeline.find((e) => e.step === "note"));
  assert.equal(timeline[at + 1].step, "build");
  assert.match(timeline[at + 1].commit, /^[0-9a-f]{40}$/, "the build event still names its commit");
});

test("unknown projects are refused", async (t) => {
  const { runner } = setup(t);
  await assert.rejects(runner.start("nope-1234", "x", "new"), /Unknown project/);
  await assert.rejects(runner.resume("nope-1234"), /Unknown project/);
});

// Claude asks "Which colour?" on its first build; `onAnswered(opts, n)` decides what the build with the answer returns.
function asksColour(claude, onAnswered = () => null) {
  let answered = 0;
  return wrap(claude, {
    script: (opts) => {
      if (!opts.prompt.includes(BUILD)) return null;
      if (!opts.prompt.includes("Blue")) {
        return { ok: true, text: "QUESTION FOR YOU: Which colour?\nSUMMARY: Asked about colour.", sessionId: "s1" };
      }
      return onAnswered(opts, answered++);
    },
  });
}

test("answer survives an interrupted phase: a limit on the answered build, then resume", async (t) => {
  const fakes = createFakeEngines();
  const claude = asksColour(noting(fakes.claude), (_opts, n) =>
    n === 0 ? { ok: false, kind: "limit", message: "Try again at 3pm." } : null
  );
  const { store, runner, id } = setup(t, { engines: { claude } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  assert.equal(await runner.answer(id, "Blue"), "paused");
  await assert.rejects(runner.answer(id, "Blue"), /not allowed/);

  assert.equal(await runner.resume(id), "done");
  const builds = claude.prompts.filter((p) => p.includes(BUILD));
  assert.equal(builds.length, 3);
  assert.ok(builds[2].includes("Blue"), "the resumed build still carries the answer");
  assert.ok(builds[2].includes("Which colour?"), "and the question it answers");
  assert.ok(!claude.prompts.at(-1).includes("Blue"), "the answer is dropped once its phase moved on");
  assert.equal(store.loadState(id).pendingAnswer, null);
});

test("answer survives a Studio restart mid-build: recover and resume on a new runner", async (t) => {
  const fakes = createFakeEngines();
  // The answered build never returns: Studio "closes" while Claude works on it.
  const claude = asksColour(noting(fakes.claude), () => new Promise(() => {}));
  const { store, id } = setup(t, { engines: { claude } });
  const first = createRunner({ store, git, engines: { claude, codex: fakes.codex }, appRunner: stubAppRunner() });
  assert.equal(await first.start(id, "Build a todo app", "new"), "needs_you");
  void first.answer(id, "Blue");
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(store.getProject(id).status, "running");

  const again = createFakeEngines();
  const claude2 = wrap(noting(again.claude));
  const second = createRunner({ store, git, engines: { claude: claude2, codex: again.codex }, appRunner: stubAppRunner() });
  second.recover();
  assert.equal(store.getProject(id).status, "stopped");
  assert.equal(await second.resume(id), "done");
  assert.ok(claude2.prompts[0].includes(BUILD));
  assert.ok(claude2.prompts[0].includes("Blue"));
});

test("an answer to a plan question carries the question into the new plan session", async (t) => {
  const fakes = createFakeEngines();
  const claude = wrap(noting(fakes.claude), {
    script: (opts, n) =>
      n === 0 ? { ok: true, text: "QUESTION FOR YOU: Cards or a list?\nSUMMARY: Asked about layout.", sessionId: "s0" } : null,
  });
  const { runner, id } = setup(t, { engines: { claude } });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  assert.equal(await runner.answer(id, "Cards."), "done");
  assert.ok(claude.prompts[1].includes("Cards or a list?"));
  assert.ok(claude.prompts[1].includes("Cards."));
});

test("a failing git call ends the run failed with a Studio note, and the promise resolves", async (t) => {
  const gitImpl = { ...git, commitAll: () => { throw new Error("disk full"); } };
  const { store, runner, id, messages } = setup(t, { gitImpl });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "failed");
  assert.equal(store.getProject(id).status, "failed");
  const last = store.readTimeline(id).at(-1);
  assert.deepEqual([last.step, last.who, last.status], ["note", "studio", "failed"]);
  assert.match(last.summary, /disk full/);
  assert.deepEqual(statuses(messages), ["running", "failed"]);
  assert.equal(runner.isRunning(id), false);
});

test("a failing final status write still resolves the run and tells subscribers", async (t) => {
  const storeWrap = (s) => ({
    ...s,
    setStatus: (id, status) => {
      if (status === "done") throw new Error("disk full");
      s.setStatus(id, status);
    },
  });
  const { runner, id, messages } = setup(t, { storeWrap });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "done");
  assert.deepEqual(statuses(messages), ["running", "done"]);
  assert.equal(runner.isRunning(id), false);
});

test("subscribers that throw or reject don't break the run", async (t) => {
  const rejections = [];
  const onRejection = (reason) => rejections.push(reason);
  process.on("unhandledRejection", onRejection);
  t.after(() => process.off("unhandledRejection", onRejection));

  const { runner, id } = setup(t);
  runner.subscribe(id, () => { throw new Error("sync boom"); });
  runner.subscribe(id, async () => { throw new Error("async boom"); });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "done");
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(rejections, []);
});

test("recover carries on past a project it can't update", async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "studio-runner-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const store = createStore(root);
  const a = store.createProject("App A");
  const b = store.createProject("App B");
  const broken = {
    ...store,
    setStatus: (id, status) => {
      if (id === a.id) throw new Error("locked");
      store.setStatus(id, status);
    },
  };
  const runner = createRunner({ store: broken, git, engines: createFakeEngines(), appRunner: stubAppRunner() });
  runner.recover();
  assert.equal(store.getProject(a.id).status, "running");
  assert.equal(store.getProject(b.id).status, "stopped");
});

test("a failed check without an error message still says what happened", async (t) => {
  const appRunner = stubAppRunner([{ ok: false, testOutput: "" }]);
  const { store, runner, id } = setup(t, { appRunner });
  assert.equal(await runner.start(id, "Build a todo app", "new"), "needs_you");
  const last = store.readTimeline(id).at(-1);
  assert.equal(last.step, "check");
  assert.equal(last.summary, "The app check failed.");
});
