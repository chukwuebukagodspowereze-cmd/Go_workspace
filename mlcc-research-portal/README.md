# MLCC Research Collaboration Portal

## Google Sheets reporting

The standalone script in [sheets-sync.gs](integrations/sheets-sync.gs) polls the portal every
five minutes and updates submitted applications by portal reference. Applicants can submit
when the sync is unavailable. The workbook receives only the reporting columns in the script.
The report includes the applicant's email. Drafts, telephone numbers, internal notes, document
links and uploaded files stay in the portal.

1. Use a standalone Google Apps Script project owned by an authorised Research Office account
   that has edit access to the approved workbook. Add the code from `integrations/sheets-sync.gs`.
2. Set a random, base64url-encoded token of at least 32 bytes as the sensitive production Vercel
   variable `MLCC_SHEETS_SYNC_TOKEN` and deploy. Use the same value in the script's properties.
3. In the script properties also set `MLCC_SHEETS_WORKBOOK_ID` and `MLCC_SHEETS_TAB_ID` to
   the approved workbook and its Portal Applications tab. Keep the script project private.
4. Run `startPortalApplicationsSync` from the authorised account and review Google's
   permission prompt. Watch the first run complete before leaving the recurring trigger on.

## Sign-in sprint

### Ethics letter screening

The upload stores the original in private Supabase storage and then attempts an issuer check.
The screen identifies LUTH HREC or NHREC Nigeria from letterhead and signer context and shows
the detected issuer and page. A mismatch, ambiguous issuer, unreadable or unsupported document,
or processor failure flags the ethics letter for Research Office review. Submission can proceed
with an attached letter. The Research Office verifies the original document.

1. Apply [the screening migration](database/002_ethics_screening.sql) to Supabase.
2. In the approved Google Cloud project, enable Document AI and create an Enterprise Document OCR
   processor in the approved processing location. Use the [OIDC connection guide](https://vercel.com/docs/oidc/gcp)
   to trust only this Vercel project's production deployments. Grant a dedicated service account
   Document AI API User and grant the authorised Vercel workload permission to impersonate it.
3. Set the Vercel server variables `MLCC_DOCUMENT_AI_PROCESSOR` to the processor resource name,
   `MLCC_DOCUMENT_AI_WIF_AUDIENCE` to the workload identity provider audience, and
   `MLCC_DOCUMENT_AI_SERVICE_ACCOUNT` to the service account email.
4. Start with redacted letters in a pilot. Set `MLCC_ETHICS_SCREENING_ENABLED=true` and deploy
   once MLCC has approved sending ethics letters to the configured processor. With the setting
   off, the portal accepts uploads and flags them for manual review.

PDF, JPEG and PNG uploads can be screened. The OCR request reads up to five pages, with
only the issuer, its evidence, and an identifiable approval reference saved. Run
`node --test core.test.mjs portal.test.mjs ethics-screening.test.mjs` to check the screening rules.

The account build has a shared sign-in page and three role-based workspaces. The Applicant workspace
supports an account-backed draft and submitted application tracking. The Consultant workspace
contains collaboration requests and assigned reviews. The Research Office workspace gives all
five office roles access to received applications and documents. The Director of Research and
Research Coordinator can assign consultants and approve applications. The Portal Manager
manages staff access. One authorised email can have several roles.

### Activate on Vercel

1. Connect a Supabase project to this Vercel project for Auth, Postgres and private Storage.
   Apply [the portal migration](database/001_portal.sql) using the Supabase SQL editor or CLI.
2. Configure the Auth site URL and allowed redirects for the deployed portal. Enable email sign-up
   and confirmation. Connect the approved SMTP sender and turn off link tracking for verification
   messages. The templates should send users to a page that asks for confirmation before consuming
   the token.
   - Confirm sign-up and Magic Link URL: `{{ .SiteURL }}/#verify-email?token_hash={{ .TokenHash }}&type=email`
   - Reset Password URL: `{{ .SiteURL }}/#verify-email?token_hash={{ .TokenHash }}&type=recovery`
3. In Vercel, set `SUPABASE_URL`, `SUPABASE_PUBLISHABLE_KEY`, `SUPABASE_SECRET_KEY`,
   `MLCC_PORTAL_ORIGIN` (the exact portal origin) and a random `MLCC_AUTH_SECRET` of at least
   32 bytes. Keep the service key and signing secret server-side. Configure the initial staff
   as a sensitive `MLCC_STAFF_ROSTER` JSON array with `email`, `role`, `name`,
   `greeting`, and `consultant_id` for a consultant. The role keys are defined in
   [portal-roles.mjs](portal-roles.mjs). Bootstrap inserts missing memberships and preserves later
   access changes. Keep approved work email addresses and credentials out of Git.
4. To enable Applicant sign-in with Google, configure the Google provider in Supabase and set
   `MLCC_GOOGLE_SIGN_IN=true`. Google connects to the Applicant workspace.
5. Use `MLCC_ACCOUNTS_ENABLED=true` once the migration, email templates and credentials are ready.
   Verify delivery to an approved pilot address and test password setup, role selection, draft
   resume and an attachment upload with fictitious study data before accepting applications.

Run the local checks with `node --test core.test.mjs portal.test.mjs`. The API tests use a
test provider to exercise the permission boundaries without sending email or creating user accounts
in a hosted service. `node build.mjs` copies public assets to `dist`. The `api/portal.mjs` handler
and the database migration are outside the static directory. `node server.mjs` runs the app locally.

The account build fails closed while the provider is unconfigured. The browser-only sample workflow
is available via `/?demo=1#apply`.

## Review preview

Version 0.2, interactive review preview for the Research Department of MedServe–LUTH Cancer Centre.

## Review scope

This first release demonstrates the complete applicant and staff review experience. It is **not a production research submission service**. Use fictitious details and sample attachments only.

- Responsive public landing page, collaborator directory and application guidance.
- Ten consultant profiles with downloaded official MLCC photographs, documented qualifications, short biographies, sliding cards and hover/focus portfolios. See PROFILE_SOURCES.md.
- Six-step form, conditional fields, draft saving, repeatable investigators and additional MLCC staff.
- Proposed oncologist selection or a recommendation request; contact status for every selected collaborator. Additional staff do not replace the oncologist requirement.
- Separate applicant and PI details, funding and conflict disclosures.
- All six original supporting-document categories. Participant consent is required conditionally.
- File extension and size checks, local IndexedDB attachments, local sample completion, summaries and printable records.
- Demo review dashboard, status filters, applicant-facing feedback, internal notes, review history and revision drafts.
- No external runtime JavaScript, fonts or image requests; official logo and portraits are hosted with the app. No build-time dependencies or network APIs.

## Data boundaries

All entered data is stored in this browser profile. Drafts, sample records and review history use localStorage; attachments use IndexedDB. There is no authentication or account isolation. Clearing browser data removes the preview records. No email is sent, no AI service is called, no data is submitted to MLCC, and no institutional approvals are issued. The staff dashboard is explicitly a demo and must never be connected to real records without server-side access control.

Stored files can be downloaded for review. Format and size checks do not establish authenticity, validate certificate completion, verify ethics approval, or scan for malware. Review decisions in the demo are not authoritative. Proposed collaborators have not automatically agreed to participate.

## Local run and checks

Requires Node.js 22 or newer. No package installation is necessary.

```sh
node --test core.test.mjs
node --check app.js
node server.mjs
```

Open http://127.0.0.1:3000. The static server binds to loopback only.

## GitHub and Vercel

Source folder: `Go_workspace/mlcc-research-portal` in the user's GitHub account. This folder is independently deployable.

Vercel settings:

- Root directory: `mlcc-research-portal`
- Framework: Other / static
- Build command: none
- Install command: none
- Output directory: `.`

The preview uses dependency-free HTML, CSS and native ES modules to make design and workflow review independent of backend credentials. A Next.js server application can preserve the design and business rules when production integrations are implemented.

## Before accepting real applications

1. Confirm approved branding, collaborator names and biographies, document rules, institutional decision authority and retention policy.
2. Add Google OAuth and an email alternative, authenticated sessions, server-enforced role and per-application permissions, and institutional staff account management.
3. Move records to a managed PostgreSQL database with migrations, backups and application-level audit history.
4. Replace browser-only files with private object storage, short-lived authorised access links, file signature validation, upload quarantine and malware scanning. Do not store file bodies in GitHub, application logs or public buckets.
5. Connect transactional email with delivery/error tracking. Preserve separate internal notes and applicant-facing correspondence.
6. Implement asynchronous Document AI screening and deterministic field comparisons. Retain original files, extracted evidence, model/rule version, confidence and human overrides with reasons. A failed AI service should queue a retry, not lose the submission.
7. Validate against representative CITI and equivalent certificates, LUTH HREC/NHREC approvals, wrong documents, mismatched names, amendments, expired approvals and poor scans. Screening is not authenticity verification.
8. Confirm approved processing regions, data handling agreements and institutional privacy requirements before sending documents to any third party.
9. Test cross-account isolation, reviewer access, status transitions, duplicate submission protection, recovery, concurrent review, notification retries and accessibility before a controlled pilot.
10. Separate draft completion, document screening, collaborator confirmation, institutional approval and research/data access authorisation in the production workflow.

## Sources for the starting requirements

- Original form: https://docs.google.com/forms/d/e/1FAIpQLSf-raUxtiktNISh5EnQ-rg-DYyqtvio-dFeYjPSGV8B91T6WA/viewform
- Centre: https://medserve.ng/medserve-luth-cancer-centre-mlcc/
- Clinical directory: https://nlcc.ng/our-team/
- Document AI: https://docs.cloud.google.com/document-ai/docs/custom-classifier
- Vercel GitHub integration: https://vercel.com/docs/git/vercel-for-github

Contact displayed in the original form: research@medserve.ng.

## Implementation notes

`core.mjs` contains reusable validation and directory data. `app.js` contains rendering, local storage and event handling. `styles.css` contains responsive design and print rules. `vercel.json` sets a restrictive same-origin content security policy and baseline response headers. `core.test.mjs` covers the important conditional rules. The header and footer use the original official logo downloaded from the centre website. Hover portfolios support keyboard focus, Escape dismissal and full-profile access by tap. Carousels support swipe and arrow controls.

