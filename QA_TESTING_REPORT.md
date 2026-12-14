# QA, Code Review & Testing Report: HMS

Date: 8 December 2026 · Scope: the whole repository (`server/`, `web/`, `docs/`) after Phase 8 (Phase 1 review below, Phase 2 in section 12, Phases 3–8 in section 13)

testing 

---

## 1. Summary

| | |
|---|---|
| **Health score** | **7 / 10** for what is built (Phase 1: platform, roles, clinic setup and branding, plus the earlier appointments, patients and reports). *Update after Phase 8:* every module in the requirement list now has a working first version (section 13); the remaining gaps are listed there. |
| Issues found in this review | **20** |
| Fixed | **11**: 1 Critical, 3 High, 4 Medium, 3 Low |
| Open | **9**: 2 Medium, 5 Low, 1 not testable here (Info), 1 missing feature (Medium) |
| Automated tests | **108 / 108 pass** (`npm test`), plus 65 / 65 API scenario checks, 12 / 12 Phase 1 browser checks and full browser workflows for Phases 2–8 (sections 12–13) |

**Important limitation of this test run.** The test machine has no internet access, so `express`, `mongoose`, MongoDB and Vite could not be installed. The server code ran **unchanged**, but on small in-memory stand-ins for Express and Mongoose; the web app was bundled with esbuild and driven in real Chrome. Every result below comes from actually running it that way, and nothing is marked passed that wasn't run. Before production, run `npm install && npm test` in `server/` once against the real packages; it uses `mongodb-memory-server`, so no database setup is needed (section 11).

## 2. Scope

| | |
|---|---|
| Modules tested | Super Admin panel; sign-in and the two portals; roles and permissions; clinic data isolation; clinic settings and branding; image uploads; public website and online booking; patients; appointments and schedule; payments and printed receipt; reports (currency, module switch); inbox; audit log |
| Test types | Unit tests (business logic), API integration tests (real HTTP server), API scenario script, browser end-to-end tests (Playwright + Chrome), responsive checks at 375 / 768 / 1440 px, print-to-PDF check (A4), static code review (unused imports, hard-coded values, queries and indexes, security patterns) |
| Environment | Linux 6.18 · Node.js 22.23.5 · Google Chrome for Testing 158 (headless, via Playwright) · esbuild 0.25 · React 19 · zod 3.25 · Express/Mongoose: in-memory stand-ins (see the limitation above) |
| Not run here | `npm audit` and real rate-limit counters (no network and no real express-rate-limit; the code was reviewed instead), a real MongoDB server, Safari/Firefox, a physical printer |

## 3. Module status

| Module | Status | Tests run | Passed | Failed | Notes |
|---|---|---|---|---|---|
| Auth and the two portals (Super Admin / clinic) | **Pass** | 14 | 14 | 0 | Separate logins, cookies and layouts; temporary password enforced; reset ends sessions |
| Super Admin panel | **Pass** | 13 | 13 | 0 | Create, edit, suspend/activate, delete (records kept); clinic admins; modules; platform log |
| Roles and permissions | **Pass** | 11 | 11 | 0 | 7 clinic roles; view/create/edit/delete per module; per-clinic changes |
| Clinic data isolation | **Pass** | 15 | 15 | 0 | Lists, IDs in URLs (403), IDs in bodies, public website, forged token |
| Clinic settings and branding | **Pass** | 10 | 10 | 0 | Colours reach the dashboard and website; validation on colours, links and uploads |
| Image uploads | **Pass** | 5 | 5 | 0 | Type checked from the file bytes, size limits, SVG refused, `nosniff` |
| Public website and online booking | **Pass** | 7 | 7 | 0 | Booking → Requests → approve; honeypot; cross-clinic booking refused |
| Patients | **Pass** | 11 | 11 | 0 | MR numbers, CNIC, guardian, alerts, private photo and documents, soft delete, history tabs (Phase 2) |
| Appointments, schedule and OPD | **Pass** | 15 | 15 | 0 | Tokens, walk-ins, check-in on the day only, queue per doctor, waiting-room screen, doctor leave. Reminders: `npm run reminders` (Phase 7) |
| Consultation / EMR | **Pass** | 8 | 8 | 0 | Who-may-write rules, vitals/BMI, ICD-10, Urdu prescription, sign and lock, print/WhatsApp, module switch |
| Billing (payments on appointments) | **Partial** | 6 | 6 | 0 | Record/waive/void, negative or unknown amounts refused, receipt prints on one A4 page. No invoices, discounts, tax, refunds or cash closing yet |
| Reports | **Partial** | 3 | 3 | 0 | Overview and monthly report; clinic currency; blocked when the module is off. No PDF/Excel export (CSV only) |
| Inbox | **Pass** | 3 | 3 | 0 | |
| Audit log | **Pass** | 4 | 4 | 0 | Blocked attempts are logged; separate platform log |
| UI: responsive, errors, console | **Pass** | 4 | 4 | 0 | 0 overflowing pages at 375/768/1440; no console errors |
| Lab, Radiology, Pharmacy, Inventory, IPD, OT/Emergency, Accounts/HR, Notifications, Patient portal | **Missing** | 0 | 0 | 0 | Not built yet (phases 2–8). Schema is in `docs/schema.md` |

Some checks cover several modules; the per-module counts above add up to more than the number of distinct test cases.

## 4. Issues found

| ID | Module | Issue | Severity | Steps to reproduce | Expected | Actual (before fix) | Status | File(s) |
|---|---|---|---|---|---|---|---|---|
| QA-01 | Super Admin | Deleting a clinic permanently destroyed all its patient and appointment records | **Critical** | Super Admin → clinic → Delete → type address | Medical records are never permanently lost | Every record for the clinic was hard-deleted | **Fixed**: the clinic is closed and hidden, its accounts are disabled and its address freed; records are kept. `npm run purge-clinic` removes them after the retention period | `routes/platform.js`, `models/clinic.js`, `purge-clinic.js`, `middleware/index.js`, `routes/public.js` |
| QA-02 | Auth | A temporary password was not enforced on the server; the user could keep using it | **High** | Create a clinic → sign in with the temporary password → call any API | Only "change password" is allowed until it's changed | The full API worked; only a banner was shown | **Fixed**: 403 `password_change` on the server; the web app opens only My account | `middleware/index.js`, `App.jsx`, `Layout.jsx` |
| QA-03 | Auth | A password change or admin reset did not end existing sessions | **High** | Sign in on two devices → admin resets the password | The old session ends | The old session kept working until its token expired (10 h) | **Fixed**: `passwordChangedAt` on the user; older tokens are refused; the person's own session is reissued | `models/index.js`, `middleware/index.js`, `routes/auth.js`, `routes/staff.js`, `routes/platform.js` |
| QA-20 | Setup | The server stopped at start-up when `.env` was copied from `.env.example`: blank lines such as `ALLOW_CLINIC_OVERRIDE=` or `SUPER_ADMIN_PASSWORD=` failed validation. In development the web app then showed "Request failed (500)" | **High** | `cp .env.example .env` → set `JWT_SECRET` only → `npm run dev` | The API starts | "Invalid environment configuration"; the Vite proxy gets ECONNREFUSED | **Fixed**: blank values count as "not set"; regression test `config.test.js`; the Vite proxy now answers "The API server isn't running…"; a clear MongoDB connection message; README troubleshooting | `config.js`, `index.js`, `web/vite.config.js`, `test/config.test.js`, `README.md` |
| QA-04 | Appointments | Booking failed with "That time was just taken" when the BK counter was behind existing references (for example after an import) | Medium | Data with BK-1001 but counter at 0 → book | Booking succeeds with the next free reference | 409 with a misleading message; every duplicate-key error showed the same text | **Fixed**: `createWithRef` skips used references; duplicate errors name the real cause | `services/activity.js`, `routes/appointments.js`, `routes/public.js`, `middleware/index.js` |
| QA-05 | Billing / printing | The receipt printed inside the side-panel area with a toast on top; not laid out for A4 | Medium | Appointment → Print receipt → print preview | Full-width A4 receipt | Narrow, shifted receipt and a dark toast box | **Fixed**: rendered at page level, `@page A4`, toast/scrim hidden. Checked as a 1-page A4 PDF | `features/Panels.jsx`, `styles.css` |
| QA-06 | Tooling | `npm test` exited unless a `.env` existed | Medium | Fresh clone → `npm test` | Tests run | The process exited on config validation | **Fixed**: `test/setup.mjs` provides test-only defaults | `test/setup.mjs`, `package.json` |
| QA-07 | Security / ops | `npm run seed` on production would create sample clinics with published demo passwords | Medium | `NODE_ENV=production npm run seed` | Only the super admin is created | Sample clinics and accounts with known passwords were created | **Fixed**: sample data needs `--sample` on production | `seed.js` |
| QA-08 | Performance | No compound index for the audit log (clinic + newest first) or the inbox | Low | Large audit log → open Audit log | Index-backed query | Sort without a matching index | **Fixed**: `{clinic, at}` and `{clinic, archived, createdAt}` indexes | `models/index.js` |
| QA-09 | Code quality | 5 unused imports | Low | Static scan | No unused imports | `conflict`, `ymd` ×3, `config` unused | **Fixed** | `routes/platform.js`, `appointments.js`, `dashboard.js`, `patients.js`, `reports.js` |
| QA-10 | UX | Opening a page your role can't see redirected silently | Low | Receptionist types `/dashboard/settings` | A short explanation | Redirect with no message | **Fixed**: "Your role doesn't include that page." | `App.jsx` |
| QA-11 | Performance | The cross-clinic ID guard can do up to 8 lookups per request that has an ID | Low | Any `/:id` request | One lookup | Up to 8 indexed `_id` lookups (run in parallel) | **Open**: acceptable now; give each router its own model | `middleware/index.js` |
| QA-12 | Performance | Doctors, services and inbox lists aren't paginated (the inbox is capped at 200) | Low | A clinic with hundreds of messages | Pagination | First 200 only | **Open** | `routes/messages.js`, `routes/catalog.js` |
| QA-13 | Booking | When a doctor has no service list, the website lets any service be booked with them (for example a BP review with the dermatologist) | Medium | Website → BP review → Dr. Hira Baig | Only her services | Allowed | **Open**: the data model supports it, but the doctor form has no "services offered" picker yet | `pages/Doctors.jsx`, `seed.js` |
| QA-14 | Security | Public booking and contact forms rely on rate limits and a honeypot only | Medium | Scripted requests below the rate limit | Bot protection | Accepted | **Open**: add CAPTCHA or WhatsApp/SMS OTP (Phase 7 notifications) | `routes/public.js` |
| QA-15 | Security | Uploaded images, including the signature, are public to anyone who has the URL | Low | Open `/api/assets/<id>` | The signature is private | Public | **Open**: logos and banners are public by design; give the signature a signed URL | `routes/assets.js` |
| QA-16 | Security | Rate limits and `npm audit` could not be run here | Info | n/a | n/a | n/a | **Open (not testable here)**: limits reviewed in code (clinic login 10/15 min, Super Admin 5/15 min, public 60 reads and 10 writes per 10 min); run `npm audit` after install | `routes/auth.js`, `routes/platform.js`, `routes/public.js` |
| QA-17 | Patients | Patient registration lacks MR number, CNIC, father/husband name, blood group, emergency contact, photo, allergies and conditions | Medium | Add patient | Fields from the spec | Not present | **Open: missing feature (Phase 2)** | `models/index.js`, `pages/Lists.jsx` |
| QA-18 | Validation | Phone validation accepts Pakistani mobile numbers only | Low | Enter a landline or a foreign number for a patient | Configurable per clinic | Refused | **Open**: fine for Pakistan; make it follow the clinic's country | `routes/patients.js`, `routes/public.js` |
| QA-19 | Privacy | Failed sign-in entries store the typed email | Low | Wrong password | Recorded for security | Email stored | **Open (accepted)**: needed for audit; keep the log retention short | `routes/auth.js` |

## 5. Security findings

| # | Area | Risk | Result / fix |
|---|---|---|---|
| S-1 | Clinic Admin opening Super Admin routes | High if open | **Safe.** Every `/api/super-admin/*` route returns 403 `wrong_portal` to clinic sessions; typing the URL in the browser sends the person back to `/dashboard` with a message. The super admin has its own cookie (`hms_platform`). *Tested: SA-01, browser check.* |
| S-2 | Clinic A reading or changing Clinic B data | Critical if open | **Safe.** All clinic queries go through `req.db` (clinic-scoped); another clinic's ID in a URL returns 403 and is written to the audit log; IDs in request bodies are looked up inside the clinic. A unit test fails if a route imports clinic models directly. *Tested: ISO-01…05, 9 record types.* |
| S-3 | Role permissions | High | **Safe.** Every clinic route checks `<module>.<action>`; the menu shows only permitted pages; changes apply on the next request. *Tested: ROLE-01…03.* |
| S-4 | Suspended clinics and disabled users | High | **Safe.** Suspended: "Your account is suspended. Please contact support." (open sessions are cut off too). Disabled or deleted: 401. *Tested: SA-05, SA-07, AUTH-07.* |
| S-5 | Token trust | High | **Safe.** The JWT carries role and clinic id, but both are checked against the database on every request; a forged or stale role is refused. Tokens expire (clinic 10 h, Super Admin 8 h) and are httpOnly, SameSite=Lax and Secure in production. *Tested: ISO-05.* |
| S-6 | Sessions after a password change or reset | High | **Fixed (QA-03).** |
| S-7 | Temporary passwords | High | **Fixed (QA-02).** |
| S-8 | NoSQL injection | High if open | **Safe.** Every body and query is validated by zod (`{"$gt":""}` → 400); regex search input is escaped. *Tested: AUTH-04.* |
| S-9 | XSS | High if open | **Safe.** React escapes text; a `<img onerror>` patient name showed as text and never ran (no dialogs). Social links must be https on the right domain (`javascript:` refused). Server-injected SEO tags are escaped. Images are served with `nosniff` and `CSP default-src 'none'`. *Tested: VAL-03, VAL-08, E2E-03b, branding unit tests.* |
| S-10 | CSRF | Medium | **Safe.** Changes need the `X-HMS-Client` header; CORS allows only configured origins and clinic subdomains. *Tested: AUTH-05.* |
| S-11 | File uploads | High if open | **Safe.** The type is read from the file's bytes; SVG and other types are refused; size is limited per kind. *Tested: VAL-07, unit tests.* |
| S-12 | Password hashing | Medium | **Safe.** bcrypt cost 12; same response and timing for unknown emails (a dummy hash is checked). *Tested: AUTH-02.* |
| S-13 | Secrets | Medium | **Safe.** No secrets in the repository; `.env` is git-ignored; `JWT_SECRET` must be 32+ characters or the server refuses to start; `.env.example` has blanks. Demo passwords exist only in the seed for development (guarded on production, QA-07). |
| S-14 | Sensitive data in responses | High if open | **Safe.** No password hashes or image data in any list or profile response. *Tested: SEC-01.* |
| S-15 | Rate limiting | Medium | Present in code (see QA-16); not executable here. |
| S-16 | Bots on public forms | Medium | **Open (QA-14).** |
| S-17 | Medical record retention | Critical | **Fixed (QA-01).** |

## 6. Test cases executed

**API integration tests**: `server/test/api.test.js`, real HTTP server, 34 tests:

| ID | Description | Expected | Actual | Result |
|---|---|---|---|---|
| AUTH-01 | Clinic admin signs in; /me has role, clinic and permissions, no hash | 200, fields present | As expected | Pass |
| AUTH-02 | Wrong password vs unknown email | Same 401 answer | Same | Pass |
| AUTH-03 | Super admin on clinic login; clinic admin on super admin login | 401 both | 401 both | Pass |
| AUTH-04 | `{"$gt":""}` in login body | 400 | 400 | Pass |
| AUTH-05 | POST without CSRF header | 403 | 403 | Pass |
| AUTH-06 | Account on another clinic's address | 401 | 401 | Pass |
| AUTH-07 | Disabled account signs in | 401 | 401 | Pass |
| AUTH-09 | Admin resets a password → old session | 401 | 401 | Pass |
| AUTH-08 | Sign-out ends the session | 401 after | 401 | Pass |
| SA-01 | Clinic admin calls 3 Super Admin URLs | 403 `wrong_portal` | 403 | Pass |
| SA-02 | Super admin calls 4 clinic URLs | 401 | 401 | Pass |
| SA-03 | Create clinic → temp password → forced change → empty clinic → branding → website shows it | All steps succeed | As expected | Pass |
| SA-04 | Reserved address (`admin`) / duplicate address | 400 / 409 | 400 / 409 | Pass |
| SA-05 | Suspend → login message, open session cut, website 503 → activate | As described | As expected | Pass |
| SA-07 | Delete clinic → records kept, hidden, accounts off, address freed | As described | As expected | Pass |
| SA-06 | Clinic admin cannot change modules; Super Admin turns Reports off/on | 400; 403 then 200 | As expected | Pass |
| ISO-01 | Lists (appointments, patients, staff, inbox) contain only the own clinic | Own clinic only | As expected | Pass |
| ISO-02 | 9 kinds of other-clinic IDs in URLs (GET/POST/PATCH/PUT) | 403, nothing changed | 403, unchanged | Pass |
| ISO-03 | Other clinic's patient/doctor IDs in the booking body | 4xx, nothing created | 400, none | Pass |
| ISO-04 | Clinic B website books Clinic A doctor | 400 | 400 | Pass |
| ISO-05 | Token claiming `clinic_admin` for a receptionist | 401 | 401 | Pass |
| ROLE-01 | Receptionist: appointments yes; settings/reports/audit/staff/erase no | 200 / 403 | As expected | Pass |
| ROLE-02 | Lab technician: no appointments; empty Today | 403, empty | As expected | Pass |
| ROLE-03 | Admin edits receptionist role → immediate effect; staff can't edit roles; admin role can't be reduced; reset | As described | As expected | Pass |
| VAL-01 | Patient: bad phone, empty name, 500-character name, bad email, empty body | 400 with field errors | 400 | Pass |
| VAL-02 | Duplicate patient phone | 409 | 409 | Pass |
| VAL-03 | `<img onerror>` and quotes in a name are stored as plain text | Unchanged text | Unchanged | Pass |
| VAL-04 | Book → double booking → wrong transition → arrive → −5 / unknown method → pay → pay again → cancel completed | 201, 409, 409, 200, 400, 400, paid, 409, 409 | As expected (after fix QA-04) | Pass |
| VAL-05 | Booking in the past / outside hours | 409 | 409 | Pass |
| VAL-06 | `limit=100000`, malformed id, unknown id | 400 / 400 / 404 | As expected | Pass |
| VAL-07 | SVG disguised as PNG; 1 MB+ logo; valid PNG served with `nosniff` | 400 / 400 / 201 | As expected | Pass |
| VAL-08 | Colour `red`; non-Google map link; `javascript:` Facebook link | 400 each | 400 | Pass |
| VAL-09 | Honeypot field filled | 400 | 400 | Pass |
| SEC-01 | No hashes or image data in 6 responses | None found | None | Pass |

**Unit tests**: 24 tests:
- `services.test.js` (10): booking status rules, payment rules, free slots, report figures.
- `tenancy.test.js` (8): the scoped data layer always adds the clinic, strips clinic changes, scopes aggregates, needs a clinic id; routes never import clinic models; address parsing; settings defaults; role permissions and module switches.
- `branding.test.js` (6): image sniffing and limits, colour contrast, WhatsApp and map links, escaped SEO tags, clinic time zones.

**Browser end-to-end** (Playwright + Chrome, demo build), 12 checks:

| ID | Description | Result |
|---|---|---|
| E2E-01a | Super Admin creates a clinic; one-time password shown | Pass |
| E2E-01b | New clinic admin with a temporary password sees only My account | Pass |
| E2E-01c | After changing the password, the full menu opens and the empty state shows | Pass |
| E2E-01d | Clinic admin sets colours, and the dashboard uses them | Pass |
| E2E-01e | The clinic website uses the same colours | Pass |
| E2E-02a | Patient books on the website and gets a BK reference | Pass |
| E2E-02b | Receptionist sees it in Requests | Pass |
| E2E-02c | Approve → arrived → payment recorded | Pass |
| E2E-02d | Receipt prints with clinic header, reference, amount and footer; checked as a 1-page A4 PDF | Pass (after fix QA-05) |
| E2E-03a | Empty patient form shows field errors | Pass |
| E2E-03b | A script in a patient name shows as text and doesn't run | Pass |
| E2E-04 | No horizontal overflow at 375 / 768 / 1440 px: website, both logins, 13 dashboard pages | Pass |
| E2E-05 | No console errors across all runs | Pass |

There were also browser checks of the portal separation:
- an unsigned visit to `/super-admin` goes to its login;
- a clinic admin is refused on the Super Admin login;
- a clinic admin who types a Super Admin URL lands back on `/dashboard` with a message;
- receptionist, doctor and lab technician menus are correct;
- a receptionist who types `/dashboard/settings` is redirected with a message;
- the suspended login shows the right message;
- each role's logout returns to its own login page.

The API scenario script (`api-check.mjs`, 65 checks) covers the same areas plus staff management and the Super Admin account actions. Both pass.

## 7. Changes made in this review

| File | Change |
|---|---|
| `server/src/routes/platform.js` | Delete = close and keep records (QA-01); stats exclude closed clinics; reset ends sessions (QA-03); unused import |
| `server/src/purge-clinic.js` (new), `package.json` | Deliberate, confirmed purge after retention; `test`, `test:api` and `purge-clinic` scripts; `mongodb-memory-server` dev dependency |
| `server/src/models/clinic.js` | `deleted` status, `deletedAt`, `previousSlug` |
| `server/src/models/index.js` | `passwordChangedAt`; compound indexes for the audit log and inbox (QA-08) |
| `server/src/middleware/index.js` | Temporary-password enforcement (QA-02); session ends after a password change (QA-03); closed clinics; clear duplicate-key messages (QA-04) |
| `server/src/routes/auth.js`, `routes/staff.js` | `passwordChangedAt`, session reissued after one's own change |
| `server/src/services/activity.js`, `routes/appointments.js`, `routes/public.js` | `createWithRef` (QA-04) |
| `server/src/routes/public.js` | Closed clinic → 404 |
| `server/src/seed.js` | No sample data on production without `--sample` (QA-07) |
| `server/src/routes/{appointments,dashboard,patients,reports}.js` | Unused imports removed (QA-09) |
| `server/test/api.test.js` (new), `test/setup.mjs` (new) | 34 integration tests; tests run without `.env` (QA-06) |
| `web/src/features/Panels.jsx`, `styles.css` | A4 receipt printed at page level (QA-05) |
| `web/src/App.jsx`, `components/Layout.jsx` | Temporary-password mode; message when a role can't open a page (QA-10) |

## 8. Automated test results

```
cd server
npm install          # once (includes mongodb-memory-server, which downloads MongoDB on first run)
npm test             # all tests: 75 tests, 75 pass, 0 fail (in this environment)
npm run test:api     # only the API integration tests (46)
```

To use your own throwaway database instead of the in-memory one, run `TEST_MONGODB_URI=mongodb://127.0.0.1:27017/hms-test npm run test:api`. Everything in that database is deleted.

## 9. Missing features (compared with the requirements)

| Requirement | State |
|---|---|
| 1. Staff roles with view/create/edit/delete per module | **Built** (7 roles, per-clinic matrix) |
| 2. Patient management: MR number, CNIC, guardian, blood group, emergency contact, photo, allergies, history, patient card with QR | **Built** (Phase 2) |
| 3. Appointments & OPD: token/queue and waiting-room screen, check-in/in-consultation statuses, doctor leaves, reminders | **Built** except automatic reminders (Phase 7) |
| 4. Doctor consultation (EMR), ICD-10, e-prescription (English + Urdu), templates | **Built** (Phase 2). Lab/radiology orders are free text until Phase 3 |
| 5. Laboratory with parameters, ranges, workflow and PDF report with QR | **Missing** (Phase 3) |
| 6. Radiology | **Missing** (Phase 8) |
| 7. Pharmacy & inventory | **Missing** (Phase 5) |
| 8. IPD / admissions, beds, discharge | **Missing** (Phase 6) |
| 9. OT & emergency | **Missing** (Phase 8) |
| 10. Billing: combined bills, discounts, tax, advances, refunds, panels, cash closing | **Partial**: payment per appointment, receipt |
| 11. Accounts & HR | **Missing** (Phase 8) |
| 12. Reports & analytics: PDF/Excel export, lab/pharmacy/stock reports | **Partial**: overview and monthly report, CSV |
| 13. Notifications (WhatsApp/SMS, in-app) | **Missing** (Phase 7) |
| 14. Patient portal (OTP) | **Missing** (Phase 7) |
| 15. Audit log; backups; soft delete; PKR/Asia/Karachi; Urdu; responsive; pagination | Audit log ✔ (create/edit/delete; "printed" isn't logged yet) · backups: documented, not automated · soft delete: clinics ✔, patients are erased by anonymising ✔, general soft delete pending · regional ✔ · Urdu ✗ · responsive ✔ · pagination: most lists ✔ (QA-12) |
| Super Admin turns modules on/off per clinic | **Built** |
| Branding on all screens and printed documents | **Built** for dashboard, website and receipt |

## 10. Recommendations (priority order)

1. **Run the suite on the real packages** (`npm install && npm test`) and `npm audit`, then fix anything that differs from the stand-in run.
2. **Phase 3:** laboratory (orders from the consultation, results, PDF report with QR).
3. **Bot protection** on the public booking and contact forms (CAPTCHA or WhatsApp OTP) (QA-14).
4. **"Services offered" picker on the doctor form** (QA-13).
5. **Automated daily backups** (mongodump to off-site storage) with a restore test.
6. **Log prints and exports** in the audit log (requirement 15).
7. **Signed URLs for signature images** (QA-15); pagination for inbox and catalogue lists (QA-12); per-router ID guard (QA-11).
8. **Country-aware phone validation** (QA-18) and Urdu translations.

## 11. Production readiness

**Not ready for real clinics yet.** Clinical modules are missing (section 9), and the server hasn't yet been run on the real Express, Mongoose and MongoDB packages. Before the first clinic:

- [ ] `npm install && npm test` passes on the real packages; `npm audit` shows no high or critical issues
- [ ] MongoDB replica set (Atlas or self-hosted) with daily backups and a tested restore
- [ ] `NODE_ENV=production`, a long random `JWT_SECRET`, `PLATFORM_DOMAIN` set, `ALLOW_CLINIC_OVERRIDE` left off
- [ ] HTTPS everywhere (wildcard DNS + Caddy on-demand TLS, see README); `trust proxy` matches your proxy
- [ ] `npm run seed -- --admin` only; change the Super Admin password at first sign-in
- [ ] Bot protection on public forms (QA-14)
- [ ] Error monitoring (e.g. Sentry) and uptime checks; log rotation
- [ ] Privacy policy and patient-data handling agreed with each clinic; retention period set before using `purge-clinic`
- [ ] Phase 2 (patients, OPD, prescriptions) for clinics that need clinical records


## 12. Phase 2 review (8 December 2026)

**Built:** full patient registration and record, OPD queue with tokens and walk-ins, waiting-room screen, doctor leave, doctor-login ↔ profile link, consultation (EMR) with vitals, ICD-10, e-prescription in English with Urdu instructions, templates, sign-and-lock, printed prescription and patient card (QR), WhatsApp share.

**Tested (all run here, same stand-in limitation as section 1):**

| ID | Test | Result |
|---|---|---|
| P2-01 | Registration: MR numbers in order, CNIC formatted, age → estimated birth date, duplicate CNIC 409, short CNIC/future DOB/age 300 → 400, family members may share a phone | Pass |
| P2-02 | Search by MR (with or without dash), CNIC digits, phone, name; another clinic can't find the patient | Pass |
| P2-03 | Patient photo/documents: not on the public image URL (404), need sign-in (401), other clinic 403, script file refused | Pass |
| P2-04 | Soft delete: receptionist 403; admin removes; record kept in the database | Pass |
| P2-05 | Walk-ins: tokens 1, 2 per doctor; same patient twice → 409 | Pass |
| P2-06 | Doctor sees only own queue even when asking for another doctor; waiting screen shows short names only | Pass |
| P2-07 | Nurse: vitals yes (BMI 24.7), impossible temperature 400, consultation 403; reception and lab can't read clinical notes; another doctor's patient 403 | Pass |
| P2-08 | Draft → patient moves to “with doctor”; past follow-up 400; sign → RX number, visit done; edit after signing 409; Urdu kept; reception's patient history has no clinical notes; other clinic 403 | Pass |
| P2-09 | No check-in before the visit day; no consultation before check-in | Pass |
| P2-10 | Leave: overlap 409, end before start 400, booking on leave 409, walk-in to doctor on leave 409 | Pass |
| P2-11 | ICD-10 search by name and code; medicine search; Urdu frequency words; templates | Pass |
| P2-12 | EMR module switched off by the Super Admin → 403 and permissions removed | Pass |
| Unit | Queue status steps, leave days have no slots, BMI, age, CNIC format; QR codes decoded with OpenCV (short, medium, version 7) | Pass |
| Browser | Receptionist registers (alerts) → adds to queue (token 1) → nurse vitals (BMI 30.4) → doctor “My queue” → consultation: Penicillin allergy warning on Amoxicillin, strength and Urdu filled in → sign (RX number) → A4 prescription PDF → admin: history tabs, patient card PDF, doctor leave, doctor-profile link, waiting screen; mobile 390 px without overflow; no console errors | Pass |

**Open (Phase 2):**

| ID | Severity | Issue |
|---|---|---|
| QA-21 | Medium · **Fixed** | A doctor's Appointments and Schedule pages listed every doctor's bookings. Now a linked doctor login sees only its own (test P2-06). The Requests page (approving new online bookings) still shows all; give doctors `appointments.edit` only if they approve bookings. |
| QA-22 | Low | Signed consultations can't be amended; there is no addendum yet. |
| QA-23 | Low | The bundled ICD-10 list is a starter subset (~125 codes); medicine list is not linked to stock until Phase 5. |
| QA-24 | Low | Urdu text prints in the system's Urdu font; for Nastaliq on every printer, bundle Noto Nastaliq Urdu. |
| QA-25 | Info | The waiting-room screen needs a signed-in staff session on the TV (by design; no public link). |


## 13. Phases 3–8 review (8 December 2026)

**Built:** laboratory, billing, pharmacy and inventory, wards and admissions, department report, sent-message log and reminders, staff alerts, patient portal, radiology, operation theatre, emergency, accounts and HR. Each runs per clinic, can be switched off by the Super Admin (portal, radiology, OT & emergency, accounts start off), and prints on the clinic letterhead.

**Tested (same stand-in limitation as section 1):**

| ID | Test | Result |
|---|---|---|
| P3-01…03 | Lab: catalogue validation and standard menu; order → bill; collect, results with H/L/A flags, verify locks; QR check shows no results; other clinic 403 | Pass |
| P4-01…04 | Billing: discount needs permission and reason; part payment, overpayment refused; refund/void only for accountant/admin; void unlinks orders; deposits; cash drawer expected vs counted | Pass |
| P5-01…05 | Stock: receive (GRN), first-expiry-first, expired batches skipped, never negative, prescription queue, sale → paid bill, return → stock back + refund, issue to a department, adjustment needs a reason | Pass |
| P6-01…03 | Wards: bed can't be taken twice; nurse vitals and doses, only doctors order medicines and write doctor's notes; held dose needs a reason; transfer charges the old bed; discharge makes one bill paid from the deposit; record locked after discharge | Pass |
| P7-01 | Department report adds up billing, lab, pharmacy and wards; range over a year refused; receptionist 403 | Pass |
| P7-02 | Confirming a booking logs a message; resend; lab technician 403; other clinic 403 | Pass |
| P7-03 | Reminders: tomorrow's confirmed visits only; second run sends nothing | Pass |
| P7-04 | Portal: off by default; same answer for unknown numbers; code not stored in the log; wrong code refused; code works once; family on one number shown, others not; cookie refused on another clinic; locked after 5 wrong tries; sign-out | Pass |
| P7-05 | Staff alerts follow the role (pharmacist sees no lab or billing alerts) | Pass |
| P8-01 | Radiology: off until switched on; order → bill; report only after "done"; empty report can't be signed; signed report locked; private images; public check has no findings | Pass |
| P8-02 | Theatre: theatre or surgeon clash 409; back-to-back allowed; start refused until consent, site marking and allergy check; reception can't tick the checklist; locked once started; fee billed on finish | Pass |
| P8-03 | Emergency: order by triage then arrival; unknown patient can't be billed until identified; notes; closed visit locked; lab technician 403 | Pass |
| P8-04 | Accounts: future expense refused; negative salary refused; attendance saved and updated; payroll once, books a Salaries expense, locks attendance; payroll expense can't be removed; P&L = collected − expenses; other clinic 403 | Pass |
| Unit | Lab flags and status; bill totals, discount, refunds; FEFO picking; bed-days; department report; desk fees counted once, deposits counted when taken; theatre clashes and checklist; payroll deductions | Pass |
| Browser | Every new page with seeded data (no console errors); wards workflow (add ward, admit with deposit, vitals, medicine order, dose, discharge, A4 discharge summary); imaging report A4 with QR; portal sign-in with a real seeded number; dental clinic menu hides switched-off modules | Pass |

**Issues found and fixed during these phases:**

| ID | Severity | Issue | Fix |
|---|---|---|---|
| QA-26 | High | Portal sign-in codes were written into the message log, so staff who can read the log could sign in as a patient. | The log stores the message with the code masked (test P7-04). |
| QA-27 | Medium | Profit & loss counted settling a bill from an advance deposit as new money, and missed visit fees paid at the desk without a bill. | Deposits count when taken; desk-paid visit fees count unless a bill covers that visit (unit test). |
| QA-28 | Medium | Attendance used an upsert that the in-browser demo database ignores, so marks were silently lost there. | Update-or-create with a duplicate guard (test P8-04). |
| QA-29 | Low | Sub-record ids printed as "[object Object]" in the demo database. | String ids for every sub-record. |
| QA-30 | Low | Dialogs with tables were too narrow; emergency and theatre rows had no padding. | Wide dialog option; proper row buttons. |

**Open (Phases 3–8):**

| ID | Severity | Issue |
|---|---|---|
| QA-31 | Medium | WhatsApp/SMS needs a gateway: set `NOTIFY_WEBHOOK_URL`. Until then messages are logged as "not sent". There is no automatic retry queue; failed messages are resent from the log. |
| QA-32 | Medium | Not built yet: outside labs and referral-doctor commissions, age/sex-specific lab ranges, purchase orders, doctor revenue shares, DICOM viewer (radiology images are PNG/JPEG/WebP). |
| QA-33 | Low | Profit & loss is cash based (money received minus money spent); accrual accounting and a full ledger are not included. |
| QA-34 | Low | The patient portal is read-only (no online payment or booking from the portal yet; booking stays on the website). |
| QA-35 | Info | As in section 1: run `npm install && npm test` once against the real Express, Mongoose and MongoDB before going live. |
