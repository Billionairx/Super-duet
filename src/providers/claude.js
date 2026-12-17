import { LABELS } from "./labels.js";

export function createClaudeProvider({ client, model }) {
  return {
    id: "claude",
    label: LABELS.claude,
    async streamTurn({ system, user, onDelta, signal }) {
      const stream = client.beta.messages.stream(
        {
          model,
          max_tokens: 16000,
          betas: ["server-side-fallback-2026-07-01"],
          fallbacks: "default",
          output_config: { effort: "medium" },
          system,
          messages: [{ role: "user", content: user }],
        },
        { signal }
      );
      for await (const event of stream) {
        if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
          onDelta(event.delta.text);
        }
      }
      const message = await stream.finalMessage();
      if (message.stop_reason === "refusal") {
        throw new Error("Claude declined this request.");
      }
      const text = message.content
        .filter((b) => b.type === "text")
        .map((b) => b.text)
        .join("");
      return {
        text,
        usage: { inputTokens: message.usage.input_tokens ?? 0, outputTokens: message.usage.output_tokens ?? 0 },
      };
    },
  };
}
