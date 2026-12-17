import { LABELS } from "./labels.js";

export function createOpenAIProvider({ client, model }) {
  return {
    id: "openai",
    label: LABELS.openai,
    async streamTurn({ system, user, onDelta, signal }) {
      const stream = await client.responses.create(
        { model, instructions: system, input: user, stream: true, max_output_tokens: 16000 },
        { signal }
      );
      let text = "";
      let usage = { inputTokens: 0, outputTokens: 0 };
      for await (const event of stream) {
        if (event.type === "response.output_text.delta") {
          text += event.delta;
          onDelta(event.delta);
        } else if (event.type === "response.completed" || event.type === "response.incomplete") {
          const u = event.response?.usage;
          if (u) usage = { inputTokens: u.input_tokens ?? 0, outputTokens: u.output_tokens ?? 0 };
        } else if (event.type === "response.failed") {
          throw new Error(event.response?.error?.message || "ChatGPT request failed.");
        } else if (event.type === "error") {
          throw new Error(event.message || "ChatGPT request failed.");
        }
      }
      return { text, usage };
    },
  };
}
