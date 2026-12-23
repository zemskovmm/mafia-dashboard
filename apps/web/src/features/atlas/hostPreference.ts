type PrefStore = Pick<Storage, "getItem" | "setItem">;
const key = (owner: string) => `mafia-dashboard.atlas.whole-game.v1:${owner}`;
export function readWholeGame(
  owner: string | null,
  store: () => PrefStore = () => window.localStorage,
) {
  if (!owner) return false;
  try {
    return store().getItem(key(owner)) === "1";
  } catch {
    return false;
  }
}
export function writeWholeGame(
  owner: string | null,
  value: boolean,
  store: () => PrefStore = () => window.localStorage,
) {
  if (!owner) return false;
  try {
    const db = store();
    db.setItem(key(owner), value ? "1" : "0");
    return db.getItem(key(owner)) === (value ? "1" : "0");
  } catch {
    return false;
  }
}
