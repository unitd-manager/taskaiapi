// services/taskPlanner.js
// ---------------------------------------------------------------------------
// Pure planning logic (no Express, no DB writes):
//   parseBrief()      free text (chat / email) -> structured brief
//   missingFields()   what is still needed before a plan can be built
//   structureFrom()   brief -> milestones/tasks/subtasks (types, template or audit)
//   buildPlan()       estimate hours, pick employees, schedule, flag problems
// The DB-facing loaders live in taskStore.js so this file can be unit tested alone.
// ---------------------------------------------------------------------------
const { SEO_TYPES, REPORTING, TYPE_ORDER, TYPE_KEYWORDS, DEPENDS } = require('./taskCatalog');

const HOURS_PER_DAY = Number(process.env.TASK_HOURS_PER_DAY || 6);   // productive hours per person per day
const MAX_OPEN_HOURS = Number(process.env.TASK_MAX_OPEN_HOURS || HOURS_PER_DAY * 10);   // overload cap per person (default = 2 working weeks)
const WORK_DAYS = (process.env.TASK_WORK_DAYS || '1,2,3,4,5,6').split(',').map(Number); // 0=Sun ... 6=Sat (default Mon-Sat)

/* ----------------------------- date helpers ----------------------------- */
const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = (s) => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
const addDays = (d, n) => { const x = new Date(d.getFullYear(), d.getMonth(), d.getDate()); x.setDate(x.getDate() + n); return x; };
const isWorkDay = (d) => WORK_DAYS.includes(d.getDay());
const nextWorkDay = (d) => { let x = new Date(d); while (!isWorkDay(x)) x = addDays(x, 1); return x; };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

function resolveYear(day, month, now, explicitYear) {
  if (explicitYear) return explicitYear < 100 ? 2000 + explicitYear : explicitYear;
  let d = new Date(now.getFullYear(), month, day);
  if (d < new Date(now.getFullYear(), now.getMonth(), now.getDate())) d = new Date(now.getFullYear() + 1, month, day);
  return d.getFullYear();
}
function validDate(y, m, d) { const x = new Date(y, m, d); return x.getFullYear() === y && x.getMonth() === m && x.getDate() === d ? x : null; }

/** Find a date in free text. Returns 'YYYY-MM-DD' or null. */
function parseDate(text, now = new Date()) {
  const t = ` ${text.toLowerCase()} `;
  let m;
  // 2026-12-20
  if ((m = t.match(/\b(20\d{2})-(\d{1,2})-(\d{1,2})\b/))) { const d = validDate(+m[1], +m[2] - 1, +m[3]); if (d) return iso(d); }
  // 20-12-2026, 20/12/2026, 20.12.26 (day first — India), 20/12
  if ((m = t.match(/\b(\d{1,2})[\/\-.](\d{1,2})(?:[\/\-.](\d{2,4}))?\b/))) {
    const d = validDate(resolveYear(+m[1], +m[2] - 1, now, m[3] ? +m[3] : null), +m[2] - 1, +m[1]);
    if (d) return iso(d);
  }
  const monthRe = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)';
  // 20 Dec / 20th December 2026
  if ((m = t.match(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${monthRe}\\b(?:[,\\s]+(\\d{4}))?`)))) {
    const mon = MONTHS.indexOf(m[2].slice(0, 3));
    const d = validDate(resolveYear(+m[1], mon, now, m[3] ? +m[3] : null), mon, +m[1]);
    if (d) return iso(d);
  }
  // Dec 20 / December 20th, 2026
  if ((m = t.match(new RegExp(`\\b${monthRe}\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b(?:[,\\s]+(\\d{4}))?`)))) {
    const mon = MONTHS.indexOf(m[1].slice(0, 3));
    const d = validDate(resolveYear(+m[2], mon, now, m[3] ? +m[3] : null), mon, +m[2]);
    if (d) return iso(d);
  }
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (/\btoday\b/.test(t)) return iso(today);
  if (/\btomorrow\b/.test(t)) return iso(addDays(today, 1));
  if ((m = t.match(/\bin\s+(\d{1,3})\s+(day|days|week|weeks|month|months)\b/))) {
    const n = +m[1];
    if (m[2].startsWith('day')) return iso(addDays(today, n));
    if (m[2].startsWith('week')) return iso(addDays(today, n * 7));
    const d = new Date(today); d.setMonth(d.getMonth() + n); return iso(d);
  }
  if (/\bend of (the )?month\b/.test(t)) return iso(new Date(today.getFullYear(), today.getMonth() + 1, 0));
  if (/\bnext week\b/.test(t)) return iso(addDays(today, 7));
  if ((m = t.match(new RegExp(`\\b(?:next|this|by)\\s+(${WEEKDAYS.join('|')})\\b`)))) {
    const target = WEEKDAYS.indexOf(m[1]);
    let diff = (target - today.getDay() + 7) % 7; if (diff === 0) diff = 7;
    return iso(addDays(today, diff));
  }
  return null;
}

/* ----------------------------- brief parsing ----------------------------- */
function parseSite(text) {
  const clean = text.replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, ' '); // drop email addresses
  let m = clean.match(/https?:\/\/[^\s,;)<>"']+/i);
  if (m) return normalizeUrl(m[0]);
  m = clean.match(/(?:^|[\s(])((?:www\.)?[a-z0-9][a-z0-9-]*(?:\.[a-z0-9-]+)*\.(?:com|in|org|net|co|io|ai|app|dev|info|biz|store|shop|online|site|tech|agency|uk|us|ae|sg|au|ca|de)(?:\.[a-z]{2})?)(?:[/\s,;)]|$)/i);
  return m ? normalizeUrl(m[1]) : null;
}
function normalizeUrl(u) {
  let s = String(u).trim().replace(/[.,;:!?)]+$/, '');
  if (!/^https?:\/\//i.test(s)) s = `https://${s}`;
  try { const x = new URL(s); return `${x.protocol}//${x.hostname.toLowerCase()}${x.pathname === '/' ? '' : x.pathname.replace(/\/$/, '')}`; } catch (e) { return null; }
}
const hostOf = (u) => { try { return new URL(u).hostname.replace(/^www\./, ''); } catch (e) { return u; } };

function parseTypes(text) {
  const t = text.toLowerCase();
  if (/\b(full|complete|end[- ]to[- ]end|all[- ]round|360)\s*(seo|service|optimi[sz]ation)?\b/.test(t) && /\bseo\b/.test(t)) {
    const set = ['technical', 'onpage', 'content', 'backlinks'];
    if (/\blocal\b/.test(t)) set.push('local');
    return set;
  }
  const found = [];
  for (const type of TYPE_ORDER) {
    if (TYPE_KEYWORDS[type].some((k) => new RegExp(`(^|[^a-z])${k.replace(/[-/\\^$*+?.()|[\]{}]/g, '\\$&')}`).test(t))) found.push(type);
  }
  return found;
}

function parsePriority(text) {
  const t = text.toLowerCase();
  if (/\b(urgent|asap|critical|high[- ]priority|top priority|p1)\b/.test(t)) return 'High';
  if (/\b(low[- ]priority|no rush|whenever|p3)\b/.test(t)) return 'Low';
  if (/\b(medium|normal)[- ]priority\b/.test(t)) return 'Medium';
  return null;
}

function parseBrief(text, now = new Date()) {
  const brief = {};
  const site = parseSite(text); if (site) brief.site_url = site;
  const types = parseTypes(text); if (types.length) brief.seo_types = types;
  const deadline = parseDate(text, now); if (deadline) brief.deadline = deadline;
  const pr = parsePriority(text); if (pr) brief.priority = pr;
  const notes = text.match(/\bnotes?\s*[:\-]\s*([\s\S]+)$/i); if (notes) brief.notes = notes[1].trim();
  const pages = text.match(/\b(\d{1,6})\+?\s*(?:pages|urls)\b/i); if (pages) brief.pages = +pages[1];
  return brief;
}

/** Merge helper: values in `next` win when present. */
function mergeBrief(base, next) {
  const out = { ...(base || {}) };
  for (const [k, v] of Object.entries(next || {})) {
    if (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)) continue;
    out[k] = v;
  }
  return out;
}

function missingFields(brief) {
  const miss = [];
  if (!brief.site_url) miss.push('site_url');
  if (!brief.structure && !brief.template_code && !(brief.seo_types || []).length && !(brief.custom_tasks || []).length) miss.push('seo_types');
  if (!brief.deadline) miss.push('deadline');
  return miss;
}

const QUESTIONS = {
  site_url: 'Which website is this for? (e.g. example.com)',
  seo_types: 'Which SEO work do you need? Technical, On-page, Content, Backlinks, Local — or say "full SEO".',
  deadline: 'When is it due? (e.g. 20 Dec, next Friday, in 3 weeks)',
};
const askFor = (missing) => missing.map((m) => QUESTIONS[m]).join(' ');

/* ----------------------------- structure ----------------------------- */
const PRIORITY_NUM = { High: '1', Medium: '3', Low: '5' };

function structureFromTypes(types) {
  const out = TYPE_ORDER.filter((t) => types.includes(t)).map((type) => ({
    key: type, title: SEO_TYPES[type].label, type,
    tasks: SEO_TYPES[type].tasks.map((t) => ({
      ref: t.code, title: t.title, hours: t.hours, skill: SEO_TYPES[type].skill, subtasks: (t.subtasks || []).map((s) => ({ ...s })),
    })),
  }));
  // a multi-package engagement ends with a reporting milestone (it depends on every other task, see DEPENDS['rep-monthly'])
  if (out.length >= 2) out.push({ key: 'reporting', title: 'Reporting & review', type: 'reporting', tasks: REPORTING.tasks.map((t) => ({ ref: t.code, title: t.title, hours: t.hours, skill: REPORTING.skill, subtasks: [] })) });
  return out;
}

/** "AI adjusts them": deterministic adjustments from page count and notes keywords. Returns {structure, adjustments}. */
function applyAdjustments(structure, brief) {
  const adjustments = [];
  const scale = (types, f, why) => {
    let touched = false;
    for (const m of structure) {
      if (!types.includes(m.type)) continue;
      for (const t of m.tasks) { t.hours = Math.round(t.hours * f * 2) / 2; t.subtasks.forEach((s) => { s.hours = Math.round(s.hours * f * 2) / 2; }); touched = true; }
    }
    if (touched) adjustments.push(`${why}: hours x${f}`);
  };
  const notes = `${brief.notes || ''}`.toLowerCase();
  const pages = brief.pages || (/\b(enterprise|large site|big site)\b/.test(notes) ? 1500 : /\b(small site|brochure|one[- ]pager)\b/.test(notes) ? 8 : null);
  if (pages) {
    const f = pages <= 10 ? 0.7 : pages <= 100 ? 1 : pages <= 1000 ? 1.25 : 1.5;
    if (f !== 1) scale(['technical', 'onpage'], f, `~${pages} pages`);
  }
  const onpage = structure.find((m) => m.type === 'onpage');
  if (/\b(ecommerce|e-commerce|woocommerce|shopify|online store)\b/.test(notes) && onpage) {
    onpage.tasks.push({ ref: 'adj-ecom', title: 'Product & category page SEO', hours: 6, skill: 'onpage', subtasks: [
      { title: 'Optimize category pages', hours: 3 }, { title: 'Optimize product titles, descriptions and schema', hours: 3 }] });
    adjustments.push('Added "Product & category page SEO" (e-commerce site)');
  }
  const tech = structure.find((m) => m.type === 'technical');
  if (/\b(multilingual|multi-language|hreflang|multiple languages)\b/.test(notes) && tech) {
    tech.tasks.push({ ref: 'adj-hreflang', title: 'Hreflang & international targeting', hours: 3, skill: 'technical', subtasks: [] });
    adjustments.push('Added "Hreflang & international targeting" (multilingual site)');
  }
  return { structure, adjustments };
}

/** Extra work outside the standard packages (from the AI search, the saved custom list, or a manager) -> one extra milestone. */
function withCustom(out, brief) {
  const have = new Set(out.structure.flatMap((m) => m.tasks.map((t) => t.ref)));
  const custom = (brief.custom_tasks || []).filter((t) => t && t.title && !(t.code && have.has(t.code)));
  if (custom.length) out.structure.push({ key: 'custom', title: 'Additional SEO work', type: 'custom', tasks: custom.map((t, i) => ({
    ref: t.code || `custom-${i + 1}`, title: t.title, hours: Number(t.hours) || 4, skill: t.skill || 'onpage', description: t.why || '',
    subtasks: (t.subtasks || []).map((s) => ({ title: s.title, hours: Number(s.hours) || 1 })) })) });
  return out;
}
function structureFrom(brief) {
  if (brief.structure) return withCustom({ structure: JSON.parse(JSON.stringify(brief.structure)), adjustments: brief.adjustments || [] }, brief);
  return withCustom(applyAdjustments(structureFromTypes(brief.seo_types || []), brief), brief);
}

/* ----------------------------- scheduling & assignment ----------------------------- */
// A person's calendar cursor: current day + hours already used that day.
function makeCursor(person, start) {
  const c = { date: nextWorkDay(start), used: 0 };
  const onLeave = (d) => (person.leave || []).some((l) => iso(d) >= l.from && iso(d) <= (l.to || l.from));
  const skip = () => { while (!isWorkDay(c.date) || onLeave(c.date)) { c.date = addDays(c.date, 1); c.used = 0; } };
  // consume existing open workload
  const consume = (hours) => {
    let left = hours; let startDate = null; let endDate = null;
    skip();
    while (left > 0.001) {
      skip();
      const room = HOURS_PER_DAY - c.used;
      if (room <= 0.001) { c.date = addDays(c.date, 1); c.used = 0; continue; }
      if (!startDate) startDate = new Date(c.date);
      const take = Math.min(room, left);
      c.used += take; left -= take; endDate = new Date(c.date);
      if (c.used >= HOURS_PER_DAY - 0.001) { c.date = addDays(c.date, 1); c.used = 0; }
    }
    return { start: startDate || new Date(c.date), end: endDate || new Date(c.date) };
  };
  const notBefore = (d) => { if (d && c.date < d) { c.date = new Date(d); c.used = 0; } skip(); return c; };
  return { cursor: c, consume, notBefore, clone: () => { const n = makeCursor(person, start); n.cursor.date = new Date(c.date); n.cursor.used = c.used; return n; } };
}

function buildPlan(brief, people, now = new Date()) {
  const warnings = [];
  const { structure, adjustments } = structureFrom(brief);
  const overrides = brief.overrides || {};
  const removed = new Set(overrides.remove || []);
  const startDate = nextWorkDay(brief.start_date ? fromIso(brief.start_date) : new Date(now.getFullYear(), now.getMonth(), now.getDate()));
  const deadline = brief.deadline ? fromIso(brief.deadline) : null;
  const priority = brief.priority || 'Medium';

  const crew = (people || []).map((p) => {
    const cal = makeCursor(p, startDate);
    if (p.load_hours > 0) cal.consume(p.load_hours);
    return { ...p, cal, assigned: 0 };
  });
  if (!crew.length) warnings.push('No assignable employees were found (employees need an email address). Tasks are left unassigned.');
  const anySkills = crew.some((p) => Object.keys(p.skills || {}).length);

  // ---- flatten, apply hour overrides, resolve dependencies ----
  const RANK = { High: 1, Medium: 3, Low: 5 };
  const flat = [];
  structure.forEach((m) => m.tasks.forEach((t) => {
    if (removed.has(t.ref)) return;
    if (overrides.hours && overrides.hours[t.ref] != null) {
      const nh = Number(overrides.hours[t.ref]);
      if (nh > 0 && t.subtasks.length) { const f = nh / (t.subtasks.reduce((a, s) => a + s.hours, 0) || nh); t.subtasks.forEach((s) => { s.hours = Math.round(s.hours * f * 4) / 4; }); }
      if (nh > 0) t.hours = nh;
    }
    const subs = t.subtasks || [];
    flat.push({ m, t, subs, hours: subs.length ? Math.round(subs.reduce((a, s) => a + s.hours, 0) * 100) / 100 : t.hours, idx: flat.length });
  }));
  const refs = new Set(flat.map((x) => x.t.ref));
  const isFinal = (r) => (DEPENDS[r] || []).includes('*');
  for (const x of flat) {
    const d = x.t.depends_on || DEPENDS[x.t.ref] || [];
    x.deps = d.includes('*') ? flat.map((y) => y.t.ref).filter((r) => r !== x.t.ref && !isFinal(r)) : d.filter((r) => refs.has(r) && r !== x.t.ref);
  }
  const byRef = new Map(flat.map((x) => [x.t.ref, x]));
  const chainMemo = new Map();
  const chain = (x, seen = new Set()) => {   // hours on the longest chain that still has to follow this task
    if (chainMemo.has(x.t.ref)) return chainMemo.get(x.t.ref);
    if (seen.has(x.t.ref)) return x.hours; seen.add(x.t.ref);
    const nxt = flat.filter((y) => y.deps.includes(x.t.ref));
    const v = x.hours + (nxt.length ? Math.max(...nxt.map((y) => chain(y, seen))) : 0);
    chainMemo.set(x.t.ref, v); return v;
  };

  const flagged = { overload: 0, noSkillCapacity: 0 };
  const choose = (x, earliest) => {
    const task = { ...x.t, hours: x.hours };
    if (overrides.assign && overrides.assign[task.ref]) {
      const forced = crew.find((p) => Number(p.id) === Number(overrides.assign[task.ref]));
      if (forced) return forced;
    }
    if (!crew.length) return null;
    // 1) people who hold the skill (if anyone does), 2) who still have room under the overload cap, 3) earliest finish + lightest queue.
    const queued = (p) => (p.load_hours || 0) + p.assigned;
    let pool = crew;
    // skill holders first, but not if one of them is already well ahead of the team (keeps work spread across everyone)
    const avg = crew.reduce((a, p) => a + queued(p), 0) / crew.length;
    const crowded = (p) => queued(p) + task.hours > Math.max(HOURS_PER_DAY * 2, avg * 1.5 + HOURS_PER_DAY);
    const skilled = anySkills ? crew.filter((p) => ((p.skills || {})[task.skill] || 0) > 0 && !crowded(p)) : [];
    if (skilled.length) pool = skilled;
    const room = (p) => queued(p) + task.hours <= MAX_OPEN_HOURS;
    if (!pool.some(room)) {
      const anyRoom = crew.filter(room);
      if (anyRoom.length) { pool = anyRoom; flagged.noSkillCapacity++; } else flagged.overload++;
    } else pool = pool.filter(room);
    let best = null; let bestScore = Infinity;
    for (const p of pool) {
      const probe = p.cal.clone(); probe.notBefore(earliest); const w = probe.consume(task.hours);
      const days = (w.end - startDate) / 86400000;
      const level = (p.skills || {})[task.skill] || (Object.keys(p.skills || {}).length ? 1.5 : 2);
      const score = days + (queued(p) / HOURS_PER_DAY) * 0.5 - level * 0.25 + p.assigned * 0.001;
      if (score < bestScore) { best = p; bestScore = score; }
    }
    return best;
  };

  // ---- schedule: dependency order, then priority, then the longest remaining chain (critical path first) ----
  const done = new Map(); const left = new Set(flat.map((x) => x.idx));
  const rank = (x) => RANK[x.t.priority || priority] || 3;
  while (left.size) {
    let ready = flat.filter((x) => left.has(x.idx) && x.deps.every((r) => done.has(r)));
    if (!ready.length) { warnings.push('Circular task dependency found; ignoring it for the remaining tasks.'); ready = flat.filter((x) => left.has(x.idx)); }
    ready.sort((a, b) => rank(a) - rank(b) || chain(b) - chain(a) || a.idx - b.idx);
    const x = ready[0]; left.delete(x.idx);
    const earliestDep = x.deps.map((r) => done.get(r)).filter(Boolean).map((o) => nextWorkDay(addDays(fromIso(o.end_date), 1))).sort((a, b) => b - a)[0] || startDate;
    const person = choose(x, earliestDep);
    if (person) person.cal.notBefore(earliestDep);
    const schedule = (h) => (person ? person.cal.consume(h) : { start: earliestDep, end: earliestDep });
    let tStart = null; let tEnd = null; const outSubs = [];
    if (x.subs.length) {
      for (const s of x.subs) { const w = schedule(s.hours); outSubs.push({ title: s.title, hours: s.hours, start_date: iso(w.start), end_date: iso(w.end) }); if (!tStart) tStart = w.start; tEnd = w.end; }
    } else { const w = schedule(x.hours); tStart = w.start; tEnd = w.end; }
    if (person) person.assigned += x.hours;
    done.set(x.t.ref, {
      ref: x.t.ref, title: x.t.title, description: x.t.description || '', hours: x.hours, skill: x.t.skill,
      priority: x.t.priority || priority, employee_id: person ? person.id : null, employee_name: person ? person.name : null,
      start_date: iso(tStart), end_date: iso(tEnd), subtasks: outSubs, source_note: x.t.source_note || '', depends_on: x.deps.slice(),
    });
  }
  const milestones = [];
  for (const m of structure) {
    const tasks = flat.filter((x) => x.m === m).map((x) => done.get(x.t.ref));
    if (!tasks.length) continue;
    milestones.push({
      key: m.key, title: m.title, type: m.type,
      from_date: tasks.map((t) => t.start_date).sort()[0], to_date: tasks.map((t) => t.end_date).sort().slice(-1)[0], tasks,
    });
  }

  const allTasks = milestones.flatMap((m) => m.tasks);
  const lastEnd = allTasks.map((t) => t.end_date).sort().slice(-1)[0] || iso(startDate);
  const suggestions = [];
  const dlIso = deadline ? iso(deadline) : null;
  if (dlIso) {
    // per-task slack and automatic priority: anything finishing within 2 days of the deadline (or after it) becomes High
    for (const t of allTasks) {
      t.slack_days = Math.round((fromIso(dlIso) - fromIso(t.end_date)) / 86400000);
      if (t.slack_days <= 2 && t.priority !== 'High') { t.priority = 'High'; t.priority_reason = t.slack_days < 0 ? 'would miss the deadline' : 'close to the deadline'; }
    }
  }
  // critical dependency chain: from the last-finishing task back through its latest-finishing dependency
  const byRefOut = new Map(allTasks.map((t) => [t.ref, t]));
  let cur = allTasks.filter((t) => t.end_date === lastEnd)[0];
  while (cur) { cur.critical = true; const prev = (cur.depends_on || []).map((r) => byRefOut.get(r)).filter(Boolean).sort((a, b) => (a.end_date < b.end_date ? 1 : -1))[0]; cur = prev && !prev.critical ? prev : null; }
  if (dlIso && lastEnd > dlIso) {
    const late = allTasks.filter((t) => t.end_date > dlIso);
    const over = Math.round((fromIso(lastEnd) - fromIso(dlIso)) / 86400000);
    warnings.push(`${late.length} task(s) would finish after the ${dlIso} deadline (last one ends ${lastEnd}). Reassign work, cut tasks, or move the deadline.`);
    suggestions.push(`Move the deadline to ${lastEnd} (${over} day(s) later).`);
    const lowHours = allTasks.filter((t) => t.priority === 'Low').reduce((a, t) => a + t.hours, 0);
    if (lowHours) suggestions.push(`Drop or postpone the Low-priority tasks (${lowHours} h) to recover about ${Math.ceil(lowHours / HOURS_PER_DAY / Math.max(1, crew.length))} day(s).`);
    const lateHours = late.reduce((a, t) => a + t.hours, 0);
    suggestions.push(`Add ${Math.max(1, Math.ceil(lateHours / (HOURS_PER_DAY * Math.max(1, Math.round((fromIso(dlIso) - startDate) / 86400000)))))} more person(s) to the project team, or approve overtime.`);
  }
  if (flagged.overload) warnings.push(`${flagged.overload} task(s) went to people who are already above the ${MAX_OPEN_HOURS} h workload cap. Nobody had spare capacity.`);
  if (flagged.noSkillCapacity) warnings.push(`${flagged.noSkillCapacity} task(s) went to someone without the matching skill because every skilled person was at capacity.`);
  if (anySkills) {
    const noSkill = allTasks.filter((t) => t.employee_id && crew.find((p) => p.id === t.employee_id && Object.keys(p.skills || {}).length && !(p.skills || {})[t.skill]));
    if (noSkill.length) warnings.push(`${noSkill.length} task(s) went to someone without the matching skill tag.`);
  }

  const byPerson = {};
  for (const t of allTasks) if (t.employee_id) { byPerson[t.employee_id] = byPerson[t.employee_id] || { id: t.employee_id, name: t.employee_name, hours: 0, tasks: 0 }; byPerson[t.employee_id].hours += t.hours; byPerson[t.employee_id].tasks += 1; }
  const totalHours = Math.round(allTasks.reduce((a, t) => a + t.hours, 0) * 100) / 100;

  return {
    project: {
      title: brief.project_title || `SEO - ${hostOf(brief.site_url || 'new site')}`,
      site_url: brief.site_url || null, seo_types: (brief.seo_types || []).join(','),
      start_date: iso(startDate), end_date: brief.deadline || lastEnd, priority, notes: brief.notes || '',
    },
    milestones,
    summary: {
      total_hours: totalHours, milestones: milestones.length, tasks: allTasks.length,
      subtasks: allTasks.reduce((a, t) => a + t.subtasks.length, 0), finishes: lastEnd,
      people: Object.values(byPerson).map((p) => ({ ...p, hours: Math.round(p.hours * 100) / 100 })),
    },
    adjustments, warnings, suggestions,
  };
}

module.exports = {
  HOURS_PER_DAY, MAX_OPEN_HOURS, PRIORITY_NUM, parseDate, parseSite, parseTypes, parsePriority, parseBrief, mergeBrief, missingFields, askFor,
  structureFrom, applyAdjustments, buildPlan, iso, fromIso, addDays, hostOf, normalizeUrl,
};
