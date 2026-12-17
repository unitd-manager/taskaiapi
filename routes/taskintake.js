// routes/taskintake.js — mounted in App.js as:  app.use("/taskintake", require("./routes/taskintake.js"));
//
//  CRM (logged-in user, JWT from /api login)      n8n (header X-Intake-Key)           Email buttons (signed links)
//  POST /chat  /form  /template  /audit           POST /email-in                      GET|POST /email/approve/:id/:sig
//  GET  /options /templates /requests /request/:id GET  /outbox/pending               GET|POST /email/reject/:id/:sig
//  POST /request/:id/edit|approve|reject          POST /outbox/:id/result             GET|POST /email/respond/:taskId/:action/:sig
//  POST /task/:id/respond  GET /dashboard          POST /jobs/follow-up|daily-report   GET|POST /email/respond-all/:reqId/:empId/:sig
//  GET|POST /skills  /managers  /clients (+ /clients/:id/invite)
//  SEO CLIENTS (header X-Client-Token, link from the invite mail)   GET /portal  (the client web page)
//  GET /client/me  /client/requests  /client/request/:id    POST /client/chat  /form  /template  /audit
//  POST /client/request/:id/edit  /client/request/:id/submit
const path = require('path');
const express = require('express');
const jwt = require('jsonwebtoken');
const fileUpload = require('express-fileupload');
const S = require('../services/taskService');
const M = require('../services/mailTemplates');
const I = require('../services/insights');
const A = require('../services/auditParser');
const { SEO_TYPES, TYPE_ORDER } = require('../services/taskCatalog');

const router = express.Router();
router.use(express.json({ limit: '10mb' }));
router.use(express.urlencoded({ extended: true }));
router.use((req, res, next) => { if (!req.body) req.body = {}; next(); });   // Express 5: body is undefined when a POST has no payload

const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch((e) => {
  if (!e.status) console.error('[taskintake]', e);
  res.status(e.status || 500).send({ msg: 'failed', data: e.status ? e.message : (process.env.NODE_ENV === 'production' ? 'Server error' : e.message) });
});
const ok = (res, data) => res.status(200).send({ msg: 'Success', data });
const httpErr = (status, message) => { const e = new Error(message); e.status = status; return e; };

/* ---------- auth ---------- */
const requireLogin = wrap(async (req, res, next) => {
  const token = ((req.headers.authorization || '').split(' ')[1]) || '';
  let decoded; try { decoded = jwt.verify(token, process.env.JWT_SECRET || 'smartcon'); } catch (e) { throw httpErr(401, 'Your session is not valid'); }
  req.user = await S.userFromToken(decoded);
  if (!req.user) throw httpErr(401, 'User not found');
  next();
});
const requireKey = (req, res, next) => {
  const key = process.env.INTAKE_API_KEY;
  if (!key) return res.status(503).send({ msg: 'failed', data: 'INTAKE_API_KEY is not configured' });
  if (req.headers['x-intake-key'] !== key) return res.status(401).send({ msg: 'failed', data: 'Bad key' });
  return next();
};
// If nobody is registered in task_manager yet, every logged-in user may create/approve; once managers exist only they can.
const canManage = async (user) => {
  const m = await S.managers(); if (!m.length) return true;
  return m.some((x) => x.email.toLowerCase() === String(user.email || '').toLowerCase());
};
const requireManager = wrap(async (req, res, next) => { if (!(await canManage(req.user))) throw httpErr(403, 'Only task managers can do this'); next(); });
const mgr = [requireLogin, requireManager];

/* ---------- CRM: options & lists ---------- */
router.get('/options', requireLogin, wrap(async (req, res) => {
  const people = await S.loadPeople(new Date().toISOString().slice(0, 10));
  ok(res, {
    seo_types: TYPE_ORDER.map((k) => ({ key: k, label: SEO_TYPES[k].label, tasks: SEO_TYPES[k].tasks.length, hours: SEO_TYPES[k].tasks.reduce((a, t) => a + t.hours, 0) })),
    priorities: ['High', 'Medium', 'Low'], people: people.map((p) => ({ id: p.id, name: p.name, skills: p.skills, load_hours: p.load_hours })),
    can_manage: await canManage(req.user), user: { name: req.user.name, email: req.user.email },
  });
}));
router.get('/templates', requireLogin, wrap(async (req, res) => ok(res, await S.listTemplates())));
router.get('/requests', requireLogin, wrap(async (req, res) => {
  ok(res, await S.q(`SELECT id, source, status, site_url, requested_by_name, project_id, created_at, missing_fields FROM task_request ORDER BY id DESC LIMIT ?`, [Math.min(Number(req.query.limit) || 25, 100)]));
}));
router.get('/request/:id', requireLogin, wrap(async (req, res) => {
  const r = await S.getRequest(Number(req.params.id)); if (!r) throw httpErr(404, 'Request not found');
  ok(res, { request: { id: r.id, source: r.source, status: r.status, site_url: r.site_url, project_id: r.project_id, missing_fields: r.missing_fields, brief: r.brief, requested_by_name: r.requested_by_name }, plan: r.plan, messages: await S.getMessages(r.id) });
}));

/* ---------- CRM: the five ways in ---------- */
router.post('/chat', mgr, wrap(async (req, res) => {
  const message = String(req.body.message || '').trim(); if (!message) throw httpErr(400, 'message is required');
  ok(res, await S.chat({ request_id: req.body.request_id ? Number(req.body.request_id) : null, message: message.slice(0, 4000), user: req.user }));
}));
router.post('/form', mgr, wrap(async (req, res) => ok(res, await S.form({ body: req.body, user: req.user }))));
router.post('/template', mgr, wrap(async (req, res) => ok(res, await S.fromTemplate({ body: req.body, user: req.user }))));
async function readAudit(req) {
  const f = req.files && (req.files.file || req.files.audit); if (!f) throw httpErr(400, 'Attach the audit as form field "file" (CSV or PDF)');
  const name = f.name || 'audit'; let findings = []; let via = 'csv';
  if (/\.(csv|tsv|txt)$/i.test(name) && !/\.pdf$/i.test(name)) {
    try { findings = A.findingsFromCsv(f.data.toString('utf8')); } catch (e) { throw httpErr(400, e.message); }
  } else if (/\.pdf$/i.test(name)) {
    let text = ''; try { text = (await require('pdf-parse')(f.data)).text; } catch (e) { throw httpErr(400, 'Could not read this PDF (install pdf-parse, or upload the audit as CSV)'); }
    findings = A.findingsFromText(text); via = 'pdf';
    if (!findings.length) throw httpErr(400, 'No findings could be detected in this PDF. A CSV export of the audit works best.');
  } else throw httpErr(400, 'Upload a .csv or .pdf file');
  if (!findings.length) throw httpErr(400, 'No findings found in the file');
  return { findings, name, via };
}
const upload = fileUpload({ limits: { fileSize: 10 * 1024 * 1024 }, abortOnLimit: true });
router.post('/audit', mgr, upload, wrap(async (req, res) => {
  const a = await readAudit(req);
  const out = await S.fromAudit({ findings: a.findings, body: req.body, user: req.user, filename: a.name });
  ok(res, { ...out, parsed_from: a.via, findings: a.findings.length });
}));

/* ---------- CRM: edit / approve / reject ---------- */
router.post('/request/:id/edit', mgr, wrap(async (req, res) => { const r = await S.editRequest(Number(req.params.id), req.body || {}); ok(res, { request_id: r.request.id, status: r.request.status, missing: r.missing, plan: r.plan }); }));
router.post('/request/:id/approve', mgr, wrap(async (req, res) => ok(res, await S.approveRequest(Number(req.params.id), req.user.name))));
router.post('/request/:id/reject', mgr, wrap(async (req, res) => { const done = await S.rejectRequest(Number(req.params.id), req.user.name, req.body && req.body.reason); if (!done) throw httpErr(409, 'Request can no longer be rejected'); ok(res, { rejected: true }); }));
router.post('/task/:id/respond', requireLogin, wrap(async (req, res) => ok(res, await S.respondToTask(Number(req.params.id), String(req.body.action), req.body.note, req.user.name))));
router.get('/dash', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'dashboard.html')));   // manager dashboard page (open it with the link from dashlink.js)
router.get('/dash-link', mgr, wrap(async (req, res) => ok(res, { url: `${(process.env.PUBLIC_API_BASE || '').replace(/\/$/, '')}/taskintake/dash#t=${S.dashToken(1)}` })));   // CRM menu: logged-in manager gets a 1-day dashboard link
const dashAuth = (req) => { if (!S.dashOk(req.headers['x-dash-token'])) throw httpErr(401, 'Dashboard link expired or invalid'); };
router.get('/dash/data', wrap(async (req, res) => {
  dashAuth(req); const d = await S.dashboardData(req.query);
  try {
    d.insights = await I.dashboardInsights();
    const LBL = { available: 'Available', busy: 'Busy', overloaded: 'Overloaded', on_leave: 'On leave' };   // flat keys used by the dashboard, tests and the CRM
    d.team = d.insights.workload.map((w) => ({ ...w, status: LBL[w.status] || w.status, utilisation: w.utilisation, open_hours: w.open_hours, active_tasks: w.active_tasks }));
    d.upcoming = d.insights.upcoming; d.milestones = d.insights.milestones; d.performance = d.insights.performance;
  } catch (e) { console.error('[insights]', e.message); d.insights = null; }
  ok(res, d);
}));
router.get('/dash/risk', wrap(async (req, res) => { dashAuth(req); ok(res, await I.riskView()); }));   // which projects are at risk and why, bottlenecks, advice
router.post('/dash/ask', wrap(async (req, res) => { dashAuth(req); ok(res, await I.ask(req.body && req.body.question)); }));   // dashboard "Ask the AI project manager" box

/* ---------- management: workload, timeline, risks, AI project manager ---------- */
router.get('/workload', requireLogin, wrap(async (req, res) => ok(res, (await I.snapshot()).workload.map(({ skills, leave, ...w }) => ({ ...w, skills, leave })))));        // available | busy | overloaded | on_leave
router.get('/timeline/:projectId', requireLogin, wrap(async (req, res) => ok(res, await I.timeline(Number(req.params.projectId)))));                                         // milestones, dependencies, critical path, forecast
router.get('/risks', requireLogin, wrap(async (req, res) => { const s = await I.snapshot(); ok(res, { risks: s.risks, projects: s.projects, bottlenecks: s.bottlenecks, recommendations: s.recommendations }); }));
router.get('/performance', requireLogin, wrap(async (req, res) => ok(res, await I.performance())));
router.get('/ai/summary', requireLogin, wrap(async (req, res) => ok(res, await I.aiSummary())));
router.post('/ai/ask', requireLogin, wrap(async (req, res) => ok(res, await I.ask(req.body && req.body.question))));
router.post('/request/:id/progress-report', mgr, wrap(async (req, res) => ok(res, await I.sendRequestReport(Number(req.params.id)))));   // manager mails the client a progress report for one request
router.post('/ai/reassign', mgr, wrap(async (req, res) => ok(res, await I.reassignTask(Number(req.body.task_id), Number(req.body.employee_id), req.user.name))));   // apply a recommendation

/* ---------- client progress reports and monthly SEO metrics ---------- */
router.get('/client-report/:clientId', mgr, wrap(async (req, res) => ok(res, await I.clientReportData(Number(req.params.clientId), req.query.kind === 'weekly' ? 'weekly' : 'monthly'))));   // preview
router.post('/client-reports/send', mgr, wrap(async (req, res) => ok(res, await I.sendClientReport(Number(req.body.client_id), req.body.kind === 'weekly' ? 'weekly' : 'monthly', new Date(), true))));
router.post('/report-metrics', mgr, wrap(async (req, res) => {   // e.g. {client_id, period:"2026-12", metrics:[{label:"Organic sessions", value:"4,210", previous:"3,900"}]}
  const b = req.body || {}; if (!Number(b.client_id) || !/^\d{4}-\d{2}$/.test(String(b.period || '')) || !Array.isArray(b.metrics)) throw httpErr(400, 'client_id, period (YYYY-MM) and metrics[] are required');
  for (const m of b.metrics.slice(0, 20)) { if (!m.label || m.value == null) continue;
    await S.q('INSERT INTO task_report_metric (client_id, project_id, period, label, value, previous) VALUES (?,?,?,?,?,?) ON DUPLICATE KEY UPDATE value = VALUES(value), previous = VALUES(previous)', [Number(b.client_id), b.project_id || null, b.period, String(m.label).slice(0, 80), String(m.value).slice(0, 40), m.previous == null ? null : String(m.previous).slice(0, 40)]); }
  ok(res, { saved: true });
}));
router.get('/report-metrics', mgr, wrap(async (req, res) => ok(res, await S.q('SELECT client_id, period, label, value, previous FROM task_report_metric WHERE client_id = ? ORDER BY period DESC, id', [Number(req.query.client_id)]))));
router.post('/jobs/client-reports', requireKey, wrap(async (req, res) => ok(res, await I.runClientReports(req.body && req.body.kind === 'weekly' ? 'weekly' : 'monthly'))));
router.get('/dashboard', requireLogin, wrap(async (req, res) => ok(res, await S.reportData())));

/* ---------- CRM: admin (skills used for employee selection, managers allowed to create by email) ---------- */
router.get('/skills', mgr, wrap(async (req, res) => ok(res, await S.q('SELECT employee_id, skill, level FROM employee_skill ORDER BY employee_id, skill'))));
router.post('/skills', mgr, wrap(async (req, res) => {
  const { employee_id, skill, level } = req.body; if (!TYPE_ORDER.includes(skill)) throw httpErr(400, 'skill must be one of ' + TYPE_ORDER.join(', '));
  if (!level) await S.q('DELETE FROM employee_skill WHERE employee_id = ? AND skill = ?', [employee_id, skill]);
  else await S.q('INSERT INTO employee_skill (employee_id, skill, level) VALUES (?,?,?) ON DUPLICATE KEY UPDATE level = VALUES(level)', [employee_id, skill, Math.max(1, Math.min(5, Number(level)))]);
  ok(res, { saved: true });
}));
router.get('/managers', mgr, wrap(async (req, res) => ok(res, await S.q('SELECT id, email, name, employee_id, active FROM task_manager ORDER BY id'))));
router.post('/managers', mgr, wrap(async (req, res) => {
  const email = String(req.body.email || '').trim().toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(email)) throw httpErr(400, 'valid email required');
  await S.q('INSERT INTO task_manager (email, name, employee_id, active) VALUES (?,?,?,?) ON DUPLICATE KEY UPDATE name = VALUES(name), employee_id = VALUES(employee_id), active = VALUES(active)',
    [email, req.body.name || null, req.body.employee_id || null, req.body.active === 0 ? 0 : 1]);
  ok(res, { saved: true });
}));

/* ---------- SEO clients (customers): same five ways, own login-free portal ---------- */
const requireClient = wrap(async (req, res, next) => {
  const token = req.headers['x-client-token'] || ''; req.client = await S.clientFromToken(token);
  if (!req.client) throw httpErr(401, 'Your portal link is not valid any more. Please ask your account manager for a new one.');
  next();
});
const CL = [requireClient];
const ownRequest = async (req) => { const r = await S.getRequest(Number(req.params.id)); if (!r || r.client_id !== req.client.client_id) throw httpErr(404, 'Request not found'); return r; };
const clientReply = (out) => { const { plan, ...rest } = out; return { ...rest, plan: S.clientPlanView(plan) }; };

router.get('/portal', (req, res) => res.sendFile(path.join(__dirname, '..', 'public', 'client-portal.html')));
router.get('/client/me', CL, wrap(async (req, res) => ok(res, {
  client: { name: req.client.name, email: req.client.email, company: req.client.company },
  seo_types: TYPE_ORDER.map((k) => ({ key: k, label: SEO_TYPES[k].label })), priorities: ['High', 'Medium', 'Low'],
  templates: (await S.listTemplates()).map((t) => ({ code: t.code, name: t.name, description: t.description })),
  mailbox: process.env.INTAKE_MAILBOX || null, ai_search: require('../services/llm').enabled() ? 'ai' : 'keywords', custom_types: (await S.customTypes()).map((c) => ({ code: c.code, label: c.label, hours: Number(c.hours) })),
  sites: String(req.client.client.site_urls || '').split(',').map((x) => x.trim()).filter(Boolean),
})));
router.get('/client/report/:id', CL, wrap(async (req, res) => { const r = await ownRequest(req); ok(res, await I.requestReport(r.id)); }));   // progress of one request inside the portal
router.get('/client/report', CL, wrap(async (req, res) => ok(res, await I.clientReportData(req.client.client_id, req.query.kind === 'weekly' ? 'weekly' : 'monthly'))));   // same report inside the client portal
router.get('/client/requests', CL, wrap(async (req, res) => ok(res, await S.q('SELECT id, source, status, site_url, created_at, submitted_at FROM task_request WHERE client_id = ? ORDER BY id DESC LIMIT 30', [req.client.client_id]))));
router.get('/client/request/:id', CL, wrap(async (req, res) => {
  const r = await ownRequest(req);
  const progress = r.project_id ? (await S.q("SELECT COUNT(*) total, SUM(status='Completed') done FROM project_task WHERE project_id = ? AND parent_task_id IS NULL", [r.project_id]))[0] : null;
  ok(res, { request: { id: r.id, source: r.source, status: r.status, site_url: r.site_url, missing_fields: r.missing_fields, reject_reason: r.reject_reason }, plan: S.clientPlanView(r.plan), progress,
    messages: (await S.getMessages(r.id)).map((m) => ({ role: m.role, content: m.content })) });
}));
router.post('/client/chat', CL, wrap(async (req, res) => {
  const message = String(req.body.message || '').trim(); if (!message) throw httpErr(400, 'message is required');
  ok(res, clientReply(await S.chat({ request_id: req.body.request_id ? Number(req.body.request_id) : null, message: message.slice(0, 2000), user: req.client })));
}));
const suggestCount = new Map();   // simple per-client daily cap for LLM calls
router.post('/client/suggest', CL, wrap(async (req, res) => {
  const key = `${req.client.client_id}:${new Date().toISOString().slice(0, 10)}`; const n = (suggestCount.get(key) || 0) + 1; suggestCount.set(key, n);
  if (n > Number(process.env.CLIENT_SUGGEST_LIMIT || 40)) throw httpErr(429, 'Search limit reached for today. Please use the form or contact your account manager.');
  ok(res, await S.suggest({ text: String(req.body.text || '').slice(0, 1500) }));
}));
router.post('/client/form', CL, wrap(async (req, res) => ok(res, clientReply(await S.form({ body: req.body, user: req.client })))));
router.post('/client/template', CL, wrap(async (req, res) => ok(res, clientReply(await S.fromTemplate({ body: req.body, user: req.client })))));
router.post('/client/audit', CL, upload, wrap(async (req, res) => {
  const a = await readAudit(req);
  ok(res, { ...clientReply(await S.fromAudit({ findings: a.findings, body: req.body, user: req.client, filename: a.name })), findings: a.findings.length });
}));
router.post('/client/request/:id/edit', CL, wrap(async (req, res) => {   // clients may only change deadline, priority and notes
  const r = await ownRequest(req); if (!['draft', 'needs_info', 'preview'].includes(r.status)) throw httpErr(409, `Request is already ${r.status}`);
  const b = req.body || {}; const out = await S.editRequest(r.id, { deadline: b.deadline, priority: ['High', 'Medium', 'Low'].includes(b.priority) ? b.priority : undefined, notes: b.notes ? String(b.notes).slice(0, 1000) : undefined });
  ok(res, { request_id: r.id, status: out.request.status, missing: out.missing, plan: S.clientPlanView(out.plan) });
}));
router.post('/client/request/:id/submit', CL, wrap(async (req, res) => { const r = await ownRequest(req); ok(res, await S.submitRequest(r.id, req.client.client)); }));

/* ---------- CRM admin: clients (who may use the portal / email-in) ---------- */
router.get('/clients', mgr, wrap(async (req, res) => ok(res, await S.q('SELECT id, email, name, company, customer_id, site_urls, auto_approve, active, created_at FROM task_client ORDER BY id DESC'))));
router.post('/suggest', mgr, wrap(async (req, res) => ok(res, await S.suggest({ text: String(req.body.text || '').slice(0, 1500) }))));
router.get('/custom-types', mgr, wrap(async (req, res) => ok(res, await S.customTypes())));
router.post('/custom-types', mgr, wrap(async (req, res) => ok(res, await S.saveCustomType(req.body || {}, req.user.name))));
router.post('/clients', mgr, wrap(async (req, res) => {
  const b = req.body || {}; const email = String(b.email || '').trim().toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(email)) throw httpErr(400, 'valid email required');
  await S.q(`INSERT INTO task_client (email, name, company, customer_id, site_urls, auto_approve, active) VALUES (?,?,?,?,?,?,?)
    ON DUPLICATE KEY UPDATE name = VALUES(name), company = VALUES(company), customer_id = VALUES(customer_id), site_urls = VALUES(site_urls), auto_approve = VALUES(auto_approve), active = VALUES(active)`,
    [email, b.name || null, b.company || null, b.customer_id || null, b.site_urls || null, b.auto_approve ? 1 : 0, b.active === 0 ? 0 : 1]);
  const [c] = await S.q('SELECT * FROM task_client WHERE email = ?', [email]);
  if (b.send_invite !== false && c.active) await S.queueMail({ kind: 'response', to: c.email, ...M.clientInviteMail({ client: c, token: S.clientToken(c) }), dedupe_key: `invite:${c.id}:${c.token_version}` });
  await S.pingDispatcher();
  ok(res, { saved: true, id: c.id, portal_link: M.link.portal(S.clientToken(c)) });
}));
router.post('/clients/:id/invite', mgr, wrap(async (req, res) => {   // rotate = true invalidates the old link
  const id = Number(req.params.id); if (req.body && req.body.rotate) await S.q('UPDATE task_client SET token_version = token_version + 1 WHERE id = ?', [id]);
  const [c] = await S.q('SELECT * FROM task_client WHERE id = ? AND active = 1', [id]); if (!c) throw httpErr(404, 'Client not found');
  await S.queueMail({ kind: 'response', to: c.email, ...M.clientInviteMail({ client: c, token: S.clientToken(c) }), dedupe_key: `invite:${c.id}:${c.token_version}:${Date.now() >> 14}` });
  await S.pingDispatcher(); ok(res, { sent: true, portal_link: M.link.portal(S.clientToken(c)) });
}));

/* ---------- n8n ---------- */
router.post('/email-in', requireKey, wrap(async (req, res) => ok(res, await S.emailIn({ from: req.body.from, subject: req.body.subject, text: req.body.text, message_id: req.body.message_id, auth_results: req.body.auth_results }))));
router.get('/outbox/pending', requireKey, wrap(async (req, res) => ok(res, await S.claimOutbox(Number(req.query.limit) || 20))));
router.post('/outbox/:id/result', requireKey, wrap(async (req, res) => { await S.markOutbox(Number(req.params.id), !!req.body.ok, req.body.error); ok(res, { saved: true }); }));
router.post('/jobs/follow-up', requireKey, wrap(async (req, res) => ok(res, await S.runFollowUp())));
router.post('/jobs/daily-report', requireKey, wrap(async (req, res) => ok(res, await S.runDailyReport())));

/* ---------- Email buttons (signed links; GET only shows a confirm page so mail scanners cannot trigger actions) ---------- */
const html = (res, status, title, body) => res.status(status).type('html').send(M.page(title, body));
const confirmForm = (label, color, extra = '') => `<form method="POST">${extra}<button style="background:${color};color:#fff;border:0;border-radius:6px;padding:11px 20px;font-size:14px;font-weight:700;cursor:pointer">${M.esc(label)}</button></form>`;
const noteBox = (ph) => `<textarea name="note" rows="4" placeholder="${M.esc(ph)}" style="width:100%;box-sizing:border-box;margin:6px 0 12px;padding:8px;border:1px solid #ccd3da;border-radius:6px;font-family:inherit"></textarea>`;
const pageErr = (res, e) => html(res, e.status || 500, e.status === 409 ? 'Already handled' : 'Something went wrong', `<p>${M.esc(e.status ? e.message : 'Please open the CRM instead.')}</p>`);

for (const kind of ['approve', 'reject']) {
  router.get(`/email/${kind}/:id/:sig`, (req, res) => {
    if (!M.verify(`${kind}:${req.params.id}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
    return html(res, 200, kind === 'approve' ? 'Approve & assign?' : 'Reject this request?', `<p>Request <b>#${M.esc(req.params.id)}</b></p>${confirmForm(kind === 'approve' ? 'Yes, approve & assign' : 'Yes, reject', kind === 'approve' ? '#2e7d32' : '#c62828', kind === 'reject' ? noteBox('Reason (emailed to the client if this is a client request)') : '')}`);
  });
  router.post(`/email/${kind}/:id/:sig`, async (req, res) => {
    if (!M.verify(`${kind}:${req.params.id}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
    try {
      const id = Number(req.params.id); const r = await S.getRequest(id); const who = (r && r.requested_by_type !== 'client' && r.requested_by_name) || 'Manager (email)';
      if (kind === 'approve') { const out = await S.approveRequest(id, who); return html(res, 200, 'Approved', `<p>The project was created and the team is being notified by email.</p><p><a href="${M.esc(M.link.crmProject(out.project_id))}">Open project in CRM</a></p>`); }
      if (!(await S.rejectRequest(id, who, String(req.body.note || '').slice(0, 500) || null))) throw httpErr(409, 'This request was already handled.');
      return html(res, 200, 'Rejected', '<p>The request was rejected. Nothing was created.</p>');
    } catch (e) { return pageErr(res, e); }
  });
}

const ACTIONS = { accept: ['Accept this task?', '#2e7d32', false], reject: ['Reject this task?', '#c62828', 'Why can you not take it? (optional)'], help: ['Ask for help?', '#e08a00', 'What do you need help with?'],
  start: ['Mark as In progress?', '#1a73e8', false], done: ['Mark as completed?', '#2e7d32', false], blocked: ['Report a blocker?', '#c62828', 'What is blocking you?'] };
router.get('/email/respond/:taskId/:action/:sig', (req, res) => {
  const a = ACTIONS[req.params.action];
  if (!a || !M.verify(`task:${req.params.taskId}:${req.params.action}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
  return html(res, 200, a[0], `<p>Task <b>#${M.esc(req.params.taskId)}</b></p><form method="POST">${a[2] ? noteBox(a[2]) : ''}<button style="background:${a[1]};color:#fff;border:0;border-radius:6px;padding:11px 20px;font-size:14px;font-weight:700;cursor:pointer">Confirm</button></form>`);
});
router.post('/email/respond/:taskId/:action/:sig', async (req, res) => {
  const a = ACTIONS[req.params.action];
  if (!a || !M.verify(`task:${req.params.taskId}:${req.params.action}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
  try {
    const out = await S.respondToTask(Number(req.params.taskId), req.params.action, String(req.body.note || '').slice(0, 500) || null, null);
    return html(res, 200, 'Done', `<p>Thanks &mdash; <b>${M.esc(out.task.task_title)}</b> was updated.</p><p><a href="${M.esc(M.link.crmProject(out.project.id))}">Open in CRM</a></p>`);
  } catch (e) { return pageErr(res, e); }
});
router.get('/email/respond-all/:reqId/:empId/:sig', (req, res) => {
  if (!M.verify(`all:${req.params.reqId}:${req.params.empId}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
  return html(res, 200, 'Accept all your tasks?', `<p>Request <b>#${M.esc(req.params.reqId)}</b></p>${confirmForm('Accept all', '#2e7d32')}`);
});
router.post('/email/respond-all/:reqId/:empId/:sig', async (req, res) => {
  if (!M.verify(`all:${req.params.reqId}:${req.params.empId}`, req.params.sig)) return html(res, 403, 'Invalid link', '<p>This link is not valid.</p>');
  try {
    const tasks = await S.q("SELECT project_task_id FROM project_task WHERE request_id=? AND employee_id=? AND parent_task_id IS NULL AND response_status='awaiting'", [Number(req.params.reqId), Number(req.params.empId)]);
    for (const t of tasks) await S.respondToTask(t.project_task_id, 'accept', null, null);
    return html(res, 200, 'Accepted', `<p>${tasks.length} task${tasks.length === 1 ? '' : 's'} accepted. Thank you!</p>`);
  } catch (e) { return pageErr(res, e); }
});

module.exports = router;
