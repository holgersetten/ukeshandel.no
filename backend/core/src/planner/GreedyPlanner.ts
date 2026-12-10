import { studentModeConfig } from '../config/mealPlanner';
import type { Planner } from './Planner';
import { evaluatePlan, evaluatePlanWithinBudget, scorePlan, type PlanEvaluation, type PlanEvaluationOptions } from './planEvaluation';
import { QuantityError } from './quantities';
import type { PlannedMeal, PlannerInput } from './types';

type PricedPlan = PlanEvaluation & { objectiveValue: number };
type Evaluate = (meals: readonly PlannedMeal[]) => PricedPlan | undefined;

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
    const { servings, dinnerCount, lockedMeals = [], excludedRecipeIds = [], excludedIngredientKeys = [] } = input.preferences;
    if (!Number.isSafeInteger(dinnerCount) || dinnerCount < 0 ||
        !Number.isSafeInteger(servings) || servings <= 0) {
      throw new RangeError('Antall middager må være et ikke-negativt heltall, og antall porsjoner et positivt heltall.');
    }
    if (lockedMeals.length > dinnerCount || new Set(lockedMeals.map(meal => meal.recipeId)).size !== lockedMeals.length) {
      throw new Error('Låste middager må være unike og få plass i ukesplanen.');
    }
    if (new Set(input.recipes.map(recipe => recipe.id)).size !== input.recipes.length) {
      throw new Error('Oppskrifts-ID-ene må være unike.');
    }

    const excludedIds = new Set(excludedRecipeIds);
    const excludedIngredients = new Set(excludedIngredientKeys);
    const eligible = input.recipes
      .filter(recipe => !excludedIds.has(recipe.id) && recipe.ingredients.every(ingredient => !excludedIngredients.has(ingredient.ingredientKey)))
      .sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
    const eligibleIds = new Set(eligible.map(recipe => recipe.id));
    for (const meal of lockedMeals) {
      if (!eligibleIds.has(meal.recipeId)) throw new Error(`Låst middag er ukjent, ekskludert eller inkompatibel: ${meal.recipeId}.`);
    }

    const evaluator = (options: PlanEvaluationOptions, maxCost?: number): Evaluate => meals => {
      try {
        const result = maxCost === undefined ? evaluatePlan(meals, input, options) : evaluatePlanWithinBudget(meals, input, maxCost, options);
        if (result && result.objectiveValue !== null) return { ...result, objectiveValue: result.objectiveValue };
      } catch (error) {
        // A combination may require a conversion that the input cannot support.
        if (!(error instanceof QuantityError)) throw error;
      }
      return undefined;
    };

    const candidates = eligible.map(recipe => ({ recipeId: recipe.id, servings }));
    const costOnly = evaluator({ ...this.options, leftoverPenalty: 0, estimatedCostPenalty: 0 });
    const lockedCost = costOnly([...lockedMeals]);
    if (!lockedCost) throw new Error('De låste middagene kan ikke prises med tilgjengelige data.');
    const first = fillPlan(lockedCost, candidates, dinnerCount, costOnly);
    if (!first) throw new Error('For få kompatible oppskrifter med fullstendig prisgrunnlag til å fylle ukesplanen.');
    const baseline = improveBySingleSwaps(first, candidates, lockedMeals.length, costOnly);
    const baselineCost = baseline.offerCost + baseline.estimatedCost;
    const maxCost = baselineCost + baselineCost * studentModeConfig.maxCostIncrease;

    const leftoverPenalty = this.options.leftoverPenalty ?? studentModeConfig.leftoverPenalty;
    const fallback = {
      ...baseline,
      objectiveValue: scorePlan(baseline, this.options),
      shoppingList: baseline.shoppingList.map(item => item.pricing === 'offer' ? {
        ...item, packages: { ...item.packages, objectiveValue: item.cost + leftoverPenalty * item.packages.leftoverValue },
      } : item),
    };
    const bounded = evaluator(this.options, maxCost);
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
