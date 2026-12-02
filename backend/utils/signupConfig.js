import { controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';

/**
 * Schalter der öffentlichen Registrierung (Plan „Control Plane ablösen“,
 * Phase 4). Bewusst ohne Datenbankimport, damit sich die Regeln ohne Stack
 * prüfen lassen.
 *
 * - SIGNUP_ENABLED               `true` schaltet die Registrierung samt Beta-
 *                                Anfragen ein, `false` aus. Ohne Wert gilt wie
 *                                bisher: an, sobald ein Control Plane
 *                                angebunden ist (gehosteter Betrieb). Self-Hosting
 *                                lässt sie damit aus.
 * - SIGNUP_REGISTRATION_MODE     `invite_only` (Standard) oder `open`.
 *                                Unbekannte Werte fallen auf `invite_only`
 *                                zurück: ein Tippfehler darf die Beta nicht öffnen.
 */

export const REGISTRATION_MODES = Object.freeze(['invite_only', 'open']);

export function signupEnabled(env = process.env) {
  const flag = String(env.SIGNUP_ENABLED || '').trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return controlPlaneClientConfiguration(env).enabled;
}

/** Gehosteter Betrieb: lokale Registrierung an oder Control Plane angebunden. */
export function hostedInstance(env = process.env) {
  return signupEnabled(env) || controlPlaneClientConfiguration(env).enabled;
}

export function normaliseRegistrationMode(value, fallback = 'invite_only') {
  const mode = String(value ?? '').trim().toLowerCase();
  return REGISTRATION_MODES.includes(mode) ? mode : fallback;
}

export function signupRegistrationMode(env = process.env) {
  return normaliseRegistrationMode(env.SIGNUP_REGISTRATION_MODE);
}
