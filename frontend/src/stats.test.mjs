import assert from 'node:assert/strict'
import test from 'node:test'
import { difference, estimate, excludesZero } from './stats.ts'

const close = (a, b) => assert.ok(Math.abs(a - b) < 0.001, `${a} is not ${b}`)

test('confidence range matches a hand-worked example', () => {
  // Mean 5, squared deviations add up to 32, so s = sqrt(32 / 7) = 2.138.
  // Range = 2.365 * 2.138 / sqrt(8) = 1.788.
  const e = estimate([2, 4, 4, 4, 5, 5, 7, 9])
  close(e.mean, 5)
  close(e.range, 1.788)
})

test('trials without a value are left out', () => {
  assert.equal(estimate([null, null]), null)
  assert.deepEqual(estimate([null, 3]), { mean: 3, range: null, n: 1 })
  assert.equal(difference([1, null, 3, 4], [1, 2, null, 3]).n, 2)
})

test('pairing finds a small steady difference that separate ranges would hide', () => {
  const a = [10, 20, 30, 40]
  const b = [11, 21.2, 30.9, 41.1]
  assert.ok(estimate(a).range > 10)
  assert.ok(excludesZero(difference(b, a)))
  assert.ok(!excludesZero(difference([11, 19, 31, 39], a)))
})
