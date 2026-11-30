import fs from 'node:fs';
import config from '../../../rest/src/config';

type Ingredient = { ingredientKey: string; displayName: string };
let bank: Record<string, Ingredient[]> | undefined;

export function getIngredientBank() {
  if (bank) return bank;
  const parsed: unknown = JSON.parse(fs.readFileSync(config.ingredientKeysFile, 'utf8'));
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Ugyldig ingrediensbank');
  }
  const keys = new Set<string>();
  for (const entries of Object.values(parsed)) {
    if (!Array.isArray(entries)) throw new Error('Ugyldig ingrediensgruppe');
    for (const entry of entries) {
      if (!entry || typeof entry.ingredientKey !== 'string' || !entry.ingredientKey.trim() ||
        typeof entry.displayName !== 'string' || !entry.displayName.trim() || keys.has(entry.ingredientKey)) {
        throw new Error('Ugyldig eller duplikat ingrediensnøkkel');
      }
      keys.add(entry.ingredientKey);
    }
  }
  bank = parsed as Record<string, Ingredient[]>;
  return bank;
}
