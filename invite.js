// invite.js - sends a portal invite to a client.   Usage (from the API folder):  node invite.js [client_id] [api_port]
// On a server behind https/nginx, give the internal port:  API_PORT=3007 node invite.js 1
// It finds a staff member who is a task manager, signs in as them, and calls the invite API for you.
require('dotenv').config();
const http = require('http'); const jwt = require('jsonwebtoken');
const db = require('./config/Database.js').promise();
(async () => {
  const clientId = Number(process.argv[2] || 1);
  const port = Number(process.env.API_PORT || process.argv[3] || (String(process.env.PUBLIC_API_BASE || '').replace(/^https?:\/\//, '').match(/:(\d+)/) || [])[1] || 3007);   // the port the API listens on INSIDE this machine
  const [m] = await db.query('SELECT email FROM task_manager WHERE active = 1');
  const emails = [...m.map((x) => x.email), ...String(process.env.MANAGER_EMAILS || '').split(',').map((x) => x.trim()).filter(Boolean)].map((x) => x.toLowerCase());
  if (!emails.length) { console.log('No manager found. Add one: INSERT INTO task_manager (email,name,active) VALUES (\'bushra@unitdtechnologies.com\',\'Bushra\',1);'); process.exit(1); }
  const [s] = await db.query(`SELECT staff_id, email FROM staff WHERE LOWER(email) IN (${emails.map(() => '?').join(',')}) LIMIT 1`, emails);
  if (!s.length) { console.log(`None of the managers (${emails.join(', ')}) has a row in the staff table, so the API cannot sign them in.\nAdd a staff member whose email is a manager, or add a manager email that exists in staff.`); process.exit(1); }
  const [c] = await db.query('SELECT id, email, active FROM task_client WHERE id = ?', [clientId]);
  if (!c.length) { const [all] = await db.query('SELECT id, email FROM task_client'); console.log(`Client ${clientId} not found. Existing clients: ${JSON.stringify(all)}`); process.exit(1); }
  const token = jwt.sign({ id: s[0].staff_id }, process.env.JWT_SECRET || 'smartcon'); const body = JSON.stringify({ rotate: true });
  const req = http.request({ host: '127.0.0.1', port, path: `/taskintake/clients/${clientId}/invite`, method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), Authorization: `Bearer ${token}` } }, (res) => {
    let b = ''; res.on('data', (d) => { b += d; });
    res.on('end', () => { let j = {}; try { j = JSON.parse(b); } catch (e) { /* ignore */ }
      if (res.statusCode === 200 && j.data) { console.log(`\nInvite queued for ${c[0].email} (signed in as ${s[0].email}).\nPortal link:\n  ${j.data.portal_link}\n\nNow open n8n, workflow 01, and click "Execute workflow" so the mail is sent.`); }
      else console.log(`Failed (${res.statusCode}): ${b.slice(0, 300)}`);
      process.exit(0); });
  });
  req.on('error', (e) => { console.log(`Cannot reach the API on port ${port}: ${e.message}\nStart it first: npm start (keep that window open).`); process.exit(1); });
  req.write(body); req.end();
})().catch((e) => { console.log('Error:', e.message); process.exit(1); });
