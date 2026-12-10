import type { Offer } from '../services/offerService';

export interface RecipeIngredient {
  ingredientKey: string;
  amount: number;
  unit: string;
}

export interface Recipe {
  id: string;
  title: string;
  /** Number of servings the ingredient amounts are for. */
  servings: number;
  timeMinutes: number;
  vegetarian?: boolean;
  ingredients: readonly RecipeIngredient[];
  steps: readonly string[];
}

export type PlannerOffer = Readonly<Pick<Offer,
  'title' | 'price' | 'currency' | 'size' | 'unit' | 'pieces' |
  'store' | 'offerId' | 'catalogId' | 'validFrom' | 'validTo'
>> & {
  readonly ingredientKey: string | null;
};

/** Estimated price for the stated reference quantity of an ingredient. */
export interface PriceEstimate extends RecipeIngredient {
  price: number;
  currency: string;
}

export interface PlannerPreferences {
  mode: 'student';
  servings: number;
  dinnerCount: number;
  lockedMeals?: readonly PlannedMeal[];
  excludedRecipeIds?: readonly string[];
  excludedIngredientKeys?: readonly string[];
  vegetarianOnly?: boolean;
}

export interface PlannerInput {
  preferences: Readonly<PlannerPreferences>;
  recipes: readonly Recipe[];
  offers: readonly PlannerOffer[];
  priceEstimates: readonly PriceEstimate[];
}

export interface PlannedMeal {
  recipeId: string;
  servings: number;
}

export interface WeeklyPlan {
  meals: readonly PlannedMeal[]; // Dinners in serving order
  currency: string;
  offerCost: number;
  estimatedCost: number;
  priceCoverage: number | null; //  If 80kr offer + 20 kr estimated = 0.8 coverage
  unpricedIngredients: readonly RecipeIngredient[]; // Requirements for which no price is available

}
