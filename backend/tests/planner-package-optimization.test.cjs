const assert = require('node:assert/strict');
const { test } = require('node:test');
const { optimizePackages, PackageOptimizationError } = require('../core/src/planner/packageOptimization');

const carrot = (amount, unit = 'g') => ({ingredientKey:'gulrot',amount,unit});
const pack = (size, price, unit = 'g', pieces = 1) =>
  ({title:`${pieces} × ${size} ${unit}`,ingredientKey:'gulrot',size,price,unit,pieces,currency:'NOK'});

test('finds the cheapest combination across different offers and covers the amount exactly', () => {
  const large = pack(600,6);
  const small = pack(300,4);
  const double = pack(250,9,'g',2);
  const result = optimizePackages(carrot(0.9,'kg'),[large,small,double],0.5);
  assert.deepEqual(result.purchases,[{offer:large,packageCount:1},{offer:small,packageCount:1}]);
  assert.deepEqual(
    [result.purchaseCost,result.purchasedAmount,result.leftoverAmount,result.leftoverValue,result.objectiveValue],
    [10,900,0,0,10],
  );
});

test('cost minimization allows oversupply and reports its unweighted value', () => {
  const small = pack(500,4);
  const result = optimizePackages(carrot(600),[small,pack(600,9)],0);
  assert.deepEqual(result.purchases,[{offer:small,packageCount:2}]);
  assert.equal(result.purchaseCost,8);
  assert.equal(result.purchasedAmount,1000);
  assert.equal(result.leftoverAmount,400);
  assert.ok(Math.abs(result.leftoverValue - 4.6) < 1e-10);
  assert.equal(result.objectiveValue,8);
});

test('leftover penalty can prefer a costlier package and is charged only on final leftovers', () => {
  const exact = pack(600,9);
  const result = optimizePackages(carrot(600),[pack(500,4),exact],0.5);
  assert.deepEqual(result.purchases,[{offer:exact,packageCount:1}]);
  assert.equal(result.objectiveValue,9);
  const unavoidable = optimizePackages(carrot(800),[pack(500,10)],0.5);
  assert.equal(unavoidable.leftoverValue,4);
  assert.equal(unavoidable.objectiveValue,22);
});

test('converts multipacks across ingredient units before optimizing', () => {
  const offer = pack(2,30,'stk',3);
  const result = optimizePackages(carrot(0.4,'kg'),[offer],0.5,{gulrot:{gramsPerPiece:75}});
  assert.deepEqual(result.purchases,[{offer,packageCount:1}]);
  assert.equal(result.unit,'g');
  assert.equal(result.purchasedAmount,450);
  assert.equal(result.leftoverAmount,50);
});

test('uses stable states for fractional quantities', () => {
  const offer = pack(0.1,2,'ml');
  const result = optimizePackages(carrot(0.3,'ml'),[offer],1);
  assert.deepEqual(result.purchases,[{offer,packageCount:3}]);
  assert.equal(result.leftoverAmount,0);
  assert.equal(result.objectiveValue,6);
});

test('returns no purchases for zero demand and reports missing or incompatible offers', () => {
  assert.equal(optimizePackages(carrot(0),[],1).purchaseCost,0);
  assert.throws(() => optimizePackages(carrot(100),[],0),
    error => error instanceof PackageOptimizationError && error.code === 'no-offers');
  assert.throws(() => optimizePackages(carrot(100),[{...pack(150,10),ingredientKey:'gul-lok'}],0),
    error => error instanceof PackageOptimizationError && error.code === 'incompatible-offer');
});
