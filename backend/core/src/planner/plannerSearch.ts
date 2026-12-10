import { studentModeConfig } from '../config/mealPlanner';
import { evaluatePlan, evaluatePlanWithinBudget, type PlanEvaluation, type PlanEvaluationOptions } from './planEvaluation';
import { QuantityError } from './quantities';
import type { PlannedMeal, PlannerInput } from './types';

export type PricedPlan = PlanEvaluation & { objectiveValue: number };
export type Evaluate = (meals: readonly PlannedMeal[]) => PricedPlan | undefined;

export function prepareMeals(input: Readonly<PlannerInput>) {
  const { servings, dinnerCount, lockedMeals = [], excludedRecipeIds = [], excludedIngredientKeys = [], vegetarianOnly } = input.preferences;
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
    .filter(recipe => !excludedIds.has(recipe.id) &&
      (!vegetarianOnly || recipe.vegetarian === true) &&
      recipe.ingredients.every(ingredient => !excludedIngredients.has(ingredient.ingredientKey)))
    .sort((a, b) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1);
  const eligibleIds = new Set(eligible.map(recipe => recipe.id));
  for (const meal of lockedMeals) {
    if (!eligibleIds.has(meal.recipeId)) throw new Error(`Låst middag er ukjent, ekskludert eller inkompatibel: ${meal.recipeId}.`);
  }
  return { dinnerCount, lockedMeals, candidates: eligible.map(recipe => ({ recipeId: recipe.id, servings })) };
}

export function createEvaluator(input: Readonly<PlannerInput>, options: PlanEvaluationOptions, maxCost?: number): Evaluate {
  return meals => {
    try {
      const result = maxCost === undefined ? evaluatePlan(meals, input, options) : evaluatePlanWithinBudget(meals, input, maxCost, options);
      if (result && result.objectiveValue !== null) return { ...result, objectiveValue: result.objectiveValue };
    } catch (error) {
      // A combination may require a conversion that the input cannot support.
      if (!(error instanceof QuantityError)) throw error;
    }
    return undefined;
  };
}

export function planCostLimit(plan: Pick<PlanEvaluation, 'offerCost' | 'estimatedCost'>): number {
  const cost = plan.offerCost + plan.estimatedCost;
  return cost + cost * studentModeConfig.maxCostIncrease;
}
