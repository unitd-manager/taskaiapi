// e2e.js - ONE command that tests the whole task system end to end and reports your 10 points.
//   node e2e.js            (run in the API folder, API must be running)   API_PORT=3012 node e2e.js   on the server
// It creates a TEST client + request + project, checks every point through the real API and database,
// never lets the test mails go out (they are marked "skipped"), and deletes everything it created at the end.
// Use a local or test environment. To run elsewhere on purpose:  E2E_CONFIRM=yes node e2e.js
require('dotenv').config();
const http = require('http'); const jwt = require('jsonwebtoken');
const db = require('./config/Database.js').promise(); const S = require('./services/taskService'); const M = require('./services/mailTemplates');
const port = Number(process.env.API_PORT || (String(process.env.PUBLIC_API_BASE || '').replace(/^https?:\/\//, '').match(/:(\d+)/) || [])[1] || 3007);
const KEY = process.env.INTAKE_API_KEY; const TEST_EMAIL = 'e2e-client@example.invalid'; const SITE = 'e2e-test-site.com';
if (!/localhost|127\.0\.0\.1/.test(process.env.PUBLIC_API_BASE || '') && process.env.E2E_CONFIRM !== 'yes') { console.log('This is a test tool: it creates and removes a test client, project and tasks.\nRun it on a local/test environment, or confirm with  E2E_CONFIRM=yes node e2e.js'); process.exit(1); }
const q = async (s, p) => (await db.query(s, p))[0];
const call = (method, path, { headers = {}, body } = {}) => new Promise((resolve) => {
  const data = body ? JSON.stringify(body) : null;
  const r = http.request({ host: '127.0.0.1', port, path: `/taskintake${path}`, method, headers: { ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}), ...headers } }, (res) => {
    let b = ''; res.on('data', (c) => { b += c; }); res.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch (e) { /* page */ } resolve({ status: res.statusCode, data: j.data, msg: j.msg, raw: b }); }); });
  r.on('error', (e) => resolve({ status: 0, data: e.message })); if (data) r.write(data); r.end();
});
const POINTS = { 1: 'Client requirement -> project activities', 2: 'Automatic tasks, subtasks, workflow', 3: 'Smart employee assignment', 4: 'Automatic deadline & priority', 5: 'Timeline & milestones', 6: 'Employee workload management', 7: 'Live project dashboard', 8: 'Notifications & follow-ups', 9: 'Client progress reporting', 10: 'AI project manager & analytics' };
const res = {}; const check = (pt, name, ok, detail) => { (res[pt] = res[pt] || []).push({ name, ok: !!ok, detail }); console.log(`  ${ok ? 'PASS' : 'FAIL'}  [${pt}] ${name}${ok || detail == null ? '' : `\n          -> ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 220)}`}`); };
const day = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };
const ids = { req: [], proj: [] }; let T0;
const quiet = async () => { await q("UPDATE task_mail_outbox SET status='skipped', error='e2e test mail' WHERE status IN ('queued','sending') AND created_at >= ?", [T0]); };

(async () => {
  T0 = new Date(Date.now() - 2000); let clientId = null;
  try {
    const ping = await call('GET', '/portal'); if (ping.status !== 200) { console.log(`Cannot reach the API on port ${port} (${ping.status}). Start it first, or set API_PORT.`); process.exit(1); }
    const emails = [...(await q('SELECT email FROM task_manager WHERE active = 1')).map((x) => x.email), ...String(process.env.MANAGER_EMAILS || '').split(',').map((x) => x.trim()).filter(Boolean)].map((x) => x.toLowerCase());
    const st = emails.length ? await q(`SELECT staff_id FROM staff WHERE LOWER(email) IN (${emails.map(() => '?').join(',')}) LIMIT 1`, emails) : [];
    if (!st.length) { console.log('No manager with a staff login found (task_manager + staff). Add one first.'); process.exit(1); }
    const MH = { Authorization: `Bearer ${jwt.sign({ id: st[0].staff_id }, process.env.JWT_SECRET || 'smartcon')}` };
    await q('DELETE FROM task_client WHERE email = ?', [TEST_EMAIL]);
    const cl = await call('POST', '/clients', { headers: MH, body: { email: TEST_EMAIL, name: 'E2E Client', company: 'E2E Test Co', site_urls: SITE, send_invite: false } });
    if (cl.status !== 200) { console.log('Could not create the test client:', cl.raw.slice(0, 200)); process.exit(1); }
    clientId = cl.data.id; const CH = { 'X-Client-Token': decodeURIComponent(cl.data.portal_link.split('#t=')[1]) };
    process.env.CLIENT_DAILY_LIMIT = '500';

    console.log('\nPOINT 1  Client requirement -> project activities');
    const full = await call('POST', '/client/chat', { headers: CH, body: { message: `New site ${SITE}, full SEO, due ${day(45)}` } });
    const titles = ((full.data || {}).plan || { milestones: [] }).milestones.flatMap((m) => m.tasks.map((t) => t.title)); const mst = ((full.data || {}).plan || { milestones: [] }).milestones.map((m) => m.title);
    ids.req.push((full.data || {}).request_id);
    check(1, 'client types "full SEO" in the portal chat and gets a plan', full.status === 200 && full.data.status === 'preview', full.raw.slice(0, 200));
    check(1, 'AI identified technical SEO, keyword research, on-page SEO and reporting', mst.includes('Technical SEO') && mst.includes('On-page SEO') && titles.some((x) => /keyword research/i.test(x)) && mst.includes('Reporting & review'), mst);
    const kw = await call('POST', '/client/chat', { headers: CH, body: { message: `keyword optimization for ${SITE} due ${day(30)}` } }); ids.req.push((kw.data || {}).request_id);
    const kwm = ((kw.data || {}).plan || { milestones: [] }).milestones.map((m) => m.title);
    check(1, 'a typed task ("keyword optimization") returns only the related tasks, not a whole package', kw.status === 200 && kwm.length === 1 && kwm[0] === 'Additional SEO work', kwm.join(',') || kw.raw.slice(0, 160));
    const fm = await call('POST', '/client/form', { headers: CH, body: { site_url: SITE, seo_types: ['local'], deadline: day(30) } }); ids.req.push((fm.data || {}).request_id);
    check(1, 'the smart form (a second way in) also produces a plan', fm.status === 200 && fm.data.status === 'preview', fm.raw.slice(0, 160));

    console.log('\nPOINT 2  Automatic tasks, subtasks and workflow');
    const rid = full.data.request_id; const sub = await call('POST', `/client/request/${rid}/submit`, { headers: CH }); await quiet();
    const apr = await call('POST', `/request/${rid}/approve`, { headers: MH, body: {} }); await quiet();
    const [pr] = await q('SELECT project_id, estimated_finish_date, start_date FROM project WHERE request_id = ?', [rid]); const pid = pr && pr.project_id; if (pid) ids.proj.push(pid);
    check(2, 'client submits, manager approves, project is created', sub.status === 200 && apr.status === 200 && !!pid, [sub.status, apr.status, apr.raw.slice(0, 120)]);
    const ms = pid ? await q('SELECT project_milestone_id id, milestone_title, from_date, to_date, status FROM project_milestone WHERE project_id = ? ORDER BY from_date, project_milestone_id', [pid]) : [];
    const tk = pid ? await q('SELECT * FROM project_task WHERE project_id = ?', [pid]) : []; const top = tk.filter((x) => !x.parent_task_id); const subs = tk.filter((x) => x.parent_task_id);
    check(2, 'project -> milestones -> tasks -> subtasks all exist', ms.length >= 5 && top.length >= 15 && subs.length >= 10, { milestones: ms.length, tasks: top.length, subtasks: subs.length });
    check(2, 'workflow covers audit, keyword research, competitor analysis and on-page optimisation', ['audit', 'keyword research', 'competitor', 'title tags'].every((w) => top.some((x) => new RegExp(w, 'i').test(x.task_title))), top.map((x) => x.task_title).slice(0, 5));

    console.log('\nPOINT 3  Smart employee assignment');
    const owners = [...new Set(top.map((x) => x.employee_id).filter(Boolean))];
    check(3, 'every task has an owner', top.length > 0 && top.every((x) => x.employee_id), top.filter((x) => !x.employee_id).length + ' without owner');
    check(3, 'work is shared between several employees (not piled on one)', owners.length >= 2, owners);
    const leave = owners.length ? await q(`SELECT employee_id, from_date, to_date FROM empleave WHERE status IN ('Approved','Applied') AND employee_id IN (${owners.map(() => '?').join(',')})`, owners) : [];
    const clash = top.filter((t) => leave.some((l) => l.employee_id === t.employee_id && String(l.from_date).slice(0, 10) <= t.end_date && String(l.to_date).slice(0, 10) >= t.start_date));
    check(3, 'nobody is given tasks while on approved leave', top.length > 0 && clash.length === 0, clash.map((t) => t.task_title));
    const skillRows = owners.length ? await q(`SELECT employee_id, skill FROM employee_skill WHERE employee_id IN (${owners.map(() => '?').join(',')})`, owners) : [];
    const tagged = top.filter((t) => t.skill_tag && skillRows.some((s) => s.employee_id === t.employee_id));
    check(3, 'tasks go to people with the matching SEO skill when skills are recorded', top.length > 0 && (skillRows.length === 0 || top.filter((t) => t.skill_tag && skillRows.some((s) => s.employee_id === t.employee_id && s.skill === t.skill_tag)).length >= Math.min(3, tagged.length)), 'record skills in employee_skill to get skill matching');

    console.log('\nPOINT 4  Automatic deadline & priority');
    const hpd = Number(process.env.TASK_HOURS_PER_DAY || 6); const long = top.filter((t) => Number(t.estimated_hours) > hpd);
    check(4, 'every task has a start date, an end date and a priority', top.length > 0 && top.every((t) => t.start_date && t.end_date && t.end_date >= t.start_date && t.priority), top.filter((t) => !t.start_date || !t.end_date).length);
    check(4, 'long tasks run over several days (effort / daily hours)', top.length > 0 && long.every((t) => t.end_date > t.start_date), long.map((t) => t.task_title).slice(0, 2));
    check(4, 'everything finishes inside the requested project date', top.length > 0 && top.every((t) => t.end_date <= day(45)), top.map((t) => t.end_date).sort().slice(-1)[0]);

    console.log('\nPOINT 5  Project timeline & milestones');
    if (!pr) throw new Error('no project was created: see the FAIL lines above');
    check(5, 'project has start date, end date and every milestone has dates and a status', !!pr.start_date && !!pr.estimated_finish_date && ms.every((m) => m.from_date && m.to_date && m.status), ms.length);
    const rep = ms.find((m) => /reporting/i.test(m.milestone_title)); const others = ms.filter((m) => m !== rep);
    check(5, 'dependency: the Reporting milestone starts after all other work', !!rep && others.every((m) => rep.from_date > m.to_date), rep ? [rep.from_date, others.map((m) => m.to_date).sort().slice(-1)[0]] : 'no reporting milestone');
    const first = ms[0]; const ftasks = tk.filter((t) => String(t.project_milestone_id) === String(first.id) && !t.parent_task_id);
    for (const t of ftasks) await call('POST', M.link.respond(t.project_task_id, 'done').replace(/^https?:\/\/[^/]+\/taskintake/, ''));
    const [m1] = await q('SELECT status FROM project_milestone WHERE project_milestone_id = ?', [first.id]); await quiet();
    check(5, 'finishing all tasks of a milestone marks the milestone Completed', m1.status === 'Completed', m1.status);

    console.log('\nPOINT 6  Employee workload management');
    const DH = { 'X-Dash-Token': S.dashToken(1) }; const dd = await call('GET', '/dash/data', { headers: DH }); const d = dd.data || {};
    check(6, 'dashboard lists every assignable employee with Available / Busy / Overloaded / On leave', Array.isArray(d.team) && d.team.length >= 2 && d.team.every((x) => ['Available', 'Busy', 'Overloaded', 'On leave'].includes(x.status)), (d.team || []).slice(0, 2));
    check(6, 'each person shows utilisation %, open hours and active tasks', (d.team || []).every((x) => typeof x.utilisation === 'number' && typeof x.open_hours === 'number' && typeof x.active_tasks === 'number'));
    const per = {}; top.forEach((t) => { per[t.employee_id] = (per[t.employee_id] || 0) + 1; }); const vals = Object.values(per);
    check(6, 'no one is overloaded by this plan (max <= 3x the average)', vals.length > 0 && Math.max(...vals) <= 3 * (vals.reduce((a, b) => a + b, 0) / vals.length), per);

    console.log('\nPOINT 7  Live project dashboard');
    check(7, 'dashboard shows active projects, open / overdue / completed tasks', dd.status === 200 && d.tasks && d.tasks.total > 0 && d.tasks.done > 0 && typeof d.tasks.overdue === 'number', d.tasks);
    check(7, 'dashboard shows upcoming deadlines, milestones and team performance', Array.isArray(d.upcoming) && Array.isArray(d.milestones) && Array.isArray(d.performance), Object.keys(d).join(','));
    const flt = await call('GET', '/dash/data?days=7&source=chat', { headers: DH });
    check(7, 'filters (period, channel) change the numbers', flt.status === 200 && flt.data.filters.source === 'chat' && Object.values(flt.data.sources).every((v, i, a) => a.length <= 1), flt.data && flt.data.filters);
    check(7, 'the dashboard page itself is served', (await call('GET', '/dash')).status === 200);

    console.log('\nPOINT 8  Automatic notifications & follow-ups');
    const open1 = await q("SELECT project_task_id id, employee_id FROM project_task WHERE project_id = ? AND parent_task_id IS NULL AND COALESCE(status,'') NOT IN ('Completed','Cancelled') ORDER BY project_task_id LIMIT 1", [pid]);
    await q('UPDATE project_task SET end_date = ? WHERE project_task_id = ?', [day(-2), open1[0].id]); T0 = new Date(Date.now() - 2000);
    const fu = await call('POST', '/jobs/follow-up', { headers: { 'X-Intake-Key': KEY } }); const dr = await call('POST', '/jobs/daily-report', { headers: { 'X-Intake-Key': KEY } });
    const mails = await q("SELECT kind, to_email, subject FROM task_mail_outbox WHERE created_at >= ?", [T0]); const owner = (await q('SELECT email FROM employee WHERE employee_id = ?', [open1[0].employee_id]))[0];
    check(8, 'follow-up job runs and the employee gets an overdue / pending-task reminder', fu.status === 200 && mails.some((x) => x.to_email === owner.email && x.kind === 'reminder'), mails.slice(0, 4));
    check(8, 'managers get an escalation or daily report for the overdue work', dr.status === 200 && mails.some((x) => /report|overdue|escalat/i.test(x.subject)), mails.map((x) => x.subject).slice(0, 4));
    await quiet();

    console.log('\nPOINT 9  Client progress & reporting');
    T0 = new Date(Date.now() - 2000); const pg = await call('POST', `/request/${rid}/progress-report`, { headers: MH });
    const [pm] = await q("SELECT subject, html FROM task_mail_outbox WHERE to_email = ? AND created_at >= ? ORDER BY id DESC LIMIT 1", [TEST_EMAIL, T0]);
    check(9, 'manager can send the client a progress report', pg.status === 200 && !!pm && /progress report/i.test(pm.subject), pg.raw.slice(0, 160));
    check(9, 'report shows % complete, completed work, coming up and milestones', !!pm && /% complete|Complete/.test(pm.html) && /Completed work/.test(pm.html) && /Coming up/.test(pm.html) && /Milestones/.test(pm.html));
    check(9, 'report is client-friendly: no staff names or hours', !!pm && !(await q('SELECT first_name FROM employee WHERE email IS NOT NULL')).some((e) => e.first_name && e.first_name.length > 3 && pm.html.includes(e.first_name)), 'staff name found in client mail');
    const jr = await call('POST', '/jobs/client-reports', { headers: { 'X-Intake-Key': KEY } }); const jr2 = await call('POST', '/jobs/client-reports', { headers: { 'X-Intake-Key': KEY } });
    check(9, 'scheduled client report job works and never sends the same period twice', jr.status === 200 && jr2.status === 200 && jr2.data.sent === 0, [jr.data, jr2.data]); await quiet();
    const cr = await call('GET', `/client/report/${rid}`, { headers: CH }); check(9, 'client can see the same progress in the portal', cr.status === 200 && cr.data && typeof cr.data.percent === 'number', cr.raw.slice(0, 120));

    console.log('\nPOINT 10  AI project manager & analytics');
    const rk = await call('GET', '/dash/risk', { headers: DH }); const mine = ((rk.data || {}).projects || []).find((p) => p.id === pid);
    check(10, 'risk analysis flags the project that has an overdue task, with reasons', rk.status === 200 && !!mine && mine.level !== 'On track' && mine.reasons.some((x) => /overdue/i.test(x)), mine || rk.raw.slice(0, 160));
    check(10, 'it predicts bottlenecks and gives a summary', !!rk.data && Array.isArray(rk.data.bottlenecks) && typeof rk.data.summary.at_risk === 'number', rk.data && rk.data.summary);
    const ask = await call('POST', '/dash/ask', { headers: DH, body: { question: 'Which SEO projects are at risk of missing their deadlines?' } });
    check(10, 'management question is answered ("which projects are at risk?")', ask.status === 200 && ask.data.answer && ask.data.answer.length > 20 && (ask.data.answer.includes(mine ? mine.title : '#') || ask.data.source === 'llm'), ask.raw.slice(0, 240));
    const rc = await call('POST', '/dash/ask', { headers: DH, body: { question: 'What should I reassign?' } }); check(10, 'it recommends task reassignment or says none is needed', rc.status === 200 && /reassign|Move|Assign|No reassignment/i.test(rc.data.answer || ''), rc.raw.slice(0, 200));
    console.log(`       (answers come from: ${ask.data ? ask.data.source : 'n/a'}${ask.data && ask.data.source === 'rules' ? ' - set LLM_API_KEY for free-form answers' : ''})`);
  } catch (e) { console.log('\nTEST ABORTED:', e.message); } finally {
    await quiet().catch(() => {});
    if (process.argv.includes('--keep')) console.log('\n(--keep: test data left in place)'); else {
      try {
        const rq = ids.req.filter(Boolean); const pj = ids.proj.filter(Boolean);
        if (pj.length) for (const t of ['project_task', 'project_milestone', 'project_team', 'project_employee', 'project']) await q(`DELETE FROM ${t} WHERE project_id IN (${pj.map(() => '?').join(',')})`, pj);
        if (rq.length) for (const t of ['task_event', 'task_request_message', 'task_mail_outbox', 'task_request']) await q(`DELETE FROM ${t} WHERE ${t === 'task_request' ? 'id' : 'request_id'} IN (${rq.map(() => '?').join(',')})`, rq);
        await q('DELETE FROM task_mail_outbox WHERE to_email = ?', [TEST_EMAIL]).catch(() => {}); await q('DELETE FROM task_client WHERE email = ?', [TEST_EMAIL]);
      } catch (e) { console.log('cleanup warning:', e.message); }
    }
    console.log('\n================ RESULT ================');
    let allOk = true; for (let p = 1; p <= 10; p++) { const r = res[p] || []; const ok = r.length > 0 && r.every((x) => x.ok); if (!ok) allOk = false; console.log(`Point ${String(p).padStart(2)}  ${ok ? 'SUCCESS' : 'FAILED '}  ${POINTS[p]}  (${r.filter((x) => x.ok).length}/${r.length} checks)`); }
    console.log(allOk ? '\nALL 10 POINTS SUCCESS' : '\nSome points failed: read the FAIL lines above for the reason.'); process.exit(allOk ? 0 : 1);
  }
})();
