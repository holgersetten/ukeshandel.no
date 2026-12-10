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
  /** Dinners in serving order. */
  meals: readonly PlannedMeal[];
  currency: string;
  offerCost: number;
  estimatedCost: number;
  /** Price coverage between 0 and 1, or null when any required price is missing. */
  priceCoverage: number | null;
  /** Requirements for which no price is available. */
  unpricedIngredients: readonly RecipeIngredient[];
}
