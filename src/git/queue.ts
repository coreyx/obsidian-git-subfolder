/**
 * Serialises tasks per key so that two writes to the same repository never
 * overlap (REQ-9.0.5). Different keys run concurrently, so a slow fetch in
 * one folder does not block another folder.
 */
export class RepoQueue {
  private tails = new Map<string, Promise<unknown>>();

  /**
   * Runs `task` after every earlier task for `key` has settled.
   * A failing task rejects its own promise only; the chain continues.
   * @param key Identifies the repository, usually its absolute git directory.
   */
  enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    const run = previous.then(task, task);
    // Store a never-rejecting tail so one failure cannot poison the chain.
    const tail = run.then(
      () => undefined,
      () => undefined,
    );
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return run;
  }

  /** True while any task for `key` is queued or running. */
  isBusy(key: string): boolean {
    return this.tails.has(key);
  }
}
