// services/auditParser.js — turn an SEO audit (CSV, or text pulled from a PDF) into
// milestones -> tasks -> subtasks with priorities, ready for buildPlan().
const { SEO_TYPES } = require('./taskCatalog');

/* ---------- CSV ---------- */
function parseCsv(text) {
  text = String(text).replace(/^\uFEFF/, '');
  const first = text.split(/\r?\n/, 1)[0] || '';
  const delim = [',', ';', '\t'].map((d) => [d, first.split(d).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = []; let row = []; let cur = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') q = false; else cur += c;
    } else if (c === '"') q = true;
    else if (c === delim) { row.push(cur); cur = ''; }
    else if (c === '\n' || c === '\r') { if (c === '\r' && text[i + 1] === '\n') i++; row.push(cur); cur = ''; if (row.some((x) => x.trim() !== '')) rows.push(row); row = []; }
    else cur += c;
  }
  row.push(cur); if (row.some((x) => x.trim() !== '')) rows.push(row);
  return rows;
}

const HEADERS = {
  issue: ['issue', 'finding', 'problem', 'check', 'title', 'name', 'issue name', 'audit item', 'observation'],
  url: ['url', 'page', 'address', 'affected url', 'affected urls', 'affected page', 'pages'],
  severity: ['severity', 'priority', 'impact', 'importance', 'risk', 'level'],
  category: ['category', 'type', 'area', 'group', 'section', 'issue type', 'module'],
  recommendation: ['recommendation', 'fix', 'action', 'how to fix', 'solution', 'suggested fix', 'recommended action'],
  count: ['count', 'pages affected', 'occurrences', 'urls count', 'affected count', 'number of pages'],
};
function mapHeaders(headerRow) {
  const idx = {};
  headerRow.forEach((h, i) => {
    const k = h.trim().toLowerCase();
    for (const [field, names] of Object.entries(HEADERS)) if (!(field in idx) && names.includes(k)) idx[field] = i;
  });
  return idx;
}

function findingsFromCsv(text) {
  const rows = parseCsv(text);
  if (rows.length < 2) throw new Error('The CSV needs a header row and at least one finding.');
  const idx = mapHeaders(rows[0]);
  if (!('issue' in idx)) idx.issue = 0; // fall back to first column
  return rows.slice(1).map((r) => ({
    issue: (r[idx.issue] || '').trim(), url: ('url' in idx ? r[idx.url] : '').trim(),
    severity: ('severity' in idx ? r[idx.severity] : '').trim(), category: ('category' in idx ? r[idx.category] : '').trim(),
    recommendation: ('recommendation' in idx ? r[idx.recommendation] : '').trim(),
    count: Number(('count' in idx ? r[idx.count] : '').replace(/[^\d.]/g, '')) || 0,
  })).filter((f) => f.issue);
}

/* ---------- PDF text (heuristic fallback when the AI webhook is not configured) ---------- */
function findingsFromText(text) {
  const out = []; let category = '';
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim(); if (!line) continue;
    if ((/^[A-Z][A-Z &/\-]{3,40}$/.test(line)) || /^(\d+\.\s+)?[A-Z][A-Za-z &/-]{3,40}:$/.test(line)) { category = line.replace(/[:]$/, '').replace(/^\d+\.\s+/, ''); continue; }
    const m = line.match(/^(?:\d+[.)]|[-\u2022*\u25CF])\s+(.{8,})$/);
    if (!m) continue;
    const sev = (line.match(/\b(critical|high|medium|moderate|low|warning|notice|info)\b/i) || [])[1] || '';
    out.push({ issue: m[1].replace(/\s*[\[(]?(critical|high|medium|moderate|low)[\])]?\s*$/i, '').slice(0, 200), url: (line.match(/https?:\/\/\S+/) || [''])[0], severity: sev, category, recommendation: '', count: 0 });
  }
  return out;
}

/* ---------- grouping ---------- */
const TYPE_HINTS = [
  ['backlinks', /backlink|link profile|anchor|toxic|disavow|referring|off-?page/i],
  ['local', /local|gbp|google business|citation|nap\b|review/i],
  ['content', /content|thin|duplicate|blog|readab|word count|copy/i],
  ['onpage', /title|meta|heading|h1|h2|keyword|alt text|image alt|on-?page|internal link|snippet/i],
  ['technical', /crawl|index|robots|sitemap|speed|vitals|lcp|cls|schema|structured|redirect|canonical|404|5xx|https|ssl|mobile|hreflang|javascript|render|security|server/i],
];
function typeOf(f) {
  const s = `${f.category} ${f.issue}`;
  for (const [type, re] of TYPE_HINTS) if (re.test(s)) return type;
  return 'technical';
}
function priorityOf(sev) {
  const s = (sev || '').toLowerCase();
  if (/crit|high|p1|error|severe|major|urgent|^1$/.test(s)) return 'High';
  if (/low|info|notice|minor|p3|^3$|^4$|^5$/.test(s)) return 'Low';
  return 'Medium';
}
const RANK = { High: 0, Medium: 1, Low: 2 };
const BASE = { High: 3, Medium: 2, Low: 1 };
const round = (n) => Math.round(n * 4) / 4;
const MAX_TASKS = Number(process.env.AUDIT_MAX_TASKS || 60);
const URLS_PER_SUBTASK = 10;

function findingsToStructure(findings) {
  const warnings = [];
  // group same issue together (case-insensitive)
  const groups = new Map();
  for (const f of findings) {
    const key = `${typeOf(f)}|${f.issue.toLowerCase()}`;
    if (!groups.has(key)) groups.set(key, { ...f, type: typeOf(f), urls: [], priority: priorityOf(f.severity), count: 0 });
    const g = groups.get(key);
    if (f.url) g.urls.push(f.url);
    g.count += f.count || (f.url ? 0 : 1);
    if (RANK[priorityOf(f.severity)] < RANK[g.priority]) g.priority = priorityOf(f.severity);
    if (!g.recommendation && f.recommendation) g.recommendation = f.recommendation;
  }
  let items = [...groups.values()].sort((a, b) => RANK[a.priority] - RANK[b.priority]);
  if (items.length > MAX_TASKS) {
    warnings.push(`The audit has ${items.length} distinct issues; the ${MAX_TASKS - 1} most severe became tasks and the rest were merged into one "Other low-priority findings" task.`);
    const rest = items.slice(MAX_TASKS - 1); items = items.slice(0, MAX_TASKS - 1);
    items.push({ issue: 'Other low-priority findings', type: 'technical', priority: 'Low', urls: [], count: rest.length,
      recommendation: rest.map((r) => r.issue).join('; ').slice(0, 900) });
  }

  const byType = new Map();
  items.forEach((g, i) => {
    const total = Math.max(g.urls.length, g.count || 0);
    const hours = round(BASE[g.priority] + Math.min(6, Math.max(0, total - 1) * 0.25));
    const task = {
      ref: `audit-${i + 1}`, title: g.issue.slice(0, 200), hours, skill: SEO_TYPES[g.type].skill, priority: g.priority,
      description: [g.recommendation && `Fix: ${g.recommendation}`, g.urls.length ? `Affected: ${g.urls.slice(0, 5).join(', ')}${g.urls.length > 5 ? ` (+${g.urls.length - 5} more)` : ''}` : ''].filter(Boolean).join('\n').slice(0, 950),
      subtasks: [],
    };
    if (g.urls.length > URLS_PER_SUBTASK) {
      const chunks = Math.ceil(g.urls.length / URLS_PER_SUBTASK);
      for (let c = 0; c < chunks; c++) {
        const n = Math.min(URLS_PER_SUBTASK, g.urls.length - c * URLS_PER_SUBTASK);
        task.subtasks.push({ title: `Fix batch ${c + 1}/${chunks} (${n} URLs)`, hours: round(hours / chunks) });
      }
    }
    if (!byType.has(g.type)) byType.set(g.type, []);
    byType.get(g.type).push(task);
  });
  const structure = [...byType.entries()].map(([type, tasks]) => ({ key: type, type, title: `${SEO_TYPES[type].label} fixes`, tasks }));
  return { structure, warnings, stats: { findings: findings.length, issues: items.length } };
}

module.exports = { parseCsv, findingsFromCsv, findingsFromText, findingsToStructure, typeOf, priorityOf };
