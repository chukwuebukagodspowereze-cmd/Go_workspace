const CLOUD_SCOPE = 'https://www.googleapis.com/auth/cloud-platform';
const TOKEN_GRANT = 'urn:ietf:params:oauth:grant-type:token-exchange';
const TOKEN_TYPE = 'urn:ietf:params:oauth:token-type:access_token';
const JWT_TYPE = 'urn:ietf:params:oauth:token-type:jwt';
const PAGE_LIMIT = 5;

export const SCREENABLE_ETHICS_TYPES = new Set(['application/pdf', 'image/png', 'image/jpeg']);

export function documentAIConfig(env = process.env) {
  if (env.MLCC_ETHICS_SCREENING_ENABLED !== 'true') return null;
  const processor = env.MLCC_DOCUMENT_AI_PROCESSOR || '';
  const audience = env.MLCC_DOCUMENT_AI_WIF_AUDIENCE || '';
  const serviceAccount = env.MLCC_DOCUMENT_AI_SERVICE_ACCOUNT || '';
  const location = /^projects\/[a-z0-9-]+\/locations\/([a-z0-9-]+)\/processors\/[a-z0-9]+(?:\/processorVersions\/[a-z0-9.-]+)?$/.exec(processor)?.[1];
  if (!location ||
      !/^\/\/iam\.googleapis\.com\/projects\/\d+\/locations\/global\/workloadIdentityPools\/[a-z0-9-]+\/providers\/[a-z0-9-]+$/.test(audience) ||
      !/^[a-z0-9-]+@[a-z0-9.-]+\.gserviceaccount\.com$/.test(serviceAccount)) return null;
  return { processor, location, audience, serviceAccount };
}

async function googleRequest(url, body, bearer, timeout, processingDocument = false) {
  const response = await fetch(url, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'Content-Type': 'application/json', ...(bearer ? { Authorization: 'Bearer ' + bearer } : {}) },
    body: JSON.stringify(body),
  });
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    const error = new Error('Document screening provider request failed.');
    error.code = processingDocument && payload.error?.status === 'INVALID_ARGUMENT' ? 'document-unreadable' : 'provider-unavailable';
    throw error;
  }
  return response.json();
}

export async function screenEthicsFile(config, oidcToken, file, bytes) {
  if (typeof oidcToken !== 'string' || !oidcToken.match(/^[\w-]+\.[\w-]+\.[\w-]+$/)) {
    throw new Error('Vercel workload identity is unavailable.');
  }
  const exchange = await googleRequest('https://sts.googleapis.com/v1/token', {
    grantType: TOKEN_GRANT, audience: config.audience, scope: CLOUD_SCOPE,
    requestedTokenType: TOKEN_TYPE, subjectTokenType: JWT_TYPE, subjectToken: oidcToken,
  }, null, 8000);
  const account = await googleRequest(
    'https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/' + encodeURIComponent(config.serviceAccount) + ':generateAccessToken',
    { scope: [CLOUD_SCOPE], lifetime: '600s' }, exchange.access_token, 8000,
  );
  if (!account.accessToken) throw new Error('Google workload access token is unavailable.');
  const response = await googleRequest('https://' + config.location + '-documentai.googleapis.com/v1/' + config.processor + ':process', {
    rawDocument: { content: Buffer.from(bytes).toString('base64'), mimeType: file.type },
    fieldMask: 'text,pages.pageNumber,pages.lines',
    processOptions: {
      ...(file.type === 'application/pdf' ? { fromStart: PAGE_LIMIT } : {}),
      ocrConfig: { enableNativePdfParsing: true },
    },
  }, account.accessToken, 28000, true);
  return classifyEthicsLetter(response.document);
}

const normalise = text => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
const luthName = /\blagos university teaching hospital\b/;
const committeeName = /\bhealth research ethics committee\b/;
const nationalName = /\bnational health research ethics committee\b/;
const cited = /\b(accredited|registered|recognised|recognized|refer(?:red|ence)?|in accordance with|under the (?:authority|guidelines) of|complies with|pursuant to|code of|copy to|copied to)\b|^cc\s*:/i;
const requestHeading = /\b(?:application|request) for\b.{0,55}\b(?:approval|clearance|ethical review)\b/i;
const approvalLine = /\b(?:ethics approval|ethical approval|ethical clearance|approval of (?:the|your) (?:study|protocol|research)|(?:has been|is hereby|was) approved|(?:grants?|granted) (?:ethical )?approval)\b/i;

function documentLines(document) {
  const text = Array.from(document?.text || '');
  if (!text.length) return [];
  return (document.pages || []).slice(0, PAGE_LIMIT).flatMap((page, index) =>
    (page.lines || []).map(line => {
      const layout = line.layout || {};
      const parts = (layout.textAnchor?.textSegments || []).map(segment =>
        text.slice(Number(segment.startIndex || 0), Number(segment.endIndex || 0)).join(''));
      const top = layout.boundingPoly?.normalizedVertices?.[0]?.y;
      return {
        text: parts.join('').replace(/\s+/g, ' ').trim().slice(0, 700),
        page: page.pageNumber || index + 1,
        top: Number.isFinite(top) ? top : null,
        confidence: typeof layout.confidence === 'number' ? layout.confidence : null,
      };
    }).filter(line => line.text));
}

function identifyIssuers(lines) {
  const first = lines.filter(line => line.page === 1);
  const header = first.slice(0, 14).filter(line => line.top === null || line.top <= 0.32);
  const candidates = new Map();
  function addCandidate(line, issuer, strength) {
    if (line.confidence !== null && line.confidence < 0.7) return;
    const previous = candidates.get(issuer);
    if (!previous || previous.strength < strength) candidates.set(issuer, {
      issuer, strength, page: line.page, excerpt: line.text.slice(0, 180),
    });
  }
  for (const [index, line] of header.entries()) {
    if (cited.test(line.text)) continue;
    const label = normalise(line.text);
    if (nationalName.test(label) || /^(?:nhrec|nhrec nigeria)$/.test(label)) {
      addCandidate(line, 'nhrec', 2);
    }
    if (/\bluth\b.{0,40}\bhrec\b|\bhrec\b.{0,30}\bluth\b/.test(label) ||
        (luthName.test(label) && committeeName.test(label) && !nationalName.test(label))) {
      addCandidate(line, 'luth', 2);
    }
    if (luthName.test(label) || label === 'luth') {
      const neighbouringCommittee = header.slice(Math.max(0, index - 2), index + 3)
        .find(other => committeeName.test(normalise(other.text)) && !nationalName.test(normalise(other.text)) && !cited.test(other.text));
      if (neighbouringCommittee) addCandidate({
        ...neighbouringCommittee, text: line.text + ' / ' + neighbouringCommittee.text,
      }, 'luth', 2);
    }
  }
  for (const [index, line] of lines.entries()) {
    const value = normalise(line.text);
    const signatory = /\b(?:chairperson|chairman|committee secretary|signed by|on behalf of|for the committee)\b/.test(value);
    if (!signatory && !lines.slice(Math.max(0, index - 1), index + 2)
      .some(other => other.page === line.page && /^(?:chairperson|chairman|committee secretary|signed by)\b/i.test(other.text))) continue;
    if (cited.test(line.text)) continue;
    if (nationalName.test(value) || /\bnhrec\b/.test(value)) addCandidate(line, 'nhrec', 1);
    if (/\bluth\b.{0,40}\bhrec\b/.test(value) ||
        (luthName.test(value) && committeeName.test(value) && !nationalName.test(value))) addCandidate(line, 'luth', 1);
  }
  const [best, second] = [...candidates.values()].sort((a, b) => b.strength - a.strength);
  if (best && second) return { issue: 'ambiguous-issuer' };
  return best ? { issuer: best.issuer, page: best.page, excerpt: best.excerpt } : { issue: 'issuer-unconfirmed' };
}

export function classifyEthicsLetter(document) {
  const lines = documentLines(document);
  if (lines.length < 2 || lines.reduce((length, line) => length + line.text.length, 0) < 45) {
    return { status: 'manual', reason: 'unreadable' };
  }
  const identity = identifyIssuers(lines);
  if (identity.issue) return { status: 'manual', reason: identity.issue };
  if (!lines.some(line => approvalLine.test(line.text) && !requestHeading.test(line.text))) {
    return { status: 'manual', reason: 'approval-language-unconfirmed', ...identity };
  }
  const firstPage = lines.filter(line => line.page === 1);
  const reference = firstPage.map(line => /^(?:(?:our|approval|ethics)\s+)?(?:ref(?:erence)?\.?|approval\s+no\.?)\s*(?:(?:no|number)\.?\s*)?[:#]\s*([A-Z0-9][A-Z0-9./_ -]{3,60})$/i.exec(line.text)?.[1]?.trim())
    .find(value => /\d/.test(value || ''));
  return { status: 'read', ...identity, ...(reference ? { reference } : {}) };
}
