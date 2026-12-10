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

module.exports = { SEO_TYPES, REPORTING, TYPE_ORDER, TYPE_KEYWORDS };
