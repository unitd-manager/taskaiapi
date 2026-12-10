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

const btn = (href, label, color = '#1a73e8') =>
  `<a href="${esc(href)}" style="display:inline-block;background:${color};color:#fff;text-decoration:none;padding:9px 16px;border-radius:6px;font-size:13px;font-weight:600;margin:2px 6px 2px 0">${esc(label)}</a>`;

const shell = (title, inner) => `<!doctype html><html><body style="margin:0;background:#f4f6f8;font-family:Arial,Helvetica,sans-serif;color:#222">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:22px 10px">
<table role="presentation" width="640" cellpadding="0" cellspacing="0" style="max-width:640px;background:#fff;border-radius:10px;overflow:hidden;border:1px solid #e3e7ec">
<tr><td style="background:#0f2a43;color:#fff;padding:16px 22px;font-size:16px;font-weight:700">${esc(title)}</td></tr>
<tr><td style="padding:22px;font-size:14px;line-height:1.55">${inner}</td></tr>
<tr><td style="padding:12px 22px;background:#f8fafb;color:#8a94a0;font-size:11px">Unitd Technologies &middot; Project Management System. This is an automated message.</td></tr>
</table></td></tr></table></body></html>`;

const th = 'text-align:left;padding:6px 8px;background:#f0f3f6;font-size:12px;border-bottom:1px solid #dde3e9';
const td = 'padding:6px 8px;border-bottom:1px solid #eef1f4;font-size:13px;vertical-align:top';

function planTable(plan) {
  return plan.milestones.map((m) => `
    <p style="margin:14px 0 4px;font-weight:700">${esc(m.title)} <span style="color:#8a94a0;font-weight:400">(${esc(m.from_date)} &rarr; ${esc(m.to_date)})</span></p>
    <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec;border-radius:6px">
      <tr><th style="${th}">Task</th><th style="${th}">Assignee</th><th style="${th}">Hours</th><th style="${th}">Dates</th></tr>
      ${m.tasks.map((t) => `<tr><td style="${td}">${esc(t.title)}${t.subtasks.length ? `<div style="color:#8a94a0;font-size:11px">${t.subtasks.length} subtasks</div>` : ''}</td>
        <td style="${td}">${esc(t.employee_name || 'Unassigned')}</td><td style="${td}">${esc(t.hours)}</td>
        <td style="${td}">${esc(t.start_date)} &rarr; ${esc(t.end_date)}</td></tr>`).join('')}
    </table>`).join('');
}

/* 1. Preview to the manager (email-in + "send me the preview"). */
function previewMail({ request, plan, client = null }) {
  const s = plan.summary;
  const warn = plan.warnings.length ? `<div style="background:#fff4e5;border:1px solid #ffd9a3;padding:10px 12px;border-radius:6px;margin:12px 0">${plan.warnings.map((w) => `&#9888; ${esc(w)}`).join('<br>')}</div>` : '';
  const adj = plan.adjustments.length ? `<p style="color:#5f6b76;font-size:12px">Adjusted: ${plan.adjustments.map(esc).join('; ')}</p>` : '';
  return {
    subject: `[TR-${request.id}] Review plan: ${plan.project.title}`,
    html: shell(client ? 'Client request waiting for your approval' : 'Task plan ready for your approval', `
      ${client ? `<div style="background:#e8f1fd;border:1px solid #b9d4f7;padding:10px 12px;border-radius:6px;margin-bottom:12px">Requested by <b>${esc(client.name || client.email)}</b>${client.company ? ` &middot; ${esc(client.company)}` : ''} (${esc(client.email)}) via <b>${esc(request.source)}</b>. The client has been told the team will review it.</div>` : ''}
      <p><b>${esc(plan.project.title)}</b><br>${esc(plan.project.site_url || '')}<br>
      Due <b>${esc(plan.project.end_date)}</b> &middot; Priority <b style="color:${prioColor(plan.project.priority)}">${esc(plan.project.priority)}</b></p>
      <p>${s.milestones} milestones &middot; ${s.tasks} tasks &middot; ${s.subtasks} subtasks &middot; <b>${s.total_hours} hours</b> &middot; projected finish ${esc(s.finishes)}</p>
      ${s.people.length ? `<p style="color:#5f6b76">Team: ${s.people.map((p) => `${esc(p.name)} (${p.hours}h)`).join(', ')}</p>` : ''}
      ${warn}${adj}
      <p>${btn(link.approve(request.id), 'Approve & assign', '#2e7d32')}${btn(link.crmRequest(request.id), 'Edit in CRM', '#1a73e8')}${btn(link.reject(request.id), 'Reject', '#c62828')}</p>
      ${planTable(plan)}
      <p style="color:#8a94a0;font-size:12px;margin-top:16px">Nothing is created or sent to the team until you approve.${client ? ' Rejecting also emails the client.' : ''}</p>`),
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
  return {
    subject: `New SEO tasks assigned: ${project.title} (${tasks.length})`,
    html: shell(`${tasks.length} new task${tasks.length === 1 ? '' : 's'} assigned to you`, `
      <p>Hi ${esc(employee.name)},</p>
      <p>You have been assigned work on <b>${esc(project.title)}</b>${project.site_url ? ` (${esc(project.site_url)})` : ''}.</p>
      <p>${btn(link.respondAll(request.id, employee.id), 'Accept all tasks', '#2e7d32')}${btn(link.crmProject(project.id), 'Open in CRM', '#1a73e8')}</p>
      <table width="100%" cellpadding="0" cellspacing="0" style="border:1px solid #e3e7ec;border-radius:6px;margin-top:8px">
        <tr><th style="${th}">Task</th><th style="${th}">Hours</th><th style="${th}">Dates</th><th style="${th}">Respond</th></tr>
        ${tasks.map((t) => `<tr>
          <td style="${td}"><b>${esc(t.task_title)}</b><div style="font-size:11px;color:${prioColor(t.priority)}">${esc(prioLabel(t.priority))} priority</div>
            ${t.subtasks && t.subtasks.length ? `<ul style="margin:4px 0 0 16px;padding:0;color:#5f6b76;font-size:12px">${t.subtasks.map((s) => `<li>${esc(s.task_title)} (${esc(s.estimated_hours)}h)</li>`).join('')}</ul>` : ''}</td>
          <td style="${td}">${esc(t.estimated_hours)}</td><td style="${td}">${esc(t.start_date)}<br>&rarr; ${esc(t.end_date)}</td>
          <td style="${td};white-space:nowrap"><a href="${link.respond(t.project_task_id, 'accept')}" style="color:#2e7d32;font-weight:700">Accept</a><br>
            <a href="${link.respond(t.project_task_id, 'reject')}" style="color:#c62828">Reject</a><br>
            <a href="${link.respond(t.project_task_id, 'help')}" style="color:#e08a00">Need help</a></td></tr>`).join('')}
      </table>
      <p style="color:#8a94a0;font-size:12px;margin-top:14px">Once accepted, use the links in reminder emails (or the CRM) to mark tasks In progress, Completed or Blocked.</p>`),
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
function dailyReportMail({ date, projects, people, totals }) {
  const bar = (p) => `<div style="background:#e8edf2;border-radius:4px;height:8px;width:140px"><div style="background:#2e7d32;height:8px;border-radius:4px;width:${Math.min(100, p)}%"></div></div>`;
  return {
    subject: `Daily task report - ${date}`,
    html: shell(`Daily report - ${date}`, `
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

module.exports = { sign, verify, link, esc, prioLabel, previewMail, infoNeededMail, clientAckMail, clientInfoMail, clientApprovedMail, clientRejectedMail, clientCompletedMail, clientInviteMail, assignmentMail, responseMail, reminderMail, escalationMail, dailyReportMail, page, btn };
