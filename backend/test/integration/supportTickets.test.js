import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

import { pool, query } from '../../database.js';
import { runWithRequestContext } from '../../utils/requestContext.js';
import {
  addCustomerMessage,
  createTicket,
  getTicketForCustomer,
  listTicketsForCustomer,
  operatorGetTicket,
  operatorListTickets,
  operatorReply,
  operatorUpdateStatus,
} from '../../services/supportTickets.js';
import { cleanupFinanceWorkspaces } from './financeTestCleanup.js';

if (!/(?:^|[_-])(integration|test)(?:$|[_-])/i.test(String(process.env.DB_NAME || ''))) {
  throw new Error('Ticket-Integrationstests dürfen nur gegen eine als Test/Integration benannte Datenbank laufen.');
}

const workspaceA = randomUUID();
const workspaceB = randomUUID();
const suffix = randomUUID().slice(0, 8);
const inWorkspace = (workspaceId, callback) => runWithRequestContext({ workspaceId, userId: '' }, callback);
const keineMail = async () => ({ sent: false, skipped: true });

before(async () => {
  await pool.query('INSERT INTO workspaces (id,name,slug) VALUES ($1,$2,$3),($4,$5,$6)', [
    workspaceA, 'Support A', `support-a-${suffix}`, workspaceB, 'Support B', `support-b-${suffix}`,
  ]);
});

after(() => cleanupFinanceWorkspaces([workspaceA, workspaceB]));

async function neuesTicket(workspaceId, subject) {
  return inWorkspace(workspaceId, () => createTicket({
    workspaceId, workspaceName: 'Test', userId: null, requesterEmail: `kunde-${suffix}@example.invalid`, requesterName: 'Kim',
    appVersion: 'test', context: { page: 'invoices' }, input: { subject, body: 'Erste Nachricht', category: 'bug' },
  }, { sendMail: keineMail }));
}

test('Tabellen erzwingen RLS, Workspaces sehen nur ihre eigenen Tickets', async () => {
  const metadata = await pool.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relname IN ('support_tickets','support_messages','support_templates') ORDER BY relname");
  assert.deepEqual(metadata.rows.map(row => [row.relname, row.relrowsecurity, row.relforcerowsecurity]), [
    ['support_messages', true, true], ['support_templates', true, true], ['support_tickets', true, true],
  ]);

  const a = await neuesTicket(workspaceA, `A ${suffix}`);
  await neuesTicket(workspaceB, `B ${suffix}`);
  assert.equal(a.ticket.status, 'open');
  assert.equal(a.messages.length, 1);

  const sichtA = await inWorkspace(workspaceA, () => listTicketsForCustomer({ workspaceId: workspaceA, ownOnly: false }));
  assert.deepEqual(sichtA.map(ticket => ticket.subject), [`A ${suffix}`]);
  // Selbst eine Abfrage ohne Workspace-Filter sieht wegen RLS nichts Fremdes.
  const roh = await inWorkspace(workspaceA, () => query('SELECT workspace_id FROM support_tickets'));
  assert.ok(roh.rows.every(row => row.workspace_id === workspaceA));
  await assert.rejects(inWorkspace(workspaceA, () => query(
    "INSERT INTO support_tickets (workspace_id, subject) VALUES ($1, 'fremd')", [workspaceB],
  )));
  const ohneKontext = await query('SELECT COUNT(*)::int AS anzahl FROM support_templates');
  assert.equal(ohneKontext.rows[0].anzahl, 0);
});

test('Betreiber sieht alle Workspaces, Antwort und Status laufen durch', async () => {
  const ticket = await neuesTicket(workspaceA, `Betreiber ${suffix}`);
  const liste = await operatorListTickets({ offset: 0 });
  assert.ok(liste.tickets.some(eintrag => eintrag.id === ticket.ticket.id));
  assert.ok(liste.tickets.some(eintrag => eintrag.accountId === workspaceB));

  const antwort = await operatorReply({ ticketId: ticket.ticket.id, body: 'Wir schauen nach.', benachrichtigen: false });
  assert.equal(antwort.ticket.status, 'pending');
  assert.ok(antwort.nachrichten.some(nachricht => nachricht.id === antwort.nachrichtId && nachricht.authorType === 'admin'));

  const geloest = await operatorUpdateStatus({ ticketId: ticket.ticket.id, status: 'resolved', benachrichtigen: false });
  assert.equal(geloest.ticket.status, 'resolved');

  // Kundenantwort öffnet wieder.
  const wieder = await inWorkspace(workspaceA, () => addCustomerMessage({ workspaceId: workspaceA, ownOnly: false, ticketId: ticket.ticket.id, body: 'Noch nicht ganz.' }));
  assert.equal(wieder.ticket.status, 'open');
  assert.equal(wieder.messages.length, 3);

  assert.equal(await operatorGetTicket(randomUUID()), null);
  // Workspace B kann das Ticket aus A nicht beantworten.
  await assert.rejects(
    inWorkspace(workspaceB, () => addCustomerMessage({ workspaceId: workspaceB, ownOnly: false, ticketId: ticket.ticket.id, body: 'x' })),
    error => error.status === 404,
  );
  assert.equal(await inWorkspace(workspaceB, () => getTicketForCustomer({ workspaceId: workspaceB, ownOnly: false }, ticket.ticket.id)), null);
});
