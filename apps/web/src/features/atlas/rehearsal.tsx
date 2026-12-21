// Standalone rehearsal entry only. No dashboard session, server or session outbox.
import { useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  advanceOpeningPhase,
  completeCurrentTurn,
  nominate,
  selectHostVotingCandidate,
  recordHostVote,
  resolveVote,
  beginCarCrash,
  completeEliminations,
  completeNight,
  completeMafiaShots,
  resolveMafiaShots,
  skipDonCheck,
  skipSheriffCheck,
  type GameState,
} from "@mafia/game-domain";
import { LiveSidePanel } from "../game/LiveSidePanel.js";
import { I18nProvider, useMessages } from "../../i18n/I18nProvider.js";
import { rehearsalMessages, type RehearsalKey } from "./rehearsalMessages.js";
import { PlayerDirectoryProvider } from "../players/player-display.js";
import { deal, embeddedVoices, profiles } from "./practice.js";
import type { AtlasHandle } from "./clock.js";
import "./rehearsal.css";

function script() {
  const steps: { title: RehearsalKey; seat?: number; game: GameState }[] = [];
  const add = (game: GameState, title: RehearsalKey, seat?: number) => {
    steps.push({ title, seat, game });
    return game;
  };
  let g = add(deal(), "planning");
  g = add(advanceOpeningPhase(g), "greeting");
  g = add(advanceOpeningPhase(g), "morning");
  for (let i = 1; i < 10; i++) {
    if (i <= 2) g = nominate(g, i, i + 6);
    g = add(completeCurrentTurn(g), "speaker", i + 1);
  }
  g = add(completeCurrentTurn(g), "vote", 7);
  const ballot = (votes: number) => {
    for (let i = 1; i <= votes; i++) g = recordHostVote(g, i, 7);
    return selectHostVotingCandidate(g, 8);
  };
  g = add(ballot(5), "vote", 8);
  g = add(beginCarCrash(g, resolveVote(g).seats), "tie");
  g = add(completeCurrentTurn(g), "short");
  g = add(completeCurrentTurn(g), "revote", 7);
  g = add(ballot(4), "revote", 8);
  g = add(completeEliminations(g, resolveVote(g).seats), "farewell");
  g = add(completeCurrentTurn(g), "hunt");
  g = completeMafiaShots(resolveMafiaShots(g).game);
  if (g.phase === "night-don") g = skipDonCheck(g);
  if (g.phase === "night-sheriff") g = skipSheriffCheck(g);
  g = add(completeNight(g), "second");
  // Sample alternative final calls, not computed outcomes of the practice ballot.
  add({ ...g, phase: "finished", winner: "red" }, "red");
  add({ ...g, phase: "finished", winner: "black" }, "black");
  return steps;
}
const steps = script();
const voices = embeddedVoices();
const sections = [
  { start: 0, title: "opening" },
  { start: 2, title: "day" },
  { start: 12, title: "voting" },
  { start: 18, title: "night" },
  { start: 21, title: "results" },
] as const;
function RehearsalApp() {
  const [locale, setLocale] = useState<"ru" | "en">("ru");
  return (
    <I18nProvider locale={locale} onLocaleChange={setLocale}>
      <Rehearsal />
    </I18nProvider>
  );
}
function Rehearsal() {
  const { locale, setLocale, t } = useMessages(rehearsalMessages);
  const title = (cue: (typeof steps)[number]) => t(cue.title, cue.seat ? { seat: cue.seat } : {});
  const [index, setIndex] = useState(-1);
  const control = useRef<AtlasHandle>(null);
  const step = steps[index];
  const play = (i: number) => {
    const target = steps[i];
    if (!target) return;
    const before = steps[i >= 21 ? 20 : i - 1]?.game ?? null;
    control.current?.transition(before, target.game);
    setIndex(i);
  };
  return (
    <PlayerDirectoryProvider profiles={profiles}>
      <main className="rehearsal">
        <header>
          <span className="wordmark">
            {t("club")} <b> / </b> {t("brand")}
          </span>
          <button onClick={() => setLocale(locale === "ru" ? "en" : "ru")}>{t("language")}</button>
        </header>
        <section className="stage">
          <div>
            <div className="stage-kicker">{t("label")}</div>
            <h1>{step ? title(step) : t("title")}</h1>
            <p>{t(step?.game.phase === "night-mafia" ? "privateCalls" : "directions")}</p>
            <div className="stage-controls">
              <button disabled={!step} onClick={() => play(index)}>
                {t("replay")}
              </button>
              <button className="primary" onClick={() => play((index + 1) % steps.length)}>
                {t(index < 0 ? "start" : index === steps.length - 1 ? "restart" : "next")}
              </button>
            </div>
          </div>
          <LiveSidePanel
            game={step?.game ?? null}
            atlas={{
              owner: "standalone-rehearsal",
              live: true,
              reset: 0,
              control,
              initialVoices: voices,
            }}
          >
            {null}
          </LiveSidePanel>
        </section>
        <div className="cue-list">
          {sections.map((section, s) => (
            <section key={section.start}>
              <h2>{t(section.title)}</h2>
              <div>
                {steps.slice(section.start, sections[s + 1]?.start).map((cue, n) => {
                  const i = section.start + n;
                  return (
                    <button key={i} aria-pressed={i === index} data-cue={i} onClick={() => play(i)}>
                      {s === 1 && n ? `№ ${n + 1}` : title(cue)}
                    </button>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
        <footer>{t("notice")}</footer>
      </main>
    </PlayerDirectoryProvider>
  );
}
createRoot(document.getElementById("root")!).render(<RehearsalApp />);
