/* oxlint-disable no-irregular-whitespace */
/* Default odometer configuration

The bit within the parenthesis will be repeated, so (,ddd) becomes 123,456,789....

If your locale uses spaces to separate digits, you could consider using a Narrow No-Break Space ( ), as it's a bit more correct.

Numbers will be rounded to the number of digits after the radix separator.

When values are set using `.update` or the `.innerHTML`-type attributes, strings are assumed to already be in the locale's format.

This is just the default, it can also be set as options.format.
*/

const DIGIT_FORMAT = "(,ddd).dd"

const FORMAT_PARSER: RegExp = /^\(?([^)]*)\)?(?:(.)(d+))?$/

// What is our target framerate?
const FRAMERATE = 30

// How long will the animation last?
const DURATION = 2000

// What is the fastest we should update values when we are counting up (not using the wheel animation).
const COUNT_FRAMERATE = 20

// Budget two frames per digit when adding extra turns
const FRAMES_PER_VALUE = 2

const MS_PER_FRAME: number = 1000 / FRAMERATE
const COUNT_MS_PER_FRAME: number = 1000 / COUNT_FRAMERATE

export { COUNT_FRAMERATE, COUNT_MS_PER_FRAME, DIGIT_FORMAT, DURATION, FORMAT_PARSER, FRAMERATE, FRAMES_PER_VALUE, MS_PER_FRAME }
