import { BarChart3, Briefcase, Calculator, FileCheck, GraduationCap, Store, type LucideIcon } from 'lucide-react';
import type { ComponentType } from 'react';
import type { ExtensionId } from '../../backend/shared/extensions.js';
import { TAX_TEXTS } from '../../backend/shared/taxTexts.js';

/** Seite einer Erweiterung. `initialAction` ist der erste Teil hinter dem Seitennamen in der Adresse. */
export interface ExtensionPageProps {
  onNavigate: (page: string, filter?: string, searchTerm?: string, invoiceId?: string) => void;
  initialAction?: string;
}

type ExtensionPageLoader = () => Promise<{ default: ComponentType<ExtensionPageProps> }>;

export type ExtensionNavSection = 'dokumente' | 'arbeit' | 'auswertung';

export interface ExtensionUi {
  icon: LucideIcon;
  /** Kurzer Hinweis unter der Beschreibung. */
  note?: string;
  /** Text für das erste Einschalten, Pflicht bei `requiresConsent` in der Definition. */
  consent?: { title: string; badge?: string; body: string; checkbox: string };
  /** Eigene Menüpunkte in einer Gruppe der Seitenleiste. */
  navItems?: ReadonlyArray<{ id: string; label: string; icon: LucideIcon; section: ExtensionNavSection }>;
  /** Unterpunkte eines vorhandenen Menüpunkts, eingefügt nach `after`. */
  navChildren?: ReadonlyArray<{ id: string; label: string; parent: string; after?: string }>;
  /** Seiten, Schlüssel ist der Name in der Adresse (`#vat`). */
  pages?: Readonly<Record<string, ExtensionPageLoader>>;
  /** Der Schalter liegt weiter unter Workspace → Module. */
  managedInWorkspace?: boolean;
}

/** Oberfläche je Erweiterung. Fehlt ein Eintrag, schlägt die Typprüfung fehl. Anleitung: docs/erweiterungen.md */
export const EXTENSION_UI: Record<ExtensionId, ExtensionUi> = {
  jobTracking: { icon: Briefcase, managedInWorkspace: true },
  quotes: { icon: FileCheck, managedInWorkspace: true },
  reporting: { icon: BarChart3, managedInWorkspace: true },
  taxes: {
    icon: Calculator,
    note: TAX_TEXTS.badge,
    consent: { title: TAX_TEXTS.activationTitle, badge: TAX_TEXTS.badge, body: TAX_TEXTS.activationBody, checkbox: TAX_TEXTS.activationCheckbox },
    navChildren: [{ id: 'vat', label: 'Umsatzsteuer', parent: 'taxes', after: 'euer' }],
    pages: { vat: () => import('../components/VatOverview').then(({ VatOverview: page }) => ({ default: page })) },
  },
  courses: {
    icon: GraduationCap,
    navItems: [{ id: 'courses', label: 'Kurse', icon: GraduationCap, section: 'arbeit' }],
    pages: { courses: () => import('../components/courses/CoursesPage').then(({ CoursesPage: page }) => ({ default: page })) },
  },
  shop: {
    icon: Store,
    navItems: [{ id: 'shop', label: 'Shop', icon: Store, section: 'arbeit' }],
    pages: { shop: () => import('../components/shop/ShopPage').then(({ ShopPage: page }) => ({ default: page })) },
  },
};

const entries = Object.entries(EXTENSION_UI) as Array<[ExtensionId, ExtensionUi]>;

export const extensionPageLoaders: Readonly<Record<string, ExtensionPageLoader>> = Object.assign({}, ...entries.map(([, ui]) => ui.pages ?? {}));

export function extensionNavItems(section: ExtensionNavSection, isActive: (id: ExtensionId) => boolean) {
  return entries.filter(([id]) => isActive(id)).flatMap(([, ui]) => ui.navItems ?? []).filter(item => item.section === section);
}

/** Fügt die Unterpunkte eingeschalteter Erweiterungen in ein vorhandenes Menü ein. */
export function withExtensionNavChildren(parent: string, children: Array<{ id: string; label: string }>, isActive: (id: ExtensionId) => boolean) {
  const result = [...children];
  for (const [id, ui] of entries) {
    if (!isActive(id)) continue;
    for (const child of ui.navChildren ?? []) {
      if (child.parent !== parent) continue;
      const index = result.findIndex(item => item.id === child.after);
      result.splice(index < 0 ? result.length : index + 1, 0, { id: child.id, label: child.label });
    }
  }
  return result;
}

export function extensionSubPageIds(parent: string): string[] {
  return entries.flatMap(([, ui]) => ui.navChildren ?? []).filter(child => child.parent === parent).map(child => child.id);
}
