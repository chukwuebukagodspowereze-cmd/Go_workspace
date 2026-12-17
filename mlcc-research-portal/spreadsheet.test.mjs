import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { createContext, runInContext } from 'node:vm';
import spreadsheet from './api/spreadsheet.mjs';

const token = 'test-fixture-only-never-use-in-production-64-characters';
const reference = 'MLCC-2026-0123456789ABCDEF';
const created = '2026-12-17T09:00:00.000Z';
const expected = [
  reference, created, 'Sample Applicant', 'Sample University', 'MPH', '=1+1',
  'Retrospective cohort', 'Data access', '2027-01-01', '2027-04-01', 'Self-funded / unfunded',
  'Sample Co-author; Sample Co-investigator',
  'Dr. Adewumi Alabi', '', 'LUTH HREC', 'Needs staff review', 'Submitted', '', created,
];

function request(authorization, query = '') {
  return new Promise(resolve => spreadsheet({
    method: 'GET', url: '/api/spreadsheet' + query, headers: { authorization },
  }, {
    setHeader() {},
    end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
  }));
}

test('the report feed requires its dedicated token and returns only submitted report fields', async t => {
  const env = {
    MLCC_ACCOUNTS_ENABLED: 'true', MLCC_AUTH_SECRET: 'test-fixture-auth-secret-with-minimum-length',
    SUPABASE_URL: 'https://provider.test', SUPABASE_PUBLISHABLE_KEY: 'test-publishable',
    SUPABASE_SECRET_KEY: 'test-private', MLCC_SHEETS_SYNC_TOKEN: token,
  };
  const original = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => Object.entries(original).forEach(([key, value]) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }));
  const fixture = {
    id: '20000000-0000-4000-8000-000000000001', reference,
    fields: {
      name: 'Sample Applicant', institution: 'Sample University', qualifications: 'MPH', title: '=1+1',
      design: 'Retrospective cohort', resources: 'Data access', startDate: '2027-01-01', endDate: '2027-04-01',
      funding: 'Self-funded / unfunded', ethicsBody: 'LUTH HREC', email: 'private@example.test',
    },
    team: [{ name: 'Sample Co-author', institution: 'Sample College', email: 'private-team@example.test' },
      { name: ' Sample Co-investigator ' }, { name: '' }],
    requested: ['alabi'], status: 'Submitted', submitted_at: created, updated_at: created,
    ethics: { path: 'private/document', type: 'application/pdf' },
    ethics_screening: { path: 'private/document', status: 'manual', excerpt: 'private OCR content' },
  };
  const provider = t.mock.method(globalThis, 'fetch', async url => {
    const query = new URL(url).searchParams;
    assert.equal(query.get('status'), 'neq.Draft');
    assert.equal(query.get('submitted_at'), 'not.is.null');
    return Response.json([fixture]);
  });
  assert.equal((await request()).status, 401);
  assert.equal((await request('Bearer incorrect')).status, 401);
  assert.equal((await request('Bearer ' + token, '?after=invalid')).status, 400);
  assert.equal(provider.mock.callCount(), 0);
  assert.deepEqual(await request('Bearer ' + token), { status: 200, body: { rows: [expected], after: null } });
  const withEmail = [...expected.slice(0, 3), fixture.fields.email, ...expected.slice(3)];
  assert.deepEqual(await request('Bearer ' + token, '?schema=2'), { status: 200, body: { rows: [withEmail], after: null } });
  fixture.team = [];
  const solo = await request('Bearer ' + token);
  assert.equal(solo.body.rows[0][11], '');
  delete process.env.MLCC_SHEETS_SYNC_TOKEN;
  assert.equal((await request('Bearer ' + token)).status, 404);
});

test('the sync appends once, updates a referred application, and writes applicant values as text', () => {
  const sheetRows = [];
  let incoming = [expected];
  let width = expected.length;
  let trigger = false;
  const sheet = {
    getName: () => 'Portal Applications', getMaxRows: () => 1000, getLastRow: () => sheetRows.length,
    getMaxColumns: () => width,
    getRange(row, col, count, columns) {
      return {
        getValues: () => sheetRows.slice(row - 1, row - 1 + count).map(values => values.slice(col - 1, col - 1 + columns)),
        setRichTextValues(values) {
          values.forEach((columns, index) => { sheetRows[row - 1 + index] = Array.from(columns); });
        },
      };
    },
  };
  const context = createContext({
    PropertiesService: { getScriptProperties: () => ({ getProperty: () => '1' }) },
    LockService: { getScriptLock: () => ({ tryLock: () => true, releaseLock() {} }) },
    SpreadsheetApp: {
      openById: () => ({ getSheetById: () => sheet }),
      flush() {},
      newRichTextValue: () => ({ setText: value => ({ build: () => value }) }),
    },
    UrlFetchApp: { fetch: url => {
      assert.equal(new URL(url).searchParams.get('schema'), width === expected.length ? '1' : '2');
      return { getResponseCode: () => 200, getContentText: () => JSON.stringify({ rows: incoming, after: null }) };
    } },
    ScriptApp: {
      getProjectTriggers: () => trigger ? [{ getHandlerFunction: () => 'syncPortalApplications' }] : [],
      newTrigger: () => ({ timeBased: () => ({ everyMinutes: () => ({ create() { trigger = true; } }) }) }),
    },
  });
  runInContext(readFileSync(new URL('./integrations/sheets-sync.gs', import.meta.url), 'utf8'), context);
  sheetRows.push(runInContext("REPORT_HEADERS.filter(header => header !== 'Applicant email')", context));
  assert.equal(context.startPortalApplicationsSync().updated, 1);
  assert.equal(trigger, true);
  assert.equal(context.syncPortalApplications().updated, 0);
  const approved = [...expected];
  approved[16] = 'Approved';
  incoming = [approved];
  assert.equal(context.syncPortalApplications().updated, 1);
  assert.equal(sheetRows.length, 2);
  assert.equal(sheetRows[1][5], '=1+1');
  assert.equal(sheetRows[1][16], 'Approved');

  width++;
  sheetRows[0].splice(3, 0, 'Applicant email');
  sheetRows[1].splice(3, 0, '');
  incoming = [[...approved.slice(0, 3), 'tester@example.test', ...approved.slice(3)]];
  assert.equal(context.syncPortalApplications().updated, 1);
  assert.equal(sheetRows[1][3], 'tester@example.test');
  assert.equal(sheetRows[1][17], 'Approved');
  assert.equal(sheetRows.length, 2);
});
