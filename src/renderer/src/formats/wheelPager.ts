/**
 * Turns wheel and trackpad scrolling into single page turns: a turn needs a deliberate amount
 * of scrolling, and the momentum tail of a trackpad swipe is ignored until it has settled.
 */
export class WheelPager {
  #delta = 0
  #lockedUntil = 0
  readonly #turn: (forward: boolean) => void

  constructor(turn: (forward: boolean) => void) {
    this.#turn = turn
  }

  handle(event: WheelEvent) {
    event.preventDefault()
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX
    const pixels = event.deltaMode === WheelEvent.DOM_DELTA_PIXEL ? delta : delta * 40
    const now = performance.now()
    if (now < this.#lockedUntil) {
      // Small deltas while locked are a trackpad's momentum tail; keep ignoring them until it settles.
      if (Math.abs(pixels) < 40) this.#lockedUntil = now + 150
      return
    }
    this.#delta += pixels
    if (Math.abs(this.#delta) < 60) return
    const forward = this.#delta > 0
    this.#delta = 0
    this.#lockedUntil = now + 300
    this.#turn(forward)
  }

  reset() {
    this.#delta = 0
  }
}
