export interface AssetPurchaseAsset {
  id: string;
  acquisitionDate: string;
  acquisitionCost: number;
  purchaseEuerEntryId?: string | null;
}
export interface AssetPurchaseEntry {
  id?: string;
  entryType: string;
  entryDate?: string | Date;
  amount: number;
  netAmount?: number | null;
  vatAmount?: number | null;
  vatTreatment?: string | null;
  inputTaxDeductible?: boolean | null;
  category?: string;
  sourceType?: string;
  status?: string;
}
export interface AssetPurchaseCandidate { assetId: string; entryId: string; reason: string }
export const EXCLUDED_CATEGORIES: readonly string[];
export const MATCH_DAYS_BEFORE: number;
export const MATCH_DAYS_AFTER: number;
export function isAssetPurchaseCandidateEntry(entry: AssetPurchaseEntry): boolean;
export function findAssetPurchaseCandidates(
  assets: readonly AssetPurchaseAsset[],
  entries: readonly AssetPurchaseEntry[],
  options?: { smallBusiness?: boolean },
): AssetPurchaseCandidate[];
export function assetPurchaseExclusion(entry: AssetPurchaseEntry, options?: { smallBusiness?: boolean }): number;
