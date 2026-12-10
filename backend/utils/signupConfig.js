import { controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';

/**
 * Schalter der öffentlichen Registrierung (Plan „Control Plane ablösen“,
 * Phase 4). Bewusst ohne Datenbankimport, damit sich die Regeln ohne Stack
 * prüfen lassen.
 *
 * - SIGNUP_ENABLED               `true` schaltet die Registrierung samt Beta-
 *                                Anfragen ein, `false` aus. Ohne Wert gilt: an
 *                                im gehosteten Betrieb (SOLOOFFICE_HOSTED oder
 *                                angebundener Control Plane). Self-Hosting
 *                                lässt sie damit aus.
 * - SIGNUP_REGISTRATION_MODE     `invite_only` (Standard) oder `open`.
 *                                Unbekannte Werte fallen auf `invite_only`
 *                                zurück: ein Tippfehler darf die Beta nicht öffnen.
 * - SOLOOFFICE_HOSTED            `true` kennzeichnet den gehosteten Betrieb
 *                                (docker-compose.saas.yml setzt es fest). Daran
 *                                hängen Schutzregeln wie gesperrte interne
 *                                Mailziele. Sie dürfen nicht davon abhängen, ob
 *                                ein Control Plane läuft oder die Registrierung
 *                                gerade offen ist.
 */

export const REGISTRATION_MODES = Object.freeze(['invite_only', 'open']);

function markedHosted(env) {
  return String(env.SOLOOFFICE_HOSTED || '').trim().toLowerCase() === 'true';
}

export function signupEnabled(env = process.env) {
  const flag = String(env.SIGNUP_ENABLED || '').trim().toLowerCase();
  if (flag === 'true') return true;
  if (flag === 'false') return false;
  return markedHosted(env) || controlPlaneClientConfiguration(env).enabled;
}

/** Gehosteter Betrieb: ausdrücklich gesetzt, lokale Registrierung an oder Control Plane angebunden. */
export function hostedInstance(env = process.env) {
  return markedHosted(env) || signupEnabled(env) || controlPlaneClientConfiguration(env).enabled;
}

export function normaliseRegistrationMode(value, fallback = 'invite_only') {
  const mode = String(value ?? '').trim().toLowerCase();
  return REGISTRATION_MODES.includes(mode) ? mode : fallback;
}

export function signupRegistrationMode(env = process.env) {
  return normaliseRegistrationMode(env.SIGNUP_REGISTRATION_MODE);
}
