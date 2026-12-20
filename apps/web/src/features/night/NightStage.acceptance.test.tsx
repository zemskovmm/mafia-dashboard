import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  applyGameEvent,
  assignRoleForSeat,
  beginNight,
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createGameLogEntry,
  createInitialGameBaseline,
  createSeededRandom,
  createSetup,
  hashGameState,
  resolveMafiaShots,
  replayGameLog,
  type GameState,
} from "@mafia/game-domain";
import { ClubWorkspace } from "../../App.js";
import { DEFAULT_FANCY_STUFF_SETTINGS } from "../effects/fancy-stuff-preferences.js";
import type {
  Club,
  GameSessionOperation,
  GameSessionState,
  PlayerProfile,
  RemoteGameSession,
} from "../../api/client.js";
import {
  GameSessionOutbox,
  gameSessionStorageKey,
  type CurrentGameSessionEnvelope,
} from "../../session-outbox.js";
import { clearErrorConsole, getErrorConsoleSnapshot } from "../console/error-console.js";
import { I18nProvider } from "../../i18n/I18nProvider.js";
import { expectServerAcceptsEvent } from "../../test-game-event-contract.js";

const api = vi.hoisted(() => ({
  listPlayers: vi.fn(),
  listActiveGameSessions: vi.fn(),
  listCompletedGameSessions: vi.fn(),
  getAppVersion: vi.fn(),
  checkServerReady: vi.fn(),
  getMusicAccountStatus: vi.fn(),
  saveGameSessionOperation: vi.fn(),
  getGameSession: vi.fn(),
}));
vi.mock(import("../../api/client.js"), async (original) => ({ ...(await original()), ...api }));
const club: Club = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "Physical counts",
  city: "Test",
  headerLogo: null,
  cardLogo: null,
  language: "en",
  bestMoveEnabled: true,
  role: "manager",
  createdAt: "2026-10-14T16:00:00Z",
  updatedAt: "2026-10-14T16:00:00Z",
};
const hostPlayerId = "00000000-0000-4000-8000-000000000011";
const gameId = "00000000-0000-4000-8000-000000000399";
const initialNight = () => {
  let setup = beginRoleDraw(
    createSetup(
      Array.from({ length: 10 }, (_, i) => ({
        id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
        seat: i + 1,
      })),
    ),
    createSeededRandom(13),
  );
  for (let seat = 1; seat <= 10; seat++)
    setup = assignRoleForSeat(
      setup,
      seat,
      seat === 1 ? "sheriff" : seat === 10 ? "don" : seat >= 8 ? "mafia" : "citizen",
    );
  let game = createGame(completeRoleDraw(setup));
  game = applyGameEvent(game, { type: "phase.changed", payload: { to: "sheriff-identification" } });
  game = applyGameEvent(game, { type: "phase.changed", payload: { to: "day" } });
  return beginNight(game);
};
const priorDeathsNightResult = () => {
  const game = initialNight();
  const priorDeaths = {
    ...game,
    players: game.players.map((player) =>
      player.role === "don" || player.role === "sheriff"
        ? { ...player, status: "eliminated" as const }
        : player,
    ),
    nightCheckEligibility: { don: false, sheriff: false },
  };
  return resolveMafiaShots(priorDeaths).game;
};
const session = (state: GameSessionState): RemoteGameSession => ({
  gameId,
  name: "Physical observations",
  revision: 1,
  duplicate: false,
  status: "active",
  updatedAt: "2026-10-14T16:00:00Z",
  state,
  results: null,
});
const activate = (remote: RemoteGameSession) =>
  new GameSessionOutbox({
    storage: window.localStorage,
    clubId: club.id,
    createId: () => crypto.randomUUID(),
    save: vi.fn(),
  }).activateRemote(remote);
const seed = (game: GameState) => {
  const root = createGameLogEntry({
    gameId,
    id: crypto.randomUUID(),
    sequence: 1,
    parentEventId: null,
    createdAt: "2026-10-14T16:00:00Z",
    before: game,
    draft: { type: "game.checkpointed", payload: {} },
  });
  const state: GameSessionState = {
    setup: null,
    game,
    hostPlayerId,
    playlistId: "",
    log: [],
    undoHistory: [],
    undoBudget: 0,
    initialGame: createInitialGameBaseline(game),
    events: [root.entry],
    headEventId: root.entry.id,
    resetReturnEventId: null,
    legacyLog: [],
  };
  activate(session(state));
};
const envelope = (): CurrentGameSessionEnvelope =>
  JSON.parse(window.localStorage.getItem(gameSessionStorageKey)!);
const current = () => envelope().current!.state;
const game = () => current().game as GameState;
const sidebarActions = () =>
  document.querySelectorAll(".live-side-panel .phase-action-row > button");
const renderWorkspace = (locale: "en" | "ru" = "en") =>
  render(
    <I18nProvider locale={locale}>
      <ClubWorkspace
        club={{ ...club, language: locale }}
        fancyStuff={DEFAULT_FANCY_STUFF_SETTINGS}
        onFancyStuffChange={() => undefined}
        onExit={() => undefined}
        onEditClub={() => undefined}
        onDeleteClub={async () => undefined}
      />
    </I18nProvider>,
  );
let capturedRemote: RemoteGameSession;
beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearErrorConsole();
  api.listPlayers.mockResolvedValue(
    Array.from({ length: 11 }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
      nickname: `Player ${i + 1}`,
      consent: false,
      clubAccess: "none",
      firstName: null,
      lastName: null,
      email: null,
      consentAt: null,
      createdAt: "2026-10-14T16:00:00Z",
      updatedAt: "2026-10-14T16:00:00Z",
      lastPlayedAt: null,
      statistics: {},
    })) as PlayerProfile[],
  );
  api.listActiveGameSessions.mockResolvedValue([]);
  api.listCompletedGameSessions.mockResolvedValue([]);
  api.getAppVersion.mockResolvedValue("1.0.0");
  api.checkServerReady.mockResolvedValue(undefined);
  api.getMusicAccountStatus.mockResolvedValue({
    configured: false,
    connected: false,
    accountLabel: null,
  });
  api.saveGameSessionOperation
    .mockReset()
    .mockImplementation(async (id: string, operation: GameSessionOperation) => {
      expect(id).toBe(gameId);
      capturedRemote = JSON.parse(JSON.stringify({ ...session(operation.state), revision: 2 }));
      return capturedRemote;
    });
});
afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  clearErrorConsole();
  vi.restoreAllMocks();
});

describe("App physical-count acceptance and recovery", () => {
  it("remembers the Table shooting layout without saving or changing the game", async () => {
    const user = userEvent.setup();
    seed(initialNight());
    const first = renderWorkspace();
    const openLayout = async () => {
      await user.click(await screen.findByRole("button", { name: "Open Manage menu" }));
      const drawer = within(screen.getByRole("dialog", { name: "Manage" }));
      await user.click(drawer.getByRole("button", { name: "Preferences" }));
      await user.click(drawer.getByRole("button", { name: "Appearance" }));
      return drawer.getByRole("combobox", { name: "Mafia shooting layout" });
    };
    await screen.findByRole("button", { name: "Assign all Mafia shots to Player 9" });
    await screen.findByRole("button", { name: "Saved to server · tap to check connection" });
    api.saveGameSessionOperation.mockClear();
    const before = current();
    const layout = await openLayout();
    expect(layout).toHaveValue("original");
    expect(
      within(layout)
        .getAllByRole("option")
        .map((option) => option.textContent),
    ).toEqual(["Original", "Shooter strip", "Card focus"]);
    await user.selectOptions(layout, "strip");
    expect(document.querySelectorAll(".seat-actions .shooter-button")).toHaveLength(0);
    expect(sidebarActions()).toHaveLength(3);
    expect(current()).toEqual(before);
    expect(api.saveGameSessionOperation).not.toHaveBeenCalled();
    first.unmount();
    renderWorkspace();
    expect(await openLayout()).toHaveValue("strip");
  });

  it.each(["original", "strip"])(
    "resets only the %s draft and preserves repeated shots for evaluation and replay",
    async (layout) => {
      const user = userEvent.setup();
      seed(initialNight());
      window.localStorage.setItem("mafia-dashboard.shooting-layout.v1", layout);
      renderWorkspace();
      const button = (name: string) => screen.getByRole("button", { name });
      const target = () => document.querySelector('.seat-anchor[data-seat="3"] .player-seat')!;
      await screen.findByRole("button", { name: "Assign all Mafia shots to Player 3" });
      const reset = screen.queryByRole("button", { name: "Reset shot assignments" });
      expect(reset).toBeDisabled();
      const mode = button("Observed multiple shooting");
      const evaluate = button("Evaluate Mafia shots");
      const strip = screen.getByRole("group", { name: "Shooter strip" });
      const row = document.querySelector(".live-side-panel .phase-action-row");
      expect(strip.closest(".live-side-panel")).not.toBeNull();
      expect(strip.nextElementSibling).toBe(row);
      expect(document.querySelector(".round-table .shooter-strip")).toBeNull();
      const actions = sidebarActions();
      expect(actions).toHaveLength(3);
      expect(actions[0]).toBe(reset);
      expect(actions[1]).toBe(mode);
      expect(actions[2]).toBe(evaluate);
      await user.click(target());
      expect(game().shotAssignments).toEqual({ 8: 3, 9: 3, 10: 3 });
      await user.click(button("Select shooter #8"));
      await user.click(document.querySelector('.seat-anchor[data-seat="4"] .player-seat')!);
      expect(game().shotAssignments).toEqual({ 8: 4, 9: 3, 10: 3 });
      await user.click(mode);
      await user.click(target());
      await user.click(target());
      expect(game().shotObservations).toHaveLength(2);
      const before = current();
      await user.click(button("Reset shot assignments"));
      expect(game().shotAssignments).toEqual({});
      expect(current().events).toEqual(before.events);
      expect(game().shotObservations).toEqual((before.game as GameState).shotObservations);
      const feedback =
        layout === "strip"
          ? target()
          : document.querySelector('.seat-anchor[data-seat="3"] .seat-actions');
      expect(feedback).toHaveTextContent("+2");
      expect(mode).toHaveAttribute("aria-pressed", "false");
      expect(button("Select all shooters")).toHaveAttribute("aria-pressed", "true");
      await user.click(target());
      await user.click(evaluate);
      expect(game().nightResult).toEqual({ kind: "miss" });
      expect(hashGameState(replayGameLog(current().initialGame!, current().events).game)).toBe(
        hashGameState(game()),
      );
    },
  );

  it("opens one card's choices without assigning a shot and keeps the count across layouts", async () => {
    const user = userEvent.setup();
    seed(initialNight());
    window.localStorage.setItem("mafia-dashboard.shooting-layout.v1", "focus");
    renderWorkspace();
    const button = (name: string) => screen.getByRole("button", { name });
    const card = (seat: number) => button(`Choose shooters for Player ${seat}`);
    await screen.findByRole("button", { name: "Observed multiple shooting" });
    expect(sidebarActions()).toHaveLength(3);
    const strip = within(screen.getByRole("group", { name: "Shooter strip" }));
    expect(strip.getByRole("button", { name: "Select all shooters" })).toBeDisabled();
    expect(document.querySelectorAll(".shooter-button")).toHaveLength(0);
    await user.click(card(2));
    expect(game().shotAssignments).toEqual({});
    const table = document.querySelector(".round-table")!;
    expect(table.querySelectorAll(".focus-choices .shooter-button")).toHaveLength(3);
    expect(table.getAttribute("style")).toContain("--focus-angle");
    expect(document.querySelector(".live-side-panel .focus-choices")).toBeNull();
    await user.click(strip.getByRole("button", { name: "Assign all Mafia shots to Player 2" }));
    await user.click(card(2));
    expect(document.querySelectorAll(".shooter-button")).toHaveLength(0);
    await user.click(card(4));
    await user.click(
      within(screen.getByRole("group", { name: "Choose shooters for Player 4" })).getByRole(
        "button",
        { name: "Assign shooter 9 to target Player 4" },
      ),
    );
    expect(
      strip.getByRole("button", { name: "Remove shooter 9 from target Player 4" }),
    ).toHaveAttribute("aria-pressed", "true");
    expect(game().shotAssignments).toEqual({ 8: 2, 9: 4, 10: 2 });
    await user.click(button("Observed multiple shooting"));
    await user.click(strip.getByRole("button", { name: "Record observed shot by #9 at Player 4" }));
    expect(card(4)).toHaveAccessibleDescription(/Extra shots by #9: 1/);
    const saved = current();
    expect(card(4)).toHaveAttribute("aria-pressed", "true");
    await user.click(card(4));
    expect(card(4)).toHaveAttribute("aria-pressed", "false");
    expect(document.querySelector(".focus-choices")).toBeNull();
    await user.click(card(3));
    await user.click(card(6));
    expect(
      strip.getByRole("button", { name: "Record observed shots by all Mafia at Player 6" }),
    ).toBeEnabled();
    await user.click(table);
    expect(document.querySelector(".focus-choices")).toBeNull();
    expect(strip.getByRole("button", { name: "Select all shooters" })).toBeDisabled();
    expect(current()).toEqual(saved);
    await user.click(button("Open Manage menu"));
    await user.click(button("Preferences"));
    await user.click(button("Appearance"));
    await user.selectOptions(
      screen.getByRole("combobox", { name: "Mafia shooting layout" }),
      "strip",
    );
    await user.click(button("Close menu"));
    expect(button("Observed multiple shooting")).toHaveAttribute("aria-pressed", "true");
    expect(button("Record observed shots by all Mafia at Player 4")).toHaveTextContent("+1");
    expect(current()).toEqual(saved);
    expect(button("Observed multiple shooting")).toHaveTextContent(/^$/);
    await user.click(button("Ledger"));
    const observe = button("Observed multiple shooting");
    expect(observe).toHaveAttribute("aria-pressed", "true");
    expect(observe).toHaveTextContent("Observed multiple shooting");
    expect(button("Evaluate Mafia shots")).toHaveTextContent("Evaluate Mafia shots");
    expect(observe.closest(".live-side-panel .phase-action-row")).not.toBeNull();
    expect(observe.nextElementSibling).toBe(button("Evaluate Mafia shots"));
    expect(document.querySelector(".shooter-strip")).toBeNull();
    expect(screen.queryByRole("button", { name: "Reset shot assignments" })).toBeNull();
    expect(current()).toEqual(saved);
  });

  it.each(["en", "ru"] as const)(
    "accepts displayed provisional assignments atomically in %s and restores the private facts",
    async (locale) => {
      const user = userEvent.setup();
      const initial = initialNight();
      seed(initial);
      const view = renderWorkspace(locale);
      await user.click(
        await screen.findByRole("button", {
          name:
            locale === "en"
              ? "Assign all Mafia shots to Player 9"
              : "Назначить все выстрелы мафии в игрока Player 9",
        }),
      );
      expect(game().shotAssignments).toEqual({ 8: 9, 9: 9, 10: 9 });
      expect(current().events).toHaveLength(1);
      const toggleLabel =
        locale === "en" ? "Observed multiple shooting" : "Зафиксирована многократная стрельба";
      expect(sidebarActions()).toHaveLength(3);
      const table = document.querySelector(".round-table")!;
      expect(table.querySelectorAll(".seat-actions .shooter-button")).toHaveLength(30);
      expect(table.querySelector(".phase-action-row")).toBeNull();
      await user.click(screen.getByRole("button", { name: toggleLabel }));
      expect(screen.queryByRole("dialog")).toBeNull();
      expect(current().events).toHaveLength(1);
      expect(game().shotObservations).toBeUndefined();
      expect(resolveMafiaShots(game()).result).toEqual({ kind: "kill", targetSeat: 9 });
      const target = (seat: number) =>
        screen.getByRole("button", {
          name:
            locale === "en"
              ? `Record observed shot by #8 at Player ${seat}`
              : `Записать наблюдаемый выстрел №8 в игрока Player ${seat}`,
        });
      await user.click(target(9));
      await user.click(target(9));
      await user.click(target(7));
      expect(game().shotAssignments).toEqual({ 8: 9, 9: 9, 10: 9 });
      expect(game().shotObservations).toEqual([
        { shooterSeat: 8, targetSeat: 9, additional: true },
        { shooterSeat: 8, targetSeat: 9, additional: true },
        { shooterSeat: 8, targetSeat: 7, additional: true },
      ]);
      const expectShotFeedback = () => {
        expect(document.querySelectorAll(".shooter-button.has-additional-shots")).toHaveLength(2);
        expect(document.querySelector('.seat-anchor[data-seat="9"] .shooter-button')).toHaveClass(
          "is-selected",
          "has-additional-shots",
        );
        expect(document.querySelector('.seat-anchor[data-seat="7"] .shooter-button')).toHaveClass(
          "has-additional-shots",
        );
        expect(
          document.querySelector('.seat-anchor[data-seat="7"] .shooter-button'),
        ).not.toHaveClass("is-selected");
      };
      expectShotFeedback();
      const accepted = current();
      expect(hashGameState(replayGameLog(accepted.initialGame!, accepted.events).game)).toBe(
        hashGameState(game()),
      );
      await expectServerAcceptsEvent(initial, {
        type: "mafia.shots-observed",
        payload: {
          shotAssignments: { 8: 9, 9: 9, 10: 9 },
          observations: [{ shooterSeat: 8, targetSeat: 9 }],
        },
      });
      await waitFor(() => expect(capturedRemote.state.events).toEqual(accepted.events));
      view.unmount();
      const recovered = renderWorkspace(locale);
      expect(game().shotObservations).toEqual((accepted.game as GameState).shotObservations);
      expect(screen.getByRole("button", { name: toggleLabel })).toHaveAttribute(
        "aria-pressed",
        "false",
      );
      expectShotFeedback();
      recovered.unmount();
      // This is the real remote admission/local-cache path, with IO mocked only at the API boundary.
      window.localStorage.clear();
      activate(capturedRemote);
      renderWorkspace(locale);
      expect(game().shotAssignments).toEqual({ 8: 9, 9: 9, 10: 9 });
      expect(game().shotObservations).toEqual((accepted.game as GameState).shotObservations);
      expectShotFeedback();
      // Ordinary corrections after restoration do not erase accepted physical facts.
      await user.click(
        await screen.findByRole("button", {
          name:
            locale === "en"
              ? "Assign all Mafia shots to Player 7"
              : "Назначить все выстрелы мафии в игрока Player 7",
        }),
      );
      expect(game().shotAssignments).toEqual({ 8: 7, 9: 7, 10: 7 });
      expect(game().shotObservations).toEqual((accepted.game as GameState).shotObservations);
      expect(document.querySelectorAll(".shooter-button.has-additional-shots")).toHaveLength(2);
      await user.click(
        await screen.findByRole("button", {
          name: locale === "en" ? "Evaluate Mafia shots" : "Определить результат выстрелов мафии",
        }),
      );
      expect(game().nightResult).toEqual({ kind: "miss" });
      expect(game().players.every((p) => p.status === "active")).toBe(true);
      expect(getErrorConsoleSnapshot()).toEqual([]);
    },
  );

  it("continues physical shooting after manual removal without losing prior observations", async () => {
    const user = userEvent.setup();
    seed(initialNight());
    const view = renderWorkspace();
    await user.click(await screen.findByRole("button", { name: "Observed multiple shooting" }));
    await user.click(
      screen.getByRole("button", { name: "Record observed shot by #8 at Player 2" }),
    );
    expect(game().shotObservations).toEqual([{ shooterSeat: 8, targetSeat: 2, additional: false }]);
    await user.click(screen.getByRole("button", { name: "Ledger" }));
    await user.click(screen.getByRole("button", { name: "Penalty for Player 8" }));
    const dialog = within(screen.getByRole("dialog"));
    await user.selectOptions(dialog.getByLabelText("Discipline action"), "manual-removal");
    await user.selectOptions(dialog.getByLabelText("Removal reason"), "other");
    await user.click(dialog.getByRole("button", { name: "Remove player" }));
    expect(game().players.find((player) => player.seat === 8)?.status).toBe("eliminated");
    await user.click(
      screen.getByRole("button", { name: "Record observed shot by #9 at Player 3" }),
    );
    expect(game().shotAssignments).toEqual({ 8: 2, 9: 3 });
    expect(game().shotObservations).toEqual([
      { shooterSeat: 8, targetSeat: 2, additional: false },
      { shooterSeat: 9, targetSeat: 3, additional: false },
    ]);
    const accepted = current();
    expect(accepted.events.map((event) => event.type)).toEqual([
      "game.checkpointed",
      "mafia.shots-observed",
      "player.manually-removed",
      "mafia.shots-observed",
    ]);
    expect(hashGameState(replayGameLog(accepted.initialGame!, accepted.events).game)).toBe(
      hashGameState(game()),
    );
    await waitFor(() => expect(capturedRemote.state.events).toEqual(accepted.events));
    view.unmount();
    renderWorkspace();
    expect(game().shotAssignments).toEqual({ 8: 2, 9: 3 });
    expect(game().shotObservations).toEqual((accepted.game as GameState).shotObservations);
    expect(game().manualRemovals).toEqual([{ seat: 8, reason: "other" }]);
    expect(getErrorConsoleSnapshot()).toEqual([]);
  });

  it("keeps a check target local across Table and Ledger until confirmation", async () => {
    const user = userEvent.setup();
    const initial = applyGameEvent(resolveMafiaShots(initialNight()).game, {
      type: "phase.changed",
      payload: { to: "night-don" },
    });
    seed(initial);
    renderWorkspace();
    const button = (name: string) => screen.getByRole("button", { name });
    await screen.findByRole("button", { name: "Saved to server · tap to check connection" });
    const before = current();
    api.saveGameSessionOperation.mockClear();
    await user.click(button("Don check Player 1"));
    expect(button("Don check").closest(".live-side-panel")).not.toBeNull();
    expect(button("Don check")).toBeEnabled();
    await user.click(button("Ledger"));
    expect(button("Don check Player 1")).toHaveAttribute("aria-pressed", "true");
    expect(button("Don check").closest(".live-side-panel")).not.toBeNull();
    expect(current()).toEqual(before);
    expect(api.saveGameSessionOperation).not.toHaveBeenCalled();
    await user.click(button("Don check"));
    expect(current().events.at(-1)).toMatchObject({
      type: "don.checked",
      payload: { targetSeat: 1, match: true },
    });
    expect(game().checkResult).toMatchObject({ targetSeat: 1, match: true, secret: true });
    expect(hashGameState(replayGameLog(current().initialGame!, current().events).game)).toBe(
      hashGameState(game()),
    );
    await user.click(button("Undo last action"));
    expect(button("Don check Player 1")).toHaveAttribute("aria-pressed", "false");
    expect(button("Don check")).toBeDisabled();
    expect(game().checkResult).toBeUndefined();
  });

  it("persists a later-night deceased Don/Sheriff opening through App, replay, reload and Undo", async () => {
    const user = userEvent.setup();
    const initial = priorDeathsNightResult();
    seed(initial);
    const view = renderWorkspace();

    await user.click(await screen.findByRole("button", { name: /continue night/i }));
    expect(game()).toMatchObject({
      phase: "night-don",
      nightCheckEligibility: { don: true, sheriff: true },
    });
    expect(current().events.at(-1)).toMatchObject({
      type: "night.check-windows-opened",
      payload: { roles: ["don", "sheriff"] },
    });
    const accepted = current();
    expect(hashGameState(replayGameLog(accepted.initialGame!, accepted.events).game)).toBe(
      hashGameState(game()),
    );
    await expectServerAcceptsEvent(initial, {
      type: "night.check-windows-opened",
      payload: { roles: ["don", "sheriff"] },
    });
    await waitFor(() => expect(capturedRemote.state.events).toEqual(accepted.events));

    view.unmount();
    window.localStorage.clear();
    activate(capturedRemote);
    renderWorkspace();
    expect(game()).toMatchObject({
      phase: "night-don",
      nightCheckEligibility: { don: true, sheriff: true },
    });
    await user.click(screen.getByRole("button", { name: "Undo last action" }));
    expect(game()).toMatchObject({
      phase: "night-mafia-result",
      nightCheckEligibility: { don: false, sheriff: false },
    });
    await user.click(screen.getByRole("button", { name: /continue night/i }));
    expect(game().phase).toBe("night-don");
    expect(getErrorConsoleSnapshot()).toEqual([]);
  });

  it.each(["skip", "removal"] as const)(
    "preserves the deceased Sheriff window through Don %s, save, reload, consumption and Undo",
    async (route) => {
      const user = userEvent.setup();
      const base = initialNight();
      const shooting = resolveMafiaShots({
        ...base,
        players: base.players.map((p) =>
          p.role === "sheriff" ? { ...p, status: "eliminated" } : p,
        ),
        nightCheckEligibility: { don: true, sheriff: false },
      }).game;
      const initial =
        route === "skip"
          ? applyGameEvent(shooting, { type: "phase.changed", payload: { to: "night-don" } })
          : applyGameEvent(
              applyGameEvent(shooting, {
                type: "night.check-windows-opened",
                payload: { roles: ["sheriff"] },
              }),
              {
                type: "discipline.removal-observed",
                payload: {
                  seat: 10,
                  stage: "don-check",
                  rule: "6.2.3",
                  reason: "",
                  checkInProgress: false,
                },
              },
            );
      seed(initial);
      const view = renderWorkspace();
      if (route === "removal") {
        const prompt = await screen.findByText("Sheriff check pending");
        expect(screen.getByRole("heading", { name: `Night ${initial.day + 1}` })).toBeVisible();
        expect(prompt.closest('[role="status"]')).not.toBeNull();
        const center = prompt.closest(".table-center");
        expect(center).not.toHaveTextContent("Night complete");
        expect(center).not.toHaveTextContent("Mafia missed");
      }
      await user.click(
        await screen.findByRole("button", {
          name: route === "skip" ? "Skip Don check" : "Proceed to Sheriff check",
        }),
      );
      expect(game()).toMatchObject({ phase: "night-sheriff", pendingSheriffCheckDay: initial.day });
      const draft = {
        type: "night.check-windows-opened",
        payload: { roles: ["sheriff"] },
      } as const;
      expect(current().events.at(-1)).toMatchObject(draft);
      await expectServerAcceptsEvent(initial, draft);
      const accepted = current();
      await waitFor(() => expect(capturedRemote.state.events).toEqual(accepted.events));
      view.unmount();
      window.localStorage.clear();
      activate(capturedRemote);
      renderWorkspace();
      expect(game()).toMatchObject({ phase: "night-sheriff", pendingSheriffCheckDay: initial.day });
      await user.click(await screen.findByRole("button", { name: "Skip Sheriff check" }));
      expect(game()).toMatchObject({ phase: "night-resolution", sheriffChecksPerformed: 0 });
      expect(game().pendingSheriffCheckDay).toBeUndefined();
      expect(screen.queryByRole("button", { name: "Proceed to Sheriff check" })).toBeNull();
      await user.click(screen.getByRole("button", { name: "Undo last action" }));
      expect(game()).toMatchObject({ phase: "night-sheriff", pendingSheriffCheckDay: initial.day });
      expect(hashGameState(replayGameLog(current().initialGame!, current().events).game)).toBe(
        hashGameState(game()),
      );
      expect(getErrorConsoleSnapshot()).toEqual([]);
    },
  );

  it("finishes zero support through the actual App acceptance, restoration and Undo path", async () => {
    const user = userEvent.setup();
    const initial = {
      ...initialNight(),
      phase: "car-crash-decision" as const,
      carCrashSeats: [4, 6],
      carCrashVotes: {},
    };
    seed(initial);
    const view = renderWorkspace();
    await user.click(await screen.findByRole("button", { name: "Finish voting" }));
    expect(game()).toMatchObject({
      phase: "car-crash-result",
      carCrashVotes: {},
      carCrashResult: { eliminate: false, yesVotes: 0, eligibleVoters: 10, seats: [4, 6] },
    });
    const accepted = current();
    expect(accepted.events.at(-1)?.type).toBe("car-crash.count-completed");
    expect(accepted.undoBudget).toBe(1);
    expect(hashGameState(replayGameLog(accepted.initialGame!, accepted.events).game)).toBe(
      hashGameState(game()),
    );
    view.unmount();
    renderWorkspace();
    expect(game().phase).toBe("car-crash-result");
    await user.click(screen.getByRole("button", { name: "Undo last action" }));
    expect(game().phase).toBe("car-crash-decision");
    expect(game().carCrashVotes).toEqual({});
    expect(game().carCrashResult).toBeUndefined();
    await user.click(screen.getByRole("button", { name: "Finish voting" }));
    await user.click(screen.getByRole("button", { name: "Continue" }));
    expect(game().phase).toBe("night-mafia");
    expect(game().players.every((p) => p.status === "active")).toBe(true);
    expect(getErrorConsoleSnapshot()).toEqual([]);
  });

  it.each(["en", "ru"] as const)(
    "retains repeated seat-specific details in the private %s Log",
    async (locale) => {
      const user = userEvent.setup();
      seed(initialNight());
      renderWorkspace(locale);
      await user.click(
        await screen.findByRole("button", {
          name:
            locale === "en" ? "Observed multiple shooting" : "Зафиксирована многократная стрельба",
        }),
      );
      await user.click(
        screen.getByRole("button", {
          name:
            locale === "en"
              ? "Record observed shots by all Mafia at Player 9"
              : "Записать наблюдаемые выстрелы всей мафии в игрока Player 9",
        }),
      );
      expect(document.querySelectorAll(".shooter-button.is-selected")).toHaveLength(3);
      expect(document.querySelectorAll(".shooter-button.has-additional-shots")).toHaveLength(0);
      await user.click(
        screen.getByRole("button", {
          name:
            locale === "en"
              ? "Record observed shots by all Mafia at Player 9"
              : "Записать наблюдаемые выстрелы всей мафии в игрока Player 9",
        }),
      );
      expect(game().shotObservations).toHaveLength(6);
      expect(
        document.querySelectorAll(".shooter-button.is-selected.has-additional-shots"),
      ).toHaveLength(3);
      expect(
        game()
          .shotObservations?.slice(0, 3)
          .every((shot) => !shot.additional),
      ).toBe(true);
      expect(
        game()
          .shotObservations?.slice(3)
          .every((shot) => shot.additional),
      ).toBe(true);
      await user.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Open game log" : "Открыть журнал игры",
        }),
      );
      const log = within(
        screen.getByRole("dialog", { name: locale === "en" ? "Game log" : "Журнал игры" }),
      );
      expect(
        log.getAllByText(
          locale === "en" ? "Physical shots observed" : "Зафиксированы физические выстрелы",
        ),
      ).toHaveLength(2);
      for (const [index, shooter] of [8, 9, 10].entries())
        expect(
          log.getAllByText(
            locale === "en"
              ? `Shot ${index + 1}: shooter #${shooter} → target #9`
              : `Выстрел ${index + 1}: стрелок №${shooter} → цель №9`,
          ),
        ).toHaveLength(2);
      await user.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Close game log" : "Закрыть журнал игры",
        }),
      );
      await user.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Undo last action" : "Отменить последнее действие",
        }),
      );
      expect(game().shotObservations).toHaveLength(3);
      expect(game().shotObservations?.every((shot) => !shot.additional)).toBe(true);
      expect(document.querySelectorAll(".shooter-button.has-additional-shots")).toHaveLength(0);
      await user.click(
        screen.getByRole("button", {
          name: locale === "en" ? "Undo last action" : "Отменить последнее действие",
        }),
      );
      expect(game().shotObservations).toBeUndefined();
      expect(game().shotAssignments).toEqual({});
    },
  );
});
