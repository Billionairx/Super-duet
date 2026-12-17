// Step prompts for Studio. Codex plans and reviews (read-only); Claude decides, builds and fixes.

const CLAUDE_RULES = `## Rules
- Work only inside the current folder. Never read, create or change files outside it.
- Build a Node.js web app with file-based storage: JSON files, or SQLite through an npm package. No database servers.
- Install npm packages into this folder only. Never install anything globally.
- Keep a \`studio.json\` in this folder: {"start": "<command that starts the app>", "port": <a port between 4100 and 4999>, "test": "<optional test command>"}. The app must listen on process.env.PORT when it is set, otherwise on that port.
- Keep a short \`README.md\` that says what the app does and how to start it.
- Don't run git commit, git reset or git push. Studio commits your work after each step.
- Don't leave servers running when you finish.
- Ask only if you are truly blocked and the owner must decide. Then write one line starting \`QUESTION FOR YOU:\` with a single clear question, and stop.
- End your reply with one line starting \`SUMMARY:\` that says in plain words what you did.`;

const section = (title, body) => `## ${title}\n\n${String(body ?? "").trim() || "(none)"}`;

const answerSection = (answer) => (answer ? `\n\n${section("The owner answered your question", answer)}` : "");

function claudePrompt(intro, sections, answer) {
  return `${intro}\n\n${sections.join("\n\n")}${answerSection(answer)}\n\n${CLAUDE_RULES}\n`;
}

const APP_LIMITS =
  "The app must be a Node.js web app with file-based storage (JSON files, or SQLite through an npm package), started by one command and listening on one port.";

export function planDraftPrompt({ request, kind }) {
  const intro =
    kind === "change"
      ? "The app in the current folder already exists. The owner wants a change to it. Read the code, then draft a plan for the change."
      : "The owner wants a new app built. Draft a plan for it. The current folder may be empty.";
  return `${intro}

${section("What the owner asked for", request)}

## How to answer
- ${APP_LIMITS}
- Write a short numbered plan: the pages or screens, the data to store and how, and anything the builder must get right.
- Keep it practical and small enough to build in one go. Don't write code and don't change any files.
- Reply with the plan only.
`;
}

export function planDecidePrompt({ request, draft, answer }) {
  return claudePrompt(
    "You and ChatGPT are building an app for the owner. ChatGPT drafted the plan below. Decide on it: keep what is good, change or drop what isn't, and add what is missing. Don't build anything yet and don't write files in this step.",
    [
      section("What the owner asked for", request),
      section("ChatGPT's draft plan", draft),
      "## How to answer\n\nReply with the final plan as a short numbered list. The rules below apply when the app is built.",
    ],
    answer
  );
}

export function buildPrompt({ plan, answer }) {
  return claudePrompt(
    "Build the app described in the plan below, in the current folder. When it is written, install its packages, start it or run its tests to check that it works, then stop it.",
    [section("The plan", plan)],
    answer
  );
}

export function fixPrompt({ feedback, answer }) {
  return claudePrompt(
    "ChatGPT reviewed the app in the current folder and found the problems below. Fix each one, then check that the app still starts and works.",
    [section("Review findings", feedback)],
    answer
  );
}

export function startFixPrompt({ error, answer }) {
  return claudePrompt(
    "Studio tried to start the app in the current folder with the start command in `studio.json`, and it failed. Fix it so that command starts the app and it answers on its port.",
    [section("What went wrong", error)],
    answer
  );
}

export function reviewPrompt({ request, plan, testOutput }) {
  return `Review the app in the current folder. Read the code. Studio has already run the app's own test and start commands; their results are below. Don't change any files.

${section("What the owner asked for", request)}

${section("The plan", plan)}

${section("Test and start results", testOutput)}

## How to answer
- The first line of your reply must be exactly \`VERDICT: APPROVED\` or \`VERDICT: REVISE\`.
- Approve when the app does what the owner asked, follows the plan and works. Don't invent problems.
- If you choose REVISE, list the problems after the first line as a numbered list, most important first. For each one, say where it is and how to fix it.
- ${APP_LIMITS}
`;
}

function clip(text, max) {
  const line = text.trim();
  return line.length <= max ? line : `${line.slice(0, max - 1)}…`;
}

// A marker line, allowing the markdown Claude often wraps it in: "**SUMMARY:** x", "`SUMMARY:` x", "> ## SUMMARY: x".
const markerRe = (word) => new RegExp(`^\\s*[>#*_\`\\s]*${word}:[*_\`]*\\s*(.*)$`, "i");
const SUMMARY_RE = markerRe("SUMMARY");
const QUESTION_RE = markerRe("QUESTION FOR YOU");

// Drops closing markdown left from a wrapped marker line ("x**", "x`"), but keeps balanced inline code.
function trimMarkdown(text) {
  let out = text.trim();
  for (;;) {
    const before = out;
    out = out.replace(/(\*+|__+)$/, "").trimEnd();
    if (out.endsWith("`") && (out.match(/`/g) ?? []).length % 2 === 1) out = out.slice(0, -1).trimEnd();
    if (out === before) return out;
  }
}

export function parseSummary(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const summaries = lines.map((l) => trimMarkdown(SUMMARY_RE.exec(l)?.[1] ?? "")).filter(Boolean);
  if (summaries.length) return clip(summaries.at(-1), 120);
  return clip(lines.find((l) => l.trim()) ?? "", 120);
}

export function parseQuestion(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  const at = lines.findIndex((l) => QUESTION_RE.test(l));
  if (at === -1) return null;
  const rest = [QUESTION_RE.exec(lines[at])[1]];
  for (const line of lines.slice(at + 1)) {
    if (SUMMARY_RE.test(line)) break;
    rest.push(line);
  }
  return trimMarkdown(rest.join("\n")) || null;
}
