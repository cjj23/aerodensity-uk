// Trains the default AeroDensity forecast model once and saves its weights to
// data/pretrained_model.json. The app (server and standalone/Pages builds) loads
// this file at start-up instead of training in the visitor's browser.
//
//   npm run train:model                    # needs network for the Open-Meteo weather archive
//   npm run train:model -- --allow-fallback  # save even if only the calibrated weather baseline was available
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PRETRAINED_MODEL_FILE, toPretrainedModelFile, trainOrGetModel } from '../src/server/forecastModel.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outPath = path.resolve(root, PRETRAINED_MODEL_FILE);
const allowFallback = process.argv.includes('--allow-fallback');

// Shorter numbers keep the file small; 6 significant digits is far below the model's error.
function compact(value: unknown): unknown {
  if (typeof value === 'number') return Number.isInteger(value) ? value : Number(value.toPrecision(6));
  if (Array.isArray(value)) return value.map(compact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, compact(v)]));
  }
  return value;
}

async function main() {
  const t0 = Date.now();
  const artifact = await trainOrGetModel(undefined, true);
  const m = artifact.metrics;
  console.log(
    `Trained ${m.activeModelType} model in ${Date.now() - t0} ms: ${m.trainingSamples} training / ${m.validationSamples} holdout samples, ` +
      `holdout R² ${(m.r2 * 100).toFixed(1)}%, weather ${m.weatherSource}, ADS-B ${m.adsbSource}`
  );

  if (m.weatherSource !== 'open-meteo-live' && !allowFallback) {
    const keep = fs.existsSync(outPath) ? `Keeping the existing ${PRETRAINED_MODEL_FILE}.` : 'No model file written.';
    console.warn(`Open-Meteo weather archive was unreachable, so this model used the calibrated baseline. ${keep}`);
    console.warn('Re-run with --allow-fallback to save it anyway.');
    return;
  }

  const packed = toPretrainedModelFile(artifact);
  const file = compact(packed) as typeof packed;
  // Split thresholds decide which branch a forecast takes, so keep them at full precision.
  file.artifact.gbdt.trees = packed.artifact.gbdt.trees.map((tree) =>
    tree.map((n) => (n.length === 1 ? [Number(n[0].toPrecision(6))] : n))
  ) as typeof packed.artifact.gbdt.trees;
  const text = JSON.stringify(file);
  fs.writeFileSync(outPath, text + '\n', 'utf8');
  console.log(`Wrote ${PRETRAINED_MODEL_FILE} (${(text.length / 1024).toFixed(0)} KB).`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
