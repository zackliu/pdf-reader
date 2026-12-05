type Listener<T> = (value: T) => void

/** Minimal typed event emitter for document views. */
export class Emitter<Events> {
  #listeners = new Map<keyof Events, Set<Listener<never>>>()

  on<K extends keyof Events>(type: K, listener: Listener<Events[K]>): () => void {
    let set = this.#listeners.get(type)
    if (!set) this.#listeners.set(type, (set = new Set()))
    set.add(listener as Listener<never>)
    return () => set.delete(listener as Listener<never>)
  }

  protected emit<K extends keyof Events>(type: K, value: Events[K]) {
    for (const listener of this.#listeners.get(type) ?? []) (listener as Listener<Events[K]>)(value)
  }

  protected removeAllListeners() {
    this.#listeners.clear()
  }
}
