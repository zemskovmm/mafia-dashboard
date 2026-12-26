import {
  type ComponentType,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { countVotes, type GameState } from "@mafia/game-domain";
import { Hand, VolumeX } from "lucide-react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { FederationJudgeDialog } from "../game/FederationJudgeDialog.js";
import { usePlayerDisplayName } from "../players/player-display.js";
import { calls, groups, speechKey } from "./calls.js";
import { AtlasAudio, readVoice, type Voice } from "./playback.js";
import type { AtlasBinding, AtlasHandle, PracticeSession, VoiceSettings } from "./clock.js";
import { CuePace, soundCheck } from "./CuePace.js";
import { messages } from "./messages.js";
import { useRoom } from "./useRoom.js";
import { useController } from "./useController.js";
import { blocked, useSpeakingRound } from "./useSpeakingRound.js";
import { GameHost, type Status } from "./gameHost.js";
import { readWholeGame, writeWholeGame } from "./hostPreference.js";
import type { TimerControlsHandle } from "../timer/TimerControls.js";
import "./atlas.css";

const voiceId = (voice: Voice) => `${voice.language}-${voice.tone}`;
export function AtlasControls({
  binding,
  game,
  hidden,
  timer,
}: {
  binding: AtlasBinding;
  game: GameState | null;
  hidden: boolean;
  timer: RefObject<TimerControlsHandle | null>;
}) {
  const { t } = useMessages(messages);
  const display = usePlayerDisplayName();
  const [open, setOpen] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const owner = binding.practice || binding.initialVoices ? null : binding.owner;
  const [whole, setWhole] = useState(() => readWholeGame(owner));
  const [transient, setTransient] = useState(false);
  const [status, setStatus] = useState<Status>("autoReady");
  const [host] = useState(() => new GameHost(setStatus));
  const [occupied, setOccupied] = useState(false);
  const [audio] = useState(() => new AtlasAudio());
  const [local, setLocal] = useState<VoiceSettings>(() => ({
    voices: new Map(binding.initialVoices?.map((v) => [voiceId(v), v])),
    choice: binding.initialVoices?.[0] ? voiceId(binding.initialVoices[0]) : "",
    flags: new Set(groups),
    brisk: false,
  }));
  const { voices, choice, flags, brisk } = binding.practice?.settings ?? local;
  const update = binding.practice?.update ?? setLocal;
  const [Practice, setPractice] = useState<ComponentType<PracticeSession> | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<"loadError" | "soundError" | "practiceError" | null>(null);
  const [loading, setLoading] = useState(false);
  const voice = voices.get(choice);
  const armed = useRef<{ turn: string; warned: boolean } | null>(null);
  const epoch = useRef(0);
  const importing = useRef(0);
  const live = binding.live && !hidden;
  const resetOutput = useCallback(() => {
    host.stop();
    epoch.current++;
    armed.current = null;
    audio.cancel();
    setEnabled(false);
    setError(null);
  }, [audio, host]);
  const mac = useController(binding.peer, hidden, live, resetOutput);
  const room = useRoom(
    binding.owner,
    open && !binding.practice && !opening && !mac.busy,
    hidden,
    live,
  );
  const ready = mac.busy ? mac.paired && !mac.soundLost : !!voice;
  const recording = mac.busy ? mac.active : room.active;
  const setup =
    live && !game && !!binding.loadPractice && !!globalThis.HTMLDialogElement?.prototype.showModal;
  const canPractice = setup && !room.active && !loading && !mac.busy;
  const cancelMac = mac.cancel;
  const silenceOutput = useCallback(() => {
    audio.cancel();
    cancelMac();
  }, [audio, cancelMac]);
  const cancel = useCallback(() => {
    epoch.current++;
    armed.current = null;
    silenceOutput();
  }, [silenceOutput]);
  const mute = useCallback(() => {
    host.stop();
    cancel();
    setEnabled(false);
  }, [cancel, host]);
  const failure = useCallback(() => {
    mute();
    setError("soundError");
  }, [mute]);
  useLayoutEffect(() => {
    audio.onInterruption = enabled && !mac.busy ? failure : undefined;
    return () => {
      audio.onInterruption = undefined;
    };
  }, [audio, enabled, failure, mac.busy]);
  useLayoutEffect(() => {
    setPractice(null);
    setOpening(false);
    return () => {
      epoch.current++;
    };
  }, [setup, binding.reset]);
  useLayoutEffect(
    () => () => {
      importing.current++;
    },
    [],
  );
  const load = async (files: File[]) => {
    if (!files.length) return;
    const ticket = ++importing.current;
    mute();
    setLoading(true);
    setError(null);
    try {
      if (
        files.length > 8 ||
        files.some((file) => file.size > 32 * 1024 * 1024) ||
        files.reduce((sum, file) => sum + file.size, 0) > 96 * 1024 * 1024
      )
        throw Error("Large selection");
      const packs = await Promise.all(files.map(async (file) => readVoice(await file.text())));
      if (ticket !== importing.current || !packs[0]) return;
      if (new Set(packs.map(voiceId)).size !== packs.length) throw Error("Duplicate voice");
      const first = voiceId(packs[0]);
      update((previous) => ({
        ...previous,
        voices: new Map([
          ...previous.voices,
          ...packs.map((pack) => [voiceId(pack), pack] as const),
        ]),
        choice: first,
      }));
    } catch {
      if (ticket === importing.current) setError("loadError");
    } finally {
      if (ticket === importing.current) setLoading(false);
    }
  };
  const rehearse = async () => {
    if (!canPractice || !binding.loadPractice || opening) return;
    mute();
    setOpening(true);
    setError(null);
    const ticket = epoch.current;
    try {
      const Table = await binding.loadPractice();
      if (ticket !== epoch.current) return;
      setPractice(() => Table);
      setOpen(false);
    } catch {
      if (ticket === epoch.current) setError("practiceError");
    } finally {
      if (ticket === epoch.current) setOpening(false);
    }
  };
  const enable = async (start = false) => {
    cancel();
    const ticket = epoch.current;
    try {
      if (!mac.paired) await audio.unlock();
      if (ticket === epoch.current) {
        setEnabled(true);
        if (start) host.start();
        setError(null);
        setOpen(false);
      }
    } catch {
      if (ticket === epoch.current) failure();
    }
  };
  const play = (keys: string[], ended?: () => void) => {
    if (!keys.length || document.hidden) return;
    if (mac.paired) mac.play(keys, ended);
    else if (!mac.busy && voice) {
      audio.brisk = brisk;
      const playing = ended ? audio.play(voice.clips, keys, ended) : audio.play(voice.clips, keys);
      const ticket = epoch.current;
      void playing.catch(() => {
        if (ticket === epoch.current) failure();
      });
    }
  };
  const announce = (state: GameState, keys: string[], ended?: () => void) =>
    play(
      keys.map((key) => {
        if (mac.paired || !key.startsWith("player") || !voice?.names.length) return key;
        const player = state.players.find((p) => p.seat === Number(key.slice(6)));
        const index = player ? voice.names.indexOf(display(player)) : -1;
        return index < 0 ? key : `name${index}`;
      }),
      ended,
    );
  const canRun =
    live &&
    enabled &&
    ready &&
    (!mac.paired || mac.completion) &&
    !open &&
    flags.has("timer") &&
    flags.has(game?.phase === "car-crash" ? "voting" : "day");
  const round = useSpeakingRound(
    game,
    canRun && !whole ? binding.advance : undefined,
    timer,
    announce,
    silenceOutput,
  );
  const stopRound = round.stop;
  const playing = status !== "autoReady" && status !== "complete" && status !== "paused";
  useEffect(() => {
    if (!playing) return;
    const observer = new MutationObserver(() => {
      if (host.running && !document.hidden && blocked()) host.pause();
    });
    // Host dialogs are portalled to the body, and may open after mounting.
    observer.observe(document.body, { childList: true });
    observer.observe(document.documentElement, {
      subtree: true,
      attributeFilter: ["open", "aria-modal"],
    });
    return () => observer.disconnect();
  }, [host, playing]);
  const problem =
    !live || !binding.auto || loading
      ? "unavailableHost"
      : mac.busy && (!mac.completion || !ready)
        ? "needPeer"
        : !ready
          ? "needVoice"
          : !groups.every((g) => flags.has(g))
            ? "needGroups"
            : null;
  const reason = problem ?? (occupied && !playing && status !== "paused" ? "needClock" : null);
  const label = playing ? "pauseHost" : status === "paused" ? "resumeHost" : "startHost";
  useLayoutEffect(() => {
    host.update({
      hybrid: mac.paired && mac.hybrid,
      host: whole && !problem ? binding.auto : undefined,
      timer,
      announce,
      silence: silenceOutput,
      failure,
    });
    if (!host.active) setOccupied(!!timer.current?.occupied());
  });
  useLayoutEffect(() => {
    host.stop();
    stopRound();
    cancel();
    if (hidden) setOpen(false);
  }, [cancel, host, stopRound, hidden, live, binding.reset]);
  useEffect(() => {
    const silence = () => {
      if (document.hidden) {
        host.stop();
        stopRound();
        cancel();
        setOpening(false);
      }
    };
    document.addEventListener("visibilitychange", silence);
    return () => {
      document.removeEventListener("visibilitychange", silence);
      host.stop();
      cancel();
      audio.dispose();
    };
  }, [audio, cancel, host, stopRound]);
  useImperativeHandle<AtlasHandle, AtlasHandle>(binding.control, () => ({
    confirmCount(count, commit) {
      host.confirm(count, commit);
    },
    transition(before, after) {
      if (!live || !enabled || !ready || document.hidden) return;
      try {
        if (host.transition(before, after)) return;
        if (round.handover(after)) return;
        const cues = calls(before, after);
        const privateStep = before?.phase.startsWith("night-") && after.phase.startsWith("night-");
        if (
          (!privateStep && before?.phase !== after.phase) ||
          speechKey(before) !== speechKey(after) ||
          cues.length ||
          after.ballot?.dispute
        ) {
          stopRound();
          cancel();
        }
        const keys = cues.filter((cue) => flags.has(cue.group)).flatMap((cue) => cue.keys);
        announce(after, keys);
      } catch {
        failure();
      }
    },
    timer(event) {
      if (event === "start" || event === "cancel" || event === "expiry")
        setOccupied(event === "start");
      if (host.timer(event)) return;
      if (event === "start" || event === "cancel" || event === "expiry") {
        if (round.clock(event)) {
          armed.current = null;
          return;
        }
      }
      if (!live || !enabled || !flags.has("timer") || document.hidden) return;
      try {
        const turn = speechKey(game);
        if (event === "start") {
          if (armed.current?.warned) silenceOutput();
          armed.current = turn ? { turn, warned: false } : null;
          return;
        }
        if (!armed.current || armed.current.turn !== turn) return;
        if (event === "cancel") {
          cancel();
          return;
        }
        if (event === "pause") {
          if (armed.current.warned) silenceOutput();
          return;
        }
        if (event === "warning") {
          if (armed.current.warned) return;
          armed.current.warned = true;
        } else armed.current = null;
        play([event]);
      } catch {
        failure();
      }
    },
  }));
  const dismiss = () => {
    epoch.current++;
    silenceOutput();
    setOpening(false);
    setOpen(false);
  };
  const selected =
    game?.phase === "voting" && !game.ballot?.dispute
      ? game.ballot?.selectedCandidateSeat
      : undefined;
  const count = selected && game ? (countVotes(game)[selected] ?? 0) : undefined;
  const alertId = useId();
  const issue = [mac.warning, room.warning, error && t(error)].filter(Boolean).join(" ");
  const warning = issue && (
    <span role="alert" id={alertId}>
      {issue}
    </span>
  );
  const on = (
    <button
      type="button"
      disabled={!ready || !live || loading}
      className="atlas-enable"
      onClick={() => void enable()}
    >
      {t("enable")}
    </button>
  );
  const off = (
    <button
      type="button"
      className="atlas-stop"
      onClick={mute}
      aria-label={t("mute")}
      title={t("mute")}
    >
      {open ? t("mute") : <VolumeX size={21} aria-hidden />}
    </button>
  );
  return (
    <>
      <div className="atlas-bar">
        <button
          type="button"
          aria-haspopup="dialog"
          data-paired={mac.paired || undefined}
          aria-describedby={issue && !open ? alertId : undefined}
          title={issue || undefined}
          onClick={() => {
            host.pause();
            setOpen(true);
          }}
        >
          {t("brand")}
          {issue && !open && <span aria-hidden>{room.warning ? t("recAlert") : "⚠"}</span>}
        </button>
        {!open && (
          <>
            {enabled
              ? off
              : !whole && (binding.initialVoices || binding.practice) && voice && live && on}
            {whole && (
              <button
                type="button"
                className="atlas-enable atlas-auto"
                aria-label={t(label)}
                title={t(reason ?? label)}
                disabled={!playing && (!!reason || status === "complete")}
                onClick={() => {
                  if (playing) host.pause();
                  else if (enabled) {
                    cancel();
                    host.start();
                  } else void enable(true);
                }}
              >
                {t(label)}
              </button>
            )}
            {!whole && (round.available || round.active) && (
              <button
                type="button"
                aria-label={t(round.active ? "stopRound" : "runRound")}
                title={t(round.active ? "stopRound" : "runRound")}
                className={round.active ? "atlas-enable" : undefined}
                onClick={() => {
                  if (round.active) {
                    stopRound();
                    cancel();
                  } else round.start();
                }}
              >
                {t(round.active ? "stopAuto" : "runShort")}
              </button>
            )}
            {recording}
            {whole && (
              <small className="atlas-host-status" role="status">
                {t(reason ?? status)}
              </small>
            )}
            {warning}
          </>
        )}
        {!playing && live && enabled && flags.has("night") && game?.phase.startsWith("night-") && (
          <>
            <button
              type="button"
              onClick={() => play(["don"])}
              aria-label={t("don")}
              title={t("don")}
            >
              {t("donShort")}
            </button>
            <button
              type="button"
              onClick={() => play(["sheriff"])}
              aria-label={t("sheriff")}
              title={t("sheriff")}
            >
              {t("sheriffShort")}
            </button>
          </>
        )}
        {!playing && live && enabled && flags.has("voting") && count !== undefined && (
          <>
            <button
              type="button"
              onClick={() => play(["stop"])}
              aria-label={t("stop")}
              title={t("stop")}
            >
              {t("stopShort")}
            </button>
            <button
              type="button"
              onClick={() => play([`count${count}`])}
              aria-label={t("count", { n: count })}
              title={t("count", { n: count })}
            >
              <Hand size={17} aria-hidden /> {count}
            </button>
          </>
        )}
      </div>
      {canPractice && Practice && (
        <Practice
          settings={local}
          update={setLocal}
          onExit={() => {
            setPractice(null);
            setOpen(true);
          }}
        />
      )}
      {opening && !hidden && (
        <FederationJudgeDialog
          title={t("brand")}
          closeLabel={t("close")}
          className="atlas-dialog"
          onDismiss={dismiss}
        >
          <span role="status">{t("loadingPractice")}</span>
        </FederationJudgeDialog>
      )}
      {open && !hidden && !opening && (
        <FederationJudgeDialog
          title={t("title")}
          closeLabel={t("close")}
          className="atlas-dialog"
          onDismiss={dismiss}
        >
          <div className="atlas-actions">
            {enabled ? off : on}
            {mac.paired ? (
              <small>{t("macPace")}</small>
            ) : (
              !mac.busy &&
              voice && (
                <CuePace
                  brisk={brisk}
                  onChange={(value) => update((previous) => ({ ...previous, brisk: value }))}
                />
              )
            )}
            <button
              type="button"
              disabled={!ready || !live || loading}
              onClick={() => play(soundCheck)}
            >
              {t("test")}
            </button>
            {!enabled && ready && (
              <button type="button" onClick={cancel}>
                {t("silence")}
              </button>
            )}
            {recording}
          </div>
          {warning}
          {!room.active && !loading && (live || mac.busy) && mac.settings}
          {canPractice && (
            <button
              type="button"
              className="atlas-practice"
              aria-haspopup="dialog"
              aria-label={t("practice")}
              onClick={() => void rehearse()}
            >
              {t("practice")}
              <small>{t("practiceHint")}</small>
            </button>
          )}
          {!mac.busy && (
            <label className="atlas-import">
              {t("import")}
              <input
                type="file"
                multiple
                onChange={(event) => {
                  void load(Array.from(event.target.files ?? []));
                  event.target.value = "";
                }}
              />
            </label>
          )}
          {mac.busy ? null : !voices.size ? (
            <small>{t("local")}</small>
          ) : (
            <label>
              {t("voice")}
              <select
                disabled={loading}
                value={choice}
                onChange={(event) => {
                  cancel();
                  const choice = event.target.value;
                  update((previous) => ({ ...previous, choice }));
                  setError(null);
                }}
              >
                {[...voices].map(([key, v]) => (
                  <option key={key} value={key}>
                    {t(v.language)} · {t(v.tone)}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label>
            <input
              type="checkbox"
              checked={whole}
              onChange={(event) => {
                const value = event.currentTarget.checked;
                host.stop();
                stopRound();
                cancel();
                setWhole(value);
                setTransient(!!owner && !writeWholeGame(owner, value));
              }}
            />
            {t("wholeGame")}
          </label>
          {transient && <small role="status">{t("onlySession")}</small>}
          <fieldset>
            <legend>{t("auto")}</legend>
            <div className="atlas-groups">
              {groups.map((group) => (
                <label key={group}>
                  <input
                    type="checkbox"
                    checked={flags.has(group)}
                    onChange={() => {
                      const next = new Set(flags);
                      if (next.has(group)) next.delete(group);
                      else next.add(group);
                      silenceOutput();
                      if (group === "timer") armed.current = null;
                      update((previous) => ({ ...previous, flags: next }));
                    }}
                  />
                  {t(group)}
                </label>
              ))}
            </div>
          </fieldset>
          <small>{t(whole ? "guideHost" : binding.practice ? "practiceManual" : "manual")}</small>
          {!binding.practice && !mac.busy && room.settings}
        </FederationJudgeDialog>
      )}
    </>
  );
}
