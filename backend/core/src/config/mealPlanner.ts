export const mealPlannerConfig = {
  targetPriceCoverage: 0.80,
  bruteForceMaxCombinations: 10_000,
  milpTimeLimitSeconds: 10,
} as const;

export const studentModeConfig = {
  leftoverPenalty: 0.5,
  estimatedCostPenalty: 1.0,
  maxCostIncrease: 0.05,
} as const;
