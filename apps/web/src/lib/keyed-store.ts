import { useSyncExternalStore } from "react";

/** One value per key, held outside the components, so it is still there after the dialog or page that shows it is gone. */
export function keyedStore<T>(empty: T, initial?: (key: string) => T | undefined) {
  const values = new Map<string, T>();
  const listeners = new Set<() => void>();
  const subscribe = (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  };
  const read = (key: string) => {
    if (!values.has(key)) values.set(key, initial?.(key) ?? empty);
    return values.get(key)!;
  };
  const write = (key: string, change: (value: T) => T) => {
    values.set(key, change(read(key)));
    listeners.forEach((listener) => listener());
  };
  const use = (key: string) => useSyncExternalStore(subscribe, () => read(key));
  const keys = () => [...values.keys()];
  const clear = () => {
    values.clear();
    listeners.forEach((listener) => listener());
  };
  return { read, write, use, keys, clear };
}
