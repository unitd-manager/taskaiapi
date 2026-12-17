// test/unit.js - no database needed:  node test/unit.js
// Covers the planner (dependencies, priority, skills, capacity, deadline) and the management logic (workload, risk, forecast, advice, answers, client mail).
const P = require('../services/taskPlanner');
const I = require('../services/insights');
const M = require('../services/mailTemplates');
let pass = 0; let fail = 0;
const t = (name, cond, extra) => { if (cond) pass++; else { fail++; console.log('FAIL:', name, extra === undefined ? '' : JSON.stringify(extra).slice(0, 300)); } };
const day = (s) => P.fromIso(s);
const people = () => [
  { id: 1, name: 'Anu', email: 'a@x.com', skills: { technical: 5 }, load_hours: 0, leave: [] },
  { id: 2, name: 'Bala', email: 'b@x.com', skills: { onpage: 4, content: 3 }, load_hours: 0, leave: [] },
  { id: 3, name: 'Chitra', email: 'c@x.com', skills: { backlinks: 4, local: 3 }, load_hours: 0, leave: [] },
];
const brief = (o) => P.mergeBrief({}, { site_url: 'https://a.com', seo_types: ['technical', 'onpage', 'content', 'backlinks'], priority: 'Medium', ...o });
const flat = (plan) => plan.milestones.flatMap((m) => m.tasks);
const NOW = new Date(2026, 11, 16);   // Wed 16 Dec 2026

/* ---- planner ---- */
{
  const plan = P.buildPlan(brief({}), people(), NOW); const all = flat(plan); const by = Object.fromEntries(all.map((x) => [x.ref, x]));
  t('dependencies: speed starts after crawl ends', by['tech-speed'].start_date > by['tech-crawl'].end_date, [by['tech-crawl'].end_date, by['tech-speed'].start_date]);
  t('dependencies: meta starts after keyword research', by['op-meta'].start_date > by['op-keywords'].end_date);
  t('dependencies: pillar waits for keywords AND gap analysis', by['ct-pillar'].start_date > by['op-keywords'].end_date && by['ct-pillar'].start_date > by['ct-gap'].end_date);
  t('depends_on is exposed on the plan', by['tech-speed'].depends_on.includes('tech-crawl'));
  t('skills respected when people have room', by['tech-crawl'].employee_id === 1 && by['op-keywords'].employee_id === 2 && by['bl-analysis'].employee_id === 3);
  t('a critical chain is marked', all.some((x) => x.critical));
  t('no deadline or overload warnings for a relaxed plan', plan.warnings.every((w) => !/deadline|cap/.test(w)), plan.warnings);
  const rep = P.buildPlan(brief({ seo_types: ['onpage', 'content'], template_code: 'monthly-seo' }), people(), NOW);
  t('plan has per-task start/end', flat(rep).every((x) => x.start_date && x.end_date && x.start_date <= x.end_date));
}
{ // priority: High work is scheduled before Low when one person does everything
  const structure = [{ key: 'onpage', title: 'On-page', type: 'onpage', tasks: [
    { ref: 'low1', title: 'Low job', hours: 6, skill: 'onpage', priority: 'Low', subtasks: [] },
    { ref: 'high1', title: 'High job', hours: 6, skill: 'onpage', priority: 'High', subtasks: [] }] }];
  const plan = P.buildPlan({ structure, priority: 'Medium' }, [people()[1]], NOW); const by = Object.fromEntries(flat(plan).map((x) => [x.ref, x]));
  t('priority: High task gets the earlier slot', by.high1.start_date < by.low1.start_date, [by.high1.start_date, by.low1.start_date]);
}
{ // deadline: tight deadline -> warning, suggestions, automatic High priority
  const plan = P.buildPlan(brief({ deadline: '2026-12-22' }), people(), NOW); const all = flat(plan);
  t('deadline overshoot warns', plan.warnings.some((w) => /after the 2026-12-22 deadline/.test(w)), plan.warnings);
  t('deadline overshoot gives suggestions', plan.suggestions.length >= 2, plan.suggestions);
  t('tasks near the deadline become High automatically', all.some((x) => x.priority === 'High' && x.priority_reason));
  t('slack_days is set when a deadline exists', all.every((x) => typeof x.slack_days === 'number'));
}
{ // capacity: nobody over the cap, unless everyone is
  const busy = people().map((p) => ({ ...p, load_hours: 62 }));
  const plan = P.buildPlan(brief({ seo_types: ['onpage'] }), busy, NOW);
  t('overload warning when nobody has room', plan.warnings.some((w) => /workload cap/.test(w)), plan.warnings);
  const mixed = people(); mixed[1].load_hours = 70;   // the only on-page person is full
  const p2 = P.buildPlan(brief({ seo_types: ['onpage'] }), mixed, NOW);
  t('full skilled person: work moves to someone with room + warning', flat(p2).every((x) => x.employee_id !== 2) && p2.warnings.some((w) => /without the matching skill/.test(w)), p2.warnings);
}
{ // leave is respected
  const lv = people(); lv[0].leave = [{ from: '2026-12-16', to: '2026-12-22' }];
  const plan = P.buildPlan(brief({ seo_types: ['technical'] }), lv, NOW); const first = flat(plan).find((x) => x.employee_id === 1);
  t('leave: nothing scheduled for Anu during leave', !first || first.start_date > '2026-12-22', first && first.start_date);
}

/* ---- insights: workload ---- */
const TODAY = '2026-12-16';
const task = (o) => ({ id: 1, project_id: 1, project_title: 'Acme SEO', title: 'Task', employee_id: 1, employee_name: 'Anu', status: 'Pending', completion: 0, start_date: '2026-12-16', end_date: '2026-12-18', hours: 6, priority: '3', response_status: 'accepted', notified_at: null, depends_on: '', skill: 'technical', ...o });
{
  const ppl = [{ id: 1, name: 'Anu', email: 'a@x', skills: { technical: 5 }, leave: [] }, { id: 2, name: 'Bala', email: 'b@x', skills: { onpage: 4 }, leave: [] }, { id: 3, name: 'Chitra', email: 'c@x', skills: { technical: 3 }, leave: [{ from: '2026-12-15', to: '2026-12-31' }] }, { id: 4, name: 'Dev', email: 'd@x', skills: { technical: 2 }, leave: [] }];
  const tasks = [task({ id: 1, hours: 40 }), task({ id: 2, hours: 40 }), task({ id: 3, employee_id: 2, employee_name: 'Bala', hours: 55 }), task({ id: 4, employee_id: 4, hours: 10 })];
  const w = Object.fromEntries(I.buildWorkload({ people: ppl, tasks, today: TODAY }).map((x) => [x.name, x]));
  t('workload: 80h on one person = overloaded', w.Anu.status === 'overloaded', w.Anu);
  t('workload: 55h = busy', w.Bala.status === 'busy', w.Bala);
  t('workload: on leave', w.Chitra.status === 'on_leave' && w.Chitra.on_leave_until === '2026-12-31', w.Chitra);
  t('workload: light load = available with free hours', w.Dev.status === 'available' && w.Dev.free_hours > 50, w.Dev);
  t('workload: completed work is ignored', I.buildWorkload({ people: ppl, tasks: [task({ status: 'Completed', hours: 90 })], today: TODAY })[0].status === 'available');
}
/* ---- insights: risks, forecast, advice ---- */
{
  const ppl = [{ id: 1, name: 'Anu', email: 'a@x', skills: { technical: 5 }, leave: [] }, { id: 2, name: 'Bala', email: 'b@x', skills: { technical: 4 }, leave: [] }];
  const tasks = [
    task({ id: 10, title: 'Crawl audit', end_date: '2026-12-12', start_date: '2026-12-09', hours: 80 }),                       // overdue + makes Anu overloaded
    task({ id: 11, title: 'Fix speed', depends_on: '10', start_date: '2026-12-14', end_date: '2026-12-20', hours: 6 }),        // waits for a late task
    task({ id: 12, title: 'Unowned', employee_id: null, employee_name: null }),
    task({ id: 13, title: 'Blocked one', status: 'OnHold', blocked_reason: 'Need FTP access', employee_id: 2, employee_name: 'Bala' }),
    task({ id: 14, title: 'Fine task', employee_id: 2, employee_name: 'Bala', start_date: '2026-12-17', end_date: '2026-12-30', hours: 2 }),
    task({ id: 15, title: 'Done task', status: 'Completed', employee_id: 2 }),
  ];
  const wl = I.buildWorkload({ people: ppl, tasks, today: TODAY });
  const risks = I.scoreRisks({ tasks, workload: wl, today: TODAY, now: new Date(2026, 11, 16, 9) }); const r = Object.fromEntries(risks.map((x) => [x.id, x]));
  t('risk: overdue task is high', r[10] && r[10].level === 'high' && r[10].reasons.some((x) => /Overdue by 4/.test(x)), r[10]);
  t('risk: dependent on a late task is flagged', r[11] && r[11].reasons.some((x) => /Waiting for "Crawl audit"/.test(x)), r[11]);
  t('risk: forecast moves beyond the plan for a late dependency', r[11] && r[11].forecast_end > '2026-12-20', r[11] && r[11].forecast_end);
  t('risk: unassigned and blocked tasks flagged', r[12] && r[12].reasons.includes('Nobody is assigned') && r[13] && /Need FTP access/.test(r[13].reasons[0]));
  t('risk: healthy and completed tasks are not listed', !r[14] && !r[15]);
  t('risk: overdue task blocks another, so it counts dependents', r[10].dependents === 1);
  t('risk: sorted by score', risks.every((x, i) => i === 0 || risks[i - 1].score >= x.score));
  const fc = I.forecastProjects({ tasks, risks, today: TODAY })[0];
  t('forecast: project is late with a delay in days', fc.delay_days > 0 && fc.health === 'late', fc);
  const bn = I.findBottlenecks({ risks, workload: wl, tasks });
  t('bottleneck: overloaded person with waiting tasks is reported', bn.some((b) => b.kind === 'person' && b.name === 'Anu' && /waiting on their work/.test(b.detail)), bn);
  const recs = I.recommend({ risks, workload: wl });
  const move = recs.find((x) => x.task_id === 11 || x.task_id === 10);
  t('advice: at-risk task of an overloaded person is moved to someone with room and skill', recs.some((x) => x.to === 'Bala'), recs);
  t('advice: unassigned task gets a proposed owner', recs.some((x) => x.task_id === 12 && x.to_id), recs);
  const snap = { today: TODAY, workload: wl, risks, projects: [fc], intake: tasks, bottlenecks: bn, recommendations: recs };
  t('summary mentions overdue and overloaded', /overdue/.test(I.ruleSummary(snap)) && /Overloaded: Anu/.test(I.ruleSummary(snap)), I.ruleSummary(snap));
  t('ask: who is available', /Bala/.test(I.answerByRules('Who is available to take more work?', snap)));
  t('ask: overdue', /Crawl audit/.test(I.answerByRules('what is overdue', snap)));
  t('ask: delays for a named project', /Acme SEO: .*forecast/.test(I.answerByRules('will Acme slip?', snap)), I.answerByRules('will Acme slip?', snap));
  t('ask: reassignments', /->|→/.test(I.answerByRules('what should I reassign', snap)) || /move/.test(I.answerByRules('what should I reassign', snap)));
  t('upcoming deadlines list', I.upcomingFrom(tasks, TODAY, 7).some((x) => x.title === 'Unowned') && !I.upcomingFrom(tasks, TODAY, 7).some((x) => x.title === 'Done task'));
  t('overdue list', I.overdueFrom(tasks, TODAY).map((x) => x.title).includes('Crawl audit'));
}
/* ---- reports and mail ---- */
{
  const mon = I.periodRange('monthly', new Date(2027, 0, 1)); const wk = I.periodRange('weekly', new Date(2026, 11, 16));
  t('monthly report covers the previous calendar month', mon.from === '2026-12-01' && mon.to === '2026-12-31' && mon.metric_period === '2026-12', mon);
  t('weekly report covers 7 days', wk.from === '2026-12-09' && wk.to === '2026-12-16');
  t('addWorkdays skips Sunday', I.addWorkdays('2026-12-19', 1) === '2026-12-21');
  const report = { kind: 'monthly', period: mon, metrics: [{ label: 'Organic sessions', value: '4,210', previous: '3,900' }], projects: [{ title: 'Acme SEO', site_url: 'acme.com', status: 'In progress', progress: 55, planned_end: '2027-01-10', expected_end: '2027-01-14', health: 'delayed',
    milestones: [{ title: 'Technical SEO', from_date: '2026-12-01', to_date: '2026-12-12', status: 'Completed' }], completed: ['Crawl audit'], upcoming: [{ title: 'Keyword research', start_date: '2027-01-02', end_date: '2027-01-03' }] }] };
  const m = M.clientProgressMail({ client: { name: 'Ravi' }, report, portalUrl: 'https://api/taskintake/portal#t=abc' });
  t('client mail has period, completed, upcoming, milestones and metrics', /December 2026/.test(m.subject) && /Crawl audit/.test(m.html) && /Keyword research/.test(m.html) && /Technical SEO/.test(m.html) && /Organic sessions/.test(m.html));
  t('client mail hides staff names and hours', !/Anu|Bala| h\b|hours/i.test(m.html.replace(/<style[\s\S]*?<\/style>/g, '')) );
  const d = M.dailyReportMail({ date: TODAY, projects: [], people: [], totals: { open: 1, overdue: 1, blocked: 0, awaiting: 0, doneToday: 0 }, digest: { summary: 'Two risks.', risks: [{ level: 'high', title: 'Crawl audit', project_title: 'Acme', employee_name: 'Anu', reasons: ['Overdue by 4 day(s)'], forecast_end: '2026-12-21' }], recommendations: [], due_soon: [] } });
  t('daily report embeds the AI digest', /AI project manager/.test(d.html) && /Crawl audit/.test(d.html));
  t('dependency mail has start button', /Start this task/.test(M.dependencyReadyMail({ employee: { name: 'A' }, task: { task_title: 'X', start_date: '2026-12-17', end_date: '2026-12-18' }, project: { title: 'P' }, finished: 'Y', respondLink: 'https://x/y' }).html));
}
/* ---- free-text requirement -> only the related tasks ---- */
(async () => {
  const C = require('../services/taskCatalog'); const LLM = require('../services/llm');
  const codes = (txt) => C.matchTasks(txt).map((x) => x.code).sort().join(',');
  t('"keyword optimization" -> only keyword research', codes('keyword optimization') === 'op-keywords', codes('keyword optimization'));
  t('two specific asks -> two tasks', codes('please add schema markup and fix broken links') === 'tech-redirects,tech-schema', codes('please add schema markup and fix broken links'));
  t('"full SEO" is a whole package, not specific tasks', C.wantsWholePackage('Full SEO for acme.com') && C.wantsWholePackage('complete seo package') && !C.wantsWholePackage('keyword optimization'));
  t('unrelated text matches nothing', codes('hello how are you') === '' && codes('') === '');
  const sg = await LLM.suggest('keyword optimization', []);
  t('suggest(): only the matching task, no package ticked', sg.types.length === 0 && sg.tasks.length === 1 && sg.tasks[0].code === 'op-keywords' && sg.tasks[0].subtasks.length === 3, sg);
  const sg2 = await LLM.suggest('Full SEO for my site', []);
  t('suggest(): full SEO still means the packages', sg2.types.length >= 4 && sg2.tasks.length === 0, sg2);
  const picked = LLM.sanitizeTasks(C.matchTasks('keyword optimization and meta descriptions'), 8);
  const plan = P.buildPlan(P.mergeBrief({}, { site_url: 'https://a.com', seo_types: [], custom_tasks: picked }), people(), NOW); const all = flat(plan);
  t('plan has only the requested tasks', all.map((x) => x.ref).sort().join(',') === 'op-keywords,op-meta', all.map((x) => x.ref));
  t('requested tasks keep their dependency (meta after keywords)', all.find((x) => x.ref === 'op-meta').start_date > all.find((x) => x.ref === 'op-keywords').end_date);
  const both = P.buildPlan(P.mergeBrief({}, { site_url: 'https://a.com', seo_types: ['onpage'], custom_tasks: picked }), people(), NOW);
  t('a package plus the same task does not duplicate it', flat(both).filter((x) => x.ref === 'op-keywords').length === 1);
  console.log(`\n${pass} passed, ${fail} failed`); process.exit(fail ? 1 : 0);
})();
