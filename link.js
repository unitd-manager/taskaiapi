require('dotenv').config();
const M = require('./services/mailTemplates');
const [id, action] = process.argv.slice(2);
console.log(M.link.respond(id, action));
