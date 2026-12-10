import { getDb } from './db';

export function getIngredientKey(normalizedName: string): string | null | undefined {
  const row = getDb().prepare(
    'SELECT ingredient_key AS ingredientKey FROM product_ingredients WHERE normalized_name = ?',
  ).get(normalizedName) as { ingredientKey: string | null } | undefined;
  return row?.ingredientKey;
}

export function saveIngredientKey(normalizedName: string, ingredientKey: string | null): void {
  getDb().prepare(`
    INSERT INTO product_ingredients (normalized_name, ingredient_key) VALUES (?, ?)
    ON CONFLICT(normalized_name) DO NOTHING
  `).run(normalizedName, ingredientKey);
}
