import { LABELS } from "./labels.js";

export function createClaudeProvider({ client, model }) {
  return {
    id: "claude",
    label: LABELS.claude,
    async streamTurn(args) {
      try {
        return await streamClaude(client, model, args);
      } catch (err) {
        if (err?.status === 401) {
          throw new Error("Claude rejected the credentials. Check ANTHROPIC_API_KEY in .env, or run `ant auth login`.");
        }
        throw err;
      }
    },
  };
}

async function streamClaude(client, model, { system, user, onDelta, onReset = () => {}, signal }) {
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
    if (event.type === "content_block_start" && event.content_block.type === "fallback") {
      // Another Claude model takes over from here; drop the declined partial reply.
      onReset();
    } else if (event.type === "content_block_delta" && event.delta.type === "text_delta") {
      onDelta(event.delta.text);
    }
  }
  const message = await stream.finalMessage();
  if (message.stop_reason === "refusal") {
    throw new Error("Claude declined this request.");
  }
  if (message.stop_reason === "max_tokens") {
    throw new Error("Claude's reply was cut off at the length limit.");
  }
  const lastFallback = message.content.map((b) => b.type).lastIndexOf("fallback");
  const text = message.content
    .slice(lastFallback + 1)
    .filter((b) => b.type === "text")
    .map((b) => b.text)
    .join("");
  return {
    text,
    usage: { inputTokens: message.usage.input_tokens ?? 0, outputTokens: message.usage.output_tokens ?? 0 },
  };
}
