import type {
  FormatObject,
  LightOdometerEventName,
  LightOdometerGlobalOptions,
  LightOdometerOptions,
} from "../shared/interfaces"

import {
  DIGIT_HTML,
  FORMAT_MARK_HTML,
} from "../shared/templates"

import {
  COUNT_FRAMERATE,
  DIGIT_FORMAT,
  DURATION,
  FORMAT_PARSER,
  FRAMERATE,
  FRAMES_PER_VALUE,
} from "../shared/settings"

import {
  addClass,
  createFromHTML,
  initExistingOdometers,
  initGlobalOptionsDeferred,
  isBrowser,
  now,
  removeClass,
  round,
  safeCancelRaf,
  safeRaf,
  trigger,
  truncate,
} from "../utils/utilities"

export class LightOdometer {
  static options: LightOdometerGlobalOptions = (typeof window !== "undefined"
    ? (window.odometerOptions ?? {})
    : {})

  #isAnimating: boolean = false
  options: LightOdometerOptions
  el: HTMLElement
  value: number = 0
  inside!: HTMLElement
  observer?: MutationObserver
  watchMutations: boolean = false
  transitionEndBound: boolean = false
  destroyed: boolean = false
  format: FormatObject = {
    repeating: "", precision: 0,
  }

  /** Readonly flag indicating whether this instance is currently animating */
  get isAnimating(): Readonly<boolean> {
    return this.#isAnimating
  }

  MAX_VALUES!: number
  digits: HTMLElement[] = []
  ribbons: Record<number, HTMLElement> = {}
  #rafId?: number
  #countRafId?: number
  #msPerFrame!: number
  #countMsPerFrame!: number
  #onTransitionEnd?: (ev: TransitionEvent) => void
  #run: number = 0
  #animationDuration: number = 0
  #animationOldValue: number = 0
  #displayValue: number = 0
  #disconnectAfterAnimation: boolean = false
  #digitPool: HTMLElement[] = []
  #renderTarget?: DocumentFragment
  #wrappedProperties: Map<string, PropertyDescriptor | undefined> = new Map()
  #handlers: Map<LightOdometerEventName, Set<EventListener>> = new Map()
  #motionQuery?: MediaQueryList
  #spinAnimations: Animation[] = []
  #spinDigits: number = 0

  get isSpinning(): Readonly<boolean> {
    return this.#spinDigits > 0
  }

  #onMotionChange = (): void => {
    if (this.isSpinning) {
      this.spin(this.#spinDigits)
    } else if (this.#reducedMotion() && this.#isAnimating) {
      this.#finish(this.#run)
    }
  }

  #reducedMotion(): boolean {
    return this.options.respectReducedMotion !== false && (this.#motionQuery?.matches ?? false)
  }

  #validateOptions(options: LightOdometerOptions): void {
    const duration = options.duration ?? DURATION

    if (!Number.isFinite(duration) || duration < 0 || duration > 2147483547) {
      throw new RangeError("LightOdometer: Duration must be between 0 and 2147483547 milliseconds")
    }

    for (const rate of [ options.framerate ?? FRAMERATE, options.countFramerate ?? COUNT_FRAMERATE ]) {
      if (!Number.isFinite(rate) || rate <= 0) {
        throw new RangeError("LightOdometer: Framerates must be finite and positive")
      }
    }

    const maxValues = options.maxValues ?? 32

    if (!Number.isInteger(maxValues) || maxValues < 2 || maxValues > 256) {
      throw new RangeError("LightOdometer: maxValues must be an integer between 2 and 256")
    }
  }

  #syncTiming(): void {
    this.options.duration ??= DURATION
    this.#msPerFrame = 1000 / (this.options.framerate ?? FRAMERATE)
    this.#countMsPerFrame = 1000 / (this.options.countFramerate ?? COUNT_FRAMERATE)
    this.MAX_VALUES = Math.max(2, Math.min(this.options.maxValues ?? 32, Math.floor(this.options.duration / this.#msPerFrame / FRAMES_PER_VALUE) + 1))

    if (isBrowser() && !this.#isAnimating) {
      this.el.style.setProperty("--odometer-duration", `${this.options.duration}ms`)
    }
  }

  #cancelAnimation(): void {
    this.#run++
    safeCancelRaf(this.#rafId)
    safeCancelRaf(this.#countRafId)
    this.#rafId = undefined
    this.#countRafId = undefined
    this.#isAnimating = false

    for (const animation of this.#spinAnimations) {
      animation.cancel()
    }

    this.#spinAnimations = []
    this.#spinDigits = 0
  }

  #finish(run: number): void {
    if (this.destroyed || run !== this.#run || !this.#isAnimating) {
      return
    }

    const value = this.value
    const oldValue = this.#animationOldValue
    const disconnect = this.#disconnectAfterAnimation
    const options = this.getOptions()

    this.#disconnectAfterAnimation = false
    this.#cancelAnimation()
    this.render()

    const completedRun = this.#run

    trigger(this.el, "odometerdone", {
      id: options.id, el: this.el, instance: this, value, oldValue, options,
    })

    if (disconnect && completedRun === this.#run) {
      this.disconnect()
    }
  }

  #commitRender(): void {
    if (this.#renderTarget) {
      this.inside.replaceChildren(this.#renderTarget)
      this.#renderTarget = undefined
    }

    this.#digitPool = []
    this.options.onRender?.(this)
  }

  /**
   * Initializes a new instance of the LightOdometer class.
   * Sets up the odometer's options, formats, and DOM structure.
   * If an odometer instance already exists on the element, it returns the existing instance.
   * @param {LightOdometerOptions} options - Configuration options for the odometer.
   */
  constructor(options: LightOdometerOptions) {
    this.options = {
      ...LightOdometer.options, ...options,
    }
    this.el = options.el
    this.#validateOptions(this.options)

    // If an instance already exists on this element, reconfigure it with the new options
    if (this.el.odometer && !this.el.odometer.destroyed) {
      const inst = this.el.odometer

      inst.setOptions(options)

      return inst
    }

    this.resetFormat()
    this.value = this.cleanValue(this.options.value ?? "")
    this.#displayValue = this.value
    this.#syncTiming()
    this.el.odometer = this

    // SSR-guard: if not in browser, just no-op render
    if (isBrowser()) {
      this.#motionQuery = window.matchMedia?.("(prefers-reduced-motion: reduce)")
      this.#motionQuery?.addEventListener("change", this.#onMotionChange)
      this.renderInside()
      this.render()
    }

    try {
      const WRAPPED_PROPS = [ "innerHTML", "innerText", "textContent" ] as const

      for (const property of WRAPPED_PROPS) {
        const descriptor = Object.getOwnPropertyDescriptor(this.el, property)

        Object.defineProperty(this.el, property, {
          configurable: true,
          get: (): string => {
            if (property === "innerHTML") {
              return this.inside?.outerHTML ?? ""
            } else {
              // It's just a single HTML element, so innerText is the same as outerText.
              return this.inside?.innerText ?? this.inside?.textContent ?? ""
            }
          },
          set: (val: string) => {
            return this.update(val)
          },
        })
        this.#wrappedProperties.set(property, descriptor)
      }
    } catch (_e) {
      // Safari
      if (isBrowser()) {
        this.watchForMutations()
      }
    }

    return this
  }

  /**
   * Renders the inner container of the odometer.
   * Clears the root element (`this.el`) and appends a new child element with the class `odometer-inside`.
   * @returns {void}
   */
  renderInside(): void {
    if (!isBrowser()) {
      return
    }

    this.inside = document.createElement("div")
    this.inside.className = "odometer-inside"
    this.el.replaceChildren(this.inside)
  }

  /**
   * Observes changes to the root element's content and updates the odometer accordingly.
   * This is a fallback for environments like Safari where `.innerHTML` cannot be wrapped.
   * @returns {void}
   */
  watchForMutations(): void {
    try {
      this.observer ??= new MutationObserver((_mutations) => {
        const newVal = this.el.innerText || ""

        this.renderInside()
        this.render(this.value)
        this.update(newVal)
      })

      this.watchMutations = true
      this.startWatchingMutations()
    } catch (_e) {
      // ? nothing
      void 0
    }
  }

  /**
   * Starts observing mutations on the root element (`this.el`).
   * Listens for changes to the element's child nodes (e.g., additions or removals).
   * Requires `this.watchMutations` to be `true` and a `MutationObserver` to be initialized.
   * @returns {void}
   */
  startWatchingMutations(): void {
    if (!this.destroyed && this.watchMutations && isBrowser()) {
      this.observer?.observe(this.el, { childList: true })
    }
  }

  /**
   * Stops observing mutations on the root element (`this.el`).
   * Disconnects the `MutationObserver` if it is initialized.
   * @returns {void}
   */
  stopWatchingMutations(): void {
    this.observer?.disconnect()
  }

  /**
   * Cleans and normalizes a value to ensure it can be processed as a number.
   * Converts formatted strings into numeric values by handling radix symbols and removing unnecessary characters.
   * @param {string | number} val - The value to clean and normalize.
   * @returns {number} The cleaned and rounded numeric value.
   */
  cleanValue(val: string | number): number {
    if (typeof val === "string") {
      // We need to normalize the format so we can properly turn it into a float.
      val = val.replace(this.format.radix ?? ".", "<radix>")
      val = val.replace(/[.,\s\u00A0\u202F]/g, "")
      val = val.replace("<radix>", ".")
      val = parseFloat(val) || 0
    }

    const scaled = Math.round(val * Math.pow(10, this.format.precision))

    if (!Number.isFinite(val) || !Number.isSafeInteger(scaled)) {
      throw new RangeError("LightOdometer: Value must be finite and safely representable at the configured precision")
    }

    return round(val, this.format.precision)
  }

  /**
   * Binds transition end events to the root element (`this.el`).
   * Ensures that the odometer re-renders only once per transition, even if multiple transition end events are triggered. After rendering, it dispatches the `odometerdone` custom event.
   * @returns {void}
   */
  bindTransitionEnd(): void {
    if (this.transitionEndBound || this.destroyed) {
      return
    }

    this.transitionEndBound = true
    this.#onTransitionEnd = (event) => {
      if (this.#rafId != null || this.isSpinning || event.propertyName !== "transform" || !(event.target instanceof HTMLElement) || !Object.values(this.ribbons)
        .includes(event.target)) {
        return
      }

      const running = Object.values(this.ribbons)
        .some((ribbon) => ribbon.getAnimations()
          .some((animation) => animation.playState === "running" || animation.pending))

      if (!running) {
        this.#finish(this.#run)
      }
    }

    this.el.addEventListener("transitionend", this.#onTransitionEnd)
    this.el.addEventListener("transitioncancel", this.#onTransitionEnd)
  }

  /**
   * Resets and parses the odometer's format configuration.
   * Extracts the repeating pattern, radix symbol, and precision from the format string.
   * Throws an error if the format string is invalid or unparsable.
   * @returns {void}
   */
  resetFormat(): void {
    let format = this.options.format ?? DIGIT_FORMAT

    format = format || "d"

    const parsed = FORMAT_PARSER.exec(format)

    if (!parsed) {
      throw new Error("LightOdometer: Unparsable digit format")
    }

    const repeating = parsed[1] ?? ""
    const radix = parsed[2]
    const fractional = parsed[3] ?? ""

    const precision = fractional.length

    if (!repeating.includes("d") || precision > 15) {
      throw new RangeError("LightOdometer: Format must contain digits and at most 15 decimal places")
    }

    this.format = {
      repeating, radix, precision,
    }
  }

  /**
   * Renders the odometer with the specified value.
   * Updates the DOM structure, applies the appropriate classes, and formats the digits for display.
   * @param {number} [value] - The value to render. Defaults to the current value (`this.value`).
   * @returns {void}
   */
  render(value?: number): void {
    if (!isBrowser() || this.destroyed) {
      return
    }

    value = this.cleanValue(value ?? this.value)
    this.#displayValue = value
    this.stopWatchingMutations()
    this.resetDigits()
    removeClass(this.el, "odometer-animating-up odometer-animating-down odometer-animating")
    this.el.classList.add("odometer", "odometer-auto-theme")

    if (!this.#isAnimating) {
      this.#syncTiming()
    }

    this.formatDigits(value)
    this.#commitRender()
    this.startWatchingMutations()
  }

  /**
   * Formats the given value into individual digits and renders them.
   * If a custom format function is provided, it uses that to format the value.
   * Otherwise, it preserves the precision and formats the value based on the odometer's configuration.
   * @param {number} value - The value to format and render as digits.
   * @returns {void}
   */
  formatDigits(value: number): void {
    this.digits = []

    if (this.options.formatFunction) {
      const valueString = this.options.formatFunction(value)

      for (const valueDigit of valueString.split("")
        .toReversed()) {
        if ((/\d/).test(valueDigit)) {
          const digit = this.renderDigit()

          const valEl = digit.querySelector<HTMLElement>(".odometer-value")!

          valEl.textContent = valueDigit
          // In static (non-animated) render, mark as both first and last for CSS hooks
          addClass(valEl, "odometer-first-value odometer-last-value")
          this.digits.push(digit)
          this.insertDigit(digit)
        } else {
          this.addSpacer(valueDigit)
        }
      }
    } else {
      const valueString = this.preservePrecision(value)
      let wholePart = !this.format.precision

      for (const digit of valueString.split("")
        .toReversed()) {
        if (digit === ".") {
          wholePart = true
        }

        this.addDigit(digit, wholePart)
      }
    }
  }

  /**
   * Ensures the value maintains the specified precision by adding trailing zeros if necessary.
   * This is used to keep the decimal places consistent at the end of the animation.
   * @param {number} value - The numeric value to format with preserved precision.
   * @returns {string} The value as a string with the required precision.
   */
  preservePrecision(value: number): string {
    return value.toFixed(this.format.precision)
  }

  /**
   * Updates the odometer to display a new value.
   * Cleans and normalizes the input value, determines the difference from the current value, and triggers the appropriate animations and DOM updates.
   * @param {string | number} newValue - The new value to update the odometer to.
   * @returns {number} The updated value of the odometer.
   */
  update(newValue: string | number): number {
    if (this.destroyed) {
      return this.value
    }

    newValue = this.cleanValue(newValue)

    if (newValue === this.value && !this.isSpinning) {
      return this.value
    }

    const oldValue = this.#isAnimating && this.options.animation === "count"
      ? this.#displayValue
      : this.value

    this.#cancelAnimation()
    this.value = newValue

    if (!isBrowser()) {
      return this.value
    }

    this.#animationOldValue = oldValue
    this.#animationDuration = this.options.duration ?? DURATION
    this.#isAnimating = true
    const run = this.#run

    trigger(this.el, "odometerstart", {
      id: this.options.id, el: this.el, instance: this, value: newValue, oldValue, options: this.getOptions(),
    })

    if (run !== this.#run || this.destroyed) {
      return this.value
    }

    if (this.#animationDuration === 0 || this.#reducedMotion()) {
      this.#finish(run)

      return this.value
    }

    removeClass(this.el, "odometer-animating-up odometer-animating-down odometer-animating")
    this.el.style.setProperty("--odometer-duration", `${this.#animationDuration}ms`)
    addClass(this.el, newValue > oldValue
      ? "odometer-animating-up"
      : "odometer-animating-down")
    this.stopWatchingMutations()
    this.animate(newValue, oldValue)
    this.startWatchingMutations()

    if (this.options.animation !== "count") {
      this.#rafId = safeRaf(() => {
        this.#rafId = undefined

        if (run !== this.#run || this.destroyed) {
          return
        }

        // Establish the initial transform once, then start every ribbon together.
        void this.el.offsetHeight
        addClass(this.el, "odometer-animating")
        const animations = Object.values(this.ribbons)
          .flatMap((ribbon) => ribbon.getAnimations?.() ?? [])
          .filter((animation) => animation instanceof CSSTransition && animation.transitionProperty === "transform")

        if (animations.length) {
          void Promise.allSettled(animations.map((animation) => animation.finished))
            .then(() => this.#finish(run))
        } else {
          // Hidden elements or styles without transitions complete immediately.
          this.#finish(run)
        }
      })
    }

    return this.value
  }

  /**
   * Creates and returns a new digit element for the odometer.
   * The digit element is generated from the predefined `DIGIT_HTML` template.
   * @returns {HTMLElement} The newly created digit element.
   */
  renderDigit(): HTMLElement {
    const digit = this.#digitPool[this.digits.length] ?? createFromHTML(DIGIT_HTML)
    const ribbon = digit.querySelector<HTMLElement>(".odometer-ribbon-inner")!
    const value = ribbon.firstElementChild ?? document.createElement("div")

    value.className = "odometer-value"
    value.textContent = ""
    ribbon.replaceChildren(value)

    return digit
  }

  /**
   * Inserts a digit element into the odometer's inner container.
   * If a reference element (`before`) is provided, the digit is inserted before it.
   * Otherwise, the digit is appended to the container or inserted at the beginning if other children exist.
   * @param {HTMLElement} digit - The digit element to insert.
   * @param {HTMLElement | null} [before] - The reference element to insert the digit before. Defaults to `null`.
   * @returns {HTMLElement} The inserted digit element.
   */
  insertDigit(digit: HTMLElement, before?: HTMLElement | null): HTMLElement {
    const target = this.#renderTarget ?? this.inside

    return target.insertBefore(digit, before ?? target.firstChild)
  }

  /**
   * Creates and inserts a spacer element into the odometer's inner container.
   * A spacer is a non-digit element (e.g., a comma or decimal point) used for formatting.
   * @param {string} chr - The character to display in the spacer.
   * @param {HTMLElement | null} [before] - The reference element to insert the spacer before. Defaults to `null`.
   * @param {string} [extraClasses] - Additional CSS classes to apply to the spacer element.
   * @returns {HTMLElement} The inserted spacer element.
   */
  addSpacer(
    chr: string,
    before?: HTMLElement | null,
    extraClasses?: string,
  ): HTMLElement {
    const spacer = createFromHTML(FORMAT_MARK_HTML)

    spacer.textContent = chr

    if (extraClasses) {
      addClass(spacer, extraClasses)
    }

    return this.insertDigit(spacer, before)
  }

  /**
   * Adds a digit or spacer element to the odometer's inner container.
   * Handles special cases for negation (`-`) and radix (`.`) characters, and ensures the format's repeating pattern is respected.
   * @param {string} value - The digit or character to add.
   * @param {boolean} [repeating=true] - Whether to use the repeating format pattern. Defaults to `true`.
   * @returns {HTMLElement} The inserted digit or spacer element.
   * @throws {Error} If the format string is invalid or lacks digits.
   */
  addDigit(value: string, repeating?: boolean): HTMLElement {
    repeating ??= true

    if (value === "-") {
      return this.addSpacer(value, null, "odometer-negation-mark")
    }

    if (value === ".") {
      return this.addSpacer(
        this.format.radix ?? ".",
        null,
        "odometer-radix-mark",
      )
    }

    if (repeating) {
      let resetted = false

      while (true) {
        if (!this.format.repeating.length) {
          if (resetted) {
            throw new Error("Bad odometer format without digits")
          }

          this.resetFormat()
          resetted = true
        }

        const chr = this.format.repeating[this.format.repeating.length - 1]

        if (chr == null) {
          continue
        }

        this.format.repeating = this.format.repeating.substring(
          0,
          this.format.repeating.length - 1,
        )

        if (chr === "d") {
          break
        }

        this.addSpacer(chr)
      }
    }

    const digit = this.renderDigit()

    const valEl = digit.querySelector<HTMLElement>(".odometer-value")!

    valEl.textContent = value
  // In static (non-animated) state, ensure value element has both markers
    addClass(valEl, "odometer-first-value odometer-last-value")
    this.digits.push(digit)

    return this.insertDigit(digit)
  }

  /**
   * Animates the odometer to transition to a new value.
   * Chooses the appropriate animation method (`count` or `slide`) based on the configuration and browser support.
   * @param {number} newValue - The new value to animate the odometer to.
   * @returns {void}
   */
  animate(newValue: number, oldValue: number = this.value): void {
    if (this.options.animation === "count") {
      this.animateCount(newValue, oldValue)
    } else {
      this.animateSlide(newValue, oldValue)
    }
  }

  /**
   * Animates the odometer by incrementing or decrementing the value over time.
   * Uses a "counting" animation to transition smoothly to the new value.
   * @param {number} newValue - The new value to animate the odometer to.
   * @returns {void}
   */
  animateCount(newValue: number, oldValue: number = this.value): void {
    if (!isBrowser() || this.destroyed) {
      return
    }

    const run = this.#run
    const duration = this.#animationDuration
    const interval = this.#countMsPerFrame
    const start = now()
    let last = start
    let displayed = this.#displayValue

    const tick = (timestamp: number) => {
      if (run !== this.#run || this.destroyed) {
        return
      }

      const elapsed = timestamp - start

      if (elapsed >= duration) {
        this.#finish(run)

        return
      }

      if (timestamp - last >= interval) {
        last = timestamp
        const value = round(oldValue + ((newValue - oldValue) * elapsed / duration), this.format.precision)

        if (value !== displayed) {
          displayed = value
          this.render(value)
        }
      }

      this.#countRafId = safeRaf(tick)
    }

    this.#countRafId = safeRaf(tick)
  }

  /**
   * Calculates the number of digits in the largest absolute value from the provided numbers.
   * @param {...number} values - A list of numbers to evaluate.
   * @returns {number} The number of digits in the largest absolute value.
   */
  getDigitCount(...values: number[]): number {
    for (let i = 0; i < values.length; i++) {
      const value = values[i] ?? 0

      values[i] = Math.abs(value)
    }

    const max = Math.max(...values)

    return Math.max(1, Math.trunc(max)
      .toString().length)
  }

  /**
   * Calculates the maximum number of fractional digits (decimal places) among the provided numbers.
   * Assumes the values have already been rounded to the specified precision.
   * @param {...number} values - A list of numbers to evaluate.
   * @returns {number} The maximum number of fractional digits.
   */
  getFractionalDigitCount(...values: number[]): number {
    // This assumes the value has already been rounded to @format.precision places
    const parser = /^-?\d*\.(\d*?)0*$/

    for (let i = 0; i < values.length; i++) {
      const value = values[i] ?? 0
      const valueStr = value.toString()
      const parts = parser.exec(valueStr)
      const fractionalPart = parts?.[1] ?? ""

      values[i] = parts
        ? fractionalPart.length
        : 0
    }

    return Math.max(...values)
  }

  /**
   * Resets the odometer's digits and ribbons.
   * Clears the inner container, resets the format configuration, and prepares the odometer for re-rendering.
   * @returns {void}
   */
  resetDigits(): void {
    this.#digitPool = this.digits.slice()
    this.digits = []
    this.ribbons = {}
    this.#renderTarget = document.createDocumentFragment()
    this.resetFormat()
  }

  /**
   * Creates an array of numbers between two values
   * @param start The starting value of the range
   * @param end The ending value of the range
   * @param inclusive Whether to include the end value in the range
   * @returns An array containing the range of numbers
   */
  createRange(start: number, end: number, inclusive: boolean): number[] {
    const isAscending = start < end
    const length = Math.abs(end - start) + (inclusive
      ? 1
      : 0)

    return Array.from({ length }, (_, i) => (isAscending
      ? start + i
      : start - i))
  }

  /**
   * Animates the odometer to transition to a new value using a sliding animation.
   * Breaks the value into individual digits, calculates the frames for each digit's animation, and updates the DOM to reflect the sliding effect.
   * @param {number} newValue - The new value to animate the odometer to.
   * @returns {void}
   */
  animateSlide(newValue: number, oldValue: number = this.value): void {
    if (!isBrowser() || this.destroyed) {
      return
    }

    const fractionalCount = this.format.precision
    const scale = Math.pow(10, fractionalCount)
    const scaledNew = Math.round(newValue * scale)
    const scaledOld = Math.round(oldValue * scale)
    const digitCount = Math.max(fractionalCount + 1, this.getDigitCount(scaledOld, scaledNew))
    const digits: number[][] = []

    this.bindTransitionEnd()

    for (let i = 0; i < digitCount; i++) {
      const power = Math.pow(10, digitCount - i - 1)
      const start = truncate(scaledOld / power)
      const end = truncate(scaledNew / power)
      const distance = end - start
      // Later columns may move faster, but never exceed the configured cap.
      const limit = Math.max(2, Math.floor(this.MAX_VALUES * (0.5 + ((i + 1) / digitCount / 2))))
      const count = Math.min(Math.abs(distance) + 1, limit)
      const frames = Array.from({ length: count }, (_, index) => {
        const value = index === count - 1
          ? end
          : Math.round(start + (distance * index / (count - 1)))

        return Math.abs(value % 10)
      })

      digits.push(frames)
    }

    this.resetDigits()

    for (let i = digits.length - 1; i >= 0; i--) {
      const frames = digits[i]!
      const digit = this.addDigit(" ", digits.length - i - 1 >= fractionalCount)
      const ribbon = digit.querySelector<HTMLElement>(".odometer-ribbon-inner")!
      const values = document.createDocumentFragment()
      const sequence = newValue < oldValue
        ? frames.toReversed()
        : frames

      for (let j = 0; j < sequence.length; j++) {
        const value = document.createElement("div")

        value.className = "odometer-value"
        value.textContent = String(sequence[j])

        if (j === 0) {
          value.classList.add("odometer-first-value")
        }

        if (j === sequence.length - 1) {
          value.classList.add("odometer-last-value")
        }

        values.appendChild(value)
      }

      ribbon.replaceChildren(values)
      this.ribbons[digits.length - i - 1] = ribbon
    }

    if (newValue < 0) {
      this.addDigit("-")
    }

    if (fractionalCount) {
      this.addSpacer(this.format.radix ?? ".", this.digits[fractionalCount - 1], "odometer-radix-mark")
    }

    this.#commitRender()
  }

  /** Roll a bounded number of digits until update() or disconnect() is called. */
  spin(digitCount: number): void {
    if (this.destroyed) {
      return
    }

    if (!Number.isInteger(digitCount) || digitCount < 1 || digitCount > 32) {
      throw new RangeError("LightOdometer: spin() requires between 1 and 32 digits")
    }

    this.#cancelAnimation()
    this.#disconnectAfterAnimation = false
    this.#spinDigits = digitCount

    if (!isBrowser()) {
      return
    }

    this.stopWatchingMutations()
    this.resetDigits()
    removeClass(this.el, "odometer-animating-up odometer-animating-down odometer-animating")

    for (let i = 0; i < digitCount; i++) {
      const digit = this.addDigit("0")
      const ribbon = digit.querySelector<HTMLElement>(".odometer-ribbon-inner")!

      this.ribbons[i] = ribbon

      if (!this.#reducedMotion() && (this.options.duration ?? DURATION) > 0) {
        const values = document.createDocumentFragment()

        for (let j = 0; j <= 10; j++) {
          const value = document.createElement("div")

          value.className = "odometer-value"
          value.textContent = String(j % 10)

          if (j === 0) {
            value.classList.add("odometer-first-value")
          } else if (j === 10) {
            value.classList.add("odometer-last-value")
          }

          values.appendChild(value)
        }

        ribbon.replaceChildren(values)
      }
    }

    this.#commitRender()
    this.startWatchingMutations()

    this.#isAnimating = !this.#reducedMotion() && this.options.duration !== 0
    const run = this.#run

    trigger(this.el, "odometerstart", {
      id: this.options.id, el: this.el, instance: this, value: this.value, options: this.getOptions(),
    })

    if (run !== this.#run || this.destroyed || !this.#isAnimating) {
      return
    }

    for (const [ index, ribbon ] of Object.entries(this.ribbons)) {
      const duration = (this.options.duration ?? DURATION) / (1 + (Number(index) * 0.1))

      this.#spinAnimations.push(ribbon.animate([
        { transform: "translateY(0)" },
        { transform: "translateY(-100%)" },
      ], {
        duration, iterations: Infinity, easing: "linear",
      }))
    }
  }

  /**
   * Initializes all odometer elements on the page.
   * Selects elements matching the configured selector or the default `.odometer` class, and creates a `LightOdometer` instance for each element.
   * @returns {LightOdometer[]} An array of initialized `LightOdometer` instances.
   */
  static init(): LightOdometer[] {
    if (!isBrowser()) {
      return []
    }

    const elements = document.querySelectorAll<HTMLElement>(LightOdometer.options.selector || ".odometer")

    return Array.from(
      elements,
      (el) => (el.odometer = new LightOdometer({
        el,
        value: el.innerText ?? el.textContent,
      })),
    )
  }

  /**
   * Mutate this instance's options on-the-fly.
   * Recomputes timing fields and applies changes immediately.
   * If a new value is provided, it triggers update() with the new configuration.
   */
  setOptions(newOptions: Partial<LightOdometerOptions>): void {
    if (this.destroyed || !newOptions || typeof newOptions !== "object") {
      return
    }

    const {
      el: _el, ...changes
    } = newOptions
    const previousOptions = this.options
    const previousFormat = this.format
    const options = {
      ...this.options, ...changes,
    }
    const hasValueChange = Object.prototype.hasOwnProperty.call(changes, "value")
    const hadFormatChange = Object.prototype.hasOwnProperty.call(changes, "format")
      || Object.prototype.hasOwnProperty.call(changes, "formatFunction")
    let currentValue: number
    let requestedValue: number

    this.#validateOptions(options)
    this.options = options

    try {
      this.resetFormat()
      currentValue = this.cleanValue(this.value)
      requestedValue = hasValueChange
        ? this.cleanValue(options.value ?? 0)
        : currentValue
    } catch (error) {
      this.options = previousOptions
      this.format = previousFormat

      throw error
    }

    this.value = currentValue
    this.#syncTiming()

    if (hasValueChange && (requestedValue !== currentValue || this.isSpinning)) {
      if (hadFormatChange && (this.#isAnimating || this.isSpinning)) {
        // An intermediate count may not fit the newly requested precision.
        this.#cancelAnimation()
        this.render()
      }

      this.update(requestedValue)
    } else if (this.isSpinning) {
      this.spin(this.#spinDigits)
    } else if (this.#isAnimating && (hadFormatChange || this.#reducedMotion())) {
      this.#finish(this.#run)
    } else if (hadFormatChange || Object.prototype.hasOwnProperty.call(changes, "onRender")) {
      this.render()
    }
  }

  /**
   * Update global default options at runtime. Does not retroactively affect existing instances.
   */
  static setGlobalOptions(newOptions: Partial<LightOdometerGlobalOptions>): void {
    LightOdometer.options = {
      ...LightOdometer.options,
      ...newOptions,
    }
  }

  /** Subscribe to odometer events ("odometerstart" | "odometerdone") for this instance */
  on(event: LightOdometerEventName, handler: EventListener): void {
    if (this.destroyed) {
      return
    }

    const handlers = this.#handlers.get(event) ?? new Set<EventListener>()

    handlers.add(handler)
    this.#handlers.set(event, handlers)
    this.el.addEventListener(event, handler)
  }

  /** Unsubscribe from odometer events for this instance */
  off(event: LightOdometerEventName, handler: EventListener): void {
    this.#handlers.get(event)
      ?.delete(handler)
    this.el.removeEventListener(event, handler)
  }

  /**
   * Get a shallow copy snapshot of this instance's current options.
   * Mutating the returned object will not affect the instance.
   */
  getOptions(): Readonly<LightOdometerOptions> {
    return { ...this.options }
  }

  /**
   * Get a shallow copy snapshot of global default options.
   */
  static getGlobalOptions(): Readonly<LightOdometerGlobalOptions> {
    return { ...LightOdometer.options }
  }

  /**
   * Animate to a value exactly once and then disconnect listeners/observers.
   * Useful for static numbers that only animate on first reveal.
   */
  animateOnceAndDisconnect(toValue?: number | string): void {
    if (this.destroyed) {
      return
    }

    if (toValue != null) {
      this.cleanValue(toValue)
    }

    this.#disconnectAfterAnimation = true

    if (toValue != null) {
      this.update(toValue)
    }

    if (!this.#isAnimating && this.#disconnectAfterAnimation) {
      this.#disconnectAfterAnimation = false
      this.disconnect()
    }
  }

  /**
   * Disconnect all observers and cancel animation frames. Remove transition listener flag.
   */
  disconnect(): void {
    if (this.destroyed) {
      return
    }

    const interrupted = this.#isAnimating || this.isSpinning

    this.#cancelAnimation()
    this.#disconnectAfterAnimation = false
    this.stopWatchingMutations()
    this.watchMutations = false
    this.#motionQuery?.removeEventListener("change", this.#onMotionChange)

    if (this.#onTransitionEnd) {
      this.el.removeEventListener("transitionend", this.#onTransitionEnd)
      this.el.removeEventListener("transitioncancel", this.#onTransitionEnd)
      this.#onTransitionEnd = undefined
    }

    this.transitionEndBound = false

    // Leave the current target as ordinary static markup, including after interruption.
    if (isBrowser() && interrupted) {
      this.render()
    }

    this.destroyed = true

    for (const [ property, descriptor ] of this.#wrappedProperties) {
      if (descriptor) {
        Object.defineProperty(this.el, property, descriptor)
      } else {
        Reflect.deleteProperty(this.el, property)
      }
    }

    this.#wrappedProperties.clear()

    for (const [ event, handlers ] of this.#handlers) {
      for (const handler of handlers) {
        this.el.removeEventListener(event, handler)
      }
    }

    this.#handlers.clear()

    if (this.el.odometer === this) {
      delete this.el.odometer
    }
  }

  /**
   * Returns the current odometer object along with the global options.
   * @returns {string} A JSON-parseable string representation of the current odometer state.
   */
  toString(): string {
    const {
      el, ...options
    } = { ...this.getOptions() }
    const snapshot = {
      id: this.options.id,
      value: this.value,
      options,
      globalOptions: LightOdometer.getGlobalOptions(),
      watchMutations: this.watchMutations,
      transitionEndBound: this.transitionEndBound,
      destroyed: this.destroyed,
      format: this.format,
      isAnimating: this.isAnimating,
      isSpinning: this.isSpinning,
    }

    return JSON.stringify(snapshot)
  }
}

// Initialize LightOdometer global options with a deferred execution
initGlobalOptionsDeferred(LightOdometer)

// Initialize all existing LightOdometer instances on the page when the DOM is fully loaded
initExistingOdometers(LightOdometer)

export default LightOdometer
