import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { controlPlaneClientConfiguration } from '../services/controlPlaneClient.js';
import { customerMailInstanceFallbackAllowed } from '../services/emailService.js';
import { workspaceSelfServiceAllowed } from '../services/workspaceQuota.js';
import { effectiveRegistrationMode } from '../routes/auth.js';
import { hostedInstance } from '../utils/signupConfig.js';

// So setzt das Upload-Skript die Umgebung nach dem Abschalten (SO-89).
const OHNE_CP = {
  SOLOOFFICE_HOSTED: 'true',
  CONTROL_PLANE_URL: '',
  CONTROL_PLANE_INTERNAL_SECRET: '',
  TELEMETRY_SOURCE: 'hosted',
  TELEMETRY_URL: '',
  REGISTRATION_MODE: 'open',
};

test('Gehostet ohne Control Plane: alle Regeln des gehosteten Betriebs gelten weiter', () => {
  for (const env of [OHNE_CP, { ...OHNE_CP, SIGNUP_ENABLED: 'false' }]) {
    assert.equal(controlPlaneClientConfiguration(env).enabled, false);
    assert.equal(hostedInstance(env), true);
    assert.equal(effectiveRegistrationMode(env), 'invite-only');
    assert.equal(customerMailInstanceFallbackAllowed(env), false);
    assert.equal(workspaceSelfServiceAllowed(env), false);
  }
});

test('Self-Hosting bleibt ohne Kennzeichen frei', () => {
  assert.equal(hostedInstance({}), false);
  assert.equal(hostedInstance({ SOLOOFFICE_HOSTED: 'false' }), false);
  assert.equal(workspaceSelfServiceAllowed({}), true);
});

const SAAS = new URL('../../docker-compose.saas.yml', import.meta.url);
test('docker-compose.saas.yml kennzeichnet den gehosteten Betrieb fest', { skip: !existsSync(SAAS) && 'Compose-Datei liegt nicht im Image' }, () => {
  assert.match(readFileSync(SAAS, 'utf8'), /^\s+- SOLOOFFICE_HOSTED=true$/m);
});
