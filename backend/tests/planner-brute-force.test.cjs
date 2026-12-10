const assert = require('node:assert/strict');
const { test } = require('node:test');
const { BruteForcePlanner } = require('../core/src/planner/BruteForcePlanner');
const { GreedyPlanner } = require('../core/src/planner/GreedyPlanner');

const ingredient = ingredientKey => ({ingredientKey,amount:100,unit:'g'});
const recipe = (id, keys, vegetarian) =>
  ({id,title:id,servings:1,timeMinutes:20,steps:[],ingredients:keys.map(ingredient),vegetarian});
const offer = (ingredientKey, price, size = 100) =>
  ({title:ingredientKey,ingredientKey,size,price,unit:'g',pieces:1,currency:'NOK'});
const input = (recipes, offers, preferences = {}, priceEstimates = []) => ({
  preferences:{mode:'student',servings:1,dinnerCount:2,...preferences},recipes,offers,priceEstimates,
});
const ids = plan => plan.meals.map(meal => meal.recipeId);

test('finds the global minimum that cannot be reached by improving single swaps', async () => {
  const data = input([
    recipe('a',['gulrot']),recipe('b',['potet']),recipe('c',['gul-lok']),recipe('d',['gul-lok']),
  ],[offer('gulrot',4),offer('potet',4),offer('gul-lok',7,200)]);
  // a+b costs 8, either one with c or d costs 11, and c+d costs 7.
  const greedy = await new GreedyPlanner({leftoverPenalty:0}).plan(data);
  const optimal = await new BruteForcePlanner({leftoverPenalty:0}).plan(data);
  assert.equal(greedy.offerCost,8);
  assert.deepEqual(ids(optimal),['c','d']);
  assert.equal(optimal.offerCost,7);
  assert.equal(optimal.shoppingList[0].packages.purchases[0].packageCount,1);
});

test('uses the global raw-cost minimum to set the budget for the full objective', async () => {
  const data = input([
    recipe('estimated',['gulrot']),recipe('within-budget',['potet']),recipe('better-but-over-budget',['gul-lok']),
  ],[offer('potet',105,200),offer('gul-lok',106)],{dinnerCount:1},[
    {...ingredient('gulrot'),price:100,currency:'NOK'},
  ]);
  // Budget is 105: objectives are 200, 131.25 and 106, respectively.
  const optimal = await new BruteForcePlanner().plan(data);
  assert.deepEqual(ids(optimal),['within-budget']);
  assert.equal(optimal.offerCost,105);
  assert.equal(optimal.objectiveValue,131.25);
});

test('optimizes package tradeoffs across ingredients within the same global budget', async () => {
  const data = input([recipe('middag',['gulrot','potet'])],[
    offer('gulrot',50,200),offer('gulrot',52),offer('potet',50,400),offer('potet',54),
  ],{dinnerCount:1});
  // Exact packages for both cost 106. Upgrading only the potato package costs 104.
  const optimal = await new BruteForcePlanner().plan(data);
  assert.equal(optimal.offerCost,104);
  assert.deepEqual(optimal.shoppingList.map(item=>item.packages.purchasedAmount),[200,100]);
  assert.equal(optimal.objectiveValue,123.25);
});

test('keeps locks and portions and filters nonvegetarian, unmarked and excluded recipes', async () => {
  const locked = {recipeId:'locked',servings:2};
  const data = input([
    recipe('locked',['gulrot'],true),recipe('a-meat',['kjott'],false),recipe('b-unmarked',['potet']),
    recipe('c-excluded',['potet'],true),recipe('d-allergen',['egg'],true),recipe('e-good',['gulrot'],true),
  ],[offer('gulrot',10,300),offer('potet',0),offer('kjott',0),offer('egg',0)],{
    vegetarianOnly:true,lockedMeals:[locked],excludedRecipeIds:['c-excluded'],excludedIngredientKeys:['egg'],
  });
  const planner = new BruteForcePlanner({maxCombinations:1});
  const result = await planner.plan(data);
  assert.deepEqual(result.meals,[locked,{recipeId:'e-good',servings:1}]);
  assert.equal(result.offerCost,10);
  await assert.rejects(planner.plan({...data,preferences:{...data.preferences,lockedMeals:[{recipeId:'a-meat',servings:1}]}}),
    /inkompatibel: a-meat/);
});

test('rejects searches above the combination limit and allows searches at the limit', async () => {
  const recipes = ['c','a','b'].map(id=>recipe(id,['gulrot']));
  const data = input(recipes,[offer('gulrot',10)]);
  await assert.rejects(new BruteForcePlanner({maxCombinations:2}).plan(data),/overskrider grensen på 2/);
  const optimal = await new BruteForcePlanner({maxCombinations:3}).plan(data);
  assert.deepEqual(ids(optimal),['a','b']);
});

test('excludes missing prices instead of treating them as zero', async () => {
  const data = input([recipe('a',['gulrot']),recipe('b',['potet'])],[offer('potet',20)],{dinnerCount:1});
  const planner = new BruteForcePlanner();
  assert.deepEqual(ids(await planner.plan(data)),['b']);
  await assert.rejects(planner.plan({...data,offers:[]}),/fullstendig prisgrunnlag/);
});
