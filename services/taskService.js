// services/taskService.js — all database work for the AI Task Intake feature.
const crypto = require('crypto');
const db = require('../config/Database.js');
const P = require('./taskPlanner');
const M = require('./mailTemplates');
const { findingsToStructure } = require('./auditParser');

const pdb = db.promise();
const q = async (sql, params) => { const [rows] = await pdb.query(sql, params); return rows; };
const nowSql = (d = new Date()) => `${P.iso(d)} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
const parseJson = (s, fb) => { try { return s ? JSON.parse(s) : fb; } catch (e) { return fb; } };
const fetchFn = (...a) => (global.fetch ? global.fetch(...a) : import('node-fetch').then((m) => m.default(...a)));

/* ------------------------------- outbox ------------------------------- */
async function queueMail({ kind, to, cc = null, subject, html, request_id = null, project_task_id = null, dedupe_key = null }) {
  if (!to) return 0;
  const r = await q(
    'INSERT IGNORE INTO task_mail_outbox (kind, to_email, cc_email, subject, html, request_id, project_task_id, dedupe_key) VALUES (?,?,?,?,?,?,?,?)',
    [kind, to, cc, subject.slice(0, 255), html, request_id, project_task_id, dedupe_key ? dedupe_key.slice(0, 120) : null]);
  return r.insertId || 0;
}
async function pingDispatcher() { // optional: make n8n send immediately instead of waiting for its 1-minute poll
  const url = process.env.N8N_DISPATCH_WEBHOOK; if (!url) return;
  try { await Promise.race([fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' }), new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 3000))]); } catch (e) { /* n8n polls anyway */ }
}
async function claimOutbox(limit = 20) {
  const claim = crypto.randomBytes(8).toString('hex');
  await q(`UPDATE task_mail_outbox SET status='sending', claim=?, claimed_at=NOW(), attempts=attempts+1
           WHERE (status='queued' OR (status='sending' AND claimed_at < (NOW() - INTERVAL 10 MINUTE))) AND attempts < 4
           ORDER BY id LIMIT ?`, [claim, Number(limit)]);
  return q('SELECT id, kind, to_email, cc_email, subject, html FROM task_mail_outbox WHERE claim = ? AND status = \'sending\' ORDER BY id', [claim]);
}
async function markOutbox(id, ok, error) {
  if (ok) return q("UPDATE task_mail_outbox SET status='sent', sent_at=NOW(), error=NULL WHERE id=?", [id]);
  return q("UPDATE task_mail_outbox SET status=IF(attempts>=3,'failed','queued'), error=? WHERE id=?", [String(error || '').slice(0, 500), id]);
}

/* ------------------------------- people ------------------------------- */
async function managers() {
  const rows = await q('SELECT email, name FROM task_manager WHERE active = 1');
  const env = (process.env.MANAGER_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean).map((email) => ({ email, name: email }));
  const seen = new Set(); return [...rows, ...env].filter((m) => { const k = m.email.toLowerCase(); if (seen.has(k)) return false; seen.add(k); return true; });
}
/* ------------------------------- clients (SEO customers) ------------------------------- */
const hostKey = (u) => String(u || '').toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split(/[\/?#]/)[0];
function clientToken(c) { return `${c.id}.${c.token_version || 1}.${M.sign(`client:${c.id}:${c.token_version || 1}`)}`; }
async function clientFromToken(token) {
  const [id, ver, sig] = String(token || '').split('.');
  if (!id || !ver || !sig || !M.verify(`client:${id}:${ver}`, sig)) return null;
  const [c] = await q('SELECT * FROM task_client WHERE id = ? AND active = 1 AND token_version = ?', [Number(id), Number(ver)]);
  return c ? clientUser(c) : null;
}
const clientUser = (c) => ({ staff_id: null, name: c.name || c.company || c.email, email: c.email, employee_id: null, client_id: c.id, client: c });
async function clientByEmail(email) { const [c] = await q('SELECT * FROM task_client WHERE email = ? AND active = 1', [email]); return c || null; }
/** Clients may only ask for work on their own sites, and only a limited number of requests per day. */
async function checkClientLimits(client, brief) {
  const allowed = String(client.site_urls || '').split(',').map(hostKey).filter(Boolean);
  if (brief && brief.site_url && allowed.length && !allowed.includes(hostKey(brief.site_url))) { const e = new Error(`${hostKey(brief.site_url)} is not registered on your account. Please contact your account manager.`); e.status = 403; throw e; }
}
async function checkClientRate(client) {
  const [r] = await q('SELECT COUNT(*) n FROM task_request WHERE client_id = ? AND created_at > (NOW() - INTERVAL 1 DAY)', [client.id]);
  if (r.n >= Number(process.env.CLIENT_DAILY_LIMIT || 10)) { const e = new Error('Daily request limit reached. Please try again tomorrow or contact your account manager.'); e.status = 429; throw e; }
}
/** What a client may see of a plan: tasks and dates only - no staff names, hours or internal warnings. */
function clientPlanView(plan) {
  if (!plan) return null;
  return { project: { title: plan.project.title, site_url: plan.project.site_url, start_date: plan.project.start_date, end_date: plan.project.end_date, priority: plan.project.priority },
    summary: { milestones: plan.summary.milestones, tasks: plan.summary.tasks, finishes: plan.summary.finishes },
    milestones: plan.milestones.map((m) => ({ title: m.title, from_date: m.from_date, to_date: m.to_date, tasks: m.tasks.map((t) => ({ title: t.title, start_date: t.start_date, end_date: t.end_date, subtasks: t.subtasks.map((x) => x.title) })) })) };
}
/** Internal mail (staff names, hours, blockers) goes to managers only - never to the client who raised the request. */
async function internalRequesterEmail(requestId) {
  const [r] = await q("SELECT requested_by_email FROM task_request WHERE id=? AND requested_by_type='manager'", [requestId]);
  return r && r.requested_by_email ? r.requested_by_email : null;
}
async function clientOfRequest(requestId) {
  if (!requestId) return null;
  const [c] = await q("SELECT c.* FROM task_request r JOIN task_client c ON c.id = r.client_id WHERE r.id = ? AND r.requested_by_type = 'client'", [requestId]);
  return c || null;
}

async function loadPeople(startIso) {
  const only = (process.env.TASK_ASSIGNABLE_EMPLOYEE_IDS || '').split(',').map((s) => Number(s.trim())).filter(Boolean);
  const emps = await q(`SELECT employee_id id, COALESCE(NULLIF(TRIM(first_name),''), NULLIF(TRIM(known_as_name),''), NULLIF(TRIM(company_name),''), CONCAT('Employee ', employee_id)) name, TRIM(email) email
    FROM employee WHERE email IS NOT NULL AND TRIM(email) <> '' AND COALESCE(member_status,'') NOT IN ('Inactive','Resigned','Terminated','Left') AND COALESCE(published,1) <> 0
    ${only.length ? `AND employee_id IN (${only.join(',')})` : ''}`);
  if (!emps.length) return [];
  const skills = await q('SELECT employee_id, skill, level FROM employee_skill');
  const load = await q(`SELECT employee_id, SUM(estimated_hours) h FROM project_task
    WHERE parent_task_id IS NULL AND employee_id IS NOT NULL AND COALESCE(status,'') NOT IN ('Completed','Cancelled') AND end_date >= ? GROUP BY employee_id`, [startIso]);
  const leave = await q(`SELECT employee_id, from_date, to_date FROM empleave WHERE status IN ('Approved','Applied') AND to_date >= ?`, [startIso]).catch(() => []);
  return emps.map((e) => ({
    ...e,
    skills: Object.fromEntries(skills.filter((s) => s.employee_id === e.id).map((s) => [s.skill, s.level])),
    load_hours: Number((load.find((l) => l.employee_id === e.id) || {}).h || 0),
    leave: leave.filter((l) => l.employee_id === e.id && l.from_date).map((l) => ({ from: String(l.from_date).slice(0, 10), to: String(l.to_date || l.from_date).slice(0, 10) })),
  }));
}
async function userFromToken(decoded) { // JWT payload = { id: staff_id } (see routes/auth.js)
  if (!decoded || !decoded.id) return null;
  const [s] = await q('SELECT staff_id, COALESCE(NULLIF(TRIM(first_name),\'\'), name) name, email FROM staff WHERE staff_id = ?', [decoded.id]);
  if (!s) return null;
  const [e] = s.email ? await q('SELECT employee_id FROM employee WHERE email = ? LIMIT 1', [s.email]) : [];
  return { staff_id: s.staff_id, name: s.name, email: s.email, employee_id: e ? e.employee_id : null };
}

/* ------------------------------- requests ------------------------------- */
async function getRequest(id) {
  const [r] = await q('SELECT * FROM task_request WHERE id = ?', [id]);
  if (!r) return null;
  return { ...r, brief: parseJson(r.input_json, {}), plan: parseJson(r.plan_json, null) };
}
async function addMessage(id, role, content, ref = null) { await q('INSERT INTO task_request_message (request_id, role, content, message_ref) VALUES (?,?,?,?)', [id, role, content, ref]); }
async function getMessages(id) { return q('SELECT role, content, created_at FROM task_request_message WHERE request_id = ? ORDER BY id', [id]); }

async function createRequest({ source, user, raw, brief, template_code = null }) {
  const r = await q(
    'INSERT INTO task_request (source, status, requested_by_employee_id, requested_by_name, requested_by_email, site_url, template_code, raw_input, input_json, requested_by_type, client_id) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    [source, 'draft', user ? user.employee_id : null, user ? user.name : null, user ? user.email : null, brief.site_url || null, template_code, raw || null, JSON.stringify(brief),
      user && user.client_id ? 'client' : 'manager', user && user.client_id ? user.client_id : null]);
  return r.insertId;
}

/** (Re)build the plan from the stored brief and save it. Returns { request, plan, missing }. */
async function planRequest(id, briefOverride) {
  const req = await getRequest(id);
  const brief = briefOverride || req.brief;
  const missing = P.missingFields(brief);
  let plan = null; let status = 'needs_info'; let warnings = '';
  if (!missing.length) {
    const start = brief.start_date || P.iso(new Date());
    plan = P.buildPlan(brief, await loadPeople(start));
    if (!plan.summary.tasks) { missing.push('seo_types'); plan = null; } else { status = 'preview'; warnings = plan.warnings.join(' | ').slice(0, 1000); }
  }
  const prev = await getRequest(id); if (prev && prev.status === 'submitted' && status === 'preview') status = 'submitted';
  await q('UPDATE task_request SET status=?, input_json=?, plan_json=?, missing_fields=?, warnings=?, site_url=? WHERE id=?',
    [status, JSON.stringify(brief), plan ? JSON.stringify(plan) : null, missing.join(','), warnings, brief.site_url || null, id]);
  return { request: await getRequest(id), plan, missing };
}

/** Apply manager edits from the CRM preview, then re-plan. edits: { deadline, priority, seo_types, remove:[ref], assign:{ref:empId}, hours:{ref:h}, project_title } */
async function editRequest(id, edits) {
  const req = await getRequest(id);
  if (!req) throw new Error('Request not found');
  if (!['preview', 'needs_info', 'draft', 'submitted'].includes(req.status)) throw new Error(`Request is already ${req.status}`);
  const b = { ...req.brief, overrides: { ...(req.brief.overrides || {}) } };
  for (const k of ['deadline', 'priority', 'project_title', 'start_date', 'notes', 'site_url']) if (edits[k]) b[k] = edits[k];
  if (edits.seo_types && !b.structure) b.seo_types = edits.seo_types;
  if (edits.remove) b.overrides.remove = [...new Set([...(b.overrides.remove || []), ...edits.remove])];
  if (edits.restore) b.overrides.remove = (b.overrides.remove || []).filter((r) => !edits.restore.includes(r));
  if (edits.assign) b.overrides.assign = { ...(b.overrides.assign || {}), ...edits.assign };
  if (edits.hours) b.overrides.hours = { ...(b.overrides.hours || {}), ...edits.hours };
  return planRequest(id, b);
}

/* ------------------------------- the five ways in ------------------------------- */
function replyFor(result, brief, isClient = false) {
  if (result.missing.length) return P.askFor(result.missing);
  const s = result.plan.summary;
  const fullNote = (brief.seo_types || []).length >= 4 ? ' (Full SEO = Technical, On-page, Content, Backlinks; say "add local" if needed.)' : '';
  return `Here is the plan for ${result.plan.project.site_url || 'the site'}: ${s.milestones} milestones, ${s.tasks} tasks, ${s.total_hours} hours, projected finish ${s.finishes}.${fullNote}` +
    (isClient ? ' Please check the plan and tap Send to team.' : (result.plan.warnings.length ? ` Heads up: ${result.plan.warnings[0]}` : '') + ' Check the preview and tap Approve & assign.');
}

async function aiParse(text, current) { // optional n8n AI workflow (n8n/04-ai-parse.json); the rule parser still works without it
  const url = process.env.N8N_AI_PARSE_WEBHOOK; if (!url) return {};
  try {
    const res = await Promise.race([
      fetchFn(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Intake-Key': process.env.INTAKE_API_KEY || '' }, body: JSON.stringify({ text, current, today: P.iso(new Date()) }) }),
      new Promise((_, rej) => setTimeout(() => rej(new Error('timeout')), 15000))]);
    const j = await res.json();
    const out = {};
    if (j.site_url) out.site_url = P.normalizeUrl(j.site_url);
    if (Array.isArray(j.seo_types)) out.seo_types = j.seo_types.filter((t) => ['technical', 'onpage', 'content', 'backlinks', 'local'].includes(t));
    if (/^\d{4}-\d{2}-\d{2}$/.test(j.deadline || '')) out.deadline = j.deadline;
    if (['High', 'Medium', 'Low'].includes(j.priority)) out.priority = j.priority;
    if (j.notes) out.notes = String(j.notes).slice(0, 1000);
    return out;
  } catch (e) { return {}; }
}

// 1) CHAT BOX
async function chat({ request_id, message, user }) {
  let req = request_id ? await getRequest(request_id) : null;
  if (req && !['draft', 'needs_info', 'preview'].includes(req.status)) req = null;
  if (req && user && user.client_id && req.client_id !== user.client_id) req = null;   // clients only continue their own requests
  if (user && user.client_id && !req) await checkClientRate(user.client);
  const base = req ? req.brief : {};
  const fromRules = P.parseBrief(message);
  const fromAi = await aiParse(message, base);
  const brief = P.mergeBrief(P.mergeBrief(base, fromRules), fromAi);
  if (user && user.client_id) await checkClientLimits(user.client, brief);
  const id = req ? req.id : await createRequest({ source: 'chat', user, raw: message, brief });
  await addMessage(id, 'manager', message);
  const result = await planRequest(id, brief);
  const reply = replyFor(result, brief, !!(user && user.client_id));
  await addMessage(id, 'ai', reply);
  return { request_id: id, status: result.request.status, missing: result.missing, reply, plan: result.plan };
}

// 2) SMART FORM
async function form({ body, user }) {
  const brief = P.mergeBrief({}, {
    site_url: body.site_url ? P.normalizeUrl(body.site_url) : null, seo_types: (body.seo_types || []).filter((t) => ['technical', 'onpage', 'content', 'backlinks', 'local'].includes(t)),
    deadline: body.deadline, priority: ['High', 'Medium', 'Low'].includes(body.priority) ? body.priority : 'Medium', notes: body.notes, pages: Number(body.pages) || null, project_title: body.project_title,
  });
  if (body.notes) Object.assign(brief, P.mergeBrief(brief, { pages: P.parseBrief(body.notes).pages }));
  if (user && user.client_id) { await checkClientRate(user.client); await checkClientLimits(user.client, brief); }
  const id = await createRequest({ source: 'form', user, raw: JSON.stringify(body), brief });
  const result = await planRequest(id, brief);
  return { request_id: id, status: result.request.status, missing: result.missing, plan: result.plan };
}

// 4) TEMPLATE PICKER
async function listTemplates() {
  const t = await q('SELECT id, code, name, description, default_types FROM task_template WHERE active = 1 ORDER BY id');
  const items = await q('SELECT template_id, COUNT(*) n, SUM(hours) h FROM task_template_item GROUP BY template_id');
  return t.map((x) => { const i = items.find((y) => y.template_id === x.id) || {}; return { ...x, tasks: i.n || 0, hours: i.h || 0 }; });
}
async function fromTemplate({ body, user }) {
  const [tpl] = await q('SELECT * FROM task_template WHERE code = ? AND active = 1', [body.template_code]);
  if (!tpl) throw new Error('Unknown template');
  const items = await q('SELECT * FROM task_template_item WHERE template_id = ? ORDER BY sort_order', [tpl.id]);
  const byType = new Map();
  for (const it of items) {
    if (!byType.has(it.seo_type)) byType.set(it.seo_type, { key: it.seo_type, type: it.seo_type, title: it.milestone, tasks: [] });
    byType.get(it.seo_type).tasks.push({ ref: it.task_code, title: it.task_title, hours: it.hours, skill: it.skill_tag, priority: undefined, subtasks: parseJson(it.subtasks_json, []) });
  }
  const brief = P.mergeBrief({}, { site_url: body.site_url ? P.normalizeUrl(body.site_url) : null, deadline: body.deadline, priority: body.priority || 'Medium', notes: body.notes, pages: Number(body.pages) || null,
    template_code: tpl.code, seo_types: tpl.default_types.split(','), project_title: body.project_title || (body.site_url ? `${tpl.name} - ${P.hostOf(P.normalizeUrl(body.site_url))}` : null) });
  const adj = P.applyAdjustments([...byType.values()], brief); // "AI adjusts them" (page count, e-commerce, multilingual...)
  brief.structure = adj.structure; brief.adjustments = adj.adjustments;
  if (user && user.client_id) { await checkClientRate(user.client); await checkClientLimits(user.client, brief); }
  const id = await createRequest({ source: 'template', user, raw: JSON.stringify(body), brief, template_code: tpl.code });
  const result = await planRequest(id, brief);
  return { request_id: id, status: result.request.status, missing: result.missing, plan: result.plan };
}

// 5) AUDIT UPLOAD  (findings already extracted from CSV / PDF by the route)
async function fromAudit({ findings, body, user, filename }) {
  const g = findingsToStructure(findings);
  const brief = P.mergeBrief({}, { site_url: body.site_url ? P.normalizeUrl(body.site_url) : (findings.find((f) => f.url) ? P.normalizeUrl(findings.find((f) => f.url).url) : null),
    deadline: body.deadline, priority: body.priority || 'Medium', notes: body.notes, project_title: body.project_title });
  if (brief.site_url && !body.project_title) brief.project_title = `SEO audit fixes - ${P.hostOf(brief.site_url)}`;
  brief.structure = g.structure; brief.adjustments = [`Built from ${filename || 'audit'}: ${g.stats.findings} findings -> ${g.stats.issues} tasks`, ...g.warnings];
  brief.seo_types = g.structure.map((m) => m.type);
  if (user && user.client_id) { await checkClientRate(user.client); await checkClientLimits(user.client, brief); }
  const id = await createRequest({ source: 'audit', user, raw: `audit file: ${filename || ''}`, brief });
  const result = await planRequest(id, brief);
  return { request_id: id, status: result.request.status, missing: result.missing, plan: result.plan };
}

// 3) EMAIL-IN  (called by the n8n IMAP workflow)
const stripQuoted = (body) => { const lines = String(body || '').replace(/\r/g, '').split('\n'); const out = []; for (const l of lines) { if (/^>/.test(l) || /^On .{5,80}wrote:\s*$/i.test(l.trim()) || /^-{2,}\s*(original message|forwarded)/i.test(l.trim())) break; out.push(l); } return out.join('\n').trim(); };
const addrOf = (from) => ((String(from || '').match(/<([^>]+)>/) || [])[1] || String(from || '')).trim().toLowerCase();

async function emailIn({ from, subject, text, message_id, auth_results }) {
  const email = addrOf(from);
  if (/(spf|dkim|dmarc)=fail/i.test(auth_results || '')) return { ok: false, reason: 'sender authentication failed' };
  const [mgr] = await q('SELECT * FROM task_manager WHERE email = ? AND active = 1', [email]);
  const client = mgr ? null : await clientByEmail(email);
  if (!mgr && !client) return { ok: false, reason: 'sender is not an allowed task manager or client' };   // silent: no backscatter
  if (message_id) { const [dup] = await q('SELECT r.id, r.status FROM task_request_message m JOIN task_request r ON r.id = m.request_id WHERE m.message_ref = ? LIMIT 1', [message_id]); if (dup) return { ok: true, request_id: dup.id, status: dup.status, duplicate: true }; }
  const user = client ? clientUser(client) : { staff_id: null, name: mgr.name || email, email, employee_id: mgr.employee_id || null };
  const body = `${subject || ''}\n${stripQuoted(text)}`;
  const tag = (String(subject || '').match(/\[TR-(\d+)\]/i) || [])[1];
  let req = tag ? await getRequest(Number(tag)) : null;
  if (req && (req.requested_by_email !== email || !['draft', 'needs_info', 'preview'].includes(req.status))) req = null;
  const parsed = P.parseBrief(body.replace(/\[TR-\d+\]/gi, ''));
  const brief = P.mergeBrief(P.mergeBrief(req ? req.brief : {}, parsed), await aiParse(body, req ? req.brief : {}));
  if (client) { if (!req) await checkClientRate(client); try { await checkClientLimits(client, brief); } catch (e) { // tell the client by email why it was refused
    const m = M.clientInfoMail({ request: { id: req ? req.id : 0 }, question: e.message, refused: true });
    await queueMail({ kind: 'info_needed', to: email, ...m, dedupe_key: `refuse:${email}:${message_id || Date.now()}` }); pingDispatcher(); return { ok: false, reason: e.message }; } }
  const id = req ? req.id : await createRequest({ source: 'email', user, raw: body, brief });
  await addMessage(id, 'manager', body.slice(0, 4000), message_id || null);
  const result = await planRequest(id, brief);
  const r = result.request;
  if (client && !result.missing.length) {   // clients do not get an approve button: the plan goes straight to the managers
    await submitRequest(id, client);
    return { ok: true, request_id: id, status: 'submitted', missing: [] };
  }
  if (result.missing.length) {
    const m = client ? M.clientInfoMail({ request: r, question: P.askFor(result.missing) }) : M.infoNeededMail({ request: r, question: P.askFor(result.missing) });
    await queueMail({ kind: 'info_needed', to: email, ...m, request_id: id, dedupe_key: `info:${id}:${result.missing.join('-')}:${Date.now() >> 14}` });
  } else {
    const m = M.previewMail({ request: r, plan: result.plan });
    await queueMail({ kind: 'preview', to: email, ...m, request_id: id, dedupe_key: `preview:${id}:${crypto.createHash('md5').update(r.plan_json).digest('hex').slice(0, 10)}` });
  }
  pingDispatcher();
  return { ok: true, request_id: id, status: r.status, missing: result.missing };
}

/* ------------------------------- client submit ------------------------------- */
/** Client confirms the preview -> managers get the approval mail, client gets an acknowledgement. Trusted clients (auto_approve) skip review. */
async function submitRequest(id, client) {
  const lock = await q("UPDATE task_request SET status='submitted', submitted_at=NOW() WHERE id=? AND client_id=? AND status='preview'", [id, client.id]);
  if (lock.affectedRows !== 1) { const r = await getRequest(id); const e = new Error(r && r.client_id === client.id ? `Request is ${r.status}, it cannot be submitted` : 'Request not found'); e.status = r && r.client_id === client.id ? 409 : 404; throw e; }
  const req = await getRequest(id);
  await q('INSERT INTO task_event (request_id, event, actor, note) VALUES (?,?,?,?)', [id, 'created', client.name || client.email, `submitted by client via ${req.source}`]);
  if (client.auto_approve) { const out = await approveRequest(id, `${client.name || client.email} (auto-approved client)`); return { status: 'approved', project_id: out.project_id }; }
  const mgrs = await managers();
  const m = M.previewMail({ request: req, plan: req.plan, client });
  for (const mg of mgrs) await queueMail({ kind: 'preview', to: mg.email, ...m, request_id: id, dedupe_key: `submit:${id}:${mg.email}` });
  const ack = M.clientAckMail({ client, request: req, plan: clientPlanView(req.plan) });
  await queueMail({ kind: 'response', to: client.email, ...ack, request_id: id, dedupe_key: `ack:${id}` });
  pingDispatcher();
  return { status: 'submitted', managers_notified: mgrs.length };
}

/* ------------------------------- approve / reject ------------------------------- */
async function rejectRequest(id, who, reason = null) {
  const res = await q("UPDATE task_request SET status='rejected', approved_by=?, approved_at=NOW(), reject_reason=? WHERE id=? AND status IN ('draft','needs_info','preview','submitted')", [who, reason ? String(reason).slice(0, 500) : null, id]);
  if (res.affectedRows !== 1) return false;
  const client = await clientOfRequest(id);
  if (client) { const req = await getRequest(id); if (req.submitted_at || req.status === 'rejected') { await queueMail({ kind: 'response', to: client.email, ...M.clientRejectedMail({ client, request: req, reason }), request_id: id, dedupe_key: `clientrej:${id}` }); pingDispatcher(); } }
  return true;
}

async function approveRequest(id, who) {
  const [before] = await q('SELECT status, requested_by_type FROM task_request WHERE id=?', [id]);
  // a client request must be submitted by the client first; manager requests are approved straight from the preview
  const lock = await q("UPDATE task_request SET status='approving' WHERE id=? AND (status='submitted' OR (status='preview' AND requested_by_type='manager'))", [id]);
  if (lock.affectedRows !== 1) { const r = await getRequest(id); const e = new Error(r ? `Request is ${r.status}, not waiting for approval` : 'Request not found'); e.status = r ? 409 : 404; throw e; }
  const req = await getRequest(id);
  const plan = req.plan;
  let projectId = null;
  try {
    const now = new Date(); const stamp = now.toISOString();
    const manager = req.requested_by_employee_id || null;
    const pr = await q(`INSERT INTO project (title, description, creation_date, modification_date, start_date, estimated_finish_date, status, category, project_manager_id, created_by, site_url, seo_types, request_id, notes, client_id)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [plan.project.title, `AI-created from ${req.source} request #${id}`, stamp, nowSql(now), plan.project.start_date, plan.project.end_date, 'WIP', 'Project', manager, who || req.requested_by_name,
        plan.project.site_url, plan.project.seo_types, id, plan.project.notes || null, req.client_id || null]);
    projectId = pr.insertId;

    const byEmp = new Map();
    for (const m of plan.milestones) {
      const mr = await q('INSERT INTO project_milestone (milestone_title, description, from_date, to_date, project_id, status) VALUES (?,?,?,?,?,?)', [m.title, `${m.type} work`, m.from_date, m.to_date, projectId, 'InProgress']);
      for (const t of m.tasks) {
        const base = { project_id: projectId, employee_id: t.employee_id, completion: '0', status: 'Pending', project_milestone_id: String(mr.insertId), task_type: 'Development',
          creation_date: nowSql(now), created_by: who || req.requested_by_name, source: req.source, request_id: id, skill_tag: t.skill, response_status: t.employee_id ? 'awaiting' : null, notified_at: t.employee_id ? now : null };
        const tr = await q('INSERT INTO project_task SET ?', [{ ...base, task_title: t.title.slice(0, 255), description: (t.description || '').slice(0, 1000), start_date: t.start_date, end_date: t.end_date, estimated_hours: t.hours, priority: P.PRIORITY_NUM[t.priority] || '3' }]);
        const taskId = tr.insertId;
        const subs = [];
        for (const s of t.subtasks) {
          const sr = await q('INSERT INTO project_task SET ?', [{ ...base, parent_task_id: taskId, task_title: s.title.slice(0, 255), start_date: s.start_date, end_date: s.end_date, estimated_hours: s.hours, priority: P.PRIORITY_NUM[t.priority] || '3', notified_at: null }]);
          subs.push({ project_task_id: sr.insertId, task_title: s.title, estimated_hours: s.hours });
        }
        if (t.employee_id) {
          await q('INSERT INTO project_team (project_id, employee_id, project_task_id, project_milestone_id) VALUES (?,?,?,?)', [projectId, String(t.employee_id), String(taskId), String(mr.insertId)]);
          if (!byEmp.has(t.employee_id)) byEmp.set(t.employee_id, []);
          byEmp.get(t.employee_id).push({ project_task_id: taskId, task_title: t.title, estimated_hours: t.hours, start_date: t.start_date, end_date: t.end_date, priority: P.PRIORITY_NUM[t.priority] || '3', subtasks: subs });
        }
        await q('INSERT INTO task_event (request_id, project_task_id, event, actor, note) VALUES (?,?,?,?,?)', [id, taskId, t.employee_id ? 'assigned' : 'created', who, t.employee_name || 'unassigned']);
      }
    }
    for (const empId of byEmp.keys()) await q('INSERT INTO project_employee (project_id, employee_id, creation_date, active_in_project) VALUES (?,?,NOW(),1)', [projectId, empId]);

    await q("UPDATE task_request SET status='approved', project_id=?, approved_by=?, approved_at=NOW() WHERE id=?", [projectId, who, id]);
  } catch (e) {
    if (projectId) { // roll back what was created, then re-open the request
      await q('DELETE FROM project_team WHERE project_id = ?', [projectId]).catch(() => {}); await q('DELETE FROM project_employee WHERE project_id = ?', [projectId]).catch(() => {});
      await q('DELETE FROM project_task WHERE project_id = ?', [projectId]).catch(() => {}); await q('DELETE FROM project_milestone WHERE project_id = ?', [projectId]).catch(() => {});
      await q('DELETE FROM project WHERE project_id = ?', [projectId]).catch(() => {});
    }
    await q("UPDATE task_request SET status=? WHERE id=?", [before ? before.status : 'preview', id]);
    throw e;
  }

  // emails (queued; n8n sends them)
  const proj = { id: projectId, title: plan.project.title, site_url: plan.project.site_url };
  const emps = await q('SELECT employee_id id, COALESCE(NULLIF(TRIM(first_name),\'\'), CONCAT(\'Employee \', employee_id)) name, TRIM(email) email FROM employee WHERE employee_id IN (?)', [[...new Set(plan.milestones.flatMap((m) => m.tasks).map((t) => t.employee_id).filter(Boolean))].concat([0])]);
  for (const e of emps) {
    const tasks = await q(`SELECT project_task_id, task_title, estimated_hours, start_date, end_date, priority FROM project_task WHERE request_id=? AND employee_id=? AND parent_task_id IS NULL ORDER BY project_task_id`, [id, e.id]);
    for (const t of tasks) t.subtasks = await q('SELECT task_title, estimated_hours FROM project_task WHERE parent_task_id = ? ORDER BY project_task_id', [t.project_task_id]);
    const m = M.assignmentMail({ employee: e, project: proj, request: { id }, tasks });
    await queueMail({ kind: 'assignment', to: e.email, ...m, request_id: id, dedupe_key: `assign:${id}:${e.id}` });
  }
  const mgrEmails = new Set((await managers()).map((m) => m.email)); const rq = await internalRequesterEmail(id); if (rq) mgrEmails.add(rq);
  for (const to of mgrEmails) {
    const lines = plan.summary.people.map((p) => `${M.esc(p.name)}: ${p.tasks} tasks / ${p.hours}h`).join('<br>');
    await queueMail({ kind: 'response', to, subject: `Approved & assigned: ${plan.project.title}`,
      html: `<div style="font-family:Arial;font-size:14px"><p><b>${M.esc(plan.project.title)}</b> is live in the CRM. ${plan.summary.tasks} tasks, ${plan.summary.total_hours} hours, finishing ${M.esc(plan.summary.finishes)}.</p><p>${lines}</p>${M.btn(M.link.crmProject(projectId), 'Open project')}</div>`,
      request_id: id, dedupe_key: `approved:${id}:${to}` });
  }
  const client = await clientOfRequest(id);
  if (client) await queueMail({ kind: 'response', to: client.email, ...M.clientApprovedMail({ client, plan: clientPlanView(plan), request: { id } }), request_id: id, dedupe_key: `clientok:${id}` });
  pingDispatcher();
  return { project_id: projectId, request: await getRequest(id) };
}

/* ------------------------------- employee responses ------------------------------- */
async function respondToTask(taskId, action, note, actor) {
  const [t] = await q(`SELECT pt.*, p.title project_title, p.project_id pid, p.site_url, p.request_id preq FROM project_task pt JOIN project p ON p.project_id = pt.project_id WHERE pt.project_task_id = ?`, [taskId]);
  if (!t) { const e = new Error('Task not found'); e.status = 404; throw e; }
  const [emp] = t.employee_id ? await q('SELECT employee_id id, COALESCE(NULLIF(TRIM(first_name),\'\'), CONCAT(\'Employee \', employee_id)) name FROM employee WHERE employee_id = ?', [t.employee_id]) : [{ id: null, name: actor || 'Someone' }];
  const who = actor || emp.name; const now = new Date();
  const kids = 'parent_task_id = ' + Number(taskId);
  const upd = (set, params = []) => q(`UPDATE project_task SET ${set}, modification_date=?, modified_by=? WHERE project_task_id=? OR ${kids}`, [...params, nowSql(now), who, taskId]);
  const proj = { id: t.pid, title: t.project_title, site_url: t.site_url };
  const tell = async (kind, extra = {}) => { // mail the managers
    const mails = M.responseMail({ task: t, employee: emp, action: kind, note, project: proj });
    const to = new Set((await managers()).map((m) => m.email)); if (t.request_id) { const rq = await internalRequesterEmail(t.request_id); if (rq) to.add(rq); }
    for (const addr of to) await queueMail({ kind: 'response', to: addr, ...mails, request_id: t.request_id, project_task_id: taskId, dedupe_key: `resp:${taskId}:${kind}:${Date.now() >> 12}:${addr}`.slice(0, 120) });
    pingDispatcher();
  };
  if (action === 'accept') await upd("response_status='accepted', responded_at=NOW()");
  else if (action === 'reject') { await upd("response_status='rejected', response_note=?, responded_at=NOW()", [note || null]); await tell('reject'); }
  else if (action === 'help') { await upd("response_status='help', response_note=?, responded_at=NOW()", [note || null]); await tell('help'); }
  else if (action === 'start') await upd("status='InProgress', response_status='accepted', responded_at=COALESCE(responded_at, NOW()), blocked_reason=NULL");
  else if (action === 'done') {
    await upd("status='Completed', completion='100', actual_completed_date=?, blocked_reason=NULL, response_status=COALESCE(response_status,'accepted')", [nowSql(now)]);
    await maybeCloseMilestoneAndProject(t, now);
  } else if (action === 'blocked') {
    await upd("status='OnHold', blocked_reason=?, escalated_at=NOW()", [note || 'No reason given']);
    await escalate([{ ...t, task_title: t.task_title, project_title: t.project_title, project_id: t.pid, employee_name: emp.name, reason: `Blocked: ${note || 'no reason given'}` }], `blocked:${taskId}:${Date.now() >> 12}`, t.request_id);
  } else { const e = new Error('Unknown action'); e.status = 400; throw e; }
  await q('INSERT INTO task_event (request_id, project_task_id, event, actor, note) VALUES (?,?,?,?,?)',
    [t.request_id, taskId, { accept: 'accepted', reject: 'rejected', help: 'help', start: 'in_progress', done: 'completed', blocked: 'blocked' }[action], who, note || null]);
  return { task: t, project: proj };
}

async function maybeCloseMilestoneAndProject(t, now) {
  if (t.project_milestone_id) {
    const [o] = await q("SELECT COUNT(*) n FROM project_task WHERE project_milestone_id=? AND parent_task_id IS NULL AND COALESCE(status,'') <> 'Completed'", [t.project_milestone_id]);
    if (!o.n) await q("UPDATE project_milestone SET status='Completed', actual_completed_date=? WHERE project_milestone_id=?", [nowSql(now), t.project_milestone_id]);
  }
  const [o] = await q("SELECT COUNT(*) n FROM project_task WHERE project_id=? AND parent_task_id IS NULL AND COALESCE(status,'') <> 'Completed'", [t.project_id]);
  if (!o.n && t.preq) {
    await q("UPDATE project SET status='Complete', actual_finish_date=? WHERE project_id=?", [P.iso(now), t.project_id]);
    const cl = await clientOfRequest(t.preq);
    if (cl) await queueMail({ kind: 'response', to: cl.email, ...M.clientCompletedMail({ client: cl, project: { title: t.project_title, site_url: t.site_url } }), request_id: t.preq, dedupe_key: `clientdone:${t.project_id}` });
    for (const m of await managers()) await queueMail({ kind: 'response', to: m.email, subject: `Project completed: ${t.project_title}`,
      html: `<div style="font-family:Arial;font-size:14px"><p>All tasks in <b>${M.esc(t.project_title)}</b> are completed.</p>${M.btn(M.link.crmProject(t.project_id), 'Open project')}</div>`, dedupe_key: `projdone:${t.project_id}:${m.email}` });
  }
}

/* ------------------------------- follow-up: reminders + escalations ------------------------------- */
async function escalate(items, key, requestId) {
  if (!items.length) return;
  const to = new Set((await managers()).map((m) => m.email));
  if (requestId) { const rq = await internalRequesterEmail(requestId); if (rq) to.add(rq); }
  const m = M.escalationMail({ items });
  for (const addr of to) await queueMail({ kind: 'escalation', to: addr, ...m, request_id: requestId || null, dedupe_key: `esc:${key}:${addr}` });
  pingDispatcher();
}

async function runFollowUp(now = new Date()) {
  const today = P.iso(now); const tomorrow = P.iso(P.addDays(now, 1)); const overdueEsc = P.iso(P.addDays(now, -Number(process.env.ESCALATE_AFTER_OVERDUE_DAYS || 2)));
  const rows = await q(`SELECT pt.project_task_id, pt.project_id, pt.task_title, pt.end_date, pt.status, pt.response_status, pt.blocked_reason, pt.notified_at, pt.escalated_at, pt.request_id, pt.employee_id,
      p.title project_title, COALESCE(NULLIF(TRIM(e.first_name),''), CONCAT('Employee ', e.employee_id)) employee_name, TRIM(e.email) employee_email
    FROM project_task pt JOIN project p ON p.project_id = pt.project_id LEFT JOIN employee e ON e.employee_id = pt.employee_id
    WHERE pt.parent_task_id IS NULL AND pt.request_id IS NOT NULL AND COALESCE(pt.status,'') NOT IN ('Completed','Cancelled') AND p.status NOT IN ('Complete','Cancelled')`);
  const perEmp = new Map(); const esc = [];
  for (const t of rows) {
    const awaitingLong = t.response_status === 'awaiting' && t.notified_at && (now - new Date(t.notified_at)) > 24 * 3600 * 1000;
    const overdue = t.end_date && t.end_date < today; const due = t.end_date === today || t.end_date === tomorrow;
    if (t.employee_email && (awaitingLong || overdue || due)) {
      if (!perEmp.has(t.employee_id)) perEmp.set(t.employee_id, { employee: { id: t.employee_id, name: t.employee_name, email: t.employee_email }, groups: { overdue: [], due: [], awaiting: [] } });
      const g = perEmp.get(t.employee_id).groups; const row = { ...t };
      if (overdue) g.overdue.push(row); else if (due) g.due.push(row); if (awaitingLong && !overdue && !due) g.awaiting.push(row);
    }
    if (!t.escalated_at) {
      if (t.status === 'OnHold') esc.push({ ...t, reason: `Blocked${t.blocked_reason ? `: ${t.blocked_reason}` : ''}` });
      else if (t.end_date && t.end_date <= overdueEsc) esc.push({ ...t, reason: `Overdue since ${t.end_date}` });
      else if (t.response_status === 'awaiting' && t.notified_at && (now - new Date(t.notified_at)) > 48 * 3600 * 1000) esc.push({ ...t, reason: 'No response to the assignment for 48+ hours' });
    }
  }
  let reminders = 0;
  for (const { employee, groups } of perEmp.values()) {
    const m = M.reminderMail({ employee, groups });
    const id = await queueMail({ kind: 'reminder', to: employee.email, ...m, dedupe_key: `rem:${employee.id}:${today}` });
    if (id) { reminders++; await q('UPDATE project_task SET last_reminder_at = NOW() WHERE project_task_id IN (?)', [[...groups.overdue, ...groups.due, ...groups.awaiting].map((t) => t.project_task_id)]); }
  }
  if (esc.length) {
    await escalate(esc.map((t) => ({ ...t, project_id: t.project_id })), `daily:${today}:${esc.map((t) => t.project_task_id).join('-').slice(0, 60)}`, null);
    await q('UPDATE project_task SET escalated_at = NOW() WHERE project_task_id IN (?)', [esc.map((t) => t.project_task_id)]);
    for (const t of esc) await q('INSERT INTO task_event (request_id, project_task_id, event, actor, note) VALUES (?,?,?,?,?)', [t.request_id, t.project_task_id, 'escalated', 'system', t.reason]);
  }
  pingDispatcher();
  return { checked: rows.length, reminder_emails: reminders, escalated: esc.length };
}

/* ------------------------------- management report ------------------------------- */
async function reportData(now = new Date()) {
  const today = P.iso(now); const weekAgo = P.iso(P.addDays(now, -7));
  const rows = await q(`SELECT pt.project_id, pt.employee_id, pt.status, pt.end_date, pt.estimated_hours, pt.actual_completed_date, pt.response_status, p.title, p.estimated_finish_date
    FROM project_task pt JOIN project p ON p.project_id = pt.project_id WHERE pt.parent_task_id IS NULL AND pt.request_id IS NOT NULL AND p.status NOT IN ('Cancelled')`);
  const emps = await q("SELECT employee_id id, COALESCE(NULLIF(TRIM(first_name),''), CONCAT('Employee ', employee_id)) name FROM employee");
  const projects = new Map(); const people = new Map();
  const totals = { open: 0, overdue: 0, blocked: 0, awaiting: 0, doneToday: 0 };
  for (const r of rows) {
    const done = r.status === 'Completed'; const overdue = !done && r.end_date && r.end_date < today;
    if (!projects.has(r.project_id)) projects.set(r.project_id, { id: r.project_id, title: r.title, end_date: r.estimated_finish_date, total: 0, done: 0, overdue: 0 });
    const p = projects.get(r.project_id); p.total += r.estimated_hours || 0; if (done) p.done += r.estimated_hours || 0; if (overdue) p.overdue++;
    if (r.employee_id) {
      if (!people.has(r.employee_id)) people.set(r.employee_id, { name: (emps.find((e) => e.id === r.employee_id) || {}).name || `Employee ${r.employee_id}`, open_hours: 0, done_week: 0, overdue: 0 });
      const pp = people.get(r.employee_id);
      if (!done) pp.open_hours += r.estimated_hours || 0; if (overdue) pp.overdue++;
      if (done && String(r.actual_completed_date || '').slice(0, 10) >= weekAgo) pp.done_week++;
    }
    if (!done) totals.open++; if (overdue) totals.overdue++; if (r.status === 'OnHold') totals.blocked++; if (r.response_status === 'awaiting') totals.awaiting++;
    if (done && String(r.actual_completed_date || '').slice(0, 10) === today) totals.doneToday++;
  }
  return { date: today, totals,
    projects: [...projects.values()].filter((p) => p.done < p.total || p.total === 0).map((p) => ({ ...p, progress: p.total ? Math.round((p.done / p.total) * 100) : 0 })),
    people: [...people.values()].map((p) => ({ ...p, open_hours: Math.round(p.open_hours * 10) / 10 })) };
}
async function runDailyReport(now = new Date()) {
  const data = await reportData(now);
  if (!data.projects.length && !data.totals.open) return { sent: 0, reason: 'nothing active' };
  const m = M.dailyReportMail(data); let n = 0;
  for (const mgr of await managers()) { if (await queueMail({ kind: 'report', to: mgr.email, ...m, dedupe_key: `report:${data.date}:${mgr.email}` })) n++; }
  pingDispatcher();
  return { sent: n, ...data.totals };
}

module.exports = {
  clientToken, clientFromToken, clientByEmail, clientPlanView, submitRequest, q, queueMail, claimOutbox, markOutbox, pingDispatcher, managers, loadPeople, userFromToken, getRequest, getMessages, planRequest, editRequest,
  chat, form, listTemplates, fromTemplate, fromAudit, emailIn, approveRequest, rejectRequest, respondToTask, runFollowUp, runDailyReport, reportData,
};
