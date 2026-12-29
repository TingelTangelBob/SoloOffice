/**
 * Migration Runner
 * Handles executing database migrations in order
 */

import logger from '../utils/logger.js';

// Import all migrations in order
import * as migration001 from './001_initial_schema.js';
import * as migration002 from './002_customer_emails.js';
import * as migration003 from './003_email_management.js';
import * as migration004 from './004_customer_specific_rates.js';
import * as migration005 from './005_calendar_events.js';
import * as migration006 from './006_number_format.js';
import * as migration007 from './007_company_format_preferences.js';
import * as migration008 from './008_invoice_templates.js';
import * as migration009 from './009_theme_and_document_templates.js';
import * as migration010 from './010_payment_information_mode.js';
import * as migration011 from './011_recurring_and_credit_documents.js';
import * as migration012 from './012_terminology_profile.js';
import * as migration013 from './013_euer_entries.js';
import * as migration014 from './014_receipt_label.js';
import * as migration015 from './015_receipts.js';
import * as migration016 from './016_tax_profile.js';
import * as migration017 from './017_euer_audit.js';
import * as migration018 from './018_fixed_assets.js';
import * as migration019 from './019_terminology_color_source.js';
import * as migration020 from './020_receipt_ocr_baseline.js';
import * as migration021 from './021_identity_and_workspace_ownership.js';
import * as migration022 from './022_recurring_jobs.js';
import * as migration023 from './023_job_location.js';
import * as migration024 from './024_document_links_and_archiving.js';
import * as migration025 from './025_security_and_compliance.js';
import * as migration026 from './026_incoming_e_invoices.js';
import * as migration027 from './027_draft_jobs.js';
import * as migration028 from './028_time_zones.js';
import * as migration029 from './029_invoice_audit.js';
import * as migration030 from './030_receipt_billing.js';
import * as migration031 from './031_invoice_number_patterns.js';
import * as migration032 from './032_runtime_rls_role.js';
import * as migration033 from './033_repair_company_id_sequence.js';
import * as migration034 from './034_repair_company_sequence_with_rls.js';
import * as migration035 from './035_invoice_document_snapshot.js';
import * as migration036 from './036_repair_seeded_company_sequence.js';
import * as migration037 from './037_customer_type_and_notes.js';
import * as migration038 from './038_document_text_templates.js';
import * as migration039 from './039_invoice_service_date.js';
import * as migration040 from './040_control_plane_workspace_admin.js';
import * as migration041 from './041_user_notification_settings.js';
import * as migration042 from './042_invoice_payment_import_references.js';
import * as migration043 from './043_onboarding_tax_profile_defaults.js';
import * as migration044 from './044_data_import_runs.js';
import * as migration045 from './045_workspace_setup.js';
import * as migration046 from './046_migration_sessions.js';
import * as migration047 from './047_migration_categories.js';
import * as migration048 from './048_user_motion_preference.js';
import * as migration049 from './049_invoice_item_units.js';
import * as migration050 from './050_dashboard_preferences.js';
import * as migration051 from './051_tax_profiles.js';
import * as migration052 from './052_recurring_expenses.js';
import * as migration053 from './053_workspace_extensions.js';
import * as migration054 from './054_recurring_expense_scope_guards.js';
import * as migration055 from './055_euer_private_category_guard.js';
import * as migration056 from './056_euer_vat_fields.js';
import * as migration057 from './057_vat_payments.js';
import * as migration058 from './058_invoice_item_course_names.js';
import * as migration059 from './059_work_location_days.js';
import * as migration060 from './060_recurring_expense_archive.js';
import * as migration061 from './061_euer_forecasts.js';
import * as migration062 from './062_job_source_quote.js';
import * as migration063 from './063_reminder_interest.js';
import * as migration064 from './064_euer_operating_income.js';
import * as migration065 from './065_euer_allowance_series.js';
import * as migration066 from './066_income_tax_items.js';
import * as migration067 from './067_support_tickets.js';
import * as migration068 from './068_signup_and_beta_requests.js';
import * as migration069 from './069_bp_dashboard_operations.js';
import * as migration070 from './070_payment_provider_references.js';
import * as migration071 from './071_payment_provider_reference_active_only.js';
import * as migration072 from './072_income_sources.js';
import * as migration073 from './073_fixed_asset_methods.js';
import * as migration074 from './074_position_template_category.js';
import * as migration075 from './075_workspace_billing.js';
import * as migration076 from './076_workspace_billing_free_period.js';
import * as migration077 from './077_invoice_vat_treatment.js';
import * as migration078 from './078_company_partners.js';
import * as migration079 from './079_workspace_billing_scheduled_downgrade.js';
import * as migration080 from './080_workspace_extension_entitlements.js';
import * as migration081 from './081_courses.js';
import * as migration082 from './082_shop_connections.js';
import * as migration083 from './083_workspace_operator_terms.js';

// List of all migrations in execution order
export const migrations = [
  migration001,
  migration002,
  migration003,
  migration004,
  migration005,
  migration006,
  migration007,
  migration008,
  migration009,
  migration010,
  migration011,
  migration012,
  migration013,
  migration014,
  migration015,
  migration016,
  migration017,
  migration018,
  migration019,
  migration020,
  migration021,
  migration022,
  migration023,
  migration024,
  migration025,
  migration026,
  migration027,
  migration028,
  migration029,
  migration030,
  migration031,
  migration032,
  migration033,
  migration034,
  migration035,
  migration036,
  migration037,
  migration038,
  migration039,
  migration040,
  migration041,
  migration042,
  migration043,
  migration044,
  migration045,
  migration046,
  migration047,
  migration048,
  migration049,
  migration050,
  migration051,
  migration052,
  migration053,
  migration054,
  migration055,
  migration056,
  migration057,
  migration058,
  migration059,
  migration060,
  migration061,
  migration062,
  migration063,
  migration064,
  migration065,
  migration066,
  migration067,
  migration068,
  migration069,
  migration070,
  migration071,
  migration072,
  migration073,
  migration074,
  migration075,
  migration076,
  migration077,
  migration078,
  migration079,
  migration080,
  migration081,
  migration082,
  migration083,
];

/**
 * Run all pending migrations
 * @param {import('pg').PoolClient} client - Database client
 */
export async function runMigrations(client) {
  // Ensure migrations table exists
  await client.query(`
    CREATE TABLE IF NOT EXISTS migrations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      executed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `);

  // Get list of already executed migrations
  const result = await client.query('SELECT name FROM migrations');
  const executedMigrations = new Set(result.rows.map(row => row.name));
  let requiresRestart = false;

  // Run pending migrations
  for (const migration of migrations) {
    if (!executedMigrations.has(migration.name)) {
      logger.info(`Running migration: ${migration.name}`);
      
      try {
        const migrationResult = await migration.up(client);
        requiresRestart = requiresRestart || migrationResult?.requiresRestart === true;
        
        // Record the migration
        await client.query(
          'INSERT INTO migrations (name) VALUES ($1)',
          [migration.name]
        );
        
        logger.info(`Migration completed: ${migration.name}`);
      } catch (error) {
        logger.error(`Migration failed: ${migration.name}`, { error: error.message });
        throw error;
      }
    }
  }

  return { requiresRestart };
}

/**
 * Rollback the last migration
 * @param {import('pg').PoolClient} client - Database client
 */
export async function rollbackLastMigration(client) {
  // Get the last executed migration
  const result = await client.query(
    'SELECT name FROM migrations ORDER BY executed_at DESC LIMIT 1'
  );

  if (result.rows.length === 0) {
    logger.info('No migrations to rollback');
    return;
  }

  const lastMigrationName = result.rows[0].name;
  const migration = migrations.find(m => m.name === lastMigrationName);

  if (!migration) {
    logger.error(`Migration not found: ${lastMigrationName}`);
    return;
  }

  logger.info(`Rolling back migration: ${migration.name}`);

  try {
    await migration.down(client);
    
    // Remove the migration record
    await client.query(
      'DELETE FROM migrations WHERE name = $1',
      [migration.name]
    );
    
    logger.info(`Rollback completed: ${migration.name}`);
  } catch (error) {
    logger.error(`Rollback failed: ${migration.name}`, { error: error.message });
    throw error;
  }
}

/**
 * Get migration status
 * @param {import('pg').PoolClient} client - Database client
 * @returns {Promise<{pending: string[], executed: string[]}>}
 */
export async function getMigrationStatus(client) {
  // Ensure migrations table exists
  await client.query(`
    CREATE TABLE IF NOT EXISTS migrations (
      id SERIAL PRIMARY KEY,
      name VARCHAR(255) UNIQUE NOT NULL,
      executed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW()
    )
  `);

  const result = await client.query('SELECT name FROM migrations');
  const executedMigrations = new Set(result.rows.map(row => row.name));

  const pending = migrations
    .filter(m => !executedMigrations.has(m.name))
    .map(m => m.name);

  const executed = migrations
    .filter(m => executedMigrations.has(m.name))
    .map(m => m.name);

  return { pending, executed };
}

export default {
  runMigrations,
  rollbackLastMigration,
  getMigrationStatus,
};
