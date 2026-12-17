import { CONSULTANTS, DOCUMENTS, escapeHTML as esc } from './core.mjs';
import { ROLES } from './portal-roles.mjs';

const consultantName = id => CONSULTANTS.find(consultant => consultant.id === id)?.name || '';
const date = value => value ? new Intl.DateTimeFormat('en-NG', { dateStyle: 'medium' }).format(new Date(value)) : '';
const roleOptions = (selected, staffOnly = false) => Object.entries(ROLES)
  .filter(([role]) => !staffOnly || role !== 'applicant')
  .map(([role, label]) => `<option value="${role}" ${role === selected ? 'selected' : ''}>${label}</option>`).join('');
const consultantOptions = selected => CONSULTANTS.map(person =>
  `<option value="${person.id}" ${person.id === selected ? 'selected' : ''}>${esc(person.name)}</option>`).join('');
const input = (name, label, value = '', type = 'text', autocomplete = 'off') =>
  `<div class="field"><label for="portal-${name}">${label}</label><input id="portal-${name}" name="${name}"
    type="${type}" value="${esc(value)}" autocomplete="${autocomplete}" required></div>`;
const roleField = (selected, staffOnly = false) =>
  `<div class="field"><label for="portal-role">Select role</label><select id="portal-role" name="role" required>
    <option value="">Choose your role</option>${roleOptions(selected, staffOnly)}</select></div>`;
const button = (name, style = '') => `<button type="submit" class="btn ${style}">${name}</button>`;
const flag = status => `<span class="badge ${status === 'Draft' ? 'grey' : status === 'Submitted' ? 'amber' : ''}">${esc(status)}</span>`;
const personList = row => row.requested.map(consultantName).filter(Boolean).join(', ') || 'None selected';
const backLink = '<a href="#portal" class="text-link">Back to dashboard</a>';

const ETHICS_ISSUERS = { luth: 'LUTH HREC', nhrec: 'NHREC Nigeria' };
const SCREENING_REASONS = {
  'unsupported-format': 'PDF, JPG and PNG letters can be screened automatically. The Research Office can review this file directly.',
  unreadable: 'The text could not be read reliably. You can upload a clearer scan or leave the letter for staff review.',
  'ambiguous-issuer': 'Both committees appeared in likely issuer positions. Staff will identify the issuing committee.',
  'issuer-unconfirmed': 'The issuing committee could not be identified. The Research Office will review the letter.',
  'approval-language-unconfirmed': 'The issuing committee was found, but the approval wording needs staff review.',
  'provider-unavailable': 'Automated screening could not run. The Research Office can still review the letter.',
};

export function ethicsScreeningPanel(screening, selectedIssuer, { busy = false, office = false, id = '' } = {}) {
  if (!screening) return '';
  const issuer = ETHICS_ISSUERS[screening.issuer];
  const status = busy ? 'processing' : screening.status;
  const labels = {
    disabled: 'Pending service connection',
    ready: 'Ready for screening',
    processing: 'Reading the letter…',
    manual: 'Staff review needed',
    retryable: 'Screening could not run',
  };
  let summary = labels[status] || 'Staff review needed';
  if (status === 'read' && issuer) {
    summary = !selectedIssuer ? 'Issuer detected' :
      issuer === selectedIssuer ? 'Issuer matches your selection' : 'Issuer differs from the selected committee';
    if (office && issuer === selectedIssuer) summary = 'Issuer matches the selected committee';
  }
  const action = id
    ? `data-portal-action="screen-ethics" data-id="${esc(id)}"`
    : 'data-action="screen-ethics"';
  return `<div class="ethics-screening" aria-live="polite">
    <strong>Ethics letter screening</strong>
    <span class="ethics-screening-status">${esc(summary)}</span>
    ${!busy && screening.needsReview && status !== 'processing' ? '<span class="badge amber">Flagged for Research Office review</span>' : ''}
    ${issuer ? `<span>Detected issuer ${esc(issuer)}${screening.page ? ' · Page ' + esc(screening.page) : ''}</span>` : ''}
    ${screening.reference ? `<span>Reference read ${esc(screening.reference)}</span>` : ''}
    ${office && screening.excerpt ? `<blockquote>${esc(screening.excerpt)}</blockquote>` : ''}
    ${SCREENING_REASONS[screening.reason] && !busy ? `<span>${SCREENING_REASONS[screening.reason]}</span>` : ''}
    ${!busy && screening.canScreen ? `<button type="button" class="text-link" ${action}>
      ${status === 'retryable' ? 'Retry screening' : 'Screen ethics letter'}</button>` : ''}
    ${status === 'read' ? '<span>The Research Office verifies the original approval letter.</span>' : ''}
  </div>`;
}

const authPages = new Set(['sign-in', 'activate-account', 'reset-password', 'set-password', 'verify-email']);
const accountPages = new Set(['portal', 'office', 'consultant', 'manage-access']);

export function createPortal({ redraw, go, toast, notice, setDraft, flushDraft, clearDraft }) {
  let config;
  let current;
  let staff;
  let opening;
  let ready;
  let error = '';
  let success = '';
  let requestedRole = '';
  let returnTo = '';
  let consultantTab = 'requests';

  async function call(action, data = {}) {
    const response = await fetch('/api/portal', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin', body: JSON.stringify({ ...data, action }),
    });
    const value = await response.json().catch(() => ({}));
    if (!response.ok) {
      const reason = new Error(value.error || 'The portal is temporarily unavailable.');
      reason.status = response.status;
      throw reason;
    }
    return value;
  }

  async function refresh() {
    try {
      current = await call('workspace');
    } catch (failure) {
      if (![401, 403].includes(failure.status)) throw failure;
      current = null;
    }
    return current;
  }

  async function start() {
    opening ??= (async () => {
      try {
        const response = await fetch('/api/portal', { cache: 'no-store' });
        config = await response.json();
        if (config.enabled) {
          const url = new URL(location.href);
          const code = url.searchParams.get('code');
          if (code) {
            history.replaceState(null, '', location.pathname + '#portal');
            await call('google-callback', { code });
          }
          await refresh();
        }
      } catch (failure) {
        error = failure.message;
        config ??= { enabled: false };
      } finally {
        ready = true;
        redraw();
      }
    })();
    return opening;
  }

  function isAccountRoute(route) {
    return authPages.has(route.split('?')[0]) || accountPages.has(route) || route.startsWith('portal-application/');
  }

  function authScreen(route) {
    const [section, params] = route.split('?');
    const verifying = section === 'verify-email';
    const setup = section === 'set-password';
    const activate = section === 'activate-account';
    const recovery = section === 'reset-password';
    const signingIn = section === 'sign-in';
    const heading = verifying ? 'Verify your email address' : setup ? 'Set your portal password' :
      activate ? 'Set up your portal account' : recovery ? 'Reset your password' : 'Sign in to the research portal';
    const explanation = verifying ? 'Select your role to continue.' :
      setup ? 'Use at least 12 characters. You’ll use this password when you sign in.' :
      activate ? 'Enter your email and role. Staff and consultants should use their authorised work email.' :
      recovery ? 'Enter the email and role you use for the portal.' : 'Choose your role and enter your email and password.';
    const action = verifying ? 'verify' : setup ? 'password' : activate ? 'enrol' : recovery ? 'reset' : 'sign-in';
    const links = signingIn
      ? '<a href="#activate-account">Set up account</a><a href="#reset-password">Forgot password?</a>'
      : '<a href="#sign-in">Back to sign in</a>';
    const token = new URLSearchParams(params || '');
    const suggestedRole = requestedRole || sessionStorage.getItem('mlcc-selected-role') || '';
    const fields = setup
      ? '<div class="field"><label for="portal-password">New password</label><input id="portal-password" name="password" type="password" autocomplete="new-password" minlength="12" maxlength="72" required></div><div class="field"><label for="portal-confirm-password">Confirm password</label><input id="portal-confirm-password" name="confirmPassword" type="password" autocomplete="new-password" required></div>'
      : (verifying
        ? `<input type="hidden" name="hash" value="${esc(token.get('token_hash') || '')}"><input type="hidden" name="type" value="${esc(token.get('type') || '')}">`
        : input('email', 'Email address', '', 'email', 'username') +
        (signingIn ? input('password', 'Password', '', 'password', 'current-password') : ''));
    const google = signingIn && config?.google
      ? '<p class="portal-auth-divider">Applicant sign-in</p><button type="button" class="btn btn-light portal-wide" data-portal-action="google">Continue with Google</button>' : '';
    return `<section class="container portal-auth"><div class="portal-auth-intro"><h1>${heading}</h1><p>${explanation}</p></div>
      <div class="form-card portal-credentials">${error ? notice(esc(error), 'error') : ''}
      ${success ? notice(esc(success)) : ''}${!ready ? notice('Checking account access…') : ''}
      ${ready && !config?.enabled ? notice('Account sign-in is awaiting activation. You can explore the application workflow using sample details.', 'warning') : ''}
      <form data-portal-form="${action}">${setup ? '' : roleField(suggestedRole)}
      <fieldset ${!config?.enabled ? 'disabled' : ''}>${fields}
      ${button(signingIn ? 'Sign in' : setup ? 'Set password' : verifying ? 'Verify email' : 'Send verification email', 'portal-wide')}
      </fieldset></form>${google}<div class="portal-auth-links">${links}
      ${ready && !config?.enabled ? '<a href="?demo=1#apply">Open the review demo</a>' : ''}
      </div></div></section>`;
  }

  function introduction(heading, label, copy = '') {
    return `<section class="container page-intro"><div class="workspace-head"><div><div class="eyebrow">${esc(label)}</div>
      <h1>${esc(heading)}</h1>${copy ? `<p>${esc(copy)}</p>` : ''}</div>
      <div class="portal-account-actions"><button type="button" class="text-link" data-portal-action="refresh">Refresh</button>
      <button type="button" class="btn btn-light btn-small" data-portal-action="sign-out">Sign out</button></div></div></section>`;
  }

  function messages() {
    return (error ? notice(esc(error), 'error') : '') + (success ? notice(esc(success)) : '');
  }

  function workspace() {
    const rows = current.applications;
    if (current.permissions.office) return office(rows);
    if (current.role === 'consultant') return consultant(rows);
    return applicant(rows);
  }

  function applicant(rows) {
    const draft = rows.find(row => row.status === 'Draft');
    return introduction(current.greeting ? 'Welcome, ' + current.greeting : 'My applications', 'Applicant dashboard',
      'Save an application and return later, or check the status of a submission.') +
      `<section class="container page-section">${messages()}<div class="portal-section-header">
      ${current.greeting ? '<h2>My applications</h2>' : ''}
      <a href="#apply" class="btn">${draft ? 'Continue application' : 'Start application'}</a></div>
      ${rows.length ? rows.map(row => `<article class="application-card">
        <div class="application-top"><h3>${esc(row.form.fields.title || 'Untitled application')}</h3>${flag(row.status)}</div>
        <div class="application-meta">${esc(row.reference || 'Draft')} · ${esc(date(row.updatedAt))}</div>
        <a href="${row.status === 'Draft' ? '#apply' : '#portal-application/' + row.id}" class="text-link">
        ${row.status === 'Draft' ? 'Continue draft' : 'View application'}</a>
      </article>`).join('') : '<div class="empty-state"><p>Your drafts and submitted applications will appear here.</p></div>'}</section>`;
  }

  function office(rows) {
    const counts = ['Submitted', 'Under review', 'Approved'].map(status =>
      `<div class="application-card portal-count"><strong>${rows.filter(row => row.status === status).length}</strong><span>${status}</span></div>`).join('');
    const header = introduction('Welcome, ' + current.greeting, 'Research Office dashboard', ROLES[current.role]);
    return header + `<section class="container page-section">${messages()}<div class="portal-counts">${counts}</div>
      <div class="portal-section-header"><h2>Received applications</h2>
      ${current.permissions.manageAccess ? '<a class="btn btn-light btn-small" href="#manage-access">Manage staff access</a>' : ''}</div>
      <div class="directory-toolbar"><div class="field"><label for="office-search">Search applications</label>
      <input id="office-search" type="search" placeholder="Title, applicant or reference"></div>
      <div class="field"><label for="office-status">Status</label><select id="office-status">
      <option value="">All statuses</option><option>Submitted</option><option>Under review</option><option>Approved</option></select></div></div>
      <div id="office-rows">${officeRows(rows)}</div></section>`;
  }

  function officeRows(rows) {
    if (!rows.length) return '<div class="empty-state"><p>No applications match this view.</p></div>';
    return `<div class="table-wrap"><table class="portal-table"><thead><tr><th>Application</th><th>Applicant</th>
      <th>Requested consultants</th><th>Assigned consultant</th><th>Status</th></tr></thead><tbody>
      ${rows.map(row => `<tr><td><a href="#portal-application/${row.id}" class="text-link">${esc(row.form.fields.title)}</a>
      <small>${esc(row.reference)} · ${esc(date(row.submittedAt))}</small></td>
      <td>${esc(row.form.fields.name)}<small>${esc(row.form.fields.institution)}</small></td>
      <td>${esc(personList(row))}</td><td>${esc(consultantName(row.assigned) || 'Awaiting assignment')}</td><td>${flag(row.status)}
      ${row.documents?.ethics?.screening?.needsReview ? '<small><span class="badge amber">Ethics letter flagged for review</span></small>' : ''}</td></tr>`).join('')}
      </tbody></table></div>`;
  }

  function consultant(rows) {
    const assigned = consultantTab === 'reviews';
    const visible = rows.filter(row => assigned ? row.access === 'assigned' : row.requested.includes(current.consultantId));
    return introduction('Welcome, ' + current.greeting, 'Consultant dashboard') +
      `<section class="container page-section">${messages()}<nav class="workspace-tabs" aria-label="Consultant workspace">
        <button class="${!assigned ? 'active' : ''}" type="button" data-portal-action="requests" aria-pressed="${!assigned}">Collaboration Requests</button>
        <button class="${assigned ? 'active' : ''}" type="button" data-portal-action="reviews" aria-pressed="${assigned}">Assigned Reviews</button>
      </nav>${visible.length ? visible.map(row => `<article class="application-card"><div class="application-top">
      <h3><a href="#portal-application/${row.id}">${esc(row.form.fields.title)}</a></h3>
      ${flag(assigned ? row.reviewAt ? 'Review recorded' : row.status : row.collaborationStatus)}</div>
      <div class="application-meta">${esc(row.reference)} · ${esc(row.form.fields.institution)}</div>
      <a href="#portal-application/${row.id}" class="text-link">${assigned ? 'Open assigned review' : 'Open request'}</a></article>`).join('') :
      `<div class="empty-state"><p>${assigned ? 'Assigned proposals will appear here.' : 'Collaboration requests addressed to you will appear here.'}</p></div>`}</section>`;
  }

  function detail(id) {
    const row = current.applications.find(application => application.id === id);
    if (!row) return `<section class="container page-section">${backLink}<h1>Application unavailable</h1></section>`;
    const { fields } = row.form;
    const hasFullAccess = row.access !== 'requested';
    const fieldsToShow = [
      ['Applicant', fields.name], ['Email', fields.email], ['Telephone', fields.phone],
      ['Institution', fields.institution], ['Qualifications', fields.qualifications], ['Designation', fields.designation],
      ['Principal investigator', fields.applicantIsPI === 'Yes' ? fields.name : fields.piName],
      ['Principal investigator email', fields.applicantIsPI === 'Yes' ? fields.email : fields.piEmail],
      ['Study purpose', fields.purpose], ['Study design', fields.design], ['Research area', fields.area],
      ['Start date', fields.startDate], ['End date', fields.endDate], ['Study summary', fields.summary],
      ['Objectives', fields.objectives], ['MLCC support requested', fields.resources], ['Additional information', fields.additionalContext],
      ['Funding', fields.funding], ['Sponsors or funders', fields.sponsors], ['Conflicts of interest', fields.conflicts],
      ['Ethics body', fields.ethicsBody], ['Ethics approval reference', fields.ethicsRef], ['Ethics approval date', fields.ethicsDate],
      ['Ethics approval expiry', fields.ethicsExpiry], ['Participant consent applicable', fields.consentApplicable],
      ['Co-investigators', row.form.team?.map(person => [person.name, person.institution, person.role, person.email].filter(Boolean).join(' · ')).join('\n')],
      ['Additional staff', row.form.staff?.map(person => [person.name, person.email, person.role, person.contribution, 'Contacted: ' + person.contacted].join(' · ')).join('\n')],
      ['Requested consultants', row.recommendationRequested ? 'Department recommendation requested' : personList(row)],
      ['Assigned consultant', consultantName(row.assigned)],
    ];
    const information = (hasFullAccess ? fieldsToShow : [['Institution', fields.institution], ['Study summary', fields.summary]])
      .filter(([, value]) => value).map(([label, value]) =>
        `<div class="review-item"><span>${label}</span><p>${esc(value)}</p></div>`).join('');
    const attachments = hasFullAccess ? `<h2>Supporting documents</h2><ul class="portal-document-list">
      ${Object.entries(row.documents || {}).map(([kind, doc]) => `<li><strong>${esc(DOCUMENTS.find(item => item.id === kind)?.name || kind)}</strong>
      <span>${esc(doc.name)}</span><button type="button" class="text-link" data-portal-action="document" data-id="${row.id}" data-kind="${esc(kind)}">Download</button>
      ${kind === 'ethics' ? ethicsScreeningPanel(doc.screening, fields.ethicsBody, { office: row.access === 'office', id: row.id }) : ''}</li>`).join('') ||
      '<li>No documents attached.</li>'}</ul>` : '';
    const identity = `<input type="hidden" name="id" value="${row.id}"><input type="hidden" name="version" value="${row.version}">`;
    const officeActions = current.permissions.decide && row.status !== 'Approved'
      ? `<div class="portal-action-box"><form data-portal-form="assign">${identity}<div class="field"><label for="assigned-consultant">Assign consultant</label>
        <select name="consultant" id="assigned-consultant" required><option value="">Select consultant</option>${consultantOptions(row.assigned)}</select></div>
        ${button('Save assignment', 'btn-small')}</form><form data-portal-form="approve">${identity}${button('Approve application', 'btn-small')}</form></div>` : '';
    const reply = current.role === 'consultant' && row.requested.includes(current.consultantId)
      ? `<form class="portal-action-box" data-portal-form="collaboration-response">${identity}<div class="field">
      <label for="collaboration-response">Collaboration response</label><select id="collaboration-response" name="response" required>
      <option value="">${esc(row.collaborationStatus)}</option><option>Accepted</option><option>Declined</option></select></div>${button('Save response', 'btn-small')}</form>` : '';
    const review = row.access === 'assigned' && row.status === 'Under review'
      ? `<form data-portal-form="record-review" class="portal-action-box">${identity}<div class="field"><label for="consultant-review">Review notes</label>
        <textarea id="consultant-review" name="note" required maxlength="5000">${esc(row.reviewNote || '')}</textarea></div>${button('Save review', 'btn-small')}</form>`
      : row.reviewNote ? `<div class="review-item"><span>Consultant review</span><p>${esc(row.reviewNote)}</p></div>` : '';
    return `<section class="container page-intro">${backLink}<h1>${esc(fields.title || 'Application details')}</h1>
      <p>${esc(row.reference || '')} ${flag(row.status)}</p></section><section class="container page-section">
      ${messages()}<div class="form-card"><div class="review-grid">${information}</div>${attachments}${officeActions}${reply}${review}</div></section>`;
  }

  function accountManagement() {
    if (!current.permissions.manageAccess) return workspace();
    if (staff === undefined) loadStaff();
    return `<section class="container page-intro">${backLink}<h1>Manage staff access</h1>
      <p>Assign portal roles to authorised email addresses and manage their access.</p></section>
      <section class="container page-section">${messages()}<div class="portal-admin-grid">
      <form class="form-card" data-portal-form="new-staff"><h2>Add staff access</h2>
      ${input('email', 'Authorised work email', '', 'email')}${input('name', 'Full name')}
      ${input('greeting', 'Name used in dashboard greeting')}${roleField('', true)}
      <div class="field" id="manage-consultant-field" hidden><label for="staff-consultant">Consultant profile</label>
      <select name="consultant_id" id="staff-consultant"><option value="">Select a profile</option>${consultantOptions()}</select></div>
      ${button('Add or update access')}</form>
      <div class="form-card"><h2>Staff accounts</h2>
        ${staff === null ? '<p>Loading accounts…</p>' : (staff || []).map((profile, index) =>
          `<div class="portal-staff-row"><div><strong>${esc(profile.name)}</strong><span>${esc(profile.email)}</span>
          <span>${esc(ROLES[profile.role])} · ${profile.active ? 'Active' : 'Deactivated'}</span></div>
          ${profile.email !== current.email ? `<button type="button" class="text-link" data-portal-action="toggle-staff" data-index="${index}">
          ${profile.active ? 'Deactivate' : 'Reactivate'}</button>` : ''}</div>`).join('')}
      </div></div></section>`;
  }

  async function loadStaff() {
    staff = null;
    try {
      staff = (await call('list-staff')).staff;
    } catch (failure) {
      staff = [];
      error = failure.message;
    }
    redraw();
  }

  function screen(route, intent = '') {
    const key = route.split('?')[0];
    if (intent) {
      requestedRole = 'applicant';
      returnTo = intent;
    }
    if (authPages.has(key)) return authScreen(route);
    if (!ready || !current) return authScreen('sign-in');
    if (key === 'manage-access') return accountManagement();
    if (key.startsWith('portal-application/')) return detail(key.slice('portal-application/'.length));
    return workspace();
  }

  function syncApplication(application) {
    if (!current) return;
    const index = current.applications.findIndex(item => item.id === application.id);
    if (index === -1) current.applications.unshift(application);
    else current.applications[index] = application;
  }

  async function startDraft() {
    const { application } = await call('start-draft');
    syncApplication(application);
    setDraft({ ...application.form, id: application.id, documents: application.documents, version: application.version,
      updatedAt: application.updatedAt });
  }

  async function handleForm(event) {
    const form = event.target.closest('[data-portal-form]');
    if (!form) return;
    event.preventDefault();
    const data = Object.fromEntries(new FormData(form));
    const action = form.dataset.portalForm;
    const submit = form.querySelector('button[type="submit"]');
    if (submit?.disabled) return;
    if (action === 'approve' && !confirm('Approve this application?')) return;
    if (submit) submit.disabled = true;
    error = '';
    success = '';
    try {
      let response;
      if (data.role) {
        requestedRole = data.role;
        sessionStorage.setItem('mlcc-selected-role', data.role);
      }
      if (data.version) data.version = Number(data.version);
      if (action === 'password' && data.password !== data.confirmPassword) throw new Error('The passwords do not match.');
      if (action === 'new-staff') {
        response = await call('change-access', { account: { ...data, active: true } });
        staff = undefined;
        success = 'Staff access saved.';
      } else {
        delete data.confirmPassword;
        response = await call(action, data);
      }
      if (response.signedIn) {
        clearDraft();
        await refresh();
        go(current?.role === 'applicant' && returnTo ? returnTo : '#portal');
      } else if (response.verified) {
        go('#set-password');
      } else if (response.passwordSet) {
        success = 'Your password is set. Sign in with your email and new password.';
        go('#sign-in');
      } else if (response.application) {
        syncApplication(response.application);
        success = 'Your changes were saved.';
        redraw();
      } else if (response.message || response.accessChanged) {
        success = response.message || success;
        redraw();
      }
    } catch (failure) {
      error = failure.message;
      const alert = form.closest('.form-card')?.querySelector('[data-portal-error]');
      if (alert) alert.textContent = error;
      else {
        const block = document.createElement('p');
        block.dataset.portalError = '';
        block.className = 'notice error';
        block.setAttribute('role', 'alert');
        block.textContent = error;
        form.before(block);
      }
    } finally {
      if (submit?.isConnected) submit.disabled = false;
    }
  }

  async function handleClick(event) {
    const target = event.target.closest('[data-portal-action]');
    if (!target) return;
    const action = target.dataset.portalAction;
    error = '';
    success = '';
    try {
      if (action === 'sign-out') {
        await flushDraft();
        await call('sign-out');
        current = null;
        staff = undefined;
        returnTo = '';
        clearDraft();
        go('#sign-in');
      } else if (action === 'refresh') {
        await refresh();
        redraw();
      } else if (action === 'google') {
        location.assign((await call('google')).url);
      } else if (action === 'requests' || action === 'reviews') {
        consultantTab = action;
        redraw();
      } else if (action === 'screen-ethics') {
        if (target.disabled) return;
        target.disabled = true;
        target.textContent = 'Reading the letter…';
        try {
          const { screening } = await call('screen-ethics', { id: target.dataset.id });
          setEthicsScreening(target.dataset.id, screening);
        } finally {
          redraw();
        }
      } else if (action === 'document') {
        const { url } = await call('document', { id: target.dataset.id, kind: target.dataset.kind });
        const download = document.createElement('a');
        download.href = url;
        download.rel = 'noreferrer';
        download.click();
      } else if (action === 'toggle-staff') {
        const profile = staff?.[Number(target.dataset.index)];
        if (!profile || !confirm((profile.active ? 'Deactivate' : 'Reactivate') + ' this staff role?')) return;
        await call('change-access', { account: { ...profile, active: !profile.active } });
        success = 'Staff access updated.';
        staff = undefined;
        redraw();
      }
    } catch (failure) {
      toast(failure.message);
    }
  }

  document.addEventListener('submit', handleForm);
  document.addEventListener('click', handleClick);
  document.addEventListener('change', event => {
    if (event.target.id === 'portal-role' && event.target.closest('[data-portal-form="new-staff"]')) {
      const field = document.getElementById('manage-consultant-field');
      field.hidden = event.target.value !== 'consultant';
      field.querySelector('select').required = !field.hidden;
    }
  });
  document.addEventListener('input', event => {
    if (!['office-search', 'office-status'].includes(event.target.id)) return;
    const search = document.getElementById('office-search').value.toLowerCase();
    const status = document.getElementById('office-status').value;
    const rows = current.applications.filter(row => (!status || row.status === status) &&
      [row.form.fields.title, row.form.fields.name, row.reference].some(text => text?.toLowerCase().includes(search)));
    document.getElementById('office-rows').innerHTML = officeRows(rows);
  });

  function setEthicsScreening(id, screening) {
    const file = current?.applications.find(application => application.id === id)?.documents?.ethics;
    if (file?.screening?.fileId === screening.fileId) file.screening = screening;
  }

  return {
    start, screen, isAccountRoute, startDraft, call, refresh, syncApplication, setEthicsScreening,
    get account() { return current; },
    get ready() { return ready; },
    get enabled() { return config?.enabled === true; },
    get ethicsScreeningEnabled() { return config?.ethicsScreening === true; },
  };
}
