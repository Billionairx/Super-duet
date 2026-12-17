export function turnCostUsd(usage, price) {
  return (usage.inputTokens * price.in + usage.outputTokens * price.out) / 1_000_000;
}
