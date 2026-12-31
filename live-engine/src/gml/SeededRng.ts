export class SeededRng {
  private state: number

  constructor(seed = 0x6d2b79f5) {
    this.state = seed >>> 0
  }

  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0
    let value = this.state
    value = Math.imul(value ^ (value >>> 15), value | 1)
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61)
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296
  }

  // Advance over discarded visual samples without changing the next GML draw.
  skip(count: number) {
    this.state = (this.state + Math.imul(count,0x6d2b79f5)) >>> 0
  }

  range(min: number, max: number): number {
    return min + this.next() * (max - min)
  }

  snapshot(): number {
    return this.state >>> 0
  }

  restore(state: number) {
    this.state = state >>> 0
  }
}
