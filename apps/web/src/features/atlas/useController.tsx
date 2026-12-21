import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { useMessages } from "../../i18n/I18nProvider.js";
import { connect, type Capture, type Link, type Peer, type Status } from "./link.js";
import { messages } from "./messages.js";

export function useController(
  peer: Peer | undefined,
  hidden: boolean,
  live: boolean,
  mute: () => void,
) {
  const { t } = useMessages(messages);
  const [code, setCode] = useState("");
  const [phase, setPhase] = useState<"local" | "pairing" | "paired" | "dropped">("local");
  const [capture, setCapture] = useState<Capture>("idle");
  const [consent, setConsent] = useState(false);
  const [warning, setWarning] = useState(false);
  const [soundLost, setSoundLost] = useState(false);
  const link = useRef<Link | null>(null);
  const stamp = useRef(0);
  const paired = phase === "paired";
  const busy = paired || phase === "pairing";
  const disconnect = useCallback(
    (failed: boolean) => {
      link.current?.close();
      link.current = null;
      stamp.current = 0;
      mute();
      setCapture("idle");
      setConsent(false);
      setWarning(false);
      setSoundLost(false);
      setPhase(failed ? "dropped" : "local");
    },
    [mute],
  );
  useLayoutEffect(() => {
    if (hidden && link.current) disconnect(true);
  }, [hidden, disconnect]);
  useLayoutEffect(
    () => () => {
      link.current?.close();
      link.current = null;
    },
    [],
  );
  function pair() {
    if (!peer || link.current) return;
    mute();
    setCode("");
    setPhase("pairing");
    link.current = connect(
      peer,
      {
        code,
        receive: ([, clock, status, armed, problem, interrupted]: Status) => {
          stamp.current = clock;
          setPhase("paired");
          setCapture(status);
          setConsent(armed);
          setWarning(problem);
          setSoundLost(interrupted);
          if (interrupted) mute();
        },
      },
      () => {},
      () => disconnect(true),
    );
  }
  const cancel = useCallback(() => {
    if (stamp.current) link.current?.send(["cancel"]);
  }, []);
  return {
    paired,
    soundLost,
    busy,
    cancel,
    play: (keys: string[]) => link.current?.send(["play", stamp.current, ...keys]),
    warning:
      phase === "dropped"
        ? t("dropped")
        : [warning && t("remoteError"), soundLost && t("soundError")].filter(Boolean).join(" "),
    active: paired && capture !== "idle" && (
      <button
        type="button"
        className="atlas-recorder"
        disabled={capture === "saving"}
        onClick={() => link.current?.send(["stop"])}
        aria-label={capture === "recording" ? t("finish") : t(capture)}
      >
        {capture === "recording" ? t("recordingShort") : capture === "waiting" ? "×" : "…"}
      </button>
    ),
    settings: peer && (
      <section className="atlas-room atlas-pair">
        {busy ? (
          <>
            <strong role="status">{paired ? t("paired") : t("pairing")}</strong>
            <small>{t("remoteHint")}</small>
            {paired && capture === "idle" && (
              <button
                type="button"
                disabled={!consent || !live}
                onClick={() => {
                  setConsent(false);
                  link.current?.send(["start", stamp.current]);
                }}
              >
                {t("start")}
              </button>
            )}
            <button type="button" onClick={() => disconnect(false)}>
              {t("disconnect")}
            </button>
          </>
        ) : (
          <>
            <a href="/?atlas=room" target="_blank" rel="noopener noreferrer">
              {t("mac")}
            </a>
            <small>{t("macHint")}</small>
            <label>
              {t("code")}
              <input
                inputMode="numeric"
                autoComplete="off"
                value={code}
                maxLength={6}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
              />
            </label>
            <button type="button" disabled={code.length !== 6} onClick={pair}>
              {t("pair")}
            </button>
          </>
        )}
      </section>
    ),
  };
}
