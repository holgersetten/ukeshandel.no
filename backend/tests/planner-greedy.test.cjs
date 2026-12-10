const assert = require('node:assert/strict');
const { test } = require('node:test');
const { GreedyPlanner } = require('../core/src/planner/GreedyPlanner');

const meal = (recipeId, servings = 1) => ({recipeId,servings});
const ingredient = (ingredientKey, amount = 100, unit = 'g') => ({ingredientKey,amount,unit});
const recipe = (id, ...ingredients) => ({id,title:id,servings:1,timeMinutes:20,steps:[],ingredients});
const offer = (ingredientKey, price, size = 100) =>
  ({title:ingredientKey,ingredientKey,size,price,unit:'g',pieces:1,currency:'NOK'});
const input = (recipes, offers, preferences = {}, priceEstimates = []) => ({
  preferences:{mode:'student',servings:1,dinnerCount:2,...preferences},recipes,offers,priceEstimates,
});
const planner = new GreedyPlanner({leftoverPenalty:0});
const ids = plan => plan.meals.map(item => item.recipeId);

test('chooses by the incremental cost of the combined shopping list', async () => {
  const plan = await planner.plan(input([
    recipe('locked',ingredient('gulrot')),recipe('cheap-alone',ingredient('potet')),
    recipe('uses-spare',ingredient('gulrot')),
  ],[offer('gulrot',20,200),offer('potet',5)],{lockedMeals:[meal('locked')]}));
  assert.deepEqual(ids(plan),['locked','uses-spare']);
  assert.equal(plan.objectiveValue,20);
});

test('improves the greedy result through a single swap', async () => {
  const recipes = [recipe('a',ingredient('gulrot')),recipe('b',ingredient('potet')),recipe('c',ingredient('potet'))];
  const offers = [offer('gulrot',5),offer('potet',6,200)];
  const result = await planner.plan(input(recipes,offers));
  assert.deepEqual(ids(result),['c','b']);
  assert.equal(result.objectiveValue,6);
  assert.equal(result.shoppingList[0].packages.purchases[0].packageCount,1);
});

test('preserves locked dinners and their portions during swaps', async () => {
  const locked = meal('a',2);
  const plan = await planner.plan(input([
    recipe('a',ingredient('gulrot')),recipe('b',ingredient('potet')),recipe('c',ingredient('potet')),
  ],[offer('gulrot',5),offer('potet',6,200)],{lockedMeals:[locked]}));
  assert.deepEqual(plan.meals,[locked,meal('b')]);
  assert.equal(plan.objectiveValue,16);
});

test('filters excluded recipes, incompatible ingredients and unpriced candidates', async () => {
  const plan = await planner.plan(input([
    recipe('a-excluded',ingredient('gratis')),
    recipe('b-allergy',ingredient('egg')),
    recipe('c-unpriced',ingredient('ukjent')),
    recipe('d-unsupported',ingredient('gulrot',1,'pose')),
    recipe('e-good',ingredient('gulrot')),
  ],[offer('gratis',0),offer('egg',0),offer('gulrot',15)],
  {dinnerCount:1,excludedRecipeIds:['a-excluded'],excludedIngredientKeys:['egg']}));
  assert.deepEqual(ids(plan),['e-good']);
});

test('breaks equal objectives deterministically by recipe id', async () => {
  const recipes = ['c','a','b'].map(id => recipe(id,ingredient('gulrot')));
  const offers = [offer('gulrot',5)];
  const first = await planner.plan(input(recipes,offers));
  const second = await planner.plan(input([...recipes].reverse(),offers));
  assert.deepEqual(ids(first),['a','b']);
  assert.deepEqual(first,second);
});

test('returns an explicit failure if prices are incomplete or a lock conflicts with exclusions', async () => {
  const recipes = [recipe('a',ingredient('gulrot')),recipe('b',ingredient('potet'))];
  await assert.rejects(planner.plan(input(recipes,[offer('gulrot',5)])),/fullstendig prisgrunnlag/);
  await assert.rejects(planner.plan(input(recipes,[],{lockedMeals:[meal('b')]})),/låste middagene kan ikke prises/);
  await assert.rejects(planner.plan(input(recipes,[],{lockedMeals:[meal('b')],excludedIngredientKeys:['potet']})),/inkompatibel: b/);
});
