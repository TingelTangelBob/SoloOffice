import { useEffect, useState } from 'react';

// Dieselbe Vorabdarstellung, die `index.html` und `DynamicColors` nutzen.
// Vor dem Login ist das Firmenprofil nicht bekannt; die Anmeldeseite folgt
// deshalb der zuletzt in diesem Browser gewählten Einstellung und sonst dem
// Betriebssystem. Sie setzt bewusst NICHT `color-scheme` auf dem Dokument,
// sondern nur auf der eigenen Seite.
const THEME_PREPAINT_STORAGE_KEY = 'solooffice-theme-prepaint-v1';
const DARK_QUERY = '(prefers-color-scheme: dark)';

export type AuthTheme = 'light' | 'dark';

function readStoredMode(): 'light' | 'dark' | 'system' {
  try {
    const raw = window.localStorage.getItem(THEME_PREPAINT_STORAGE_KEY);
    const snapshot = raw ? JSON.parse(raw) : null;
    if (snapshot?.mode === 'light' || snapshot?.mode === 'dark') return snapshot.mode;
  } catch {
    // Beschädigter Snapshot: wie „System“ behandeln.
  }
  return 'system';
}

function systemPrefersDark(): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DARK_QUERY).matches;
}

export function resolveAuthTheme(): AuthTheme {
  const mode = readStoredMode();
  if (mode === 'dark') return 'dark';
  if (mode === 'light') return 'light';
  return systemPrefersDark() ? 'dark' : 'light';
}

/** Liefert das Login-Theme und folgt Änderungen des Betriebssystems, solange „System“ gilt. */
export function useAuthTheme(): AuthTheme {
  const [theme, setTheme] = useState<AuthTheme>(resolveAuthTheme);

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return undefined;
    const query = window.matchMedia(DARK_QUERY);
    const update = () => setTheme(resolveAuthTheme());
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return theme;
}
