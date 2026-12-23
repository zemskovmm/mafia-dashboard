import { expect, it } from "vitest";
import { readWholeGame, writeWholeGame } from "./hostPreference.js";
it("remembers only the manager's choice, never active authority", () => {
  const values = new Map<string, string>();
  const store = {
    getItem: (k: string) => values.get(k) ?? null,
    setItem: (k: string, v: string) => {
      values.set(k, v);
    },
  };
  expect(readWholeGame("c1:m1", () => store)).toBe(false);
  expect(writeWholeGame("c1:m1", true, () => store)).toBe(true);
  expect(readWholeGame("c1:m1", () => store)).toBe(true);
  for (const owner of ["c1:m2", "c2:m1", null])
    expect(readWholeGame(owner, () => store)).toBe(false);
  expect([...values.values()]).toEqual(["1"]);
  expect(
    readWholeGame("c1:m1", () => {
      throw Error("blocked");
    }),
  ).toBe(false);
  expect(writeWholeGame("c1:m1", false, () => store)).toBe(true);
  expect(readWholeGame("c1:m1", () => store)).toBe(false);
});
