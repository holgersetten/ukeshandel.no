import { mealPlannerConfig } from '../config/mealPlanner';
import type { Planner } from './Planner';
import type { PlanEvaluation, PlanEvaluationOptions } from './planEvaluation';
import { createEvaluator, planCostLimit, prepareMeals, type Evaluate, type PricedPlan } from './plannerSearch';
import type { PlannedMeal, PlannerInput } from './types';

export interface BruteForcePlannerOptions extends PlanEvaluationOptions {
  /** Maximum number of distinct meal combinations before evaluating prices. */
  maxCombinations?: number;
}

function assertCombinationLimit(candidates: number, choose: number, limit: number): void {
  const steps = Math.min(choose, candidates - choose);
  let count = 1n;
  for (let i = 1; i <= steps; i++) {
    count = count * BigInt(candidates - steps + i) / BigInt(i);
    if (count > BigInt(limit)) throw new RangeError(`Antall oppskriftskombinasjoner overskrider grensen på ${limit}.`);
  }
}

function* combinations(
  locked: readonly PlannedMeal[],
  candidates: readonly PlannedMeal[],
  choose: number,
): Generator<PlannedMeal[]> {
  const indexes = Array.from({ length: choose }, (_, i) => i);
  while (true) {
    yield [...locked, ...indexes.map(index => candidates[index])];
    let position = choose - 1;
    while (position >= 0 && indexes[position] === candidates.length - choose + position) position--;
    if (position < 0) return;
    indexes[position]++;
    for (let i = position + 1; i < choose; i++) indexes[i] = indexes[i - 1] + 1;
  }
}

function bestPlan(plans: Iterable<PlannedMeal[]>, evaluate: Evaluate): PricedPlan | undefined {
  let best: PricedPlan | undefined;
  for (const meals of plans) {
    const trial = evaluate(meals);
    if (trial && (!best || trial.objectiveValue < best.objectiveValue)) best = trial;
  }
  return best;
}

export class BruteForcePlanner implements Planner {
  constructor(private readonly options: BruteForcePlannerOptions = {}) {}

  async plan(input: Readonly<PlannerInput>): Promise<PlanEvaluation> {
    const { maxCombinations = mealPlannerConfig.bruteForceMaxCombinations, ...options } = this.options;
    if (!Number.isSafeInteger(maxCombinations) || maxCombinations < 1) {
      throw new RangeError('Kombinasjonsgrensen må være et positivt heltall.');
    }

    const { candidates, dinnerCount, lockedMeals } = prepareMeals(input);
    const lockedIds = new Set(lockedMeals.map(meal => meal.recipeId));
    const unlocked = candidates.filter(meal => !lockedIds.has(meal.recipeId));
    const choose = dinnerCount - lockedMeals.length;
    if (choose > unlocked.length) throw new Error('For få kompatible oppskrifter til å fylle ukesplanen.');
    assertCombinationLimit(unlocked.length, choose, maxCombinations);

    const plans = () => combinations(lockedMeals, unlocked, choose);
    const costOnly = createEvaluator(input, { ...options, leftoverPenalty: 0, estimatedCostPenalty: 0 });
    const baseline = bestPlan(plans(), costOnly);
    if (!baseline) throw new Error('Ingen gyldig ukesplan med fullstendig prisgrunnlag.');

    const bounded = createEvaluator(input, options, planCostLimit(baseline));
    const optimal = bestPlan(plans(), bounded);
    if (!optimal) throw new Error('Ingen gyldig ukesplan innenfor kostnadsgrensen.');
    return optimal;
  }
}
