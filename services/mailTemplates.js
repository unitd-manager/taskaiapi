// services/mailTemplates.js — HTML emails + signed one-click links.
// All mail is only *queued* in task_mail_outbox; n8n's "Mail Dispatcher" workflow sends it.
const crypto = require('crypto');

const SECRET = () => process.env.INTAKE_LINK_SECRET || 'change-me-in-env';
const API = () => (process.env.PUBLIC_API_BASE || 'http://localhost:3007').replace(/\/$/, '');
const CRM = () => (process.env.PMS_FRONTEND_URL || 'http://localhost:3000').replace(/\/$/, '');

const sign = (payload) => crypto.createHmac('sha256', SECRET()).update(String(payload)).digest('hex').slice(0, 32);
const verify = (payload, sig) => {
  const a = Buffer.from(sign(payload)); const b = Buffer.from(String(sig || ''));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
};

const link = {
  approve: (reqId) => `${API()}/taskintake/email/approve/${reqId}/${sign(`approve:${reqId}`)}`,
  reject: (reqId) => `${API()}/taskintake/email/reject/${reqId}/${sign(`reject:${reqId}`)}`,
  respond: (taskId, action) => `${API()}/taskintake/email/respond/${taskId}/${action}/${sign(`task:${taskId}:${action}`)}`,
  respondAll: (reqId, empId) => `${API()}/taskintake/email/respond-all/${reqId}/${empId}/${sign(`all:${reqId}:${empId}`)}`,
  portal: (token) => `${API()}/taskintake/portal#t=${token}`,
  crmRequest: (reqId) => `${CRM()}/#/TaskIntake?request=${reqId}`,
  crmProject: (projectId) => `${CRM()}/#/ProjectEdit/${projectId}`,
};

const esc = (s) => String(s == null ? '' : s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const PRIO = { 1: 'High', 2: 'High', 3: 'Medium', 4: 'Low', 5: 'Low' };
const prioLabel = (p) => PRIO[p] || p || 'Medium';
const prioColor = (p) => ({ High: '#c62828', Medium: '#e08a00', Low: '#2e7d32' }[prioLabel(p)] || '#555');

const BRAND = () => process.env.MAIL_BRAND_NAME || 'Unitd Technologies';
const COLOR = () => process.env.MAIL_BRAND_COLOR || '#0f2a43';
const ACCENT = () => process.env.MAIL_ACCENT_COLOR || '#1a6fe0';

const btn = (href, label, color) => `<table role="presentation" cellpadding="0" cellspacing="0" style="display:inline-table;margin:4px 8px 4px 0"><tr><td style="background:${color || ACCENT()};border-radius:8px">
<a href="${esc(href)}" style="display:inline-block;padding:11px 20px;color:#ffffff;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;text-decoration:none">${esc(label)}</a></td></tr></table>`;

const chip = (text, color) => `<span style="display:inline-block;background:${color}1a;color:${color};border:1px solid ${color}55;border-radius:10px;padding:1px 9px;font-size:11px;font-weight:700">${esc(text)}</span>`;

/** Row of big numbers: stats([['Tasks', 12], ['Hours', 40], ['Finish', '2026-12-30']]) */
const stats = (items) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="8" style="margin:14px -8px"><tr>${items.map(([k, v]) =>
  `<td align="center" style="background:#f3f6fa;border-radius:10px;padding:12px 6px"><div style="font-size:20px;font-weight:700;color:${COLOR()}">${esc(v)}</div><div style="font-size:11px;color:#6b7785;text-transform:uppercase;letter-spacing:.6px;margin-top:2px">${esc(k)}</div></td>`).join('')}</tr></table>`;

const note = (html, kind = 'info') => { const c = { info: ['#eef5ff', '#1a6fe0'], warn: ['#fff6e8', '#e08a00'], ok: ['#eef8ef', '#2e7d32'] }[kind]; return `<div style="background:${c[0]};border-left:4px solid ${c[1]};border-radius:6px;padding:11px 14px;margin:14px 0;font-size:13px;color:#33404d">${html}</div>`; };

const shell = (title, inner, pre = '') => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#eef1f5;font-family:Arial,Helvetica,sans-serif;color:#222">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(pre || title)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 10px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;width:100%;background:#ffffff;border-radius:14px;overflow:hidden;border:1px solid #e1e6ec">
<tr><td style="background:${COLOR()};padding:20px 28px 18px">
  <div style="color:#9fb4c9;font-size:11px;letter-spacing:1.6px;text-transform:uppercase;font-weight:700">${esc(BRAND())}</div>
  <div style="color:#ffffff;font-size:21px;font-weight:700;line-height:1.3;margin-top:6px">${esc(title)}</div></td></tr>
<tr><td style="height:4px;background:${ACCENT()};line-height:4px;font-size:0">&nbsp;</td></tr>
<tr><td style="padding:26px 28px 22px;font-size:14px;line-height:1.6;color:#2a3440">${inner}</td></tr>
<tr><td style="padding:16px 28px;background:#f7f9fb;border-top:1px solid #e9edf1;color:#8a94a0;font-size:11px;line-height:1.6">
  ${esc(BRAND())} &middot; Project Management System<br>This is an automated message. The buttons in it are personal &mdash; please do not forward this email.</td></tr>
</table></td></tr></table></body></html>`;

const th = 'text-align:left;padding:8px 10px;background:#f3f6fa;font-size:11px;color:#6b7785;text-transform:uppercase;letter-spacing:.5px;border-bottom:1px solid #e3e8ee';
const td = 'padding:10px;border-bottom:1px solid #eef1f4;font-size:13px;vertical-align:top';

function planTable(plan) {
  return plan.milestones.map((m) => `
    <div style="margin:18px 0 6px;font-size:14px;font-weight:700;color:${COLOR()}">${esc(m.title)} <span style="color:#8a94a0;font-weight:400;font-size:12px">&nbsp;${esc(m.from_date)} &rarr; ${esc(m.to_date)}</span></div>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e8ee;border-radius:8px;border-collapse:separate;overflow:hidden">
      <tr><th style="${th}">Task</th><th style="${th}">Owner</th><th style="${th}">Dates</th><th style="${th};text-align:right">Hrs</th></tr>
      ${m.tasks.map((t, i) => `<tr style="background:${i % 2 ? '#fbfcfd' : '#ffffff'}"><td style="${td}"><b>${esc(t.title)}</b>${t.subtasks.length ? `<div style="color:#8a94a0;font-size:11px;margin-top:2px">${t.subtasks.length} subtasks</div>` : ''}</td>
        <td style="${td}">${esc(t.employee_name || 'Unassigned')}</td><td style="${td};white-space:nowrap">${esc(t.start_date)}<br><span style="color:#8a94a0">&rarr; ${esc(t.end_date)}</span></td>
        <td style="${td};text-align:right">${esc(t.hours)}</td></tr>`).join('')}
    </table>`).join('');
}

/* 1. Preview to the manager (email-in + "send me the preview"). */
function previewMail({ request, plan, client = null }) {
  const s = plan.summary;
  const warn = plan.warnings.length ? note(plan.warnings.map((w) => `&#9888; ${esc(w)}`).join('<br>'), 'warn') : '';
  const adj = plan.adjustments.length ? `<p style="color:#6b7785;font-size:12px;margin:6px 0">Adjusted for this site: ${plan.adjustments.map(esc).join('; ')}</p>` : '';
  const who = client ? note(`<b>${esc(client.name || client.email)}</b>${client.company ? ` &middot; ${esc(client.company)}` : ''} (${esc(client.email)}) sent this request via <b>${esc(request.source)}</b>. The client has been told the team will review it.`) : '';
  return {
    subject: `[TR-${request.id}] ${client ? 'Client request' : 'Plan'} to approve: ${plan.project.title}`,
    html: shell(client ? 'Client request waiting for your approval' : 'Task plan ready for your approval', `
      ${who}
      <div style="font-size:18px;font-weight:700;color:${COLOR()}">${esc(plan.project.title)}</div>
      <div style="color:#6b7785;margin-top:2px">${esc(plan.project.site_url || '')} &nbsp;&middot;&nbsp; Due <b>${esc(plan.project.end_date)}</b> &nbsp;&middot;&nbsp; ${chip(`${esc(plan.project.priority)} priority`, prioColor(plan.project.priority))}</div>
      ${stats([['Tasks', s.tasks], ['Subtasks', s.subtasks], ['Hours', s.total_hours], ['Finish', s.finishes]])}
      ${s.people.length ? `<div style="font-size:13px;color:#4a5663"><b>Team:</b> ${s.people.map((p) => `${esc(p.name)} (${p.hours}h)`).join(' &middot; ')}</div>` : ''}
      ${warn}${adj}
      <div style="margin:18px 0 4px">${btn(link.approve(request.id), 'Approve & assign', '#2e7d32')}${btn(link.crmRequest(request.id), 'Edit in CRM', ACCENT())}${btn(link.reject(request.id), 'Reject', '#c62828')}</div>
      ${planTable(plan)}
      <p style="color:#8a94a0;font-size:12px;margin-top:18px">Nothing is created or sent to the team until you approve.${client ? ' Rejecting also emails the client.' : ''}</p>`, `${s.tasks} tasks, ${s.total_hours} hours, finish ${s.finishes}`),
  };
}

/* 2. Missing information (email-in). */
function infoNeededMail({ request, question }) {
  return {
    subject: `[TR-${request.id}] More info needed for your SEO task request`,
    html: shell('A few details are missing', `
      <p>Thanks &mdash; I started your task request but need a bit more:</p>
      <p style="background:#f0f6ff;border-left:4px solid #1a73e8;padding:10px 12px">${esc(question)}</p>
      <p>Just <b>reply to this email</b> with the answer (keep <code>[TR-${request.id}]</code> in the subject) and I will rebuild the plan.</p>`),
  };
}

/* 3. Assignment to an employee: all their tasks of one approved request, with accept / reject / help buttons. */
function assignmentMail({ employee, project, request, tasks }) {
  const hrs = tasks.reduce((a, t) => a + Number(t.estimated_hours || 0), 0);
  const first = tasks.map((t) => t.start_date).sort()[0]; const last = tasks.map((t) => t.end_date).sort().slice(-1)[0];
  return {
    subject: `${tasks.length} new task${tasks.length === 1 ? '' : 's'} for you: ${project.title}`,
    html: shell(`${tasks.length} new task${tasks.length === 1 ? '' : 's'} assigned to you`, `
      <p style="margin:0 0 6px">Hi ${esc(employee.name)},</p>
      <p style="margin:0">You have been assigned work on <b>${esc(project.title)}</b>${project.site_url ? ` &middot; ${esc(project.site_url)}` : ''}.</p>
      ${stats([['Tasks', tasks.length], ['Hours', Math.round(hrs * 10) / 10], ['From', first], ['Until', last]])}
      <div>${btn(link.respondAll(request.id, employee.id), 'Accept all tasks', '#2e7d32')}${btn(link.crmProject(project.id), 'Open in CRM', ACCENT())}</div>
      ${tasks.map((t) => `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e8ee;border-radius:10px;margin-top:12px;border-collapse:separate"><tr><td style="padding:12px 14px">
        <div style="font-size:14px;font-weight:700;color:${COLOR()}">${esc(t.task_title)}</div>
        <div style="margin:5px 0;color:#6b7785;font-size:12px">${esc(t.start_date)} &rarr; ${esc(t.end_date)} &nbsp;&middot;&nbsp; ${esc(t.estimated_hours)} h &nbsp;&middot;&nbsp; ${chip(`${prioLabel(t.priority)} priority`, prioColor(t.priority))}</div>
        ${t.subtasks && t.subtasks.length ? `<ul style="margin:6px 0 4px 18px;padding:0;color:#5f6b76;font-size:12px">${t.subtasks.map((x) => `<li>${esc(x.task_title)} (${esc(x.estimated_hours)}h)</li>`).join('')}</ul>` : ''}
        <div style="margin-top:8px;font-size:13px"><a href="${link.respond(t.project_task_id, 'accept')}" style="color:#2e7d32;font-weight:700;text-decoration:none">&#10003; Accept</a> &nbsp;&nbsp;
          <a href="${link.respond(t.project_task_id, 'reject')}" style="color:#c62828;text-decoration:none">&#10007; Reject</a> &nbsp;&nbsp;
          <a href="${link.respond(t.project_task_id, 'help')}" style="color:#e08a00;text-decoration:none">? Need help</a></div></td></tr></table>`).join('')}
      <p style="color:#8a94a0;font-size:12px;margin-top:16px">After you accept, the reminder emails give you one-click links to mark a task In progress, Completed or Blocked.</p>`, `${tasks.length} tasks, ${Math.round(hrs)} hours, ${first} to ${last}`),
  };
}

/* 4. Employee response -> manager. */
function responseMail({ task, employee, action, note, project }) {
  const label = { reject: 'rejected', help: 'asked for help on', blocked: 'is blocked on', accept: 'accepted' }[action] || action;
  return {
    subject: `${employee.name} ${label} "${task.task_title}"`,
    html: shell(`${employee.name} ${label} a task`, `
      <p><b>${esc(task.task_title)}</b> &middot; ${esc(project.title)}<br>Due ${esc(task.end_date)} &middot; ${esc(task.estimated_hours)}h</p>
      ${note ? `<p style="background:#fff4e5;border-left:4px solid #e08a00;padding:10px 12px">${esc(note)}</p>` : ''}
      <p>${btn(link.crmProject(project.id), 'Reassign / open project', '#1a73e8')}</p>`),
  };
}

/* 5. Reminder digest for one employee. */
function reminderMail({ employee, groups }) {
  const sect = (title, color, rows) => rows.length ? `<p style="margin:14px 0 4px;font-weight:700;color:${color}">${esc(title)} (${rows.length})</p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec">${rows.map((t) => `<tr><td style="${td}"><b>${esc(t.task_title)}</b><div style="font-size:11px;color:#8a94a0">${esc(t.project_title)} &middot; due ${esc(t.end_date)}</div></td>
      <td style="${td};white-space:nowrap;text-align:right">${t.response_status === 'awaiting' ? `<a href="${link.respond(t.project_task_id, 'accept')}" style="color:#2e7d32;font-weight:700">Accept</a><br>` : ''}
      ${t.status === 'Pending' && t.response_status !== 'awaiting' ? `<a href="${link.respond(t.project_task_id, 'start')}" style="color:#1a73e8">Start</a><br>` : ''}
      <a href="${link.respond(t.project_task_id, 'done')}" style="color:#2e7d32">Mark done</a><br><a href="${link.respond(t.project_task_id, 'blocked')}" style="color:#c62828">Blocked</a></td></tr>`).join('')}</table>` : '';
  return {
    subject: `Task reminder: ${groups.overdue.length} overdue, ${groups.due.length} due soon, ${groups.awaiting.length} awaiting reply`,
    html: shell('Your task reminders', `<p>Hi ${esc(employee.name)},</p>
      ${sect('Overdue', '#c62828', groups.overdue)}${sect('Due today / tomorrow', '#e08a00', groups.due)}${sect('Waiting for your response', '#1a73e8', groups.awaiting)}`),
  };
}

/* 6. Escalation to managers. */
function escalationMail({ items }) {
  return {
    subject: `Escalation: ${items.length} task${items.length === 1 ? '' : 's'} need attention`,
    html: shell('Tasks need your attention', `<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec">
      <tr><th style="${th}">Task</th><th style="${th}">Assignee</th><th style="${th}">Issue</th></tr>
      ${items.map((i) => `<tr><td style="${td}"><b>${esc(i.task_title)}</b><div style="font-size:11px;color:#8a94a0">${esc(i.project_title)} &middot; due ${esc(i.end_date)}</div></td>
        <td style="${td}">${esc(i.employee_name || 'Unassigned')}</td><td style="${td}">${esc(i.reason)}</td></tr>`).join('')}</table>
      <p style="margin-top:14px">${items[0] ? btn(link.crmProject(items[0].project_id), 'Open in CRM', '#1a73e8') : ''}</p>`),
  };
}

/* 7. Daily management report. */
function dailyReportMail({ date, projects, people, totals, digest }) {
  const bar = (p) => `<div style="background:#e8edf2;border-radius:4px;height:8px;width:140px"><div style="background:#2e7d32;height:8px;border-radius:4px;width:${Math.min(100, p)}%"></div></div>`;
  return {
    subject: `Daily task report - ${date}`,
    html: shell(`Daily report - ${date}`, `
      ${digest ? aiDigestBlock(digest) : ''}
      <p>${totals.open} open &middot; <b style="color:#c62828">${totals.overdue} overdue</b> &middot; ${totals.blocked} blocked &middot; ${totals.awaiting} awaiting acceptance &middot; ${totals.doneToday} completed today</p>
      <p style="margin:14px 0 4px;font-weight:700">Project progress</p>
      <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec"><tr><th style="${th}">Project</th><th style="${th}">Progress</th><th style="${th}">Overdue</th><th style="${th}">Due</th></tr>
      ${projects.map((p) => `<tr><td style="${td}">${esc(p.title)}</td><td style="${td}">${bar(p.progress)} ${p.progress}%</td><td style="${td}">${p.overdue}</td><td style="${td}">${esc(p.end_date || '')}</td></tr>`).join('') || `<tr><td style="${td}" colspan="4">No active projects</td></tr>`}</table>
      <p style="margin:14px 0 4px;font-weight:700">Team</p>
      <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec"><tr><th style="${th}">Employee</th><th style="${th}">Open hrs</th><th style="${th}">Done (7d)</th><th style="${th}">Overdue</th></tr>
      ${people.map((p) => `<tr><td style="${td}">${esc(p.name)}</td><td style="${td}">${p.open_hours}</td><td style="${td}">${p.done_week}</td><td style="${td}">${p.overdue}</td></tr>`).join('')}</table>`),
  };
}


/* ---------------------------- client-facing mails (no staff names, no hours) ---------------------------- */
function clientPlanTable(plan) {
  return plan.milestones.map((m) => `<p style="margin:12px 0 4px;font-weight:700">${esc(m.title)} <span style="color:#8a94a0;font-weight:400">(${esc(m.from_date)} &rarr; ${esc(m.to_date)})</span></p>
    <ul style="margin:0 0 0 18px;padding:0;color:#394552">${m.tasks.map((t) => `<li>${esc(t.title)}</li>`).join('')}</ul>`).join('');
}
function clientAckMail({ client, request, plan }) {
  return { subject: `[TR-${request.id}] We received your SEO request: ${plan.project.title}`,
    html: shell('Request received', `<p>Hi ${esc(client.name || 'there')},</p>
      <p>Thanks &mdash; your request for <b>${esc(plan.project.site_url || plan.project.title)}</b> is with our team for review. You will get another email as soon as it is approved and work starts.</p>
      <p>${plan.summary.tasks} tasks &middot; planned finish <b>${esc(plan.summary.finishes)}</b> &middot; requested due ${esc(plan.project.end_date)}</p>${clientPlanTable(plan)}`) };
}
function clientInfoMail({ request, question, refused = false }) {
  return { subject: refused ? 'Your SEO request could not be created' : `[TR-${request.id}] A little more detail needed for your SEO request`,
    html: shell(refused ? 'We could not create this request' : 'A few details are missing', refused ? `<p>${esc(question)}</p>` : `
      <p>Thanks &mdash; we started your request but need one more thing:</p>
      <p style="background:#f0f6ff;border-left:4px solid #1a73e8;padding:10px 12px">${esc(question)}</p>
      <p>Just <b>reply to this email</b> with the answer (keep <code>[TR-${request.id}]</code> in the subject).</p>`) };
}
function clientApprovedMail({ client, plan, request }) {
  return { subject: `[TR-${request.id}] Approved - work is starting: ${plan.project.title}`,
    html: shell('Your SEO work is approved', `<p>Hi ${esc(client.name || 'there')},</p>
      <p>Good news &mdash; <b>${esc(plan.project.title)}</b> is approved and our team has been assigned. ${plan.summary.tasks} tasks are planned to finish by <b>${esc(plan.summary.finishes)}</b>.</p>${clientPlanTable(plan)}
      <p style="color:#8a94a0;font-size:12px;margin-top:14px">We will email you when the work is completed.</p>`) };
}
function clientRejectedMail({ client, request, reason }) {
  return { subject: `[TR-${request.id}] Update on your SEO request`,
    html: shell('We could not start this request', `<p>Hi ${esc(client.name || 'there')},</p>
      <p>Your SEO request${request.site_url ? ` for <b>${esc(request.site_url)}</b>` : ''} was not approved as submitted.</p>
      ${reason ? `<p style="background:#fff4e5;border-left:4px solid #e08a00;padding:10px 12px">${esc(reason)}</p>` : ''}
      <p>Your account manager will be in touch, or simply send a new request with the changes.</p>`) };
}
function clientCompletedMail({ client, project }) {
  return { subject: `Completed: ${project.title}`,
    html: shell('Your SEO work is complete', `<p>Hi ${esc(client.name || 'there')},</p><p>All planned tasks for <b>${esc(project.title)}</b>${project.site_url ? ` (${esc(project.site_url)})` : ''} are now completed. Your account manager will share the results.</p>`) };
}
function clientInviteMail({ client, token }) {
  return { subject: 'Your SEO request portal',
    html: shell('Create SEO tasks in one place', `<p>Hi ${esc(client.name || 'there')},</p>
      <p>Use your private link to request SEO work: chat with our assistant, fill a quick form, pick a ready-made package or upload an audit. No password needed.</p>
      <p>${btn(link.portal(token), 'Open my portal', '#1a73e8')}</p>
      <p style="color:#5f6b76;font-size:13px">You can also just email your request to our SEO tasks address from <b>${esc(client.email)}</b>.</p>
      <p style="color:#8a94a0;font-size:12px">This link is personal &mdash; please do not forward it.</p>`) };
}

/* Small public pages (confirm / result) for the email links. */
const page = (title, body) => `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title></head>
<body style="font-family:Arial,sans-serif;background:#f4f6f8;margin:0"><div style="max-width:460px;margin:60px auto;background:#fff;border:1px solid #e3e7ec;border-radius:10px;padding:26px">
<h2 style="margin-top:0;color:#0f2a43">${esc(title)}</h2>${body}</div></body></html>`;

/* ---- AI project manager blocks ---- */
const LEVEL = { high: '#c62828', medium: '#e08a00', low: '#6b7785' };
function aiDigestBlock(d) {
  const risks = (d.risks || []).map((r) => `<tr><td style="${td}">${chip(r.level, LEVEL[r.level])}</td><td style="${td}"><b>${esc(r.title)}</b><br><span style="color:#6b7785">${esc(r.project_title)} &middot; ${esc(r.employee_name || 'unassigned')}</span></td><td style="${td}">${esc((r.reasons || []).slice(0, 2).join('; '))}</td><td style="${td}">${esc(r.forecast_end || '')}</td></tr>`).join('');
  const recs = (d.recommendations || []).map((r) => `<li>${esc(r.task)} <span style="color:#6b7785">(${esc(r.project)})</span>${r.to ? ` &rarr; <b>${esc(r.to)}</b>` : ''}: ${esc(r.reason)}</li>`).join('');
  const soon = (d.due_soon || []).map((t) => `<li>${esc(t.title)} <span style="color:#6b7785">(${esc(t.project)}${t.employee ? `, ${esc(t.employee)}` : ''})</span> &mdash; ${t.in_days === 0 ? 'today' : `in ${t.in_days} day(s)`}</li>`).join('');
  return `${note(`<b>AI project manager</b><br>${esc(d.summary)}`, (d.risks || []).some((r) => r.level === 'high') ? 'warn' : 'info')}
    ${risks ? `<p style="margin:14px 0 4px;font-weight:700">Tasks most at risk</p><table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec"><tr><th style="${th}">Risk</th><th style="${th}">Task</th><th style="${th}">Why</th><th style="${th}">Forecast end</th></tr>${risks}</table>` : ''}
    ${recs ? `<p style="margin:14px 0 4px;font-weight:700">Suggested reassignments</p><ul style="margin:0;padding-left:18px">${recs}</ul>` : ''}
    ${soon ? `<p style="margin:14px 0 4px;font-weight:700">Deadlines in the next 3 days</p><ul style="margin:0;padding-left:18px">${soon}</ul>` : ''}`;
}
function riskAlertMail({ risks, recommendations, summary }) {
  return { subject: `${risks.length} high-risk task(s) need attention`, html: shell('High-risk tasks', `${aiDigestBlock({ summary, risks, recommendations })}<p style="color:#6b7785;font-size:12px">Scores combine overdue days, blockers, late dependencies, missing responses, progress vs time and workload. Apply a suggestion in the CRM: POST /taskintake/ai/reassign.</p>`) };
}
function dependencyReadyMail({ employee, task, project, finished, respondLink }) {
  return { subject: `Ready to start: ${task.task_title}`, html: shell('Your next task is unblocked', `<p>Hi ${esc(employee.name)},</p><p><b>${esc(finished)}</b> is finished, so <b>${esc(task.task_title)}</b> (${esc(project.title)}) can start now. Planned ${esc(String(task.start_date || '').slice(0, 10))} &rarr; ${esc(String(task.end_date || '').slice(0, 10))}.</p><p>${btn(respondLink, 'Start this task')}</p>`) };
}
function clientProgressMail({ client, report, portalUrl }) {
  const bar = (p, c) => `<div style="background:#e8edf2;border-radius:4px;height:8px;width:100%"><div style="background:${c || '#2e7d32'};height:8px;border-radius:4px;width:${Math.min(100, p)}%"></div></div>`;
  const HC = { on_track: ['On track', '#2e7d32'], delayed: ['Slightly delayed', '#e08a00'], completed: ['Completed', '#1a6fe0'] };
  const metrics = (report.metrics || []).length ? `<p style="margin:18px 0 4px;font-weight:700">SEO performance</p>${stats(report.metrics.slice(0, 4).map((m) => [m.label, m.value]))}<table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec"><tr><th style="${th}">Metric</th><th style="${th}">This period</th><th style="${th}">Previous</th></tr>${report.metrics.map((m) => `<tr><td style="${td}">${esc(m.label)}</td><td style="${td}"><b>${esc(m.value)}</b></td><td style="${td}">${esc(m.previous || '-')}</td></tr>`).join('')}</table>` : '';
  const projects = report.projects.map((p) => {
    const [hl, hc] = HC[p.health] || HC.on_track;
    return `<div style="border:1px solid #e3e7ec;border-radius:10px;padding:14px 16px;margin:14px 0">
      <div style="font-size:15px;font-weight:700">${esc(p.title)} ${chip(hl, hc)}</div>
      <div style="color:#6b7785;font-size:12px;margin:2px 0 8px">${esc(p.site_url || '')} &middot; ${p.status === 'Completed' ? 'finished' : `expected finish ${esc(p.expected_end || '-')}`}</div>
      ${bar(p.progress)}<div style="font-size:12px;color:#6b7785;margin:3px 0 10px">${p.progress}% complete</div>
      ${p.completed.length ? `<p style="margin:8px 0 2px;font-weight:700">Completed work</p><ul style="margin:0;padding-left:18px">${p.completed.map((t) => `<li>${esc(t)}</li>`).join('')}</ul>` : ''}
      ${p.upcoming.length ? `<p style="margin:10px 0 2px;font-weight:700">Coming up</p><ul style="margin:0;padding-left:18px">${p.upcoming.map((t) => `<li>${esc(t.title)} <span style="color:#6b7785">(${esc(t.start_date)} &rarr; ${esc(t.end_date)})</span></li>`).join('')}</ul>` : ''}
      ${p.milestones.length ? `<p style="margin:10px 0 2px;font-weight:700">Milestones</p><table width="100%" cellpadding="0" cellspacing="0">${p.milestones.map((m) => `<tr><td style="${td}">${esc(m.title)}</td><td style="${td}">${esc(m.from_date || '')} &rarr; ${esc(m.to_date || '')}</td><td style="${td}">${esc(m.status)}</td></tr>`).join('')}</table>` : ''}</div>`;
  }).join('');
  return { subject: `${{ weekly: 'Weekly', monthly: 'Monthly' }[report.kind] || 'Project'} SEO progress report - ${report.period.label}`,
    html: shell(`${{ weekly: 'Weekly', monthly: 'Monthly' }[report.kind] || 'Project'} progress report`, `<p>Hi ${esc(client.name || 'there')},</p><p>Here is where your SEO work stands for <b>${esc(report.period.label)}</b>.</p>${projects}${metrics}<p>${btn(portalUrl, 'Open my portal')}</p>`) };
}

module.exports = { aiDigestBlock, riskAlertMail, dependencyReadyMail, clientProgressMail, sign, verify, link, esc, shell, btn, chip, stats, note, prioLabel, previewMail, infoNeededMail, clientAckMail, clientInfoMail, clientApprovedMail, clientRejectedMail, clientCompletedMail, clientInviteMail, assignmentMail, responseMail, reminderMail, escalationMail, dailyReportMail, page, btn };
