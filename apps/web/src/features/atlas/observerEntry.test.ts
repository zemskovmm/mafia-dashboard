import { expect, it } from "vitest";
import { observerRehearsal } from "./observerEntry.js";

it("exposes the observer only through the dedicated, development-only loopback route", () => {
  const local = new URL("http://127.0.0.1:5173/observer.html");
  expect(observerRehearsal(local, true)).toBe(true);
  expect(observerRehearsal(local, false)).toBe(false);
  for (const url of [
    "http://localhost/?atlas=room",
    "http://localhost/",
    "http://localhost/observer.html?other=1",
    "http://localhost/observer.html#test",
    "http://127.0.0.1/?atlas=room&atlas=observer",
    "https://example.test/observer.html",
    "http://localhost.example.test/observer.html",
  ]) {
    expect(observerRehearsal(new URL(url), true)).toBe(false);
  }
});
