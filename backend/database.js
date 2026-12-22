import pkg from 'pg';
import dotenv from 'dotenv';
import logger from './utils/logger.js';
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';
import { runMigrations, getMigrationStatus } from './migrations/index.js';
import { ensureRuntimeDatabaseIsRlsSafe } from './migrations/032_runtime_rls_role.js';
import { getRequestContext } from './utils/requestContext.js';
import { DATABASE_RLS_RESTART_MESSAGE } from './utils/startupRestart.js';
import { parsePgDate } from './utils/pgDate.js';

dotenv.config();

const { Pool, types } = pkg;
const parseDefaultDate = types.getTypeParser(types.builtins.DATE);
types.setTypeParser(types.builtins.DATE, (value) => parsePgDate(value) ?? parseDefaultDate(value));
const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Load and convert image to base64
 * @param {string} imagePath - Path to the image file
 * @returns {Promise<string|null>} Base64 encoded image or null
 */
async function loadImageAsBase64(imagePath) {
  try {
    const absolutePath = path.resolve(__dirname, imagePath);
    const imageBuffer = await fs.readFile(absolutePath);
    const base64 = imageBuffer.toString('base64');
    const mimeType = imagePath.endsWith('.png') ? 'image/png' : 'image/jpeg';
    return `data:${mimeType};base64,${base64}`;
  } catch (error) {
    logger.warn(`Could not load image ${imagePath}:`, error.message);
    return null;
  }
}

/**
 * Wait for database to be ready with retries
 * @param {import('pg').PoolClient} client - Database client
 * @param {number} maxRetries - Maximum number of retries
 */
async function waitForDatabase(client, maxRetries = 10) {
  let retries = maxRetries;
  while (retries > 0) {
    try {
      await client.query('SELECT 1');
      return;
    } catch (error) {
      logger.debug(`Database not ready, retrying...`, { retriesLeft: retries });
      retries--;
      if (retries === 0) throw error;
      await new Promise(resolve => setTimeout(resolve, 2000));
    }
  }
}

// ============================================================================
// Database Pool Configuration
// ============================================================================

export const pool = new Pool({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
  max: 20, // Maximum number of clients in the pool
  min: 2, // Minimum number of clients in the pool (keeps connections alive)
  idleTimeoutMillis: 30000, // Close idle clients after 30 seconds
  connectionTimeoutMillis: 2000, // Return an error after 2 seconds if connection could not be established
  // Set statement timeout via connection options (in milliseconds, converted to PostgreSQL format)
  // Date-only business rules use the same UTC calendar day as the application.
  options: `-c timezone=UTC -c statement_timeout=30000`, // UTC plus 30 seconds timeout for queries
  keepAlive: true, // Enable TCP keep-alive
  keepAliveInitialDelayMillis: 10000, // Start keep-alive after 10 seconds of inactivity
});

// Every connection receives the active workspace before a query is executed.
// This keeps legacy route modules behind one central data-isolation seam and
// lets PostgreSQL row-level security enforce ownership for reads and writes.
const originalPoolConnect = pool.connect.bind(pool);
const contextAwareClients = new WeakSet();
const clientContextKeys = new WeakMap();

export function instrumentClient(client) {
  if (contextAwareClients.has(client)) return client;

  const originalQuery = client.query.bind(client);
  client.query = (...args) => {
    // Transaction control must run even after a statement failed. Applying
    // request context first would issue set_config inside the aborted
    // transaction and prevent the required ROLLBACK from succeeding.
    const queryText = typeof args[0] === 'string' ? args[0].trim().toUpperCase() : '';
    if (/^(BEGIN|COMMIT|ROLLBACK|SAVEPOINT|RELEASE)\b/.test(queryText)) {
      // set_config() innerhalb einer zurückgerollten Transaktion bzw. eines
      // Savepoints wird von PostgreSQL verworfen. Der gemerkte Kontext wäre
      // dann falsch und muss bei der nächsten Abfrage neu gesetzt werden.
      if (queryText.startsWith('ROLLBACK')) clientContextKeys.delete(client);
      return originalQuery(...args);
    }
    const context = getRequestContext();
    const workspaceId = context?.workspaceId || '';
    const userId = context?.userId || '';
    const contextKey = `${workspaceId}:${userId}`;

    // A pooled connection keeps its session settings until another request
    // uses it. Avoid issuing two extra SQL round-trips for every query while
    // still switching the context whenever the connection changes owners.
    if (clientContextKeys.get(client) === contextKey) {
      return originalQuery(...args);
    }

    // `pg` supports both a promise and a callback form, and `pool.query()`
    // internally uses the callback form only. Dropping that callback would
    // leave the caller waiting forever and would never release the pooled
    // connection, so it has to be carried through explicitly.
    const callback = typeof args[args.length - 1] === 'function' ? args.pop() : null;
    const applyContext = originalQuery(
      'SELECT set_config($1, $2, false), set_config($3, $4, false)',
      ['app.workspace_id', workspaceId, 'app.user_id', userId]
    ).then(() => {
      clientContextKeys.set(client, contextKey);
    });

    if (!callback) {
      return applyContext.then(() => originalQuery(...args));
    }

    applyContext.then(
      () => originalQuery(...args, callback),
      error => callback(error)
    );
    return undefined;
  };

  contextAwareClients.add(client);
  return client;
}

pool.connect = (...args) => {
  if (typeof args[0] === 'function') {
    return originalPoolConnect((error, client, release) => {
      if (error) return args[0](error);
      return args[0](null, instrumentClient(client), release);
    });
  }
  return originalPoolConnect(...args).then(instrumentClient);
};

// ============================================================================
// Pool Event Handlers for Monitoring and Error Handling
// ============================================================================

// Handle pool errors (critical for long-running containers)
pool.on('error', (err, client) => {
  logger.error('Unexpected error on idle database client', {
    error: err.message,
    stack: err.stack,
    clientProcessId: client?.processID,
  });
  // Don't exit the process, but log the error for monitoring
});

// Log when a client is acquired from the pool
pool.on('connect', (client) => {
  logger.debug('Database client connected', {
    processId: client.processID,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
    waitingCount: pool.waitingCount,
  });
});

// Log when a client is removed from the pool
pool.on('remove', (client) => {
  logger.debug('Database client removed from pool', {
    processId: client.processID,
    totalCount: pool.totalCount,
    idleCount: pool.idleCount,
  });
});

// Log pool statistics periodically (every 5 minutes)
let poolStatsInterval;
if (process.env.NODE_ENV === 'production') {
  poolStatsInterval = setInterval(() => {
    logger.info('Database pool statistics', {
      totalCount: pool.totalCount,
      idleCount: pool.idleCount,
      waitingCount: pool.waitingCount,
    });
  }, 5 * 60 * 1000); // Every 5 minutes

  // Clean up interval on shutdown
  process.on('SIGINT', () => {
    if (poolStatsInterval) {
      clearInterval(poolStatsInterval);
    }
  });
  process.on('SIGTERM', () => {
    if (poolStatsInterval) {
      clearInterval(poolStatsInterval);
    }
  });
}

// ============================================================================
// Database Initialization
// ============================================================================

/**
 * Initialize database tables and run migrations
 */
export async function createTables() {
  const client = await pool.connect();

  try {
    // Wait for database to be ready
    await waitForDatabase(client);

    // Run all pending migrations
    const migrationResult = await runMigrations(client);
    // A database dump also restores the migration table. On a fresh
    // PostgreSQL volume, POSTGRES_USER is nevertheless a superuser again, so
    // migration 032 would be skipped. Recheck the live role and FORCE state
    // on every start to keep disaster restores and interrupted maintenance
    // operations behind the same RLS boundary.
    const runtimeRlsSecured = await ensureRuntimeDatabaseIsRlsSafe(client);

    if (migrationResult?.requiresRestart || runtimeRlsSecured) {
      throw new Error(DATABASE_RLS_RESTART_MESSAGE);
    }

    // Log migration status
    const status = await getMigrationStatus(client);
    logger.info('Migration status', {
      executed: status.executed.length,
      pending: status.pending.length,
    });

    // Seed the initial installation inside its own workspace context. This is
    // also used for legacy databases that predate authentication.
    const defaultWorkspace = await client.query('SELECT id FROM workspaces ORDER BY created_at ASC LIMIT 1');
    if (defaultWorkspace.rows[0]?.id) {
      const { runWithRequestContext } = await import('./utils/requestContext.js');
      await runWithRequestContext({ workspaceId: defaultWorkspace.rows[0].id, system: true }, () => insertDefaultData(client));
    }

    logger.info('Database initialized successfully');
  } finally {
    client.release();
  }
}

/**
 * Insert default data for new installations
 * @param {import('pg').PoolClient} client - Database client
 */
async function insertDefaultData(client) {
  // Check if company exists
  const companyExists = await client.query('SELECT COUNT(*) FROM company');
  if (parseInt(companyExists.rows[0].count) === 0) {
    // Load default logo and icon from assets directory
    const logo = await loadImageAsBase64('./assets/SoloOffice.png');
    const icon = await loadImageAsBase64('./assets/SoloOffice_Icon.png');

    await client.query(`
      INSERT INTO company (
        name, address, city, postal_code, country, phone, email,
        website, tax_id, bank_account, bic, locale, invoice_start_number, 
        logo, icon, reminder_text_stage_1, reminder_text_stage_2, reminder_text_stage_3
      ) VALUES (
        '',
        '',
        '',
        '',
        'Deutschland',
        '',
        '',
        '',
        '',
        '',
        '',
        'de-DE',
        1,
        $1,
        $2,
        $3,
        $4,
        $5
      )
    `, [
      logo,
      icon,
      `Sehr geehrte Damen und Herren,

bei der Durchsicht unserer Unterlagen ist uns aufgefallen, dass die folgende Rechnung noch nicht beglichen wurde. Sollten Sie die Zahlung bereits veranlasst haben, betrachten Sie dieses Schreiben bitte als gegenstandslos.

Wir bitten Sie höflich, den ausstehenden Betrag innerhalb der nächsten 7 Tage zu begleichen.`,
      `Sehr geehrte Damen und Herren,

leider haben wir trotz unserer ersten Zahlungserinnerung noch keinen Zahlungseingang feststellen können. Wir möchten Sie nochmals dringend bitten, den ausstehenden Betrag umgehend zu begleichen.

Sollte die Zahlung nicht innerhalb von 5 Tagen bei uns eingehen, sehen wir uns gezwungen, weitere Schritte einzuleiten.`,
      `Sehr geehrte Damen und Herren,

trotz mehrfacher Zahlungserinnerungen ist der ausstehende Betrag noch immer nicht beglichen worden. Dies ist unsere letzte Mahnung vor rechtlichen Schritten.

Wir fordern Sie hiermit letztmalig auf, den Betrag unverzüglich, spätestens jedoch innerhalb von 3 Tagen, zu begleichen. Andernfalls werden wir ohne weitere Ankündigung rechtliche Schritte einleiten.`
    ]);

    logger.info('Default company data created with SoloOffice logo and icon');
  }

  // Insert default hourly rates if not exists
  const hourlyRatesExists = await client.query('SELECT COUNT(*) FROM hourly_rates');
  if (parseInt(hourlyRatesExists.rows[0].count) === 0) {
    await client.query(`
      INSERT INTO hourly_rates (name, description, rate, is_default) VALUES
      ('Standard', 'Normale Arbeitszeit', 75.00, TRUE),
      ('Anfahrt', 'Anfahrtszeit', 50.00, FALSE)
    `);
    logger.info('Default hourly rates created');
  }

  // Insert default material templates if not exists
  const materialTemplatesExists = await client.query('SELECT COUNT(*) FROM material_templates');
  if (parseInt(materialTemplatesExists.rows[0].count) === 0) {
    await client.query(`
      INSERT INTO material_templates (name, description, unit_price, unit, is_default) VALUES
      ('Kleinmaterial', 'Diverses Kleinmaterial und Verbrauchsmaterial', 15.00, 'Pauschale', TRUE),
      ('Kabel', 'Elektrisches Kabel', 2.50, 'Meter', FALSE),
      ('Schrauben', 'Befestigungsschrauben', 0.25, 'Stück', FALSE),
      ('Anfahrtskosten', 'Fahrtkosten und Sprit', 0.30, 'km', FALSE)
    `);
    logger.info('Default material templates created');
  }
}

// ============================================================================
// Query Helper
// ============================================================================

/**
 * Execute a database query with timeout protection
 * @param {string} text - SQL query text
 * @param {any[]} params - Query parameters
 * @param {number} timeoutMs - Optional timeout in milliseconds (default: 30000)
 * @returns {Promise<import('pg').QueryResult>}
 */
export async function query(text, params, timeoutMs = 30000) {
  const client = await pool.connect();
  const startTime = Date.now();
  // The pool applies the production statement timeout at connection level.
  // Keep the parameter for route compatibility without resetting it per query.
  void timeoutMs;
  
  try {
    const result = await client.query(text, params);
    
    const duration = Date.now() - startTime;
    if (duration > 1000) {
      // Log slow queries (> 1 second)
      logger.warn('Slow database query detected', {
        duration: `${duration}ms`,
        query: text.substring(0, 200),
      });
    }
    
    return result;
  } catch (error) {
    // Log query errors for debugging
    logger.error('Database query error', {
      error: error.message,
      code: error.code,
      duration: `${Date.now() - startTime}ms`,
      query: text.substring(0, 200), // Log first 200 chars of query
    });
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Check database connection health
 * @returns {Promise<{healthy: boolean, poolStats?: object, error?: string}>}
 */
export async function checkHealth() {
  try {
    const client = await pool.connect();
    try {
      await client.query('SELECT 1');
      return {
        healthy: true,
        poolStats: {
          totalCount: pool.totalCount,
          idleCount: pool.idleCount,
          waitingCount: pool.waitingCount,
        },
      };
    } finally {
      client.release();
    }
  } catch (error) {
    return {
      healthy: false,
      error: error.message,
      poolStats: {
        totalCount: pool.totalCount,
        idleCount: pool.idleCount,
        waitingCount: pool.waitingCount,
      },
    };
  }
}

export default {
  pool,
  createTables,
  query,
  checkHealth,
};
