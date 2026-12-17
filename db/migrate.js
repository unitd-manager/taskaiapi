// db/migrate.js — idempotent migration for the AI Task Intake feature.
//
//   node db/migrate.js            apply to the DB configured in config/Database.js
//   node db/migrate.js --print    print the plain SQL (for phpMyAdmin / review); no DB needed
//
// Safe to run more than once: tables use IF NOT EXISTS, columns/indexes are checked first
// (MySQL 5.7/8 has no "ADD COLUMN IF NOT EXISTS", so we check information_schema ourselves).
// Works on MySQL and MariaDB. Existing tables are only ADDED to, never changed or dropped.

const { SEO_TYPES, REPORTING, TYPE_ORDER } = require('../services/taskCatalog');

const PRINT = process.argv.includes('--print');

const TABLES = [
  `CREATE TABLE IF NOT EXISTS task_request (
    id INT AUTO_INCREMENT PRIMARY KEY,
    source VARCHAR(20) NOT NULL COMMENT 'chat|form|email|template|audit',
    status VARCHAR(20) NOT NULL DEFAULT 'draft' COMMENT 'draft|needs_info|preview|submitted|approving|approved|rejected|failed',
    requested_by_employee_id INT NULL,
    requested_by_name VARCHAR(255) NULL,
    requested_by_email VARCHAR(255) NULL,
    site_url VARCHAR(255) NULL,
    template_code VARCHAR(50) NULL,
    raw_input MEDIUMTEXT NULL,
    input_json LONGTEXT NULL COMMENT 'normalized brief (site, seo types, deadline, priority, notes)',
    plan_json LONGTEXT NULL COMMENT 'preview: milestones, tasks, subtasks, hours, employees, dates',
    missing_fields VARCHAR(255) NULL,
    warnings VARCHAR(1000) NULL,
    project_id INT NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    approved_at DATETIME NULL,
    approved_by VARCHAR(255) NULL,
    KEY idx_tr_status (status),
    KEY idx_tr_email (requested_by_email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_request_message (
    id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NOT NULL,
    role VARCHAR(10) NOT NULL COMMENT 'manager|ai',
    content TEXT NOT NULL,
    message_ref VARCHAR(255) NULL COMMENT 'email Message-ID (dedupe for email-in retries)',
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_trm_req (request_id),
    KEY idx_trm_ref (message_ref)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_template (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(50) NOT NULL,
    name VARCHAR(150) NOT NULL,
    description VARCHAR(500) NULL,
    default_types VARCHAR(255) NULL,
    active TINYINT NOT NULL DEFAULT 1,
    UNIQUE KEY uq_tt_code (code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_template_item (
    id INT AUTO_INCREMENT PRIMARY KEY,
    template_id INT NOT NULL,
    seo_type VARCHAR(20) NOT NULL,
    milestone VARCHAR(100) NOT NULL,
    task_code VARCHAR(40) NOT NULL,
    task_title VARCHAR(255) NOT NULL,
    skill_tag VARCHAR(30) NULL,
    hours FLOAT NOT NULL DEFAULT 1,
    priority VARCHAR(1) NOT NULL DEFAULT '3',
    subtasks_json TEXT NULL,
    sort_order INT NOT NULL DEFAULT 0,
    UNIQUE KEY uq_tti (template_id, task_code),
    KEY idx_tti_tpl (template_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS employee_skill (
    id INT AUTO_INCREMENT PRIMARY KEY,
    employee_id INT NOT NULL,
    skill VARCHAR(30) NOT NULL COMMENT 'technical|onpage|content|backlinks|local',
    level TINYINT NOT NULL DEFAULT 3 COMMENT '1 (learning) .. 5 (expert)',
    UNIQUE KEY uq_es (employee_id, skill)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_manager (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    name VARCHAR(255) NULL,
    employee_id INT NULL,
    active TINYINT NOT NULL DEFAULT 1 COMMENT 'allowed to create tasks by email-in and receive escalations / reports',
    UNIQUE KEY uq_tm_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_client (
    id INT AUTO_INCREMENT PRIMARY KEY,
    email VARCHAR(255) NOT NULL,
    name VARCHAR(255) NULL,
    company VARCHAR(255) NULL,
    customer_id INT NULL COMMENT 'optional link to your existing customer/client table',
    site_urls VARCHAR(500) NULL COMMENT 'comma separated domains this client may request work for; empty = any',
    auto_approve TINYINT NOT NULL DEFAULT 0 COMMENT '1 = trusted client: submitted requests are approved & assigned without manager review',
    token_version INT NOT NULL DEFAULT 1 COMMENT 'bump to invalidate old portal links',
    active TINYINT NOT NULL DEFAULT 1,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tc_email (email)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_custom_type (
    id INT AUTO_INCREMENT PRIMARY KEY,
    code VARCHAR(40) NOT NULL,
    label VARCHAR(120) NOT NULL,
    skill VARCHAR(30) NOT NULL DEFAULT 'onpage' COMMENT 'technical|onpage|content|backlinks|local',
    hours DECIMAL(5,1) NOT NULL DEFAULT 4,
    description VARCHAR(300) NULL,
    subtasks_json TEXT NULL COMMENT '[{"title":"..","hours":1}]',
    active TINYINT NOT NULL DEFAULT 1,
    created_by VARCHAR(120) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_tct_code (code)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_mail_outbox (
    id INT AUTO_INCREMENT PRIMARY KEY,
    kind VARCHAR(30) NOT NULL COMMENT 'preview|assignment|response|reminder|escalation|report|info_needed',
    to_email VARCHAR(255) NOT NULL,
    cc_email VARCHAR(500) NULL,
    subject VARCHAR(255) NOT NULL,
    html MEDIUMTEXT NOT NULL,
    request_id INT NULL,
    project_task_id INT NULL,
    dedupe_key VARCHAR(120) NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'queued' COMMENT 'queued|sending|sent|failed|skipped',
    attempts INT NOT NULL DEFAULT 0,
    error VARCHAR(500) NULL,
    claim VARCHAR(40) NULL,
    claimed_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    sent_at DATETIME NULL,
    UNIQUE KEY uq_tmo_dedupe (dedupe_key),
    KEY idx_tmo_status (status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_event (
    id INT AUTO_INCREMENT PRIMARY KEY,
    request_id INT NULL,
    project_task_id INT NULL,
    event VARCHAR(30) NOT NULL COMMENT 'created|assigned|accepted|rejected|help|in_progress|completed|blocked|reminder|escalated',
    actor VARCHAR(255) NULL,
    note VARCHAR(500) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    KEY idx_te_task (project_task_id),
    KEY idx_te_req (request_id)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,

  `CREATE TABLE IF NOT EXISTS task_report_metric (
    id INT AUTO_INCREMENT PRIMARY KEY,
    client_id INT NOT NULL,
    project_id INT NULL,
    period CHAR(7) NOT NULL COMMENT 'YYYY-MM',
    label VARCHAR(80) NOT NULL COMMENT 'e.g. Organic sessions, Keywords in top 10',
    value VARCHAR(40) NOT NULL,
    previous VARCHAR(40) NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE KEY uq_trm (client_id, period, label)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
];

// [table, column, DDL]
const COLUMNS = [
  ['task_mail_outbox', 'content_hash', 'CHAR(32) NULL'],
  ['task_request', 'requested_by_type', "VARCHAR(10) NOT NULL DEFAULT 'manager' COMMENT 'manager|client'"],
  ['task_request', 'client_id', 'INT NULL'],
  ['task_request', 'submitted_at', 'DATETIME NULL'],
  ['task_request', 'reject_reason', 'VARCHAR(500) NULL'],
  ['project', 'client_id', 'INT NULL'],
  ['project_task', 'parent_task_id', 'INT NULL'],
  ['project_task', 'request_id', 'INT NULL'],
  ['project_task', 'source', 'VARCHAR(20) NULL'],
  ['project_task', 'skill_tag', 'VARCHAR(30) NULL'],
  ['project_task', 'response_status', "VARCHAR(20) NULL COMMENT 'awaiting|accepted|rejected|help'"],
  ['project_task', 'response_note', 'VARCHAR(500) NULL'],
  ['project_task', 'blocked_reason', 'VARCHAR(500) NULL'],
  ['project_task', 'responded_at', 'DATETIME NULL'],
  ['project_task', 'notified_at', 'DATETIME NULL'],
  ['project_task', 'last_reminder_at', 'DATETIME NULL'],
  ['project_task', 'escalated_at', 'DATETIME NULL'],
  ['project_task', 'depends_on', "VARCHAR(255) NULL COMMENT 'comma separated project_task_id this task waits for'"],
  ['project', 'site_url', 'VARCHAR(255) NULL'],
  ['project', 'seo_types', 'VARCHAR(255) NULL'],
  ['project', 'request_id', 'INT NULL'],
];

// [table, index name, columns]
const INDEXES = [
  ['task_mail_outbox', 'idx_tmo_hash', 'content_hash'],
  ['task_request', 'idx_tr_client', 'client_id'],
  ['project_task', 'idx_pt_parent', 'parent_task_id'],
  ['project_task', 'idx_pt_request', 'request_id'],
  ['project_task', 'idx_pt_employee_status', 'employee_id, status'],
];

function templateSeeds() {
  const all = { ...SEO_TYPES, report: REPORTING };
  const pick = (tag) => {
    const items = [];
    let sort = 0;
    for (const type of [...TYPE_ORDER, 'report']) {
      for (const t of all[type].tasks) {
        if (!t.tags.includes(tag)) continue;
        items.push({
          seo_type: type, milestone: all[type].label, task_code: t.code, task_title: t.title,
          skill_tag: all[type].skill, hours: tag === 'monthly' ? (t.monthlyHours || t.hours) : t.hours,
          priority: '3', subtasks_json: JSON.stringify(t.subtasks || []), sort_order: sort++,
        });
      }
    }
    return items;
  };
  return [
    { code: 'website-audit', name: 'New website audit', description: 'Full technical + on-page + content + backlink audit for a new site',
      default_types: 'technical,onpage,content,backlinks', items: pick('audit') },
    { code: 'monthly-seo', name: 'Monthly SEO', description: 'Recurring monthly retainer work with rankings & traffic report',
      default_types: 'onpage,content,backlinks,local', items: pick('monthly') },
    { code: 'backlink-drive', name: 'Backlink drive', description: 'Focused link-building push: analysis, clean-up, directories and outreach',
      default_types: 'backlinks', items: pick('backlink') },
  ];
}

async function run() {
  const out = [];
  let db = null; let p = null;
  if (!PRINT) { db = require('../config/Database.js'); p = db.promise(); }

  const exec = async (sql, params) => { if (PRINT) { out.push(sql.trim() + ';'); } else { await p.query(sql, params); } };
  const exists = async (sql, params) => { if (PRINT) return false; const [rows] = await p.query(sql, params); return rows.length > 0; };

  for (const t of TABLES) await exec(t);

  for (const [table, col, ddl] of COLUMNS) {
    const has = await exists(
      'SELECT 1 FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND COLUMN_NAME = ?', [table, col]);
    if (!has) await exec(`ALTER TABLE \`${table}\` ADD COLUMN \`${col}\` ${ddl}`);
  }
  for (const [table, name, cols] of INDEXES) {
    const has = await exists(
      'SELECT 1 FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ? AND INDEX_NAME = ?', [table, name]);
    if (!has) await exec(`ALTER TABLE \`${table}\` ADD INDEX \`${name}\` (${cols})`);
  }

  for (const t of templateSeeds()) {
    if (PRINT) {
      out.push(`INSERT IGNORE INTO task_template (code, name, description, default_types) VALUES (${[t.code, t.name, t.description, t.default_types].map((v) => `'${v.replace(/'/g, "''")}'`).join(', ')});`);
    } else {
      await p.query('INSERT IGNORE INTO task_template (code, name, description, default_types) VALUES (?,?,?,?)', [t.code, t.name, t.description, t.default_types]);
    }
    for (const it of t.items) {
      const vals = [it.seo_type, it.milestone, it.task_code, it.task_title, it.skill_tag, it.hours, it.priority, it.subtasks_json, it.sort_order];
      if (PRINT) {
        const esc = (v) => (typeof v === 'number' ? v : `'${String(v).replace(/'/g, "''")}'`);
        out.push(`INSERT IGNORE INTO task_template_item (template_id, seo_type, milestone, task_code, task_title, skill_tag, hours, priority, subtasks_json, sort_order) SELECT id, ${vals.map(esc).join(', ')} FROM task_template WHERE code = '${t.code}';`);
      } else {
        await p.query(
          'INSERT IGNORE INTO task_template_item (template_id, seo_type, milestone, task_code, task_title, skill_tag, hours, priority, subtasks_json, sort_order) ' +
          'SELECT id, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM task_template WHERE code = ?', [...vals, t.code]);
      }
    }
  }

  const CUSTOM = [  // extra SEO tasks clients can tick in the portal (manager can edit them in task_custom_type)
    ['fix-keyword-cannibalization', 'Identify and fix keyword cannibalization issues', 'onpage', 8, 'Find pages competing for the same keyword and consolidate them', [['Map keywords to URLs and find overlaps', 2], ['Choose a primary page per keyword', 1.5], ['Merge, redirect or re-optimise competing pages', 3], ['Update internal links and re-check rankings', 1.5]]],
    ['location-landing-pages', 'Create keyword-targeted location pages', 'local', 10, 'Location pages built around local search terms', [['Research location keywords', 2], ['Create page outline and unique content per location', 4], ['Add local schema, map and NAP details', 2], ['Publish, interlink and submit for indexing', 2]]],
    ['content-calendar-3m', 'Develop a 3-month SEO content calendar based on search trends', 'content', 9, 'Topic plan driven by keyword and trend research', [['Analyse search trends and competitor topics', 3], ['Cluster topics and assign target keywords', 2.5], ['Build the 12-week calendar with owners and dates', 2.5], ['Review and approve with the client', 1]]],
  ];
  if (!PRINT) for (const c of CUSTOM) await p.query('INSERT IGNORE INTO task_custom_type (code, label, skill, hours, description, subtasks_json, active, created_by) VALUES (?,?,?,?,?,?,1,?)', [c[0], c[1], c[2], c[3], c[4], JSON.stringify(c[5].map((x) => ({ title: x[0], hours: x[1] }))), 'migration']);

  if (PRINT) {
    console.log('-- AI Task Intake migration (generated by: node db/migrate.js --print)\n-- NOTE: the ALTER statements are NOT idempotent; use `node db/migrate.js` to apply safely more than once.\n');
    console.log(out.join('\n\n'));
  } else {
    console.log('Task intake migration applied.');
    db.end();
  }
}

run().catch((e) => { console.error('Migration failed:', e.message); process.exit(1); });
