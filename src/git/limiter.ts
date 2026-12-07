/**
 * Lets only a fixed number of tasks run at once; the rest wait in the order
 * they asked. It exists so that refreshing or fetching many folders cannot
 * start hundreds of Git processes at the same moment.
 */
export class Limiter {
  private running = 0;
  private waiting: Array<{ go: () => void }> = [];

  /** @param max How many tasks may run at once (at least 1). */
  constructor(private max: number) {}

  /** Changes the limit; waiting tasks start at once if there is now room. */
  setMax(max: number): void {
    this.max = Math.max(1, Math.floor(max) || 1);
    this.drain();
  }

  /** How many tasks are running right now. */
  get active(): number {
    return this.running;
  }

  /**
   * Waits for a free slot, runs `task`, then frees the slot.
   * @param signal When it aborts while the task is still waiting, the task never starts and this rejects.
   */
  async run<T>(task: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    await this.acquire(signal);
    try {
      return await task();
    } finally {
      this.running--;
      this.drain();
    }
  }

  private acquire(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(new Error("aborted"));
    if (this.running < this.max && this.waiting.length === 0) {
      this.running++;
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const entry = {
        go: () => {
          signal?.removeEventListener("abort", onAbort);
          this.running++;
          resolve();
        },
      };
      const onAbort = (): void => {
        this.waiting = this.waiting.filter((w) => w !== entry);
        reject(new Error("aborted"));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.waiting.push(entry);
    });
  }

  private drain(): void {
    while (this.running < this.max && this.waiting.length > 0) this.waiting.shift()!.go();
  }
}
