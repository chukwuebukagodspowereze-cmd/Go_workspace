import { createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto';
import { CONSULTANTS, DOCUMENTS, allErrors, checkFile } from '../core.mjs';
import { ROLES, portalPermissions } from '../portal-roles.mjs';
import { documentAIConfig, screenEthicsFile, SCREENABLE_ETHICS_TYPES } from '../lib/ethics-screening.mjs';

const COOKIE = '__Host-mlcc-session';
const SESSION_LENGTH = 3600;
const MAX_BODY = 160 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL = /^[a-z0-9.!_+%-]+@[a-z0-9.-]+\.[a-z]{2,}$/i;
const CONSULTANT_IDS = new Set(CONSULTANTS.map(person => person.id));
const DOC_IDS = new Set(DOCUMENTS.map(doc => doc.id));
const FILE_TYPES = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
};
let initialStaff;

class PortalError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function configuration() {
  const env = process.env;
  const url = env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL;
  const publicKey = env.SUPABASE_PUBLISHABLE_KEY || env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY || env.SUPABASE_ANON_KEY;
  const serviceKey = env.SUPABASE_SECRET_KEY || env.SUPABASE_SERVICE_ROLE_KEY;
  const secret = env.MLCC_AUTH_SECRET;
  if (env.MLCC_ACCOUNTS_ENABLED !== 'true' || !url || !publicKey || !serviceKey || !secret || secret.length < 32) return null;
  const origin = new URL(env.MLCC_PORTAL_ORIGIN || (env.VERCEL_URL ? 'https://' + env.VERCEL_URL : 'http://127.0.0.1:3000')).origin;
  return { url: new URL(url).origin, origin, publicKey, serviceKey, secret, google: env.MLCC_GOOGLE_SIGN_IN === 'true' };
}

function signed(config, value, seconds) {
  const payload = Buffer.from(JSON.stringify({ ...value, exp: Date.now() + seconds * 1000 })).toString('base64url');
  const signature = createHmac('sha256', config.secret).update(payload).digest('base64url');
  return payload + '.' + signature;
}

function unseal(config, value) {
  if (typeof value !== 'string' || value.length > 8000) return null;
  const [payload, signature, extra] = value.split('.');
  if (!payload || !signature || extra) return null;
  const expected = createHmac('sha256', config.secret).update(payload).digest();
  const actual = Buffer.from(signature, 'base64url');
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    return data.exp > Date.now() ? data : null;
  } catch {
    return null;
  }
}

function cookieName(config) {
  return config.origin.startsWith('https:') ? COOKIE : 'mlcc-local-session';
}

function setCookies(response, config, value, seconds, name = cookieName(config)) {
  const secure = config.origin.startsWith('https:') ? '; Secure' : '';
  response.setHeader('Set-Cookie', name + '=' + value + '; Path=/; HttpOnly; SameSite=Lax; Max-Age=' + seconds + secure);
}

function readCookie(request, name) {
  return (request.headers.cookie || '').split('; ').find(item => item.startsWith(name + '='))?.slice(name.length + 1);
}

function writeSession(response, config, session, role, stage = 'active') {
  if (!session?.access_token) throw new PortalError(401, 'Sign-in could not be verified.');
  const seconds = Math.min(Number(session.expires_in) || SESSION_LENGTH, stage === 'active' ? SESSION_LENGTH : 900);
  setCookies(response, config, signed(config, { token: session.access_token, role, stage }, seconds), seconds);
}

function parseEmail(input) {
  const email = typeof input === 'string' ? input.trim().toLowerCase() : '';
  if (email.length > 254 || !EMAIL.test(email)) throw new PortalError(400, 'Enter a valid email address.');
  return email;
}

function validRole(role) {
  if (!Object.hasOwn(ROLES, role)) throw new PortalError(400, 'Select a portal role.');
  return role;
}

function parseStaff(input) {
  const email = parseEmail(input.email);
  const role = validRole(input.role);
  const name = typeof input.name === 'string' ? input.name.trim() : '';
  const greeting = typeof input.greeting === 'string' ? input.greeting.trim() : '';
  const consultant_id = role === 'consultant' ? input.consultant_id : null;
  if (role === 'applicant' || !name || name.length > 120 || !greeting || greeting.length > 80 ||
      (role === 'consultant' && !CONSULTANT_IDS.has(consultant_id))) {
    throw new PortalError(400, 'Enter a name, greeting and valid staff role.');
  }
  return { email, role, name, greeting, consultant_id, active: input.active !== false };
}

function endpoint(config, resource, path, options = {}) {
  const key = options.service ? config.serviceKey : config.publicKey;
  const headers = { apikey: key, ...options.headers };
  if (options.token || (options.service && key.startsWith('eyJ'))) {
    headers.Authorization = 'Bearer ' + (options.token || key);
  }
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  return fetch(config.url + '/' + resource + '/v1/' + path, {
    method: options.method || 'GET', headers, redirect: 'error',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(15000),
  });
}

async function auth(config, path, options) {
  const result = await endpoint(config, 'auth', path, options);
  if (!result.ok) {
    const body = await result.json().catch(() => ({}));
    if (result.status === 429) throw new PortalError(429, 'Please wait before trying again.');
    if (body.error_code === 'email_address_not_authorized' || result.status >= 500) {
      throw new PortalError(503, 'Email verification is temporarily unavailable. Contact the Research Office.');
    }
    throw new PortalError(401, 'Sign-in could not be verified. Check your details or request a new email link.');
  }
  if (result.status === 204) return null;
  return result.json().catch(() => null);
}

async function database(config, path, options = {}, query = {}) {
  const params = new URLSearchParams(query);
  const suffix = params.size ? '?' + params : '';
  const result = await endpoint(config, 'rest', path + suffix, { ...options, service: true });
  if (!result.ok) {
    if (result.status === 409) throw new PortalError(409, 'This record already exists or has changed. Refresh and try again.');
    if (result.status === 403) throw new PortalError(403, 'This action is not available for your role.');
    throw new PortalError(503, 'The portal database is temporarily unavailable.');
  }
  return result.status === 204 ? null : result.json().catch(() => null);
}

async function seedStaff(config) {
  if (!process.env.MLCC_STAFF_ROSTER) return;
  initialStaff ??= (async () => {
    const rows = JSON.parse(process.env.MLCC_STAFF_ROSTER).map(parseStaff);
    await database(config, 'mlcc_staff', {
      method: 'POST', body: rows, headers: { Prefer: 'resolution=ignore-duplicates,return=minimal' },
    }, { on_conflict: 'email,role' });
  })().catch(error => {
    initialStaff = null;
    throw error;
  });
  return initialStaff;
}

async function staffProfile(config, email, role) {
  await seedStaff(config);
  const rows = await database(config, 'mlcc_staff', {}, {
    email: 'eq.' + email, role: 'eq.' + role, active: 'eq.true', limit: '1',
  });
  return rows?.[0];
}

async function checkRole(config, user, role) {
  if (!user?.id || !user.email || !user.email_confirmed_at) {
    throw new PortalError(401, 'Verify your email before signing in.');
  }
  if (role === 'applicant') return { name: user.user_metadata?.full_name || '', greeting: user.user_metadata?.given_name || '' };
  const profile = await staffProfile(config, parseEmail(user.email), role);
  if (!profile) throw new PortalError(403, 'Your account does not have this portal role. Select your assigned role or contact the Research Office.');
  return profile;
}

async function identity(request, config, options = {}) {
  const session = unseal(config, readCookie(request, cookieName(config)));
  if (!session || session.stage !== (options.stage || 'active')) throw new PortalError(401, 'Sign in to continue.');
  const user = await auth(config, 'user', { token: session.token });
  const profile = await checkRole(config, user, session.role);
  return { user, profile, session, role: session.role, ...portalPermissions(session.role) };
}

const okMessage = { message: 'If the address can be used for that role, you will receive an email to continue.' };

async function authAction(action, data, request, response, config) {
  if (action === 'sign-out') {
    const session = unseal(config, readCookie(request, cookieName(config)));
    setCookies(response, config, '', 0);
    if (session?.token) await auth(config, 'logout?scope=local', { method: 'POST', token: session.token }).catch(() => null);
    return { signedOut: true };
  }
  if (action === 'password') {
    const current = await identity(request, config, { stage: 'setup' });
    validatePassword(data.password);
    await auth(config, 'user', { method: 'PUT', token: current.session.token, body: { password: data.password } });
    setCookies(response, config, '', 0);
    return { passwordSet: true };
  }
  if (action === 'google') {
    if (!config.google) throw new PortalError(503, 'Google sign-in is unavailable. Continue with email.');
    const verifier = randomBytes(48).toString('base64url');
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    setCookies(response, config, signed(config, { verifier }, 600), 600, cookieName(config) + '-oauth');
    const query = new URLSearchParams({
      provider: 'google', code_challenge: challenge, code_challenge_method: 's256',
      redirect_to: config.origin + '/',
    });
    return { url: config.url + '/auth/v1/authorize?' + query };
  }
  if (action === 'google-callback') {
    const key = cookieName(config) + '-oauth';
    const attempt = unseal(config, readCookie(request, key));
    if (!attempt?.verifier || typeof data.code !== 'string') throw new PortalError(401, 'Start Google sign-in again.');
    const session = await auth(config, 'token?grant_type=pkce', {
      method: 'POST', body: { auth_code: data.code, code_verifier: attempt.verifier },
    });
    await checkRole(config, session.user, 'applicant');
    writeSession(response, config, session, 'applicant');
    return { signedIn: true };
  }

  const role = validRole(data.role);
  if (action === 'verify') {
    const type = data.type === 'recovery' ? 'recovery' : 'email';
    const hash = data.hash;
    if (typeof hash !== 'string' || !/^[a-z0-9_-]{16,200}$/i.test(hash)) {
      throw new PortalError(400, 'Open the verification link sent to your email.');
    }
    const session = await auth(config, 'verify', { method: 'POST', body: { type, token_hash: hash } });
    await checkRole(config, session.user, role);
    writeSession(response, config, session, role, 'setup');
    return { verified: true };
  }
  const email = parseEmail(data.email);
  if (action === 'sign-in') {
    if (typeof data.password !== 'string' || data.password.length > 256) {
      throw new PortalError(400, 'Enter your password.');
    }
    const session = await auth(config, 'token?grant_type=password', { method: 'POST', body: { email, password: data.password } });
    await checkRole(config, session.user, role);
    writeSession(response, config, session, role);
    return { signedIn: true };
  }
  if (action === 'enrol' || action === 'reset') {
    if (role !== 'applicant' && !await staffProfile(config, email, role)) return okMessage;
    const path = action === 'reset' ? 'recover' : 'otp';
    const body = action === 'reset' ? { email } : { email, create_user: true };
    await auth(config, path + '?redirect_to=' + encodeURIComponent(config.origin), { method: 'POST', body })
      .catch(error => { if (error.status !== 401) throw error; });
    return okMessage;
  }
  throw new PortalError(404, 'This action is unavailable.');
}

function validatePassword(password) {
  if (typeof password !== 'string' || password.length < 12 || password.length > 72 || Buffer.byteLength(password) > 72) {
    throw new PortalError(400, 'Choose a password of at least 12 characters and at most 72 bytes.');
  }
}

function cleanText(value, size = 5000) {
  return typeof value === 'string' ? value.slice(0, size) : '';
}

const FORM_FIELDS = [
  'name', 'email', 'phone', 'qualifications', 'designation', 'institution', 'applicantIsPI', 'piName', 'piEmail',
  'title', 'purpose', 'summary', 'objectives', 'design', 'area', 'resources', 'startDate', 'endDate', 'additionalContext',
  'funding', 'sponsors', 'conflicts', 'ethicsBody', 'ethicsRef', 'ethicsDate', 'ethicsExpiry', 'consentApplicable',
];

function cleanForm(draft, email) {
  const fields = Object.fromEntries(FORM_FIELDS.map(key => [key, cleanText(draft.fields?.[key])]));
  fields.email = email;
  fields.contacted = Object.fromEntries([...CONSULTANT_IDS].filter(id => ['Yes', 'No'].includes(draft.fields?.contacted?.[id]))
    .map(id => [id, draft.fields.contacted[id]]));
  const rows = (list, keys) => (Array.isArray(list) ? list : []).slice(0, 30)
    .map(row => Object.fromEntries(keys.map(key => [key, cleanText(row?.[key], 500)])));
  return {
    fields,
    step: Number.isInteger(draft.step) ? Math.max(0, Math.min(5, draft.step)) : 0,
    collaborators: [...new Set((Array.isArray(draft.collaborators) ? draft.collaborators : []).filter(id => CONSULTANT_IDS.has(id)))],
    suggest: draft.suggest === true,
    staff: rows(draft.staff, ['name', 'email', 'role', 'contribution', 'contacted']),
    team: rows(draft.team, ['name', 'institution', 'role', 'email']),
  };
}

function applicationId(value) {
  if (typeof value !== 'string' || !UUID.test(value)) throw new PortalError(400, 'Select a valid application.');
  return value;
}

async function getApplication(config, id) {
  const rows = await database(config, 'mlcc_applications', {}, { id: 'eq.' + applicationId(id), limit: '1' });
  if (!rows?.[0]) throw new PortalError(404, 'Application not found.');
  return rows[0];
}

function applicationAccess(row, current) {
  if (current.role === 'applicant' && row.owner_id === current.user.id) return 'owner';
  if (row.status === 'Draft') return null;
  if (current.office) return 'office';
  if (current.role === 'consultant' && row.assigned_consultant === current.profile.consultant_id) return 'assigned';
  if (current.role === 'consultant' && row.form.collaborators.includes(current.profile.consultant_id)) return 'requested';
  return null;
}

function screeningDetails(row, file, access) {
  const fileId = file.path.split('/').at(-1);
  const recorded = row.ethics_screening?.path === file.path ? row.ethics_screening : null;
  const enabled = Boolean(documentAIConfig());
  const canScreen = enabled && (access === 'owner' || access === 'office');
  if (!SCREENABLE_ETHICS_TYPES.has(file.type)) return { fileId, status: 'manual', reason: 'unsupported-format', needsReview: true };
  if (!recorded) return {
    fileId, status: enabled ? 'ready' : 'disabled', canScreen, needsReview: true,
  };
  const { status, reason, issuer, page, excerpt, reference, checkedAt, startedAt, attempt } = recorded;
  const stale = status === 'processing' && Date.now() - Date.parse(startedAt) >= 120000;
  const retryable = status === 'retryable' || stale;
  if (stale && attempt >= 3) return { fileId, status: 'manual', reason: 'provider-unavailable', needsReview: true };
  const expectedIssuer = { 'LUTH HREC': 'luth', 'NHREC Nigeria': 'nhrec' }[row.form.fields.ethicsBody];
  return {
    fileId, status: stale ? 'retryable' : status, reason, issuer, page, reference, checkedAt,
    canScreen: canScreen && retryable && attempt < 3,
    needsReview: status !== 'read' || issuer !== expectedIssuer,
    ...(access === 'office' && excerpt ? { excerpt } : {}),
  };
}

function safeApplication(row, current) {
  const access = applicationAccess(row, current);
  if (!access) return null;
  const person = current.profile.consultant_id;
  const base = {
    id: row.id, reference: row.reference, status: row.status, version: row.version,
    submittedAt: row.submitted_at, updatedAt: row.updated_at, assigned: row.assigned_consultant,
    requested: row.form.collaborators, collaborationStatus: row.collaboration_responses?.[person] || 'Pending',
    recommendationRequested: row.form.suggest, access,
  };
  if (access === 'requested') return {
    ...base, form: { fields: { title: row.form.fields.title, institution: row.form.fields.institution, summary: row.form.fields.summary } },
  };
  const documents = Object.fromEntries(Object.entries(row.documents).map(([id, doc]) => [id, {
    name: doc.name, size: doc.size,
    ...(id === 'ethics' && doc.path ? { screening: screeningDetails(row, doc, access) } : {}),
  }]));
  return {
    ...base, form: row.form, documents,
    ...(access === 'owner' ? {} : { reviewNote: row.review_note, reviewAt: row.review_at }),
  };
}

async function listApplications(config, current) {
  const filters = { order: 'updated_at.desc,id.asc' };
  if (current.role === 'applicant') filters.owner_id = 'eq.' + current.user.id;
  else filters.status = 'neq.Draft';
  if (current.role === 'consultant') {
    const id = current.profile.consultant_id;
    filters.or = '(assigned_consultant.eq.' + id + ',form->collaborators.cs.' + JSON.stringify([id]) + ')';
  }
  const pageSize = 100;
  const applications = [];
  let offset = 0;
  for (;;) {
    const page = await database(config, 'mlcc_applications', {}, { ...filters, limit: pageSize, offset });
    applications.push(...(page || []).map(row => safeApplication(row, current)).filter(Boolean));
    if (!page || page.length < pageSize) return applications;
    offset += pageSize;
  }
}

export async function spreadsheetFeed(request, response) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
  if (request.method !== 'GET') return send(405, { error: 'Method not allowed.' });
  const token = process.env.MLCC_SHEETS_SYNC_TOKEN;
  const received = request.headers.authorization;
  const hash = value => createHash('sha256').update(value).digest();
  if (!token || token.length < 43) return send(404, { error: 'Feed is unavailable.' });
  if (typeof received !== 'string' || received.length > 128 ||
      !timingSafeEqual(hash(received), hash('Bearer ' + token))) {
    return send(401, { error: 'Feed access denied.' });
  }
  try {
    const config = configuration();
    if (!config) return send(503, { error: 'Feed is temporarily unavailable.' });
    const params = new URL(request.url, config.origin).searchParams;
    const cursor = params.get('after');
    const includeApplicantEmail = params.get('schema') === '2';
    if (cursor !== null && !UUID.test(cursor)) return send(400, { error: 'Invalid page cursor.' });
    const perPage = 200;
    const filters = {
      select: 'id,reference,status,submitted_at,updated_at,approved_at,assigned_consultant,fields:form->fields,team:form->team,requested:form->collaborators,ethics:documents->ethics,ethics_screening',
      status: 'neq.Draft', submitted_at: 'not.is.null', reference: 'not.is.null',
      order: 'id.asc', limit: String(perPage + 1),
    };
    if (cursor) filters.id = 'gt.' + cursor;
    const applications = await database(config, 'mlcc_applications', {}, filters);
    if (!Array.isArray(applications)) return send(503, { error: 'Feed is temporarily unavailable.' });
    const consultantName = id => CONSULTANTS.find(person => person.id === id)?.name || '';
    const rows = applications.slice(0, perPage).map(row => {
      const fields = row.fields || {};
      const screening = row.ethics?.path && screeningDetails({ ...row, form: { fields } }, row.ethics, 'office');
      const lastUpdate = Date.parse(screening?.checkedAt) > Date.parse(row.updated_at) ? screening.checkedAt : row.updated_at;
      const team = (row.team || []).map(person => person.name?.trim()).filter(Boolean).join('; ');
      return [
        row.reference, row.submitted_at, fields.name, ...(includeApplicantEmail ? [fields.email] : []),
        fields.institution, fields.qualifications,
        fields.title, fields.design, fields.resources, fields.startDate, fields.endDate,
        fields.funding, team,
        (row.requested || []).map(consultantName).filter(Boolean).join(', '), consultantName(row.assigned_consultant),
        fields.ethicsBody, screening ? (screening.needsReview ? 'Needs staff review' : 'Issuer matched') : '',
        row.status, row.approved_at, lastUpdate,
      ].map(value => value ?? '');
    });
    return send(200, { rows, after: applications.length > perPage ? applications[perPage - 1].id : null });
  } catch (error) {
    console.error('MLCC spreadsheet feed failed', error.name);
    return send(503, { error: 'Feed is temporarily unavailable.' });
  }
}

async function updateApplication(config, row, version, values) {
  if (!Number.isInteger(version) || version !== row.version) {
    throw new PortalError(409, 'This application was changed in another session. Reload before making further changes.');
  }
  const rows = await database(config, 'mlcc_applications', {
    method: 'PATCH', headers: { Prefer: 'return=representation' },
    body: { ...values, updated_at: new Date().toISOString(), version: version + 1 },
  }, { id: 'eq.' + row.id, version: 'eq.' + version });
  if (!rows?.[0]) throw new PortalError(409, 'This application was updated. Reload and try again.');
  return rows[0];
}

function requireDraft(row, current) {
  if (applicationAccess(row, current) !== 'owner' || row.status !== 'Draft') {
    throw new PortalError(404, 'Draft not found.');
  }
}

async function storage(config, path, options) {
  const result = await endpoint(config, 'storage', path, { ...options, service: true });
  if (!result.ok) throw new PortalError(422, 'The file could not be accessed in private storage.');
  return result;
}

function storageAddress(config, path) {
  if (typeof path !== 'string' || !path.startsWith('/object/')) {
    throw new PortalError(502, 'The document address could not be created.');
  }
  return config.url + '/storage/v1' + path;
}

async function screenEthicsAttachment(config, request, row, scope) {
  if (scope !== 'owner' && scope !== 'office') throw new PortalError(403, 'Ethics screening is unavailable for this role.');
  const file = row.documents.ethics;
  if (!file) throw new PortalError(404, 'Attach an ethics approval letter first.');
  const processor = documentAIConfig();
  if (!processor || !SCREENABLE_ETHICS_TYPES.has(file.type)) return screeningDetails(row, file, scope);
  const job = randomUUID();
  const identifiers = { application_id_in: row.id, object_path_in: file.path, job_in: job };
  const started = await database(config, 'rpc/mlcc_claim_ethics_screening', { method: 'POST', body: identifiers });
  if (started) {
    let result;
    try {
      const download = await storage(config, 'object/authenticated/mlcc-documents/' + file.path);
      const bytes = await download.arrayBuffer();
      if (bytes.byteLength !== file.size) throw new Error('Uploaded ethics letter changed unexpectedly.');
      const oidcToken = request.headers['x-vercel-oidc-token'] || process.env.VERCEL_OIDC_TOKEN;
      result = await screenEthicsFile(processor, oidcToken, file, bytes);
    } catch (error) {
      result = error.code === 'document-unreadable'
        ? { status: 'manual', reason: 'unreadable' }
        : { status: 'retryable', reason: 'provider-unavailable' };
    }
    await database(config, 'rpc/mlcc_finish_ethics_screening', {
      method: 'POST', body: { ...identifiers, result_in: result },
    });
  }
  const updated = await getApplication(config, row.id);
  if (updated.documents.ethics?.path !== file.path) throw new PortalError(409, 'The ethics letter changed. Open the updated application.');
  return screeningDetails(updated, file, scope);
}

function fileMetadata(data) {
  const name = cleanText(data.name, 170).replace(/[\\/\u0000-\u001f\u007f]/g, '_');
  const size = data.size;
  const extension = name.split('.').at(-1)?.toLowerCase();
  if (!name || !Number.isInteger(size) || size < 1 || checkFile({ name, size }) || !FILE_TYPES[extension]) {
    throw new PortalError(400, 'Choose a PDF, DOCX, PNG or JPG file up to 10 MB.');
  }
  return { name, size, type: FILE_TYPES[extension] };
}

async function attachFile(config, row, current, data) {
  const permit = unseal(config, data.receipt);
  if (permit?.purpose !== 'upload' || permit.id !== row.id || !DOC_IDS.has(permit.kind) ||
      permit.owner !== current.user.id || !permit.path.startsWith(row.id + '/')) {
    throw new PortalError(400, 'The upload expired. Select the file again.');
  }
  const document = { ...permit.file, path: permit.path };
  if (row.documents[permit.kind]?.path === document.path) return { application: row, kind: permit.kind };
  const download = await storage(config, 'object/authenticated/mlcc-documents/' + document.path, {
    headers: { Range: 'bytes=0-11' },
  });
  const actualSize = Number(download.headers.get('content-range')?.split('/').at(-1) ?? download.headers.get('content-length'));
  const reader = download.body?.getReader();
  const { value } = reader ? await reader.read() : {};
  await reader?.cancel();
  const signatures = {
    'application/pdf': '255044462d', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document': '504b0304',
    'image/png': '89504e470d0a1a0a', 'image/jpeg': 'ffd8ff',
  };
  if (actualSize !== document.size || !Buffer.from(value || []).toString('hex').startsWith(signatures[document.type])) {
    throw new PortalError(422, 'The uploaded file does not match the selected format or size.');
  }
  const application = await updateApplication(config, row, data.version, { documents: { ...row.documents, [permit.kind]: document } });
  return { application, kind: permit.kind };
}

async function draftAction(action, data, request, config, current) {
  if (current.role !== 'applicant') throw new PortalError(403, 'Select the Applicant role to manage an application.');
  if (action === 'start-draft') {
    const query = { owner_id: 'eq.' + current.user.id, status: 'eq.Draft', limit: '1' };
    let [row] = await database(config, 'mlcc_applications', {}, query);
    if (!row) {
      const form = cleanForm({ fields: { name: current.profile.name, applicantIsPI: 'Yes', consentApplicable: 'No' } }, current.user.email);
      try {
        [row] = await database(config, 'mlcc_applications', {
          method: 'POST', body: { owner_id: current.user.id, form }, headers: { Prefer: 'return=representation' },
        });
      } catch (error) {
        if (error.status !== 409) throw error;
        [row] = await database(config, 'mlcc_applications', {}, query);
        if (!row) throw error;
      }
    }
    return { application: safeApplication(row, current) };
  }
  const row = await getApplication(config, data.id);
  if (action === 'submit' && row.owner_id === current.user.id && row.status !== 'Draft') {
    return { application: safeApplication(row, current) };
  }
  requireDraft(row, current);
  if (action === 'save-draft') {
    const updated = await updateApplication(config, row, data.version, { form: cleanForm(data.draft || {}, current.user.email) });
    return { application: safeApplication(updated, current) };
  }
  if (action === 'discard-draft') {
    const deleted = await database(config, 'mlcc_applications', {
      method: 'DELETE', headers: { Prefer: 'return=representation' },
    }, { id: 'eq.' + row.id, status: 'eq.Draft', version: 'eq.' + row.version });
    if (!deleted?.length) throw new PortalError(409, 'The draft changed. Reload and try again.');
    return { discarded: true };
  }
  if (action === 'submit') {
    if (data.declared !== true) throw new PortalError(400, 'Confirm the declaration before submitting.');
    const problems = allErrors({ ...row.form, documents: row.documents });
    if (problems.length) throw new PortalError(422, problems.map(problem => problem.message).join(' '));
    const now = new Date().toISOString();
    const updated = await updateApplication(config, row, data.version, {
      status: 'Submitted', submitted_at: now, reference: 'MLCC-' + now.slice(0, 4) + '-' + row.id.replaceAll('-', '').slice(0, 16).toUpperCase(),
    });
    return { application: safeApplication(updated, current) };
  }
  if (action === 'upload-link') {
    if (!DOC_IDS.has(data.kind)) throw new PortalError(400, 'Choose a valid supporting document.');
    const file = fileMetadata(data);
    const path = row.id + '/' + randomUUID();
    const result = await storage(config, 'object/upload/sign/mlcc-documents/' + path, {
      method: 'POST', body: {}, headers: { 'x-upsert': 'false' },
    });
    const { url } = await result.json();
    return {
      url: storageAddress(config, url), type: file.type,
      receipt: signed(config, { purpose: 'upload', id: row.id, owner: row.owner_id, kind: data.kind, path, file }, 1800),
    };
  }
  if (action === 'attach-file') {
    const { application, kind } = await attachFile(config, row, current, data);
    if (kind === 'ethics' && screeningDetails(application, application.documents.ethics, 'owner').status === 'ready') {
      try {
        await screenEthicsAttachment(config, request, application, 'owner');
        return { application: safeApplication(await getApplication(config, row.id), current) };
      } catch (error) {
        console.error('Ethics letter screening unavailable', error.name);
      }
    }
    return { application: safeApplication(application, current) };
  }
  if (action === 'remove-file') {
    if (!DOC_IDS.has(data.kind)) throw new PortalError(400, 'Choose a valid supporting document.');
    const documents = { ...row.documents };
    delete documents[data.kind];
    const updated = await updateApplication(config, row, data.version, { documents });
    return { application: safeApplication(updated, current) };
  }
  throw new PortalError(404, 'This action is unavailable.');
}

async function protectedAction(action, data, request, config) {
  const current = await identity(request, config);
  if (action === 'workspace') {
    return {
      role: current.role, greeting: current.profile.greeting, email: current.user.email, permissions: portalPermissions(current.role),
      consultantId: current.profile.consultant_id,
      applications: await listApplications(config, current),
    };
  }
  if (['start-draft', 'save-draft', 'discard-draft', 'submit', 'upload-link', 'attach-file', 'remove-file'].includes(action)) {
    return draftAction(action, data, request, config, current);
  }
  if (action === 'list-staff' || action === 'change-access') {
    if (!current.manageAccess) throw new PortalError(403, 'Staff access management requires the Portal Manager role.');
    if (action === 'list-staff') return { staff: await database(config, 'mlcc_staff', {}, { order: 'name.asc,role.asc' }) };
    const account = parseStaff(data.account || {});
    if (account.email === current.user.email) throw new PortalError(403, 'Another Portal Manager must make changes to your access.');
    await database(config, 'rpc/mlcc_change_access', { method: 'POST', body: {
      actor_id_in: current.user.id, actor_email_in: parseEmail(current.user.email), account_in: account,
    } });
    return { accessChanged: true };
  }

  const row = await getApplication(config, data.id);
  const scope = applicationAccess(row, current);
  if (!scope) throw new PortalError(404, 'Application not found.');
  if (action === 'screen-ethics') {
    return { screening: await screenEthicsAttachment(config, request, row, scope) };
  }
  if (action === 'document') {
    if (scope === 'requested' || !DOC_IDS.has(data.kind) || !row.documents[data.kind]) {
      throw new PortalError(404, 'Document not found.');
    }
    const document = row.documents[data.kind];
    const result = await storage(config, 'object/sign/mlcc-documents/' + document.path, {
      method: 'POST', body: { expiresIn: 60 },
    });
    const { signedURL } = await result.json();
    return { url: storageAddress(config, signedURL) + '&download=' + encodeURIComponent(document.name) };
  }
  if (action === 'approve' || action === 'assign') {
    if (!current.decide || scope !== 'office') throw new PortalError(403, 'Only the Director of Research and Research Coordinator can perform this action.');
    if (!Number.isInteger(data.version) || (action === 'assign' && !CONSULTANT_IDS.has(data.consultant))) {
      throw new PortalError(400, 'Select a valid consultant or reload the application.');
    }
    const changed = await database(config, 'rpc/mlcc_office_decision', { method: 'POST', body: {
      actor_id_in: current.user.id, actor_email_in: parseEmail(current.user.email), actor_role_in: current.role,
      application_id_in: row.id, version_in: data.version, action_in: action, consultant_id_in: data.consultant || null,
    } });
    if (!changed?.[0]) throw new PortalError(409, 'The application changed or the selected consultant is unavailable.');
    return { application: safeApplication(changed[0], current) };
  }
  if (action === 'collaboration-response') {
    const person = current.profile.consultant_id;
    if (current.role !== 'consultant' || !row.form.collaborators.includes(person) || !['Accepted', 'Declined'].includes(data.response)) {
      throw new PortalError(403, 'This collaboration request is unavailable.');
    }
    const updated = await updateApplication(config, row, data.version, {
      collaboration_responses: { ...row.collaboration_responses, [person]: data.response },
    });
    return { application: safeApplication(updated, current) };
  }
  if (action === 'record-review') {
    if (scope !== 'assigned' || row.status !== 'Under review') throw new PortalError(403, 'This review is unavailable.');
    const note = cleanText(data.note, 5000).trim();
    if (!note) throw new PortalError(400, 'Enter your review before saving.');
    const updated = await updateApplication(config, row, data.version, { review_note: note, review_at: new Date().toISOString() });
    return { application: safeApplication(updated, current) };
  }
  throw new PortalError(404, 'This action is unavailable.');
}

async function readBody(request) {
  if (!request.headers['content-type']?.startsWith('application/json')) {
    throw new PortalError(415, 'Use a JSON request.');
  }
  if (request.body !== undefined) {
    const raw = typeof request.body === 'string' ? request.body : JSON.stringify(request.body);
    if (Buffer.byteLength(raw) > MAX_BODY) throw new PortalError(413, 'This request is too large.');
    return JSON.parse(raw);
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > MAX_BODY) throw new PortalError(413, 'This request is too large.');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const AUTH_ACTIONS = new Set(['sign-in', 'sign-out', 'enrol', 'reset', 'verify', 'password', 'google', 'google-callback']);

export default async function portal(request, response) {
  response.setHeader('Cache-Control', 'private, no-store');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  const send = (status, body) => { response.statusCode = status; response.end(JSON.stringify(body)); };
  try {
    const config = configuration();
    if (request.method === 'GET') {
      return send(200, { enabled: Boolean(config), google: config?.google === true, ethicsScreening: Boolean(config && documentAIConfig()) });
    }
    if (request.method !== 'POST') return send(405, { error: 'Method not allowed.' });
    if (!config) return send(503, { error: 'Account sign-in is awaiting activation.' });
    if (request.headers.origin !== config.origin) return send(403, { error: 'Request origin is not allowed.' });
    const data = await readBody(request);
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new PortalError(400, 'Enter valid application details.');
    const result = AUTH_ACTIONS.has(data.action)
      ? await authAction(data.action, data, request, response, config)
      : await protectedAction(data.action, data, request, config);
    return send(200, result);
  } catch (error) {
    if (error instanceof PortalError) return send(error.status, { error: error.message });
    if (error instanceof SyntaxError) return send(400, { error: 'The request could not be read.' });
    console.error('MLCC portal request failed', error.name);
    return send(503, { error: 'The portal is temporarily unavailable. Please try again.' });
  }
}
