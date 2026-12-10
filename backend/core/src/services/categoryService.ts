import { normalizeTitle } from '../utils/normalizeTitle';
import { directCategories, getCategories, withAncestors } from '../config/categories';
import { createHash } from 'node:crypto';
import * as cache from '../db/categoryCacheRepo';
import { getIngredientKey, saveIngredientKey } from '../db/productIngredientRepo';
import { AI_CATEGORY_BATCH_SIZE, batchCategorizeWithAI, categorizeImageBatch, type AIProduct, type AIImageProduct } from './aiCategorization';

const missingResponse = 'AI returnerte ingen gyldig kategorisering';

interface CategoryOffer {
  title: string;
  description?: string;
  imageUrl?: string | null;
  offerId?: string | null;
  catalogId?: string;
  store?: string;
}

function imageOfferKey(offer: CategoryOffer) {
  if (!offer.imageUrl) return null;
  try {
    const url = new URL(offer.imageUrl);
    if (url.protocol !== 'https:' || url.username || url.password) return null;
    return createHash('sha256')
      .update(JSON.stringify([offer.store, offer.catalogId, offer.offerId, url.href]))
      .digest('hex');
  } catch {
    return null;
  }
}

class CategoryService {

  private running: Promise<void> | null = null;

  // Normaliserer, slår opp i SQLite, henter kategoriene, legger til overkategorier og returnerer et objekt med 
  // tilhørende egenskaper
  categorizeOffer(offer: CategoryOffer) {
    const normalizedName = normalizeTitle(offer.title);
    const entry = cache.get(normalizedName);
    const offerKey = entry?.source === 'ai' && entry.status === 'uncategorized' ? imageOfferKey(offer) : null;
    const image = offerKey ? cache.getImageResult(normalizedName, offerKey) : null;
    const categoryIds = image?.categoryIds ?? entry?.categoryIds ?? [];
    const effectiveCategoryIds = withAncestors(categoryIds);

    const status = image?.status ?? entry?.status ?? 'uncategorized';
    const ingredientKey = status === 'ignored' ? null : getIngredientKey(normalizedName) ?? null;
    return { normalizedName, status, ingredientKey, categoryIds, effectiveCategoryIds,
      categories: getCategories().filter(c => effectiveCategoryIds.includes(c.id)),
      categorySource: entry?.source || 'unknown', categoryConfidence: entry?.confidence ?? null,
      needsReview: image ? image.status === 'uncategorized' : entry?.needsReview ?? true,
      reviewReason: image ? image.reviewReason : entry?.reviewReason ?? null };
  }

  // Tar i mot en liste med offers og sørger for at kategoriseringsjobbene ikke kjører samtidig
  async categorizeOffers<T extends CategoryOffer>(offers: T[]) {
    while (this.running) await this.running;
    this.running = this.run(offers);

    try { await this.running; } finally { this.running = null; }

    // bruker categorizeOffer(offer)
    return offers.map(o=>({...o,...this.categorizeOffer(o)}));
  }

  // Deler offers som ikke finnes i cachen inn i batches, sender disse til AI-modellen, behandler svarene og oppdaterer cachen
  private async run(offers: CategoryOffer[]) {

    if ((process.env.SKIP_AI || '').trim().toLowerCase() === 'true' || !process.env.OPENAI_API_KEY) return;

    const missing = new Map<string,AIProduct>();

    // Behandler navn som mangler kategorisering eller ingrediensvurdering.
    for (const offer of offers) {
      const normalizedName = normalizeTitle(offer.title);
      if (!normalizedName || missing.has(normalizedName)) continue;
      const cached = cache.get(normalizedName);
      if (cached?.status === 'ignored') continue;
      const needsCategory = !cached;
      const needsIngredient = getIngredientKey(normalizedName) === undefined && cached?.reviewReason !== missingResponse;
      if (needsCategory || needsIngredient) {
        missing.set(normalizedName, { normalizedName, title: offer.title, description: offer.description, needsCategory, needsIngredient });
      }
    }

    const products = [...missing.values()];

    // deler de inn i batches (committer hver batch før ny begynner)
    for (let i = 0; i < products.length; i += AI_CATEGORY_BATCH_SIZE) {
      const batch = products.slice(i, i + AI_CATEGORY_BATCH_SIZE);
      const results = await batchCategorizeWithAI(batch);
     
      for (const { normalizedName: name, needsCategory, needsIngredient } of batch) {
        const result = results.get(name);
        if (needsIngredient && result?.status !== 'ignored' && result?.ingredientKey !== undefined) {
          saveIngredientKey(name, result.ingredientKey);
        }
        if (!needsCategory) continue;
        const ids = result?.categoryIds;
        let reviewReason: string | null = null;
        if (!ids) reviewReason = missingResponse;
        else if (!ids.length && result?.status !== 'ignored') reviewReason = 'KI fant ingen passende kategori';
        cache.save(name, ids ?? [], 'ai', null, reviewReason, result?.status);
      }
    }
    await this.runImageFallback(offers);
  }

  private async runImageFallback(offers: CategoryOffer[]) {
    const batches: (AIImageProduct & { offerKey: string })[][] = [];
    const queued = new Set<string>();
    for (const offer of offers) {
      if (!offer.imageUrl) continue;
      const normalizedName = normalizeTitle(offer.title);
      const entry = cache.get(normalizedName);
      if (entry?.source !== 'ai' || entry.status !== 'uncategorized') continue;
      const offerKey = imageOfferKey(offer);
      if (!offerKey || cache.getImageResult(normalizedName, offerKey)) continue;
      const key = JSON.stringify([normalizedName, offerKey]);
      if (queued.has(key)) continue;
      queued.add(key);

      const product = { normalizedName, offerKey, imgUrl: offer.imageUrl };
      // Terra svarer per normalizedName. Ulike tilbud med samme navn må ligge i ulike batcher.
      const batch = batches.find(items => items.length < AI_CATEGORY_BATCH_SIZE &&
        !items.some(item => item.normalizedName === normalizedName));
      if (batch) batch.push(product);
      else batches.push([product]);
    }

    for (const batch of batches) {
      let results: Awaited<ReturnType<typeof categorizeImageBatch>>;
      try {
        results = await categorizeImageBatch(batch);
      } catch {
        console.warn('Bildekategorisering feilet. Tilbudene blir stående til kontroll.');
        continue;
      }

      for (const { normalizedName, offerKey } of batch) {
        const result = results.get(normalizedName);
        const status = result?.status ?? 'uncategorized';
        const reason = !result?.status ? 'KI returnerte ingen gyldig bildekategorisering'
          : status === 'uncategorized' ? 'KI fant ingen passende kategori fra bildet'
          : null;
        cache.saveImageResult(normalizedName, offerKey, status, result?.categoryIds ?? [], reason);
      }
    }
  }

  setManualCategory(normalizedName: string, categoryIds: unknown) {
    const ids = directCategories(categoryIds);
    cache.save(normalizedName,ids,'manual',1);
  }

  retryCategory(normalizedName: string) {
    if (cache.get(normalizedName)?.status === 'ignored') throw new Error('Ignorerte varer kategoriseres ikke på nytt');
    cache.remove(normalizedName);
  }

  // kategorisere på nytt offers som AI tidligere har kategorisert, men som fortsatt trenger manuell gjennomgang
  async retryReviewCategories() {
    if ((process.env.SKIP_AI || '').trim().toLowerCase() === 'true' || !process.env.OPENAI_API_KEY) {
      throw new Error('AI-kategorisering er ikke konfigurert');
    }

    const names = cache.getAll()
      .filter(entry => entry.needsReview && entry.source === 'ai' && !cache.hasImageResults(entry.normalizedName))
      .map(entry => entry.normalizedName);

    for (const name of names) cache.remove(name);

    if (names.length) await this.categorizeOffers(names.map(title => ({title})));

    return names.length;
  }

  // antall offers som venter på manuell gjennomgang
  getHistoricalReview(active: {normalizedName: string}[]) {
    const activeNames = new Set(active.map(offer => offer.normalizedName));
    return cache.getAll().filter(entry => entry.needsReview && !activeNames.has(entry.normalizedName));
  }

  getPendingCount(active: {normalizedName: string; needsReview: boolean}[]) {
    const activePending = new Set(active.filter(offer => offer.needsReview).map(offer => offer.normalizedName));
    return activePending.size + this.getHistoricalReview(active).length;
  }
}

export default new CategoryService();
