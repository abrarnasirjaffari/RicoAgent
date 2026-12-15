import type {
  CalibrationBin,
  EvalDomain,
  EvalSampleOutcome,
  ProviderParityPair,
} from "./types";

function round4(value: number): number {
  return Math.round(value * 10000) / 10000;
}

export function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  const idx = Math.max(0, Math.min(sorted.length - 1, rank));
  return round4(sorted[idx] ?? 0);
}

/**
 * Computes Expected Calibration Error (ECE) across `numBins` equal-width confidence bins
 * and Brier score across all evaluated samples.
 */
export function computeCalibrationMetrics(
  outcomes: EvalSampleOutcome[],
  numBins = 5
): {
  ece: number;
  brierScore: number;
  bins: CalibrationBin[];
} {
  if (outcomes.length === 0) {
    return { ece: 0, brierScore: 0, bins: [] };
  }

  let brierSum = 0;
  const binBuckets: Array<EvalSampleOutcome[]> = Array.from(
    { length: numBins },
    () => []
  );

  for (const o of outcomes) {
    const target = o.correct ? 1 : 0;
    const conf = Math.max(0, Math.min(1, o.confidence));
    brierSum += (conf - target) ** 2;

    const rawIdx = Math.floor(conf * numBins);
    const binIdx = Math.min(numBins - 1, Math.max(0, rawIdx));
    binBuckets[binIdx]?.push(o);
  }

  let ece = 0;
  const bins: CalibrationBin[] = [];
  const step = 1 / numBins;

  for (let i = 0; i < numBins; i++) {
    const bucket = binBuckets[i] ?? [];
    const low = (i * step).toFixed(1);
    const high = ((i + 1) * step).toFixed(1);
    if (bucket.length === 0) {
      bins.push({
        binLabel: `[${low}, ${high}]`,
        count: 0,
        avgConfidence: 0,
        empiricalAccuracy: 0,
        absGap: 0,
      });
      continue;
    }

    const avgConf =
      bucket.reduce((acc, item) => acc + item.confidence, 0) / bucket.length;
    const accRate =
      bucket.filter((item) => item.correct).length / bucket.length;
    const absGap = Math.abs(accRate - avgConf);
    ece += (bucket.length / outcomes.length) * absGap;

    bins.push({
      binLabel: `[${low}, ${high}]`,
      count: bucket.length,
      avgConfidence: round4(avgConf),
      empiricalAccuracy: round4(accRate),
      absGap: round4(absGap),
    });
  }

  return {
    ece: round4(ece),
    brierScore: round4(brierSum / outcomes.length),
    bins,
  };
}

export function computePerDomainAccuracy(
  outcomes: EvalSampleOutcome[],
  domains: EvalDomain[]
): Record<EvalDomain, number> {
  const result = {} as Record<EvalDomain, number>;
  for (const domain of domains) {
    const items = outcomes.filter((o) => o.domain === domain);
    result[domain] =
      items.length === 0
        ? 0
        : round4(items.filter((i) => i.correct).length / items.length);
  }
  return result;
}

export function computeParityMatrix(
  providerOutcomes: Array<{ label: string; outcomes: EvalSampleOutcome[] }>
): ProviderParityPair[] {
  const pairs: ProviderParityPair[] = [];

  for (let i = 0; i < providerOutcomes.length; i++) {
    for (let j = i + 1; j < providerOutcomes.length; j++) {
      const a = providerOutcomes[i];
      const b = providerOutcomes[j];
      if (!a || !b) continue;

      const mapB = new Map<string, boolean | string>();
      for (const item of b.outcomes) {
        mapB.set(item.fixtureId, item.predicted);
      }

      let shared = 0;
      let agreed = 0;
      for (const itemA of a.outcomes) {
        if (!mapB.has(itemA.fixtureId)) continue;
        shared++;
        if (mapB.get(itemA.fixtureId) === itemA.predicted) {
          agreed++;
        }
      }

      pairs.push({
        providerA: a.label,
        providerB: b.label,
        sharedFixtures: shared,
        agreementRate: shared === 0 ? 0 : round4(agreed / shared),
      });
    }
  }

  return pairs;
}
