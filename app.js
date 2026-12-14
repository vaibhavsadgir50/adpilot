// UI: hash router + views. Auth and data are stored in Supabase (see schema.sql).
const C = Core;
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const fmt = {
  money: n => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' }),
  num: n => Math.round(n).toLocaleString(),
  pct: n => (n * 100).toFixed(2) + '%',
};
const METRICS = {
  clicks: ['Clicks', fmt.num], impr: ['Impressions', fmt.num], cost: ['Cost', fmt.money],
  conv: ['Conversions', fmt.num], ctr: ['CTR', fmt.pct], cpc: ['Avg. CPC', fmt.money],
};
const uid = () => crypto.randomUUID(); // campaigns.id is a uuid column
const ui = { range: 30, metric: 'clicks', status: 'All', q: '', signup: false, seed: '' };

const sb = supabase.createClient(SUPABASE_URL, SUPABASE_ANON_KEY); // from config.js
let session = null; // {id, email, name}
let db = null;      // {campaigns, history}: mirror of the Supabase tables
let pending = [];   // history rows not yet inserted

const toSession = u => ({ id: u.id, email: u.email, name: u.user_metadata?.name || u.email });

// ---------- data ----------
async function load() {
  const [camps, hist] = await Promise.all([
    sb.from('campaigns').select('data').order('created_at'),
    sb.from('history').select('ts,by_name,campaign,change').order('ts', { ascending: false }).limit(500),
  ]);
  const err = camps.error || hist.error;
  if (err) throw err.message;
  db = {
    campaigns: camps.data.map(r => r.data),
    history: hist.data.map(r => ({ ts: r.ts, by: r.by_name, campaign: r.campaign, change: r.change })),
  };
  const firstVisit = !db.campaigns.length;
  if (firstVisit) db.campaigns = seed().campaigns;
  db.campaigns.forEach(c => C.fillStats(c));
  if (firstVisit) await persist(); // save the sample campaigns
}

// Upserts every campaign and inserts history rows queued since the last save.
async function persist() {
  const n = pending.length, rows = pending.slice(0, n).map(h => ({ ts: h.ts, by_name: h.by, campaign: h.campaign, change: h.change }));
  const a = await sb.from('campaigns').upsert(db.campaigns.map(c => ({ id: c.id, data: c })));
  if (a.error) throw a.error.message;
  if (rows.length) {
    const b = await sb.from('history').insert(rows);
    if (b.error) throw b.error.message;
  }
  pending.splice(0, n);
}
const save = () => persist().catch(e => toast(`Could not save: ${e}`, true));
const log = (campaign, change) => {
  const h = { ts: new Date().toISOString(), by: session.name, campaign, change };
  db.history.unshift(h);
  db.history.length = Math.min(db.history.length, 500);
  pending.push(h);
  save();
};
const find = id => db.campaigns.find(c => c.id === id);
const grp = d => find(d.id).adGroups.find(g => g.id === d.g);

function seed() {
  const start = C.addDays(C.today(), -90);
  const ad = (headlines, descriptions, url) => ({ id: uid(), status: 'Enabled', headlines, descriptions, url });
  const group = (name, kws, ads) => ({ id: uid(), name, status: 'Enabled', cpc: 1.5, keywords: kws.map(text => ({ id: uid(), text, match: 'Broad' })), ads });
  const camp = (name, type, budget, bidding, goal, adGroups) => ({ id: uid(), name, type, budget, bidding, goal, status: 'Enabled', locations: 'United States', languages: 'English', start, end: '', created: start, adGroups, stats: [] });
  return {
    history: [],
    campaigns: [
      camp('Spring Sale: Search', 'Search', 50, 'Maximize conversions', 'Sales', [
        group('Running shoes', ['running shoes', 'best running shoes', 'trail runners'], [
          ad(['Spring Sale: 30% Off Shoes', 'Free Shipping Over $50', 'Top Running Brands', 'Easy 30-Day Returns', 'Shop the New Season'],
            ['Find your perfect fit. Huge spring discounts on running gear.', 'Order today and get free shipping on orders over $50.'], 'https://example.com/sale'),
        ]),
      ]),
      camp('Brand Awareness: Display', 'Display', 30, 'Target impression share', 'Brand awareness', [
        group('Lifestyle audiences', [], [ad(['Gear Up for Spring', 'Move More, Pay Less'], ['New season styles now in stock.'], 'https://example.com')]),
      ]),
      camp('Product Videos', 'Video', 20, 'Maximize clicks', 'Website traffic', [group('How-to videos', [], [])]),
    ],
  };
}

function addKeywords(g, list, match) {
  const have = new Set(g.keywords.map(k => k.text));
  const added = [...new Set(list.map(x => x.trim().toLowerCase()).filter(x => x && !have.has(x)))];
  g.keywords.push(...added.map(text => ({ id: uid(), text, match })));
  return added;
}

const SETTINGS = ['name', 'budget', 'bidding', 'locations', 'languages', 'start', 'end'];
function readSettings(f) {
  const v = Object.fromEntries(SETTINGS.map(k => [k, f.elements[k].value.trim()]));
  v.budget = +v.budget;
  if (!v.name) throw 'Campaign name is required';
  if (!(v.budget >= 1)) throw 'Daily budget must be at least $1';
  if (v.end && v.end < v.start) throw 'End date must be after start date';
  return v;
}

function readAd(f) {
  const lines = s => s.split('\n').map(x => x.trim()).filter(Boolean);
  const a = { id: uid(), status: 'Enabled', headlines: lines(f.elements.headlines.value), descriptions: lines(f.elements.descriptions.value), url: f.elements.url.value.trim() };
  if (a.headlines.length < 3 || a.headlines.length > 15 || a.headlines.some(h => h.length > 30)) throw 'Ads need 3–15 headlines, each 30 characters or fewer';
  if (a.descriptions.length < 2 || a.descriptions.length > 4 || a.descriptions.some(d => d.length > 90)) throw 'Ads need 2–4 descriptions, each 90 characters or fewer';
  if (!/^https?:\/\//.test(a.url)) throw 'Final URL must start with http:// or https://';
  return a;
}


// ---------- small components ----------
const range = n => [C.addDays(C.today(), -(n - 1)), C.today()];
const live = () => db.campaigns.filter(c => c.status !== 'Removed');

function select(attrs, options, val) {
  return `<select ${attrs}>${options.map(o => {
    const [v, l] = Array.isArray(o) ? o : [o, o];
    return `<option value="${esc(v)}" ${v == val ? 'selected' : ''}>${esc(l)}</option>`;
  }).join('')}</select>`;
}
const rangeSel = () => select('data-change="range" aria-label="Date range"', [[7, 'Last 7 days'], [30, 'Last 30 days'], [90, 'Last 90 days']], ui.range);
const metricSel = () => select('data-change="metric" aria-label="Chart metric"', Object.entries(METRICS).map(([k, [l]]) => [k, l]), ui.metric);
const statusSel = c => select(`data-change="status" data-id="${c.id}" class="st st-${c.status}" aria-label="Status of ${esc(c.name)}"`, ['Enabled', 'Paused', 'Removed'], c.status);

const kpis = t => `<div class="kpis">${[
  ['Impressions', fmt.num(t.impr)], ['Clicks', fmt.num(t.clicks)], ['CTR', fmt.pct(t.ctr)], ['Avg. CPC', fmt.money(t.cpc)],
  ['Cost', fmt.money(t.cost)], ['Conversions', fmt.num(t.conv)], ['Conv. rate', fmt.pct(t.cvr)], ['Cost / conv.', fmt.money(t.cpa)],
].map(([l, v]) => `<div class="kpi"><span>${l}</span><b>${v}</b></div>`).join('')}</div>`;

function chart(rows, key) {
  const [label, f] = METRICS[key], W = 800, H = 240, L = 70, R = 12, T = 12, B = 28;
  const vals = rows.map(r => r[key]), max = Math.max(...vals, 0) || 1;
  const x = i => L + (i * (W - L - R)) / Math.max(1, rows.length - 1);
  const y = v => T + (1 - v / max) * (H - T - B);
  const pts = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
  const grid = [0, 0.5, 1].map(p => `<line x1="${L}" x2="${W - R}" y1="${y(max * p)}" y2="${y(max * p)}"/><text x="${L - 8}" y="${y(max * p) + 4}" text-anchor="end">${f(max * p)}</text>`).join('');
  const step = Math.ceil(rows.length / 7);
  const ticks = rows.map((r, i) => (i % step ? '' : `<text x="${x(i)}" y="${H - 8}" text-anchor="middle">${r.date.slice(5)}</text>`)).join('');
  const dots = rows.map((r, i) => `<circle cx="${x(i)}" cy="${y(vals[i])}" r="3"><title>${r.date}: ${f(vals[i])}</title></circle>`).join('');
  return `<svg class="chart" viewBox="0 0 ${W} ${H}" role="img" aria-label="${label} by day">${grid}${ticks}
    <polygon class="area" points="${L},${y(0)} ${pts} ${x(rows.length - 1)},${y(0)}"/><polyline class="line" points="${pts}"/>${dots}</svg>`;
}

function bars(pairs, f) {
  if (!pairs.length) return '<p class="muted">No data in this range.</p>';
  const max = Math.max(...pairs.map(p => p[1])) || 1;
  return pairs.map(([l, v]) => `<div class="bar"><span>${esc(l)}</span><i style="width:${(v / max) * 100}%"></i><b>${f(v)}</b></div>`).join('');
}

function campaignTable(list, from, to) {
  if (!list.length) return '<p class="muted">No campaigns. <a href="#/new">Create one</a>.</p>';
  return `<div class="scroll"><table><thead><tr><th>Campaign</th><th>Status</th><th>Type</th><th class="r">Budget</th><th class="r">Impr.</th><th class="r">Clicks</th><th class="r">CTR</th><th class="r">Avg. CPC</th><th class="r">Cost</th><th class="r">Conv.</th><th class="r">Cost / conv.</th></tr></thead><tbody>${list.map(c => {
    const t = C.totals(C.inRange(c.stats, from, to));
    return `<tr><td><a href="#/campaign/${c.id}">${esc(c.name)}</a></td><td>${statusSel(c)}</td><td>${c.type}</td><td class="r">${fmt.money(c.budget)}/day</td><td class="r">${fmt.num(t.impr)}</td><td class="r">${fmt.num(t.clicks)}</td><td class="r">${fmt.pct(t.ctr)}</td><td class="r">${fmt.money(t.cpc)}</td><td class="r">${fmt.money(t.cost)}</td><td class="r">${fmt.num(t.conv)}</td><td class="r">${fmt.money(t.cpa)}</td></tr>`;
  }).join('')}</tbody></table></div>`;
}

const settingsFields = (c = {}) => `
  <label>Campaign name<input name="name" required maxlength="80" value="${esc(c.name)}"></label>
  <label>Average daily budget (USD)<input name="budget" type="number" min="1" step="0.01" required value="${c.budget ?? 25}"></label>
  <label>Bidding strategy${select('name="bidding"', C.BIDDING, c.bidding)}</label>
  <label>Locations<input name="locations" value="${esc(c.locations ?? 'United States')}" placeholder="Comma-separated countries, regions or cities"></label>
  <label>Language${select('name="languages"', ['English', 'Spanish', 'French', 'German', 'Hindi', 'Japanese', 'All languages'], c.languages)}</label>
  <label>Start date<input name="start" type="date" required value="${c.start ?? ''}"></label>
  <label>End date (optional)<input name="end" type="date" value="${c.end ?? ''}"></label>`;

const adFields = () => `
  <label>Headlines: one per line, 3–15, max 30 characters each<textarea name="headlines" rows="4" required></textarea></label>
  <label>Descriptions: one per line, 2–4, max 90 characters each<textarea name="descriptions" rows="3" required></textarea></label>
  <label>Final URL<input name="url" type="url" required placeholder="https://example.com"></label>`;

const host = u => { try { return new URL(u).hostname; } catch { return u; } };
const kwText = k => (k.match === 'Exact' ? `[${k.text}]` : k.match === 'Phrase' ? `"${k.text}"` : k.text);
const ids = (c, g, extra = '') => `data-id="${c.id}" data-g="${g.id}" ${extra}`;

const adCard = (c, g, a) => `<div class="ad ${a.status === 'Enabled' ? '' : 'off'}">
  <div class="ad-url"><b>Sponsored</b> · ${esc(host(a.url))}</div>
  <div class="ad-h">${a.headlines.slice(0, 3).map(esc).join(' | ')}</div>
  <div class="ad-d">${esc(a.descriptions.slice(0, 2).join(' '))}</div>
  <div class="ad-meta muted">${a.headlines.length} headlines · ${a.descriptions.length} descriptions · ${a.status}
    <button class="btn small ghost" data-act="toggleAd" ${ids(c, g, `data-a="${a.id}"`)}>${a.status === 'Enabled' ? 'Pause' : 'Enable'}</button>
    <button class="btn small danger" data-act="delAd" ${ids(c, g, `data-a="${a.id}"`)}>Remove</button></div></div>`;

const adGroupCard = (c, g) => `<details class="group" open><summary>
  <b>${esc(g.name)}</b> <span class="muted">${g.status} · Max CPC ${fmt.money(g.cpc)} · ${g.keywords.length} keywords · ${g.ads.length} ads</span>
  <span class="spacer"></span>
  <button class="btn small ghost" data-act="toggleGroup" ${ids(c, g)}>${g.status === 'Enabled' ? 'Pause' : 'Enable'}</button>
  <button class="btn small danger" data-act="delGroup" ${ids(c, g)}>Remove</button></summary>
  <div class="cols">
    <div><h3>Keywords</h3>
      ${g.keywords.length ? `<ul class="chips">${g.keywords.map(k => `<li>${esc(kwText(k))}<button aria-label="Remove keyword ${esc(k.text)}" data-act="delKw" ${ids(c, g, `data-k="${k.id}"`)}>×</button></li>`).join('')}</ul>` : '<p class="muted">No keywords yet.</p>'}
      <form data-form="addKw" ${ids(c, g)} class="inline"><input name="kw" required placeholder="Keywords, comma-separated" aria-label="Keywords">${select('name="match" aria-label="Match type"', ['Broad', 'Phrase', 'Exact'], 'Broad')}<button class="btn">Add</button></form>
    </div>
    <div><h3>Ads</h3>
      ${g.ads.map(a => adCard(c, g, a)).join('') || '<p class="muted">No ads yet. This ad group can\'t serve.</p>'}
      <details class="new-ad"><summary class="btn small">+ New responsive ad</summary><form data-form="addAd" ${ids(c, g)} class="form">${adFields()}<button class="btn primary">Create ad</button></form></details>
    </div>
  </div></details>`;

// ---------- views ----------
function loginView() {
  const s = ui.signup;
  return `<div class="auth"><form class="card" data-form="auth">
    <div class="brand">▲ AdPilot</div>
    <h1>${s ? 'Create your account' : 'Sign in'}</h1>
    <p class="muted">Demo platform. Accounts and data are stored in Supabase.</p>
    ${s ? '<label>Full name<input name="fullname" required autocomplete="name"></label>' : ''}
    <label>Email<input name="email" type="email" required autocomplete="email"></label>
    <label>Password<input name="password" type="password" required minlength="6" autocomplete="${s ? 'new-password' : 'current-password'}"></label>
    <button class="btn primary big">${s ? 'Create account' : 'Sign in'}</button>
    <p>${s ? 'Already have an account?' : 'New to AdPilot?'} <a href="#" data-act="toggleSignup">${s ? 'Sign in' : 'Create an account'}</a></p>
  </form></div>`;
}

const NAV = [['overview', 'Overview'], ['campaigns', 'Campaigns'], ['analytics', 'Analytics'], ['planner', 'Keyword planner'], ['history', 'Change history']];
const shell = (active, body) => `
  <header class="top"><a class="brand" href="#/overview">▲ AdPilot</a><span class="spacer"></span>
    <span class="muted">${esc(session.name)} · ${esc(session.email)}</span><button class="btn ghost" data-act="logout">Sign out</button></header>
  <div class="layout"><nav class="side">${NAV.map(([k, l]) => `<a href="#/${k}" class="${active === k || (active === 'campaign' && k === 'campaigns') ? 'on' : ''}">${l}</a>`).join('')}
    <a class="btn primary" href="#/new">+ New campaign</a></nav><main>${body}</main></div>`;

function overview() {
  const [from, to] = range(30), list = live();
  const { recs, score } = C.recommendations(list);
  const top = list.map(c => [c, C.totals(C.inRange(c.stats, from, to)).cost]).sort((a, b) => b[1] - a[1]).map(p => p[0]);
  return `<h1>Overview <small>Last 30 days</small></h1>
    ${kpis(C.totals(list.flatMap(c => C.inRange(c.stats, from, to))))}
    <section class="card"><div class="row"><h2>Performance</h2>${metricSel()}</div>${chart(C.series(list, from, to), ui.metric)}</section>
    <div class="grid2">
      <section class="card"><h2>Optimization score <span class="score">${score}%</span></h2>
        ${recs.length ? `<ul class="recs">${recs.map(r => `<li><span>${esc(r.text)} <span class="muted">+${r.impact}%</span></span>${r.kind === 'budget' ? `<button class="btn small" data-act="applyBudget" data-id="${r.c.id}">Apply</button>` : `<a class="btn small" href="#/campaign/${r.c.id}">Fix</a>`}</li>`).join('')}</ul>` : '<p class="muted">No recommendations. Your account is fully optimized.</p>'}
      </section>
      <section class="card"><h2>Campaigns by cost</h2>${bars(top.map(c => [c.name, C.totals(C.inRange(c.stats, from, to)).cost]), fmt.money)}</section>
    </div>`;
}

function campaignsView() {
  const [from, to] = range(ui.range), q = ui.q.toLowerCase();
  const list = db.campaigns.filter(c => (ui.status === 'All' ? c.status !== 'Removed' : c.status === ui.status) && c.name.toLowerCase().includes(q));
  return `<h1>Campaigns</h1>
    <div class="toolbar"><input type="search" placeholder="Search campaigns" value="${esc(ui.q)}" data-change="q" aria-label="Search campaigns">
      ${select('data-change="status" aria-label="Status filter"', [['All', 'All but removed'], 'Enabled', 'Paused', 'Removed'], ui.status)} ${rangeSel()}</div>
    <section class="card">${campaignTable(list, from, to)}</section>`;
}

function campaignView(id) {
  const c = find(id);
  if (!c) return '<p>Campaign not found. <a href="#/campaigns">Back to campaigns</a></p>';
  const [from, to] = range(ui.range);
  return `<p><a href="#/campaigns">← All campaigns</a></p>
    <div class="row"><h1>${esc(c.name)}</h1>${statusSel(c)}</div>
    <p class="muted">${c.type} · Goal: ${esc(c.goal || '—')} · ${esc(c.bidding)} · ${fmt.money(c.budget)}/day · ${esc(c.locations)}</p>
    <div class="toolbar">${rangeSel()} ${metricSel()}</div>
    ${kpis(C.totals(C.inRange(c.stats, from, to)))}
    <section class="card"><h2>Performance</h2>${chart(C.series([c], from, to), ui.metric)}</section>
    <section class="card"><h2>Ad groups</h2>${c.adGroups.map(g => adGroupCard(c, g)).join('') || '<p class="muted">No ad groups.</p>'}
      <form data-form="addGroup" data-id="${c.id}" class="inline"><input name="gname" required placeholder="New ad group name" aria-label="New ad group name">
        <label class="inline-label">Max CPC $<input name="cpc" type="number" step="0.01" min="0.01" value="1.00"></label><button class="btn">Add ad group</button></form></section>
    <section class="card"><h2>Settings</h2><form data-form="settings" data-id="${c.id}" class="form grid-form">${settingsFields(c)}<div><button class="btn primary">Save changes</button></div></form></section>`;
}

function newCampaignView() {
  return `<h1>New campaign</h1><form data-form="create" class="form">
    <section class="card"><h2>1. Objective and campaign type</h2>
      <label>What's your goal?${select('name="goal"', ['Sales', 'Leads', 'Website traffic', 'Brand awareness', 'App promotion'], 'Sales')}</label>
      <fieldset class="types"><legend>Campaign type</legend>${Object.entries(C.TYPES).map(([t, v], i) => `<label class="type"><input type="radio" name="type" value="${t}" ${i ? '' : 'checked'}><b>${t}</b><small>${v.desc}</small></label>`).join('')}</fieldset></section>
    <section class="card"><h2>2. Budget, bidding and targeting</h2><div class="grid-form">${settingsFields({ start: C.today() })}</div></section>
    <section class="card"><h2>3. Ad group and keywords</h2>
      <label>Ad group name<input name="gname" required value="Ad group 1"></label>
      <label>Keywords (optional, comma or line separated)<textarea name="kw" rows="3" placeholder="running shoes, trail runners"></textarea></label></section>
    <section class="card"><h2>4. Responsive ad</h2>${adFields()}</section>
    <button class="btn primary big">Publish campaign</button></form>`;
}

function analyticsView() {
  const [from, to] = range(ui.range), list = live(), rows = C.series(list, from, to);
  const [label, f] = METRICS[ui.metric];
  const byType = Object.keys(C.TYPES).map(t => [t, C.totals(list.filter(c => c.type === t).flatMap(c => C.inRange(c.stats, from, to)))[ui.metric]]).filter(p => p[1]);
  const days = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
  const byDow = days.map((d, i) => [d, C.totals(rows.filter(r => new Date(r.date).getUTCDay() === i))[ui.metric]]);
  return `<h1>Analytics</h1>
    <div class="toolbar">${rangeSel()} ${metricSel()} <button class="btn" data-act="csv">Download CSV</button></div>
    ${kpis(C.totals(rows))}
    <section class="card"><h2>${label} by day</h2>${chart(rows, ui.metric)}</section>
    <div class="grid2"><section class="card"><h2>${label} by campaign type</h2>${bars(byType, f)}</section>
      <section class="card"><h2>${label} by day of week</h2>${bars(byDow, f)}</section></div>
    <section class="card"><h2>By campaign</h2>${campaignTable(list, from, to)}</section>`;
}

function plannerView() {
  const ideas = ui.seed ? C.keywordIdeas(ui.seed) : [];
  const targets = live().flatMap(c => c.adGroups.map(g => [`${c.id}|${g.id}`, `${c.name} › ${g.name}`]));
  return `<h1>Keyword planner</h1>
    <section class="card"><h2>Discover new keywords</h2><form data-form="plan" class="inline">
      <input name="seed" required placeholder="A product or service, e.g. running shoes" value="${esc(ui.seed)}" aria-label="Product or service"><button class="btn primary">Get ideas</button></form></section>
    ${ideas.length ? `<form data-form="planAdd" class="card"><h2>Keyword ideas</h2><div class="scroll"><table><thead><tr><th><span class="sr">Select</span></th><th>Keyword</th><th class="r">Avg. monthly searches</th><th>Competition</th><th class="r">Top of page bid</th></tr></thead><tbody>
      ${ideas.map(k => `<tr><td><input type="checkbox" name="pick" value="${esc(k.text)}" aria-label="Select ${esc(k.text)}"></td><td>${esc(k.text)}</td><td class="r">${fmt.num(k.volume)}</td><td>${k.competition}</td><td class="r">${fmt.money(k.low)} – ${fmt.money(k.high)}</td></tr>`).join('')}
      </tbody></table></div><div class="inline">${targets.length ? `<label class="inline-label">Add to ${select('name="target"', targets)}</label><button class="btn primary">Add selected keywords</button>` : '<p class="muted">Create a campaign first.</p>'}</div></form>` : ''}`;
}

function historyView() {
  return `<h1>Change history</h1><section class="card">${db.history.length ? `<div class="scroll"><table><thead><tr><th>Date &amp; time</th><th>User</th><th>Campaign</th><th>Change</th></tr></thead><tbody>
    ${db.history.map(h => `<tr><td>${new Date(h.ts).toLocaleString()}</td><td>${esc(h.by)}</td><td>${esc(h.campaign)}</td><td>${esc(h.change)}</td></tr>`).join('')}</tbody></table></div>` : '<p class="muted">No changes yet. Edits to campaigns, ad groups, ads and keywords show up here.</p>'}</section>`;
}

// ---------- render ----------
async function boot() {
  const { data } = await sb.auth.getSession();
  if (data.session) session = toSession(data.session.user);
  if (session) await load().catch(e => toast(`Could not load data: ${e}`, true));
  render();
}

function render() {
  const app = document.getElementById('app');
  if (!session) return (app.innerHTML = loginView());
  if (!db) return (app.innerHTML = '<p class="muted">Loading…</p>');
  const [, route = 'overview', id] = location.hash.split('/');
  const views = { overview, campaigns: campaignsView, campaign: () => campaignView(id), new: newCampaignView, analytics: analyticsView, planner: plannerView, history: historyView };
  app.innerHTML = shell(route, (views[route] || overview)());
}

function toast(msg, bad) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show' + (bad ? ' bad' : '');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => (t.className = ''), 3000);
}

// ---------- events ----------
const forms = {
  async auth(f) {
    const email = f.elements.email.value.trim(), password = f.elements.password.value;
    if (ui.signup) {
      const { data, error } = await sb.auth.signUp({ email, password, options: { data: { name: f.elements.fullname.value.trim() } } });
      if (error) throw error.message;
      if (!data.session) return toast('Check your email to confirm your account, then sign in');
      session = toSession(data.user);
    } else {
      const { data, error } = await sb.auth.signInWithPassword({ email, password });
      if (error) throw error.message;
      session = toSession(data.user);
    }
    ui.signup = false;
    await load();
    location.hash = '#/overview';
  },
  create(f) {
    const v = readSettings(f), ad = readAd(f), gname = f.elements.gname.value.trim();
    if (!gname) throw 'Ad group name is required';
    const g = { id: uid(), name: gname, status: 'Enabled', cpc: 1, keywords: [], ads: [ad] };
    addKeywords(g, f.elements.kw.value.split(/[\n,]/), 'Broad');
    const c = { id: uid(), ...v, type: f.elements.type.value, goal: f.elements.goal.value, status: 'Enabled', created: C.today(), adGroups: [g], stats: [] };
    db.campaigns.push(C.fillStats(c));
    log(c.name, `Created ${c.type} campaign (${fmt.money(c.budget)}/day, ${c.bidding})`);
    toast('Campaign published');
    location.hash = '#/campaign/' + c.id;
  },
  settings(f, d) {
    const c = find(d.id), v = readSettings(f);
    const changes = SETTINGS.filter(k => c[k] !== v[k]).map(k => `${k[0].toUpperCase() + k.slice(1)}: ${c[k] || '—'} → ${v[k] || '—'}`);
    if (!changes.length) return toast('No changes to save');
    Object.assign(c, v);
    C.fillStats(c);
    log(c.name, changes.join('; '));
    toast('Changes saved');
  },
  addGroup(f, d) {
    const c = find(d.id), name = f.elements.gname.value.trim(), cpc = +f.elements.cpc.value;
    if (!name || !(cpc > 0)) throw 'Enter a name and a max CPC above $0';
    c.adGroups.push({ id: uid(), name, status: 'Enabled', cpc, keywords: [], ads: [] });
    log(c.name, `Added ad group "${name}"`);
  },
  addKw(f, d) {
    const added = addKeywords(grp(d), f.elements.kw.value.split(','), f.elements.match.value);
    if (!added.length) throw 'Those keywords are already in this ad group';
    log(find(d.id).name, `Added ${f.elements.match.value.toLowerCase()} keywords: ${added.join(', ')}`);
  },
  addAd(f, d) {
    const c = find(d.id), g = grp(d);
    g.ads.push(readAd(f));
    C.fillStats(c);
    log(c.name, `Created ad in "${g.name}"`);
    toast('Ad created');
  },
  plan(f) { ui.seed = f.elements.seed.value.trim(); },
  planAdd(f) {
    const picks = [...f.querySelectorAll('[name=pick]:checked')].map(x => x.value);
    if (!picks.length) throw 'Select at least one keyword';
    const [id, g] = f.elements.target.value.split('|');
    const added = addKeywords(grp({ id, g }), picks, 'Broad');
    if (!added.length) throw 'Those keywords are already in that ad group';
    log(find(id).name, `Added keywords from planner: ${added.join(', ')}`);
    toast(`Added ${added.length} keyword(s)`);
  },
};

const actions = {
  async logout() { await sb.auth.signOut(); session = db = null; location.hash = ''; },
  toggleSignup() { ui.signup = !ui.signup; },
  applyBudget(d) {
    const c = find(d.id), nb = Math.ceil(c.budget * 1.25);
    log(c.name, `Budget: ${c.budget} → ${nb} (applied recommendation)`);
    c.budget = nb; C.fillStats(c); save(); toast('Recommendation applied');
  },
  toggleGroup(d) {
    const g = grp(d), c = find(d.id);
    g.status = g.status === 'Enabled' ? 'Paused' : 'Enabled';
    C.fillStats(c); log(c.name, `Ad group "${g.name}" ${g.status.toLowerCase()}`);
  },
  delGroup(d) {
    const c = find(d.id), g = grp(d);
    if (!confirm(`Remove ad group "${g.name}" and all its ads and keywords?`)) return;
    c.adGroups = c.adGroups.filter(x => x !== g);
    C.fillStats(c); log(c.name, `Removed ad group "${g.name}"`);
  },
  delKw(d) {
    const g = grp(d), k = g.keywords.find(x => x.id === d.k);
    g.keywords = g.keywords.filter(x => x !== k);
    log(find(d.id).name, `Removed keyword ${kwText(k)}`);
  },
  toggleAd(d) {
    const c = find(d.id), a = grp(d).ads.find(x => x.id === d.a);
    a.status = a.status === 'Enabled' ? 'Paused' : 'Enabled';
    C.fillStats(c); log(c.name, `Ad "${a.headlines[0]}" ${a.status.toLowerCase()}`);
  },
  delAd(d) {
    const c = find(d.id), g = grp(d), a = g.ads.find(x => x.id === d.a);
    if (!confirm('Remove this ad?')) return;
    g.ads = g.ads.filter(x => x !== a);
    C.fillStats(c); log(c.name, `Removed ad "${a.headlines[0]}"`);
  },
  csv() {
    const [from, to] = range(ui.range);
    const lines = [['date', 'campaign', 'type', 'status', 'impressions', 'clicks', 'cost', 'conversions']];
    db.campaigns.forEach(c => C.inRange(c.stats, from, to).forEach(r => lines.push([r.date, c.name, c.type, c.status, r.impr, r.clicks, r.cost, r.conv])));
    const csv = lines.map(l => l.map(x => `"${String(x).replace(/"/g, '""')}"`).join(',')).join('\n');
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([csv], { type: 'text/csv' })), download: `adpilot-report-${from}-to-${to}.csv` });
    a.click();
    URL.revokeObjectURL(a.href);
  },
};

document.addEventListener('submit', async e => {
  const f = e.target, k = f.dataset.form;
  if (!forms[k]) return;
  e.preventDefault();
  try { await forms[k](f, f.dataset); }
  catch (err) { if (typeof err !== 'string') throw err; return toast(err, true); }
  render();
});

document.addEventListener('click', async e => {
  const el = e.target.closest('[data-act]');
  if (!el || !actions[el.dataset.act]) return;
  e.preventDefault();
  try { await actions[el.dataset.act](el.dataset); }
  catch (err) { return toast(String(err), true); }
  render();
});

document.addEventListener('change', e => {
  const el = e.target, k = el.dataset.change;
  if (!k) return;
  if (k === 'status' && el.dataset.id) {
    const c = find(el.dataset.id);
    log(c.name, `Status: ${c.status} → ${el.value}`);
    c.status = el.value;
    C.fillStats(c); save();
  } else ui[k] = k === 'range' ? +el.value : el.value;
  render();
});

window.addEventListener('hashchange', render);
boot();
