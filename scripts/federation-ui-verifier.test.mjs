/* global URL, structuredClone */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFile } from "node:fs/promises";
import { tsImport } from "tsx/esm/api";

const { checkpoint, collectiveBallotFixture, currentSetupState, expectedBallotAction } =
  await tsImport("./verify-federation-ui.mjs", import.meta.url);
const domain = await tsImport("../packages/game-domain/src/index.ts", import.meta.url);
const { isCurrentGameSessionState } = await tsImport(
  "../apps/web/src/session-outbox.ts",
  import.meta.url,
);
const id = "00000000-0000-4000-8000-000000000301";
function opening() {
  let setup = domain.beginRoleDraw(
    domain.createSetup(Array.from({ length: 10 }, (_, i) => ({ id: `p${i + 1}`, seat: i + 1 }))),
    domain.createSeededRandom(71),
  );
  for (let seat = 1; seat <= 10; seat++) setup = domain.drawRoleForSeat(setup, seat);
  return domain.createGame(domain.completeRoleDraw(setup));
}

test("current setup draft is admitted without selecting a gameplay engine", () => {
  const state = currentSetupState();
  assert.equal(state.playlistId, "");
  assert.equal(state.setup.rulesEdition, undefined);
  assert.equal(state.initialGame, null);
  assert.equal(state.game, null);
  assert.deepEqual(state.events, []);
  assert.equal(isCurrentGameSessionState(state), true);
  assert.equal(
    domain.createSetup(Array.from({ length: 10 }, (_, i) => ({ id: `p${i}`, seat: i + 1 })))
      .rulesEdition,
    undefined,
  );
});

test("browser preconditions are v3 canonical roots with actual domain hashes", () => {
  const game = opening();
  const state = checkpoint(game, { ...currentSetupState(), setup: null }, id);
  assert.equal(state.initialGame.replayVersion, 3);
  assert.equal(Object.hasOwn(state.initialGame, "rulesEdition"), false);
  assert.equal(state.events.length, 1);
  assert.equal(state.events[0].type, "game.checkpointed");
  assert.equal(state.events[0].parentEventId, null);
  assert.equal(state.events[0].gameId, id);
  assert.equal(state.events[0].stateHashAfter, domain.hashGameState(game));
  assert.equal(isCurrentGameSessionState(state), true);
  assert.equal(
    domain.hashGameState(domain.replayGameLog(state.initialGame, state.events, id).game),
    domain.hashGameState(state.game),
  );
});

test("collective fixture reaches an admitted untouched count through the actual repeated tie", () => {
  let game = opening();
  while (game.phase !== "day") game = domain.advanceOpeningPhase(game);
  const decision = collectiveBallotFixture(game);
  assert.equal(decision.phase, "car-crash-decision");
  assert.equal(decision.votingRound, "repeat");
  assert.deepEqual(decision.carCrashSeats, [4, 6]);
  assert.deepEqual(decision.carCrashVotes, {});
  assert.deepEqual(decision.voteAssignments, {});
  assert.equal(decision.carCrashResult, undefined);
  const state = checkpoint(decision, { ...currentSetupState(), setup: null }, id);
  assert.equal(isCurrentGameSessionState(state), true);
  assert.deepEqual(
    state.events.map((event) => event.type),
    ["game.checkpointed"],
  );
  assert.equal(
    domain.hashGameState(domain.replayGameLog(state.initialGame, state.events, id).game),
    domain.hashGameState(decision),
  );
});

test("the live ballot verifier expects one action, including decisive partials and corrections", () => {
  let game = opening();
  while (game.phase !== "day") game = domain.advanceOpeningPhase(game);
  game = domain.nominate(game, game.turnOrder[0], 4);
  game = domain.completeCurrentTurn(game);
  game = domain.nominate(game, game.turnOrder[game.currentTurnIndex], 5);
  while (game.phase === "day") game = domain.completeCurrentTurn(game);
  const record = (voterSeat, candidateSeat) => {
    game = domain.applyGameEvent(game, {
      type: "vote.recorded",
      payload: { voterSeat, candidateSeat },
    });
  };
  for (let seat = 1; seat <= 5; seat++) record(seat, 4);
  assert.equal(expectedBallotAction(game), "Next candidate", "a tie remains possible");
  record(6, 4);
  assert.equal(expectedBallotAction(game), "Next candidate");
  record(6, null);
  assert.equal(expectedBallotAction(game), "Next candidate");
  game = domain.applyGameEvent(game, {
    type: "voting.candidate-selected",
    payload: { candidateSeat: 5 },
  });
  assert.equal(game.phase, "voting");
  assert.equal(expectedBallotAction(game), "Finish voting");
  record(10, null);
  assert.equal(
    expectedBallotAction(game),
    "Finish voting",
    "the final candidate keeps the disabled action during corrections",
  );
});

test("night checkpoint establishes only a precondition, never a Best Move outcome", () => {
  let game = opening();
  while (game.phase !== "day") game = domain.advanceSetupPhase(game);
  game = domain.beginNight(game);
  const template = {
    ...currentSetupState(),
    setup: {
      step: "roles",
      selectedPlayerIds: game.players.map((p) => p.id),
      setup: null,
    },
  };
  const state = checkpoint(game, template, id);
  assert.equal(state.game.phase, "night-mafia");
  assert.equal(state.game.bestMove, undefined);
  assert.equal(state.game.winner, null);
  assert.deepEqual(state.game.shotAssignments, {});
  assert.equal(isCurrentGameSessionState(state), true);
});

test("focused Best Move fixture is an admitted first-shooting precondition, not a selected result", async () => {
  const { bestMoveNightFixture, bestMoveFixtureTargets } = await tsImport(
    "./verify-best-move-ui.mjs",
    import.meta.url,
  );
  const players = Array.from({ length: 11 }, (_, i) => ({
    id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`,
  }));
  const state = bestMoveNightFixture(players, id);
  assert.equal(isCurrentGameSessionState(state), true);
  assert.equal(state.hostPlayerId, players[10].id);
  assert.equal(state.game.phase, "night-mafia");
  assert.equal(state.game.completedGameNights, 1);
  assert.equal(state.game.bestMove, undefined);
  assert.deepEqual(state.game.shotAssignments, {});
  assert.deepEqual(
    state.events.map((event) => event.type),
    ["game.checkpointed"],
  );
  const { victim, targets } = bestMoveFixtureTargets(state);
  assert.equal(victim.role, "citizen");
  assert.equal(targets.includes(victim.seat), false);
  assert.equal(targets.length, 3);
  assert.equal(new Set(targets).size, 3);
  assert.equal(
    state.game.players.filter((p) => p.team === "black" && targets.includes(p.seat)).length,
    2,
  );
  assert.equal(
    domain.hashGameState(domain.replayGameLog(state.initialGame, state.events, id).game),
    domain.hashGameState(state.game),
  );
});

test("focused Best Move mode uses the strict shared runner and rejects conflicting/invalid modes", async () => {
  const { resolveBestMoveUiMode } = await tsImport("./verify-best-move-ui.mjs", import.meta.url);
  assert.equal(resolveBestMoveUiMode({}), "default");
  assert.equal(resolveBestMoveUiMode({ UI_BEST_MOVE_ONLY: "0", UI_HEADER_ONLY: "1" }), "header");
  assert.equal(resolveBestMoveUiMode({ UI_BEST_MOVE_ONLY: "1" }), "best-move");
  for (const env of [
    { UI_BEST_MOVE_ONLY: "true" },
    { UI_BEST_MOVE_ONLY: "1", UI_FEDERATION_ONLY: "1" },
    { UI_BEST_MOVE_ONLY: "1", UI_HEADER_ONLY: "1" },
    { UI_BEST_MOVE_ONLY: "1", UI_UNKNOWN_ONLY: "1" },
  ])
    assert.throws(() => resolveBestMoveUiMode(env));
  const runner = await readFile(new URL("./verify-ui.mjs", import.meta.url), "utf8");
  assert.match(runner, /const verificationMode = resolveBestMoveUiMode\(process\.env\)/);
  assert.match(
    runner,
    /if \(bestMoveOnly\) \{[\s\S]*?runBestMoveScenarios\([\s\S]*?api: federationApi/,
  );
  assert.match(runner, /assertNoPageErrors\(\);[\s\S]*?Best Move integrated verification: PASS/);
});

test("live journeys check the sidebar pair and wait for automatic Best Move entry", async () => {
  const [runner, focused, glow] = await Promise.all(
    ["verify-federation-ui", "verify-best-move-ui", "verify-night-check-glow"].map((name) =>
      readFile(new URL(`./${name}.mjs`, import.meta.url), "utf8"),
    ),
  );
  assert.match(runner, /\.live-side-panel \.timer-advance/);
  assert.match(runner, /\.phase-action-row/);
  assert.match(runner, /checkAction\("Skip Best Move", "Record Best Move"\)/);
  assert.doesNotMatch(runner, /name: "Record Best Move"[^\n]*\.click\(\)/);
  assert.match(focused, /checkAction\(w.skip, w.record\)/);
  assert.doesNotMatch(focused, /button\(w.record\)\.click\(\)/);
  assert.match(
    glow,
    /await other\.click\(\);[\s\S]*?await confirm\.click\(\);[\s\S]*?night-\$\{role\}-result/,
  );
});

test("focused Best Move matrix cannot pass empty, missing, duplicate or mislabeled outcomes", async () => {
  const { assertBestMoveCoverage } = await tsImport("./verify-best-move-ui.mjs", import.meta.url);
  const report = { scenarios: [], interactions: [] };
  for (const locale of ["en", "ru"]) {
    for (const outcome of ["skip-0", "skip-1", "skip-2", "skip-3", "record-3"])
      report.scenarios.push({ locale, outcome });
    for (const name of ["select-retap", "limit-deselect-all", "timer-manual"])
      report.interactions.push({ locale, name });
  }
  assert.doesNotThrow(() => assertBestMoveCoverage(report));
  assert.throws(() => assertBestMoveCoverage({ scenarios: [], interactions: [] }));
  const missing = structuredClone(report);
  missing.scenarios.pop();
  assert.throws(() => assertBestMoveCoverage(missing));
  const duplicate = structuredClone(report);
  duplicate.scenarios[0] = duplicate.scenarios[1];
  assert.throws(() => assertBestMoveCoverage(duplicate));
  const wrongLocale = structuredClone(report);
  wrongLocale.scenarios[0].locale = "de";
  assert.throws(() => assertBestMoveCoverage(wrongLocale));
  const noLimit = structuredClone(report);
  noLimit.interactions.pop();
  assert.throws(() => assertBestMoveCoverage(noLimit));
});

test("corrupted browser root hashes and foreign fields fail closed", () => {
  const state = checkpoint(opening(), { ...currentSetupState(), setup: null }, id);
  assert.throws(() =>
    domain.replayGameLog(
      state.initialGame,
      [{ ...state.events[0], stateHashAfter: `sha256:${"0".repeat(64)}` }],
      id,
    ),
  );
  const invalid = { ...state.game, sheriffChecksPerformed: -1 };
  assert.throws(() => checkpoint(invalid, state, id));
});

test("rules browser mode is opt-in and leaves existing runner modes reachable", async () => {
  const runner = await readFile(new URL("./verify-ui.mjs", import.meta.url), "utf8");
  assert.match(
    runner,
    /const rulesSketchbookOnly = process\.env\.UI_RULES_SKETCHBOOK_ONLY === "1"/,
  );
  assert.match(
    runner,
    /if \(rulesSketchbookOnly\) \{[\s\S]*?tsImport\([\s\S]*?verify-rules-sketchbook-ui\.mjs/,
  );
  for (const mode of ["federationOnly", "headerOnly", "hardeningOnly", "musicOnly", "layoutOnly"]) {
    assert.ok(runner.includes(`if (${mode})`), `${mode} remains reachable`);
  }
  assert.match(runner, /api: federationApi/);
  assert.match(
    runner,
    /assertNoPageErrors\(\);[\s\S]*?Rules sketchbook integrated verification: PASS/,
  );
});

test("rules coverage gate rejects missing, duplicate or mislabeled real destinations", async () => {
  const { assertRulesCoverage } = await tsImport(
    "./verify-rules-sketchbook-ui.mjs",
    import.meta.url,
  );
  const { rulesChapters } = await tsImport(
    "../apps/web/src/features/rules/rules-content.ts",
    import.meta.url,
  );
  const { ruleReferenceIds } = await tsImport(
    "../apps/web/src/features/rules/rule-references.ts",
    import.meta.url,
  );
  const report = { destinations: [], references: [] };
  for (const locale of ["en", "ru"]) {
    report.destinations.push(...rulesChapters.map(({ id }) => ({ locale, id })));
    report.references.push(...ruleReferenceIds.map((id) => ({ locale, id, forced: false })), {
      locale,
      id: "6.2.1",
      forced: true,
    });
  }
  assert.doesNotThrow(() => assertRulesCoverage(report));
  const missing = structuredClone(report);
  missing.destinations.pop();
  assert.throws(() => assertRulesCoverage(missing));
  const duplicate = structuredClone(report);
  duplicate.destinations[0].id = duplicate.destinations[1].id;
  assert.throws(() => assertRulesCoverage(duplicate));
  const wrongReference = structuredClone(report);
  wrongReference.references.find((r) => r.id === "6.2.12").id = "6.2.11";
  assert.throws(() => assertRulesCoverage(wrongReference));
  const missingForced = structuredClone(report);
  missingForced.references = missingForced.references.filter((r) => !r.forced);
  assert.throws(() => assertRulesCoverage(missingForced));
  const narrow = { ...structuredClone(report), viewport: { width: 390, height: 844 } };
  assert.throws(
    () => assertRulesCoverage(narrow),
    "Narrow coverage cannot silently skip keyboard traversal",
  );
  narrow.keyboardTraversal = ["en", "ru"].map((locale) => ({
    locale,
    rows: [
      ...Array.from({ length: 28 }, (_, i) => i),
      ...Array.from({ length: 28 }, (_, i) => 27 - i),
    ].map((index) => ({ index, inside: true })),
  }));
  assert.doesNotThrow(() => assertRulesCoverage(narrow));
  narrow.keyboardTraversal[1].rows[20].inside = false;
  assert.throws(
    () => assertRulesCoverage(narrow),
    "Focus containment alone does not prove a clipped entry is visible",
  );
});

test("federation gameplay scenarios route penalties through real player input, not header Rules", async () => {
  const source = await readFile(new URL("./verify-federation-ui.mjs", import.meta.url), "utf8");
  assert.ok(!source.includes('name: "Rules", exact: true'), "No old header penalty opener");
  assert.ok(!source.includes("Rule help (unavailable)"));
  assert.match(source, /page\.mouse\.down\(\)/);
  assert.match(source, /Input\.dispatchTouchEvent/);
  assert.match(source, /Shift\+F10/);
  assert.ok(
    !source.includes('input: "keyboard"'),
    "Removed authored keyboard menu route must not be used",
  );
  assert.ok(!source.includes("toBeFocused()"), "No app-owned modal return-focus requirement");
  assert.match(source, /Retired keys emit no event/);
  assert.match(source, /Native dialog Escape cancellation/);
  assert.match(source, /openPlayerPenalty\(page, reviewSeat/);
  assert.doesNotMatch(source, /shortcut: false|table-swipe-menu button/);
  assert.match(source, /Final ruling reason[\s\S]*?toHaveValue/);
  assert.match(source, /I reviewed the external recording[\s\S]*?toBeChecked/);
  assert.match(source, /rule-only-removal-\$\{locale\}/);
  assert.match(source, /post-result-victim-shooter-swipe-save-reload-replay/);
  assert.match(source, /assert\.equal\(row\.scenarios\.length, 22\)/);
  assert.match(source, /assert\.equal\(new Set\(scenarioNames\)\.size, row\.scenarios\.length/);
});
