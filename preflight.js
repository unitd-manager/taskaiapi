// preflight.js - run from the API folder:  node preflight.js
// Tells you, in one screen, what is ready and what still blocks a client demo.
require('dotenv').config();
const http = require('http');
const db = require('./config/Database.js'); const pdb = db.promise();
let bad = 0; let warn = 0;
const ok = (m) => console.log(`  OK    ${m}`);
const no = (m, fix) => { bad++; console.log(`  FAIL  ${m}${fix ? `\n          -> ${fix}` : ''}`); };
const wn = (m, fix) => { warn++; console.log(`  WARN  ${m}${fix ? `\n          -> ${fix}` : ''}`); };
const q = async (s, p) => (await pdb.query(s, p))[0];
const get = (url) => new Promise((res) => { const r = http.get(url, (x) => { x.resume(); res(x.statusCode); }); r.on('error', () => res(0)); r.setTimeout(4000, () => { r.destroy(); res(0); }); });

(async () => {
  console.log('\n1. Settings (.env)');
  for (const k of ['INTAKE_API_KEY', 'INTAKE_LINK_SECRET', 'PUBLIC_API_BASE']) process.env[k] ? ok(k) : no(`${k} is missing`, `add ${k}=... to .env and restart the API`);
  if (process.env.INTAKE_LINK_SECRET === 'change-me-in-env' || (process.env.INTAKE_LINK_SECRET || '').length < 8) wn('INTAKE_LINK_SECRET is weak', 'use a long random value before real clients (changing it later breaks old links)');
  if (/localhost|127\.0\.0\.1/.test(process.env.PUBLIC_API_BASE || '')) wn(`PUBLIC_API_BASE is ${process.env.PUBLIC_API_BASE}`, 'a client outside your PC cannot open links that point to localhost: deploy the API or use a tunnel, then set the public address');
  process.env.MANAGER_EMAILS ? ok(`MANAGER_EMAILS = ${process.env.MANAGER_EMAILS}`) : ok('MANAGER_EMAILS not set (task_manager table is used)');
  const only = (process.env.TASK_ASSIGNABLE_EMPLOYEE_IDS || '').split(',').filter(Boolean);
  only.length ? ok(`TASK_ASSIGNABLE_EMPLOYEE_IDS = ${only.join(',')}`) : wn('TASK_ASSIGNABLE_EMPLOYEE_IDS is empty', 'every active employee with an email can get tasks; set the 7 ids to limit it');
  process.env.LLM_API_KEY || process.env.ANTHROPIC_API_KEY || process.env.OPENAI_API_KEY ? ok('LLM key found (AI search active)') : wn('No LLM key: portal search uses keyword matching only', 'optional: set LLM_API_KEY');

  console.log('\n2. Database');
  try {
    const have = (await q("SELECT table_name n FROM information_schema.tables WHERE table_schema = DATABASE()")).map((r) => String(r.n || r.N || r.TABLE_NAME).toLowerCase());
    ['task_request', 'task_manager', 'task_client', 'task_mail_outbox', 'task_custom_type', 'employee_skill', 'project', 'project_task', 'project_milestone', 'employee'].forEach((t) => (have.includes(t) ? ok(`table ${t}`) : no(`table ${t} is missing`, t.startsWith('task_') || t === 'employee_skill' ? 'run: node db/migrate.js' : 'wrong database name in config/Database.js?')));
    const cols = (await q("SELECT column_name c FROM information_schema.columns WHERE table_schema = DATABASE() AND table_name='task_mail_outbox'")).map((r) => String(r.c || r.COLUMN_NAME).toLowerCase());
    cols.includes('content_hash') ? ok('duplicate-mail guard column present') : no('task_mail_outbox.content_hash missing', 'run: node db/migrate.js');

    console.log('\n3. People');
    const mg = await q("SELECT email FROM task_manager WHERE active = 1");
    mg.length ? ok(`managers: ${mg.map((m) => m.email).join(', ')}`) : wn('no active manager in task_manager', 'insert Bushra: INSERT INTO task_manager (email,name,active) VALUES (...,1)');
    const emp = await q(`SELECT employee_id, first_name, email FROM employee WHERE email IS NOT NULL AND TRIM(email) <> '' AND COALESCE(member_status,'') NOT IN ('Inactive','Resigned','Terminated','Left') ${only.length ? `AND employee_id IN (${only.map(Number).join(',')})` : ''}`);
    emp.length >= 2 ? ok(`${emp.length} assignable employees: ${emp.map((e) => e.first_name).join(', ')}`) : no(`only ${emp.length} assignable employee(s)`, 'check employee emails and TASK_ASSIGNABLE_EMPLOYEE_IDS');
    const sk = await q('SELECT COUNT(DISTINCT employee_id) n FROM employee_skill');
    sk[0].n ? ok(`${sk[0].n} employees have skill tags`) : wn('nobody has skill tags', 'optional: INSERT INTO employee_skill ... (everyone is still assigned, by availability)');
    const cl = await q('SELECT email, site_urls FROM task_client WHERE active = 1');
    cl.length ? ok(`clients: ${cl.map((c) => `${c.email} [${c.site_urls || 'any site'}]`).join('; ')}`) : no('no active client', 'POST /taskintake/clients {email,name,company,site_urls}');

    console.log('\n4. Mail queue');
    const st = await q('SELECT status, COUNT(*) n FROM task_mail_outbox GROUP BY status');
    console.log(`        ${st.length ? st.map((s) => `${s.status}=${s.n}`).join('  ') : '(empty)'}`);
    const stuck = st.find((s) => s.status === 'sending'); if (stuck) wn(`${stuck.n} mail(s) in "sending"`, 'n8n did not report back; they are retried once after 20 min. Do NOT reset them to queued if they were delivered');
    const failed = await q("SELECT id, to_email, error FROM task_mail_outbox WHERE status='failed' ORDER BY id DESC LIMIT 3");
    failed.forEach((f) => no(`mail #${f.id} to ${f.to_email} failed: ${String(f.error).slice(0, 90)}`, 'fix the SMTP login in n8n (535 = wrong user/password)'));
  } catch (e) { no(`database error: ${e.message}`, 'check config/Database.js (database name) and that MySQL is running'); }

  console.log('\n5. API');
  const port = Number(process.env.API_PORT || ((process.env.PUBLIC_API_BASE || '').replace(/^https?:\/\//, '').match(/:(\d+)/) || [])[1] || 3007);   // internal port; set API_PORT if the API sits behind nginx
  const code = await get(`http://127.0.0.1:${port}/taskintake/portal`);
  code === 200 ? ok(`API answers on port ${port} and serves the client portal`) : no(`nothing answers on port ${port} (got ${code})`, 'start the API: npm start (keep the window open)');

  console.log(`\n${bad ? `NOT READY: ${bad} blocking problem(s), ${warn} warning(s)` : `READY for a local demo (${warn} warning(s))`}\n`);
  process.exit(0);
})();
