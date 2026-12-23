import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { observerRehearsal } from "./observerEntry.js";
import { observerGrant, type Grant } from "./observerMedia.js";
import { sound } from "./observation.js";
import { shadow, watchFrames, type Snapshot, type Trial } from "./observerSignals.js";
import { layout, sourcePoint, fits, type Box, type Point, type Size } from "./seatCalibration.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { observerMessages } from "./observerMessages.js";
import "./room.css";

const seatNumbers = Array.from({ length: 10 }, (_, i) => i + 1);

type Props = { playing?: boolean; sessionKey?: string | number };

const localRehearsal = () => observerRehearsal(new URL(location.href), import.meta.env.DEV);
function subscribe(notify: () => void) {
  window.addEventListener("popstate", notify);
  return () => window.removeEventListener("popstate", notify);
}

// Only the unpaired, private development rehearsal can mount this surface.
export function RoomObserver({ playing = false, sessionKey }: Props = {}) {
  const { t } = useMessages(observerMessages);
  if (!useSyncExternalStore(subscribe, localRehearsal)) return null;
  if (!navigator.platform.startsWith("Mac") || navigator.maxTouchPoints > 1)
    return <p>{t("mac")}</p>;
  return <Session key={sessionKey} playing={playing} />;
}
function Session({ playing }: { playing: boolean }) {
  const { t } = useMessages(observerMessages);
  function testStatus({ trial, result }: Snapshot) {
    if (trial) return t(trial === "speech" ? "testSpeech" : "testBallot");
    if (!result) return t("ready");
    if (!result.seats.length) return t("unclear");
    return t(result.kind === "speech" ? "interruption" : "placements", {
      seats: result.seats.join(", "),
    });
  }
  const [camera, setCamera] = useState(false),
    [speech, setSpeech] = useState(false);
  const [status, setStatus] = useState<"off" | "waiting" | "on" | "failed">("off");
  const [mic, setMic] = useState(false);
  const [empty, setEmpty] = useState(0);
  const seats = seatNumbers.filter((n) => n !== empty);
  const [size, setSize] = useState<Size>();
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [corner, setCorner] = useState<Point>();
  const [invalid, setInvalid] = useState(false);
  const [speaker, setSpeaker] = useState(1);
  const [step, setStep] = useState<Snapshot>();
  const signals = useRef<ReturnType<typeof shadow> | null>(null);
  const input = useRef<Grant | null>(null);
  const video = useRef<HTMLVideoElement>(null);
  const cleanup = useRef<(() => void) | null>(null);
  useLayoutEffect(() => () => cleanup.current?.(), []);
  function stop(failed = false) {
    cleanup.current?.();
    setSize(undefined);
    setBoxes([]);
    setCorner(undefined);
    setInvalid(false);
    setStep(undefined);
    setCamera(false);
    setSpeech(false);
    setMic(false);
    setStatus(failed ? "failed" : "off");
  }
  const [cooling, setCooling] = useState(false);
  useLayoutEffect(() => {
    if (playing) {
      stop();
      setCooling(true);
      return;
    }
    if (!cooling) return;
    const timer = window.setTimeout(() => setCooling(false), 500);
    return () => clearTimeout(timer);
  }, [playing, cooling]);
  async function start() {
    const preview = video.current;
    if (
      !localRehearsal() ||
      !camera ||
      playing ||
      cooling ||
      cleanup.current ||
      !preview ||
      document.hidden
    )
      return;
    setStatus("waiting");
    const owner = observerGrant(
      (c) => navigator.mediaDevices.getUserMedia(c),
      () => stop(true),
    );
    let cancel: (() => void) | undefined;
    const release = () => {
      cleanup.current = null;
      owner.stop();
      cancel?.();
      preview.srcObject = null;
      signals.current?.clear();
      signals.current = null;
      input.current = null;
    };
    cleanup.current = release;
    const grant = await owner.begin(camera, speech);
    if (!grant || cleanup.current !== release) return;
    input.current = grant;
    preview.srcObject = grant.camera;
    setMic(!!grant.mic);
    setStatus("on");
    try {
      await preview.play();
      if (cleanup.current !== release) return;
      cancel = watchFrames(
        preview,
        (frame) => {
          const test = signals.current;
          if (!grant.renew(localRehearsal() ? (test?.state().trial ?? "calibration") : null))
            return;
          if (!test) {
            setSize(frame.size);
            return;
          }
          const before = test.state();
          test.process(frame);
          const after = test.state();
          if (before.prompt && !after.prompt && !after.speech) {
            grant.releaseMic();
            setMic(false);
          }
          if (before !== after) setStep(after);
        },
        () => stop(true),
      );
    } catch {
      if (cleanup.current === release) stop(true);
    }
  }
  const targets = [t("reference"), ...seats.flatMap((n) => [t("mouth", { n }), t("table", { n })])];
  const mark = (point: Point | null) => {
    if (!point || !size || step || boxes.length >= targets.length) return;
    setInvalid(false);
    if (!corner) {
      setCorner(point);
      return;
    }
    const box = {
      x: Math.min(corner.x, point.x),
      y: Math.min(corner.y, point.y),
      width: Math.abs(corner.x - point.x),
      height: Math.abs(corner.y - point.y),
    };
    setCorner(undefined);
    if (fits(box, boxes, size)) setBoxes([...boxes, box]);
    else setInvalid(true);
  };
  function confirm() {
    const map = size && layout(seats, boxes, size),
      grant = input.current;
    if (!map || !grant || signals.current) return;
    const read = grant.mic;
    const test = shadow(
      map,
      read
        ? () => {
            const frame = read();
            return frame && sound(frame);
          }
        : undefined,
    );
    signals.current = test;
    setStep(test.state());
    setSpeaker(seats[0]!);
  }
  function trial(kind: Trial) {
    const test = signals.current;
    if (test?.open(kind, performance.now(), speaker)) setStep(test.state());
  }
  const previewing = status === "on" && (!step || !!step.prompt);
  const running = status === "waiting" || status === "on";
  return (
    <section className="atlas-observer" aria-label={t("region")}>
      <strong>{t("heading")}</strong>
      <span>{t("notice")}</span>
      {!running && (
        <>
          <label>
            {t("empty")}
            <select value={empty} onChange={(e) => setEmpty(Number(e.target.value))}>
              <option value={0}>{t("full")}</option>
              {seatNumbers.map((n) => (
                <option key={n}>{n}</option>
              ))}
            </select>
          </label>
          <label>
            <input type="checkbox" checked={camera} onChange={(e) => setCamera(e.target.checked)} />
            {t("camera")}
          </label>
          <label>
            <input type="checkbox" checked={speech} onChange={(e) => setSpeech(e.target.checked)} />
            {t("mic")}
          </label>
          <button
            type="button"
            disabled={!camera || playing || cooling}
            onClick={() => void start()}
          >
            {t("start")}
          </button>
          {(playing || cooling) && <span>{t("echo")}</span>}
          {status === "failed" && <span role="alert">{t("failed")}</span>}
        </>
      )}
      {running && (
        <div className="observer-controls">
          <span role="status">
            {t("active", {
              camera: t(status === "waiting" ? "requested" : "on"),
              mic: t(
                !speech ? "off" : status === "waiting" ? "waiting" : mic ? "on" : "unavailable",
              ),
            })}
          </span>
          <button type="button" onClick={() => stop()}>
            {t("stop")}
          </button>
        </div>
      )}
      {size && !step && (
        <>
          <span>
            {invalid && t("invalid")}{" "}
            {boxes.length === targets.length
              ? t("check")
              : t(corner ? "second" : "first", { zone: targets[boxes.length]! })}{" "}
            {!boxes.length && t("fixed")}
          </span>
          <div>
            <button
              type="button"
              disabled={!corner && !boxes.length}
              onClick={() => {
                if (corner) setCorner(undefined);
                else setBoxes(boxes.slice(0, -1));
                setInvalid(false);
              }}
            >
              {t("undo")}
            </button>
            {boxes.length === targets.length && (
              <button type="button" onClick={confirm}>
                {t("confirm")}
              </button>
            )}
          </div>
        </>
      )}
      {step?.prompt && (
        <div>
          <p>
            {step.prompt.again && t("repeat")}{" "}
            {t("prompt", { seat: step.prompt.seat, pose: t(step.prompt.pose) })}
          </p>
          <button
            type="button"
            disabled={step.busy}
            onClick={() => {
              const test = signals.current;
              if (test?.capture()) setStep(test.state());
            }}
          >
            {t(step.busy ? "sampling" : "sample")}
          </button>
        </div>
      )}
      <div className={previewing ? "observer-preview" : "observer-concealed"}>
        <video
          ref={video}
          style={{ opacity: previewing ? 1 : 0 }}
          muted
          playsInline
          disablePictureInPicture
          disableRemotePlayback
          aria-label={t("preview")}
        />
        {previewing && size && (
          <button
            className="observer-map"
            type="button"
            aria-label={t("corner")}
            disabled={!!step || boxes.length === targets.length}
            onClick={(event) =>
              mark(
                sourcePoint(
                  { x: event.clientX, y: event.clientY },
                  event.currentTarget.getBoundingClientRect(),
                  size,
                ),
              )
            }
          >
            {boxes.map(({ x, y, width, height }, i) => (
              <span
                key={i}
                style={{
                  left: `${x * 100}%`,
                  top: `${y * 100}%`,
                  width: `${width * 100}%`,
                  height: `${height * 100}%`,
                }}
              >
                {targets[i]}
              </span>
            ))}
            {corner && <i style={{ left: `${corner.x * 100}%`, top: `${corner.y * 100}%` }} />}
          </button>
        )}
      </div>
      {step && !step.prompt && (
        <>
          <span>{t("guide")}</span>
          {step.ballot ? (
            <button type="button" disabled={step.busy} onClick={() => trial("ballot")}>
              {t("ballot")}
            </button>
          ) : (
            <span>{t("failedFist")}</span>
          )}
          {step.speech ? (
            <>
              <label>
                {t("speaker")}
                <select
                  disabled={step.busy}
                  value={speaker}
                  onChange={(e) => setSpeaker(Number(e.target.value))}
                >
                  {seats.map((n) => (
                    <option key={n}>{n}</option>
                  ))}
                </select>
              </label>
              <button type="button" disabled={step.busy} onClick={() => trial("speech")}>
                {t("speech")}
              </button>
            </>
          ) : (
            speech && <span>{t("failedSpeech")}</span>
          )}
          <span role="status">{testStatus(step)}</span>
        </>
      )}
    </section>
  );
}
