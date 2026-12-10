import {
  convertIngredientQuantity, normalizeIngredientQuantity, normalizeOfferQuantity, normalizeUnitPrice,
  type BaseUnit, type IngredientConversions,
} from './quantities';
import type { PlannerOffer, RecipeIngredient } from './types';

export interface PackageOptimizationResult {
  purchases: { offer: PlannerOffer; packageCount: number }[];
  currency: 'NOK';
  unit: BaseUnit;
  purchaseCost: number;
  purchasedAmount: number;
  leftoverAmount: number;
  leftoverValue: number;
  objectiveValue: number;
}

export class PackageOptimizationError extends Error {
  constructor(readonly code: 'no-offers' | 'incompatible-offer' | 'invalid-penalty' | 'numeric-overflow', message: string) {
    super(message);
    this.name = 'PackageOptimizationError';
  }
}

interface Package {
  quantity: bigint;
  price: number;
}

interface Decision {
  cost: number;
  leftover: bigint;
  objective: number;
  packageIndex: number | null;
  tail?: Decision;
}

interface Frame {
  remaining: bigint;
  nextPackage: number;
  choices: Decision[];
}

/** Keeps only choices that trade higher purchase cost for a lower objective. */
export function costFrontier<T extends { cost: number; objective: number }>(choices: T[]): T[] {
  const frontier: T[] = [];
  for (const choice of choices.sort((a,b) => a.cost - b.cost || a.objective - b.objective)) {
    if (!frontier.length || choice.objective < frontier[frontier.length - 1].objective) frontier.push(choice);
  }
  return frontier;
}

// Use a common decimal scale so repeated subtraction produces stable memo keys.
function decimalParts(amount: number) {
  const [mantissa, exponent = '0'] = amount.toString().split('e');
  const [whole, fraction = ''] = mantissa.split('.');
  return { coefficient: BigInt(whole + fraction), decimals: fraction.length - Number(exponent) };
}

function solvePackages(
  required: bigint,
  packages: readonly Package[],
  leftoverCost: (extra: bigint) => number,
  maxCost?: number,
): Decision[] {
  const memo = new Map<bigint, Decision[]>();
  // An explicit stack evaluates the recurrence without relying on the JS call stack.
  const stack: Frame[] = [{ remaining: required, nextPackage: 0, choices: [] }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const { remaining, nextPackage } = frame;
    if (remaining <= 0n) {
      memo.set(remaining, [{ cost: 0, leftover: -remaining, objective: leftoverCost(-remaining), packageIndex: null }]);
      stack.pop();
      continue;
    }

    if (nextPackage === packages.length) {
      memo.set(remaining, maxCost === undefined ? frame.choices : costFrontier(frame.choices));
      stack.pop();
      continue;
    }

    const pack = packages[nextPackage];
    const next = remaining - pack.quantity;
    const tails = memo.get(next);
    if (tails === undefined) {
      stack.push({ remaining: next, nextPackage: 0, choices: [] });
      continue;
    }

    for (const tail of tails) {
      const cost = pack.price + tail.cost;
      const objective = pack.price + tail.objective;
      const choice = { cost, objective, leftover: tail.leftover, packageIndex: nextPackage, tail };
      if (maxCost !== undefined) {
        if (cost <= maxCost) frame.choices.push(choice);
      } else {
        const [best] = frame.choices;
        if (!best || objective < best.objective || (objective === best.objective && tail.leftover < best.leftover)) {
          frame.choices[0] = choice;
        }
      }
    }
    frame.nextPackage++;
  }
  return memo.get(required)!;
}

/** Multiple copies of each offer may be purchased. Prices are per complete offer package. */
export function optimizePackages(
  required: RecipeIngredient,
  offers: readonly PlannerOffer[],
  leftoverPenalty: number,
  conversions?: IngredientConversions,
): PackageOptimizationResult {
  return packageChoices(required, offers, leftoverPenalty, conversions)[0];
}

export function optimizePackageOptions(
  required: RecipeIngredient,
  offers: readonly PlannerOffer[],
  leftoverPenalty: number,
  maxCost: number,
  conversions?: IngredientConversions,
): PackageOptimizationResult[] {
  if (!Number.isFinite(maxCost) || maxCost < 0) throw new RangeError('Kostnadstaket må være endelig og ikke-negativt.');
  return packageChoices(required, offers, leftoverPenalty, conversions, maxCost);
}

function packageChoices(
  required: RecipeIngredient,
  offers: readonly PlannerOffer[],
  leftoverPenalty: number,
  conversions?: IngredientConversions,
  maxCost?: number,
): PackageOptimizationResult[] {
  if (!Number.isFinite(leftoverPenalty) || leftoverPenalty < 0) {
    throw new PackageOptimizationError('invalid-penalty', 'Reststraffen må være et endelig, ikke-negativt tall.');
  }
  if (required.amount === 0) {
    const { unit } = normalizeIngredientQuantity({ ...required, amount: 1 }, undefined, conversions);
    return [{ purchases: [], currency: 'NOK', unit, purchaseCost: 0, purchasedAmount: 0, leftoverAmount: 0,
      leftoverValue: 0, objectiveValue: 0 }];
  }
  const { amount, unit } = normalizeIngredientQuantity(required, undefined, conversions);
  if (!offers.length) throw new PackageOptimizationError('no-offers', `Ingen pakninger for ${required.ingredientKey}.`);

  const candidates = offers.map(offer => {
    if (offer.ingredientKey !== required.ingredientKey) {
      throw new PackageOptimizationError('incompatible-offer', `Tilbudet matcher ikke ingrediensen: ${offer.title}.`);
    }
    const quantity = convertIngredientQuantity(normalizeOfferQuantity(offer), unit, offer.ingredientKey, conversions);
    const price = normalizeUnitPrice(offer.price, offer.currency, quantity);
    return { amount: quantity.amount, price: offer.price!, pricePerUnit: price.pricePerUnit };
  });
  const averageUnitPrice = candidates.reduce((sum, pack) => sum + pack.pricePerUnit / candidates.length, 0);
  const [demand, ...sizes] = [amount, ...candidates.map(pack => pack.amount)].map(decimalParts);
  const decimals = Math.max(demand.decimals, ...sizes.map(size => size.decimals));
  const toTicks = (value: ReturnType<typeof decimalParts>) => value.coefficient * 10n ** BigInt(decimals - value.decimals);
  const fromTicks = (value: bigint) => Number(`${value}e${-decimals}`);
  const requiredTicks = toTicks(demand);
  const packages = candidates.map(({price}, index) => ({ price, quantity: toTicks(sizes[index]) }));
  const leftoverCost = (extra: bigint) => leftoverPenalty === 0 ? 0 : leftoverPenalty * (fromTicks(extra) * averageUnitPrice);
  return solvePackages(requiredTicks, packages, leftoverCost, maxCost).map(decision => {
    const counts = packages.map(() => 0);
    for (let step = decision; step.packageIndex !== null; step = step.tail!) counts[step.packageIndex]++;
    const purchasedAmount = fromTicks(requiredTicks + decision.leftover);
    const leftoverAmount = fromTicks(decision.leftover);
    const leftoverValue = leftoverAmount * averageUnitPrice;
    if (![purchasedAmount, leftoverValue, decision.cost, decision.objective].every(Number.isFinite)) {
      throw new PackageOptimizationError('numeric-overflow', 'Mengde eller kostnad er utenfor tallområdet.');
    }
    return {
      purchases: offers.map((offer, index) => ({ offer, packageCount: counts[index] })).filter(purchase => purchase.packageCount > 0),
      currency: 'NOK', unit, purchaseCost: decision.cost, purchasedAmount, leftoverAmount, leftoverValue,
      objectiveValue: decision.objective,
    };
  });
}
