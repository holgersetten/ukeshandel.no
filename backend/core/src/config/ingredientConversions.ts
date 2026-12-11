import type { IngredientConversion } from '../planner/quantities';

type EstimatedConversion = Readonly<IngredientConversion & { estimated: true; source: string }>;

const portionGuide = 'https://www.helsedirektoratet.no/brosjyrer/mal-vekt-og-porsjonsstorrelser-for-matvarer';
const matprat = 'https://www.matprat.no/artikler/mengde-mal-og-vekt/mal-og-vekt/';

const estimate = (conversion: IngredientConversion, source = portionGuide): EstimatedConversion =>
  ({ ...conversion, estimated: true, source });

// Piece weights represent a typical purchased unit (gross, including peel or shell).
// Volume estimates use grams per deciliter from the source divided by 100.
export const ingredientConversionEstimates = {
  gulrot: estimate({ gramsPerPiece: 90 }),
  'gul-lok': estimate({ gramsPerPiece: 170 }),
  'rod-lok': estimate({ gramsPerPiece: 170 }),
  hvitlok: estimate({ gramsPerPiece: 55, gramsPerRecipeUnit: { fedd: 2.5 } }),
  agurk: estimate({ gramsPerPiece: 335, gramsPerRecipeUnit: { skive: 6 } }),
  tomat: estimate({ gramsPerPiece: 95, gramsPerRecipeUnit: { skive: 13 } }),
  cherrytomat: estimate({ gramsPerPiece: 15 }),
  sitron: estimate({ gramsPerPiece: 150, gramsPerRecipeUnit: { skive: 15 } }),
  lime: estimate({ gramsPerPiece: 80 }),
  avokado: estimate({ gramsPerPiece: 175 }),
  banan: estimate({ gramsPerPiece: 180 }),
  egg: estimate({ gramsPerPiece: 63 }),
  // Medium slice of purchased coarse bread or square white bread.
  brod: estimate({ gramsPerRecipeUnit: { skive: 40 } }),
  loff: estimate({ gramsPerRecipeUnit: { skive: 40 } }),
  majones: estimate({ gramsPerMilliliter: 0.95 }),
  soyasaus: estimate({ gramsPerMilliliter: 1.15 }),
  pesto: estimate({ gramsPerMilliliter: 1 }),
  havregryn: estimate({ gramsPerMilliliter: 0.40 }, matprat),
  hvetemel: estimate({ gramsPerMilliliter: 0.55 }, matprat),
  melis: estimate({ gramsPerMilliliter: 0.55 }, matprat),
  sukker: estimate({ gramsPerMilliliter: 0.90 }, matprat),
  smor: estimate({ gramsPerMilliliter: 0.85 }, matprat),
} as const satisfies Readonly<Record<string, EstimatedConversion>>;
