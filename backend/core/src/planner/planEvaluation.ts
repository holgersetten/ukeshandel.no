import { studentModeConfig } from '../config/mealPlanner';
import { optimizePackages, type PackageOptimizationResult } from './packageOptimization';
import {
  convertIngredientQuantity, normalizeEstimatedUnitPrice, normalizeIngredientQuantity, normalizeOfferQuantity,
  normalizeUnitPrice, QuantityError, type BaseUnit, type IngredientConversions,
} from './quantities';
import type { PlannedMeal, PlannerInput, RecipeIngredient, WeeklyPlan } from './types';

type EvaluationData = Pick<PlannerInput, 'recipes' | 'offers' | 'priceEstimates'>;
type IngredientNeed = RecipeIngredient & { unit: BaseUnit };

export interface PlanEvaluationOptions {
  pantryIngredientKeys?: readonly string[];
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

const defaultPantry = ['salt', 'sort-pepper', 'vann'];

function assertPositive(value: number, label: string) {
  if (!Number.isFinite(value) || value <= 0) throw new RangeError(`${label} må være et positivt, endelig tall.`);
}

function collectNeeds(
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

function priceNeed(
  need: IngredientNeed,
  data: EvaluationData,
  leftoverPenalty: number,
  conversions?: IngredientConversions,
): ShoppingListItem {
  const compatible = data.offers.filter(offer => {
    if (offer.ingredientKey !== need.ingredientKey) return false;
    try {
      const quantity = convertIngredientQuantity(normalizeOfferQuantity(offer), need.unit, need.ingredientKey, conversions);
      normalizeUnitPrice(offer.price, offer.currency, quantity);
      return true;
    } catch (error) {
      if (!(error instanceof QuantityError)) throw error;
      return false;
    }
  });
  if (compatible.length) {
    const packages = optimizePackages(need, compatible, leftoverPenalty, conversions);
    return { ...need, pricing: 'offer', cost: packages.purchaseCost, packages };
  }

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
  if (bestPrice === undefined) return { ...need, pricing: 'unpriced', cost: null };
  return { ...need, pricing: 'estimate', pricePerUnit: bestPrice, cost: need.amount * bestPrice };
}

export function evaluatePlan(
  meals: readonly PlannedMeal[],
  data: EvaluationData,
  options: PlanEvaluationOptions = {},
): PlanEvaluation {
  const {
    pantryIngredientKeys = defaultPantry, conversions,
    leftoverPenalty = studentModeConfig.leftoverPenalty,
    estimatedCostPenalty = studentModeConfig.estimatedCostPenalty,
  } = options;
  if ([leftoverPenalty, estimatedCostPenalty].some(value => !Number.isFinite(value) || value < 0)) {
    throw new RangeError('Straffene må være endelige og ikke-negative.');
  }
  const needs = collectNeeds(meals, data.recipes, new Set(pantryIngredientKeys), conversions);
  const shoppingList = needs.map(need => priceNeed(need, data, leftoverPenalty, conversions));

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
  const weightedCost = offerCost + (1 + estimatedCostPenalty) * estimatedCost + leftoverPenalty * leftoverValue;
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
