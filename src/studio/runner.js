// The build runner: drives plan → build → check → review → fix for one project at a time,
// saving its state after every phase change so a run can be resumed after a pause, a stop or a restart.
import fs from "node:fs";
import path from "node:path";
import { parseReview } from "../prompts.js";
import { clip } from "./engines/result.js";
import {
  planDraftPrompt,
  planDecidePrompt,
  buildPrompt,
  fixPrompt,
  startFixPrompt,
  reviewPrompt,
  parseSummary,
  parseQuestion,
} from "./prompts.js";

const FENCE_NOTE = "Claude changed the project's history itself; please check the last step.";
const STARTED_NOTE = "Studio started the app with the command in studio.json, and it answered on its port.";
const NAMES = { claude: "Claude", chatgpt: "ChatGPT" };
// The timeline step and who works in each phase, for a run stopped between steps.
const PHASE_STEP = {
  plan_draft: ["plan", "chatgpt"],
  plan_decide: ["plan", "claude"],
  build: ["build", "claude"],
  check: ["check", "studio"],
  review: ["review", "chatgpt"],
  fix: ["fix", "claude"],
};
const RESUMABLE = ["paused", "failed", "stopped", "needs_you"];

const busy = () => new Error("busy");
const notAllowed = () => new Error("not allowed");

function freshState(request, kind) {
  return {
    request,
    kind,
    phase: "plan_draft",
    round: 0,
    checkRetries: 0,
    claudeSession: null,
    pendingQuestion: null,
    paused: null,
    openIssues: null,
    plan: null,
    testOutput: null,
    pendingAnswer: null,
  };
}

// The first line of a review's findings, without its list marker.
function firstFinding(feedback) {
  return parseSummary(feedback).replace(/^[-*\d.)\s]+/, "");
}

export function createRunner({ store, git, engines, appRunner, maxReviews = 3 }) {
  const runs = new Map(); // id -> { controller, promise }
  const listeners = new Map(); // id -> Set of callbacks

  function emit(id, message) {
    for (const fn of listeners.get(id) ?? []) {
      // A broken listener, sync or async, must not break the run.
      try {
        const result = fn(message);
        if (typeof result?.then === "function") result.then(undefined, () => {});
      } catch {
        // ignored, as above
      }
    }
  }

  function log(id, event) {
    const stored = store.appendEvent(id, event);
    emit(id, { type: "event", event: stored });
    return stored;
  }

  function setStatus(id, status) {
    store.setStatus(id, status);
    emit(id, { type: "status", status });
  }

  function project(id) {
    const p = store.getProject(id);
    if (!p) throw new Error(`Unknown project: ${id}`);
    return p;
  }

  // Runs one phase after another until the run halts, and returns the status it halts with.
  async function drive(id, signal) {
    const { appDir } = store.paths(id);
    if (!fs.existsSync(path.join(appDir, ".git"))) git.initRepo(appDir);

    let state = store.loadState(id);
    const save = (changes) => {
      state = { ...state, ...changes };
      store.saveState(id, state);
    };
    const onActivity = (text) => emit(id, { type: "activity", text });

    // Logs a failed engine call and returns the status the run halts with.
    function halt(who, step, result) {
      const name = NAMES[who];
      if (result.kind === "limit") {
        save({ paused: { who, message: result.message } });
        log(id, { step, who, status: "failed", summary: `${name} hit its usage limit. ${result.message ?? ""}`.trim() });
        return "paused";
      }
      if (result.kind === "stopped") {
        log(id, { step, who, status: "failed", summary: "Stopped." });
        return "stopped";
      }
      log(id, { step, who, status: "failed", summary: clip(`${name} ran into a problem: ${result.message}`, 300), detail: result.message });
      return "failed";
    }

    function codex(prompt) {
      return engines.codex.run({ prompt, cwd: appDir, signal, onActivity });
    }

    // One Claude step with the fence: flag a moved HEAD, then commit whatever Claude changed.
    // Returns { text } on success, or { halt: status }.
    async function claudeStep(step, prompt, { newSession = false } = {}) {
      const before = git.head(appDir);
      const sessionId = newSession ? undefined : (state.claudeSession ?? undefined);
      const result = await engines.claude.run({ prompt, cwd: appDir, signal, onActivity, sessionId });
      const after = git.head(appDir);
      const moved = after !== before;
      if (moved) log(id, { step: "note", who: "studio", status: "done", summary: FENCE_NOTE });
      if (!result.ok) return { halt: halt("claude", step, result) };

      if (result.sessionId) save({ claudeSession: result.sessionId });
      const summary = parseSummary(result.text) || "Finished the step.";
      const commit = git.commitAll(appDir, `${step}: ${summary}`) ?? (moved ? after : null);
      const withCommit = commit ? { commit } : {};
      const question = parseQuestion(result.text);
      if (question) {
        save({ pendingQuestion: question, pendingAnswer: null });
        log(id, { step: "question", who: "claude", status: "done", summary: clip(question, 300), detail: result.text, ...withCommit });
        return { halt: "needs_you" };
      }
      log(id, { step, who: "claude", status: "done", summary, detail: result.text, ...withCommit });
      return { text: result.text };
    }

    // Each phase returns a status to halt with, or null once it has moved the run on.
    const phases = {
      async plan_draft() {
        onActivity("ChatGPT is drafting a plan");
        const result = await codex(planDraftPrompt({ request: state.request, kind: state.kind }));
        if (!result.ok) return halt("chatgpt", "plan", result);
        store.saveDoc(id, "plan-draft.md", result.text);
        log(id, { step: "plan", who: "chatgpt", status: "done", summary: "Proposed a plan.", detail: result.text });
        save({ phase: "plan_decide" });
        return null;
      },

      async plan_decide(ownerAnswer) {
        onActivity("Claude is deciding on the plan");
        const draft = store.readDoc(id, "plan-draft.md") ?? "";
        const step = await claudeStep("plan", planDecidePrompt({ request: state.request, draft, answer: ownerAnswer }), {
          newSession: true,
        });
        if (step.halt) return step.halt;
        store.saveDoc(id, "plan.md", step.text);
        save({ plan: step.text, phase: "build" });
        return null;
      },

      async build(ownerAnswer) {
        onActivity("Claude is building the app");
        const step = await claudeStep("build", buildPrompt({ plan: state.plan, answer: ownerAnswer }));
        if (step.halt) return step.halt;
        save({ phase: "check" });
        return null;
      },

      async check(ownerAnswer) {
        onActivity("Studio is checking that the app starts");
        let result;
        try {
          result = await appRunner.check(appDir);
        } catch (err) {
          result = { ok: false, error: `Studio couldn't check the app: ${err.message}`, testOutput: "" };
        }
        const detail = result.testOutput ? { detail: result.testOutput } : {};
        if (result.ok) {
          log(id, { step: "check", who: "studio", status: "done", summary: "The app starts and answers on its port.", ...detail });
          const testOutput = [result.testOutput, STARTED_NOTE].filter(Boolean).join("\n\n");
          save({ phase: "review", round: state.round + 1, checkRetries: 0, testOutput });
          return null;
        }
        const error = result.error || "The app check failed.";
        log(id, { step: "check", who: "studio", status: "failed", summary: error, ...detail });
        if (state.checkRetries >= 1) return "needs_you";
        onActivity("Claude is fixing the app's start");
        const step = await claudeStep("fix", startFixPrompt({ error, answer: ownerAnswer }));
        if (step.halt) return step.halt;
        // Counted only once the fix is in, so an interrupted fix gets its try again on resume.
        save({ checkRetries: state.checkRetries + 1 });
        return null;
      },

      async review() {
        const round = state.round;
        onActivity("ChatGPT is reviewing the app");
        const result = await codex(reviewPrompt({ request: state.request, plan: state.plan, testOutput: state.testOutput }));
        if (!result.ok) return halt("chatgpt", "review", result);
        store.saveDoc(id, `review-${round}.md`, result.text);
        const { approved, feedback } = parseReview(result.text);
        const first = firstFinding(feedback);
        const summary = approved
          ? first ? `Approved: ${first}` : "Approved."
          : first ? `Asked for changes: ${first}` : "Asked for changes.";
        log(id, { step: "review", who: "chatgpt", status: "done", summary, detail: result.text, round });
        if (approved) {
          save({ phase: "done", openIssues: null });
          return "done";
        }
        const openIssues = feedback || result.text;
        if (round < maxReviews) {
          save({ phase: "fix", openIssues });
          return null;
        }
        save({ phase: "done", openIssues });
        return "done_with_issues";
      },

      async fix(ownerAnswer) {
        onActivity("Claude is fixing the review findings");
        const step = await claudeStep("fix", fixPrompt({ feedback: state.openIssues, answer: ownerAnswer }));
        if (step.halt) return step.halt;
        save({ phase: "check" });
        return null;
      },
    };

    for (;;) {
      if (state.phase === "done") return state.openIssues ? "done_with_issues" : "done";
      if (signal.aborted) {
        const [step, who] = PHASE_STEP[state.phase];
        log(id, { step, who, status: "failed", summary: "Stopped." });
        return "stopped";
      }
      // The owner's answer stays in state until the phase that asked moves on or asks again,
      // so a limit, a stop or a restart mid-phase doesn't lose it. The question goes with it,
      // because the plan step starts a new Claude session that never saw it.
      const pending = state.pendingAnswer;
      const ownerAnswer = pending ? `Your question: ${pending.question}\n\nThe owner's answer: ${pending.text}` : undefined;
      const halted = await phases[state.phase](ownerAnswer);
      if (halted) return halted;
      if (state.pendingAnswer) save({ pendingAnswer: null });
    }
  }

  // Never rejects: start() and the rest may be fired and forgotten.
  async function settle(id, signal) {
    let status;
    try {
      status = await drive(id, signal);
    } catch (err) {
      status = "failed";
      try {
        log(id, { step: "note", who: "studio", status: "failed", summary: clip(`Studio ran into a problem: ${err.message}`, 300) });
      } catch {
        // the status below still tells the owner
      }
    } finally {
      runs.delete(id);
    }
    try {
      setStatus(id, status);
    } catch {
      // The disk still says running, which recover() turns into stopped at the next start.
      emit(id, { type: "status", status });
    }
    return status;
  }

  // Marks the project as running (before `prepare`, so a second call sees it busy), then runs it.
  function launch(id, prepare) {
    const run = { controller: new AbortController(), promise: null };
    runs.set(id, run);
    try {
      prepare();
      setStatus(id, "running");
    } catch (err) {
      runs.delete(id);
      throw err;
    }
    run.promise = settle(id, run.controller.signal);
    return run.promise;
  }

  async function start(id, request, kind) {
    project(id);
    if (runs.has(id)) throw busy();
    const state = store.loadState(id);
    if (typeof request !== "string" || !request.trim()) throw notAllowed();
    // A new build needs a fresh project; a change needs an earlier run and no question waiting.
    const allowed = kind === "new" ? !state : kind === "change" && state && !state.pendingQuestion;
    if (!allowed) throw notAllowed();
    return launch(id, () => {
      store.saveState(id, freshState(request, kind));
      log(id, { step: "prompt", who: "you", status: "done", summary: clip(request, 120), detail: request });
    });
  }

  async function answer(id, text) {
    const p = project(id);
    if (runs.has(id)) throw busy();
    const state = store.loadState(id);
    if (p.status !== "needs_you" || !state?.pendingQuestion) throw notAllowed();
    if (typeof text !== "string" || !text.trim()) throw notAllowed();
    return launch(id, () => {
      log(id, { step: "answer", who: "you", status: "done", summary: clip(text, 120), detail: text });
      store.saveState(id, { ...state, pendingQuestion: null, pendingAnswer: { question: state.pendingQuestion, text } });
    });
  }

  async function resume(id) {
    const p = project(id);
    if (runs.has(id)) throw busy();
    const state = store.loadState(id);
    if (!RESUMABLE.includes(p.status) || !state || state.pendingQuestion || state.phase === "done") throw notAllowed();
    return launch(id, () => store.saveState(id, { ...state, paused: null }));
  }

  async function stop(id) {
    project(id);
    const run = runs.get(id);
    if (!run) throw notAllowed();
    run.controller.abort();
    return run.promise;
  }

  async function anotherRound(id) {
    const p = project(id);
    if (runs.has(id)) throw busy();
    const state = store.loadState(id);
    if (p.status !== "done_with_issues" || !state?.openIssues) throw notAllowed();
    return launch(id, () => store.saveState(id, { ...state, phase: "fix", checkRetries: 0 }));
  }

  // At startup: a run that was mid-step when Studio closed is shown as stopped, unless it had
  // already asked the owner a question (Studio closed before it could say so): that one waits for the answer.
  function recover() {
    for (const p of store.listProjects()) {
      if (p.status !== "running" || runs.has(p.id)) continue;
      try {
        setStatus(p.id, store.loadState(p.id)?.pendingQuestion ? "needs_you" : "stopped");
      } catch {
        // one unreadable project must not keep the others from recovering
      }
    }
  }

  function subscribe(id, fn) {
    if (!listeners.has(id)) listeners.set(id, new Set());
    listeners.get(id).add(fn);
    return () => {
      const set = listeners.get(id);
      set?.delete(fn);
      if (set?.size === 0) listeners.delete(id);
    };
  }

  return { start, answer, resume, stop, anotherRound, recover, isRunning: (id) => runs.has(id), subscribe };
}
