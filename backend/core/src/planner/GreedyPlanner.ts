import { studentModeConfig } from '../config/mealPlanner';
import type { Planner } from './Planner';
import { scorePlan, type PlanEvaluation, type PlanEvaluationOptions } from './planEvaluation';
import { createEvaluator, planCostLimit, prepareMeals, type Evaluate, type PricedPlan } from './plannerSearch';
import type { PlannedMeal, PlannerInput } from './types';

function unusedMeals(candidates: readonly PlannedMeal[], selected: readonly PlannedMeal[]) {
  const selectedIds = new Set(selected.map(meal => meal.recipeId));
  return candidates.filter(candidate => !selectedIds.has(candidate.recipeId));
}

function fillPlan(
  initial: PricedPlan,
  candidates: readonly PlannedMeal[],
  dinnerCount: number,
  evaluate: Evaluate,
): PricedPlan | undefined {
  let current = initial;
  while (current.meals.length < dinnerCount) {
    let next: PricedPlan | undefined;
    for (const candidate of unusedMeals(candidates, current.meals)) {
      const trial = evaluate([...current.meals, candidate]);
      // All trials extend the same plan, so lowest total is also lowest increase.
      if (trial && (!next || trial.objectiveValue < next.objectiveValue)) next = trial;
    }
    if (!next) return undefined;
    current = next;
  }
  return current;
}

function improveBySingleSwaps(
  initial: PricedPlan,
  candidates: readonly PlannedMeal[],
  lockedCount: number,
  evaluate: Evaluate,
): PricedPlan {
  let current = initial;
  while (true) {
    let best = current;
    const unused = unusedMeals(candidates, current.meals);
    for (let index = lockedCount; index < current.meals.length; index++) {
      for (const candidate of unused) {
        const meals = [...current.meals];
        meals[index] = candidate;
        const trial = evaluate(meals);
        if (trial && trial.objectiveValue < best.objectiveValue) best = trial;
      }
    }
    if (best === current) return current;
    current = best;
  }
}

export class GreedyPlanner implements Planner {
  constructor(private readonly options: PlanEvaluationOptions = {}) {}

  async plan(input: Readonly<PlannerInput>): Promise<PlanEvaluation> {
    const { lockedMeals, dinnerCount, candidates } = prepareMeals(input);
    const costOnly = createEvaluator(input, { ...this.options, leftoverPenalty: 0, estimatedCostPenalty: 0 });
    const lockedCost = costOnly([...lockedMeals]);
    if (!lockedCost) throw new Error('De låste middagene kan ikke prises med tilgjengelige data.');
    const first = fillPlan(lockedCost, candidates, dinnerCount, costOnly);
    if (!first) throw new Error('For få kompatible oppskrifter med fullstendig prisgrunnlag til å fylle ukesplanen.');
    const baseline = improveBySingleSwaps(first, candidates, lockedMeals.length, costOnly);
    const maxCost = planCostLimit(baseline);

    const leftoverPenalty = this.options.leftoverPenalty ?? studentModeConfig.leftoverPenalty;
    const fallback = {
      ...baseline,
      objectiveValue: scorePlan(baseline, this.options),
      shoppingList: baseline.shoppingList.map(item => item.pricing === 'offer' ? {
        ...item, packages: { ...item.packages, objectiveValue: item.cost + leftoverPenalty * item.packages.leftoverValue },
      } : item),
    };
    const bounded = createEvaluator(input, this.options, maxCost);
    const repricedBaseline = bounded(baseline.meals);
    let best = improveBySingleSwaps(
      repricedBaseline && repricedBaseline.objectiveValue < fallback.objectiveValue ? repricedBaseline : fallback,
      candidates, lockedMeals.length, bounded,
    );
    const lockedBounded = bounded([...lockedMeals]);
    const second = lockedBounded && fillPlan(lockedBounded, candidates, dinnerCount, bounded);
    if (second) {
      const improved = improveBySingleSwaps(second, candidates, lockedMeals.length, bounded);
      if (improved.objectiveValue < best.objectiveValue) best = improved;
    }
    return best;
  }
}
