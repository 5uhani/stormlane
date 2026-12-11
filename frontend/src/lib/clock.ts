import { useSyncExternalStore } from 'react'

/**
 * The forecast scrubber position (hours after departure, fractional) changes
 * every animation frame while playing. It lives outside React state so only
 * the few components that read it re-render; the map reads it imperatively.
 */
type Listener = () => void

class Clock {
  private value = 0
  private listeners = new Set<Listener>()
  playing = false
  private raf = 0
  private last = 0
  speed = 3 // forecast hours per second
  max = 48

  get = () => this.value

  set = (v: number) => {
    const next = Math.max(0, Math.min(this.max, v))
    if (next === this.value) return
    this.value = next
    this.listeners.forEach((l) => l())
  }

  subscribe = (l: Listener) => {
    this.listeners.add(l)
    return () => this.listeners.delete(l)
  }

  play = () => {
    if (this.playing) return
    if (this.value >= this.max) this.set(0)
    this.playing = true
    this.last = performance.now()
    const tick = (now: number) => {
      if (!this.playing) return
      const dt = (now - this.last) / 1000
      this.last = now
      const next = this.value + dt * this.speed
      if (next >= this.max) {
        this.set(this.max)
        this.pause()
        return
      }
      this.set(next)
      this.raf = requestAnimationFrame(tick)
    }
    this.raf = requestAnimationFrame(tick)
    this.listeners.forEach((l) => l())
  }

  pause = () => {
    this.playing = false
    cancelAnimationFrame(this.raf)
    this.listeners.forEach((l) => l())
  }
}

export const clock = new Clock()

export function useClock() {
  return useSyncExternalStore(clock.subscribe, clock.get)
}

export function usePlaying() {
  return useSyncExternalStore(clock.subscribe, () => clock.playing)
}
