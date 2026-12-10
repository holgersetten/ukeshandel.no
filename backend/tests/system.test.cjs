const {test,after,afterEach,mock}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');const os=require('node:os');const path=require('node:path');
const Database=require('better-sqlite3');
const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'ukeshandel-test-'));
process.env.DB_PATH=path.join(temporary,'test.db');
process.env.OFFERS_DIR=path.join(temporary,'offers');
process.env.CATEGORIES_FILE=path.join(__dirname,'../persistence/src/resources/categories.json');
process.env.SKIP_AI='true';
process.env.ADMIN_API_KEY='test-admin';
fs.mkdirSync(process.env.OFFERS_DIR);
// Representative old rows: same name across stores, manual priority, conflicting manual corrections.
const old=new Database(process.env.DB_PATH);
old.exec(`CREATE TABLE category_cache(product_key TEXT PRIMARY KEY,main_category TEXT,sub_category TEXT,source TEXT,confidence_main REAL,confidence_sub REAL)`);
const insert=old.prepare('INSERT INTO category_cache VALUES (?,?,?,?,?,?)');
insert.run('TINE Melk|1l|x1|meny','Meieri og egg','Melk','manual',1,1);
insert.run('tine melk|kiwi','Drikkevarer','Juice og saft','ai',.99,.99);
insert.run('konflikt|meny','Middag og ferdigmat','Pasta og nudler','manual',1,1);
insert.run('konflikt|kiwi','Middag og ferdigmat','Ris og korn','manual',1,1);
insert.run('gammel usikker|meny','Middag og ferdigmat','Pasta og nudler','ai',.7,.7);
old.close();
const database=require('../core/src/db/db');database.initDb();
const db=database.getDb();const categories=require('../core/src/config/categories');
const cache=require('../core/src/db/categoryCacheRepo');
const service=require('../core/src/services/categoryService').default;
const offers=require('../core/src/services/offerService').default;
const ai=require('../core/src/services/aiCategorization');
const updater=require('../core/src/services/offerUpdateService');
const id=name=>categories.getCategories().find(c=>c.name===name).id;
const lasagne={title:'  VegetarLASAGNE! ',store:'Meny',price:35,currency:'NOK',size:500,unit:'g',offerId:'one',description:'Vegetarisk ferdigrett'};
fs.writeFileSync(path.join(process.env.OFFERS_DIR,'meny_offers.json'),JSON.stringify([{...lasagne,productKey:'old',mainCategory:'old',ingredientKey:'old'}]));
afterEach(()=>{mock.restoreAll();process.env.SKIP_AI='true';delete process.env.OPENAI_API_KEY;});
after(()=>{database.closeDb();assert.equal(path.dirname(temporary),fs.realpathSync(os.tmpdir()));assert.ok(path.basename(temporary).startsWith('ukeshandel-test-'));fs.rmSync(temporary,{recursive:true});});

test('image payload extraction supports nested Tjek image objects and direct URLs',()=>{
  const imageService=require('../persistence/src/services/imageService').default;
  assert.equal(imageService.extractFirstImageUrl({view:{url:'https://example.com/view.jpg'}}),'https://example.com/view.jpg');
  assert.equal(imageService.extractFirstImageUrl({zoom:'https://example.com/zoom.jpg'}),'https://example.com/zoom.jpg');
  assert.equal(imageService.extractFirstImageUrl({images:[{thumb:{url:'https://example.com/thumb.jpg'}}]}),'https://example.com/thumb.jpg');
  assert.equal(imageService.extractFirstImageUrl({}),null);
});

test('migration preserves manual decisions, marks conflicts and creates a backup; restart is idempotent',()=>{
  assert.equal(cache.get('tine melk').source,'manual');assert.deepEqual(cache.get('tine melk').categoryIds,[id('Melk')]);
  assert.equal(cache.get('konflikt').needsReview,true);assert.equal(cache.get('konflikt').categoryIds.length,2);
  assert.equal(db.prepare('SELECT count(*) AS n FROM category_cache').get().n,5);
  assert.ok(fs.readdirSync(temporary).some(n=>n.includes('before-normalized')));
  const before=cache.getAll();database.initDb();assert.deepEqual(cache.getAll(),before);
});
test('fresh database and empty cache migrate without price tables',()=>{
  const fresh=new Database(':memory:');fresh.pragma('foreign_keys=ON');
  require('../core/src/db/categoryMigration').migrateCategories(fresh);
  const tree=JSON.parse(fs.readFileSync(process.env.CATEGORIES_FILE,'utf8'));
  assert.equal(fresh.prepare('SELECT count(*) AS n FROM categories').get().n,Object.values(tree).reduce((total, children)=>total+1+children.length,0));
  assert.equal(fresh.prepare("SELECT name FROM sqlite_master WHERE name='price_history'").get(),undefined);fresh.close();
});
test('two direct categories inherit their ancestors; title and source offer fields remain untouched',async()=>{
  service.setManualCategory('vegetarlasagne',[id('Ferdigretter'),id('Vegetar og vegansk')]);
  const result=(await offers.getAllOffers())[0];
  for(const key of Object.keys(lasagne)) assert.deepEqual(result[key],lasagne[key]);
  assert.ok(!('productKey' in result));assert.equal(result.ingredientKey,null);
  assert.deepEqual(new Set(result.categoryIds),new Set([id('Ferdigretter'),id('Vegetar og vegansk')]));
  assert.ok(result.effectiveCategoryIds.includes(id('Middag og ferdigmat')));
  assert.equal(result.normalizedName,'vegetarlasagne');
  assert.deepEqual(service.categorizeOffer({...lasagne,store:'Kiwi',size:1000}).categoryIds,result.categoryIds);
});
test('one AI request per normalized name across stores; leaf suggestions do not require confidence',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const call=mock.method(ai,'batchCategorizeWithAI',async products=>{assert.equal(products.length,1);return new Map([[products[0].normalizedName,{categoryIds:[id('Ferdigretter'),id('Vegetar og vegansk')],ingredientKey:null}]]);});
  const input=[{...lasagne,title:'NY Lasagne'},{...lasagne,title:'  ny  lasagne ',store:'Kiwi'}];
  await service.categorizeOffers(input);await service.categorizeOffers(input);
  assert.equal(call.mock.callCount(),1);assert.equal(cache.get('ny lasagne').needsReview,false);
});
test('ingredient backfill preserves existing categories and reuses the ingredient key',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const before=cache.get('tine melk');
  const call=mock.method(ai,'batchCategorizeWithAI',async products=>{
    assert.deepEqual(products.map(({normalizedName,needsCategory,needsIngredient})=>
      [normalizedName,needsCategory,needsIngredient]),[['tine melk',false,true]]);
    return new Map([['tine melk',{ingredientKey:'melk',categoryIds:[id('Ris og korn')]}]]);
  });
  await service.categorizeOffers([{title:'Tine melk'}]);
  await service.categorizeOffers([{title:'Tine melk'}]);
  assert.equal(call.mock.callCount(),1);
  assert.deepEqual(cache.get('tine melk'),before);
  assert.equal(service.categorizeOffer({title:'Tine melk'}).ingredientKey,'melk');
});
test('completed AI batches survive a later network failure',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const batchSizes=[];
  mock.method(ai,'batchCategorizeWithAI',async products=>{
    batchSizes.push(products.length);
    if(batchSizes.length===2) throw Error('network');
    return new Map(products.map(p=>[p.normalizedName,{categoryIds:[id('Ris og korn')],ingredientKey:null}]));
  });
  const input=Array.from({length:11},(_,i)=>({title:'batch product '+i}));
  await assert.rejects(service.categorizeOffers(input),/network/);
  assert.ok(cache.get('batch product 0'));assert.equal(cache.get('batch product 10'),null);
  await service.categorizeOffers(input);
  assert.deepEqual(batchSizes,[10,1,1]);assert.ok(cache.get('batch product 10'));
});
test('invalid/missing AI answer is reviewed rather than repeatedly billed',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const call=mock.method(ai,'batchCategorizeWithAI',async()=>new Map([
    ['no suitable category', {categoryIds:[],ingredientKey:null}],
  ]));
  const input=[{title:'missing result'},{title:'no suitable category'}];
  await service.categorizeOffers(input);await service.categorizeOffers(input);
  assert.equal(call.mock.callCount(),1);assert.equal(cache.get('missing result').needsReview,true);
  assert.equal(cache.get('missing result').reviewReason,'AI returnerte ingen gyldig kategorisering');
  const empty=cache.get('no suitable category');
  assert.equal(empty.needsReview,true);
  assert.equal(empty.reviewReason,'KI fant ingen passende kategori');
  assert.deepEqual(empty.categoryIds,[]);
  assert.equal(empty.confidence,null);
});
test('AI validation accepts empty categories and rejects unknown IDs, excess categories and duplicate IDs',()=>{
  const product=[{normalizedName:'a',title:'A'}];
  const parse=row=>ai.parseResults(JSON.stringify({results:[{normalizedName:'a',status:row.categoryIds?.length===0?'uncategorized':'categorized',...row}]}),product);
  assert.equal(parse({categoryIds:['fake']}).size,0);
  assert.equal(parse({categoryIds:['Ris og korn']}).size,0);
  assert.equal(parse({categories:[id('Ris og korn')]}).size,0);
  assert.deepEqual(parse({categoryIds:[]}).get('a'),{status:'uncategorized',categoryIds:[]});
  assert.deepEqual(parse({status:'ignored',categoryIds:[],ingredientKey:'potet'}).get('a'),{status:'ignored',categoryIds:[]});
  assert.equal(parse({status:'ignored',categoryIds:[id('Melk')]}).size,0);
  assert.equal(parse({status:'categorized',categoryIds:[]}).size,0);
  assert.deepEqual(parse({ingredientKey:'potet'}).get('a'),{ingredientKey:'potet'});
  assert.deepEqual(parse({categoryIds:['fake'],ingredientKey:'potet'}).get('a'),{ingredientKey:'potet'});
  assert.deepEqual(parse({categoryIds:[],ingredientKey:'poteter'}).get('a'),{status:'uncategorized',categoryIds:[]});
  assert.equal(parse({categoryIds:[id('Ris og korn'),id('Pasta og nudler'),id('Melk'),id('Vegetar og vegansk')]}).size,0);
  assert.equal(parse({categoryIds:[id('Ris og korn'),id('Ris og korn')]}).size,0);
  assert.deepEqual(parse({categoryIds:[id('Middag og ferdigmat'),id('Ferdigretter'),id('Vegetar og vegansk')]}).get('a').categoryIds,[id('Ferdigretter'),id('Vegetar og vegansk')]);
});
test('AI parser rejects every row for a duplicated product name',()=>{
  const products=[{normalizedName:'a',title:'A'},{normalizedName:'b',title:'B'}];
  const valid={normalizedName:'a',status:'categorized',categoryIds:[id('Ris og korn')]};
  const invalid={...valid,categoryIds:['fake']};
  const other={...valid,normalizedName:'b'};
  for(const duplicates of [[valid,valid],[invalid,valid],[valid,invalid]]) {
    const results=ai.parseResults(JSON.stringify({results:[...duplicates,other]}),products);
    assert.deepEqual([...results.keys()],['b']);
  }
});
test('image pass runs after text and scopes identical names to their own offers',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const first={title:'Bilde pakkedeal',offerId:'one',imageUrl:'https://example.com/one.jpg'};
  const second={...first,offerId:'two',imageUrl:'https://example.com/two.jpg'};
  const noImage={title:'Bilde uten URL'};
  const categorized={title:'Bilde kategorisert',imageUrl:first.imageUrl};
  const text=mock.method(ai,'batchCategorizeWithAI',async products=>new Map(products.map(product=>[
    product.normalizedName, product.title===categorized.title
      ? {status:'categorized',categoryIds:[id('Melk')],ingredientKey:null}
      : {status:'uncategorized',categoryIds:[],ingredientKey:null},
  ])));
  const image=mock.method(ai,'categorizeImageBatch',async products=>{
    assert.equal(text.mock.callCount(),1);
    assert.equal(products.length,1);
    assert.equal(products[0].normalizedName,'bilde pakkedeal');
    return new Map([[products[0].normalizedName,products[0].imgUrl===first.imageUrl
      ? {status:'categorized',categoryIds:[id('Ost')]}
      : {status:'ignored',categoryIds:[]}]]);
  });
  const input=[first,second,noImage,categorized];
  const [picked,ignored,pending]=await service.categorizeOffers(input);
  assert.deepEqual(picked.categoryIds,[id('Ost')]);
  assert.equal(ignored.status,'ignored');
  assert.equal(ignored.ingredientKey,null);
  assert.equal(pending.needsReview,true);
  assert.equal(service.categorizeOffer({...first,offerId:'three'}).status,'uncategorized');
  await service.categorizeOffers(input);
  assert.equal(text.mock.callCount(),1);
  assert.equal(image.mock.callCount(),2);
  assert.ok(!service.getHistoricalReview(input.map(offer=>service.categorizeOffer(offer))).some(row=>row.normalizedName==='bilde pakkedeal'));
});

test('image requests send low-detail image parts and omit ingredient classification',async()=>{
  process.env.OPENAI_API_KEY='test';
  const {OpenAI}=require('openai');
  const request=mock.method(OpenAI.Chat.Completions.prototype,'create',async payload=>{
    const [,user]=payload.messages;
    assert.equal(JSON.parse(user.content[0].text).products[0].needsIngredient,false);
    assert.deepEqual(user.content[2],{type:'image_url',image_url:{url:'https://example.com/item.jpg',detail:'low'}});
    return {choices:[{message:{content:JSON.stringify({results:[
      {normalizedName:'bilde test',status:'categorized',categoryIds:[id('Melk')],ingredientKey:'melk'},
    ]})}}]};
  });
  const result=await ai.categorizeImageBatch([{normalizedName:'bilde test',imgUrl:'https://example.com/item.jpg'}]);
  assert.equal(request.mock.callCount(),1);
  assert.deepEqual(result.get('bilde test'),{status:'categorized',categoryIds:[id('Melk')]});
});
test('ignored AI results keep no category and do not enter review or retry',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  const {saveIngredientKey,getIngredientKey}=require('../core/src/db/productIngredientRepo');
  saveIngredientKey('test tannkrem','potet');
  const call=mock.method(ai,'batchCategorizeWithAI',async()=>new Map([
    ['test tannkrem',{status:'ignored',categoryIds:[]}],
  ]));
  const input=[{title:'Test tannkrem'}];
  await service.categorizeOffers(input);
  const [offer]=await service.categorizeOffers(input);
  assert.equal(offer.status,'ignored');
  assert.equal(offer.ingredientKey,null);
  assert.equal(getIngredientKey(offer.normalizedName),undefined);
  assert.deepEqual(offer.categoryIds,[]);
  assert.equal(offer.needsReview,false);
  assert.throws(()=>service.retryCategory(offer.normalizedName),/Ignorerte varer/);
  assert.equal(call.mock.callCount(),1);
});
test('manual correction during an AI request wins',async()=>{
  process.env.SKIP_AI='false';process.env.OPENAI_API_KEY='test';
  mock.method(ai,'batchCategorizeWithAI',async()=>{
    service.setManualCategory('race',[id('Ris og korn')]);return new Map([['race',{categoryIds:[id('Pasta og nudler')]}]]);
  });
  await service.categorizeOffers([{title:'race'}]);assert.deepEqual(cache.get('race').categoryIds,[id('Ris og korn')]);
});
test('category rename keeps IDs; reparenting changes inheritance; cycles and unsafe deletes are rejected',()=>{
  const parent=categories.saveCategory(undefined,'Test forelder',null);
  const child=categories.saveCategory(undefined,'Test barn',parent.id);
  service.setManualCategory('testvare',[child.id]);
  categories.saveCategory(child.id,'Nytt navn',parent.id);
  assert.equal(service.categorizeOffer({title:'testvare'}).categories.find(c=>c.id===child.id).name,'Nytt navn');
  assert.throws(()=>categories.saveCategory(parent.id,parent.name,child.id),/forelder/);
  assert.throws(()=>categories.deleteCategory(parent.id),/underkategoriene/);
  categories.saveCategory(child.id,'Nytt navn',id('Middag og ferdigmat'));
  assert.ok(service.categorizeOffer({title:'testvare'}).effectiveCategoryIds.includes(id('Middag og ferdigmat')));
  assert.ok(!service.categorizeOffer({title:'testvare'}).effectiveCategoryIds.includes(parent.id));
  categories.deleteCategory(child.id);assert.equal(cache.get('testvare').needsReview,true);categories.deleteCategory(parent.id);
});
test('manual validation leaves saved classification unchanged on invalid input',()=>{
  service.setManualCategory('validation',[id('Ris og korn')]);
  assert.throws(()=>service.setManualCategory('validation',['missing']));
  assert.throws(()=>service.setManualCategory('NOT normalized',[id('Ris og korn')]));
  assert.deepEqual(cache.get('validation').categoryIds,[id('Ris og korn')]);
});
test('fetch saves the original offer title and reports failed writes',async()=>{
  const tjek=require('../persistence/src/services/tjekApiService').default;
  mock.method(tjek,'getStoreOffers',async()=>[lasagne]);
  await offers.updateStoreOffers({name:'Meny',dealerId:'test'});
  const saved=JSON.parse(fs.readFileSync(path.join(process.env.OFFERS_DIR,'meny_offers.json')))[0];
  assert.equal(saved.title,lasagne.title);assert.ok(!('productKey' in saved));
  mock.method(require('../persistence/src/services/fileService').default,'saveJSON',()=>false);
  await assert.rejects(offers.updateStoreOffers({name:'Meny',dealerId:'test'}),/lagre/);
});
test('concurrent updates share one job and report store failures',async()=>{
  let release;const gate=new Promise(r=>{release=r;});
  mock.method(offers,'getAllOffers',async()=>[{...lasagne,normalizedName:'vegetarlasagne'}]);
  const fetch=mock.method(offers,'updateAllStoreOffersWithTracking',async()=>{await gate;return {errors:{Meny:'failed'}};});
  mock.method(service,'categorizeOffers',async()=>[]);
  const first=updater.updateOffers(),second=updater.updateOffers();assert.equal(first,second);release();
  assert.equal((await first).success,false);assert.equal(fetch.mock.callCount(),1);
});
test('failed update releases the lock',async()=>{
  const read=mock.method(offers,'getAllOffers',async()=>{throw Error('testfeil');});
  await assert.rejects(updater.updateOffers(),/testfeil/);await assert.rejects(updater.updateOffers(),/testfeil/);assert.equal(read.mock.callCount(),2);
});
test('HTTP API supports multiple category IDs and rejects the retired key contract',async()=>{
  const app=require('express')();app.use(require('express').json());app.use('/api',require('../rest/src/routes/offers').default);
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base=`http://127.0.0.1:${server.address().port}/api`;
  try {
    let response=await fetch(base+'/offers/categorize',{method:'POST',headers:{'Content-Type':'application/json','x-admin-api-key':'test-admin'},body:JSON.stringify({normalizedName:'vegetarlasagne',categoryIds:[id('Ferdigretter'),id('Vegetar og vegansk')]})});assert.equal(response.status,200);
    response=await fetch(base+'/offers');const data=await response.json();assert.ok(data.offers[0].effectiveCategoryIds.includes(id('Middag og ferdigmat')));
    response=await fetch(base+'/offers/categorize',{method:'POST',headers:{'Content-Type':'application/json','x-admin-api-key':'test-admin'},body:JSON.stringify({productKey:'old'})});assert.equal(response.status,400);
    response=await fetch(base+'/categories');assert.ok((await response.json()).categories.every(c=>'parentId' in c));
  } finally {await new Promise(r=>server.close(r));}
});
