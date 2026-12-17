const PORTAL_FEED = 'https://mlcc-research-portal.vercel.app/api/spreadsheet';
const REPORT_HEADERS = [
  'Application ID', 'Submitted at', 'Applicant name', 'Applicant email', 'Institution', 'Qualifications', 'Study title',
  'Study design', 'Support requested from MLCC', 'Proposed start date', 'Proposed end date',
  'Funding status', 'Co-investigators and co-authors',
  'Requested consultants', 'Assigned consultant', 'Ethics committee', 'Ethics screening',
  'Application status', 'Approved at', 'Last updated at',
];
const APPLICATION_REFERENCE = /^MLCC-\d{4}-[A-F0-9]{16}$/;

function syncPortalApplications() {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const settings = PropertiesService.getScriptProperties();
    const token = settings.getProperty('MLCC_SHEETS_SYNC_TOKEN');
    const workbookId = settings.getProperty('MLCC_SHEETS_WORKBOOK_ID');
    const tabId = settings.getProperty('MLCC_SHEETS_TAB_ID');
    if (!token || !workbookId || !tabId) throw new Error('The portal sync settings are incomplete.');
    const workbook = SpreadsheetApp.openById(workbookId);
    const sheet = workbook.getSheetById(Number(tabId));
    if (!sheet || sheet.getName() !== 'Portal Applications') {
      throw new Error('The Portal Applications tab could not be found.');
    }
    const headers = sheet.getRange(1, 1, 1, Math.min(sheet.getMaxColumns(), REPORT_HEADERS.length)).getValues()[0];
    const includeApplicantEmail = headers[3] === 'Applicant email';
    const expectedHeaders = includeApplicantEmail ? REPORT_HEADERS : REPORT_HEADERS.filter(header => header !== 'Applicant email');
    const columnCount = expectedHeaders.length;
    if (expectedHeaders.some((value, index) => value !== headers[index])) {
      throw new Error('The Portal Applications tab or its headers have changed.');
    }

    const downloaded = readPortalApplications(token, columnCount, includeApplicantEmail);
    if (sheet.getRange(1, 4, 1, 1).getValues()[0][0] !== headers[3]) {
      throw new Error('The report layout changed while the sync was running. The next run will use the new layout.');
    }
    const lastRow = sheet.getLastRow();
    const existing = lastRow > 1 ? sheet.getRange(2, 1, lastRow - 1, columnCount).getValues() : [];
    const indexByReference = new Map();
    existing.forEach((row, index) => {
      const reference = row[0];
      if (!reference && row.every(value => value === '')) return;
      if (!APPLICATION_REFERENCE.test(reference) || indexByReference.has(reference)) {
        throw new Error('An existing report row has an invalid or duplicate application ID.');
      }
      indexByReference.set(reference, index);
    });

    const changes = [];
    let nextIndex = existing.length;
    for (const row of downloaded) {
      const index = indexByReference.get(row[0]);
      if (index === undefined) changes.push({ index: nextIndex++, values: row });
      else if (row.some((value, column) => value !== existing[index][column])) changes.push({ index, values: row });
    }
    if (nextIndex + 1 > sheet.getMaxRows()) sheet.insertRowsAfter(sheet.getMaxRows(), nextIndex + 1 - sheet.getMaxRows());

    changes.sort((left, right) => left.index - right.index);
    let firstIndex = 0;
    while (firstIndex < changes.length) {
      let endIndex = firstIndex + 1;
      while (endIndex < changes.length && changes[endIndex].index === changes[endIndex - 1].index + 1) endIndex++;
      const range = sheet.getRange(changes[firstIndex].index + 2, 1, endIndex - firstIndex, columnCount);
      const values = changes.slice(firstIndex, endIndex).map(change => change.values.map(value =>
        SpreadsheetApp.newRichTextValue().setText(value).build()));
      range.setRichTextValues(values);
      firstIndex = endIndex;
    }
    SpreadsheetApp.flush();
    return { received: downloaded.length, updated: changes.length };
  } finally {
    lock.releaseLock();
  }
}

function readPortalApplications(token, columnCount, includeApplicantEmail) {
  const rows = [];
  const references = new Set();
  let cursor = null;
  do {
    const url = PORTAL_FEED + (includeApplicantEmail ? '?schema=2' : '?schema=1') +
      (cursor ? '&after=' + encodeURIComponent(cursor) : '');
    const response = UrlFetchApp.fetch(url, {
      headers: { Authorization: 'Bearer ' + token },
      followRedirects: false,
      muteHttpExceptions: true,
    });
    const status = response.getResponseCode();
    if (status !== 200) throw new Error('The portal report is unavailable (HTTP ' + status + ').');
    const page = JSON.parse(response.getContentText());
    if (!Array.isArray(page.rows) ||
        (page.after !== null && (typeof page.after !== 'string' || !page.rows.length || (cursor && page.after <= cursor)))) {
      throw new Error('The portal returned an invalid page of applications.');
    }
    for (const row of page.rows) {
      if (!Array.isArray(row) || row.length !== columnCount ||
          row.some(value => typeof value !== 'string') || !APPLICATION_REFERENCE.test(row[0]) || references.has(row[0])) {
        throw new Error('The portal returned an invalid or duplicate application.');
      }
      references.add(row[0]);
      rows.push(row);
    }
    cursor = page.after;
  } while (cursor);
  return rows;
}

function startPortalApplicationsSync() {
  const result = syncPortalApplications();
  const installed = ScriptApp.getProjectTriggers().some(trigger => trigger.getHandlerFunction() === 'syncPortalApplications');
  if (!installed) ScriptApp.newTrigger('syncPortalApplications').timeBased().everyMinutes(5).create();
  return result;
}
