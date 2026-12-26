/** Build ribbons from the lower value to the higher one, CSS reverses the travel when counting down */
export function createDigitRolls(oldValue: number, newValue: number, digitCount: number, maxValues: number): number[][] {
  const lower = Math.min(oldValue, newValue)
  const upper = Math.max(oldValue, newValue)
  // Reserve the starting row and up to nine more rows to land on the target
  const maxTurns = Math.max(1, Math.floor((maxValues - 10) / 10))
  const rolls: number[][] = []
  let leading = 0

  for (let i = 0; i < digitCount; i++) {
    const power = 10 ** (digitCount - i - 1)
    const start = Math.trunc(lower / power)
    const end = Math.trunc(upper / power)

    // Compare the entire prefix so a carry can spin a wheel back to the same digit
    if (start === end) {
      rolls.push([Math.abs(start % 10)])
      leading++
      continue
    }

    // Faster wheels make more complete turns in the same time
    const position = (i - leading) / Math.max(1, digitCount - leading - 1)
    const turns = 1 + Math.floor((maxTurns - 1) * position)
    const backwards = end <= 0
    const first = (backwards ? -end : start) % 10
    const last = (backwards ? -start : end) % 10
    const steps = turns * 10 + (last - first) + (last < first ? 10 : 0)

    // A negative starting digit rolls down to zero before counting up
    const roll = Array.from({ length: steps + 1 }, (_, step) => Math.abs((first + (backwards ? steps - step : step)) % 10))

    rolls.push(roll)
  }

  return rolls
}
