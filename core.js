// Pure logic (no DOM): simulated ad delivery, metrics math, recommendations, keyword ideas.
(function (root) {
  const TYPES = {
    Search: { cpc: 1.8, ctr: 0.045, cvr: 0.05, desc: 'Text ads on search results' },
    Display: { cpc: 0.6, ctr: 0.006, cvr: 0.012, desc: 'Image ads across websites' },
    Video: { cpc: 0.25, ctr: 0.012, cvr: 0.008, desc: 'Video ads before and during videos' },
    Shopping: { cpc: 0.9, ctr: 0.02, cvr: 0.035, desc: 'Product listings with price and image' },
    'Performance Max': { cpc: 1.1, ctr: 0.02, cvr: 0.04, desc: 'Automated ads across all channels' },
  };
  const BIDDING = ['Maximize conversions', 'Maximize clicks', 'Target CPA', 'Target ROAS', 'Target impression share', 'Manual CPC'];

  // Deterministic PRNG so a campaign's history never changes between page loads.
  function rng(seed) {
    let s = 2166136261;
    for (const ch of String(seed)) s = Math.imul(s ^ ch.charCodeAt(0), 16777619) >>> 0;
    return () => (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  }

  const addDays = (d, n) => new Date(Date.parse(d) + n * 864e5).toISOString().slice(0, 10);
  const today = () => new Date().toISOString().slice(0, 10);
  const zero = date => ({ date, impr: 0, clicks: 0, cost: 0, conv: 0 });

  const canServe = c =>
    c.status === 'Enabled' &&
    c.adGroups.some(g => g.status === 'Enabled' && g.ads.some(a => a.status === 'Enabled'));

  function genDay(c, date) {
    if (!canServe(c) || date < c.start || (c.end && date > c.end)) return zero(date);
    const t = TYPES[c.type] || TYPES.Search, r = rng(c.id + date);
    const weekend = [0, 6].includes(new Date(date).getUTCDay()) ? 0.8 : 1;
    const cpc = t.cpc * (0.7 + 0.6 * r());
    const clicks = Math.floor((c.budget * weekend * (0.6 + 0.4 * r())) / cpc);
    const impr = Math.round(clicks / (t.ctr * (0.7 + 0.6 * r())));
    const conv = Math.round(clicks * t.cvr * (0.5 + r()));
    return { date, impr, clicks, cost: Math.round(clicks * cpc * 100) / 100, conv };
  }

  // Append missing days up to `to`. Today's row is always recomputed so status/budget edits show immediately.
  function fillStats(c, to = today()) {
    c.stats = c.stats || [];
    if (c.stats.length && c.stats[c.stats.length - 1].date >= to) c.stats.pop();
    let d = c.stats.length ? addDays(c.stats[c.stats.length - 1].date, 1) : c.created;
    for (; d <= to; d = addDays(d, 1)) c.stats.push(genDay(c, d));
    return c;
  }

  function totals(rows) {
    const t = { impr: 0, clicks: 0, cost: 0, conv: 0 };
    for (const r of rows) { t.impr += r.impr; t.clicks += r.clicks; t.cost += r.cost; t.conv += r.conv; }
    return {
      ...t,
      ctr: t.impr ? t.clicks / t.impr : 0,
      cpc: t.clicks ? t.cost / t.clicks : 0,
      cvr: t.clicks ? t.conv / t.clicks : 0,
      cpa: t.conv ? t.cost / t.conv : 0,
    };
  }

  const inRange = (rows, from, to) => rows.filter(r => r.date >= from && r.date <= to);

  function series(campaigns, from, to) {
    const byDate = {};
    for (const c of campaigns) for (const r of inRange(c.stats, from, to)) (byDate[r.date] ||= []).push(r);
    const out = [];
    for (let d = from; d <= to; d = addDays(d, 1)) out.push({ ...totals(byDate[d] || []), date: d });
    return out;
  }

  function recommendations(campaigns) {
    const recs = [];
    for (const c of campaigns) {
      if (c.status === 'Removed') continue;
      if (!c.adGroups.some(g => g.ads.some(a => a.status === 'Enabled')))
        recs.push({ c, kind: 'ads', impact: 12, text: `"${c.name}" has no active ads and can't serve` });
      if (c.type === 'Search' && !c.adGroups.some(g => g.keywords.length))
        recs.push({ c, kind: 'keywords', impact: 8, text: `Add keywords to "${c.name}"` });
      if (c.adGroups.some(g => g.ads.some(a => a.headlines.length < 5)))
        recs.push({ c, kind: 'headlines', impact: 4, text: `Add more headlines to ads in "${c.name}"` });
      const week = totals(inRange(c.stats, addDays(today(), -7), addDays(today(), -1)));
      if (c.status === 'Enabled' && week.cost >= c.budget * 7 * 0.7)
        recs.push({ c, kind: 'budget', impact: 6, text: `"${c.name}" is limited by budget: raise to $${Math.ceil(c.budget * 1.25)}/day` });
    }
    return { recs, score: Math.max(30, 100 - recs.reduce((s, r) => s + r.impact, 0)) };
  }

  function keywordIdeas(seed) {
    seed = seed.trim().toLowerCase();
    const r = rng(seed);
    const forms = ['%', 'best %', 'cheap %', 'buy %', '% near me', '% online', '% sale', '% reviews', '% deals', 'top rated %', '% for beginners', 'affordable %'];
    return forms.map(f => {
      const low = 0.2 + r() * 1.5;
      return {
        text: f.replace('%', seed),
        volume: Math.round(10 ** (2 + r() * 3) / 10) * 10,
        competition: ['Low', 'Medium', 'High'][Math.floor(r() * 3)],
        low, high: low * (2 + r() * 2),
      };
    }).sort((a, b) => b.volume - a.volume);
  }

  const Core = { TYPES, BIDDING, rng, addDays, today, genDay, fillStats, totals, inRange, series, recommendations, keywordIdeas };
  if (typeof module !== 'undefined') module.exports = Core;
  else root.Core = Core;
})(this);
