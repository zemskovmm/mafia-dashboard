import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { CompletedGameSessionSummary, RemoteGameSession } from "../../api/client.js";
import { I18nProvider } from "../../i18n/I18nProvider.js";
import { GameTimelineScreen as TimelineScreen } from "./GameTimelineScreen.js";
import { createSampleGameHistory } from "./sample-game-data.js";
import { namedProfiles } from "../../test-player-directory.js";

const sampleProfiles = namedProfiles("sample-player-");
const GameTimelineScreen = (props: React.ComponentProps<typeof TimelineScreen>) => (
  <TimelineScreen {...props} players={props.players ?? sampleProfiles} />
);

const deferred = <T,>() => {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const completedSummary = (gameId: string, name: string): CompletedGameSessionSummary => ({
  gameId,
  name,
  revision: 1,
  hostPlayerId: null,
  outcome: "red",
  winner: "red",
  reason: null,
  timelineAvailable: true,

  playedAt: "2026-08-24T18:00:00.000Z",
  day: 2,
  eventCount: 1,
  updatedAt: "2026-08-24T18:00:00.000Z",
});

const canonicalSession = (
  summary: CompletedGameSessionSummary,
  gameId = summary.gameId,
): RemoteGameSession => {
  const history = createSampleGameHistory();
  return {
    gameId,
    name: summary.name,
    revision: summary.revision,
    duplicate: false,
    status: "completed",

    updatedAt: summary.updatedAt,
    state: {
      setup: null,
      game: history.game,
      hostPlayerId: null,
      hostName: null,
      playlistId: "",
      log: [],
      undoHistory: [],
      undoBudget: 0,
      initialGame: history.baseline,
      events: history.entries.map((entry) => ({ ...entry, gameId })),
      headEventId: history.headEventId,
      resetReturnEventId: null,
      legacyLog: [],
    },
    results: null,
  };
};

describe("GameTimelineScreen", () => {
  it("labels a completed practice game without changing its name", async () => {
    const summary = {
      ...completedSummary("00000000-0000-4000-8000-000000000701", "Atlas"),
      practiceGame: true,
    };
    const loaders = { listCompleted: async () => [summary], getSession: vi.fn() };
    render(<GameTimelineScreen clubId="club" onBack={vi.fn()} loaders={loaders} />);
    expect(
      await screen.findByRole("option", { name: "Practice · Atlas · Citizens" }),
    ).toBeInTheDocument();
  });

  it("ignores a held initial target after a different statistics target is opened", async () => {
    const first = completedSummary("00000000-0000-4000-8000-000000000701", "Old target");
    const second = completedSummary("00000000-0000-4000-8000-000000000702", "Latest target");
    const held = deferred<RemoteGameSession>();
    const getSession = vi
      .fn()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValueOnce(canonicalSession(second));
    const loaders = { listCompleted: async () => [first, second], getSession };
    const props = { clubId: "club", onBack: vi.fn(), loaders };
    const { rerender } = render(<GameTimelineScreen {...props} initialGameId={first.gameId} />);
    rerender(<GameTimelineScreen {...props} initialGameId={second.gameId} />);
    await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" });
    await act(async () => held.resolve(canonicalSession(first)));
    expect(screen.getByRole("combobox", { name: "Completed game" })).toHaveValue(second.gameId);
    expect(screen.getByText("Latest target")).toBeInTheDocument();
  });
  it("opens an exact statistics target outside the first list and keeps it through locale rerenders", async () => {
    const summary = completedSummary("00000000-0000-4000-8000-000000000701", "Statistics target");
    const getSession = vi.fn(async () => canonicalSession(summary));
    const loaders = { listCompleted: vi.fn(async () => []), getSession };
    const onBack = vi.fn();
    const { rerender } = render(
      <I18nProvider locale="en">
        <GameTimelineScreen
          clubId="club"
          initialGameId={summary.gameId}
          loaders={loaders}
          onBack={onBack}
          backLabel="Back to statistics"
        />
      </I18nProvider>,
    );
    expect(
      await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" }),
    ).toBeInTheDocument();
    expect(getSession).toHaveBeenCalledExactlyOnceWith(summary.gameId, "club");
    expect(screen.getByRole("combobox", { name: "Completed game" })).toHaveValue(summary.gameId);
    rerender(
      <I18nProvider locale="ru">
        <GameTimelineScreen
          clubId="club"
          initialGameId={summary.gameId}
          loaders={loaders}
          onBack={onBack}
          backLabel="Вернуться к статистике"
        />
      </I18nProvider>,
    );
    expect(screen.getByRole("combobox", { name: "Завершённая игра" })).toHaveValue(summary.gameId);
    expect(getSession).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "Вернуться к статистике" }));
    expect(onBack).toHaveBeenCalledTimes(1);
  });
  it("refreshes replay labels after rename and retirement without refetching or changing canonical history", async () => {
    const user = userEvent.setup();
    const summary = {
      ...completedSummary("00000000-0000-4000-8000-000000000701", "Retained table"),
      hostPlayerId: "sample-player-2",
    };
    const original = canonicalSession(summary);
    const bytes = JSON.stringify(original.state);
    const getSession = vi.fn(() => Promise.resolve(original));
    const loaders = { listCompleted: () => Promise.resolve([summary]), getSession };
    const props = {
      clubId: "00000000-0000-4000-8000-000000000101",
      onBack: () => undefined,
      loaders,
    };
    const { rerender } = render(<GameTimelineScreen {...props} />);

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Completed game" }),
      summary.gameId,
    );
    expect(
      await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" }),
    ).toBeInTheDocument();
    rerender(
      <GameTimelineScreen
        {...props}
        players={sampleProfiles.map((profile) =>
          profile.id === "sample-player-1"
            ? { ...profile, nickname: "Renamed host-era player" }
            : profile,
        )}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Don checked Renamed host-era player: Sheriff" }),
    ).toBeInTheDocument();
    rerender(
      <GameTimelineScreen
        {...props}
        players={sampleProfiles.filter(({ id }) => id !== "sample-player-1")}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Don checked Anonymous player: Sheriff" }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
    expect(screen.getByText(/Player 2 ·/)).toBeInTheDocument();
    rerender(
      <GameTimelineScreen
        {...props}
        players={sampleProfiles.map((profile) =>
          profile.id === "sample-player-2" ? { ...profile, nickname: "Renamed host" } : profile,
        )}
      />,
    );
    expect(screen.getByText(/Renamed host ·/)).toBeInTheDocument();
    rerender(
      <GameTimelineScreen
        {...props}
        players={sampleProfiles.filter(({ id }) => id !== "sample-player-2")}
      />,
    );
    expect(screen.getByText(/Anonymous player ·/)).toBeInTheDocument();
    expect(screen.queryByText(/Renamed host ·/)).toBeNull();
    expect(getSession).toHaveBeenCalledOnce();
    expect(JSON.stringify(original.state)).toBe(bytes);
    expect(bytes).not.toContain("Player 1");
  });

  it("opens an unfiltered completed game, clears filters back to the list, and reopens its replay", async () => {
    const user = userEvent.setup();
    const clubId = "00000000-0000-4000-8000-000000000101";
    const summary = completedSummary("00000000-0000-4000-8000-000000000701", "Saved game");
    const listCompleted = vi.fn((_clubId: string, filters: object) =>
      Promise.resolve(Object.keys(filters).length === 0 ? [summary] : []),
    );
    const getSession = vi.fn(() => Promise.resolve(canonicalSession(summary)));
    render(
      <GameTimelineScreen
        clubId={clubId}
        onBack={() => undefined}
        loaders={{ listCompleted, getSession }}
      />,
    );

    expect(
      await screen.findByRole("option", { name: "Saved game · Citizens" }),
    ).toBeInTheDocument();
    expect(listCompleted).toHaveBeenCalledWith(clubId, {});
    const selector = screen.getByRole("combobox", { name: "Completed game" });
    await user.selectOptions(selector, summary.gameId);
    expect(
      await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" }),
    ).toBeInTheDocument();
    expect(getSession).toHaveBeenCalledWith(summary.gameId, clubId);

    await user.selectOptions(screen.getByRole("combobox", { name: "Result" }), "black");
    expect(await screen.findByText("No completed games yet.")).toBeInTheDocument();
    expect(selector).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(
      await screen.findByRole("option", { name: "Saved game · Citizens" }),
    ).toBeInTheDocument();
    expect(listCompleted).toHaveBeenLastCalledWith(clubId, {});
    await user.selectOptions(selector, summary.gameId);
    expect(
      await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" }),
    ).toBeInTheDocument();
    expect(getSession).toHaveBeenCalledTimes(2);
  });

  it("loads completed history with composable date, player, and result filters", async () => {
    const user = userEvent.setup();
    const clubId = "00000000-0000-4000-8000-000000000101";
    const playerId = "00000000-0000-4000-8000-000000000201";
    const listCompleted = vi
      .fn()
      .mockResolvedValue([
        completedSummary("00000000-0000-4000-8000-000000000301", "Filtered game"),
      ]);
    render(
      <GameTimelineScreen
        clubId={clubId}
        onBack={() => undefined}
        players={[{ id: playerId, nickname: "Player One" }]}
        loaders={{ listCompleted, getSession: vi.fn() }}
      />,
    );
    await waitFor(() => expect(listCompleted).toHaveBeenCalledWith(clubId, {}));

    await user.type(screen.getByLabelText("From date"), "2026-08-01");
    await user.type(screen.getByLabelText("To date"), "2026-08-31");
    await user.selectOptions(screen.getByRole("combobox", { name: "Player" }), playerId);
    await user.selectOptions(screen.getByRole("combobox", { name: "Result" }), "draw");

    await waitFor(() =>
      expect(listCompleted).toHaveBeenLastCalledWith(clubId, {
        from: "2026-08-01",
        to: "2026-08-31",
        playerId,
        outcome: "draw",
      }),
    );
    const validRequestCount = listCompleted.mock.calls.length;
    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-09-01" },
    });

    expect(screen.getByRole("alert")).toHaveTextContent("From date must not be after To date.");
    expect(screen.getByLabelText("From date")).toHaveAttribute("aria-invalid", "true");
    expect(screen.getByLabelText("To date")).toHaveAttribute("aria-invalid", "true");
    expect(screen.queryByRole("option", { name: /Filtered game/ })).not.toBeInTheDocument();
    expect(listCompleted).toHaveBeenCalledTimes(validRequestCount);
    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    await waitFor(() => expect(listCompleted).toHaveBeenLastCalledWith(clubId, {}));
  });

  it("ignores an in-flight valid response after the date range becomes invalid", async () => {
    const pending = deferred<readonly CompletedGameSessionSummary[]>();
    const clubId = "00000000-0000-4000-8000-000000000101";
    const listCompleted = vi
      .fn()
      .mockResolvedValueOnce([])
      .mockImplementationOnce(() => pending.promise);
    render(
      <GameTimelineScreen
        clubId={clubId}
        onBack={() => undefined}
        loaders={{ listCompleted, getSession: vi.fn() }}
      />,
    );
    await waitFor(() => expect(listCompleted).toHaveBeenCalledTimes(1));
    fireEvent.change(screen.getByLabelText("To date"), {
      target: { value: "2026-08-31" },
    });
    await waitFor(() => expect(listCompleted).toHaveBeenCalledTimes(2));

    fireEvent.change(screen.getByLabelText("From date"), {
      target: { value: "2026-09-01" },
    });
    await act(async () => {
      pending.resolve([
        completedSummary("00000000-0000-4000-8000-000000000302", "Stale filtered game"),
      ]);
      await pending.promise;
    });

    expect(listCompleted).toHaveBeenCalledTimes(2);
    expect(screen.getByRole("alert")).toHaveTextContent("From date must not be after To date.");
    expect(screen.queryByRole("option", { name: /Stale filtered game/ })).not.toBeInTheDocument();
  });

  it("uses its scoped Russian messages for timeline chrome, inspector, and marker labels", async () => {
    const user = userEvent.setup();
    const sample = createSampleGameHistory();
    render(
      <I18nProvider locale="ru">
        <GameTimelineScreen
          clubId="00000000-0000-4000-8000-000000000101"
          onBack={() => undefined}
          showDevelopmentTools
          currentHistory={{
            label: "Текущий стол",
            frames: sample.frames,
            headEventId: sample.headEventId,
          }}
          onPreviewCurrentEvent={vi.fn()}
          onResetCurrentEvent={vi.fn()}
          loaders={{ listCompleted: () => Promise.resolve([]), getSession: vi.fn() }}
        />
      </I18nProvider>,
    );

    expect(screen.getByRole("main", { name: "Хронология игры" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Назад" })).toBeInTheDocument();
    expect(screen.getByText("Текущая игра · Смысловые контрольные точки")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Хронология игры" })).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Завершённая игра" })).toHaveValue("current");
    expect(
      screen.getByRole("button", { name: "Создать демонстрационную игру" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Ночь 1 · договорка мафии")).toBeInTheDocument();
    expect(screen.getByText(/Событие: #/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Игра завершена: Красные победили" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Предпросмотр контрольной точки" }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Вернуть игру к контрольной точке" })).toBeDisabled();
    await user.click(screen.getAllByRole("button", { name: /Выстрелы мафии:/ })[0]!);
    expect(screen.getByText("Событие")).toBeInTheDocument();
    expect(screen.getByText("Время")).toBeInTheDocument();
    expect(screen.getAllByText("Результат")).toHaveLength(2);
    expect(screen.getByText("Убийство")).toBeInTheDocument();
    expect(screen.queryByText(/mafia\.shots-resolved|^kill$/)).toBeNull();
  });

  it("hides sample generation unless shared development tools are enabled", () => {
    const loaders = { listCompleted: () => Promise.resolve([]), getSession: vi.fn() };
    const { rerender } = render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={loaders}
      />,
    );

    expect(screen.queryByRole("button", { name: "Generate sample game data" })).toBeNull();

    rerender(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={loaders}
        showDevelopmentTools
      />,
    );

    expect(screen.getByRole("button", { name: "Generate sample game data" })).toBeInTheDocument();
  });

  it("selects the loaded current head before any marker interaction", async () => {
    const user = userEvent.setup();
    const sample = createSampleGameHistory();
    const onPreview = vi.fn<(eventId: string) => void>();
    const onReset = vi.fn<(eventId: string) => void>();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        currentHistory={{
          label: "Current table",
          frames: sample.frames,
          headEventId: sample.headEventId,
        }}
        onPreviewCurrentEvent={onPreview}
        onResetCurrentEvent={onReset}
        loaders={{ listCompleted: () => Promise.resolve([]), getSession: vi.fn() }}
      />,
    );

    const headMarker = screen.getByRole("button", { name: "Game completed: Red team won" });
    const preview = screen.getByRole("button", { name: "Preview timeline checkpoint" });
    const reset = screen.getByRole("button", { name: "Reset game to timeline checkpoint" });
    expect(screen.getByRole("heading", { name: "Red team won" })).toBeInTheDocument();
    expect(headMarker).toHaveAttribute("aria-pressed", "true");
    expect(reset).toBeDisabled();

    await user.click(preview);
    await user.click(reset);

    expect(onPreview).toHaveBeenCalledOnce();
    expect(onPreview).toHaveBeenCalledWith(sample.headEventId);
    expect(onReset).not.toHaveBeenCalled();
  });

  it("selects the latest semantic marker when a legacy current head is filtered", async () => {
    const user = userEvent.setup();
    const sample = createSampleGameHistory();
    const visibleHead = sample.frames.at(-1)!;
    const hiddenHeadId = "00000000-0000-4000-8000-000000009999";
    const onPreview = vi.fn<(eventId: string) => void>();
    const onReset = vi.fn<(eventId: string) => void>();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        currentHistory={{
          label: "Legacy current table",
          frames: [
            ...sample.frames,
            {
              entry: {
                ...visibleHead.entry,
                id: hiddenHeadId,
                parentEventId: visibleHead.entry.id,
                sequence: visibleHead.entry.sequence + 1,
                type: "turn.completed",
                payload: { seat: 1 },
              },
              before: visibleHead.after,
              after: visibleHead.after,
            },
          ],
          headEventId: hiddenHeadId,
        }}
        onPreviewCurrentEvent={onPreview}
        onResetCurrentEvent={onReset}
        loaders={{ listCompleted: () => Promise.resolve([]), getSession: vi.fn() }}
      />,
    );

    const effectiveHead = screen.getByRole("button", { name: "Game completed: Red team won" });
    expect(effectiveHead).toHaveAttribute("aria-pressed", "true");
    expect(
      screen.getByRole("button", { name: "Reset game to timeline checkpoint" }),
    ).toBeDisabled();
    await user.click(screen.getByRole("button", { name: "Preview timeline checkpoint" }));

    expect(onPreview).toHaveBeenCalledWith(visibleHead.entry.id);
    expect(onReset).not.toHaveBeenCalled();
  });

  it("opens on the current checkpoint and exposes shared Preview and Reset actions", async () => {
    const user = userEvent.setup();
    const sample = createSampleGameHistory();
    const onPreview = vi.fn<(eventId: string) => void>();
    const onReset = vi.fn<(eventId: string) => void>();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        showDevelopmentTools
        currentHistory={{
          label: "Current table",
          frames: sample.frames,
          headEventId: sample.headEventId,
        }}
        onPreviewCurrentEvent={onPreview}
        onResetCurrentEvent={onReset}
        loaders={{ listCompleted: () => Promise.resolve([]), getSession: vi.fn() }}
      />,
    );

    expect(screen.getByRole("heading", { name: "Game timeline" })).toBeInTheDocument();
    expect(screen.getByText("Current game · Semantic checkpoints")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Completed game" })).toHaveValue("current");
    expect(screen.getByText(/Current table · Checkpoint #/)).toBeInTheDocument();
    const marker = screen.getByRole("button", { name: /Foul 1:/i });
    await user.click(marker);
    await user.click(screen.getByRole("button", { name: "Preview timeline checkpoint" }));
    await user.click(screen.getByRole("button", { name: "Reset game to timeline checkpoint" }));

    expect(onPreview).toHaveBeenCalledWith(expect.any(String));
    expect(onReset).toHaveBeenCalledWith(expect.any(String));
    expect(onPreview.mock.calls[0]?.[0]).toBe(onReset.mock.calls[0]?.[0]);

    await user.click(screen.getByRole("button", { name: "Generate sample game data" }));
    expect(screen.getByRole("combobox", { name: "Completed game" })).toHaveValue("");
    expect(screen.queryByRole("button", { name: "Preview timeline checkpoint" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset game to timeline checkpoint" })).toBeNull();
  });

  it("removes the prior club history synchronously when the tenant changes", async () => {
    const user = userEvent.setup();
    const clubA = "00000000-0000-4000-8000-000000000101";
    const clubB = "00000000-0000-4000-8000-000000000202";
    const gameA = completedSummary("00000000-0000-4000-8000-000000000701", "Club A");
    const clubBList = deferred<readonly CompletedGameSessionSummary[]>();
    const loaders = {
      listCompleted: vi.fn((clubId: string) =>
        clubId === clubA ? Promise.resolve([gameA]) : clubBList.promise,
      ),
      getSession: vi.fn(() => Promise.resolve(canonicalSession(gameA))),
    };
    const { rerender } = render(
      <GameTimelineScreen clubId={clubA} onBack={() => undefined} loaders={loaders} />,
    );

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Completed game" }),
      gameA.gameId,
    );
    expect(
      await screen.findByRole("button", { name: "Don checked Player 1: Sheriff" }),
    ).toBeInTheDocument();

    rerender(<GameTimelineScreen clubId={clubB} onBack={() => undefined} loaders={loaders} />);

    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
    expect(screen.getByRole("combobox", { name: "Completed game" })).toHaveValue("");
    expect(screen.getByText("Loading completed games…")).toBeInTheDocument();
  });

  it("ignores a selected-game response from a club that is no longer active", async () => {
    const user = userEvent.setup();
    const clubA = "00000000-0000-4000-8000-000000000101";
    const clubB = "00000000-0000-4000-8000-000000000202";
    const gameA = completedSummary("00000000-0000-4000-8000-000000000701", "Club A");
    const sessionA = deferred<RemoteGameSession>();
    const clubBList = deferred<readonly CompletedGameSessionSummary[]>();
    const loaders = {
      listCompleted: (clubId: string) =>
        clubId === clubA ? Promise.resolve([gameA]) : clubBList.promise,
      getSession: () => sessionA.promise,
    };
    const { rerender } = render(
      <GameTimelineScreen clubId={clubA} onBack={() => undefined} loaders={loaders} />,
    );

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Completed game" }),
      gameA.gameId,
    );
    rerender(<GameTimelineScreen clubId={clubB} onBack={() => undefined} loaders={loaders} />);
    await act(async () => sessionA.resolve(canonicalSession(gameA)));

    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Loading completed games…")).toBeInTheDocument();
  });

  it("applies completed-list error and loading state only to the latest request", async () => {
    const clubId = "00000000-0000-4000-8000-000000000101";
    const first = deferred<readonly CompletedGameSessionSummary[]>();
    const second = deferred<readonly CompletedGameSessionSummary[]>();
    const completed = completedSummary("00000000-0000-4000-8000-000000000701", "Latest list");
    const firstLoaders = { listCompleted: () => first.promise, getSession: vi.fn() };
    const secondLoaders = { listCompleted: () => second.promise, getSession: vi.fn() };
    const { rerender } = render(
      <GameTimelineScreen clubId={clubId} onBack={() => undefined} loaders={firstLoaders} />,
    );

    expect(screen.getByText("Loading completed games…")).toBeInTheDocument();
    rerender(
      <GameTimelineScreen clubId={clubId} onBack={() => undefined} loaders={secondLoaders} />,
    );
    await act(async () => first.reject(new Error("stale list failure")));
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Loading completed games…")).toBeInTheDocument();

    await act(async () => second.resolve([completed]));
    expect(screen.queryByText("Loading completed games…")).toBeNull();
    expect(screen.getByRole("option", { name: "Latest list · Citizens" })).toBeInTheDocument();
  });

  it("ignores a selected-game response after the selection is cleared", async () => {
    const user = userEvent.setup();
    const game = completedSummary("00000000-0000-4000-8000-000000000701", "First");
    const response = deferred<RemoteGameSession>();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{
          listCompleted: () => Promise.resolve([game]),
          getSession: () => response.promise,
        }}
      />,
    );

    const selector = await screen.findByRole("combobox", { name: "Completed game" });
    await screen.findByRole("option", { name: /First/ });
    await user.selectOptions(selector, game.gameId);
    expect(screen.getByText("Loading First…")).toBeInTheDocument();
    await user.selectOptions(selector, "");
    await act(async () => response.resolve(canonicalSession(game)));

    expect(selector).toHaveValue("");
    expect(screen.queryByText("Loading First…")).toBeNull();
    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("ignores a selected-game error after sample data supersedes the request", async () => {
    const user = userEvent.setup();
    const game = completedSummary("00000000-0000-4000-8000-000000000701", "First");
    const response = deferred<RemoteGameSession>();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        showDevelopmentTools
        loaders={{
          listCompleted: () => Promise.resolve([game]),
          getSession: () => response.promise,
        }}
      />,
    );

    const selector = await screen.findByRole("combobox", { name: "Completed game" });
    await screen.findByRole("option", { name: /First/ });
    await user.selectOptions(selector, game.gameId);
    expect(screen.getByText("Loading First…")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Generate sample game data" }));
    expect(screen.queryByText("Loading First…")).toBeNull();
    await act(async () => response.reject(new Error("stale failure")));

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("Sample game · not saved")).toBeInTheDocument();
  });

  it("keeps the completed-game list request current while sample data is shown", async () => {
    const user = userEvent.setup();
    const list = deferred<readonly CompletedGameSessionSummary[]>();
    const completed = completedSummary(
      "00000000-0000-4000-8000-000000000701",
      "Completed after sample",
    );
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        showDevelopmentTools
        loaders={{ listCompleted: () => list.promise, getSession: vi.fn() }}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Generate sample game data" }));
    expect(screen.getByText("Sample game · not saved")).toBeInTheDocument();
    await act(async () => list.resolve([completed]));

    expect(
      screen.getByRole("option", { name: "Completed after sample · Citizens" }),
    ).toBeInTheDocument();
    expect(screen.getByText("Sample game · not saved")).toBeInTheDocument();
  });

  it("rejects a loaded session whose identity does not match the selected game", async () => {
    const user = userEvent.setup();
    const selected = completedSummary("00000000-0000-4000-8000-000000000701", "Expected game");
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{
          listCompleted: () => Promise.resolve([selected]),
          getSession: () =>
            Promise.resolve(canonicalSession(selected, "00000000-0000-4000-8000-000000000799")),
        }}
      />,
    );

    await screen.findByRole("option", { name: "Expected game · Citizens" });
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Completed game" }),
      selected.gameId,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load Expected game.");
    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();
  });

  it("rejects canonical events whose game identity does not match the session", async () => {
    const user = userEvent.setup();
    const history = createSampleGameHistory();
    const gameId = history.entries[0]!.gameId;
    const selected = completedSummary(gameId, "Cross-game payload");
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{
          listCompleted: () => Promise.resolve([selected]),
          getSession: () =>
            Promise.resolve({
              gameId,
              name: selected.name,
              revision: 1,
              duplicate: false,
              status: "completed",

              updatedAt: selected.updatedAt,
              state: {
                setup: null,
                game: null,
                hostPlayerId: null,
                hostName: null,
                playlistId: "",
                log: [],
                undoHistory: [],
                undoBudget: 0,
                initialGame: history.baseline,
                events: [
                  history.entries[0]!,
                  {
                    ...history.entries[1]!,
                    gameId: "00000000-0000-4000-8000-000000000799",
                  },
                ],
                headEventId: history.entries[1]!.id,
                resetReturnEventId: null,
                legacyLog: [],
              },
              results: null,
            }),
        }}
      />,
    );

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Completed game" }),
      gameId,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent("Unable to load Cross-game payload");
  });

  it("applies selected-game success and loading state only to the latest request", async () => {
    const user = userEvent.setup();
    const first = completedSummary("00000000-0000-4000-8000-000000000701", "First");
    const second = completedSummary("00000000-0000-4000-8000-000000000702", "Second");
    const firstResponse = deferred<RemoteGameSession>();
    const secondResponse = deferred<RemoteGameSession>();
    const getSession = vi
      .fn()
      .mockReturnValueOnce(firstResponse.promise)
      .mockReturnValueOnce(secondResponse.promise);
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{ listCompleted: () => Promise.resolve([first, second]), getSession }}
      />,
    );

    const selector = await screen.findByRole("combobox", { name: "Completed game" });
    await user.selectOptions(selector, first.gameId);
    expect(screen.getByText("Loading First…")).toBeInTheDocument();
    await user.selectOptions(selector, second.gameId);
    expect(screen.getByText("Loading Second…")).toBeInTheDocument();

    await act(async () => firstResponse.resolve(canonicalSession(first)));
    expect(screen.getByText("Loading Second…")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Don checked Player 1: Sheriff" })).toBeNull();

    await act(async () => secondResponse.resolve(canonicalSession(second)));
    expect(screen.queryByText("Loading Second…")).toBeNull();
    expect(screen.getByRole("button", { name: "Removal announced: Player 8" })).toBeInTheDocument();
  });

  it("generates the browser-only sample and renders replay-derived regions and markers", async () => {
    const user = userEvent.setup();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        showDevelopmentTools
        loaders={{
          listCompleted: () => Promise.resolve([]),
          getSession: vi.fn(),
        }}
      />,
    );

    expect(await screen.findByText("No completed games yet.")).toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "Generate sample game data" }));

    expect(screen.getByRole("heading", { name: "Game timeline" })).toBeInTheDocument();
    expect(screen.getByText("Sample game · not saved")).toBeInTheDocument();
    for (const label of [
      "Night 1 · Mafia planning",
      "Zero round",
      "Voting · zero round",
      "Night 2",
      "Day 1",
      "Voting 1",
      "Night 3",
      "Day 2",
    ]) {
      expect(screen.getByText(label)).toBeInTheDocument();
    }
    expect(
      screen.getByRole("button", { name: /Nomination: Player 1 set Player 7/i }),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: /Mafia shots:.*Result: miss/i })).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Don checked Player 1: Sheriff/i }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Removal announced: Player 8/i }),
    ).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /completed their turn/i })).toBeNull();

    expect(screen.queryByRole("button", { name: "Phase: night don" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Phase: night sheriff" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Phase: best move" })).toBeNull();
    expect(screen.getAllByRole("button", { name: "Night" })).toHaveLength(2);
  });

  it("renders canonical private event details", async () => {
    const user = userEvent.setup();
    const sample = createSampleGameHistory();
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{ listCompleted: () => Promise.resolve([]), getSession: vi.fn() }}
        currentHistory={{
          label: "Current table",
          frames: sample.frames,
          headEventId: sample.headEventId,
        }}
      />,
    );

    const secretMarker = screen.getByRole("button", {
      name: /Mafia shots: Player 8 to Player 2.*Result: Player 2 killed/i,
    });
    expect(document.querySelector(".timeline-track-scroll")).toBeInTheDocument();
    await user.click(secretMarker);

    expect(screen.getByRole("heading", { name: "Mafia kill: Player 2" })).toBeInTheDocument();
    expect(screen.getByText("Kill")).toBeInTheDocument();
    expect(screen.queryByText("mafia.shots-resolved")).toBeNull();
    expect(screen.getByText("Player 8 → Player 2")).toBeInTheDocument();
  });

  it("loads a selected completed game and ignores a superseded response", async () => {
    const user = userEvent.setup();
    const first = deferred<never>();
    const second = deferred<never>();
    const list = [
      {
        gameId: "00000000-0000-4000-8000-000000000701",
        name: "First",
        revision: 1,
        hostPlayerId: null,
        outcome: "red" as const,
        winner: "red" as const,
        reason: null,
        timelineAvailable: true,

        playedAt: "2026-08-24T18:00:00.000Z",
        day: 2,
        eventCount: 10,
        updatedAt: "2026-08-24T18:00:00.000Z",
      },
      {
        gameId: "00000000-0000-4000-8000-000000000702",
        name: "Second",
        revision: 1,
        hostPlayerId: null,
        outcome: "black" as const,
        winner: "black" as const,
        reason: null,
        timelineAvailable: true,

        playedAt: "2026-08-24T19:00:00.000Z",
        day: 3,
        eventCount: 12,
        updatedAt: "2026-08-24T19:00:00.000Z",
      },
    ];
    const getSession = vi
      .fn()
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{ listCompleted: () => Promise.resolve(list), getSession }}
      />,
    );

    const selector = await screen.findByRole("combobox", { name: "Completed game" });
    await user.selectOptions(selector, list[0]!.gameId);
    await user.selectOptions(selector, list[1]!.gameId);
    second.reject(new Error("newest failed"));
    await screen.findByRole("alert");
    first.reject(new Error("stale failed"));
    await Promise.resolve();
    expect(screen.getByRole("alert")).toHaveTextContent("Unable to load Second");
  });

  it("keeps completed facts without canonical detail and never decodes a raw log as a replay", async () => {
    const user = userEvent.setup();
    const gameId = "00000000-0000-4000-8000-000000000703";
    const summary = {
      gameId,
      name: "Legacy",
      revision: 5,
      hostPlayerId: null,
      outcome: "red" as const,
      winner: "red" as const,
      reason: null,
      timelineAvailable: true,

      playedAt: "2026-08-24T20:00:00.000Z",
      day: 2,
      eventCount: 2,
      updatedAt: "2026-08-24T20:00:00.000Z",
    };
    const game = createSampleGameHistory().game;
    render(
      <GameTimelineScreen
        clubId="00000000-0000-4000-8000-000000000101"
        onBack={() => undefined}
        loaders={{
          listCompleted: () => Promise.resolve([summary]),
          getSession: () =>
            Promise.resolve({
              gameId,
              name: "Legacy",
              revision: 5,
              duplicate: false,
              status: "completed",

              updatedAt: summary.updatedAt,
              state: {
                setup: null,
                game,
                hostPlayerId: null,
                hostName: null,
                playlistId: "",
                log: [
                  {
                    id: "00000000-0000-4000-8000-000000000710",
                    sequence: 1,
                    type: "vote.assigned",
                    phase: "voting",
                    payload: { voterSeat: 2, candidateSeat: 7 },
                    createdAt: "2026-08-24T17:59:00.000Z",
                  },
                  {
                    id: "00000000-0000-4000-8000-000000000711",
                    sequence: 2,
                    type: "player.nominated",
                    phase: "day",
                    payload: { nominatorSeat: 1, candidateSeat: 7, day: 1 },
                    createdAt: "2026-08-24T18:00:00.000Z",
                  },
                ],
                undoHistory: [],
                undoBudget: 0,
                initialGame: null,
                events: [],
                headEventId: null,
                resetReturnEventId: null,
                legacyLog: [],
              },
              results: null,
            }),
        }}
      />,
    );

    await user.selectOptions(
      await screen.findByRole("combobox", { name: "Completed game" }),
      gameId,
    );
    expect(
      await screen.findByText("Timeline detail is unavailable for this game."),
    ).toBeInTheDocument();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByRole("region", { name: "Recorded facts" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /Nomination: Player 1 set Player 7/i })).toBeNull();
    expect(screen.queryByText("Legacy log · state preview unavailable")).toBeNull();
  });
});
