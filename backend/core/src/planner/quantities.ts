import type { PlannerOffer, PriceEstimate, RecipeIngredient } from './types';

export type BaseUnit = 'g' | 'ml' | 'stk';

export interface NormalizedQuantity {
  amount: number;
  unit: BaseUnit;
}

export interface NormalizedUnitPrice {
  pricePerUnit: number;
  unit: BaseUnit;
  currency: 'NOK';
}

export interface IngredientConversion {
  gramsPerPiece?: number;
  gramsPerMilliliter?: number;
  gramsPerRecipeUnit?: Readonly<Partial<Record<'fedd' | 'skive', number>>>;
}

export type IngredientConversions = Readonly<Partial<Record<string, Readonly<IngredientConversion>>>>;

export class QuantityError extends Error {
  constructor(
    readonly code: 'invalid-quantity' | 'missing-package-size' | 'unsupported-unit' |
      'missing-conversion' | 'invalid-price' | 'unsupported-currency',
    message: string,
  ) {
    super(message);
    this.name = 'QuantityError';
  }
}

const units = new Map<string, { factor: number; unit: BaseUnit }>([
  ['mg', { factor: 0.001, unit: 'g' }],
  ['g', { factor: 1, unit: 'g' }],
  ['hg', { factor: 100, unit: 'g' }],
  ['kg', { factor: 1000, unit: 'g' }],
  ['ml', { factor: 1, unit: 'ml' }],
  ['cl', { factor: 10, unit: 'ml' }],
  ['dl', { factor: 100, unit: 'ml' }],
  ['l', { factor: 1000, unit: 'ml' }],
  ['ts', { factor: 5, unit: 'ml' }],
  ['ss', { factor: 15, unit: 'ml' }],
  ['stk', { factor: 1, unit: 'stk' }],
  ['stykk', { factor: 1, unit: 'stk' }],
]);

const normalizeUnit = (unit: string) => unit.trim().toLowerCase().replace(/\.$/, '');

function conversionFor(conversions: IngredientConversions, key: string | null) {
  return key && Object.prototype.hasOwnProperty.call(conversions, key) ? conversions[key] : undefined;
}

function positiveAmount(amount: number): number {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new QuantityError('invalid-quantity', 'Mengden må være et positivt, endelig tall.');
  }
  return amount;
}

export function normalizeQuantity(amount: number, unit: string): NormalizedQuantity {
  const conversion = units.get(normalizeUnit(unit));
  if (!conversion) throw new QuantityError('unsupported-unit', `Ukjent mengdeenhet: ${unit}.`);
  return { amount: positiveAmount(positiveAmount(amount) * conversion.factor), unit: conversion.unit };
}

/** Converts between dimensions only with data supplied for this ingredient. */
export function convertIngredientQuantity(
  quantity: NormalizedQuantity,
  targetUnit: BaseUnit,
  ingredientKey: string | null,
  conversions: IngredientConversions = {},
): NormalizedQuantity {
  const amount = positiveAmount(quantity.amount);
  if (quantity.unit === targetUnit) return { amount, unit: targetUnit };

  const data = conversionFor(conversions, ingredientKey);
  const gramsPer = (unit: BaseUnit): number => {
    if (unit === 'g') return 1;
    const factor = unit === 'stk' ? data?.gramsPerPiece : data?.gramsPerMilliliter;
    if (factor === undefined) {
      throw new QuantityError('missing-conversion',
        `Mangler konvertering mellom ${unit} og g for ${ingredientKey ?? 'ukjent ingrediens'}.`);
    }
    return positiveAmount(factor);
  };
  return { amount: positiveAmount(amount * gramsPer(quantity.unit) / gramsPer(targetUnit)), unit: targetUnit };
}

export function normalizeIngredientQuantity(
  ingredient: RecipeIngredient,
  targetUnit?: BaseUnit,
  conversions: IngredientConversions = {},
): NormalizedQuantity {
  const unit = normalizeUnit(ingredient.unit);
  const recipeUnit = unit === 'skiver' ? 'skive' : unit;
  let quantity: NormalizedQuantity;
  if (recipeUnit === 'fedd' || recipeUnit === 'skive') {
    const grams = conversionFor(conversions, ingredient.ingredientKey)?.gramsPerRecipeUnit?.[recipeUnit];
    if (grams === undefined) {
      throw new QuantityError('missing-conversion', `Mangler gram per ${recipeUnit} for ${ingredient.ingredientKey}.`);
    }
    quantity = {amount: positiveAmount(positiveAmount(ingredient.amount) * positiveAmount(grams)), unit: 'g'};
  } else {
    quantity = normalizeQuantity(ingredient.amount, unit);
  }
  return targetUnit ? convertIngredientQuantity(quantity, targetUnit, ingredient.ingredientKey, conversions) : quantity;
}

export function normalizeOfferQuantity(offer: Pick<PlannerOffer, 'size' | 'unit' | 'pieces'>): NormalizedQuantity {
  const pieces = offer.pieces ?? 1;
  if (!Number.isSafeInteger(pieces) || pieces < 1) {
    throw new QuantityError('invalid-quantity', 'Pakningsantallet må være et positivt heltall.');
  }
  const unit = offer.unit?.trim();
  if (offer.size != null && unit) {
    const size = normalizeQuantity(offer.size, unit);
    return { amount: positiveAmount(size.amount * pieces), unit: size.unit };
  }
  if (offer.size == null && (unit || (offer.pieces !== undefined && pieces > 1))) {
    const count = normalizeQuantity(pieces, unit || 'stk');
    if (count.unit === 'stk') return count;
  }
  throw new QuantityError('missing-package-size', 'Tilbudet mangler pakningsstørrelse eller enhet.');
}

export function normalizeUnitPrice(price: number | null, currency: string, quantity: NormalizedQuantity): NormalizedUnitPrice {
  if (currency.trim().toUpperCase() !== 'NOK') {
    throw new QuantityError('unsupported-currency', `Kan ikke beregne enhetspris i kroner fra ${currency}.`);
  }
  const amount = positiveAmount(quantity.amount);
  if (price === null || !Number.isFinite(price) || price < 0 || !Number.isFinite(price / amount)) {
    throw new QuantityError('invalid-price', 'Prisen mangler eller kan ikke brukes til å beregne enhetspris.');
  }
  return { pricePerUnit: price / amount, unit: quantity.unit, currency: 'NOK' };
}

export function normalizeOfferUnitPrice(
  offer: PlannerOffer,
  targetUnit?: BaseUnit,
  conversions?: IngredientConversions,
): NormalizedUnitPrice {
  const quantity = normalizeOfferQuantity(offer);
  const pricedQuantity = targetUnit
    ? convertIngredientQuantity(quantity, targetUnit, offer.ingredientKey, conversions)
    : quantity;
  return normalizeUnitPrice(offer.price, offer.currency, pricedQuantity);
}

export function normalizeEstimatedUnitPrice(
  estimate: PriceEstimate,
  targetUnit?: BaseUnit,
  conversions?: IngredientConversions,
): NormalizedUnitPrice {
  return normalizeUnitPrice(estimate.price, estimate.currency, normalizeIngredientQuantity(estimate, targetUnit, conversions));
}
