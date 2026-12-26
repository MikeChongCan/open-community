/** The time zone picked on the "Choose time zone" screen, handed back to the form that opened it (profile settings). */
let picked: string | null = null;
const listeners = new Set<() => void>();

export const zonePick = {
  get: () => picked,
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  set(zone: string | null) {
    picked = zone;
    listeners.forEach((l) => l());
  },
};
