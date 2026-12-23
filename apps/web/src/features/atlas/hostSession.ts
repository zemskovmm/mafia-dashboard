export function opportunity() {
  let serial = 0;
  let pending: { id: number; key: string } | null = null;
  return {
    issue(key: string) {
      pending = { id: ++serial, key };
      return serial;
    },
    cancel() {
      pending = null;
    },
    take(id: number, key: string, allowed: boolean, perform: () => void) {
      if (pending?.id !== id) return false;
      const same = pending.key === key;
      pending = null;
      if (!same || !allowed) return false;
      perform();
      return true;
    },
  };
}
