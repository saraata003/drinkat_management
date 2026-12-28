import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseHrKpiPeriod, requireHrIntegrationKey, toHrKpiRecord } from '../src/lib/hr-kpi-integration';

const KEY = 'k'.repeat(40);
const call = (authorization?: string, url = 'https://x.test/api/integrations/hr/kpi') =>
  new Request(url, { headers: authorization ? { authorization } : {} });

assert.equal(requireHrIntegrationKey(call(`Bearer ${KEY}`), '')?.status, 501);
assert.equal(requireHrIntegrationKey(call('Bearer short'), 'short')?.status, 501);
assert.equal(requireHrIntegrationKey(call(), KEY)?.status, 401);
assert.equal(requireHrIntegrationKey(call('Bearer '), KEY)?.status, 401);
assert.equal(requireHrIntegrationKey(call(`Bearer ${KEY}x`), KEY)?.status, 401);
assert.equal(requireHrIntegrationKey(call(`Basic ${KEY}`), KEY)?.status, 401);
assert.equal(requireHrIntegrationKey(call(undefined, `https://x.test/?secret=${KEY}`), KEY)?.status, 401);
assert.equal(requireHrIntegrationKey(call(`Bearer ${KEY}`), KEY), null);
const withApiKey = (value: string) => new Request('https://x.test/', { headers: { 'x-api-key': value } });
assert.equal(requireHrIntegrationKey(withApiKey(KEY), KEY), null);
assert.equal(requireHrIntegrationKey(withApiKey('wrong'), KEY)?.status, 401);

assert.deepEqual(parseHrKpiPeriod('2026-12'), { range: 'month', periodKey: '2026-12' });
assert.deepEqual(parseHrKpiPeriod('2026-W42'), { range: 'week', periodKey: '2026-W42' });
assert.deepEqual(parseHrKpiPeriod('2026-12-28'), { range: 'day', periodKey: '2026-12-28' });
for (const bad of [null, '', 'month', '2026-13', '2026-00', '2026-W54', '2026-02-30', '12-2026']) {
  assert.equal(parseHrKpiPeriod(bad), null, `period ${bad} must be refused`);
}

const employee = {
  id: 'e1',
  name: 'Test',
  role: 'staff',
  status: 'active',
  branch: { id: 'b1', name: 'MEU' },
  contact: 'private-phone',
  salaryAmount: 1,
};
const component = { key: 'timeliness', weight: 15, raw: 90, status: 'scored', evidenceCount: 12 };
const explain = (extra: object) => JSON.stringify({ components: [component], individualScorePublished: true, ...extra });

const published = toHrKpiRecord(
  employee,
  { total: 90, explanationJson: explain({ note: 'internal' }) },
  { status: 'completed', reviewedAt: new Date('2026-12-28T10:00:00Z') }
);
assert.equal(published.score, 90);
assert.equal(published.scoreStatus, 'published');
assert.deepEqual(published.components, [
  { key: 'timeliness', weight: 15, score: 90, status: 'scored', evidenceCount: 12 },
]);
assert.deepEqual(published.hrReview, { status: 'completed', reviewedAt: '2026-12-28T10:00:00.000Z' });
assert.doesNotMatch(JSON.stringify(published), /private-phone|salary|internal/);

const provisional = toHrKpiRecord(
  employee,
  { total: 70, explanationJson: explain({ individualScorePublished: false, displayTotal: null }) },
  undefined
);
assert.equal(provisional.score, null, 'a provisional branch-level score must not leave as an individual score');
assert.equal(provisional.scoreStatus, 'provisional');

assert.equal(toHrKpiRecord(employee, { total: null, explanationJson: explain({}) }, undefined).scoreStatus, 'not_rated');
assert.equal(toHrKpiRecord(employee, undefined, undefined).scoreStatus, 'not_calculated');
assert.equal(toHrKpiRecord(employee, { total: 5, explanationJson: 'broken' }, undefined).score, null);

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const route = fs.readFileSync(path.join(root, 'src/app/api/integrations/hr/kpi/route.ts'), 'utf8');
assert.doesNotMatch(route, /\.(create|update|upsert|delete)(Many)?\(|computeAndStore/, 'the HR feed must stay read-only');
assert.doesNotMatch(route, /export const (POST|PUT|PATCH|DELETE)/);

console.log('OK: HR KPI API');
