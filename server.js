const express = require("express");
const cors = require("cors");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const logger = require("./lib/logger");
const demoData = require("./data/seed");
const { createConversationManager } = require("./lib/conversation-manager");
const { createConversationRecorder } = require("./lib/conversation-recorder");
const { createFuzzerCampaign } = require("./lib/fuzzer");
const agencyRoutes = require("./lib/agency/routes");
const { requireAdmin, warnIfUnconfigured } = require("./lib/admin-auth");
const demoSeed = require("./lib/agency/demo-data");

const app = express();
const PORT = process.env.PORT || 3456;
// Fail closed (security24): production hardening applies unless NODE_ENV
// is explicitly development/test — an unset/typo'd NODE_ENV on a deployed
// copy must not reflect localhost CORS origins. Demo launchers pin
// development (npm start, start-demo.ps1). See lib/env.js.
const { requiresProductionHardening } = require("./lib/env");
const IS_PRODUCTION = requiresProductionHardening();

// ---------------------------------------------------------------------------
// Security hardening (P0)
//
// Route classification:
//   PUBLIC (rate-limited, no token):
//     GET  /api/health, /api/demo/status          - liveness / demo state
//     GET  /api/clinic, /api/services, /api/faqs  - seeded demo catalogue
//     POST /api/chat                              - public demo conversation
//     GET  /api/session                           - caller's own session only
//                                                   (unguessable x-session-id)
//     POST /api/leads, /api/appointments          - write-only intake; the
//                                                   response no longer echoes
//                                                   submitted contact details
//     POST /api/contact                           - write-only contact intake
//     GET  /api/agency/widget/:subdomain          - public install snippet;
//                                                   tenant row is stripped
//     Static SPA assets and /docs, /sales markdown (see report note).
//   PROTECTED (LEGACY_ADMIN_TOKEN via x-admin-token or Authorization: Bearer;
//   fail-closed 503 in every environment when the token is unset,
//   unless LEGACY_ADMIN_ALLOW_INSECURE=true for a local-only demo):
//     GET  /api/analytics, /api/conversations, /api/conversations/:id
//     POST /api/reset
//     ALL  /api/admin/*        (conversations, replay, export, analytics, status)
//     ALL  /api/fuzzer/*       (run, stop, status, results, report, tests)
//     ALL  /api/agency/*       (dashboard, clients/CRM incl. deletion,
//                               tenants, scanner, onboarding, proposals,
//                               invoices, deployment) - guarded in the router
// ---------------------------------------------------------------------------

app.disable("x-powered-by");

// Only trust X-Forwarded-For when explicitly configured (e.g. behind nginx);
// otherwise req.ip is the socket address and cannot be spoofed for the
// rate limiter. TRUST_PROXY accepts "true", "false" or a hop count.
if (process.env.TRUST_PROXY) {
  const tp = process.env.TRUST_PROXY.trim().toLowerCase();
  if (tp === "true") app.set("trust proxy", true);
  else if (/^\d+$/.test(tp)) app.set("trust proxy", parseInt(tp, 10));
}

// CORS allowlist. CORS_ALLOWED_ORIGINS is a comma-separated list of exact
// origins (scheme + host + port). Default: production (anything but
// explicit development/test) reflects nothing (same-origin only); explicit
// development/test reflects localhost origins for the demo.
// A "*" entry is ignored on purpose - there is no wildcard mode.
const corsAllowlist = (process.env.CORS_ALLOWED_ORIGINS || "")
  .split(",")
  .map((o) => o.trim().replace(/\/$/, ""))
  .filter((o) => o && o !== "*");
function isOriginAllowed(origin) {
  if (!origin) return true; // same-origin / non-browser clients send no Origin
  if (corsAllowlist.includes(origin.replace(/\/$/, ""))) return true;
  if (!IS_PRODUCTION && process.env.CORS_ALLOWED_ORIGINS === undefined) {
    try {
      const { hostname } = new URL(origin);
      return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1";
    } catch (e) {
      return false;
    }
  }
  return false;
}
app.use(cors({
  origin: (origin, callback) => callback(null, isOriginAllowed(origin)),
  methods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
  allowedHeaders: ["Content-Type", "Authorization", "X-Admin-Token", "X-Session-Id"]
}));

// Request body size limit (default 1mb, override with REQUEST_BODY_LIMIT).
const BODY_LIMIT = process.env.REQUEST_BODY_LIMIT || "1mb";
app.use(express.json({ limit: BODY_LIMIT }));
app.use(express.urlencoded({ extended: false, limit: BODY_LIMIT }));

// Basic in-memory per-IP rate limiting (no new dependencies). Fixed window;
// counters reset each window. RATE_LIMIT_WINDOW_MS / RATE_LIMIT_MAX tune the
// general API limit; PUBLIC_WRITE_RATE_LIMIT_MAX is stricter for the public
// write-only intake endpoints. Single-process only - use a shared store or
// the reverse proxy if this ever runs as multiple instances.
function createRateLimiter({ windowMs, max }) {
  const hits = new Map();
  return (req, res, next) => {
    const now = Date.now();
    if (hits.size > 10000) {
      for (const [key, entry] of hits) {
        if (entry.resetAt <= now) hits.delete(key);
      }
    }
    const key = req.ip || req.socket.remoteAddress || "unknown";
    let entry = hits.get(key);
    if (!entry || entry.resetAt <= now) {
      entry = { count: 0, resetAt: now + windowMs };
      hits.set(key, entry);
    }
    entry.count += 1;
    res.setHeader("X-RateLimit-Limit", String(max));
    res.setHeader("X-RateLimit-Remaining", String(Math.max(0, max - entry.count)));
    if (entry.count > max) {
      res.setHeader("Retry-After", String(Math.max(1, Math.ceil((entry.resetAt - now) / 1000))));
      return res.status(429).json({ error: "Too many requests" });
    }
    return next();
  };
}
const RATE_WINDOW_MS = parseInt(process.env.RATE_LIMIT_WINDOW_MS, 10) || 60000;
const apiRateLimiter = createRateLimiter({
  windowMs: RATE_WINDOW_MS,
  max: parseInt(process.env.RATE_LIMIT_MAX, 10) || 300
});
const publicWriteLimiter = createRateLimiter({
  windowMs: RATE_WINDOW_MS,
  max: parseInt(process.env.PUBLIC_WRITE_RATE_LIMIT_MAX, 10) || 60
});
// Health checks (container/orchestrator) are exempt so liveness probes can
// never be throttled into a restart loop.
app.use("/api", (req, res, next) => (req.path === "/health" ? next() : apiRateLimiter(req, res, next)));

let state = JSON.parse(JSON.stringify(demoData));
const cm = createConversationManager(demoData);
const recorder = createConversationRecorder();
const sessionMap = new Map();
const activeSessions = new Map();
let fuzzerCampaign = null;

function generateSession() {
  return crypto.randomBytes(16).toString("hex");
}

function getSessionId(req) {
  // Honour a well-formed client-supplied session id (header, or body for
  // widget clients that send it there) and register it on first sight.
  // Previously an unregistered id was discarded and a fresh one minted on
  // EVERY request, so widget conversations restarted their workflow on
  // every message. Malformed/short ids still get a server-minted id.
  const candidate = req.headers["x-session-id"] || (req.body && req.body.sessionId);
  if (typeof candidate === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(candidate)) {
    if (!sessionMap.has(candidate)) sessionMap.set(candidate, true);
    return candidate;
  }
  const sid = generateSession();
  sessionMap.set(sid, true);
  return sid;
}

app.get("/api/demo/status", (req, res) => {
  res.json({ mode: "active", startedAt: state.demoMode.startedAt });
});

app.get("/api/clinic", (req, res) => {
  res.json(state.clinic);
});

app.get("/api/services", (req, res) => {
  res.json(state.services);
});

app.get("/api/faqs", (req, res) => {
  res.json(state.faqs);
});

app.get("/api/analytics", requireAdmin, (req, res) => {
  state.analytics.estimatedMonthlyRevenue = state.analytics.appointmentsBooked * state.analytics.estimatedValuePerAppointment;
  state.analytics.conversionRate = state.analytics.totalConversations > 0
    ? state.analytics.leadsCaptured / state.analytics.totalConversations
    : 0;
  res.json(state.analytics);
});

app.get("/api/conversations", requireAdmin, (req, res) => {
  res.json(state.conversations);
});

app.get("/api/conversations/:id", requireAdmin, (req, res) => {
  const conv = state.conversations.find(c => c.id === req.params.id);
  if (!conv) return res.status(404).json({ error: "Conversation not found" });
  res.json(conv);
});

app.post("/api/chat", publicWriteLimiter, (req, res) => {
  const { message } = req.body;
  if (!message) {
    return res.status(400).json({ error: "Message is required" });
  }
  const sessionId = getSessionId(req);
  if (!recorder.getConversation(sessionId)) {
    recorder.startRecording(sessionId, cm);
    activeSessions.set(sessionId, Date.now());
  }
  const preState = cm.getSessionState(sessionId);
  const reply = cm.processMessage(sessionId, message);
  const sessionState = cm.getSessionState(sessionId);

  let intent = "general";
  let confidence = 0;
  try {
    const { classifyIntent } = require("./lib/intent-classifier");
    const ctx = { activeWorkflow: sessionState?.activeWorkflow || null };
    const classification = classifyIntent(message, ctx);
    intent = classification.intent;
    confidence = classification.confidence;
  } catch (e) { intent = sessionState?.activeWorkflow || "general"; }

  recorder.recordTurn(sessionId, cm, message, reply, intent, confidence, {
    error: sessionState?.workflowState?.step ? null : "step_unknown"
  });

  if (sessionState?.completions?.length > 0) {
    const lastCompletionCount = preState?.completions?.length || 0;
    if (sessionState.completions.length > lastCompletionCount) {
      const recent = sessionState.completions[sessionState.completions.length - 1];
      const outcome = recent.workflow === "appointment_booking" ? "appointment_booked"
        : recent.workflow === "lead_capture" ? "lead_captured"
        : recent.workflow === "emergency" ? "emergency_booked"
        : "completed";
      recorder.finalizeConversation(sessionId, outcome, recent.workflow);
      if (recent?.workflow === "appointment_booking") {
        const ws = sessionState.workflowState;
        if (ws?.collected) {
          const c = ws.collected;
          const newConv = {
            id: "conv-" + Date.now(),
            visitorName: c.name || "Demo Visitor",
            visitorEmail: "",
            visitorPhone: c.phone || "",
            type: "appointment-booking",
            timestamp: new Date().toISOString(),
            summary: `Appointment booked: ${c.service} on ${c.date}`,
            leadCaptured: true,
            appointmentBooked: true,
            appointmentTime: c.date + "T" + (c.time || "12:00") + ":00Z",
            messages: []
          };
          state.conversations.unshift(newConv);
          state.analytics.totalConversations += 1;
          state.analytics.leadsCaptured += 1;
          state.analytics.appointmentsBooked += 1;
        }
      }
      if (recent?.workflow === "lead_capture") {
        const ws = sessionState.workflowState;
        if (ws?.collected) {
          const c = ws.collected;
          const newConv = {
            id: "conv-" + Date.now(),
            visitorName: c.name || "Demo Visitor",
            visitorEmail: c.email || "",
            visitorPhone: c.phone || "",
            type: "lead-capture",
            timestamp: new Date().toISOString(),
            summary: `Lead captured: ${c.service || "General Inquiry"}`,
            leadCaptured: true,
            appointmentBooked: false,
            messages: []
          };
          state.conversations.unshift(newConv);
          state.analytics.totalConversations += 1;
          state.analytics.leadsCaptured += 1;
        }
      }
    }
  }

  const delay = Math.floor(Math.random() * 600) + 300;
  res.json({
    reply,
    delay,
    sessionId,
    intent: intent || "general",
    confidence: confidence || 0,
    workflowActive: !!sessionState?.activeWorkflow,
    workflowStep: sessionState?.workflowState?.step || null,
    workflowStatus: sessionState?.workflowState?.status || null
  });
});

app.get("/api/session", (req, res) => {
  const sessionId = getSessionId(req);
  const ss = cm.getSessionState(sessionId);
  res.json({ sessionId, state: ss });
});

app.post("/api/leads", publicWriteLimiter, (req, res) => {
  const { name, email, phone, service, message } = req.body;
  const newLead = {
    id: "lead-" + Date.now(),
    name: name || "Anonymous",
    email: email || "",
    phone: phone || "",
    service: service || "General Inquiry",
    message: message || "",
    timestamp: new Date().toISOString(),
    status: "new"
  };
  const newConv = {
    id: "conv-" + Date.now(),
    visitorName: newLead.name,
    visitorEmail: newLead.email,
    visitorPhone: newLead.phone,
    type: "lead-capture",
    timestamp: newLead.timestamp,
    summary: `Lead captured: ${newLead.service}`,
    leadCaptured: true,
    appointmentBooked: false,
    messages: [
      { role: "visitor", text: message || "I'd like more information." },
      { role: "ai", text: `Thank you, ${newLead.name}! We've received your information and a team member will reach out to you shortly at ${newLead.email || newLead.phone}. Is there anything else I can help with?` }
    ]
  };
  state.conversations.unshift(newConv);
  state.analytics.totalConversations += 1;
  state.analytics.leadsCaptured += 1;
  res.json({ success: true, id: newLead.id });
});

app.post("/api/appointments", publicWriteLimiter, (req, res) => {
  const { name, email, phone, service, date, time } = req.body || {};
  // Validate the slot: a real calendar date + 24h time, in the future.
  // (Previously any string was accepted, past dates booked fine, and an
  // invalid date threw RangeError from toISOString() -> 500.)
  const dateMatch = typeof date === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const timeMatch = typeof time === "string" && /^([01]\d|2[0-3]):([0-5]\d)$/.exec(time);
  if (!dateMatch || !timeMatch) {
    return res.status(400).json({ error: "A valid date (YYYY-MM-DD) and time (HH:MM) are required" });
  }
  const slot = new Date(Date.UTC(+dateMatch[1], +dateMatch[2] - 1, +dateMatch[3], +timeMatch[1], +timeMatch[2]));
  if (slot.getUTCFullYear() !== +dateMatch[1] || slot.getUTCMonth() !== +dateMatch[2] - 1 || slot.getUTCDate() !== +dateMatch[3]) {
    return res.status(400).json({ error: "Invalid appointment date" });
  }
  if (slot.getTime() <= Date.now()) {
    return res.status(400).json({ error: "Appointment date/time must be in the future" });
  }
  const newAppointment = {
    id: "apt-" + Date.now(),
    name: name || "Anonymous",
    email: email || "",
    phone: phone || "",
    service: service || "General",
    date,
    time,
    timestamp: new Date().toISOString(),
    confirmed: true
  };
  const newConv = {
    id: "conv-" + Date.now(),
    visitorName: newAppointment.name,
    visitorEmail: newAppointment.email,
    visitorPhone: newAppointment.phone,
    type: "appointment-booking",
    timestamp: newAppointment.timestamp,
    summary: `Appointment booked: ${newAppointment.service} on ${newAppointment.date}`,
    leadCaptured: true,
    appointmentBooked: true,
    appointmentTime: new Date(newAppointment.date + "T" + newAppointment.time + ":00Z").toISOString(),
    messages: [
      { role: "visitor", text: `I'd like to book a ${newAppointment.service} appointment.` },
      { role: "ai", text: `You're booked for ${newAppointment.service} on ${newAppointment.date} at ${newAppointment.time}. You'll receive a confirmation email. See you soon, ${newAppointment.name}!` }
    ]
  };
  state.conversations.unshift(newConv);
  state.analytics.totalConversations += 1;
  state.analytics.leadsCaptured += 1;
  state.analytics.appointmentsBooked += 1;
  res.json({ success: true, id: newAppointment.id });
});

app.post("/api/reset", requireAdmin, (req, res) => {
  state = JSON.parse(JSON.stringify(demoData));
  state.demoMode.startedAt = new Date().toISOString();
  cm.resetAll();
  sessionMap.clear();
  recorder.reset();
  res.json({ success: true, message: "Demo has been reset to initial state." });
});

app.get("/api/admin/conversations", requireAdmin, (req, res) => {
  const { outcome, workflow, search, from, to, page, limit } = req.query;
  const filters = {};
  if (outcome) filters.outcome = outcome;
  if (workflow) filters.workflow = workflow;
  if (search) filters.query = search;
  if (from) filters.from = from;
  if (to) filters.to = to;
  const all = recorder.getAllConversations(filters);
  const pg = parseInt(page) || 1;
  const lim = Math.min(parseInt(limit) || 50, 200);
  const start = (pg - 1) * lim;
  res.json({
    total: all.length,
    page: pg,
    limit: lim,
    totalPages: Math.ceil(all.length / lim),
    conversations: all.slice(start, start + lim).map(c => ({
      id: c.id, sessionId: c.sessionId, startedAt: c.startedAt,
      endedAt: c.endedAt, outcome: c.outcome, outcomeDetail: c.outcomeDetail,
      totalTurns: c.totalTurns, metadata: c.metadata
    }))
  });
});

app.get("/api/admin/conversations/:id", requireAdmin, (req, res) => {
  const conv = recorder.getAllConversations().find(c => c.id === req.params.id);
  if (!conv) return res.status(404).json({ error: "Conversation not found" });
  const ws = cm.getSessionState(conv.sessionId);
  res.json({ conversation: conv, currentState: ws });
});

app.get("/api/admin/conversations/:id/replay", requireAdmin, (req, res) => {
  const conv = recorder.getAllConversations().find(c => c.id === req.params.id);
  if (!conv) return res.status(404).json({ error: "Conversation not found" });
  res.json({
    id: conv.id,
    turns: conv.turns.map(t => ({
      index: t.index,
      userMessage: t.userMessage,
      aiResponse: t.aiResponse,
      intent: t.intent,
      confidence: t.confidence,
      entities: t.entities,
      activeWorkflow: t.activeWorkflow,
      workflowStep: t.workflowStep,
      stepError: t.stepError,
      collected: t.collected
    }))
  });
});

app.get("/api/admin/conversations/export/:format", requireAdmin, (req, res) => {
  const format = req.params.format === "csv" ? "csv" : "json";
  const data = recorder.exportConversations(format);
  const ext = format === "csv" ? "csv" : "json";
  res.setHeader("Content-Type", format === "csv" ? "text/csv" : "application/json");
  res.setHeader("Content-Disposition", `attachment; filename="conversations.${ext}"`);
  res.send(data);
});

app.get("/api/admin/analytics", requireAdmin, (req, res) => {
  const analytics = recorder.computeAnalytics();
  res.json(analytics);
});

app.get("/api/admin/status", requireAdmin, (req, res) => {
  const sessions = cm.getSessionState ? Array.from(sessionMap.keys()).length : 0;
  res.json({
    uptime: process.uptime(),
    memoryUsage: process.memoryUsage(),
    activeSessions: sessions,
    conversations: recorder.getAllConversations().length,
    nodeVersion: process.version,
    environment: IS_PRODUCTION ? "production" : "development"
  });
});

app.post("/api/fuzzer/run", requireAdmin, async (req, res) => {
  if (fuzzerCampaign && fuzzerCampaign.status === "running") {
    return res.status(409).json({ error: "Fuzzer is already running", status: "running" });
  }
  const { personaIds, conversationsPerPersona, maxTurnsPerConversation } = req.body || {};
  fuzzerCampaign = createFuzzerCampaign({
    personaIds: personaIds || undefined,
    conversationsPerPersona: Math.min(conversationsPerPersona || 3, 20),
    maxTurnsPerConversation: Math.min(maxTurnsPerConversation || 40, 100),
    demoData
  });
  res.json({ status: "started", total: fuzzerCampaign.progress.total, message: "Fuzzer campaign started" });
  try {
    const result = await fuzzerCampaign.run();
    logger.info({ totalConversations: result.summary?.totalConversations, withFailures: result.summary?.conversationsWithFailures, totalFailures: result.summary?.totalFailures }, "Fuzzer campaign completed");
  } catch (err) {
    logger.error({ err: err.message }, "Fuzzer campaign failed");
  }
});

app.get("/api/fuzzer/status", requireAdmin, (req, res) => {
  if (!fuzzerCampaign) return res.json({ status: "idle" });
  res.json({
    status: fuzzerCampaign.status,
    progress: fuzzerCampaign.progress,
    errors: fuzzerCampaign.errors?.slice(0, 10) || [],
    startedAt: fuzzerCampaign.startedAt,
    completedAt: fuzzerCampaign.completedAt
  });
});

app.get("/api/fuzzer/results", requireAdmin, (req, res) => {
  if (!fuzzerCampaign || fuzzerCampaign.status !== "completed") {
    return res.status(400).json({ error: "No completed fuzzer results available" });
  }
  const results = fuzzerCampaign.getResults();
  res.json({
    status: results.status,
    summary: results.report?.summary || null,
    outcomeDistribution: results.report?.outcomeDistribution || {},
    personaPerformance: results.report?.personaPerformance || [],
    failureTypes: (results.report?.failureTypes || []).slice(0, 20),
    severitySummary: results.report?.severitySummary || {},
    completionBreakdown: results.report?.completionBreakdown || {},
    rootCauses: (results.report?.rootCauses || []).slice(0, 20),
    topFailuresDetail: (results.report?.topFailuresDetail || []).slice(0, 10),
    sampleTranscripts: (results.report?.sampleTranscripts || []).slice(0, 5),
    regressionTestCount: results.regressionTests?.report?.totalTests || 0,
    errorCount: results.errors?.length || 0,
    conversations: results.conversations?.map(c => ({
      personaId: c.personaId, outcome: c.outcome, turnCount: c.turnCount,
      failureCount: (c.failures || []).length,
      topFailures: (c.failures || []).slice(0, 3).map(f => ({ type: f.type, severity: f.severity, detail: f.detail?.slice(0, 100) })),
      startedAt: c.startedAt
    })) || []
  });
});

app.get("/api/fuzzer/report", requireAdmin, (req, res) => {
  if (!fuzzerCampaign || !fuzzerCampaign.report) {
    return res.status(400).json({ error: "No fuzzer report available" });
  }
  res.json(fuzzerCampaign.report);
});

app.get("/api/fuzzer/regression-tests", requireAdmin, (req, res) => {
  if (!fuzzerCampaign || !fuzzerCampaign.regressionTests) {
    return res.status(400).json({ error: "No regression tests available" });
  }
  res.json(fuzzerCampaign.regressionTests.report);
});

app.get("/api/health", (req, res) => {
  // Public liveness probe: keep the payload minimal (no pid/memory/session
  // internals). Detailed status lives behind the token at /api/admin/status.
  res.json({
    status: "ok",
    uptime: process.uptime(),
    environment: IS_PRODUCTION ? "production" : "development"
  });
});

app.post("/api/fuzzer/stop", requireAdmin, (req, res) => {
  if (fuzzerCampaign && fuzzerCampaign.status === "running") {
    fuzzerCampaign.stop();
    res.json({ status: "stopped" });
  } else {
    res.json({ status: "no_running_campaign" });
  }
});

// Public widget snippet lookup by subdomain (used by client install page).
// Registered BEFORE the agency router so it stays public while every other
// /api/agency/* route requires the admin token. Only the snippet fields are
// returned - never the full tenant row.
const agencyDeployment = require("./lib/agency/deployment");
app.get("/api/agency/widget/:subdomain", (req, res) => {
  const widget = agencyDeployment.getWidgetBySubdomain(req.params.subdomain);
  if (!widget) return res.status(404).json({ error: "Tenant not found" });
  res.json({ subdomain: widget.subdomain, brandName: widget.brandName, snippet: widget.snippet });
});

app.use("/api/agency", agencyRoutes);

// Contact / demo-request intake (persists into CRM as a lead)
const crm = require("./lib/agency/client-crm");
app.post("/api/contact", publicWriteLimiter, (req, res) => {
  const { name, email, phone, industry, website, message } = req.body || {};
  if (!name || !email) return res.status(400).json({ error: "Name and email are required" });
  let lead = null;
  try {
    lead = crm.create({ name, email, phone, industry, website, status: "lead", source: "inbound", notes: message || "" });
  } catch (err) {
    logger.error({ err: err.message }, "Failed to persist contact lead");
    return res.status(502).json({ ok: false, error: "We could not save your request. Please try again." });
  }
  if (!lead) {
    logger.error({ industry }, "Contact lead was not persisted");
    return res.status(502).json({ ok: false, error: "We could not save your request. Please try again." });
  }
  logger.info({ industry, leadId: lead.id }, "Demo request received");
  res.json({ ok: true, message: "Thanks! Our team will reach out within one business day." });
});

// Demo data is opt-in only: seeding must not happen just because NODE_ENV
// is unset (the previous default-on behaviour).
if (process.env.AGENCY_SEED === "true") {
  try {
    demoSeed.seedIfEmpty();
  } catch (err) {
    logger.error({ err: err.message }, "Demo seed failed");
  }
}

// Serve documentation and sales markdown (project-root dirs, with optional download)
function serveMarkdown(dir) {
  return (req, res) => {
    const file = req.params.file;
    if (!/^[a-z0-9-]+\.md$/i.test(file)) return res.status(400).json({ error: "Invalid file" });
    const filePath = path.join(__dirname, dir, file);
    if (!fs.existsSync(filePath)) return res.status(404).json({ error: "Not found" });
    if (req.query.download) res.setHeader("Content-Disposition", `attachment; filename="${file}"`);
    res.setHeader("Content-Type", "text/markdown; charset=utf-8");
    res.sendFile(filePath);
  };
}
// Internal markdown (admin/deployment guides, sales material) requires the
// admin token; only the customer-facing trust page stays public.
const PUBLIC_MARKDOWN = new Set(["trust-page-customer-facing.md"]);
function guardMarkdown(req, res, next) {
  if (PUBLIC_MARKDOWN.has(req.params.file)) return next();
  return requireAdmin(req, res, next);
}
app.get("/docs/:file", guardMarkdown, serveMarkdown("docs"));
app.get("/sales/:file", guardMarkdown, serveMarkdown("sales"));


app.use(express.static(path.join(__dirname, "frontend", "dist"), { index: false }));

// Legacy routes — serve the React SPA (client-side routing handles the rest)
const spaIndex = path.join(__dirname, "frontend", "dist", "index.html");
app.get("/landing", (req, res) => res.sendFile(spaIndex));
app.get("/industries", (req, res) => res.sendFile(spaIndex));
app.get("/install", (req, res) => res.sendFile(spaIndex));
app.get("/demo", (req, res) => res.sendFile(spaIndex));
app.get("/sales", (req, res) => res.sendFile(spaIndex));
app.get("/docs", (req, res) => res.sendFile(spaIndex));
app.get("/admin", (req, res) => res.sendFile(spaIndex));
app.get("/", (req, res) => res.sendFile(spaIndex));

// All other non-API routes → React SPA catch-all
app.get("*", (req, res) => {
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "Not found" });
  res.sendFile(spaIndex);
});

// Body-parser errors (oversized or malformed payloads) as JSON, no stacks.
// eslint-disable-next-line no-unused-vars
app.use((err, req, res, next) => {
  if (err && err.type === "entity.too.large") {
    return res.status(413).json({ error: "Request body too large" });
  }
  if (err && (err.type === "entity.parse.failed" || err instanceof SyntaxError)) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  logger.error({ err: err && err.message }, "Unhandled error");
  return res.status(500).json({ error: "Internal server error" });
});

warnIfUnconfigured(logger);

const httpServer = app.listen(PORT, () => {
  logger.info({ port: PORT, env: IS_PRODUCTION ? "production" : "development" }, `AI Lead Platform - Demo Mode running at http://localhost:${PORT}`);
});

// Ops 2153: graceful shutdown — this server previously had no signal
// handler, so a deploy stop (SIGTERM) cut in-flight requests and left
// both SQLite WALs (agency.db, website-scanner.sqlite) un-checkpointed.
// Drain HTTP, then close both stores best-effort (one throwing close
// must not strand the other); force-exit if the drain hangs.
const agencyDb = require("./lib/agency/db");
const { closeDefaultScannerService } = require("./lib/website-scanner");
const { closeSqliteStoresBestEffort } = require("./lib/sqlite-wal");
let shuttingDown = false;
function shutdown(signal) {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info({ signal }, "Shutting down gracefully");
  let storesClosed = false;
  const closeStores = () => {
    if (storesClosed) return;
    storesClosed = true;
    closeSqliteStoresBestEffort(
      [
        { name: "agency", close: () => agencyDb.close() },
        { name: "website-scanner", close: () => closeDefaultScannerService() },
      ],
      (name, err) => logger.error({ err: err && err.message, store: name }, "SQLite store close failed during shutdown"),
    );
  };
  const forceExit = setTimeout(() => {
    logger.info("Forcing shutdown");
    closeStores();
    process.exit(1);
  }, 10000);
  if (forceExit.unref) forceExit.unref();
  httpServer.close(() => {
    clearTimeout(forceExit);
    closeStores();
    logger.info("HTTP server closed");
    process.exit(0);
  });
  if (typeof httpServer.closeIdleConnections === "function") {
    httpServer.closeIdleConnections();
  }
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
