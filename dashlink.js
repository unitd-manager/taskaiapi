// dashlink.js - prints the private manager dashboard link (valid 30 days):  node dashlink.js [days]
require('dotenv').config();
const S = require('./services/taskService');
const base = (process.env.PUBLIC_API_BASE || 'http://localhost:3007').replace(/\/$/, '');
console.log(`\nManager dashboard:\n  ${base}/taskintake/dash#t=${S.dashToken(Number(process.argv[2] || 30))}\n`);
process.exit(0);
