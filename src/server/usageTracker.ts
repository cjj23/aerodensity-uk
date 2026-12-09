/**
 * Tracks Gemini LLM token consumption, external API calls, and estimated
 * per-run / session cost so operators can monitor operational spend.
 */

export interface ModelPricing {
  inputPer1MTokensUsd: number;
  outputPer1MTokensUsd: number;
}

const MODEL_PRICING: Record<string, ModelPricing> = {
  'gemini-2.5-flash': { inputPer1MTokensUsd: 0.15, outputPer1MTokensUsd: 0.6 },
  'gemini-2.5-pro': { inputPer1MTokensUsd: 1.25, outputPer1MTokensUsd: 10.0 },
};

export interface UsageSummary {
  sessionStartedAtIso: string;
  lastUpdatedAtIso: string;
  llmCalls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  lastCallTokens: number;
  lastCallCostUsd: number;
  lastModel: string | null;
  forecastRuns: number;
  retrainRuns: number;
}

const state: UsageSummary = {
  sessionStartedAtIso: new Date().toISOString(),
  lastUpdatedAtIso: new Date().toISOString(),
  llmCalls: 0,
  promptTokens: 0,
  completionTokens: 0,
  totalTokens: 0,
  estimatedCostUsd: 0,
  lastCallTokens: 0,
  lastCallCostUsd: 0,
  lastModel: null,
  forecastRuns: 0,
  retrainRuns: 0,
};

function computeCostUsd(model: string, promptTokens: number, completionTokens: number): number {
  const pricing = MODEL_PRICING[model] ?? MODEL_PRICING['gemini-2.5-flash'];
  const cost =
    (promptTokens / 1_000_000) * pricing.inputPer1MTokensUsd +
    (completionTokens / 1_000_000) * pricing.outputPer1MTokensUsd;
  return Number(cost.toFixed(6));
}

export function recordLlmUsage(
  model: string,
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
): { callTokens: number; callCostUsd: number } {
  const prompt = usageMetadata?.promptTokenCount ?? 0;
  const completion = usageMetadata?.candidatesTokenCount ?? 0;
  const total = usageMetadata?.totalTokenCount ?? prompt + completion;
  const callCostUsd = computeCostUsd(model, prompt, completion);

  state.llmCalls += 1;
  state.promptTokens += prompt;
  state.completionTokens += completion;
  state.totalTokens += total;
  state.estimatedCostUsd = Number((state.estimatedCostUsd + callCostUsd).toFixed(6));
  state.lastCallTokens = total;
  state.lastCallCostUsd = callCostUsd;
  state.lastModel = model;
  state.lastUpdatedAtIso = new Date().toISOString();

  return { callTokens: total, callCostUsd };
}

export function recordForecastRun(isRetrain = false): void {
  state.forecastRuns += 1;
  if (isRetrain) {
    state.retrainRuns += 1;
  }
  state.lastUpdatedAtIso = new Date().toISOString();
}

export function getUsageSummary(): UsageSummary {
  return { ...state };
}
