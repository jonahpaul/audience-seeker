// Property-test settings shared by every property in the suite (spec §4.4, §6).
// The seed and run count come from PBT_SEED and PBT_RUNS so a failure can be replayed.

const DEFAULT_SEED = 424242;
const DEFAULT_RUNS = 100;

const readInteger = (name: string, fallback: number, min: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return fallback;
  if (!/^-?\d+$/.test(raw)) {
    throw new Error(`${name} must be an integer, got ${JSON.stringify(raw)}`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min) {
    throw new Error(`${name} must be a safe integer of at least ${min}, got ${raw}`);
  }
  return value;
};

export const pbtSeed = (): number => readInteger('PBT_SEED', DEFAULT_SEED, -0x80000000);
export const pbtRuns = (): number => readInteger('PBT_RUNS', DEFAULT_RUNS, 1);

/** fast-check parameters for `fc.assert`. On failure fast-check prints the seed and the path. */
export const pbtParams = (): { readonly seed: number; readonly numRuns: number } => ({
  seed: pbtSeed(),
  numRuns: pbtRuns(),
});
