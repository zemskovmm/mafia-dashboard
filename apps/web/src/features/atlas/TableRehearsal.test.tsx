import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { AtlasAudio, type Voice } from "./playback.js";
import { TableRehearsal } from "./TableRehearsal.js";

const button = (name: string) => screen.getByRole("button", { name });
const tap = (name: string) => fireEvent.click(button(name));
afterEach(() => {
  vi.useRealTimers();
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

it("runs a whole-game opening without treating the sleep cue as confirmation", async () => {
  const calls = await withVoice();
  tap("Atlas");
  fireEvent.click(screen.getByRole("checkbox", { name: "Automate whole game" }));
  tap("Close");
  vi.useFakeTimers();
  const ended = () => {
    const finish = vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)?.[2];
    if (!finish) throw Error("expected acknowledged playback");
    act(() => finish());
  };
  tap("Start Auto");
  tap("From the beginning");
  expect(calls().at(-1)).toEqual(["planning"]);
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  ended();
  expect(button("Pause timer")).toHaveTextContent("60");
  act(() => vi.advanceTimersByTime(60000));
  expect(calls().at(-1)).toEqual(["sleep"]);
  ended();
  act(() => vi.advanceTimersByTime(30000));
  expect(button("Mafia asleep")).toBeEnabled();
  tap("Mafia asleep");
  expect(calls().at(-1)).toEqual(["greeting"]);
  ended();
  expect(button("Pause timer")).toHaveTextContent("10");
  act(() => vi.advanceTimersByTime(10000));
  expect(calls().at(-1)).toEqual(["opening", "player1", "minute"]);
  ended();
  expect(button("Pause timer")).toHaveTextContent("60");
  expect(button("Pause Auto")).toBeEnabled();
});

async function wholeGame(scenario: string) {
  const calls = await withVoice();
  tap(scenario);
  tap("Atlas");
  fireEvent.click(screen.getByLabelText("Automate whole game"));
  tap("Close");
  vi.useFakeTimers();
  tap("Start Auto");
  const last = () => vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)![2]!;
  const end = () => act(() => last()());
  const tick = (ms: number) => act(() => vi.advanceTimersByTime(ms));
  return { calls, last, end, tick };
}

it("whole-game pauses at the remaining time, respects corrections and cancels on mute", async () => {
  const { calls, end, last, tick } = await wholeGame("Ballot · 7 and 8");
  end();
  tick(37000);
  tap("Pause Auto");
  tick(40000);
  expect(button("Resume timer")).toHaveTextContent("23");
  tap("Resume Auto");
  tick(23000);
  expect(calls().at(-1)).toEqual(["expiry"]);
  const expiry = last();
  end();
  act(() => expiry());
  expect(calls().at(-1)).toEqual(["voting", "player7", "player8", "vote7"]);
  end();
  tick(999);
  expect(calls().at(-1)).not.toEqual(["stop"]);
  tick(1);
  expect(calls().at(-1)).toEqual(["stop"]);
  const stale = last();
  tap("Mute Atlas");
  act(() => stale());
  tick(90000);
  expect(button("Vote as № 1 for № 7")).toBeEnabled();
  expect(button("Start Auto")).toBeEnabled();
});

it("whole-game waits for private readbacks and the next day’s sole nominee acceptance", async () => {
  const { calls, end, tick } = await wholeGame("Night checks");
  end();
  tick(60000);
  end();
  expect(calls().at(-1)).toEqual(["night"]);
  end();
  tick(5000);
  tap("Evaluate Mafia shots");
  tick(30000);
  expect(calls().at(-1)).toEqual(["night"]);
  tap("Continue night");
  expect(calls().at(-1)).toEqual(["don"]);
  end();
  tap("Don check № 10");
  tap("Don check");
  tap("Proceed to Sheriff check");
  tick(9999);
  expect(calls().at(-1)).toEqual(["don"]);
  tick(1);
  expect(calls().at(-1)).toEqual(["sheriff"]);
  end();
  tick(10000);
  expect(calls().at(-1)).toEqual(["sheriff"]);
  tap("Sheriff check № 5");
  tap("Sheriff check");
  tap("Continue night");
  tick(1);
  expect(calls().at(-1)).toEqual(["morning", "player2", "minute"]);
  for (const seat of [2, 3, 4, 5, 6, 7, 8, 9, 10, 1]) {
    expect(calls().at(-1)?.slice(-2)).toEqual([`player${seat}`, "minute"]);
    end();
    if (seat === 2) tap("Nominate № 7");
    tick(60000);
    end();
  }
  tick(30000);
  expect(calls().at(-1)).toEqual(["expiry"]);
  expect(button("Pause Auto")).toBeEnabled();
  tap("Accept sole nominee departure");
  expect(calls().at(-1)).toEqual(["player7", "farewell"]);
  expect(button("Pause Auto")).toBeEnabled();
});

it("whole-game cannot take over a manual clock or replay a late introduction", async () => {
  const { calls, last, tick } = await wholeGame("Ballot · 7 and 8");
  const intro = last();
  tap("Start 20 second timer");
  act(() => intro());
  expect(button("Pause timer")).toHaveTextContent("20");
  expect(button("Start Auto")).toBeDisabled();
  tick(20000);
  expect(button("Begin voting")).toBeEnabled();
  expect(calls().flat()).not.toContain("voting");
});

it("whole-game never spends a paused night slot or infers Best Move at timeout", async () => {
  const { calls, end, tick } = await wholeGame("Night checks");
  end();
  tick(60000);
  end();
  end();
  tap("Assign all Mafia shots to № 3");
  tap("Evaluate Mafia shots");
  tick(30000);
  expect(calls().at(-1)).toEqual(["night"]);
  tap("Continue night");
  expect(calls().at(-1)).toEqual(["don"]);
  end();
  tick(3000);
  tap("Pause Auto");
  tick(40000);
  tap("Resume Auto");
  tick(6999);
  expect(calls().at(-1)).toEqual(["don"]);
  tick(1);
  expect(calls().at(-1)).toEqual(["sheriff"]);
  end();
  tick(10000);
  tap("Skip Don check");
  tap("Skip Sheriff check");
  tick(1);
  expect(button("Pause timer")).toHaveTextContent("20");
  tick(40000);
  expect(button("Skip Best Move")).toBeEnabled();
  expect(calls().at(-1)).toEqual(["sheriff"]);
  tap("Skip Best Move");
  tick(1);
  expect(calls().at(-1)).toEqual(["morning", "player3", "farewell"]);
  end();
  tick(60000);
  end();
  expect(calls().at(-1)).toEqual(["player2", "minute"]);
});

it("whole-game holds early private completion until both public slots finish", async () => {
  const { calls, end, tick } = await wholeGame("Night checks");
  end();
  tick(60000);
  end();
  end();
  tap("Assign all Mafia shots to № 3");
  tap("Evaluate Mafia shots");
  tap("Continue night");
  end();
  tap("Skip Don check");
  tap("Skip Sheriff check");
  tap("Skip Best Move");
  tick(10000);
  expect(calls().at(-1)).toEqual(["sheriff"]);
  end();
  tick(10001);
  expect(calls().at(-1)).toEqual(["morning", "player3", "farewell"]);
});

it.each(["settings", "mute", "timeout", "hidden"])(
  "whole-game drops a late call on %s",
  async (reason) => {
    const { last, tick } = await wholeGame("Night checks");
    const intro = last();
    if (reason === "settings") {
      tap("Atlas");
      tap("Close");
    }
    if (reason === "mute") tap("Mute Atlas");
    if (reason === "timeout") tick(21000);
    if (reason === "hidden") {
      const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      hidden.mockReturnValue(false);
    }
    act(() => intro());
    expect(screen.queryByLabelText("Pause timer")).toBeNull();
    expect(button("Begin night")).toBeEnabled();
    expect(screen.queryByLabelText("Pause Auto")).toBeNull();
  },
);

it("whole-game covers ten seats, a tie, revote, farewell and next day with one Start", async () => {
  const network = vi.fn();
  vi.stubGlobal("fetch", network);
  const { calls, end, tick } = await wholeGame("From the beginning");
  end();
  tick(60000);
  end();
  tap("Mafia asleep");
  end();
  tick(10000);
  const speech = (seconds: number) => {
    tick(seconds * 1000);
    expect(calls().at(-1)).toEqual(["expiry"]);
    end();
  };
  for (let seat = 1; seat <= 10; seat++) {
    expect(calls().at(-1)?.slice(-2)).toEqual([`player${seat}`, "minute"]);
    end();
    if (seat === 1) tap("Nominate № 7");
    if (seat === 2) tap("Nominate № 8");
    speech(60);
  }
  const stop = () => {
    end();
    tick(1000);
    expect(calls().at(-1)).toEqual(["stop"]);
    end();
  };
  const ballot = (n: number) => {
    stop();
    for (let seat = 1; seat <= n; seat++) tap(`Vote as № ${seat} for № 7`);
    tap("Next candidate");
    expect(calls().at(-1)).toEqual([`count${n}`]);
    end();
    expect(calls().at(-1)).toEqual(["vote8"]);
    stop();
    tap("Finish voting");
    expect(calls().at(-1)).toEqual([`count${10 - n}`]);
    end();
  };
  expect(calls().at(-1)).toEqual(["voting", "player7", "player8", "vote7"]);
  ballot(5);
  expect(calls().at(-1)).toEqual(["tie", "player7", "short"]);
  end();
  speech(30);
  end();
  speech(30);
  expect(calls().at(-1)).toEqual(["repeat", "player7", "player8", "vote7"]);
  ballot(4);
  expect(calls().at(-1)).toEqual(["player8", "farewell"]);
  end();
  speech(60);
  expect(calls().at(-1)).toEqual(["night"]);
  end();
  tap("Evaluate Mafia shots");
  tap("Continue night");
  expect(calls().at(-1)).toEqual(["don"]);
  end();
  tick(10000);
  expect(calls().at(-1)).toEqual(["sheriff"]);
  end();
  tick(10000);
  for (const role of ["Don", "Sheriff"]) {
    const skip = screen.queryByLabelText(`Skip ${role} check`);
    if (skip) fireEvent.click(skip);
  }
  tick(1);
  expect(calls().at(-1)).toEqual(["morning", "player2", "minute"]);
  end();
  speech(60);
  expect(calls().at(-1)).toEqual(["player3", "minute"]);
  expect(button("Pause Auto")).toBeEnabled();
  expect(network).not.toHaveBeenCalled();
}, 15000);

it("whole-game drops the authorized count after a voter correction, then accepts a fresh review", async () => {
  const { calls, end, tick, last } = await wholeGame("Ballot · 7 and 8");
  end();
  tick(60000);
  end();
  end();
  tick(1000);
  end();
  tap("Vote as № 1 for № 7");
  tap("Next candidate");
  expect(calls().at(-1)).toEqual(["count1"]);
  const old = last();
  tap("Vote as № 2 for № 7");
  act(() => old());
  expect(button("Next candidate")).toBeEnabled();
  tap("Next candidate");
  expect(calls().at(-1)).toEqual(["count2"]);
  end();
  expect(calls().at(-1)).toEqual(["vote8"]);
});

it("times a delegated speaking round from the end of each call and stops before voting", async () => {
  const calls = await withVoice();
  const finishCall = () => {
    const done = vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)?.[2];
    expect(done).toBeTypeOf("function");
    act(() => done!());
  };
  tap("From the beginning");
  tap("Mafia asleep");
  tap("Begin round zero");
  vi.useFakeTimers();
  tap("Run speaking round");
  expect(calls().at(-1)).toEqual(["player1", "minute"]);
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  finishCall();
  expect(button("Pause timer")).toHaveTextContent("60");
  tap("Nominate № 4");
  act(() => vi.advanceTimersByTime(50000));
  expect(calls().at(-1)).toEqual(["warning"]);
  tap("Pause timer");
  act(() => vi.advanceTimersByTime(15000));
  expect(button("Resume timer")).toHaveTextContent("10");
  tap("Resume timer");
  act(() => vi.advanceTimersByTime(10000));
  expect(calls().at(-1)).toEqual(["expiry"]);
  tap("Ledger");
  finishCall();
  expect(calls().at(-1)).toEqual(["player2", "minute"]);
  tap("Table");
  tap("Nominate № 6");
  for (let seat = 2; seat <= 10; seat++) {
    expect(calls().at(-1)).toEqual([`player${seat}`, "minute"]);
    finishCall();
    act(() => vi.advanceTimersByTime(60000));
    expect(calls().at(-1)).toEqual(["expiry"]);
    finishCall();
  }
  expect(button("Begin voting")).toBeEnabled();
  expect(screen.queryByLabelText("Stop automation")).toBeNull();
  expect(calls().at(-1)).toEqual(["expiry"]);
  tap("Begin voting");
  expect(calls().at(-1)).toEqual(["voting", "player4", "player6", "vote4"]);
});

it("times only tie speakers, stops at a decision and never opens a revote", async () => {
  const calls = await withVoice();
  tap("Tie · 5:5");
  expect(screen.queryByLabelText("Run speaking round")).toBeNull();
  tap("Finish voting");
  vi.useFakeTimers();
  const finish = () => act(() => vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)![2]!());
  tap("Run speaking round");
  finish();
  expect(button("Pause timer")).toHaveTextContent("30");
  act(() => vi.advanceTimersByTime(30000));
  tap("Practice scenarios");
  finish();
  tap("Back to the table");
  expect(button("Next nominee")).toBeEnabled();
  tap("Run speaking round");
  for (const seat of [7, 8]) {
    expect(calls().at(-1)).toEqual([`player${seat}`, "short"]);
    finish();
    act(() => vi.advanceTimersByTime(30000));
    finish();
  }
  expect(button("Begin revote")).toBeEnabled();
  expect(screen.queryByLabelText("Stop automation")).toBeNull();
});

it("drops missed confirmations and cancels pending speech on a manual timer replacement", async () => {
  const calls = await withVoice();
  tap("Ballot · 7 and 8");
  vi.useFakeTimers();
  tap("Run speaking round");
  const expired = vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)![2]!;
  act(() => vi.advanceTimersByTime(25000));
  expect(button("Run speaking round")).toBeEnabled();
  tap("Run speaking round");
  const pending = vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)![2]!;
  act(() => expired());
  expect(screen.queryByLabelText("Pause timer")).toBeNull();
  const cancel = vi.spyOn(AtlasAudio.prototype, "cancel");
  tap("Start 20 second timer");
  expect(cancel).toHaveBeenCalled();
  act(() => pending());
  expect(button("Pause timer")).toHaveTextContent("20");
  act(() => vi.advanceTimersByTime(20000));
  expect(calls().at(-1)).toEqual(["expiry"]);
  expect(vi.mocked(AtlasAudio.prototype.play).mock.calls.at(-1)![2]).toBeUndefined();
  expect(screen.queryByLabelText("Stop automation")).toBeNull();
  expect(button("Begin voting")).toBeEnabled();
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
