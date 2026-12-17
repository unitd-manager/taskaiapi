// services/taskCatalog.js
// ---------------------------------------------------------------------------
// Single source of truth for the SEO work library. Used by:
//   - the Chat box / Smart form / Email-in planner (by SEO type)
//   - the Template picker (templates are seeded into the DB from the tags below)
//   - the migration seed (db/migrate.js)
//
// hours         = default effort for a first-time / full engagement
// monthlyHours  = effort when the task is part of the recurring Monthly SEO template
// tags          = which templates include the task: audit | monthly | backlink
// ---------------------------------------------------------------------------

const SEO_TYPES = {
  technical: {
    label: 'Technical SEO',
    skill: 'technical',
    tasks: [
      { code: 'tech-crawl', title: 'Crawl & indexation audit', hours: 4, tags: ['audit'], subtasks: [
        { title: 'Run full site crawl', hours: 1.5 },
        { title: 'Check index coverage in Search Console', hours: 1 },
        { title: 'Document issues by severity', hours: 1.5 } ] },
      { code: 'tech-speed', title: 'Core Web Vitals & page speed', hours: 6, tags: ['audit'], subtasks: [
        { title: 'Test key page templates (Lighthouse / PageSpeed)', hours: 1.5 },
        { title: 'Fix image, CSS and JS bottlenecks', hours: 3.5 },
        { title: 'Re-test and record scores', hours: 1 } ] },
      { code: 'tech-sitemap', title: 'XML sitemap & robots.txt', hours: 2, tags: ['audit'], subtasks: [
        { title: 'Review or generate XML sitemap', hours: 1 },
        { title: 'Review robots rules and submit sitemap', hours: 1 } ] },
      { code: 'tech-schema', title: 'Structured data (schema markup)', hours: 3, tags: [], subtasks: [
        { title: 'Choose schema types per page template', hours: 0.5 },
        { title: 'Implement JSON-LD', hours: 2 },
        { title: 'Validate in Rich Results Test', hours: 0.5 } ] },
      { code: 'tech-redirects', title: 'Broken links, redirects & canonicals', hours: 3, tags: ['audit'], subtasks: [
        { title: 'Fix 404s and redirect chains', hours: 2 },
        { title: 'Set canonical tags', hours: 1 } ] },
      { code: 'tech-mobile', title: 'Mobile usability & HTTPS check', hours: 2, tags: ['audit'], subtasks: [] },
    ],
  },
  onpage: {
    label: 'On-page SEO',
    skill: 'onpage',
    tasks: [
      { code: 'op-keywords', title: 'Keyword research & page mapping', hours: 6, monthlyHours: 3, tags: ['audit', 'monthly'], subtasks: [
        { title: 'Seed and competitor keyword research', hours: 3 },
        { title: 'Cluster keywords by intent', hours: 1.5 },
        { title: 'Map keywords to pages', hours: 1.5 } ] },
      { code: 'op-meta', title: 'Title tags & meta descriptions', hours: 5, monthlyHours: 2, tags: ['audit', 'monthly'], subtasks: [
        { title: 'Audit current titles and metas', hours: 1 },
        { title: 'Write optimized titles and metas', hours: 3 },
        { title: 'Publish and verify', hours: 1 } ] },
      { code: 'op-headings', title: 'Heading structure & on-page content tuning', hours: 6, monthlyHours: 3, tags: ['monthly'], subtasks: [] },
      { code: 'op-links', title: 'Internal linking plan', hours: 4, monthlyHours: 2, tags: ['monthly'], subtasks: [] },
      { code: 'op-images', title: 'Image alt text & compression', hours: 2, tags: [], subtasks: [] },
    ],
  },
  content: {
    label: 'Content',
    skill: 'content',
    tasks: [
      { code: 'ct-gap', title: 'Content gap & competitor analysis', hours: 4, tags: ['audit'], subtasks: [] },
      { code: 'ct-calendar', title: 'Content calendar', hours: 3, monthlyHours: 1.5, tags: ['monthly'], subtasks: [] },
      { code: 'ct-pillar', title: 'Pillar / service page writing', hours: 10, tags: [], subtasks: [
        { title: 'Outline pages', hours: 2 },
        { title: 'Draft content', hours: 6 },
        { title: 'Edit and publish', hours: 2 } ] },
      { code: 'ct-blog', title: 'Blog posts', hours: 8, monthlyHours: 8, tags: ['monthly'], subtasks: [
        { title: 'Topic approval', hours: 1 },
        { title: 'Write posts', hours: 5 },
        { title: 'Publish and interlink', hours: 2 } ] },
    ],
  },
  backlinks: {
    label: 'Backlinks',
    skill: 'backlinks',
    tasks: [
      { code: 'bl-analysis', title: 'Backlink profile & competitor link analysis', hours: 4, tags: ['audit', 'backlink'], subtasks: [] },
      { code: 'bl-toxic', title: 'Toxic link audit & disavow', hours: 3, tags: ['audit', 'backlink'], subtasks: [] },
      { code: 'bl-directories', title: 'Directory & citation submissions', hours: 6, monthlyHours: 3, tags: ['monthly', 'backlink'], subtasks: [] },
      { code: 'bl-outreach', title: 'Guest post / outreach campaign', hours: 10, monthlyHours: 6, tags: ['monthly', 'backlink'], subtasks: [
        { title: 'Build prospect list', hours: 2 },
        { title: 'Send outreach emails', hours: 4 },
        { title: 'Follow up and secure links', hours: 4 } ] },
    ],
  },
  local: {
    label: 'Local SEO',
    skill: 'local',
    tasks: [
      { code: 'lc-gbp', title: 'Google Business Profile setup & optimization', hours: 3, tags: [], subtasks: [] },
      { code: 'lc-citations', title: 'NAP citation clean-up & building', hours: 5, monthlyHours: 2, tags: ['monthly'], subtasks: [] },
      { code: 'lc-reviews', title: 'Review generation plan', hours: 2, tags: [], subtasks: [] },
      { code: 'lc-pages', title: 'Local landing pages', hours: 6, tags: [], subtasks: [] },
    ],
  },
};

// Used only by the Monthly SEO template.
const REPORTING = {
  label: 'Reporting',
  skill: 'onpage',
  tasks: [
    { code: 'rep-monthly', title: 'Monthly rankings & traffic report', hours: 3, monthlyHours: 3, tags: ['monthly'], subtasks: [] },
  ],
};

const TYPE_ORDER = ['technical', 'onpage', 'content', 'backlinks', 'local'];

// Words people use in chat / email → SEO type
const TYPE_KEYWORDS = {
  technical: ['technical', 'tech seo', 'crawl', 'core web vitals', 'page speed', 'site speed', 'schema', 'sitemap', 'indexing'],
  onpage: ['on-page', 'on page', 'onpage', 'meta', 'title tag', 'keyword', 'headings'],
  content: ['content', 'blog', 'article', 'copywriting'],
  backlinks: ['backlink', 'back link', 'link building', 'link-building', 'outreach', 'guest post', 'off-page', 'off page', 'offpage'],
  local: ['local seo', 'local', 'google business', 'gbp', 'google maps', 'citations', 'near me'],
};

// Task-level matching: a client who types "keyword optimization" gets the matching task(s), not the whole On-page package.
const TASK_KEYWORDS = {
  'tech-crawl': ['crawl', 'crawling', 'indexation', 'indexing', 'index coverage', 'not indexed', 'site audit', 'technical audit'],
  'tech-speed': ['speed', 'core web vitals', 'page speed', 'pagespeed', 'lcp', 'slow site', 'load time', 'site performance'],
  'tech-sitemap': ['sitemap', 'robots.txt', 'robots'],
  'tech-schema': ['schema', 'structured data', 'rich result', 'rich snippet', 'json-ld'],
  'tech-redirects': ['redirect', '404', 'broken link', 'broken page', 'canonical'],
  'tech-mobile': ['mobile usability', 'mobile friendly', 'mobile-friendly', 'https', 'ssl'],
  'op-keywords': ['keyword', 'keywords', 'search terms', 'keyword research', 'keyword mapping', 'keyword optimization', 'keyword optimisation', 'target keywords'],
  'op-meta': ['meta', 'meta tags', 'title tag', 'title tags', 'meta description', 'meta descriptions', 'page titles'],
  'op-headings': ['heading', 'headings', 'h1', 'h2', 'on-page content', 'content tuning'],
  'op-links': ['internal link', 'internal links', 'internal linking'],
  'op-images': ['alt text', 'image optimization', 'image optimisation', 'compress images', 'image compression'],
  'ct-gap': ['content gap', 'competitor content', 'content analysis'],
  'ct-calendar': ['content calendar', 'editorial calendar', 'content plan'],
  'ct-pillar': ['pillar page', 'pillar pages', 'service page', 'service pages', 'landing page copy'],
  'ct-blog': ['blog', 'blogs', 'blog post', 'blog posts', 'article', 'articles'],
  'bl-analysis': ['backlink audit', 'backlink analysis', 'backlink profile', 'link profile', 'competitor links', 'competitor backlinks'],
  'bl-toxic': ['toxic', 'disavow', 'spam links', 'bad links'],
  'bl-directories': ['directory', 'directories', 'directory submission', 'directory submissions', 'citation submission'],
  'bl-outreach': ['guest post', 'guest posts', 'guest posting', 'outreach', 'link building', 'link-building'],
  'lc-gbp': ['google business', 'google my business', 'gbp', 'business profile'],
  'lc-citations': ['nap', 'citations', 'citation cleanup', 'citation clean-up'],
  'lc-reviews': ['review generation', 'get reviews', 'more reviews', 'reviews'],
  'lc-pages': ['local landing', 'location page', 'location pages', 'city pages'],
  'rep-monthly': ['monthly report', 'ranking report', 'rankings report', 'traffic report', 'seo report'],
};
const esc = (w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const ALL_TASKS = [...Object.values(SEO_TYPES).flatMap((t) => t.tasks.map((x) => ({ ...x, skill: t.skill }))), ...(REPORTING.tasks || []).map((x) => ({ ...x, skill: REPORTING.skill || 'onpage' }))];
const BY_CODE = new Map(ALL_TASKS.map((t) => [t.code, t]));
/** True when the text asks for a whole engagement ("full SEO", "complete SEO package", "monthly SEO"), not for specific work. */
function wantsWholePackage(text) {
  const t = String(text || '').toLowerCase();
  return /\b(full|complete|entire|whole|end[- ]to[- ]end|all[- ]round|360)\b[^.]{0,25}\bseo\b/.test(t) || /\bseo\b[^.]{0,12}\b(package|retainer|service)\b/.test(t) || /\bmonthly seo\b/.test(t);
}
const PREFIX_TYPE = { tech: 'technical', op: 'onpage', ct: 'content', bl: 'backlinks', lc: 'local' };
const typeOfCode = (code) => PREFIX_TYPE[String(code).split('-')[0]] || null;
/** Free text -> the individual catalog tasks it asks for (empty when it names none). */
function matchTasks(text) {
  const low = String(text || '').toLowerCase(); if (low.length < 3) return [];
  const out = [];
  for (const [code, words] of Object.entries(TASK_KEYWORDS)) {
    const hit = words.some((w) => new RegExp(`(^|[^a-z0-9])${esc(w)}(s|es)?($|[^a-z0-9])`).test(low));
    const t = BY_CODE.get(code); if (hit && t) out.push({ code, title: t.title, skill: t.skill, hours: t.hours, subtasks: (t.subtasks || []).map((x) => ({ ...x })), why: 'Matches what you asked for' });
  }
  return out.slice(0, 8);
}

// Task dependencies: a task cannot start before the tasks it depends on are finished.
// Keyed by task code; a dependency that is not part of the plan is ignored. '*' = every other task (the final report).
const DEPENDS = {
  'tech-speed': ['tech-crawl'], 'tech-schema': ['tech-crawl'], 'tech-redirects': ['tech-crawl'], 'tech-sitemap': ['tech-crawl'],
  'op-meta': ['op-keywords'], 'op-headings': ['op-keywords'], 'op-links': ['op-keywords'], 'op-images': ['op-keywords'], 'adj-ecom': ['op-keywords'],
  'ct-gap': ['op-keywords'], 'ct-calendar': ['op-keywords'], 'ct-pillar': ['op-keywords', 'ct-gap'], 'ct-blog': ['op-keywords'],
  'bl-toxic': ['bl-analysis'], 'bl-outreach': ['bl-analysis'], 'bl-directories': ['bl-analysis'],
  'lc-citations': ['lc-gbp'], 'lc-reviews': ['lc-gbp'], 'lc-pages': ['lc-gbp'],
  'rep-monthly': ['*'],
};

module.exports = { SEO_TYPES, REPORTING, TYPE_ORDER, TYPE_KEYWORDS, DEPENDS, TASK_KEYWORDS, BY_CODE, matchTasks, wantsWholePackage, typeOfCode };
