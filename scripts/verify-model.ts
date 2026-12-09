import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { trainOrGetModel } from '../src/server/forecastModel.ts';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const META_PATH = path.resolve(__dirname, '../data/uk_adsb_empirical_meta.json');

async function main() {
  console.log('=== AeroDensity UK — Full Historical ADS-B Training & 2026 Holdout Verification ===\n');

  if (fs.existsSync(META_PATH)) {
    const meta = JSON.parse(fs.readFileSync(META_PATH, 'utf8'));
    console.log('Empirical Dataset Metadata:');
    console.log(
      `  Source:       ${meta.source}\n` +
        `  Mode:         ${meta.samplingMode ?? 'empirical'}\n` +
        `  Days:         ${meta.daysHarvested} harvested (${meta.daysSkipped} skipped) [${meta.dateRangeStart} -> ${meta.dateRangeEnd}]\n` +
        `  Total Rows:   ${meta.totalRegionHourObservations.toLocaleString()} regional-hour observations\n`
    );
  }

  const weightsToSweep = [1.0, 1.8, 2.2, 2.5, 3.0];
  console.log('Peak Surge Weight Sweep (Pre-2026 Train -> Full 2026 Out-of-Time Holdout):');
  console.log(
    'Weight | Holdout R² | All RMSE | Day RMSE | Hotspot Recall (≥52) | Hotspot Prec | Severe Recall (≥76) | Clim Skill | Spearman ρ'
  );
  console.log('-'.repeat(122));

  const defaultArtifact = await trainOrGetModel({ trainingYears: 4, ridgeAlpha: 3.5, peakSurgeWeight: 2.2 }, true);

  for (const w of weightsToSweep) {
    const art =
      w === 2.2
        ? defaultArtifact
        : await trainOrGetModel({ trainingYears: 4, ridgeAlpha: 3.5, peakSurgeWeight: w }, true);
    const m = art.metrics;
    console.log(
      ` ${w.toFixed(1)}x  |   ${(m.r2 * 100).toFixed(1).padStart(5)}%   |  ${m.rmse
        .toFixed(2)
        .padStart(6)}  |  ${m.daytimeRmse.toFixed(2).padStart(6)}  |        ${m.hotspotRecallPct
        .toFixed(1)
        .padStart(5)}%        |    ${m.hotspotPrecisionPct.toFixed(1).padStart(5)}%    |       ${m.severeRecallPct
        .toFixed(1)
        .padStart(5)}%        |   +${(m.climatologySkillScore * 100).toFixed(1).padStart(4)}%   |   ${m.rankSpearman.toFixed(3)}`
    );
  }

  const m = defaultArtifact.metrics;
  console.log('\n--- Default Production Configuration Summary (Peak Surge Weight = 2.2x, Ridge α = 3.5) ---');
  console.log(`  ADS-B Mode:              ${m.adsbSource}`);
  console.log(
    `  Training Split (<2026):  ${m.trainingSamples.toLocaleString()} real regional-hour samples (${m.dateRangeStart} -> ${m.dateRangeEnd})`
  );
  console.log(
    `  Holdout Split (2026):    ${m.validationSamples.toLocaleString()} real regional-hour samples (${m.validationDateStart} -> ${m.validationDateEnd}) [${m.adsbDataset?.validationCoveragePct}% empirical]`
  );
  console.log(`  Holdout R²:              ${(m.r2 * 100).toFixed(1)}% (MAE: ${m.mae}, RMSE: ${m.rmse})`);
  console.log(`  Daytime 08–18Z Error:    MAE ${m.daytimeMae} | RMSE ${m.daytimeRmse}`);
  console.log(`  Hotspot Surge (≥52):     Recall ${m.hotspotRecallPct}% | Precision ${m.hotspotPrecisionPct}%`);
  console.log(`  Severe Surge (≥76):      Recall ${m.severeRecallPct}%`);
  console.log(`  Climatology Skill:       +${(m.climatologySkillScore * 100).toFixed(1)}% over seasonal/weekend baseline`);
  console.log(`  Corridor Rank Spearman:  ρ = ${m.rankSpearman}`);
  console.log(
    `  90% Uncertainty Band:    [${m.uncertainty.residualQ05}, +${m.uncertainty.residualQ95}] index pts (${m.uncertainty.holdoutCoveragePct}% empirical 2026 coverage)`
  );

  console.log('\n--- 2026 Monthly Holdout Curve (Actual vs. Predicted Mean Congestion) ---');
  for (const pt of m.validationCurve) {
    console.log(
      `  ${pt.monthLabel}: Actual ${pt.actualMeanCongestion.toFixed(1).padStart(5)} | Predicted ${pt.predictedMeanCongestion
        .toFixed(1)
        .padStart(5)} | Avg Cloud Base ${String(pt.avgCloudBaseFt).padStart(4)} ft`
    );
  }

  console.log('\n--- Top 6 Learned Feature Drivers ---');
  for (const fw of m.featureWeights.slice(0, 6)) {
    const sign = fw.coefficient >= 0 ? '+' : '';
    console.log(`  ${fw.label.padEnd(34)} ${sign}${fw.coefficient.toFixed(2).padStart(6)} (${fw.importancePct.toFixed(1)}%)`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
