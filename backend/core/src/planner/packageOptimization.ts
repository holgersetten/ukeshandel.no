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
}

interface Frame {
  remaining: bigint;
  nextPackage: number;
  best?: Decision;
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
): Map<bigint, Decision> {
  const memo = new Map<bigint, Decision>();
  // An explicit stack evaluates the recurrence without relying on the JS call stack.
  const stack: Frame[] = [{ remaining: required, nextPackage: 0 }];
  while (stack.length) {
    const frame = stack[stack.length - 1];
    const { remaining, nextPackage } = frame;
    if (remaining <= 0n) {
      memo.set(remaining, { cost: 0, leftover: -remaining, objective: leftoverCost(-remaining), packageIndex: null });
      stack.pop();
      continue;
    }

    if (nextPackage === packages.length) {
      memo.set(remaining, frame.best!);
      stack.pop();
      continue;
    }

    const pack = packages[nextPackage];
    const next = remaining - pack.quantity;
    const tail = memo.get(next);
    if (tail === undefined) {
      stack.push({ remaining: next, nextPackage: 0 });
      continue;
    }

    const objective = pack.price + tail.objective;
    if (!frame.best || objective < frame.best.objective ||
        (objective === frame.best.objective && tail.leftover < frame.best.leftover)) {
      frame.best = { cost: pack.price + tail.cost, leftover: tail.leftover, objective, packageIndex: nextPackage };
    }
    frame.nextPackage++;
  }
  return memo;
}

/** Multiple copies of each offer may be purchased. Prices are per complete offer package. */
export function optimizePackages(
  required: RecipeIngredient,
  offers: readonly PlannerOffer[],
  leftoverPenalty: number,
  conversions?: IngredientConversions,
): PackageOptimizationResult {
  if (!Number.isFinite(leftoverPenalty) || leftoverPenalty < 0) {
    throw new PackageOptimizationError('invalid-penalty', 'Reststraffen må være et endelig, ikke-negativt tall.');
  }
  if (required.amount === 0) {
    const { unit } = normalizeIngredientQuantity({ ...required, amount: 1 }, undefined, conversions);
    return { purchases: [], currency: 'NOK', unit, purchaseCost: 0, purchasedAmount: 0, leftoverAmount: 0,
      leftoverValue: 0, objectiveValue: 0 };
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
  const decisions = solvePackages(requiredTicks, packages, leftoverCost);
  const best = decisions.get(requiredTicks)!;

  const counts = packages.map(() => 0);
  for (let remaining = requiredTicks; remaining > 0n;) {
    const index = decisions.get(remaining)!.packageIndex!;
    counts[index]++;
    remaining -= packages[index].quantity;
  }
  const purchasedAmount = fromTicks(requiredTicks + best.leftover);
  const leftoverAmount = fromTicks(best.leftover);
  const leftoverValue = leftoverAmount * averageUnitPrice;
  if (![purchasedAmount, leftoverValue, best.cost, best.objective].every(Number.isFinite)) {
    throw new PackageOptimizationError('numeric-overflow', 'Mengde eller kostnad er utenfor tallområdet.');
  }
  return {
    purchases: offers.map((offer, index) => ({ offer, packageCount: counts[index] })).filter(purchase => purchase.packageCount > 0),
    currency: 'NOK', unit, purchaseCost: best.cost, purchasedAmount, leftoverAmount, leftoverValue,
    objectiveValue: best.objective,
  };
}
