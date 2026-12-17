import { LABELS } from "./labels.js";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function chunk(text) {
  const size = Math.max(1, Math.ceil(text.length / 3));
  const parts = [];
  for (let i = 0; i < text.length; i += size) parts.push(text.slice(i, i + size));
  return parts;
}

export function createMockProvider(id, { replies, failOn, delayMs = 0 } = {}) {
  let calls = 0;
  let drafts = 0;
  let reviews = 0;
  const transcript = [];

  function defaultReply(system) {
    if (system.includes("VERDICT:")) {
      reviews += 1;
      return reviews === 1 ? "VERDICT: REVISE\nTighten it." : "VERDICT: APPROVED\nGood.";
    }
    drafts += 1;
    return `Draft ${drafts} for the task.`;
  }

  return {
    id,
    label: LABELS[id],
    isMock: true,
    prompts: transcript,
    async streamTurn({ system, user, onDelta, signal }) {
      calls += 1;
      transcript.push({ system, user });
      if (failOn === calls) throw new Error("Mock failure");
      const text = replies ? replies[Math.min(calls - 1, replies.length - 1)] : defaultReply(system);
      for (const part of chunk(text)) {
        if (signal?.aborted) throw new Error("Aborted");
        if (delayMs) await sleep(delayMs);
        onDelta(part);
      }
      return { text, usage: { inputTokens: 1000, outputTokens: 200 } };
    },
  };
}
