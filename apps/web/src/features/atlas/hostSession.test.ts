import { expect, it, vi } from "vitest";
import { opportunity } from "./hostSession.js";
it("requires one matching live completion, even if a seat repeats", () => {
  const step = opportunity();
  const advance = vi.fn();
  const old = step.issue("day:1:4");
  step.cancel();
  const next = step.issue("day:1:4");
  expect(step.take(old, "day:1:4", true, advance)).toBe(false);
  expect(step.take(next, "day:1:4", true, advance)).toBe(true);
  expect(step.take(next, "day:1:4", true, advance)).toBe(false);
  const blocked = step.issue("clock");
  expect(step.take(blocked, "clock", false, advance)).toBe(false);
  expect(step.take(blocked, "clock", true, advance)).toBe(false);
  expect(advance).toHaveBeenCalledOnce();
});
