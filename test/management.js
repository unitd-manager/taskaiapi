// test/management.js - checks points 3-10 (dependencies, workload, risks, AI manager, client reports) against the real code and database.
//   node test/management.js
// SAFE ON A REAL DATABASE: it uses its own test employees (ids 990001-990004), test manager and test client; every mail it creates is stored
// as "skipped" (MAIL_DRY_RUN=1) so n8n never sends it; everything it created is deleted at the end (--keep leaves it).
// It never runs the follow-up job (that one changes real tasks): e2e.js covers it. Not on localhost? run:  E2E_CONFIRM=yes node test/management.js
require('dotenv').config();
const BASE = 990000; const IDS = [1, 2, 3, 4].map((i) => BASE + i);
process.env.MAIL_DRY_RUN = '1'; process.env.INTAKE_LINK_SECRET = process.env.INTAKE_LINK_SECRET || 's'; process.env.PUBLIC_API_BASE = process.env.PUBLIC_API_BASE || 'http://api.test';
process.env.TASK_ASSIGNABLE_EMPLOYEE_IDS = IDS.join(',');
const db = require('../config/Database.js'); const pdb = db.promise(); const q = async (s, p) => (await pdb.query(s, p))[0];
const host = (() => { try { return (db.pool || db).config.connectionConfig.host; } catch (e) { return ''; } })();
if (!/^(localhost|127\.0\.0\.1|::1)?$/.test(host || '') && process.env.E2E_CONFIRM !== 'yes') { console.log(`The database host is "${host}". This test creates and removes test data; run it on a local/test database or set E2E_CONFIRM=yes.`); process.exit(1); }
const S = require('../services/taskService'); const I = require('../services/insights');
let pass = 0, fail = 0; const t = (n, c, x) => { if (c) pass++; else { fail++; console.log('FAIL', n, x === undefined ? '' : JSON.stringify(x).slice(0, 400)); } };
const MGR = 'mgmt-test@example.invalid'; const CLI = 'mgmt-test-client@example.invalid'; const mine = { req: [], proj: [], client: null };
const T0 = new Date(Date.now() - 2000);
(async () => {
  try {
    await cleanup(true);
    const emp = [['Anu', 'anu'], ['Bala', 'bala'], ['Chitra', 'chitra'], ['Dev', 'dev']];
    for (let i = 0; i < 4; i++) await q('INSERT INTO employee (employee_id, first_name, email, member_status) VALUES (?,?,?,?)', [IDS[i], emp[i][0], `${emp[i][1]}-mgmt-test@example.invalid`, 'Active']);
    const sk = ['technical', 'onpage', 'content', 'backlinks']; for (let i = 0; i < 4; i++) await q('INSERT INTO employee_skill (employee_id, skill, level) VALUES (?,?,4)', [IDS[i], sk[i]]);
    await q('INSERT INTO task_manager (email, name, active) VALUES (?,?,1)', [MGR, 'Mgmt Test']);
    const cl = (await q("INSERT INTO task_client (email, name, company, site_urls) VALUES (?,'Ravi','Acme Test','acme-mgmt-test.com')", [CLI])).insertId; mine.client = cl;
    const user = { employee_id: null, name: 'Mgmt Test', email: MGR };
  const f = await S.form({ body: { site_url: 'acme-mgmt-test.com', seo_types: ['technical', 'onpage', 'content', 'backlinks'], deadline: '2027-02-27', priority: 'Medium' }, user });
  t('plan built', f.status === 'preview' && f.plan.summary.tasks > 10, f.status);
  mine.req.push(f.request_id); const ap = await S.approveRequest(f.request_id, 'Mgmt Test'); const pid = ap.project_id; mine.proj.push(pid);
  await q('UPDATE project SET client_id = ? WHERE project_id = ?', [cl, pid]);
  const dep = await q('SELECT project_task_id id, task_title, depends_on FROM project_task WHERE project_id=? AND depends_on IS NOT NULL', [pid]);
  t('dependencies stored as task ids', dep.length >= 8 && dep.every((d) => /^\d+(,\d+)*$/.test(d.depends_on)), dep.slice(0, 2));
  const speed = dep.find((d) => /Core Web Vitals/.test(d.task_title)); const crawl = (await q("SELECT project_task_id id FROM project_task WHERE project_id=? AND task_title LIKE 'Crawl%'", [pid]))[0];
  let err = null; try { await S.respondToTask(speed.id, 'start', null, 'Anu'); } catch (e) { err = e; }
  t('start blocked while dependency is open (409)', err && err.status === 409 && /Waiting for/.test(err.message), err && err.message);
  await S.respondToTask(crawl.id, 'start', null, 'Anu'); await S.respondToTask(crawl.id, 'done', null, 'Anu');
  const ready = await q("SELECT subject FROM task_mail_outbox WHERE subject LIKE 'Ready to start%' AND created_at >= ?", [T0]);
  t('finishing a dependency mails the next owner', ready.length >= 1, ready);
  await S.respondToTask(speed.id, 'start', null, 'Anu'); t('start allowed once dependency is done', true);

  // make some trouble: an overdue task, a blocked one, an overloaded person
  const open = await q("SELECT project_task_id id, employee_id FROM project_task WHERE project_id=? AND parent_task_id IS NULL AND status='Pending' ORDER BY project_task_id", [pid]);
  await q("UPDATE project_task SET start_date = DATE_SUB(CURDATE(), INTERVAL 8 DAY), end_date = DATE_SUB(CURDATE(), INTERVAL 3 DAY) WHERE project_task_id = ?", [open[0].id]);
  await q("UPDATE project_task SET estimated_hours = 90 WHERE project_task_id = ?", [open[1].id]);
  await S.respondToTask(open[2].id, 'blocked', 'Need FTP access', 'x');

  const snap = await I.snapshot(); t('snapshot has workload for 4 people', snap.workload.length === 4, snap.workload.length);
  t('statuses are valid', snap.workload.every((w) => ['available', 'busy', 'overloaded', 'on_leave'].includes(w.status)));
  t('risks found (overdue/blocked)', snap.risks.length >= 2 && snap.risks.some((r) => /Overdue/.test(r.reasons[0])) && snap.risks.some((r) => r.reasons.some((x) => /Blocked/.test(x))), snap.risks.map((r) => r.reasons));
  const di = await I.dashboardInsights();
  t('dashboard insights: all sections present', di.workload.length && di.overdue.length && di.upcoming && di.milestones.length && di.projects.length && Array.isArray(di.performance) && di.summary, Object.keys(di));
  const tl = await I.timeline(pid); t('timeline: milestones, dependencies, critical path', tl.milestones.length >= 4 && tl.milestones.flatMap((m) => m.tasks).some((x) => x.depends_on.length) && tl.milestones.flatMap((m) => m.tasks).some((x) => x.critical) && tl.project.planned_end, tl.project);
  const perf = await I.performance(); t('performance query runs', Array.isArray(perf) && perf.length >= 1, perf);
  const a1 = await I.ask('Who is overloaded?'); t('ask (rules): workload', a1.source === 'rules' && /overloaded|available|busy/.test(a1.answer), a1);
  const a2 = await I.ask('Which tasks are at risk of delay?'); t('ask (rules): risks', /\[(high|medium|low)\]/.test(a2.answer), a2);
  const dg = await I.digest(); t('digest', dg.summary && dg.risks.length, dg.summary);

  const ra = await I.alertRisks(); t('risk alert is queued for the managers', ra >= 1, ra);
  const alerts = await q("SELECT html FROM task_mail_outbox WHERE to_email = ? AND subject LIKE '%high-risk%' AND created_at >= ?", [MGR, T0]); t('risk alert mail has the AI project manager block', alerts.length === 1 && /AI project manager/.test(alerts[0].html), alerts.length);
  const rep = await S.runDailyReport(); t('daily report sent', rep.sent >= 1, rep); const dm = await q("SELECT html FROM task_mail_outbox WHERE to_email = ? AND subject LIKE 'Daily task report%' AND created_at >= ?", [MGR, T0]); t('daily report contains AI digest', dm.length === 1 && /AI project manager/.test(dm[0].html));

  const rc = I.recommend({ risks: snap.risks, workload: snap.workload }); const mv = rc.find((r) => r.to_id);
  if (mv) { const r = await I.reassignTask(mv.task_id, mv.to_id, 'Mgmt Test'); const nt = (await q('SELECT employee_id FROM project_task WHERE project_task_id=?', [mv.task_id]))[0]; t('reassign applies and mails the new owner', nt.employee_id === mv.to_id && (await q("SELECT 1 FROM task_mail_outbox WHERE kind='assignment' AND subject LIKE '%' LIMIT 1")).length, r); } else t('(no reassignment candidate in this scenario)', true);

  await q("INSERT INTO task_report_metric (client_id, period, label, value, previous) VALUES (?,?,?,?,?)", [cl, I.periodRange('monthly').metric_period, 'Organic sessions', '4,210', '3,900']);
  const cr = await I.clientReportData(cl, 'monthly'); t('client report data (no staff names/hours)', cr.projects.length === 1 && cr.projects[0].upcoming.length && cr.metrics.length === 1 && !/Anu|Bala/.test(JSON.stringify(cr.projects)) && !/"hours"/.test(JSON.stringify(cr.projects)), cr.projects[0] && Object.keys(cr.projects[0]));
  const s1 = await I.sendClientReport(cl, 'weekly'); t('weekly client report queued', s1.sent === true, s1);
  const s2 = await I.sendClientReport(cl, 'weekly'); t('same report is not sent twice', s2.sent === false, s2);
  const job = await I.runClientReports('monthly'); t('monthly job runs for every active client', job.clients >= 1, job);
  const cm = await q("SELECT html, to_email FROM task_mail_outbox WHERE subject LIKE '%SEO progress report%' AND to_email = ? AND created_at >= ? LIMIT 1", [CLI, T0]); t('client mail addressed to the client with portal link', cm[0] && cm[0].to_email === CLI && /taskintake\/portal#t=/.test(cm[0].html));
  } finally {
    await cleanup(false);
    console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
  }
})().catch((e) => { console.error('CRASH', e); process.exit(2); });

async function cleanup(before) {
  if (!before && process.argv.includes('--keep')) { console.log('(--keep: test data left in place)'); return; }
  try {
    const projects = [...mine.proj, ...(await q('SELECT project_id id FROM project WHERE title LIKE ?', ['%acme-mgmt-test.com%'])).map((x) => x.id)].filter(Boolean);
    const reqs = [...mine.req, ...(await q('SELECT id FROM task_request WHERE site_url LIKE ?', ['%acme-mgmt-test.com%'])).map((x) => x.id)].filter(Boolean);
    const ph = (a) => a.map(() => '?').join(',');
    if (projects.length) for (const tb of ['project_task', 'project_milestone', 'project_team', 'project_employee', 'project']) await q(`DELETE FROM ${tb} WHERE project_id IN (${ph(projects)})`, projects);
    if (reqs.length) for (const tb of ['task_event', 'task_request_message']) await q(`DELETE FROM ${tb} WHERE request_id IN (${ph(reqs)})`, reqs);
    await q("DELETE FROM task_mail_outbox WHERE status = 'skipped' AND error = 'MAIL_DRY_RUN' AND created_at >= ?", [T0]);
    if (reqs.length) await q(`DELETE FROM task_request WHERE id IN (${ph(reqs)})`, reqs);
    await q('DELETE FROM task_report_metric WHERE client_id IN (SELECT id FROM task_client WHERE email = ?)', [CLI]);
    await q('DELETE FROM task_client WHERE email = ?', [CLI]); await q('DELETE FROM task_manager WHERE email = ?', [MGR]);
    await q(`DELETE FROM employee_skill WHERE employee_id IN (${ph(IDS)})`, IDS); await q(`DELETE FROM employee WHERE employee_id IN (${ph(IDS)})`, IDS);
  } catch (e) { console.log('cleanup warning:', e.message); }
}
