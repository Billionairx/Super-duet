import { buildDraftPrompt, buildReviewPrompt, parseReview } from "./prompts.js";
import { turnCostUsd } from "./cost.js";

const round2 = (n) => Math.round(n * 1e6) / 1e6;

// Provider error text can quote part of an API key (e.g. "sk-proj-****abcd"); hide it.
export const hideKeys = (text) => String(text).replace(/sk-[A-Za-z0-9_\-*.…]+/g, "[key hidden]");

export async function runCollaboration({
  task,
  lead,
  maxRounds,
  providers,
  prices,
  spendCapUsd,
  takeNotes = () => [],
  emit = () => {},
  signal,
}) {
  const drafter = providers[lead];
  const reviewer = providers[lead === "claude" ? "openai" : "claude"];
  const turns = [];
  const notes = [];
  let totalUsd = 0;
  let final = null;

  const finish = (status, extra = {}) => {
    gatherNotes(); // record notes that arrived too late for any turn
    const result = { status, final, turns, notes, totalUsd: round2(totalUsd), ...extra };
    emit({ type: "done", ...result });
    return result;
  };

  const gatherNotes = () => {
    for (const text of takeNotes()) {
      notes.push({ afterTurn: turns.length, text });
      emit({ type: "note", text });
    }
  };

  async function takeTurn(provider, partner, role, round) {
    gatherNotes();
    const index = turns.length;
    const build = role === "draft" ? buildDraftPrompt : buildReviewPrompt;
    const { system, user } = build({
      task,
      turns,
      notes: notes.map((n) => n.text),
      partnerLabel: partner.label,
    });
    emit({ type: "turn_start", index, round, role, model: provider.id });
    const { text, usage } = await provider.streamTurn({
      system,
      user,
      signal,
      onDelta: (chunk) => emit({ type: "delta", index, text: chunk }),
      onReset: () => emit({ type: "reset", index }),
    });
    if (!text || !text.trim()) throw new Error(`${provider.label} returned no text.`);
    const costUsd = round2(turnCostUsd(usage, prices[provider.id]));
    totalUsd += costUsd;
    const turn = { round, role, model: provider.id, text, usage, costUsd };
    turns.push(turn);
    if (role === "draft") final = text;
    emit({ type: "turn_end", index, text, usage, costUsd, totalUsd: round2(totalUsd) });
    return turn;
  }

  // Returns a stop status if the run must not start another turn.
  const blocked = () => {
    if (signal?.aborted) return "stopped";
    if (totalUsd >= spendCapUsd) return "spend_cap";
    return null;
  };

  try {
    for (let round = 1; round <= maxRounds; round++) {
      let stop = blocked();
      if (stop) return finish(stop);
      await takeTurn(drafter, reviewer, "draft", round);

      stop = blocked();
      if (stop) return finish(stop);
      const review = await takeTurn(reviewer, drafter, "review", round);
      if (parseReview(review.text).approved) return finish("approved");
    }
    return finish("max_rounds");
  } catch (err) {
    if (signal?.aborted) return finish("stopped");
    return finish("error", { error: hideKeys(err?.message || err) });
  }
}
