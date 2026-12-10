import { Router, Request, Response, NextFunction } from 'express';
import crypto from 'crypto';
import offerService from '../../../core/src/services/offerService';
import categoryService from '../../../core/src/services/categoryService';
import { updateOffers } from '../../../core/src/services/offerUpdateService';
import { getCategories, saveCategory, deleteCategory } from '../../../core/src/config/categories';
import { getDb } from '../../../core/src/db/db';

const router = Router();
const fail = (res: Response, error: unknown, status = 400) => res.status(status).json({ error: (error as Error).message });

const requireAdminApiKey = (req: Request, res: Response, next: NextFunction): void => {

  const expected = process.env.ADMIN_API_KEY || '';
  const supplied = req.header('x-admin-api-key') || '';

  if (!expected) { res.status(503).json({error:'ADMIN_API_KEY er ikke konfigurert'}); return; }

  const valid = supplied.length === expected.length && crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));

  if (!valid) { res.status(401).json({error:'Ugyldig admin-nøkkel'}); return; }

  return next();
};

// API-ENDEPUNKTER


// kontrollerer admin-nøkkelen
router.post('/admin/auth', requireAdminApiKey, (_req,res) => res.json({success:true}));


// henter alle tilbud eller tilbud fra én butikk
router.get('/offers', async (req, res) => {

  try {
    const allOffers = typeof req.query.store === 'string' ? await offerService.getOffersByStore(req.query.store) : await offerService.getAllOffers();
    const offers = allOffers.filter(offer => offer.status === 'categorized');
    res.json({ offers, count: offers.length });

  } catch(error) { fail(res,error,500); }
});


// henter tilbud som trenger gjennomgang
router.get('/offers/review', async (_req,res) => {

  try { const offers=await offerService.getOffersNeedingReview(); res.json({offers,count:offers.length}); }
  
  catch(error) { fail(res,error,500); }
});


// lagrer manuell kategorisering
router.post('/offers/categorize', requireAdminApiKey, (req,res) => {

  try {
    const {normalizedName,categoryIds} = req.body;

    if (typeof normalizedName !== 'string') throw new Error('normalizedName er påkrevd');

    categoryService.setManualCategory(normalizedName,categoryIds);
    res.json({success:true,message:'Kategorisering lagret'});

  } catch(error) { fail(res,error); }
});


// frigir én kategorisering for nytt AI-forsøk
router.post('/classifications/retry', requireAdminApiKey, (req,res) => {

  try {

    if (typeof req.body.normalizedName !== 'string') throw new Error('normalizedName er påkrevd');

    categoryService.retryCategory(req.body.normalizedName);
    res.json({success:true,message:'Kategoriseringen er frigitt for nytt AI-forsøk'});

  } catch(error) { fail(res,error); }
});


// forsøker å kategorisere alle AI-oppføringer som trenger gjennomgang, på nytt
router.post('/classifications/retry-all', requireAdminApiKey, async (_req,res) => {
  try {
    const count = await categoryService.retryReviewCategories();
    res.json({success:true,count,message:`${count} kategoriseringer sendt til nytt AI-forsøk`});
  } catch(error) { fail(res,error,500); }
});


// henter alle kategorier
router.get('/categories', (_req,res) => res.json({categories:getCategories()}));


// oppretter en kategori
router.post('/categories', requireAdminApiKey, (req,res) => {

  try { res.status(201).json(saveCategory(undefined,req.body.name,req.body.parentId ?? null)); }

  catch(error) { fail(res,error); }
});


// oppdaterer en kategori
router.put('/categories/:id', requireAdminApiKey, (req:Request,res:Response) => {
  try { res.json(saveCategory(String(req.params.id),req.body.name,req.body.parentId ?? null)); }
  catch(error) { fail(res,error); }
});


// sletter en kategori
router.delete('/categories/:id', requireAdminApiKey, (req:Request,res:Response) => {
  try { deleteCategory(String(req.params.id)); res.json({success:true}); }
  catch(error) { fail(res,error); }
});


// starter oppdatering av tilbud
router.post('/offers/update', requireAdminApiKey, async (_req,res) => {
  try { res.json(await updateOffers()); } catch(error) { fail(res,error,500); }
});


// henter alle lagrede kategoriseringer som trenger gjennomgang
router.get('/classifications/review', async (_req,res) => {
  try {
    res.json({classifications:categoryService.getHistoricalReview(await offerService.getAllOffers())});
  } catch(error) { fail(res,error,500); }
});


// henter rapporten fra databasemigreringen
router.get('/admin/migration', (_req,res) => {
  const row = getDb().prepare('SELECT report FROM schema_migrations WHERE name=?').get('normalized-categories-v1') as {report:string}|undefined;
  res.json(row ? JSON.parse(row.report) : null);
});

export default router;
