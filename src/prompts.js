const LABELS = { claude: "Claude", openai: "ChatGPT" };

function transcript(turns) {
  if (turns.length === 0) return "";
  const parts = turns.map(
    (t) => `[Round ${t.round} · ${LABELS[t.model] ?? t.model} · ${t.role}]\n${t.text}`
  );
  return `\n\n## Work so far\n\n${parts.join("\n\n")}`;
}

function notesBlock(notes) {
  if (notes.length === 0) return "";
  return `\n\n## Notes from the person who set this task\n\n${notes.map((n) => `- ${n}`).join("\n")}`;
}

function userMessage({ task, turns, notes }, ask) {
  return `## Task\n\n${task}${transcript(turns)}${notesBlock(notes)}\n\n${ask}`;
}

export function buildDraftPrompt({ task, turns, notes, partnerLabel }) {
  const system = [
    `You are collaborating with ${partnerLabel} on a task set by a person.`,
    `You write the drafts; ${partnerLabel} reviews each one and may ask for changes.`,
    "Every time, write the complete deliverable from start to finish, not a list of changes.",
    "Address the reviewer's feedback and any notes from the person.",
    "Reply with the deliverable only: no preamble, no commentary about the process.",
  ].join(" ");
  const ask = turns.length === 0
    ? "Write the first draft."
    : "Write the next full draft, taking the latest review and any notes into account.";
  return { system, user: userMessage({ task, turns, notes }, ask) };
}

export function buildReviewPrompt({ task, turns, notes, partnerLabel }) {
  const system = [
    `You are collaborating with ${partnerLabel} on a task set by a person.`,
    `${partnerLabel} writes the drafts; you review the latest one.`,
    "The first line of your reply must be exactly `VERDICT: APPROVED` or `VERDICT: REVISE`.",
    "Approve when the draft fully does what the task asks and respects the person's notes. Don't invent problems.",
    "If you choose REVISE, list the specific changes needed after the first line, most important first.",
  ].join(" ");
  return { system, user: userMessage({ task, turns, notes }, "Review the latest draft.") };
}

export function parseReview(text) {
  const trimmed = (text ?? "").trim();
  const lines = trimmed.split("\n");
  const first = lines[0] ?? "";
  const rest = lines.slice(1).join("\n").trim();
  if (/^\s*verdict:\s*approved\s*$/i.test(first)) return { approved: true, feedback: rest };
  if (/^\s*verdict:\s*revise\s*$/i.test(first)) return { approved: false, feedback: rest };
  return { approved: false, feedback: trimmed };
}
