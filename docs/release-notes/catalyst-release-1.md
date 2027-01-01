# Career Catalyst, Release 1

## For colleges

### Some of your figures may change

Nothing you recorded has been changed or removed. Three figures are now worked out more fairly.

- **Assignment score.** Work that is waiting for the trainer, or not due yet, no longer counts
  as zero. Reviewed work counts with its score. Overdue work with nothing handed in still counts
  as zero. Where nothing can be judged yet, you see a dash instead of 0%.
- **Readiness.** It includes the assignment score, so it may move with it.
- **Placement.** Each application now belongs to one programme run, and the dashboard, the
  readiness page and the PDF report count only the run you selected. Before, a student's
  applications from every run were counted in each of them.

Some older applications could not be matched to a run. They are listed on the Placement page
under "No programme run" and are in no batch report until a trainer chooses the run.

### New

- Create and rename programmes and batches under Setup.
- Mark attendance, and record, publish and remove marks.
- Students hand in a link, text or both, and can change it until it is reviewed.
- Students with a login agree to share their details with employers themselves, and can withdraw
  at any time. A new application needs that agreement. Consent your staff recorded earlier stays
  valid.

## For the team deploying it

1. Get the consent wording (`me.consent.*`, English and Hindi) approved, then change
   `PLACEMENT_CONSENT_NOTICE_VERSION` from `draft-1`.
2. Set `ENQUIRY_ALERT_EMAILS` in `apps/api/.env` if the team wants an email for each enquiry. It
   needs a real `EMAIL_PROVIDER`.
3. `docker-compose.tunnel.yml` now sets `CATALYST_PUBLIC_URL`, so in production the claim and
   password-reset links of colleges on the training programme open Catalyst, as on staging.
4. Migrations `0015` and `0016` run when the API starts. No index changes.
