const assert = require('node:assert/strict');
const { test } = require('node:test');
const { MilpPlanner, MilpNoSolutionError } = require('../core/src/planner/MilpPlanner');
const { BruteForcePlanner } = require('../core/src/planner/BruteForcePlanner');
const { GreedyPlanner } = require('../core/src/planner/GreedyPlanner');

const ingredient = (ingredientKey, amount = 100, unit = 'g') => ({ingredientKey,amount,unit});
const recipe = (id, ingredients, vegetarian) => ({id,title:id,servings:1,timeMinutes:20,steps:[],ingredients,vegetarian});
const offer = (ingredientKey, price, size = 100, unit = 'g') =>
  ({title:ingredientKey,ingredientKey,size,price,unit,pieces:1,currency:'NOK'});
const input = (recipes, offers, preferences = {}, priceEstimates = []) => ({
  preferences:{mode:'student',servings:1,dinnerCount:2,...preferences},recipes,offers,priceEstimates,
});
const ids = plan => plan.meals.map(meal => meal.recipeId);
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-8, `${actual} != ${expected}`);

async function compare(data, options) {
  const expected = await new BruteForcePlanner(options).plan(data);
  const actual = await new MilpPlanner(options).plan(data);
  assert.equal(actual.solverStatus,'optimal');
  close(actual.objectiveValue,expected.objectiveValue);
  assert.ok(actual.offerCost + actual.estimatedCost <= actual.costLimit);
  return actual;
}

test('HiGHS and brute force get 7 kroner where greedy gets 8', async () => {
  const data = input([
    recipe('a',[ingredient('gulrot')]),recipe('b',[ingredient('potet')]),
    recipe('c',[ingredient('gul-lok')]),recipe('d',[ingredient('gul-lok')]),
  ],[offer('gulrot',4),offer('potet',4),offer('gul-lok',7,200)]);
  const options = {leftoverPenalty:0};
  assert.equal((await new GreedyPlanner(options).plan(data)).offerCost,8);
  const plan = await compare(data,options);
  assert.equal(plan.minimumCost,7);
  assert.equal(plan.offerCost,7);
  assert.deepEqual(ids(plan),['c','d']);
  assert.equal(plan.shoppingList[0].packages.purchases[0].packageCount,1);
});

test('optimizes integer pack combinations under the same 5 percent limit as brute force', async () => {
  const data = input([recipe('middag',[ingredient('gulrot'),ingredient('potet')])],[
    offer('gulrot',50,200),offer('gulrot',52),offer('potet',50,400),offer('potet',54),
  ],{dinnerCount:1});
  const plan = await compare(data);
  assert.equal(plan.minimumCost,100);
  assert.equal(plan.costLimit,105);
  assert.equal(plan.offerCost,104);
  assert.deepEqual(plan.shoppingList.map(item=>item.packages.purchasedAmount),[200,100]);
});

test('accounts for estimated costs, filters, conversions and locked portions', async () => {
  const locked = {recipeId:'locked',servings:2};
  const data = input([
    recipe('locked',[ingredient('gulrot',1,'stk')],true),
    recipe('estimated',[ingredient('potet')],true),recipe('cheaper-objective',[ingredient('gul-lok')],true),
    recipe('excluded',[ingredient('gulrot')],true),recipe('has-egg',[ingredient('egg')],true),
    recipe('nonvegetarian',[ingredient('gulrot')],false),recipe('unmarked',[ingredient('gulrot')]),
  ],[offer('gulrot',20,200),offer('gul-lok',84)],{
    lockedMeals:[locked],vegetarianOnly:true,excludedRecipeIds:['excluded'],excludedIngredientKeys:['egg'],
  },[{...ingredient('potet'),price:80,currency:'NOK'}]);
  const plan = await compare(data,{conversions:{gulrot:{gramsPerPiece:100}}});
  assert.deepEqual(plan.meals,[locked,{recipeId:'cheaper-objective',servings:1}]);
  assert.equal(plan.minimumCost,100);
  assert.equal(plan.offerCost,104);
});

test('different quantity dimensions for one ingredient require a supplied conversion', async () => {
  const data = input([
    recipe('a',[ingredient('gulrot')]),recipe('b',[ingredient('gulrot',1,'stk')]),
    recipe('c',[ingredient('potet')]),
  ],[offer('gulrot',10,200),offer('gulrot',2,1,'stk'),offer('potet',5)]);
  const without = await compare(data,{conversions:{}});
  assert.deepEqual(ids(without),['b','c']);
  const withConversion = await compare(data,{conversions:{gulrot:{gramsPerPiece:100}}});
  assert.deepEqual(ids(withConversion),['a','b']);
  assert.equal(withConversion.offerCost,4);
});

test('distinguishes infeasibility and a time limit without an incumbent', async () => {
  const data = input([recipe('a',[ingredient('gulrot')])],[],{dinnerCount:1});
  assert.deepEqual(await new MilpPlanner().solve(data),{solverStatus:'no-solution',reason:'infeasible'});
  const timed = new MilpPlanner({timeLimitSeconds:0});
  assert.deepEqual(await timed.solve(data),{solverStatus:'no-solution',reason:'time-limit'});
  await assert.rejects(timed.plan(data),error=>error instanceof MilpNoSolutionError && error.reason === 'time-limit');
});

test('returns a feasible incumbent without claiming optimality when time runs out', async () => {
  class LimitedPlanner extends MilpPlanner {
    runStage(highs, data, seconds, start) {
      if (start) return {status:highs.constants.modelStatus.timeLimit,values:undefined};
      return super.runStage(highs,data,seconds,start);
    }
  }
  class UnprovenBaseline extends MilpPlanner {
    runStage(highs, data, seconds, start) {
      const {values} = super.runStage(highs,data,seconds,start);
      return {status:highs.constants.modelStatus.timeLimit,values};
    }
  }
  const data = input([recipe('a',[ingredient('gulrot')])],[offer('gulrot',10)],{dinnerCount:1});
  const limited = await new LimitedPlanner().plan(data);
  assert.equal(limited.solverStatus,'feasible');
  assert.equal(limited.minimumCost,10);
  assert.equal(limited.offerCost,10);
  const unproven = await new UnprovenBaseline().plan(data);
  assert.equal(unproven.solverStatus,'feasible');
  assert.equal(unproven.minimumCost,null);
  assert.equal(unproven.costLimit,null);
});
