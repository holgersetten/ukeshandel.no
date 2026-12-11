import { studentModeConfig } from '../config/mealPlanner';
import { ingredientConversionEstimates } from '../config/ingredientConversions';
import { costFrontier, optimizePackageOptions, optimizePackages, type PackageOptimizationResult } from './packageOptimization';
import {
  convertIngredientQuantity, normalizeEstimatedUnitPrice, normalizeIngredientQuantity, normalizeOfferQuantity,
  normalizeUnitPrice, QuantityError, type BaseUnit, type IngredientConversions,
} from './quantities';
import type { PlannedMeal, PlannerInput, RecipeIngredient, WeeklyPlan } from './types';

export type EvaluationData = Pick<PlannerInput, 'recipes' | 'offers' | 'priceEstimates'>;
export type IngredientNeed = RecipeIngredient & { unit: BaseUnit };

export interface PlanEvaluationOptions {
  pantryIngredientKeys?: readonly string[];
  /** Replaces standard ingredient conversion estimates when supplied. */
  conversions?: IngredientConversions;
  leftoverPenalty?: number;
  estimatedCostPenalty?: number;
}

export type ShoppingListItem = IngredientNeed & (
  | { pricing: 'offer'; cost: number; packages: PackageOptimizationResult }
  | { pricing: 'estimate'; cost: number; pricePerUnit: number }
  | { pricing: 'unpriced'; cost: null }
);

export interface PlanEvaluation extends WeeklyPlan {
  /** Costs on an incomplete plan are subtotals for priced ingredients only. */
  leftoverValue: number;
  /** Null when the complete plan cannot be priced. */
  objectiveValue: number | null;
  shoppingList: readonly ShoppingListItem[];
}

export function evaluationSettings(options: PlanEvaluationOptions) {
  const {
    pantryIngredientKeys = ['salt', 'sort-pepper', 'vann'], conversions = ingredientConversionEstimates,
    leftoverPenalty = studentModeConfig.leftoverPenalty,
    estimatedCostPenalty = studentModeConfig.estimatedCostPenalty,
  } = options;
  if ([leftoverPenalty, estimatedCostPenalty].some(value => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('Straffene må være endelige og ikke-negative.');
  }
  return { pantry: new Set(pantryIngredientKeys), conversions, leftoverPenalty, estimatedCostPenalty };
}

function assertPositive(value: number, label: string) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} må være et positivt, endelig tall.`);
}

export function collectNeeds(
  meals: readonly PlannedMeal[],
  recipes: EvaluationData['recipes'],
  pantry: ReadonlySet<string>,
  conversions?: IngredientConversions,
): IngredientNeed[] {
  const recipesById = new Map(recipes.map(recipe => [recipe.id, recipe]));
  const needs = new Map<string, IngredientNeed>();
  for (const meal of meals) {
    const recipe = recipesById.get(meal.recipeId);
    if (!recipe) throw new Error(`Ukjent oppskrift: ${meal.recipeId}.`);
    assertPositive(meal.servings, 'Ønsket antall porsjoner');
    assertPositive(recipe.servings, 'Oppskriftens antall porsjoner');
    const scale = meal.servings / recipe.servings;
    for (const ingredient of recipe.ingredients) {
      if (pantry.has(ingredient.ingredientKey)) continue;
      const current = needs.get(ingredient.ingredientKey);
      const quantity = normalizeIngredientQuantity(ingredient, current?.unit, conversions);
      const amount = (current?.amount ?? 0) + quantity.amount * scale;
      assertPositive(amount, 'Samlet ingrediensmengde');
      needs.set(ingredient.ingredientKey, { ingredientKey: ingredient.ingredientKey, unit: quantity.unit, amount });
    }
  }
  // Trim binary floating-point noise before the package solver builds its decimal states.
  return [...needs.values()].map(need => ({ ...need, amount: Number(need.amount.toPrecision(15)) }));
}

export function ingredientPriceSources(
  need: IngredientNeed,
  data: EvaluationData,
  conversions?: IngredientConversions,
) {
  const packages = data.offers.flatMap(offer => {
    if (offer.ingredientKey !== need.ingredientKey) return [];
    try {
      const quantity = convertIngredientQuantity(normalizeOfferQuantity(offer), need.unit, need.ingredientKey, conversions);
      const {pricePerUnit} = normalizeUnitPrice(offer.price, offer.currency, quantity);
      return [{offer, amount:quantity.amount, price:offer.price!, pricePerUnit}];
    } catch (error) {
      if (!(error instanceof QuantityError)) throw error;
      return [];
    }
  });
  if (packages.length) return {packages, estimatedPricePerUnit:undefined};
  let bestPrice: number | undefined;
  for (const estimate of data.priceEstimates) {
    if (estimate.ingredientKey !== need.ingredientKey) continue;
    try {
      const { pricePerUnit } = normalizeEstimatedUnitPrice(estimate, need.unit, conversions);
      if (bestPrice === undefined || pricePerUnit < bestPrice) bestPrice = pricePerUnit;
    } catch (error) {
      if (!(error instanceof QuantityError)) throw error;
    }
  }
  return {packages, estimatedPricePerUnit:bestPrice};
}

function priceNeed(
  need: IngredientNeed,
  data: EvaluationData,
  leftoverPenalty: number,
  conversions?: IngredientConversions,
  maxCost?: number,
): ShoppingListItem[] {
  const {packages, estimatedPricePerUnit} = ingredientPriceSources(need, data, conversions);
  if (packages.length) {
    const offers = packages.map(pack => pack.offer);
    const choices = maxCost === undefined
      ? [optimizePackages(need, offers, leftoverPenalty, conversions)]
      : optimizePackageOptions(need, offers, leftoverPenalty, maxCost, conversions);
    return choices.map(choice => ({ ...need, pricing: 'offer', cost: choice.purchaseCost, packages: choice }));
  }
  if (estimatedPricePerUnit === undefined) return [{ ...need, pricing: 'unpriced', cost: null }];
  return [{ ...need, pricing: 'estimate', pricePerUnit: estimatedPricePerUnit, cost: need.amount * estimatedPricePerUnit }];
}

export function scorePlan(
  plan: Pick<PlanEvaluation, 'offerCost' | 'estimatedCost' | 'leftoverValue'>,
  options: PlanEvaluationOptions,
): number {
  const {leftoverPenalty = studentModeConfig.leftoverPenalty, estimatedCostPenalty = studentModeConfig.estimatedCostPenalty} = options;
  return plan.offerCost + (1 + estimatedCostPenalty) * plan.estimatedCost + leftoverPenalty * plan.leftoverValue;
}

function chooseWithinBudget(
  choices: readonly ShoppingListItem[][],
  maxCost: number,
  estimatedCostPenalty: number,
): ShoppingListItem[] | undefined {
  let frontier: { cost: number; objective: number; items: ShoppingListItem[] }[] = [{cost:0,objective:0,items:[]}];
  for (const alternatives of choices) {
    const next: typeof frontier = [];
    for (const partial of frontier) {
      for (const item of alternatives) {
        if (item.pricing === 'unpriced') continue;
        const cost = partial.cost + item.cost;
        if (cost > maxCost) continue;
        const objective = item.pricing === 'offer' ? item.packages.objectiveValue : (1 + estimatedCostPenalty) * item.cost;
        next.push({cost,objective:partial.objective + objective,items:[...partial.items,item]});
      }
    }
    frontier = costFrontier(next);
    if (!frontier.length) return undefined;
  }
  // The frontier is ordered by strictly decreasing objective.
  return frontier[frontier.length - 1]?.items;
}

function evaluate(
  meals: readonly PlannedMeal[],
  data: EvaluationData,
  options: PlanEvaluationOptions = {},
  maxCost?: number,
): PlanEvaluation | undefined {
  const {pantry, conversions, leftoverPenalty, estimatedCostPenalty} = evaluationSettings(options);
  const needs = collectNeeds(meals, data.recipes, pantry, conversions);
  const choices = needs.map(need => priceNeed(need, data, leftoverPenalty, conversions));
  let shoppingList = choices.map(items => items[0]);
  if (maxCost !== undefined) {
    if (shoppingList.some(item => item.pricing === 'unpriced')) return undefined;
    const total = shoppingList.reduce((sum,item) => sum + item.cost!, 0);
    if (total > maxCost) {
      const bounded = needs.map(need => priceNeed(need, data, leftoverPenalty, conversions, maxCost));
      const affordable = chooseWithinBudget(bounded, maxCost, estimatedCostPenalty);
      if (!affordable) return undefined;
      shoppingList = affordable;
    }
  }

  const result = summarizePlan(meals, shoppingList, options);
  if (maxCost !== undefined && result.offerCost + result.estimatedCost > maxCost) return undefined;
  return result;
}

export function summarizePlan(
  meals: readonly PlannedMeal[],
  shoppingList: readonly ShoppingListItem[],
  options: PlanEvaluationOptions,
): PlanEvaluation {
  let offerCost = 0;
  let estimatedCost = 0;
  let leftoverValue = 0;
  const unpricedIngredients: RecipeIngredient[] = [];
  for (const item of shoppingList) {
    if (item.pricing === 'offer') {
      offerCost += item.cost;
      leftoverValue += item.packages.leftoverValue;
    } else if (item.pricing === 'estimate') {
      estimatedCost += item.cost;
    } else {
      unpricedIngredients.push({ ingredientKey: item.ingredientKey, amount: item.amount, unit: item.unit });
    }
  }
  const weightedCost = scorePlan({offerCost, estimatedCost, leftoverValue}, options);
  if (![offerCost, estimatedCost, leftoverValue, weightedCost].every(Number.isFinite)) {
    throw new RangeError('Planens kostnad er utenfor tallområdet.');
  }
  const isFullyPriced = unpricedIngredients.length === 0;
  const totalCost = offerCost + estimatedCost;
  return {
    meals, currency: 'NOK', shoppingList, offerCost, estimatedCost, leftoverValue, unpricedIngredients,
    priceCoverage: isFullyPriced && totalCost > 0 ? offerCost / totalCost : null,
    objectiveValue: isFullyPriced ? weightedCost : null,
  };
}

export function evaluatePlan(
  meals: readonly PlannedMeal[],
  data: EvaluationData,
  options: PlanEvaluationOptions = {},
): PlanEvaluation {
  return evaluate(meals, data, options)!;
}

export function evaluatePlanWithinBudget(
  meals: readonly PlannedMeal[],
  data: EvaluationData,
  maxCost: number,
  options: PlanEvaluationOptions = {},
): PlanEvaluation | undefined {
  if (!Number.isFinite(maxCost) || maxCost < 0) throw new RangeError('Kostnadstaket må være endelig og ikke-negativt.');
  return evaluate(meals, data, options, maxCost);
}
