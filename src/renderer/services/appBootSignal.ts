const listeners = new Set<() => void>();
let appBootReady = false;

/** Signal that the first app screen is mounted and the launch veil can leave. */
export function signalAppBootReady(): void {
  if (appBootReady) return;
  appBootReady = true;
  for (const listener of Array.from(listeners)) {
    listener();
  }
}

/** Subscribe to boot readiness. Calls the listener immediately when already ready. */
export function onAppBootReady(listener: () => void): () => void {
  if (appBootReady) {
    listener();
    return () => {};
  }
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
