import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AtlasAudio, type Voice } from "./playback.js";
import { TableRehearsal } from "./TableRehearsal.js";

const button = (name: string) => screen.getByRole("button", { name });
const tap = (name: string) => fireEvent.click(button(name));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
async function withVoice() {
  const voice: Voice = { language: "ru", tone: "calm", names: [], clips: new Map() };
  const play = vi.spyOn(AtlasAudio.prototype, "play").mockResolvedValue();
  vi.spyOn(AtlasAudio.prototype, "unlock").mockResolvedValue({} as AudioContext);
  render(<TableRehearsal voices={[voice]} />);
  tap("English UI");
  await act(async () => tap("Enable Atlas"));
  expect(play).not.toHaveBeenCalled();
  return () => play.mock.calls.map((call) => call[1]);
}

it("runs the actual ten-seat table with the host's own nominations and no session traffic", async () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const calls = await withVoice();
  tap("From the beginning");
  expect(screen.queryByText(/Live game/)).toBeNull();
  expect(document.querySelectorAll(".seat-anchor")).toHaveLength(10);
  const rail = within(screen.getByRole("complementary"));
  fireEvent.click(rail.getByRole("button", { name: "Mafia asleep" }));
  tap("Begin round zero");
  tap("Nominate № 4");
  tap("Next player");
  tap("Nominate № 6");
  tap("Ledger");
  tap("Table");
  expect(calls()).toEqual([
    ["planning"],
    ["sleep", "greeting"],
    ["opening", "player1", "minute"],
    ["player2", "minute"],
  ]);
  for (let i = 2; i < 10; i++) tap("Next player");
  tap("Begin voting");
  expect(calls().at(-1)).toEqual(["voting", "player4", "player6", "vote4"]);
  expect(button("Vote as № 1 for № 4")).toBeEnabled();
  expect(network).not.toHaveBeenCalled();
});

it("enters a real tied ballot silently and permits a different outcome after Undo", async () => {
  const calls = await withVoice();
  tap("Tie · 5:5");
  expect(calls()).toEqual([]);
  tap("Finish voting");
  expect(calls()).toEqual([["tie", "player7", "short"]]);
  tap("Undo practice action");
  expect(calls()).toHaveLength(1);
  tap("№ 1 voted for seat 7");
  tap("Say count: 6");
  tap("Finish voting");
  expect(calls().slice(1)).toEqual([["count6"], ["player8", "farewell"]]);
  tap("Begin night");
  expect(calls().at(-1)).toEqual(["night"]);
  tap("Practice scenarios");
  tap("Back to the table");
  expect(calls()).toHaveLength(4);
  tap("Practice scenarios");
  tap("Choose another scenario");
  tap("Ballot · 7 and 8");
  expect(calls()).toHaveLength(4);
  tap("Begin voting");
  expect(calls().at(-1)).toEqual(["voting", "player7", "player8", "vote7"]);
});

it("keeps shots and private checks silent through the morning handover", async () => {
  const calls = await withVoice();
  tap("Night checks");
  tap("Begin night");
  tap("Assign all Mafia shots to № 3");
  tap("Undo practice action");
  tap("Evaluate Mafia shots");
  tap("Continue night");
  tap("Call Don");
  tap("Don check № 10");
  tap("Don check");
  tap("Proceed to Sheriff check");
  tap("Call Sheriff");
  tap("Sheriff check № 5");
  tap("Sheriff check");
  tap("Continue night");
  expect(calls()).toEqual([["night"], ["don"], ["sheriff"]]);
  tap("Announce morning");
  expect(calls().at(-1)).toEqual(["morning", "player2", "minute"]);
  tap("Mute Atlas");
  tap("Next player");
  expect(calls()).toHaveLength(4);
});

it("lets the host run a revote and a departure with no voice pack", () => {
  render(<TableRehearsal voices={[]} />);
  tap("English UI");
  tap("Tie · 5:5");
  tap("Finish voting");
  tap("Next nominee");
  tap("Begin revote");
  for (let i = 1; i <= 4; i++) tap(`Vote as № ${i} for № 7`);
  tap("Next candidate");
  tap("Finish voting");
  expect(button("Begin night")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Mute Atlas" })).toBeNull();
});
