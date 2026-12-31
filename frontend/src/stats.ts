/** Two-sided 95% points of Student's t distribution, for 1 to 29 degrees of freedom. */
const T95 = [
  12.706, 4.303, 3.182, 2.776, 2.571, 2.447, 2.365, 2.306, 2.262, 2.228, 2.201, 2.179, 2.16, 2.145, 2.131, 2.12, 2.11,
  2.101, 2.093, 2.086, 2.08, 2.074, 2.069, 2.064, 2.06, 2.056, 2.052, 2.048, 2.045,
]
export const MAX_TRIALS = T95.length + 1

export interface Estimate {
  mean: number
  /** Half-width of the 95% confidence range; null with a single value. */
  range: number | null
  n: number
}

/** Trials with nothing to measure are left out. */
export function estimate(values: (number | null)[]): Estimate | null {
  const known = values.filter((v) => v !== null)
  const n = known.length
  if (!n) return null
  const mean = known.reduce((a, b) => a + b, 0) / n
  if (n === 1) return { mean, range: null, n }
  const variance = known.reduce((sum, v) => sum + (v - mean) ** 2, 0) / (n - 1)
  return { mean, range: T95[n - 2] * Math.sqrt(variance / n), n }
}

/** Trial by trial, because both sides ran under the same conditions. */
export const difference = (values: (number | null)[], reference: (number | null)[]) =>
  estimate(values.map((v, i) => (v === null || reference[i] === null ? null : v - reference[i])))

export const excludesZero = (e: Estimate) => e.range !== null && Math.abs(e.mean) > e.range
