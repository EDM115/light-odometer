import assert from "node:assert/strict"
import { test } from "node:test"

import { createDigitRolls } from "../src/utils/rolls.ts"

function checkForwardRoll(roll, start, end) {
  assert.equal(roll[0], start)
  assert.equal(roll.at(-1), end)
  assert.equal(new Set(roll).size, 10)
  for (let i = 1; i < roll.length; i++) {
    assert.equal(roll[i], (roll[i - 1] + 1) % 10)
  }
}

test("large values roll through neighboring digits at different speeds", () => {
  const rolls = createDigitRolls(0, 51275, 5, 96)
  const target = [5, 1, 2, 7, 5]
  for (const [i, roll] of rolls.entries()) {
    checkForwardRoll(roll, 0, target[i])
    assert.ok(roll.length <= 96)
    if (i > 0) {
      assert.ok(roll.length > rolls[i - 1].length)
    }
  }
})

test("125 to 132 leaves the hundreds in place and rolls both changing wheels", () => {
  const rolls = createDigitRolls(125, 132, 3, 30)
  assert.deepEqual(rolls[0], [1])
  checkForwardRoll(rolls[1], 2, 3)
  checkForwardRoll(rolls[2], 5, 2)
  assert.ok(rolls[2].length > rolls[1].length)
})

test("the units wheel stays fastest when several columns share a limited number of turns", () => {
  const rolls = createDigitRolls(0, 51275, 5, 31)
  const units = rolls.at(-1)
  assert.ok(rolls.slice(0, -1).every((roll) => roll.length < units.length))
})

test("a carry rolls through zero even when a lower digit ends where it started", () => {
  const rolls = createDigitRolls(990, 1000, 4, 96)
  checkForwardRoll(rolls[0], 0, 1)
  checkForwardRoll(rolls[1], 9, 0)
  checkForwardRoll(rolls[2], 9, 0)
  checkForwardRoll(rolls[3], 0, 0)
})

test("downward transitions traverse the same ribbon in reverse", () => {
  assert.deepEqual(createDigitRolls(132, 125, 3, 30), createDigitRolls(125, 132, 3, 30))
  const negative = createDigitRolls(-132, -125, 3, 30)
  checkForwardRoll(negative[2].toReversed(), 5, 2)
})

test("sign changes pass through zero and retain both endpoints", () => {
  const roll = createDigitRolls(-9, 8, 1, 10)[0]
  assert.deepEqual(roll.slice(0, 10), [9, 8, 7, 6, 5, 4, 3, 2, 1, 0])
  checkForwardRoll(roll.slice(9), 0, 8)
})

test("tiny ribbon budgets still show a full turn, even near the safe integer limit", () => {
  const rolls = createDigitRolls(0, Number.MAX_SAFE_INTEGER, 16, 2)
  checkForwardRoll(rolls[15], 0, 1)
  assert.ok(rolls.every((roll) => roll.length <= 20))
})
