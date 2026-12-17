// Run: node --test tests/roi-settings-honesty.test.mjs
// Node >= 22 strips erasable types, so the frontend TS modules import directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  estimateRoi,
  estimateLeadLeak,
  estimateChatbotRoi,
  WEEKS_PER_MONTH,
} from '../frontend/src/lib/roi-calculators.ts';
import {
  SETTINGS_TABS,
  parseSettingsTab,
  settingsTabSlug,
  isKnownSettingsTabParam,
} from '../frontend/src/pages/admin/settings/settings-tabs.ts';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

const roiBase = {
  monthlyVisitors: 10000,
  currentConversionPct: 2,
  avgDealValue: 500,
  supportHoursPerWeek: 40,
  supportRatePerHour: 50,
  conversionUplift: 1.5,
  closeRatePct: 20,
  timeSavingPct: 20,
  planCostPerMonth: 99,
};

test('ROI: no uplift assumption means no invented revenue', () => {
  const r = estimateRoi({ ...roiBase, conversionUplift: 1, timeSavingPct: 0 });
  assert.equal(r.additionalDemosPerMonth, 0);
  assert.equal(r.additionalRevenuePerMonth, 0);
  assert.equal(r.supportSavingsPerMonth, 0);
  assert.equal(r.annualValue, 0);
});

test('ROI: demos are valued only after the close rate, never at full deal value', () => {
  const r = estimateRoi(roiBase);
  // 10000 visitors, 2% -> 3% = 100 extra demos; 20% close x $500 = $10,000.
  assert.equal(r.additionalDemosPerMonth, 100);
  assert.equal(r.additionalRevenuePerMonth, 10000);
  const zeroClose = estimateRoi({ ...roiBase, closeRatePct: 0 });
  assert.equal(zeroClose.additionalRevenuePerMonth, 0);
});

test('ROI: support savings use the disclosed weeks-per-month and editable rate', () => {
  const r = estimateRoi(roiBase);
  assert.equal(r.timeSavedHoursPerWeek, 8);
  assert.equal(r.supportSavingsPerMonth, Math.round(8 * 50 * WEEKS_PER_MONTH));
  assert.equal(estimateRoi({ ...roiBase, supportRatePerHour: 0 }).supportSavingsPerMonth, 0);
  assert.equal(estimateRoi({ ...roiBase, timeSavingPct: 0 }).supportSavingsPerMonth, 0);
});

test('lead leak: gap is valued only after close rate, recovery only after capture share', () => {
  const base = {
    monthlyVisitors: 10000,
    acv: 12000,
    currentQualifiedLeadsPerMonth: 50,
    assumedConversionPct: 2,
    closeRatePct: 20,
    captureSharePct: 25,
  };
  const r = estimateLeadLeak(base);
  assert.equal(r.assumedQualifiedLeadsPerMonth, 200);
  assert.equal(r.gapLeadsPerMonth, 150);
  // 150/mo x 12 x 20% close x $12k ACV — not 150 x 12 x $12k.
  assert.equal(r.gapValuePerYear, 150 * 12 * 0.2 * 12000);
  assert.equal(r.hypotheticalRecoveredPerYear, r.gapValuePerYear * 0.25);
  assert.equal(estimateLeadLeak({ ...base, captureSharePct: 0 }).hypotheticalRecoveredPerMonth, 0);
  assert.equal(estimateLeadLeak({ ...base, closeRatePct: 0 }).gapValuePerYear, 0);
  // At/above the assumed rate there is no gap to monetise.
  assert.equal(
    estimateLeadLeak({ ...base, currentQualifiedLeadsPerMonth: 500 }).gapLeadsPerMonth,
    0,
  );
});

test('chatbot ROI: negative net savings are shown, not clamped to zero', () => {
  const r = estimateChatbotRoi({
    monthlyTickets: 100,
    minutesPerTicket: 10,
    hourlyRate: 20,
    deflectionPct: 0,
    chatbotCostPerMonth: 99,
  });
  assert.equal(r.netMonthly, -99);
  assert.equal(r.paybackMonths, null);
  assert.ok(r.roiPct < 0);
});

test('settings tabs: slugs round-trip and legacy labels still resolve', () => {
  for (const tab of SETTINGS_TABS) {
    assert.equal(parseSettingsTab(settingsTabSlug(tab)), tab);
    assert.equal(parseSettingsTab(tab), tab); // legacy ?tab=Team%20Members
    assert.equal(parseSettingsTab(tab.toUpperCase()), tab);
    assert.ok(isKnownSettingsTabParam(settingsTabSlug(tab)));
  }
  assert.equal(parseSettingsTab(null), 'Workspace');
  assert.equal(parseSettingsTab(''), 'Workspace');
  assert.equal(parseSettingsTab('nonsense'), 'Workspace');
  assert.equal(isKnownSettingsTabParam('nonsense'), false);
  assert.equal(settingsTabSlug('Team Members'), 'team-members');
});

test('settings page: shell present, tab derived from URL, history pushed', () => {
  const src = read('frontend/src/pages/admin/settings/SettingsPage.tsx');
  assert.match(src, /<DashboardLayout>/);
  assert.match(src, /const activeTab = parseSettingsTab\(tabParam\)/);
  // Tab clicks must push history (back = previous tab), not replace it.
  assert.doesNotMatch(src, /setSearchParams\(tab === 'Workspace'/);
  assert.match(src, /next\.set\('tab', settingsTabSlug\(tab\)\)/);
});

test('calculators: no hard-coded promised multipliers remain in public copy', () => {
  const files = [
    'frontend/src/pages/tools/ROICalculator.tsx',
    'frontend/src/pages/tools/LeadLeakCalculatorPage.tsx',
    'frontend/src/pages/tools/ChatbotRoiCalculatorPage.tsx',
    'frontend/src/data/toolsData.ts',
  ];
  for (const f of files) {
    const src = read(f);
    assert.doesNotMatch(src, /15–34%|15-34%|BENCHMARK_CONVERSION|LIFT_LOW|LIFT_HIGH/, f);
    assert.doesNotMatch(src, /Recovered revenue with BurFlow/, f);
  }
  const leadLeak = read('frontend/src/pages/tools/LeadLeakCalculatorPage.tsx');
  assert.match(leadLeak, /assumedConversionPct/);
  assert.match(leadLeak, /closeRatePct/);
  assert.match(leadLeak, /captureSharePct/);
  const roi = read('frontend/src/pages/tools/ROICalculator.tsx');
  assert.match(roi, /if your assumptions hold/);
});
