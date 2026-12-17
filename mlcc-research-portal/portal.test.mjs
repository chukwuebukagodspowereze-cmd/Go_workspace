import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { test } from 'node:test';
import portal from './api/portal.mjs';
import { portalPermissions } from './portal-roles.mjs';

const email = 'tester@example.test';
const owner = '10000000-0000-4000-8000-000000000001';
const application = '20000000-0000-4000-8000-000000000001';
const origin = 'http://127.0.0.1:3000';
const fakeProvider = 'http://provider.test';

function client() {
  let cookie = '';
  return async (body, from = origin) => {
    const headers = {};
    const request = Readable.from(body ? [Buffer.from(JSON.stringify(body))] : []);
    request.method = body ? 'POST' : 'GET';
    request.headers = { 'content-type': 'application/json', origin: from, cookie };
    const response = { setHeader: (name, value) => { headers[name] = value; } };
    const result = await new Promise(resolve => {
      response.end = json => resolve({ status: response.statusCode, body: JSON.parse(json), headers });
      portal(request, response);
    });
    const set = headers['Set-Cookie'];
    if (set) cookie = set.split(';')[0];
    return result;
  };
}

function provider(t, options = {}) {
  const env = {
    MLCC_ACCOUNTS_ENABLED: 'true', MLCC_AUTH_SECRET: 'local-test-signing-key-not-for-deployment',
    MLCC_PORTAL_ORIGIN: origin, SUPABASE_URL: fakeProvider, SUPABASE_PUBLISHABLE_KEY: 'fixture-publishable',
    SUPABASE_SECRET_KEY: 'fixture-private-key',
    MLCC_ETHICS_SCREENING_ENABLED: 'false',
    ...options.env,
  };
  const old = Object.fromEntries(Object.keys(env).map(key => [key, process.env[key]]));
  Object.assign(process.env, env);
  t.after(() => {
    for (const [key, value] of Object.entries(old)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const user = { id: owner, email, email_confirmed_at: '2026-12-16T09:00:00Z' };
  const credentials = { access_token: 'fixture-access-token', expires_in: 3600, user };
  let draft = options.application || null;
  const calls = [];
  const respond = (value, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });
  t.mock.method(globalThis, 'fetch', async (url, request) => {
    const link = new URL(url);
    const path = link.pathname;
    calls.push(path);
    const input = request.body && JSON.parse(request.body);
    if (options.ethicsPdf && path.startsWith('/storage/v1/object/upload/sign/mlcc-documents/')) {
      return respond({ url: path.slice('/storage/v1'.length) + '?token=fixture' });
    }
    if (options.ethicsPdf && path.startsWith('/storage/v1/object/authenticated/mlcc-documents/')) {
      return new Response(options.ethicsPdf, { headers: { 'Content-Length': String(options.ethicsPdf.length) } });
    }
    if (path === '/rest/v1/rpc/mlcc_claim_ethics_screening') return respond(true);
    if (path === '/rest/v1/rpc/mlcc_finish_ethics_screening') {
      draft.ethics_screening = { ...input.result_in, path: input.object_path_in, attempt: 1, checkedAt: new Date().toISOString() };
      return respond(true);
    }
    if (link.host === 'sts.googleapis.com') return respond({ access_token: 'fixture-federated-token' });
    if (link.host === 'iamcredentials.googleapis.com') return respond({ accessToken: 'fixture-processor-token' });
    if (link.host === 'eu-documentai.googleapis.com') return respond({ error: { status: 'UNAVAILABLE' } }, 503);
    if (path === '/auth/v1/token' || path === '/auth/v1/verify') return respond(credentials);
    if (path === '/auth/v1/user') return respond(user);
    if (path === '/auth/v1/otp') return respond({});
    if (path === '/auth/v1/logout') return new Response(null, { status: 204 });
    if (path === '/rest/v1/mlcc_staff') {
      const role = link.searchParams.get('role')?.slice(3);
      return respond(options.roles?.includes(role)
        ? [{ role, email, greeting: 'Tester', consultant_id: role === 'consultant' ? 'alabi' : null, active: true }] : []);
    }
    if (path === '/rest/v1/mlcc_applications') {
      if (request.method === 'POST') {
        draft = { ...input, id: application, version: 1, status: 'Draft', documents: {}, updated_at: new Date().toISOString() };
      }
      if (request.method === 'PATCH') draft = { ...draft, ...input };
      return respond(draft ? [draft] : []);
    }
    if (path === '/rest/v1/rpc/mlcc_office_decision') {
      const changes = input.action_in === 'assign'
        ? { assigned_consultant: input.consultant_id_in, status: 'Under review' } : { status: 'Approved' };
      draft = { ...draft, ...changes, version: draft.version + 1 };
      return respond([draft]);
    }
    if (path === '/rest/v1/rpc/mlcc_change_access') return new Response(null, { status: 204 });
    throw new Error('Unexpected test provider endpoint: ' + path);
  });
  return { calls };
}

test('all five Research Office roles can view the queue and only the named roles can decide', () => {
  for (const role of ['director', 'coordinator', 'senior_research_associate', 'portal_manager', 'data_manager']) {
    assert.equal(portalPermissions(role).office, true);
    assert.equal(portalPermissions(role).decide, ['director', 'coordinator'].includes(role));
    assert.equal(portalPermissions(role).manageAccess, role === 'portal_manager');
  }
});

test('the role selector cannot grant office access and cross-origin requests are rejected', async t => {
  provider(t, { roles: ['data_manager'] });
  const request = client();
  assert.equal((await request({ action: 'workspace' })).status, 401);
  assert.equal((await request({ action: 'sign-in', email, role: 'director', password: 'fixture-test-password' })).status, 403);
  assert.equal((await request({ action: 'sign-in', email, role: 'data_manager', password: 'fixture-test-password' }, 'https://unrelated.test')).status, 403);
  assert.equal((await request({ action: 'sign-in', email, role: 'data_manager', password: 'fixture-test-password' })).status, 200);
  const office = await request({ action: 'workspace' });
  assert.deepEqual(office.body.permissions, { office: true, decide: false, manageAccess: false });
});

test('email verification creates a password setup session with no dashboard access', async t => {
  const { calls } = provider(t, { roles: ['director'] });
  const request = client();
  const denied = await request({ action: 'enrol', email, role: 'data_manager' });
  assert.equal(denied.status, 200);
  assert.ok(!calls.includes('/auth/v1/otp'));
  await request({ action: 'enrol', email, role: 'director' });
  assert.ok(calls.includes('/auth/v1/otp'));
  const verified = await request({ action: 'verify', role: 'director', hash: 'synthetic_verification_hash' });
  assert.equal(verified.status, 200);
  assert.match(verified.headers['Set-Cookie'], /HttpOnly/);
  assert.equal((await request({ action: 'workspace' })).status, 401);
  assert.equal((await request({ action: 'password', password: 'fixture-test-password' })).status, 200);
  assert.equal((await request({ action: 'workspace' })).status, 401);
});

test('the same verified staff email can sign in under two explicitly approved roles', async t => {
  provider(t, { roles: ['consultant', 'director'] });
  const request = client();
  for (const role of ['consultant', 'director']) {
    assert.equal((await request({ action: 'sign-in', email, role, password: 'fixture-test-password' })).status, 200);
    const workspace = await request({ action: 'workspace' });
    assert.equal(workspace.body.role, role);
  }
});

function submitted(overrides = {}) {
  return {
    id: application, owner_id: owner, status: 'Submitted', version: 1, reference: 'MLCC-TEST', documents: {},
    form: { fields: { title: 'Sample research', name: 'Sample Applicant', institution: 'Example' }, collaborators: ['alabi'] },
    collaboration_responses: {}, ...overrides,
  };
}

test('portal manager can change staff access but cannot assign or approve an application', async t => {
  const { calls } = provider(t, { roles: ['portal_manager'], application: submitted() });
  const request = client();
  await request({ action: 'sign-in', email, role: 'portal_manager', password: 'fixture-test-password' });
  assert.equal((await request({ action: 'workspace' })).body.applications.length, 1);
  assert.equal((await request({ action: 'assign', id: application, version: 1, consultant: 'alabi' })).status, 403);
  assert.equal((await request({ action: 'approve', id: application, version: 1 })).status, 403);
  const account = { email: 'staff@example.test', name: 'New Staff', greeting: 'Staff', role: 'data_manager' };
  assert.equal((await request({ action: 'change-access', account })).status, 200);
  assert.equal((await request({ action: 'change-access', account: { ...account, email, role: 'director' } })).status, 403);
  assert.equal(calls.filter(item => item === '/rest/v1/rpc/mlcc_change_access').length, 1);
});

test('coordinator can assign a consultant and approve a submitted application', async t => {
  provider(t, { roles: ['coordinator'], application: submitted() });
  const request = client();
  await request({ action: 'sign-in', email, role: 'coordinator', password: 'fixture-test-password' });
  const assigned = await request({ action: 'assign', id: application, version: 1, consultant: 'alabi' });
  assert.equal(assigned.body.application.assigned, 'alabi');
  assert.equal(assigned.body.application.status, 'Under review');
  const approved = await request({ action: 'approve', id: application, version: 2 });
  assert.equal(approved.body.application.status, 'Approved');
});

test('consultants can read requested proposals as summaries, with document access reserved for assignments', async t => {
  provider(t, { roles: ['consultant'], application: submitted({ documents: { proposal: { name: 'private.pdf', size: 122, path: 'sample-path' } } }) });
  const request = client();
  await request({ action: 'sign-in', email, role: 'consultant', password: 'fixture-test-password' });
  const [record] = (await request({ action: 'workspace' })).body.applications;
  assert.equal(record.access, 'requested');
  assert.equal(record.documents, undefined);
  assert.equal(record.form.fields.name, undefined);
  assert.equal((await request({ action: 'document', id: application, kind: 'proposal' })).status, 404);
});

test('ethics upload invokes automatic screening and keeps the letter when Google is unavailable', async t => {
  const pdf = Buffer.from('%PDF-1.7 synthetic letter');
  const { calls } = provider(t, {
    application: submitted({ status: 'Draft' }),
    ethicsPdf: pdf,
    env: {
      MLCC_ETHICS_SCREENING_ENABLED: 'true', VERCEL_OIDC_TOKEN: 'test.fixture.token',
      MLCC_DOCUMENT_AI_PROCESSOR: 'projects/test-project/locations/eu/processors/abc123',
      MLCC_DOCUMENT_AI_WIF_AUDIENCE: '//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/pool/providers/vercel',
      MLCC_DOCUMENT_AI_SERVICE_ACCOUNT: 'screening@test-project.iam.gserviceaccount.com',
    },
  });
  const request = client();
  await request({ action: 'sign-in', email, role: 'applicant', password: 'fixture-test-password' });
  const ticket = await request({ action: 'upload-link', id: application, kind: 'ethics', name: 'approval.pdf', size: pdf.length });
  assert.equal(ticket.status, 200);
  const upload = await request({ action: 'attach-file', id: application, version: 1, receipt: ticket.body.receipt });
  assert.equal(upload.status, 200);
  assert.ok(calls.includes('/v1/projects/test-project/locations/eu/processors/abc123:process'));
  assert.deepEqual({
    status: upload.body.application.documents.ethics.screening.status,
    needsReview: upload.body.application.documents.ethics.screening.needsReview,
    name: upload.body.application.documents.ethics.name,
  }, { status: 'retryable', needsReview: true, name: 'approval.pdf' });
});

test('the Research Office sees an evidence-backed mismatch as a flag', async t => {
  provider(t, {
    roles: ['data_manager'],
    application: submitted({
      documents: { ethics: { name: 'approval.pdf', size: 100, path: 'sample/letter', type: 'application/pdf' } },
      ethics_screening: { status: 'read', issuer: 'nhrec', path: 'sample/letter', page: 1, excerpt: 'National Health Research Ethics Committee' },
      form: { fields: { ethicsBody: 'LUTH HREC' }, collaborators: ['alabi'] },
    }),
  });
  const request = client();
  await request({ action: 'sign-in', email, role: 'data_manager', password: 'fixture-test-password' });
  const [record] = (await request({ action: 'workspace' })).body.applications;
  assert.equal(record.documents.ethics.screening.needsReview, true);
  assert.equal(record.documents.ethics.screening.excerpt, 'National Health Research Ethics Committee');
});

test('an applicant can return from another session and resume the same saved draft', async t => {
  provider(t);
  const first = client();
  await first({ action: 'sign-in', email, role: 'applicant', password: 'fixture-test-password' });
  const { body: initial } = await first({ action: 'start-draft' });
  const draft = { ...initial.application.form, step: 2, fields: { title: 'Saved oncology project', email: 'ignored@example.test' } };
  const saved = await first({ action: 'save-draft', id: application, version: initial.application.version, draft });
  assert.equal(saved.body.application.form.fields.email, email);
  assert.equal((await first({ action: 'save-draft', id: application, version: 1, draft })).status, 409);
  const second = client();
  await second({ action: 'sign-in', email, role: 'applicant', password: 'fixture-test-password' });
  const [resumed] = (await second({ action: 'workspace' })).body.applications;
  assert.equal(resumed.form.fields.title, 'Saved oncology project');
  assert.equal(resumed.form.step, 2);
  assert.equal((await second({ action: 'submit', id: application, version: resumed.version, declared: true })).status, 422);
});
