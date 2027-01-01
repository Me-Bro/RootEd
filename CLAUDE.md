# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Dev servers (run separately)
pnpm dev:api          # Express API on :3001 (node --watch)
pnpm dev:rooted       # RootEd school frontend (apps/rooted), Vite on :5173
pnpm dev:catalyst     # RR Cloud Career Catalyst portal (apps/catalyst) on :5174

# "prod mode" — full stack via Docker, self-managed TLS (built images, nginx
# terminates TLS itself using certs in nginx/certs/). Use when Claude is asked
# for "prod mode" WITHOUT "tunnel" — do not use this on a box that's actually
# served through the Cloudflare Tunnel (see "tunnel mode" below), since its
# HTTP->HTTPS redirect loops forever behind a tunnel that only ever connects
# on port 80.
docker compose up -d

# "tunnel mode" — prod stack behind the Cloudflare Tunnel (this is how the
# live ruralrootcloud.com deployment actually runs). Plain-HTTP nginx (TLS
# terminates at the Cloudflare edge), APP_DOMAIN/VITE_APP_DOMAIN overridden to
# ruralrootcloud.com. Use whenever the user says "tunnel mode" or mentions
# Cloudflare/the tunnel — see docker-compose.tunnel.yml's header comment for
# the tunnel UUID and DNS-onboarding gotcha.
docker compose -f docker-compose.yml -f docker-compose.tunnel.yml up -d --build

# "tunnel mode — staging" — the same tunnel-mode stack, run from a SEPARATE
# checkout (a sibling clone of this repo, e.g. RootEd_uat next to RootEd_prod)
# so it doesn't collide with the prod containers above. Reachable at
# rooted-uat.ruralrootcloud.com instead of rooted.ruralrootcloud.com; shares
# prod's Mongo instance (separate rooted_uat database/credentials) but runs
# its own Redis/Minio. Never run this from the SAME checkout as prod mode —
# see agent-home/prod-staging-mongo-migration.md for the full setup, the
# COMPOSE_PROJECT_NAME pin this depends on, and cloudflared ingress gotchas.
docker compose -f docker-compose.yml -f docker-compose.tunnel.uat.yml up -d --build

# "dev mode" — full stack with hot reload (API node --watch + Vite HMR, plain-HTTP nginx)
docker compose -f docker-compose.dev.yml up

# "local mode" — fully local, no nginx/TLS at all (API :3001, rooted :5173 direct)
docker compose -f docker-compose.local.yml up --build

# Build all
pnpm build

# Lint all packages
pnpm lint

# Format
prettier --write .

# Run API unit/integration tests (Jest, ESM mode)
pnpm --filter api test

# Run a single API test file
pnpm --filter api test -- --testPathPattern=tenant-isolation

# K6 load test
k6 run tests/k6/api-load.js

# E2E test stack (run in order)
docker compose -f docker-compose.yml -f docker-compose.test.yml up -d   # infra only (Mongo/Redis/Minio; rooted+nginx disabled)
node --env-file=apps/api/.env.test apps/api/src/index.js                 # API on :3001 with test DB
pnpm --filter rooted exec vite --mode test                               # rooted on :5173 with /__api proxy (Playwright's webServer also does this automatically)
pnpm --filter rooted test:e2e                                            # Run Playwright E2E (project: e2e, depends on auth setup project)
pnpm --filter rooted test:e2e:headed                                     # Same, headed browser
pnpm --filter rooted test:axe                                            # Accessibility spec only
pnpm --filter rooted test:e2e:report                                     # Open last HTML report
pnpm --filter rooted exec playwright test --project=studycenter          # Study-center specs: a SECOND Vite instance on :5175 pinned to the `studycenter` tenant (see "Study center")
pnpm --filter rooted exec playwright test --project=coaching       # Coaching/tuition specs: `coaching`, `tuition`, `coachingnew` projects, each on its own pinned Vite instance (:5176, :5177, :5178; see "Coaching and tuition centers")
pnpm --filter catalyst test:e2e                                          # Catalyst Playwright E2E (re-seeds the DB itself; see agent-home/portal-dev-and-deploy.md)

# E2E gotchas: the stack needs :3001 (API) and :5173 free, and tests/fixtures/data.js hardcodes the API at
# :3001. The seed's default id-file path points at the stale apps/web, so set
# SEED_OUTPUT_PATH=apps/rooted/tests/seed/.test-ids.json (the pnpm seed scripts do not).
# Seed the E2E test DB (rooted_test) — outputs seeded IDs as JSON for Playwright fixtures
pnpm --filter api seed:test          # seed (no wipe)
pnpm --filter api seed:test:clean    # drop all collections, then seed
# Or from the rooted package, via the running docker stack's api container:
pnpm --filter rooted test:seed:docker

# Dump/restore a DB snapshot for faster E2E iteration
pnpm --filter rooted test:snapshot:dump
pnpm --filter rooted test:snapshot:restore

# Run pending data migrations (apps/api/src/migrations/*.js, tracked in MigrationLog).
# These also run automatically at API boot, before the workers start.
pnpm --filter api migrate:run

# Reconcile every collection's indexes with its schema (Mongo will not redefine
# an index in place, so a changed sparse/unique/partial option needs this).
# --dry-run reports drift and exits 1, usable as a pre-deploy gate.
# Run inside the api container so it uses the container's MONGODB_URI.
docker exec -w /app/apps/api rooted-api-1 node src/scripts/migrate-sync-indexes.js --dry-run
docker exec -w /app/apps/api rooted-api-1 node src/scripts/migrate-sync-indexes.js
docker exec -w /app/apps/api rooted-api-1 node src/scripts/migrate-sync-indexes.js --model=Tenant

# Bootstrap a super_admin user against whatever MONGODB_URI is active
node apps/api/src/scripts/seed-super-admin.js --email=admin@rooted.app --password=SecurePass123

# Seed a full-scale realistic school (1000 students, 74 staff, real Indian names)
# into the dev DB. Run INSIDE the api container: the Mongo replica set advertises
# itself as `mongo:27017`, so a host-side connection dies after the handshake.
docker exec -w /app/apps/api rooted-api-1 node src/scripts/seed-bulk-data.js --reset
docker exec -w /app/apps/api rooted-api-1 node src/scripts/seed-bulk-data.js --students=250 --attendance-days=10 --reset
```

`seed-bulk-data.js` flags: `--students=N` (default 1000), `--tenant=<subdomain>`,
`--attendance-days=N` (default 20), `--today=YYYY-MM-DD`, `--reset` (purge the
tenant's data first, keeping the tenant, roles and the canonical login users).
Without `--reset` every write is an upsert keyed on the model's unique index, so
re-runs are idempotent. It seeds Grade 1-10 x sections A-D (40 sections), 8
subjects per class, a conflict-free 1600-slot timetable, ~20k attendance records,
4 assessment rounds of grades (~31k), fees/payroll/leave/expense/inventory. All
seeded users share password `TestPass123!`.

## Architecture

**Monorepo** (pnpm workspaces):
- `apps/api` — Express.js backend (ES Modules, Node 22)
- `apps/rooted` — React 19 SPA for schools (Vite, no TypeScript). Renamed from `apps/web`; the compose service, pnpm package and GHCR image are all `rooted` now
- `apps/catalyst` — **RR Cloud Career Catalyst** (renamed from `apps/portal`; the compose service, pnpm package and GHCR image are `catalyst`, while API env vars like `PORTAL_API_HOST`/`PORTAL_SUBDOMAIN` keep their names): a second, separate React SPA for the `training` module (college training/placement tracking). Same API and database as `apps/rooted`, own build/nginx/hostname. It never uses a tenant subdomain: its server presents the deployment's existing portal host (`PORTAL_API_HOST`) to the API, so the college comes from the sign-in token. See `agent-home/portal-dev-and-deploy.md` before touching it. `/` is its public landing page (English and Hindi; the Hindi copy has not had a native-speaker review); the "request a proposal" form posts to the public `POST /enquiries`, stored as a platform-level `CollegeEnquiry` (no tenant, like `Feedback`) that `super_admin` reviews at `/enquiries` (`GET`/`PATCH /admin/enquiries`).
- `packages/shared` — Zod validation schemas shared by the apps

**Multi-tenant model:** Shared MongoDB database, tenant-scoped via `tenantId` field. `apps/api/src/models/plugins/tenantScope.js` is a Mongoose plugin (applied to every tenant-owned model; the platform-level models `Tenant`, `User`, `AuditLog`, `FeatureFlag`, `Feedback`, `CollegeEnquiry`, `RequestLog` and `MigrationLog` deliberately skip it) that throws on any find/update/save missing `tenantId` in its filter — this is the tenant-isolation guarantee, not an app-level convention. Callers that must cross tenants (e.g. super-admin routes) pass `{ _bypassTenantScope: true }` in query options. Compound indexes follow `{tenantId:1, ...}` pattern.

**Org types** (`ORG_TYPE_CONFIG` in `packages/shared/src/constants/index.js`, which `ORG_TYPES` and every dropdown/enum derive from): `school`, `college`, `coaching_tuition_center` (the former separate `tuition_center` and `coaching_center`, merged by migration `0012`), `study_center`. Request schemas take `orgTypeInputSchema`, which still accepts the two retired keys and maps them to `coaching_tuition_center` (`LEGACY_ORG_TYPE_ALIASES`); nothing stores them. The alias is meant to be removed once no older client sends them. `coaching_tuition_center` has two **profiles** (`settings.centre.profile`: `coaching` default, `tuition`; never changes the org type) and `PROFILE_FEATURES` in `packages/shared/src/constants/index.js` says which feature keys each switches on (`hasFeature(tenant, key)`, server `requireFeature`). See "Coaching and tuition centers".

**Prod + staging split:** The live deployment runs as two independent checkouts on the same box — prod (`rooted.ruralrootcloud.com`) and staging (`rooted-uat.ruralrootcloud.com`) — sharing **one** Mongo instance (separate `rooted`/`rooted_uat` databases, separate credentials) that lives outside either app checkout so neither owns its lifecycle. Staging reuses the `PORTAL_SUBDOMAIN` mechanism (`getPortalHost()` in `apps/api/src/config/env.js`) instead of a second-level `APP_DOMAIN`, since Cloudflare's free wildcard cert only covers one subdomain level. Each checkout runs its own Redis/Minio. See `agent-home/prod-staging-mongo-migration.md` for the full setup, including a cloudflared gotcha: its wildcard ingress matching is full-label only, so each staging hostname (not just prod's) needs an explicit config line, not a shared wildcard rule.

**Auth flow:** JWT (15m access token) + refresh token in httpOnly cookie (7d, `SameSite=Lax`). Revocation via Redis blocklist, checked two ways in `authenticate()`: per-token (`isTokenBlocked`) and per-user (`blocklist:user:<id>` timestamp set by the revoke-all-sessions runbook, compared against the token's `iat`). MFA via TOTP (otplib). Three-layer RBAC: System (`user.systemRole`, e.g. `super_admin`) → Tenant (`TenantMembership`) → Module permissions (`Role.permissions`, from a fixed `PERMISSIONS` list in `models/Role.js`); 5 role templates seeded per tenant (`tenant_admin`, `principal`, `teacher`, `accountant`, `librarian`) plus `student` (self-scoped) and, for study centers only, `front_desk`. Resolved permissions are cached in Redis for 60s per `(tenantId, userId)` — role/membership changes can take up to a minute to take effect.

**Request lifecycle** (see `apps/api/src/app.js` for the actual middleware order — routers are mounted, not chained in one file):
1. Global: `helmet` → CORS (dev/test allows any origin; prod restricts to `*.${APP_DOMAIN}`) → cookie parser → JSON body parse → `sanitizeBody()` (DOMPurify XSS sanitization) → request logging/metrics (`requestMonitor`, persisted by the `requestLog` worker to a separate monitoring DB, see below) → rate limiting → CSRF (double-submit cookie via `csrf-csrf`, skipped for `GET`/`HEAD`/`OPTIONS` and `/auth/login`, `/auth/refresh`)
2. `/auth`, `/admin`, `/orgs` (organization creation on the bare domain), `/feedback` and `/enquiries` (both public) mount *before* `resolveTenant()` — they are tenant-agnostic
3. `resolveTenant()` runs once, globally, before all tenant-scoped routers (`/me`, `/tenant`, `/academic`, `/staff`, `/expense`, `/fee`, `/inventory`, `/training/roadmaps`, `/training`, and `/billing`, which is only mounted when `BILLING_ENABLED`). It strips `.${APP_DOMAIN}` off the request Host header to get the subdomain and loads the active `Tenant` into `req.tenant`. Module routers are then gated by `requireModuleEnabled(<module>)`
4. Each tenant router applies `authenticate()` (JWT + blocklist) via `router.use()`, then individual routes apply `requirePermission('module:action')` and Zod `validate(schema)` as needed

Because `resolveTenant()` matches on `Host` minus `APP_DOMAIN`, local/dev hosts must literally end in `.${APP_DOMAIN}` (default `rooted.app`) or resolution fails with "Tenant not found" — the test env overrides `APP_DOMAIN=localhost` so `testschool.localhost` resolves correctly instead.

**Background workers:** 12 in-process BullMQ workers (Redis-backed), started in `apps/api/src/index.js` alongside the HTTP server (not separate processes): `audit.worker.js`, `reportCard.worker.js`, `expenseEscalation.worker.js`, `inventoryOverdue.worker.js`, `trialExpiry.worker.js` (only when `BILLING_ENABLED`), `stockValuation.worker.js`, `feeLateCharge.worker.js`, `salarySlip.worker.js`, `requestLog.worker.js`, `bulkEmail.worker.js` (also carries the `parentAlert` jobs), `feeReminder.worker.js` (coaching/tuition: an hourly tick that sends fee reminders for the centres whose own clock says 09:00 and also runs the tuition monthly progress note on the 1st), `visitAutoClose.worker.js` (study centers: every 5 minutes, closes visits nobody checked out, each tenant on its own closing time).

**Boot sequence** (`apps/api/src/index.js`): connect Mongo → connect the monitoring DB → connect Redis → `ensureBucket()` (a failure only warns, so the API still boots without Minio and uploads fail) → run pending migrations → start workers → listen → warn on index drift.

**Data migrations:** `apps/api/src/migrations/NNNN-*.js` each export `up()`; `utils/migrations.js` runs the ones not yet recorded in `MigrationLog` (unique on filename) at every boot, and `pnpm --filter api migrate:run` runs them by hand. Latest: `0013` (coaching/tuition one-tier batches plus the "Ongoing" year and term), `0014` (`leads:read`/`leads:write`), `0015` (a programme run on placement applications) and `0016` (`source: 'staff'` on earlier placement consent). Older one-off scripts live in `apps/api/src/scripts/migrate-*.js`; incident runbooks (`restore-tenant.js`, `revoke-all-sessions.js`, `cleanup-expired-trials.js`) in `scripts/runbooks/`.

**Monitoring DB:** `RequestLog` is stored on a second Mongoose connection (`config/monitoringDb.js`), in `MONITORING_MONGODB_URI` or, by default, `<MONGODB_URI db>_monitoring`. Not tenant-scoped.

**Email log:** every send goes through `sendEmail()` (`services/email.service.js`), which writes one `EmailLog` row per attempt (`sent|failed|skipped`, template `kind`, classified `reason` such as `rate_limit`, provider error) to the monitoring DB, fire-and-forget, then rethrows the original error so callers are unchanged. Adapters return `{ messageId }` or `{ skipped }` (no transport/token, or the `console` provider), so unsent mail is never counted as sent. 90-day TTL. Super-admin only: `GET /admin/email-logs` and `GET /admin/email-logs/stats` (per IST day, failure reasons, peak day), UI at `/email-logs`. Optional `EMAIL_DAILY_LIMIT` (the provider's free-tier cap) is display-only, for the premium-plan decision.

**Email bounce flag:** `User.emailBouncedAt`/`emailBounceReason` (advisory, blocks nothing) mark an address the provider says is dead, set by `markBounced()` (`services/emailBounce.service.js`) from two places: `sendEmail()` on a hard recipient failure (`isHardRecipientFailure`: Postmark 300/406, SMTP 550/551/553 — not 552/554) and the Postmark bounce webhook `POST /webhooks/postmark/bounce` (`routes/webhooks.js`, mounted before `resolveTenant()`, CSRF-exempt, HTTP Basic with `POSTMARK_WEBHOOK_SECRET`, fails closed when unset; only `HardBounce`/`BadEmailAddress` flag). Cleared when the owner proves control: `/auth/verify-email`, `/auth/reset-password` (also the claim path), `/auth/confirm-email`. Catalyst `/people/*` show an "Email bounced" badge beside the login state. Public webhook URL on the tunnel deployment: `https://<host>/api/webhooks/postmark/bounce`. Only meaningful with `EMAIL_PROVIDER=postmark`.

**Backups:** the `backup` service in `docker-compose.yml` (`ops/db-backup/`) runs a daily `mongodump` to Minio via cron; restore is manual (`restore.sh`). See `agent-home/db-backup-restore.md`.

**Field encryption:** AES-256-GCM (`apps/api/src/utils/fieldEncryption.js`) for `StaffMember` PII (government ID, bank account, salary). Per-tenant DEK derived from `MASTER_ENCRYPTION_KEY` via HKDF-SHA256 (salt = tenantId, info = `'rooted-field-encryption'`). Transparent via Mongoose getters/setters — never decrypt/re-encrypt manually.

**Audit logging:** Mutations enqueue to the BullMQ audit worker, which writes immutable before/after diffs to the `AuditLog` collection asynchronously (not written inline with the request).

**Approval workflows:** `LeaveRequest`, `ExpenseEntry`, and `PurchaseRequisition` each embed their own `approvalChain` array + `currentApproverIndex` rather than using a shared workflow engine (see `docs/adr/004-workflow-engine.txt`) — advancing the chain is a service function called from each module's approve/reject route handler, and BullMQ delayed jobs drive auto-escalation. Sequential approvers only (no parallel steps in v1); the pattern is intentionally duplicated per module, not shared.

**Training module** (`training`, on by default for `college` orgs; routes in `apps/api/src/routes/training.js`, UI in `apps/catalyst`): batch = `Section`, programme run = `Term`, module = `Subject`, a student's membership and **completion** = `Enrollment` (`status: completed|dropped|active`). Completion is an admin's decision, not computed: only `training:complete` (held by `tenant_admin` alone) may set it, through `PUT /training/completion` or `PATCH /academic/enrollments/:id`. `training:complete` does not end in `:write`, so the `principal` template must exclude it by name (`models/Role.js`). Metrics are pure functions in `utils/trainingMetrics.js` (`null`, never 0, when nothing was measured; dropped students count against completion). `READINESS_WEIGHTS` in `packages/shared` is a **provisional** placeholder. The college administrator manages logins from the portal (`/people/students`, `/people/team`; see `agent-home/portal-dev-and-deploy.md`): a student gets a login by import or `POST /academic/students/:id/account`, staff by `POST /tenant/members`, both as a `pending_claim` account that activates when its owner sets a password from the emailed link (`claimUrlFor`). Students reach their own data only through `GET /me/progress` (published grades, and scores of reviewed work only), `/me/placement-consent` and `PUT /me/assignments/:id/submission`; `GET /admin/training/outcomes` returns per-college counts and no personal data.

**Catalyst daily work** (TICKET-014): `/setup` creates programmes and batches (hidden for one-tier org types), `/attendance` and `/marks` use the `/academic` routes, which check every id against the tenant (`assertAllRefs`). **Scoring rule** (`assignmentsPercent`): reviewed work counts, overdue work with nothing handed in counts as 0, and work awaiting review, not yet due or reopened is left out. "Overdue" and "Late" are both `utils/assignmentDue.js` (end of the due day in the tenant's timezone). `Submission.handedInAt` is set only by the student: it decides "Late" and is the version a review must name, else 409. Hand-in `text` skips DOMPurify (`RAW_TEXT` in `utils/sanitize.js`), so never render it as HTML. A `PlacementApplication` belongs to a run (`termId`) and batch figures count only their run; creating one needs `Student.placementConsent.granted` (409). Consent goes only through `services/placementConsent.service.js`: a student with a usable login decides for themselves, staff may always withdraw. When the wording of `me.consent.*` changes in meaning, change `PLACEMENT_CONSENT_NOTICE_VERSION`. A new `CollegeEnquiry` queues an email to `ENQUIRY_ALERT_EMAILS`, never awaited, so a dead Redis cannot hold up the visitor.

**Learning roadmap** (same `training` module; mentor routes in `routes/roadmap.js` at `/training/roadmaps`, student routes `GET /me/roadmap`, `PUT /me/roadmap/items/:itemId` and `GET /me/roadmap/leaderboard` in `routes/me.js`): `Roadmap` (per batch + term, one timeline mode `dated|daily|weekly|none`, `published`) → `RoadmapItem` (theory/practical/assignment, `locked` + `unlockAfter`) → `RoadmapProgress` (one row per student and item; `completedAt` set = complete, absence is never complete). Self-reported and never scored: it does not touch `trainingMetrics` or readiness. Lock and progress rules are pure (`utils/roadmapLock.js`, `utils/roadmapProgress.js`); a closed item's body, prompt and link are withheld by the server, not hidden in the UI. Students write through `self:training:write` (added to existing tenants by migration `0003`). The leaderboard payload is a whitelist (rank, name, counts, `isMe`); only mentors (`GET /training/roadmaps/:id/progress`) ever see answers and links.

**Study center** (`orgType: 'study_center'`, gated by `hasSeats(orgType)` in `packages/shared/src/utils/orgTypes.js` and the `requireSeatsOrg` middleware — not by a module, so tuition and coaching centers, which share the same modules, are untouched): the product is a seat for a period. A shift is a **Batch** (a `Class` with optional `startTime`/`endTime`, labels only; there is no "Group" tier). Each batch keeps exactly one hidden `Section` mirroring its name and hours, which is what seats, enrolments, plans and visits reference; `services/batch.service.js` is the only writer (`POST`/`PATCH /academic/classes`), `POST /academic/sections` is refused for study centers, and migration `0008` converts existing data; a member's standing hold is `SeatAllocation` (partial unique indexes over `status: 'active'`: one holder per seat per shift, one seat per member per shift); who is on a seat now is an open `Visit` (`isOpen` flag with partial unique indexes: one open visit per seat and per learner, so the database settles a race). A walk-in is a `Student` with `kind: 'walk_in'` and a `phone` (a day pass buyer; hidden from the learner list by default, never auto-assigned fees, never given a standing seat). Plans and day passes are `FeeStructure.plan` (`day_pass` | `shift_plan`, no installments, always per-learner so a plan never auto-assigns to the roster); each sale is its own `FeeAssignment` with `coversFrom`/`coversTo`, made through `POST /fee/sales` (assignment + discount + payment in one request; `services/sale.service.js`). Entitlement (`valid|unpaid|expired|none`) is derived from those assignments (`utils/entitlement.js`) and only ever warns at check-in. Who may apply a catalog discount is the tenant setting `settings.centre.discountPolicy` (`owner` default for study centers, `desk`, `staff` = today's `fees:write` rule, the default elsewhere); a learner's own in-date standing `FeeDiscount` applies automatically. Opening hours are `settings.centre` (`openTime`, `closeTime`, `open24h`, via `resolveCentreSettings`); after closing only `tenant:admin` may check anyone in. A visit is the only record of presence (TICKET-009): check-in writes **no** `AttendanceRecord`, `POST /academic/attendance` is refused for study centers (422, `rejectSeatsOrg`), and the roll-call pages (`/academic/attendance`, `/academic/attendance/report`, `/me/attendance`) are hidden from the nav; schools keep them, and old records stay readable by URL. The front desk `/desk` is one screen (learner list, one-tap check-in/out, live seat map, today's activity) fed by `GET /academic/visits/desk` (and `/desk/summary` for the dashboard); an owner can `POST /academic/visits/check-out-all` at closing (`Visit.bulkClosed`, audited per visit), desk staff land on `/desk` instead of the dashboard, and a visit nobody closes is still closed by the sweeper and counts in full in the hours report (cap `MAX_VISIT_HOURS` = 16). Dates elsewhere still use `utils/dayKey.js`, built server-side from the centre's own calendar, never from the client. Study-center provisioning creates one long-running academic year "Ongoing" (fee plans and discounts need one; nothing reads year bounds). Routes: `routes/walkins.js`, `routes/seats.js`, `routes/visits.js` (all under `/academic`, behind `requireSeatsOrg`), `POST /fee/sales`, `GET /fee/entitlement`, `GET /fee/reports/day-pass-sales`, `GET /me/seat` (whitelist: shifts, seat, plan, amount due, this month's visits, open hours; permission `self:seat:read`, backfilled by migration `0007`). Migrations `0005` (`front_desk` role) and `0006` ("Ongoing" year). UI: `/desk` (shown in the nav), `/fee/sell` (hidden), `/fee/discounts` (owner), `/academic/seats`, `/academic/seat-map`, `/academic/study-center-reports`, `/tenant/centre`, learner `/me/seat`. Requirement and plan: `agent-home/requirements/TICKET-007-study-center.md`.

**Study center fee plans** (TICKET-008, monthly/weekly billing; the desk plan sale, day pass, `/desk` and `/fee/sell` above are hidden in the UI, the API is unchanged): a `FeeStructure` with `cycle: 'monthly' | 'weekly'` (never with a `plan` or installments) bills a learner every calendar month or Monday-to-Sunday week from their own start date; its amount is the price per cycle. A learner has at most one such plan: one `FeeAssignment` whose `billing` holds `segments` (structure, cycle, **snapshotted** amount, `from`/`to`), `pauses` and `endedOn`, all centre-calendar days stored as UTC-midnight Dates in half-open ranges (`to`/`endedOn` = first day not billed). What is owed is **computed on read** by the pure `utils/billingCycle.js` `buildLedger` (charge = amount × active days ÷ days in cycle; due on the cycle's last day; the learner's standing discount applies to every cycle, flat amounts scaled by active days; payments settle the oldest cycle first, extra is credit); there are no per-cycle rows and no worker. So a plan's stored `status`, `totalAmount` and `dueDate` are **not authoritative** (`dueDate` stays unset, so `getDefaulters` finds a plan not by its stored fields but by its computed ledger: a plan with a closed unpaid cycle is a defaulter row, `kind: 'plan'`, TICKET-013; study centers still have no Defaulters UI, Pending fees is their list): every reader goes through `services/feePlanLedger.service.js` (`ledgersFor` batches, `loadBillingLedger` for one): `withBalances`, `recordPayment` (cap = `payableNow`, so paying ahead works), `entitlementFor` (`valid|unpaid|paused|ended|scheduled`), `GET /fee/students/:id/billing`, `/me/seat`, `/me/fees`, `summarizeFeeCollection`. Waive and ad hoc discount are refused on a plan. Other structures (no cycle, no plan) are one-off fees alongside it. Write paths are in `services/feePlan.service.js` (not `billing.service.js`, which is the SaaS subscription billing): `PUT /fee/students/:id/structure` (plan from a start date, up to 31 days back; a change closes the open segment), `POST /fee/students/:id/pause|resume` (owner only; pause frees every seat; resume may re-seat), and a `withdrawn` status ends billing while `active` reopens it (the days away are recorded as a pause). A study-center learner is `active` or `withdrawn` only (no `graduated`). Requirement and plan: `agent-home/requirements/TICKET-008-study-center-cycle-billing.md`.

**Coaching and tuition centers** (`orgType: 'coaching_tuition_center'`, TICKET-012; gated by `hasCoachingOrg(orgType)` and the `requireCoachingOrg` middleware, never by `hasSeats`/`isBatchOrgType`, which study centers also satisfy): the profile (`settings.centre.profile`, `tenant:admin` only, first-run prompt when unsaved) picks features from `PROFILE_FEATURES`: `coaching` = ranking, negativeMarking, refunds, priceFreeze, funnel; `tuition` = cycleBilling, monthlyProgress, funnel. A batch is one tier like a study center's (`hasOneTierBatches`: a `Class` with one hidden mirrored `Section`, written only by `services/batch.service.js`; `POST /academic/sections` is refused with 422) and carries `startDate`/`endDate` (status is derived, never stored), `capacity`, `mode`, `target`. Capacity is a hard limit with a `tenant:admin` `overCapacity` override: every enrolment write goes through `withBatchRoom` (`services/enrollment.service.js`), which holds a 10 s lease (`Class.enrolLockUntil`, self-expiring, so a crash cannot lock a batch; released only with the holder's `enrolLockToken`) around check-and-write. Provisioning and migration `0013` give each centre one long-running "Ongoing" year and term (`ongoingTerm.service.js`). Lectures are `ClassSession` (one dated lecture, generated idempotently from the weekly `Timetable`, or a one-off demo/makeup; `scheduled -> held | cancelled`); attendance is per lecture: `AttendanceRecord` gained `sessionId` and its unique index was **widened**, so run `migrate-sync-indexes.js` (dry-run, then apply) **before** deploying the code, not after. `Test`/`TestResult` are the test series: total is the sum of section marks (negative marking can go below zero), absent learners are never ranked, rank is competition ranking (90, 80, 80, 70 gives 1, 2, 2, 4), percentile is the percent of ranked learners strictly below (top of 8 is 87.5), and a learner or parent reads only **published** tests (`GET /me/tests`, whitelisted; rank fields exist under the coaching profile only; maths in `utils/testRanking.js`). The coaching exit refund (`services/exitRefund.service.js`, `GET|POST /fee/students/:id/exit-refund`, `fees:read`/`fees:write`) is pro rata by the batch days used; `refundPayment` keeps its whole-payment contract, so the latest payments are refunded whole and any overshoot is **re-recorded** as one new "retained" `FeePayment` (live payments then sum to paid minus refund; the enrolment is claimed as `dropped` first so a double submit refunds once). The plan is stored first in `ExitRefund` (one row per enrolment, the retained payment's `_id` fixed up front), so every step is safe to repeat: a failure after money moved leaves the plan `pending` and the next confirm (`pendingRefund` on the preview) finishes the same plan, while a failure before anything moved undoes the claim. The coaching price freeze rejects a price change to a structure with assignments unless the owner overrides (audited). `hasCycleBilling(tenant)` (study centers, or the tuition profile) replaces the study-center-only gate on `FeeStructure.cycle`. Parent alerts (absence, result, fee, monthly progress) all go through one seam, `services/alerts` (`sendAlert`; adapters in `adapters.js`, a WhatsApp adapter is one more entry): recipients and opt-out (`Student.alertsOptOut`, `settings.centre.alerts.<kind>`), dedupe by a unique `AlertLog` key claimed in the database (released if the queue add fails; fee reminders dedupe by a Redis day key instead), delivery on the `bulkEmail` queue (3 attempts, exponential backoff). An alert that reached **no** channel (something threw or failed and nothing delivered; a daily-limit skip is not a failure) is `failed` and `retryable`: the direct callers get their claim back so the next tick retries, and the queued job keeps its claim until the last attempt. Loops over many learners pass `prefetchRecipients` and a shared email `budget` so recipient lookups are two reads per run. `Lead` is the enquiry funnel (`routes/leads.js` at `/leads`, `utils/leadStages.js`, permissions `leads:read`/`leads:write`, held by `tenant_admin`, and `principal` read-only); admitting a lead (`lead.service.js`) is a compensating saga, not a transaction: admit lock, full-batch check, student, capacity-checked enrolment, then the lead is marked admitted, and any failure removes the student and enrolment again (`Student.leadId` is unique, so a lead can never make two students). Routes: `routes/sessions.js` and `routes/tests.js` mount under `/academic` right after `academicRouter`, and `requireCoachingOrg` sits on each route, not on the router, because the study-center routers share `/academic` and a router-level 403 would answer for their paths too. **Fee visibility** (TICKET-013): `GET /fee/reports/pending` (Pending fees, which reads one-off fees and cycle plans alike) is gated by `requireFeeLedgerOrg`/`hasFeeLedger` (study center or coaching/tuition center; the owner finance reports stay study-center only) and the nav item is `seatsOnly` + `alsoCoaching`. `POST /fee/structures/:id/start-plans` (`startBatchPlans` in `feePlan.service.js`; tuition profile, `fees:write`) starts a cycle structure's plan for every active, non-walk-in learner of a batch who has none, skipping (never moving) anyone who already has a plan, so a repeat is harmless; the UI is a dialog on the fee-structures page. The create-student form and schema accept `feeStructureId`/`feeStructureStartDate` for coaching and tuition as well as study centers. A late joiner on a cycle plan is billed from the start day with the first cycle prorated by active days (the form shows that amount first, `firstCycleCharge` in `apps/rooted/src/utils/feePlan.js`, mirroring `buildLedger`); a one-off fee is assigned in full with the structure's own due date, so it can be overdue on arrival (the form warns, `overdueOnArrival`); any reduction is a manual discount. Requirement and plan: `agent-home/requirements/TICKET-013-coaching-tuition-fee-visibility.md`. Requirement and plan: `agent-home/requirements/TICKET-012-coaching-tuition-profiles.md`.

**Auth extras:** Google sign-in (`services/googleAuth.service.js`, needs `GOOGLE_CLIENT_ID`), invites and join requests (`invite.service.js`, `joinRequest.service.js`), and a `student` role template that holds only self-scoped permissions (`self:*`, reached through `/me`).

**Who teaches what (school modules):** `SubjectTeacher` (section + subject + term + teacher, one teacher each) is the single record. Assignments are per academic year, stored one row per term of that year (Catalyst reads the same rows per term, where a term is the programme run, so the shape and `/academic/subject-teachers` contract must not change). Timetable slots feed it: saving a slot creates the year's missing assignments for a real teacher of the tenant and never overwrites one (`ensureAssignments` in `subjectTeacher.service.js`). `GET /academic/teaching-load` merges assignments, slots and `Section.classTeacherId` for one teacher in the active year (own load needs `students:read`; another's needs `staff:read` or `tenant:admin`); it feeds the teacher dashboard, `/academic/my-classes` and the staff "Teaches" card. Assign teachers from the Subjects page (Teachers dialog); the old Teaching page is gone and `/academic/teaching` redirects there. Nothing blocks a teacher from grading or marking a section they are not assigned to; the pickers only list their own classes first.

**Frontend API client:** `apps/rooted/src/lib/api.js` defaults `baseURL` to `${window.location.origin}/__api` when `VITE_API_URL` is unset, so requests stay same-origin (subdomain-based tenant resolution needs the real Host header, and the refresh cookie must stay first-party). Both the Vite dev proxy (`vite.config.js`, active only in `--mode test`) and the built rooted image's own nginx (`apps/rooted/nginx.conf`) rewrite `/__api/*` → the API, forwarding `Host`. Don't call the API by absolute URL/different hostname from the page — it breaks CORS and cookie handling by design.

**i18n:** `apps/rooted/src/i18n/` — i18next + react-i18next. Three languages: `en`, `hi`, and `hi_en` (a merged "Hindi / English" resource built at init time by `mergeHiEn.js`, which walks `en.json` and appends ` / <hi>` after each Hindi string). `languagePreference.js` persists the active language (`app-lang` in localStorage) and is the source of truth for `SUPPORTED_LANGUAGES` — add a new language there and to `locales/` together. All user-facing strings in `apps/rooted/src/components/**` must go through `useTranslation()`/`t()`, not hardcoded text, since Hindi coverage is enforced per-module.

## Logins

Three entry points share one API, one `User` collection and one login endpoint (`POST /auth/login`, `identifier` = email **or** username, rate-limited). What differs is the host, the SPA, and where the role lands. Seeded users (`seed-test-data.js`, `seed-bulk-data.js`) all use password `TestPass123!`; verify before promising a UI (see `agent-home/local-dev-login-and-manual-verification.md`).

| Login | App / URL | Account | Lands on |
|---|---|---|---|
| **RootEd school** | `apps/rooted`, tenant subdomain (`http://testschool-rooted.localtest.me` in dev/tunnel; `testschool.localhost` in e2e). The login is a dialog on the marketing page (`/`, `/login`) | `tadmin@testschool.local` (full access), `principal@` (Principal Dashboard), `teacher@`, `viewer@` (librarian), `accountant@`, `student@` (self-scoped `/me/*`) | `/dashboard`; a user in several tenants gets `/select-tenant`; a user in none gets `/onboarding` |
| **Super admin** | `apps/rooted` on the bare `APP_DOMAIN`/portal host (not a tenant subdomain) | `admin@test.local` (`systemRole: super_admin`); real ones via `seed-super-admin.js`. TOTP required when `mfaEnabled` | Platform pages: `/dashboard`, `/tenants`, `/audit`, `/request-logs`, `/flags`, `/feedback`. Holds **zero** tenant permissions until `Tenants → Impersonate` (`POST /admin/tenants/:id/impersonate`) — logging in directly on a tenant subdomain "works" but renders almost nothing |
| **Catalyst** | `apps/catalyst`, `http://localhost:5174` (dev) or `catalyst.ruralrootcloud.com`; `/login` (email/username + password, TOTP step if needed). No tenant subdomain: the college comes from the token | Same seeded users: `tadmin@`/`principal@`/`teacher@` (`training:read` → `/dashboard`), `student@` (`self:training:read` → `/me/progress`), `multi@testschool.local` (two colleges → `/select-college`), `viewer@` (→ `/no-access`), `admin@test.local` (→ `/outcomes`, `/enquiries`) | `homeRoute()` in `apps/catalyst/src/lib/access.js` |

Catalyst `/no-access` reasons: `no-college` (no membership), `module` (college has `training` off), `role` (no training permission). Catalyst sessions are separate from `apps/rooted` (host-only cookies); registration, invites and Google sign-in stay in `apps/rooted`. Students and staff created from the Catalyst `/people/*` pages start as `pending_claim` and sign in only after setting a password from the emailed link.

**Staging demo college:** `seed-uat-college.js` (tenant `demo-college`, emails `*@demo-college.example`: `uat-college-admin`, `uat-college-tpo`, `uat-trainer-meera`, `uat-trainer-arjun`, plus 24 students) refuses any DB not ending in `_uat` and uses **random** passwords printed once (`(unchanged)` on re-runs). `seed-uat-roadmap.js` then adds a roadmap for it.

**Seeded study center** (`seed-test-data.js`, tenant `studycenter`, e2e only): `owner@studycenter.local` (tenant_admin), `desk@studycenter.local` (`front_desk`), `member1@studycenter.local` (holds A-1 Morning and B-4 Evening, a paid Morning plan, a standing 10% discount) and `member2@studycenter.local` (no seat, no plan); password `TestPass123!`. It has three shifts: Morning 06:00-14:00, Evening 14:00-22:00 and an empty Midday 12:00-18:00 that overlaps both (a seat is never held in two overlapping shifts, so every seat held in Morning or Evening is unavailable in Midday; `scripts/report-seat-overlaps.js` lists any such clash in older data). Playwright reaches it only through the second Vite instance on `127.0.0.1:5175` (`E2E_TENANT_SUBDOMAIN=studycenter`; the `/__api` proxy pins one tenant per instance), project `studycenter` with its own `setup-studycenter`; `front-desk.spec.js` skips itself outside 06:00-22:00 IST because the API reads the server clock.

**Seeded coaching and tuition centers** (`seed-test-data.js`, e2e only): tenants `coaching` (owner `owner@coaching.local`, teacher `teacher@coaching.local`, learner `learner1@coaching.local`), `tuition` (`owner@tuition.local`, `learner1@tuition.local`) and `coachingnew` (`owner@coachingnew.local`, no saved profile, for the first-run prompt); password `TestPass123!`. Playwright reaches each through its own pinned Vite instance (:5176, :5177, :5178; projects `coaching`, `tuition`, `coachingnew`, each with a `setup-*` project). The Students page lists nobody until a class is picked or a name searched, so specs that open a learner use `tests/support/openStudent.js`.

## Key Files

| File | Purpose |
|------|---------|
| `apps/api/src/app.js` | Express setup, middleware chain order |
| `apps/api/src/index.js` | Process entrypoint — connects DB/Redis/S3, starts all 12 workers, then listens |
| `apps/api/src/config/env.js` | Zod-validated env schema — all required vars listed here |
| `apps/api/src/middleware/resolveTenant.js` | Tenant resolution logic (Host-header subdomain matching against `APP_DOMAIN`) |
| `apps/api/src/middleware/authenticate.js` | JWT + Redis blocklist check |
| `apps/api/src/middleware/requirePermission.js` | RBAC permission check + 60s Redis permission cache |
| `apps/api/src/models/plugins/tenantScope.js` | Enforces `tenantId` on every tenant-scoped query/write |
| `apps/api/src/routes/` | 18 routers plus three study-center routers mounted under `/academic` (`walkins`, `seats`, `visits`): auth, admin, orgs, feedback, enquiries, me, tenant, academic, staff, expense, fee, inventory, training, roadmap, billing, plus the coaching `sessions` and `tests` (under `/academic`, right after `academicRouter`) and `leads` (at `/leads`) |
| `apps/api/src/migrations/` | Ordered data migrations, run at boot via `utils/migrations.js` |
| `apps/api/src/config/monitoringDb.js` | Second Mongo connection for `RequestLog` |
| `apps/api/src/scripts/seed-test-data.js` | Deterministic seed for `rooted_test` (tenant `testschool`, 4 users, academic/staff/fee/inventory data); `--clean` wipes all collections first |
| `apps/api/src/models/index.js` | Barrel of all 62 models — the list index tooling iterates |
| `apps/api/src/utils/indexDrift.js` | Read-only schema-vs-database index diff; boot logs a warning on drift |
| `apps/api/src/scripts/migrate-sync-indexes.js` | Drops/recreates drifted indexes (`--dry-run`, `--model=`) |
| `apps/api/src/scripts/seed-super-admin.js` | Bootstraps one `systemRole: super_admin` user against whatever `MONGODB_URI` is active |
| `apps/rooted/src/App.jsx` | React Router setup |
| `apps/rooted/src/lib/api.js` | Axios client — same-origin `/__api` base URL logic |
| `apps/rooted/src/i18n/index.js` | i18next setup — registers `en`/`hi`/`hi_en` resources |
| `apps/rooted/src/i18n/mergeHiEn.js` | Builds the `hi_en` merged resource from `en.json` + `hi.json` |
| `apps/rooted/playwright.config.js` | E2E project setup — `setup` project builds per-role auth storage state before `e2e`/`axe` projects run; `webServer` auto-starts `vite --mode test` |
| `packages/shared/src/` | Zod schemas reused across API validation and frontend forms |
| `docs/adr/` | Architecture decision records — tenancy model, field encryption, in-process workers, approval workflow engine |

## Agent Skills

`agent-home/*.md` — repo-specific runbooks for Claude Code, not user-facing docs:
- `requirement-planner.md` — turn a requirement doc in `agent-home/requirements/` into a phased implementation plan, per-phase task docs, requirement traceability, and a checkpoint state ledger under `agent-home/plans/`/`agent-home/states/`; planning only, doesn't implement
- `feature-tdd-seed-e2e.md` — plan → TDD → extend seed data → Playwright e2e workflow for building a feature end-to-end
- `restore-dev-stack.md` — **read this before touching Docker for local E2E**: switching between dev mode (`docker-compose.dev.yml`) and e2e mode (local API + `vite --mode test` on the same ports), the port-release race, and a `node_modules` corruption gotcha from the container's own `pnpm install` running against the bind-mounted volume
- `local-dev-login-and-manual-verification.md` — **read this before answering any "show me the UI" / "give me login credentials" request**: the real seeded tenant subdomain (`testschool-rooted`, not `testschool`), which account to log in with, and why logging in as `super_admin` directly on a tenant subdomain silently renders almost no sidebar/data (needs an explicit impersonate step)
- `branch-commit-pr-from-upstream.md` — cut a branch from `upstream/main`, commit with hooks, PR against upstream (fork workflow: `origin` = your fork, `upstream` = source repo)
- `sync-main-with-upstream.md` — fast-forward local `main`/`origin/main` from `upstream/main`
- `portal-dev-and-deploy.md` — **read this before running, testing or deploying `apps/catalyst`**: why it needs no API change (Host pinning, `X-Forwarded-Host` blanked), the e2e setup (re-seeds the DB itself, one worker), the `catalyst.ruralrootcloud.com` DNS/cloudflared steps the repo cannot do, and which files are copied from `apps/rooted`
- `db-backup-restore.md` — daily `mongodump` backup container (cron, Minio bucket layout, retention) and the manual `restore.sh`
- `mockup-ui-rules.md` — rules for producing static HTML UI mockups under `docs/mobile-ui/` before writing app code
- `prod-staging-mongo-migration.md` — **read this before touching the shared Mongo instance, the prod/staging split, or the Cloudflare Tunnel config**: how `rooted-uat.ruralrootcloud.com` shares one Mongo instance with prod, the `COMPOSE_PROJECT_NAME` pin a renamed checkout directory depends on, and why a bind-mounted container (nginx, redis) can't just be `docker restart`ed after such a rename

## Environment Setup

### Dev
Copy `apps/api/.env.example` → `apps/api/.env`. Required vars:
- `MONGODB_URI`, `REDIS_URL`
- `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET` (≥32 chars each)
- `MASTER_ENCRYPTION_KEY` (AES key for field encryption, ≥32 chars)
- `CSRF_SECRET` (≥32 chars)
- S3/Minio credentials (`S3_ENDPOINT`, `S3_ACCESS_KEY`, `S3_SECRET_KEY`)
- `APP_DOMAIN` (default `rooted.app`) — must match the suffix of whatever Host you access the API through, or `resolveTenant()` 404s

`apps/rooted` build args (Dockerfile / `.env`): `VITE_API_URL`, `VITE_APP_DOMAIN`, `VITE_SENTRY_DSN`. Leave `VITE_API_URL` unset/empty to use the same-origin `/__api` proxy path described above.

Docker Compose (`docker-compose.yml`) brings up: MongoDB 7 (replica set `rs0`, initialized by a one-shot `mongo-init` service), Redis 7, Minio, API, `rooted` (built static image), `catalyst` (built static image), Nginx (wildcard-subdomain TLS — requires certs at `nginx/certs/fullchain.pem`/`privkey.pem`, which are **not** included in the repo; use `nginx/nginx.dev.conf` via `docker-compose.dev.yml` for a plain-HTTP local variant instead of generating certs).

**Minio image:** `minio/minio` is gone from Docker Hub (upstream archived the community edition) and quay.io has no mirror. The pinned release `RELEASE.2025-09-07T16-13-09Z` is built from source by `ops/minio/Dockerfile` (first build compiles Go, ~7 min). Dev, local, the e2e overlay and CI build it; the base `docker-compose.yml` (prod/staging) only references the tag `rooted-minio:2025-09-07` with `pull_policy: never`, so a fresh host must run `docker build -t rooted-minio:2025-09-07 ops/minio` once before `up`.

`apps/rooted/.env.dev` is the known-good template for the `docker-compose.dev.yml` hot-reload workflow: `VITE_API_URL=` (empty — same-origin `/__api`, required for the CSRF double-submit cookie to match) and `VITE_APP_DOMAIN=localtest.me` (public wildcard DNS → `127.0.0.1`, matches `apps/api/.env`'s `APP_DOMAIN`). Copy it to `apps/rooted/.env` before running that stack — a stale/absolute `VITE_API_URL` in `apps/rooted/.env` (e.g. pointing at a tenant subdomain:3001 directly) causes `invalid csrf token` errors on every mutating request.

The Vite dev proxy's upstream target (`vite.config.js`) comes from `API_PROXY_TARGET` (default `http://localhost:3001`) — `docker-compose.dev.yml` overrides `API_PROXY_TARGET: http://api:3001` for the `rooted` service, since inside that container `localhost` is the container itself, not the `api` container (`localhost:3001` there 502s). The `/__api` rule only pins a tenant `Host` (`testschool.${VITE_APP_DOMAIN}`) in `--mode test`, where Playwright browses `127.0.0.1` and its fixtures live in the seeded `testschool` tenant; in dev it forwards the browser's own Host, so `<subdomain>.localtest.me:5173` resolves that tenant and the apex `localtest.me:5173` falls back to the access token's `tenantId` claim (the only way to reach an org created through the org-creation flow, which has no `subdomain`).

### Test (E2E)
- `apps/api/.env.test` — separate `rooted_test` DB, `APP_DOMAIN=localhost` (never share with the dev DB/domain)
- `apps/rooted/.env.test` — sets `VITE_API_URL=http://127.0.0.1:5173/__api` (routes through Vite proxy)
- Vite proxy (`/__api` → `http://localhost:3001`) only active in `--mode test`; proxy injects `Host: testschool.localhost` so `resolveTenant()` resolves the correct tenant without custom DNS
- `docker-compose.test.yml` overlay disables the `rooted` service + nginx (Playwright/Vite run locally) and points `api` at `rooted_test` with `APP_DOMAIN=localhost`
- Seeded test users (password `TestPass123!`): `admin@test.local` (super_admin), `tadmin@testschool.local`, `teacher@testschool.local`, `viewer@testschool.local` (and the study-center users above, on the `studycenter` tenant)

## Tech Stack

**Backend:** Express 4, Mongoose 8, BullMQ 5, ioredis, Argon2id, jsonwebtoken, Zod, Pino, Razorpay, pdfkit, prom-client, csrf-csrf, swagger-ui-express, Sentry
**Frontend:** React 19, Vite 8, TailwindCSS 4, Base UI (@base-ui/react), React Query 5, react-hook-form, Axios, i18next, Sentry, Storybook
**Testing:** Jest + Supertest + mongodb-memory-server (API), Playwright + axe-core (web E2E/accessibility), k6 (load), Lighthouse CI
**Infra:** Docker + Nginx (wildcard subdomain TLS in prod-like mode), MongoDB replica set, Redis, Minio (S3-compatible)

**CI** (`.github/workflows/ci.yml`): matrixed lint+test per app (api/rooted/catalyst) against real Mongo/Redis service containers → axe accessibility check → Lighthouse CI → (on `main` only) Docker build/push to GHCR → staging deploy (placeholder step, not wired up).

## Code Conventions

- **JavaScript only** — no TypeScript in any app
- Conventional commits enforced by commitlint + Husky (feat/fix/docs/style/refactor/test/chore/perf/ci/revert)
- Pre-commit: lint-staged runs ESLint --fix + Prettier on staged files
- Prettier: `singleQuote: true`, `semi: true`, `tabWidth: 2`, `printWidth: 100`, `trailingComma: "es5"`
- Shared Zod schemas in `packages/shared` — always use these for validation rather than duplicating in API routes
- ESLint config is split by path in the root `eslint.config.js`: `apps/rooted/**` and `apps/catalyst/**` get the React/browser-globals config, `apps/api/**` + `packages/shared/**` get the Node-globals config

## Current State

MVP largely complete. Known gaps and open bugs:
- Jest coverage is broad (~72 test files under `apps/api/src/__tests__/`: fee/salary/leave/grading/staff/auth plus training, roadmap, enquiries and migrations), mostly against pure functions or `mongodb-memory-server`. Supertest goes through the real Express app only for the college/training surface (`trainingRoutes`, `roadmapRoutes`, `roadmapMe`, `peopleRoutes`, `enquiries`, `orgTypeModuleGating`); the school modules' middleware chain (auth, tenant resolution, permissions) is still not tested end-to-end
- Playwright E2E: `apps/rooted/tests/` covers academic, admin, auth, dashboard, expense, fee, i18n, inventory, marketing, me, org, staff, sweep and tenant, plus an axe spec; `apps/catalyst/tests/` has ~32 specs (auth, attendance, marks, hand-in, landing, roadmap, completion, people, placement, axe, mobile/PWA, i18n, host pinning). Coverage is not exhaustive
- i18n: `en` and `hi` (plus merged `hi_en`) done across all modules; `ta`/`es`/`fr` not created
- Real-time notifications not implemented — the notification bell polls every 60s
- `SES` is not a valid `EMAIL_PROVIDER` yet — the options are `smtp`, `postmark`, and `console` (logs each message and its link instead of sending; what the tunnel deployment runs, since it has no mail provider). Never point `EMAIL_PROVIDER=smtp` at an unresolvable `SMTP_HOST`: it builds a transport that throws on every send, breaking registration, password reset and invites. A blank `SMTP_HOST` no-ops safely; a fake one does not.
- `/audit` and `/flags` web pages are placeholders ("Coming soon")
