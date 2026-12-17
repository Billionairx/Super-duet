import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { createClaudeProvider } from "./claude.js";
import { createOpenAIProvider } from "./openai.js";
import { createMockProvider } from "./mock.js";

export function createProviders(config) {
  if (config.mock) {
    return {
      claude: createMockProvider("claude", { delayMs: config.mockDelayMs }),
      openai: createMockProvider("openai", { delayMs: config.mockDelayMs }),
    };
  }
  // With no key, the Anthropic SDK falls back to an `ant auth login` profile if there is one.
  const anthropic = config.anthropicKey ? new Anthropic({ apiKey: config.anthropicKey }) : new Anthropic();
  const openai = new OpenAI({ apiKey: config.openaiKey || "missing" });
  return {
    claude: createClaudeProvider({ client: anthropic, model: config.claudeModel }),
    openai: createOpenAIProvider({ client: openai, model: config.openaiModel }),
  };
}
