const assert = require('node:assert/strict');
const { test } = require('node:test');
const { ingredientConversionEstimates } = require('../core/src/config/ingredientConversions');
const { getIngredientBank } = require('../core/src/config/ingredientKeys');
const {
  QuantityError, normalizeQuantity, normalizeIngredientQuantity, normalizeOfferQuantity,
  normalizeOfferUnitPrice, normalizeEstimatedUnitPrice,
} = require('../core/src/planner/quantities');

const offer = {title:'Tilbud', ingredientKey:null, price:60, currency:'NOK'};
const conversions = {
  gulrot:{gramsPerPiece:75},
  'gul-lok':{gramsPerPiece:125},
  hvetemel:{gramsPerMilliliter:0.6},
  hvitlok:{gramsPerRecipeUnit:{fedd:4}},
  brod:{gramsPerRecipeUnit:{skive:35}},
};
const errorCode = code => error => error instanceof QuantityError && error.code === code;

test('standard conversions refer to registered ingredients and are marked as estimates', () => {
  const keys = new Set(Object.values(getIngredientBank()).flat().map(row => row.ingredientKey));
  const recipes = require('../../persistence/data/oppskrifter-testsett.json');
  for (const recipe of recipes) {
    for (const ingredient of recipe.ingredients) assert.ok(keys.has(ingredient.ingredientKey),ingredient.ingredientKey);
  }
  for (const [key, conversion] of Object.entries(ingredientConversionEstimates)) {
    assert.ok(keys.has(key),key);
    assert.equal(conversion.estimated,true);
    assert.ok(conversion.source.startsWith('https://'));
  }
  const flour = normalizeIngredientQuantity(
    {ingredientKey:'hvetemel',amount:2,unit:'dl'},'g',ingredientConversionEstimates,
  );
  assert.equal(flour.unit,'g');
  assert.ok(Math.abs(flour.amount - 110) < 1e-10);
  assert.throws(() => normalizeIngredientQuantity(
    {ingredientKey:'fiskeburger',amount:1,unit:'stk'},'g',ingredientConversionEstimates,
  ),errorCode('missing-conversion'));
});

test('normalizes weight, volume and count to base units', () => {
  assert.deepEqual(normalizeQuantity(0.75,' KG '),{amount:750,unit:'g'});
  assert.deepEqual(normalizeQuantity(2,'hg'),{amount:200,unit:'g'});
  assert.deepEqual(normalizeQuantity(1.5,'l'),{amount:1500,unit:'ml'});
  assert.deepEqual(normalizeQuantity(4,'stk.'),{amount:4,unit:'stk'});
});

test('normalizes common recipe measures to milliliters', () => {
  assert.deepEqual(normalizeQuantity(2,'ss'),{amount:30,unit:'ml'});
  assert.deepEqual(normalizeQuantity(0.5,'ts'),{amount:2.5,unit:'ml'});
  assert.deepEqual(normalizeQuantity(2.5,'dl'),{amount:250,unit:'ml'});
});

test('uses supplied weights for each ingredient in both directions', () => {
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'gulrot',amount:2,unit:'stk'},'g',conversions),{amount:150,unit:'g'});
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'gul-lok',amount:2,unit:'stk'},'g',conversions),{amount:250,unit:'g'});
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'gul-lok',amount:0.25,unit:'kg'},'stk',conversions),{amount:2,unit:'stk'});
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'hvetemel',amount:1,unit:'dl'},'g',conversions),{amount:60,unit:'g'});
});

test('converts cloves and slices using ingredient data', () => {
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'hvitlok',amount:2,unit:'fedd'},'g',conversions),{amount:8,unit:'g'});
  assert.deepEqual(normalizeIngredientQuantity({ingredientKey:'brod',amount:3,unit:'skiver'},'g',conversions),{amount:105,unit:'g'});
  assert.throws(() => normalizeIngredientQuantity({ingredientKey:'hvitlok',amount:2,unit:'fedd'}),errorCode('missing-conversion'));
});

test('uses the total package quantity for prices in kroner', () => {
  assert.deepEqual(normalizeOfferQuantity({size:0.4,unit:'kg',pieces:3}),{amount:1200,unit:'g'});
  assert.deepEqual(normalizeOfferUnitPrice({...offer,size:0.4,unit:'kg',pieces:3}),{pricePerUnit:0.05,unit:'g',currency:'NOK'});
  assert.deepEqual(normalizeOfferUnitPrice({...offer,size:1.5,unit:'l',pieces:2}),{pricePerUnit:0.02,unit:'ml',currency:'NOK'});
  assert.deepEqual(normalizeOfferUnitPrice({...offer,size:6,unit:'stk',pieces:2}),{pricePerUnit:5,unit:'stk',currency:'NOK'});
  assert.deepEqual(normalizeOfferQuantity({pieces:3}),{amount:3,unit:'stk'});
});

test('normalizes offer and estimate prices to a requested comparable unit', () => {
  const onionOffer = {...offer, ingredientKey:'gul-lok', size:3, unit:'stk', pieces:2};
  assert.deepEqual(normalizeOfferUnitPrice(onionOffer,'g',conversions),{pricePerUnit:0.08,unit:'g',currency:'NOK'});
  assert.deepEqual(normalizeEstimatedUnitPrice({ingredientKey:'gul-lok',amount:0.25,unit:'kg',price:20,currency:'NOK'},'stk',conversions),{pricePerUnit:10,unit:'stk',currency:'NOK'});
});

test('reports missing conversions and rejects invalid quantities, units and price data', () => {
  assert.throws(() => normalizeIngredientQuantity({ingredientKey:'gul-lok',amount:2,unit:'stk'},'g'),errorCode('missing-conversion'));
  assert.throws(() => normalizeIngredientQuantity({ingredientKey:'gul-lok',amount:2,unit:'ss'},'g',conversions),errorCode('missing-conversion'));
  assert.throws(() => normalizeQuantity(1,'pose'),errorCode('unsupported-unit'));
  assert.throws(() => normalizeQuantity(Infinity,'g'),errorCode('invalid-quantity'));
  assert.throws(() => normalizeOfferQuantity({size:400,unit:'g',pieces:0}),errorCode('invalid-quantity'));
  assert.throws(() => normalizeOfferQuantity({pieces:1}),errorCode('missing-package-size'));
  assert.throws(() => normalizeOfferQuantity({unit:'g',pieces:2}),errorCode('missing-package-size'));
  assert.throws(() => normalizeOfferUnitPrice({...offer,size:3,unit:'kg',price:null}),errorCode('invalid-price'));
  assert.throws(() => normalizeOfferUnitPrice({...offer,size:3,unit:'kg',currency:'EUR'}),errorCode('unsupported-currency'));
});
