export type DepreciationMethod = 'linear' | 'gwg' | 'pool' | 'digital';
export interface DepreciableAsset {
  acquisitionDate: string;
  acquisitionCost: number;
  usefulLifeYears: number;
  depreciationMethod?: DepreciationMethod | string | null;
  purchaseEuerEntryId?: string | null;
  status?: string;
  disposalDate?: string | null;
}
export interface DepreciationResult { amount: number; months: number; residual: number }
export const DEPRECIATION_METHODS: readonly DepreciationMethod[];
export const GWG_LIMIT: number;
export const POOL_MIN_EXCLUSIVE: number;
export const POOL_LIMIT: number;
export function depreciationForYear(asset: DepreciableAsset, year: number): DepreciationResult;
export function depreciationTotalForYear(assets: readonly DepreciableAsset[], year: number): number;
