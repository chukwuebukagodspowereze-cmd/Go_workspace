import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classifyEthicsLetter, documentAIConfig, screenEthicsFile } from './lib/ethics-screening.mjs';

function document(...lines) {
  let text = '';
  const content = lines.map((line, index) => {
    const startIndex = Array.from(text).length;
    text += line + '\n';
    return { layout: {
      confidence: 0.99, boundingPoly: { normalizedVertices: [{ y: 0.04 + index * 0.03 }] },
      textAnchor: { textSegments: [{ startIndex, endIndex: Array.from(text).length }] },
    } };
  });
  return { text, pages: [{ pageNumber: 1, lines: content }] };
}

const luthLetter = document(
  'LAGOS UNIVERSITY TEACHING HOSPITAL',
  'Health Research Ethics Committee',
  'Accredited by the National Health Research Ethics Committee (NHREC)',
  'Our Ref: LUTH-HREC/2026/001',
  'Your research protocol is hereby approved.',
);
const nationalLetter = document(
  'National Health Research Ethics Committee of Nigeria (NHREC)',
  'Approval Ref: NHREC/2026/910',
  'Ethical clearance for the submitted study.',
  'Copy to the LUTH HREC Chairperson for information.',
);

test('a LUTH letter mentioning NHREC accreditation is identified as LUTH', () => {
  const result = classifyEthicsLetter(luthLetter);
  assert.equal(result.status, 'read');
  assert.equal(result.issuer, 'luth');
  assert.equal(result.page, 1);
  assert.equal(result.reference, 'LUTH-HREC/2026/001');
});

test('the national committee is identified independently of copied recipients', () => {
  const result = classifyEthicsLetter(nationalLetter);
  assert.equal(result.status, 'read');
  assert.equal(result.issuer, 'nhrec');
  assert.equal(result.reference, 'NHREC/2026/910');
});

test('an unreadable scan, a third-party letter, conflicting letterhead and approval requests all go to staff', () => {
  assert.equal(classifyEthicsLetter(document('Scan')).reason, 'unreadable');
  assert.equal(classifyEthicsLetter(document('Other Hospital Ethics Committee',
    'In accordance with the National Health Research Ethics Committee guidance', 'This study is hereby approved.')).reason, 'issuer-unconfirmed');
  assert.equal(classifyEthicsLetter(document('LUTH HREC',
    'National Health Research Ethics Committee of Nigeria', 'The study is hereby approved.')).reason, 'ambiguous-issuer');
  assert.equal(classifyEthicsLetter(document('LUTH HREC', 'Application for ethical approval',
    'We request review of our study protocol.')).reason, 'approval-language-unconfirmed');
});

test('Document AI requires explicit activation and exchanges an identity token before sending just the attachment', async t => {
  const env = {
    MLCC_ETHICS_SCREENING_ENABLED: 'true', MLCC_DOCUMENT_AI_PROCESSOR: 'projects/test-project/locations/eu/processors/abc123',
    MLCC_DOCUMENT_AI_WIF_AUDIENCE: '//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/vercel/providers/mlcc',
    MLCC_DOCUMENT_AI_SERVICE_ACCOUNT: 'screening@test-project.iam.gserviceaccount.com',
  };
  assert.equal(documentAIConfig({ ...env, MLCC_ETHICS_SCREENING_ENABLED: 'false' }), null);
  const processor = documentAIConfig(env);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, body, bearer: init.headers.Authorization });
    if (calls.length === 1) return Response.json({ access_token: 'federated-token' });
    if (calls.length === 2) return Response.json({ accessToken: 'processor-token' });
    return Response.json({ document: nationalLetter });
  });
  const sampleFile = Buffer.from('%PDF-fixture');
  const result = await screenEthicsFile(processor, 'test.fixture.token', { type: 'application/pdf' }, sampleFile);
  assert.equal(result.issuer, 'nhrec');
  assert.equal(calls[0].url, 'https://sts.googleapis.com/v1/token');
  assert.equal(calls[1].bearer, 'Bearer federated-token');
  assert.equal(calls[2].bearer, 'Bearer processor-token');
  assert.match(calls[2].url, /^https:\/\/eu-documentai\.googleapis\.com\//);
  assert.deepEqual(calls[2].body.rawDocument, { mimeType: 'application/pdf', content: sampleFile.toString('base64') });
});
