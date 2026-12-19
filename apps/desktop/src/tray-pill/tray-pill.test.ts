import assert from 'node:assert';
import {
  formatCurrency,
  calculateStatusState,
  formatTrayTitle,
  formatTrayTooltip,
  formatTrayStatus,
} from './formatTrayStatus';
import {
  updateSystemTray,
  getLastTrayStatus,
  resetMockTrayState,
  loadTrayDisplayMode,
  saveTrayDisplayMode,
} from './trayBridge';
import { NativeTrayHandle, SpendMetrics } from './types';

async function runTests(): Promise<void> {
  console.log('🧪 Running [Desktop] Tray Pill & Tooltip Unit Tests...\n');

  // 1. Currency Formatting & ISO Currency Symbols
  {
    assert.strictEqual(formatCurrency(142), '$142', 'Whole dollar formatting should omit decimals');
    assert.strictEqual(formatCurrency(142.5), '$142.50', 'Cents should format with 2 decimals');
    assert.strictEqual(formatCurrency(0), '$0', 'Zero should format cleanly');
    assert.strictEqual(formatCurrency(100, '€'), '€100', 'Custom currency symbol should work');
    assert.strictEqual(formatCurrency(100, 'GBP'), '£100', 'ISO currency code GBP maps to £');
    assert.strictEqual(formatCurrency(2500, 'JPY'), '¥2500', 'ISO currency code JPY maps to ¥');
    assert.strictEqual(formatCurrency(-50), '$0', 'Negative amounts should clamp safely to 0');
    console.log('  ✓ formatCurrency passes with whole, fractional, custom symbols, and ISO codes');
  }

  // 2. Threshold State Calculation
  {
    const calmMetrics: SpendMetrics = {
      currentBurn: 142,
      budgetCeiling: 300,
      activeMandatesCount: 4,
      anomalyHoldsCount: 0,
    };
    assert.strictEqual(calculateStatusState(calmMetrics), 'calm', 'Under 80% should be calm');

    const nearLimitMetrics: SpendMetrics = {
      currentBurn: 240,
      budgetCeiling: 300,
      activeMandatesCount: 4,
      anomalyHoldsCount: 0,
    };
    assert.strictEqual(
      calculateStatusState(nearLimitMetrics),
      'near_limit',
      '80% exactly should be near_limit'
    );

    const overLimitMetrics: SpendMetrics = {
      currentBurn: 310,
      budgetCeiling: 300,
      activeMandatesCount: 4,
      anomalyHoldsCount: 0,
    };
    assert.strictEqual(
      calculateStatusState(overLimitMetrics),
      'near_limit',
      'Over ceiling should be near_limit'
    );

    const anomalyHoldMetrics: SpendMetrics = {
      currentBurn: 50,
      budgetCeiling: 300,
      activeMandatesCount: 4,
      anomalyHoldsCount: 1,
    };
    assert.strictEqual(
      calculateStatusState(anomalyHoldMetrics),
      'hold_required',
      'Holds take priority over calm spend'
    );
    console.log('  ✓ calculateStatusState handles calm, near_limit (>=80%), and hold_required priority');
  }

  // 3. Tray Title Modes, Privacy Masking & Hover/Click Reveal
  {
    const metrics: SpendMetrics = {
      currentBurn: 142,
      budgetCeiling: 300,
      activeMandatesCount: 5,
      anomalyHoldsCount: 0,
    };

    assert.strictEqual(formatTrayTitle(metrics, { mode: 'full' }), '$142 / $300');
    assert.strictEqual(formatTrayTitle(metrics, { mode: 'compact' }), '$142');
    assert.strictEqual(formatTrayTitle(metrics, { mode: 'privacy' }), '••••');
    assert.strictEqual(
      formatTrayTitle(metrics, { mode: 'privacy', revealed: true }),
      '$142 / $300',
      'Privacy mode reveals dollar amount when hovered or clicked'
    );

    // Near limit prefix
    const nearLimitMetrics: SpendMetrics = { ...metrics, currentBurn: 280 };
    assert.strictEqual(formatTrayTitle(nearLimitMetrics, { mode: 'full' }), '⚡ $280 / $300');
    assert.strictEqual(formatTrayTitle(nearLimitMetrics, { mode: 'compact' }), '⚡ $280');
    assert.strictEqual(formatTrayTitle(nearLimitMetrics, { mode: 'privacy' }), '⚡ ••••');

    // Hold required prefix
    const holdMetrics: SpendMetrics = { ...metrics, anomalyHoldsCount: 2 };
    assert.strictEqual(formatTrayTitle(holdMetrics, { mode: 'full' }), '⚠️ $142 / $300');
    assert.strictEqual(formatTrayTitle(holdMetrics, { mode: 'compact' }), '⚠️ $142');
    assert.strictEqual(formatTrayTitle(holdMetrics, { mode: 'privacy' }), '⚠️ ••••');
    console.log('  ✓ formatTrayTitle renders full, compact, privacy masking, and hover/click reveal');
  }

  // 4. System Tray Multi-Line Tooltip
  {
    const metrics: SpendMetrics = {
      currentBurn: 142,
      budgetCeiling: 300,
      activeMandatesCount: 6,
      anomalyHoldsCount: 1,
    };

    const tooltip = formatTrayTooltip(metrics);
    assert.ok(tooltip.includes('Action Required'), 'Tooltip header should alert to action required');
    assert.ok(
      tooltip.includes('Monthly Burn: $142 / $300 (47%)'),
      'Tooltip should include burn and percentage'
    );
    assert.ok(
      tooltip.includes('Active Mandates: 6 tracked'),
      'Tooltip should report active mandate count'
    );
    assert.ok(
      tooltip.includes('1 pending review'),
      'Tooltip should report pending hold count'
    );

    const calmTooltip = formatTrayTooltip({ ...metrics, anomalyHoldsCount: 0 });
    assert.ok(calmTooltip.includes('Calm'), 'Tooltip header should report calm');
    assert.ok(
      calmTooltip.includes('Held Payments: None (all safe)'),
      'Tooltip reports zero held payments'
    );
    console.log('  ✓ formatTrayTooltip generates multi-line Windows/Linux system-tray tooltip');
  }

  // 5. Unified formatTrayStatus Result
  {
    const metrics: SpendMetrics = {
      currentBurn: 250,
      budgetCeiling: 300,
      activeMandatesCount: 3,
      anomalyHoldsCount: 0,
      currency: '£',
    };

    const res = formatTrayStatus(metrics, { mode: 'privacy' });
    assert.strictEqual(res.title, '⚡ ••••');
    assert.strictEqual(res.revealedTitle, '⚡ £250 / £300');
    assert.strictEqual(res.burnFormatted, '£250');
    assert.strictEqual(res.ceilingFormatted, '£300');
    assert.strictEqual(res.burnPercentage, 83);
    assert.strictEqual(res.status, 'near_limit');
    assert.strictEqual(res.hasNearLimit, true);
    assert.strictEqual(res.hasHolds, false);
    console.log('  ✓ formatTrayStatus returns complete typed result including revealedTitle');
  }

  // 6. Tauri v2 TrayIcon Bridge Adapter & Mode Persistence
  {
    resetMockTrayState();
    assert.strictEqual(getLastTrayStatus(), null);
    assert.strictEqual(loadTrayDisplayMode(), 'full');

    saveTrayDisplayMode('privacy');
    assert.strictEqual(loadTrayDisplayMode(), 'privacy');

    const captured: {
      trayId: string;
      title: string | null;
      tooltip: string | null;
    } = {
      trayId: '',
      title: null,
      tooltip: null,
    };

    const fakeTrayHandle: NativeTrayHandle = {
      async setTitle(title) {
        captured.title = title;
      },
      async setTooltip(tooltip) {
        captured.tooltip = tooltip;
      },
    };

    const metrics: SpendMetrics = {
      currentBurn: 80,
      budgetCeiling: 200,
      activeMandatesCount: 2,
      anomalyHoldsCount: 1,
    };

    const result = await updateSystemTray(metrics, {
      mode: 'compact',
      resolveTray: async (id) => {
        captured.trayId = id;
        return fakeTrayHandle;
      },
    });

    assert.strictEqual(captured.trayId, 'rico-tray');
    assert.strictEqual(result.title, '⚠️ $80');
    assert.strictEqual(captured.title, '⚠️ $80');
    assert.ok(
      typeof captured.tooltip === 'string' &&
        captured.tooltip.includes('⚠️ Held Payments: 1 pending review')
    );
    assert.strictEqual(getLastTrayStatus()?.title, '⚠️ $80');
    console.log('  ✓ updateSystemTray invokes Tauri v2 TrayIcon.setTitle & setTooltip cleanly');
  }

  console.log('\n🎉 All [Desktop] Tray Pill & Tooltip tests passed successfully!');
}

runTests().catch((err) => {
  console.error(err);
  process.exit(1);
});
