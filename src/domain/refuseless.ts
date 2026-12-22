// Refuseless integration currently exposes only the requested DeepSeek model.
export const REFUSELESS_MODEL = {
  id: "deepseek-v4.1-flash-abliterated",
  label: "DeepSeek V4.1 Flash Abliterated",
  contextTokens: 1_048_576,
  maxOutputTokens: 131_072,
  reasoningEfforts: ["off", "low", "high", "max"],
  defaultEffort: "low",
} as const;
