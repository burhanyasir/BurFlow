# Copilot & Autopilot Hub (Batch 5)

Dashboard: `/dashboard/autopilot` · API: `/api/autopilot/*` (staff read, admin writes)

## What shipped

- **Copilot drafts** — `POST /api/autopilot/copilot/:conversationId` returns three
  reply drafts (direct, answer + next step, concise; or nudge/recap/close when the
  team replied last), the detected topic, next best action, confidence and risk
  flags. Drafts never quote an invented price, stock level or delivery date;
  money/availability questions are flagged for the agent to confirm. Nothing is
  auto-sent.
- **SLA + presence** — `GET /api/autopilot/sla` computes waiting time from the
  last visitor message against the tenant first-response target (default 15 min),
  with breached / at-risk / waiting / answered rows and average first response.
  `POST /api/autopilot/presence` is a dashboard heartbeat (available/busy/away);
  agents go offline after 90s without a heartbeat. Presence is in-process and
  resets on API restart — the API states this rather than faking durability.
- **Follow-up autopilot** — rules (enabled, auto-queue, max touches, cooldown,
  minimum lead score, channels) live in tenant settings. Due leads queue as
  drafts on the lead record; opted-out, disqualified, completed/snoozed,
  in-cooldown and unreachable leads are excluded with a stated reason. Queueing
  never sends. `POST /followups/:leadId/approve` sends email only when recorded
  consent exists (`metadata.consent` / `marketingConsent` = true); otherwise it
  returns `409 consent_required` and the draft stays queued. WhatsApp and call
  tasks approve to `ready_to_send` — BurFlow does not pretend it sent them.
- **Multi-channel hub** — `GET /api/autopilot/channels` and the overview unify
  website, WhatsApp, email follow-ups, Slack alerts and custom webhook/CRM with
  real configured/needs-setup status and per-channel waiting/breached counts.
  Webhook URLs are never exposed. WhatsApp shows `needs_setup` until the
  WhatsApp tenant/credentials are configured.
- **Scheduled ROI reports** — daily/weekly/monthly schedule (UTC) with up to 10
  recipients, stored in tenant settings. Counts (conversations, leads, qualified,
  bookings, handoffs, SLA, follow-ups) are measured from stored rows. Pipeline,
  expected revenue and ROI stay null until the tenant supplies average deal
  value, close rate and monthly cost — revenue is never invented. An hourly
  in-process scheduler queues due follow-ups (when auto-queue is on) and emails
  due reports, claiming the next run before sending; disable with
  `AUTOPILOT_SCHEDULER=off`. Multi-instance deployments should run the scheduler
  on one instance only.

## Config

`GET/PUT /api/autopilot/config` (admin for writes). Enabling the ROI schedule
without a valid recipient is rejected. All numeric fields are clamped server-side.
