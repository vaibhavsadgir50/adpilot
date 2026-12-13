// Run: node core.test.js
const assert = require('assert');
const C = require('./core.js');

const camp = (over = {}) => ({
  id: 'c1', type: 'Search', status: 'Enabled', budget: 50, start: '2026-01-01', end: '', created: '2026-01-01',
  adGroups: [{ status: 'Enabled', keywords: [], ads: [{ status: 'Enabled', headlines: ['a', 'b', 'c'] }] }], ...over,
});

// Delivery is deterministic and never overspends the daily budget.
const d = C.genDay(camp(), '2026-02-03');
assert.deepStrictEqual(d, C.genDay(camp(), '2026-02-03'));
for (let i = 0; i < 200; i++) assert(C.genDay(camp(), C.addDays('2026-01-01', i)).cost <= 50);
assert(d.clicks > 0 && d.impr >= d.clicks);

// Paused, no-ads, and out-of-schedule campaigns don't serve.
assert.strictEqual(C.genDay(camp({ status: 'Paused' }), '2026-02-03').impr, 0);
assert.strictEqual(C.genDay(camp({ adGroups: [{ status: 'Enabled', ads: [], keywords: [] }] }), '2026-02-03').impr, 0);
assert.strictEqual(C.genDay(camp({ end: '2026-01-10' }), '2026-02-03').impr, 0);

// fillStats fills each day once, and re-running doesn't duplicate.
const c = C.fillStats(camp(), '2026-01-10');
assert.strictEqual(c.stats.length, 10);
C.fillStats(c, '2026-01-10');
C.fillStats(c, '2026-01-12');
assert.deepStrictEqual(c.stats.map(r => r.date).slice(-3), ['2026-01-10', '2026-01-11', '2026-01-12']);

// Derived metrics.
const t = C.totals([{ impr: 100, clicks: 10, cost: 20, conv: 2 }, { impr: 100, clicks: 10, cost: 20, conv: 0 }]);
assert.strictEqual(t.ctr, 0.1); assert.strictEqual(t.cpc, 2); assert.strictEqual(t.cpa, 20);
assert.strictEqual(C.totals([]).ctr, 0);

// Series covers every day in range, including empty ones.
assert.strictEqual(C.series([c], '2025-12-30', '2026-01-02').length, 4);

// Recommendations flag a campaign with no ads.
assert(C.recommendations([camp({ adGroups: [] , stats: [] })]).recs.some(r => r.kind === 'ads'));

console.log('core: all tests passed');
