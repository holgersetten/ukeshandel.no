import type { Planner } from './Planner';
import { evaluatePlan, type PlanEvaluation, type PlanEvaluationOptions } from './planEvaluation';
import { QuantityError } from './quantities';
import type { PlannedMeal, PlannerInput } from './types';

type PricedPlan = PlanEvaluation & { objectiveValue: number };
type Evaluate = (meals: readonly PlannedMeal[]) => PricedPlan | undefined;

function unusedMeals(candidates: readonly PlannedMeal[], selected: readonly PlannedMeal[]) {
  const selectedIds = new Set(selected.map(meal => meal.recipeId));
  return candidates.filter(candidate => !selectedIds.has(candidate.recipeId));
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

    const evaluate: Evaluate = meals => {
      try {
        const { objectiveValue, ...evaluation } = evaluatePlan(meals, input, this.options);
        if (objectiveValue !== null) return { ...evaluation, objectiveValue };
      } catch (error) {
        // A combination may require a conversion that the input cannot support.
        if (!(error instanceof QuantityError)) throw error;
      }
      return undefined;
    };

    const candidates = eligible.map(recipe => ({ recipeId: recipe.id, servings }));
    let current = evaluate([...lockedMeals]);
    if (!current) throw new Error('De låste middagene kan ikke prises med tilgjengelige data.');

    while (current.meals.length < dinnerCount) {
      let next: PricedPlan | undefined;
      for (const candidate of unusedMeals(candidates, current.meals)) {
        const trial = evaluate([...current.meals, candidate]);
        // All trials extend the same plan, so lowest total is also lowest increase.
        if (trial && (!next || trial.objectiveValue < next.objectiveValue)) next = trial;
      }
      if (!next) throw new Error('For få kompatible oppskrifter med fullstendig prisgrunnlag til å fylle ukesplanen.');
      current = next;
    }

    return improveBySingleSwaps(current, candidates, lockedMeals.length, evaluate);
  }
}
