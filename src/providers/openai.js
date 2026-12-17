import { LABELS } from "./labels.js";

export function createOpenAIProvider({ client, model }) {
  return {
    id: "openai",
    label: LABELS.openai,
    async streamTurn(args) {
      try {
        return await streamOpenAI(client, model, args);
      } catch (err) {
        if (err?.status === 401) {
          throw new Error("ChatGPT rejected the API key. Check OPENAI_API_KEY in .env.");
        }
        throw err;
      }
    },
  };
}

async function streamOpenAI(client, model, { system, user, onDelta, signal }) {
  const stream = await client.responses.create(
    { model, instructions: system, input: user, stream: true, max_output_tokens: 16000 },
    { signal }
  );
  let text = "";
  let refusal = "";
  let incomplete = false;
  let usage = { inputTokens: 0, outputTokens: 0 };
  // Errors carry the usage seen so far, so a caller can still count what a failed call cost.
  const fail = (msg) => Object.assign(new Error(msg), { usage });
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") {
      text += event.delta;
      onDelta(event.delta);
    } else if (event.type === "response.refusal.delta") {
      refusal += event.delta;
    } else if (event.type === "response.completed" || event.type === "response.incomplete") {
      usage = readUsage(event.response?.usage, usage);
      if (event.type === "response.incomplete") incomplete = true;
    } else if (event.type === "response.failed") {
      usage = readUsage(event.response?.usage, usage);
      throw fail(event.response?.error?.message || "ChatGPT request failed.");
    } else if (event.type === "error") {
      throw new Error(event.message || "ChatGPT request failed.");
    }
  }
  if (refusal) throw fail(`ChatGPT declined this request: ${refusal}`);
  if (incomplete) throw fail("ChatGPT's reply was cut off at the length limit.");
  return { text, usage };
}

const count = (n) => (Number.isFinite(n) ? n : 0);

function readUsage(u, fallback) {
  if (!u) return fallback;
  return { inputTokens: count(u.input_tokens), outputTokens: count(u.output_tokens) };
}
