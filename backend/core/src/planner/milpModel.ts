import type { ModelData } from 'highs';
import { collectNeeds, evaluationSettings, ingredientPriceSources, summarizePlan, type IngredientNeed, type PlanEvaluationOptions, type ShoppingListItem } from './planEvaluation';
import { prepareMeals } from './plannerSearch';
import { convertIngredientQuantity, QuantityError } from './quantities';
import type { PlannerInput } from './types';

type Term = [column: number, coefficient: number];
interface Row { terms: Term[]; lower: number; upper: number }
interface Column { cost: number; estimate: number; rest: number; lower: number; upper: number; integer: boolean }
interface DemandGroup {
  need: IngredientNeed;
  demands: Term[];
}
type PriceSource = ReturnType<typeof ingredientPriceSources>;
interface PricedGroup extends DemandGroup {
  packs: (PriceSource['packages'][number] & { column: number })[];
  estimate?: number;
  averageUnitPrice: number;
}

export function buildMilpModel(input: Readonly<PlannerInput>, options: PlanEvaluationOptions) {
  const { candidates, dinnerCount, lockedMeals } = prepareMeals(input);
  const settings = evaluationSettings(options);
  const lockedById = new Map(lockedMeals.map(meal => [meal.recipeId, meal]));
  const meals = [...lockedMeals, ...candidates.filter(meal => !lockedById.has(meal.recipeId))];
  if (dinnerCount > meals.length) return undefined;
  const columns: Column[] = [];
  const rows: Row[] = [];
  const groups = new Map<string, DemandGroup[]>();
  const pricedGroups: PricedGroup[] = [];
  const addColumn = (upper: number, integer = true, lower = 0) =>
    columns.push({lower, upper, integer, cost:0, estimate:0, rest:0}) - 1;
  const constrain = (terms: Term[], lower: number, upper: number) => rows.push({terms,lower,upper});

  const recipeColumns = meals.map(meal => addColumn(1, true, Number(lockedById.has(meal.recipeId))));
  constrain(recipeColumns.map(column => [column,1]),dinnerCount,dinnerCount);
  for (const [index, meal] of meals.entries()) {
    let needs: IngredientNeed[];
    try { needs = collectNeeds([meal], input.recipes, settings.pantry, settings.conversions); }
    catch (error) {
      if (!(error instanceof QuantityError)) throw error;
      constrain([[recipeColumns[index],1]],0,0);
      continue;
    }
    for (const need of needs) {
      const alternatives = groups.get(need.ingredientKey) ?? [];
      let existing: DemandGroup | undefined;
      let amount = need.amount;
      for (const group of alternatives) {
        try {
          amount = convertIngredientQuantity(need, group.need.unit, need.ingredientKey, settings.conversions).amount;
          existing = group;
          break;
        } catch (error) {
          if (!(error instanceof QuantityError)) throw error;
        }
      }
      if (!existing) {
        existing = {need, demands:[]};
        alternatives.push(existing);
        groups.set(need.ingredientKey, alternatives);
      }
      existing.demands.push([recipeColumns[index],amount]);
    }
  }

  for (const alternatives of groups.values()) {
    const active: Term[] = [];
    for (const group of alternatives) {
      const {packages, estimatedPricePerUnit} = ingredientPriceSources(group.need,input,settings.conversions);
      const recipes: Term[] = group.demands.map(([column]) => [column,1]);
      if (!packages.length && estimatedPricePerUnit === undefined) {
        constrain(recipes,0,0);
        continue;
      }
      const used = addColumn(1);
      active.push([used,1]);
      constrain([...recipes,[used,-recipes.length]],-Infinity,0);
      constrain([...recipes,[used,-1]],0,Infinity);

      const averageUnitPrice = packages.reduce((sum, pack) => sum + pack.pricePerUnit / packages.length,0);
      const priced: PricedGroup = {...group,packs:[],estimate:estimatedPricePerUnit,averageUnitPrice};
      pricedGroups.push(priced);
      if (estimatedPricePerUnit !== undefined) {
        for (const [column,amount] of group.demands) columns[column].estimate += amount * estimatedPricePerUnit;
        continue;
      }

      // Purchased quantity minus leftovers equals the selected recipes' demand.
      const maxDemand = group.demands.reduce((sum,[,amount]) => sum + amount,0);
      const balance: Term[] = group.demands.map(([column,amount]) => [column,-amount]);
      for (const pack of packages) {
        const upper = Math.ceil(maxDemand / pack.amount);
        if (!Number.isSafeInteger(upper)) throw new RangeError('Pakningsantallet er utenfor tallområdet.');
        const column = addColumn(upper);
        columns[column].cost = pack.price;
        priced.packs.push({...pack,column});
        balance.push([column,pack.amount]);
        constrain([[column,1],[used,-upper]],-Infinity,0);
      }
      const rest = addColumn(Infinity,false);
      columns[rest].rest = averageUnitPrice;
      balance.push([rest,-1]);
      constrain(balance,0,0);
    }
    // Grams and pieces with no conversion cannot be combined for an ingredient.
    if (active.length > 1) constrain(active,0,1);
  }

  function modelData(infinity: number, maxCost?: number): ModelData {
    const cost = columns.map(column => column.cost + column.estimate);
    const constraints = maxCost === undefined ? rows : [...rows, {
      terms: cost.flatMap((amount,index): Term[] => amount ? [[index,amount]] : []),
      lower: -Infinity, upper: maxCost,
    }];
    const terms = constraints.flatMap(row => row.terms);
    const bounds = (value: number) => value === Infinity ? infinity : value === -Infinity ? -infinity : value;
    let offset = 0;
    const starts = [0,...constraints.map(row => offset += row.terms.length)];
    return {
      numCols:columns.length, numRows:constraints.length,
      colLower:columns.map(column => column.lower), colUpper:columns.map(column => bounds(column.upper)),
      colCost: maxCost === undefined ? cost : columns.map(column =>
        column.cost + (1 + settings.estimatedCostPenalty) * column.estimate + settings.leftoverPenalty * column.rest),
      rowLower:constraints.map(row => bounds(row.lower)), rowUpper:constraints.map(row => bounds(row.upper)),
      integrality:Int32Array.from(columns.map(column => Number(column.integer))),
      matrix:{format:'csr',numRows:constraints.length,numCols:columns.length,starts,
        indices:terms.map(([column]) => column),values:terms.map(([,value]) => value)},
    };
  }

  function materialize(raw: Float64Array, maxCost?: number) {
    const tolerance = 1e-8;
    if (raw.length !== columns.length) return undefined;
    const values = Array.from(raw, (value,index) => columns[index].integer ? Math.round(value) : value);
    if (values.some((value,index) => !Number.isFinite(value) || Math.abs(value - raw[index]) > tolerance ||
        value < columns[index].lower - tolerance || value > columns[index].upper + tolerance)) return undefined;
    if (rows.some(row => {
      const activity = row.terms.reduce((sum,[column,coefficient]) => sum + values[column] * coefficient,0);
      return activity < row.lower - tolerance || activity > row.upper + tolerance;
    })) return undefined;
    const selected = meals.filter((_,index) => values[recipeColumns[index]] === 1);
    const shoppingList = pricedGroups.flatMap((group): ShoppingListItem[] => {
      const amount = group.demands.reduce((sum,[column,quantity]) => sum + values[column] * quantity,0);
      if (amount === 0) return [];
      const need = {...group.need,amount};
      if (group.estimate !== undefined) return [{
        ...need,pricing:'estimate',pricePerUnit:group.estimate,cost:amount * group.estimate,
      }];

      const purchases: {offer: PlannerInput['offers'][number]; packageCount: number}[] = [];
      let purchasedAmount = 0;
      let purchaseCost = 0;
      for (const pack of group.packs) {
        const packageCount = values[pack.column];
        if (!packageCount) continue;
        purchases.push({offer:pack.offer,packageCount});
        purchasedAmount += packageCount * pack.amount;
        purchaseCost += packageCount * pack.price;
      }
      const leftoverAmount = Math.max(0,purchasedAmount - amount);
      const leftoverValue = leftoverAmount * group.averageUnitPrice;
      return [{...need,pricing:'offer',cost:purchaseCost,packages:{
        purchases, currency:'NOK', unit:need.unit, purchaseCost, purchasedAmount, leftoverAmount, leftoverValue,
        objectiveValue:purchaseCost + settings.leftoverPenalty * leftoverValue,
      }}];
    });
    const result = summarizePlan(selected,shoppingList,options);
    if (maxCost !== undefined && result.offerCost + result.estimatedCost > maxCost) return undefined;
    return result;
  }

  return {modelData, materialize};
}
