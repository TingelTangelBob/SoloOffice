/** Neue Erweiterungen hier ergänzen; die Oberfläche verlangt dann einen Eintrag in `src/extensions/registry.ts`. */
export type ExtensionId = 'jobTracking' | 'quotes' | 'reporting' | 'taxes' | 'courses' | 'shop';

export type ExtensionAccessReason = 'included' | 'selfhosted' | 'trial' | 'booked' | 'granted' | 'booking_required' | 'unknown';

export interface ExtensionAccess {
  allowed: boolean;
  reason: ExtensionAccessReason;
  until: string | Date | null;
}

export interface ExtensionInput {
  id: string;
  name: string;
  description: string;
  billing?: 'included' | 'addon';
  priceCents?: number | null;
  audience?: string | null;
  features?: readonly string[];
  requires?: readonly string[];
  requiresConsent?: boolean;
  legacyCompanyField?: string;
}

export interface ExtensionDefinition {
  id: ExtensionId;
  name: string;
  description: string;
  billing: 'included' | 'addon';
  priceCents: number | null;
  audience: string | null;
  features: readonly string[];
  requires: readonly ExtensionId[];
  requiresConsent: boolean;
  legacyCompanyField?: string;
}

export interface WorkspaceExtension {
  id: ExtensionId;
  name: string;
  label: string;
  description: string;
  audience: string | null;
  features: readonly string[];
  billing: 'included' | 'addon';
  requires: readonly ExtensionId[];
  requiresConsent: boolean;
  legacyCompanyField?: string;
  enabled: boolean;
  /** Nutzbar: im Tarif enthalten, gebucht, freigeschaltet oder in der kostenlosen Zeit. */
  available: boolean;
  /** Eingeschaltet, aber nicht mehr gebucht: Daten nur noch ansehen. */
  readOnly: boolean;
  access: { reason: ExtensionAccessReason; until: string | null };
  price: { cents: number; currency: string; interval: string; discountPercent: number } | null;
  bookable: boolean;
  acceptedAt: string | null;
  updatedAt: string | null;
}

export const EXTENSION_CATALOG: readonly ExtensionDefinition[];
export function createExtensionCatalog(definitions: readonly ExtensionInput[]): readonly ExtensionDefinition[];
export function getExtensionDefinition(id: string, catalog?: readonly ExtensionDefinition[]): ExtensionDefinition | null;
export function extensionAccess(definition: ExtensionDefinition | null | undefined, context?: Record<string, unknown>, now?: Date): ExtensionAccess;
export function workspaceExtension(definition: ExtensionDefinition, state?: Record<string, unknown>, access?: ExtensionAccess, offer?: { bookable?: boolean; discountPercent?: number }): WorkspaceExtension;
