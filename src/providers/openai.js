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
  for await (const event of stream) {
    if (event.type === "response.output_text.delta") {
      text += event.delta;
      onDelta(event.delta);
    } else if (event.type === "response.refusal.delta") {
      refusal += event.delta;
    } else if (event.type === "response.completed" || event.type === "response.incomplete") {
      const u = event.response?.usage;
      if (u) usage = { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 };
      if (event.type === "response.incomplete") incomplete = true;
    } else if (event.type === "response.failed") {
      throw new Error(event.response?.error?.message || "ChatGPT request failed.");
    } else if (event.type === "error") {
      throw new Error(event.message || "ChatGPT request failed.");
    }
  }
  if (refusal) throw new Error(`ChatGPT declined this request: ${refusal}`);
  if (incomplete) throw new Error("ChatGPT's reply was cut off at the length limit.");
  return { text, usage };
}
