const assert = require('node:assert/strict');
const { test } = require('node:test');
const { evaluatePlan } = require('../core/src/planner/planEvaluation');

const ingredient = (ingredientKey, amount, unit = 'g') => ({ingredientKey,amount,unit});
const recipe = (id, servings, ingredients) => ({id,title:id,servings,timeMinutes:20,steps:[],ingredients});
const pack = (ingredientKey, size, price, unit = 'g', pieces = 1) =>
  ({title:ingredientKey,ingredientKey,size,price,unit,pieces,currency:'NOK'});
const estimate = (ingredientKey, amount, price, unit = 'g') =>
  ({...ingredient(ingredientKey,amount,unit),price,currency:'NOK'});

test('scales meals, aggregates needs and applies both costs and penalties', () => {
  const recipes = [
    recipe('suppe',4,[ingredient('gulrot',0.4,'kg'),ingredient('matflote',2,'dl'),ingredient('salt',1,'ts')]),
    recipe('wok',2,[ingredient('gulrot',2,'stk')]),
  ];
  const meals = [{recipeId:'suppe',servings:2},{recipeId:'wok',servings:4}];
  const offer = pack('gulrot',200,20,'g',2);
  const result = evaluatePlan(meals, {
    recipes, offers:[offer],priceEstimates:[estimate('matflote',1,250,'l')],
  }, {conversions:{gulrot:{gramsPerPiece:100}}});
  assert.deepEqual(result.meals,meals);
  assert.deepEqual([result.offerCost,result.estimatedCost,result.leftoverValue,result.priceCoverage,result.objectiveValue],
    [40,25,10,40 / 65,95]);
  assert.equal(result.shoppingList.length,2);
  const [carrots, cream] = result.shoppingList;
  assert.equal(carrots.amount,600);
  assert.deepEqual(carrots.packages.purchases,[{offer,packageCount:2}]);
  assert.equal(carrots.packages.purchasedAmount,800);
  assert.equal(carrots.packages.leftoverAmount,200);
  assert.deepEqual(cream,{ingredientKey:'matflote',amount:100,unit:'ml',pricing:'estimate',cost:25,pricePerUnit:0.25});
});

test('keeps unpriced ingredients on the shopping list and withholds coverage and the objective', () => {
  const result = evaluatePlan([{recipeId:'middag',servings:2}], {
    recipes:[recipe('middag',2,[ingredient('gulrot',100),ingredient('potet',400)])],
    offers:[pack('gulrot',100,10),pack('potet',200,null)],
    priceEstimates:[estimate('potet',1,5,'stk')],
  });
  assert.equal(result.priceCoverage,null);
  assert.equal(result.offerCost,10);
  assert.equal(result.objectiveValue,null);
  assert.deepEqual(result.unpricedIngredients,[ingredient('potet',400)]);
  assert.deepEqual(result.shoppingList[1],{...ingredient('potet',400),pricing:'unpriced',cost:null});
});

test('falls back to a compatible estimate when an offer cannot be normalized', () => {
  const result = evaluatePlan([{recipeId:'middag',servings:1}], {
    recipes:[recipe('middag',1,[ingredient('gulrot',400)])],
    offers:[pack('gulrot',2,10,'stk')],
    priceEstimates:[estimate('gulrot',1,30,'kg'),estimate('gulrot',1,20,'kg')],
  }, {estimatedCostPenalty:0,conversions:{}});
  assert.equal(result.estimatedCost,8);
  assert.equal(result.objectiveValue,8);
  assert.equal(result.shoppingList[0].pricing,'estimate');
});

test('handles repeated meals and configurable pantry exclusions including plans with no purchases', () => {
  const data = {
    recipes:[recipe('middag',1,[ingredient('egg',1,'stk')])],
    offers:[],priceEstimates:[estimate('egg',1,5,'stk')],
  };
  const meals = [{recipeId:'middag',servings:1},{recipeId:'middag',servings:2}];
  assert.equal(evaluatePlan(meals,data).shoppingList[0].amount,3);
  const empty = evaluatePlan(meals,data,{pantryIngredientKeys:['egg']});
  assert.deepEqual(empty.shoppingList,[]);
  assert.equal(empty.priceCoverage,null);
  assert.equal(empty.objectiveValue,0);
});

const coverageCases = [
  {label:'offers cover 800 of 1000 kroner',offerPrice:800,estimatePrice:200,coverage:0.80},
  {label:'the entire cost is estimated',estimatePrice:500,coverage:0},
  {label:'the entire cost is from offers',offerPrice:500,coverage:1},
  {label:'an ingredient has no price',offerPrice:800,missingPrice:true,coverage:null},
  {label:'all ingredients have a zero price',offerPrice:0,estimatePrice:0,coverage:null},
];
for (const {label,offerPrice,estimatePrice,missingPrice,coverage} of coverageCases) {
  test(`price coverage when ${label}`, () => {
    const ingredients = [];
    if (offerPrice !== undefined) ingredients.push(ingredient('gulrot',100));
    if (estimatePrice !== undefined || missingPrice) ingredients.push(ingredient('potet',100));
    const result = evaluatePlan([{recipeId:'middag',servings:1}], {
      recipes:[recipe('middag',1,ingredients)],
      offers:offerPrice === undefined ? [] : [pack('gulrot',100,offerPrice)],
      priceEstimates:estimatePrice === undefined ? [] : [estimate('potet',100,estimatePrice)],
    });
    assert.equal(result.priceCoverage,coverage);
  });
}

test('surfaces missing conversions for mixed recipe measures of one ingredient', () => {
  const data = {
    recipes:[recipe('suppe',1,[ingredient('gulrot',100)]),recipe('wok',1,[ingredient('gulrot',1,'stk')])],
    offers:[],priceEstimates:[],
  };
  assert.throws(() => evaluatePlan([{recipeId:'suppe',servings:1},{recipeId:'wok',servings:1}],data,{conversions:{}}),
    {code:'missing-conversion'});
});

test('uses standard ingredient estimates to match pieces, cloves and slices to weight offers', () => {
  const result = evaluatePlan([{recipeId:'middag',servings:1}], {
    recipes:[recipe('middag',1,[ingredient('gulrot',2,'stk'),ingredient('hvitlok',2,'fedd'),ingredient('brod',3,'skiver')])],
    offers:[pack('gulrot',180,10),pack('hvitlok',55,5),pack('brod',400,20)],
    priceEstimates:[],
  });
  assert.equal(result.offerCost,35);
  assert.equal(result.priceCoverage,1);
  assert.deepEqual(result.unpricedIngredients,[]);
  assert.equal(result.shoppingList[1].amount,5);
  assert.equal(result.shoppingList[2].amount,120);
});
