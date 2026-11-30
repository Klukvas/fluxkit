/**
 * TEST ONLY. A one-shot pause point: the code under test calls `wait` (which resolves `ready`) and stays there until the
 * test calls `release`, so a scenario can interleave other work at an exact step.
 */
export interface Barrier {
  readonly ready: Promise<void>;
  readonly release: () => void;
  readonly wait: () => Promise<void>;
}

export function barrier(): Barrier {
  let release: () => void = () => {
    throw new Error("barrier not initialized");
  };
  let entered: () => void = () => {
    throw new Error("barrier not initialized");
  };
  const waiting = new Promise<void>((resolve) => {
    release = resolve;
  });
  const ready = new Promise<void>((resolve) => {
    entered = resolve;
  });
  return {
    ready,
    release,
    wait: async () => {
      entered();
      await waiting;
    },
  };
}
