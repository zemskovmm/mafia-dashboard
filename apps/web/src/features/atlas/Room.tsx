import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { getAuthSession, listClubs, type Club } from "../../api/client.js";
import { I18nProvider, useMessages } from "../../i18n/I18nProvider.js";
import { connect, type Command, type Link, type Peer, type Status } from "./link.js";
import { connectHybrid, type HybridVoice } from "./hybrid.js";
import { CuePace, soundCheck } from "./CuePace.js";
import { messages } from "./messages.js";
import { AtlasAudio, readVoice, type Voice } from "./playback.js";
import { forgetRoomVoice, loadRoomVoice, rememberRoomVoice } from "./recording.js";
import { useRoom } from "./useRoom.js";
import "./atlas.css";
import "./room.css";

const labels = {
  en: {
    title: "Atlas · Mac",
    hybrid: "Hybrid · Russian · this Mac",
    attach: "Connect local Studio (.atlaslink)",
    detach: "Disconnect Studio",
    attachError: "Start Studio on this Mac and choose its current link for this dashboard.",
    access: "Sign in to the dashboard as a club manager, then reopen this page.",
    back: "Dashboard",
    tips: "Select the room speaker and conference microphone on this Mac. Keep this page visible and the Mac awake. The iPad controls the game.",
    save: "Remember voice on this Mac",
    forget: "Forget saved voice",
    private:
      "For this account and club in this browser only. Use a private profile. Forgetting the voice does not delete your original file or recordings.",
    storage: "Could not access the saved voice. Check browser storage.",
    show: "Show pairing code",
    restore: "Restore sound",
    waiting: "Enter this code in Atlas on the iPad within two minutes.",
    online: "iPad connected",
    lost: "Connection ended. Check both screens and the network, then pair again.",
    armed:
      "Checking consent allows the paired iPad to start one recording. Stop it here or on the iPad.",
  },
  ru: {
    title: "Атлас · Mac",
    hybrid: "Гибрид · Русский · на этом Mac",
    attach: "Подключить студию (.atlaslink)",
    detach: "Отключить студию",
    attachError:
      "Запустите студию на этом Mac и выберите текущий файл подключения для этого сайта.",
    access: "Войдите на сайт как управляющий клубом и снова откройте эту страницу.",
    back: "На главную",
    tips: "На Mac выберите колонки зала и конференц-микрофон. Не сворачивайте страницу и не переводите Mac в спящий режим. Управляйте игрой с iPad.",
    save: "Запомнить голос на этом Mac",
    forget: "Забыть сохранённый голос",
    private:
      "Только для этого аккаунта и клуба в этом браузере. Используйте личный профиль. Исходный файл и записи не удаляются.",
    storage: "Нет доступа к сохранённому голосу. Проверьте хранилище браузера.",
    show: "Показать код подключения",
    restore: "Восстановить звук",
    waiting: "Введите код в настройках Атласа на iPad в течение двух минут.",
    online: "iPad подключён",
    lost: "Связь прервалась. Проверьте оба экрана и сеть, затем подключитесь заново.",
    armed:
      "Подтверждение согласия разрешает запустить одну запись с iPad. Остановить её можно здесь или на iPad.",
  },
};

// A separate entry: never mount a club workspace or restore the Mac's last game.
export default function Room() {
  const { t } = useMessages(labels);
  const [access, setAccess] = useState<{ manager: string; clubs: readonly Club[] } | null>();
  const [index, setIndex] = useState(0);
  useEffect(() => {
    let stale = false;
    void getAuthSession()
      .then(async ({ user }) => {
        const clubs = user ? (await listClubs()).filter((club) => club.role === "manager") : [];
        if (!stale) setAccess(user && clubs.length ? { manager: user.id, clubs } : null);
      })
      .catch(() => {
        if (!stale) setAccess(null);
      });
    return () => {
      stale = true;
    };
  }, []);
  const club = access?.clubs[index];
  return (
    <main className="atlas-station">
      <div className="atlas-dialog atlas-desk">
        <header>
          <strong>{t("title")}</strong>
          <a href="/">{t("back")}</a>
        </header>
        {access === undefined ? (
          "…"
        ) : access && club ? (
          <I18nProvider locale={club.language}>
            <Station
              key={club.id}
              peer={{ club: club.id, manager: access.manager }}
              clubs={access.clubs}
              select={setIndex}
            />
          </I18nProvider>
        ) : (
          <p>{t("access")}</p>
        )}
      </div>
    </main>
  );
}

function Station({
  peer,
  clubs,
  select,
}: {
  peer: Peer;
  clubs: readonly Club[];
  select: (i: number) => void;
}) {
  const { t } = useMessages(messages);
  const { t: label } = useMessages(labels);
  const owner = JSON.stringify([peer.club, peer.manager]);
  const [audio] = useState(() => new AtlasAudio());
  const [brisk, setBrisk] = useState(false);
  useLayoutEffect(() => {
    audio.brisk = brisk;
  }, [audio, brisk]);
  const [pack, setPack] = useState<{ voice: Voice; raw: string }>();
  const [hybrid, setHybrid] = useState<HybridVoice>();
  const play = (keys: string[], ended?: () => void) =>
    hybrid ? audio.stream(hybrid, keys, ended) : audio.play(pack!.voice.clips, keys, ended);
  const [remembered, setRemembered] = useState(false);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  const [phase, setPhase] = useState<"idle" | "waiting" | "paired">("idle");
  const [code, setCode] = useState("");
  const [soundLost, setSoundLost] = useState(false);
  const canPlay = useRef(false);
  const paired = phase === "paired";
  const room = useRoom(owner, true, false, paired);
  const roomRef = useRef(room);
  const link = useRef<Link | null>(null);
  const generation = useRef(0);
  useLayoutEffect(() => {
    roomRef.current = room;
  });
  useEffect(() => {
    let stale = false;
    const hide = () => {
      if (document.hidden) audio.cancel();
    };
    document.addEventListener("visibilitychange", hide);
    void loadRoomVoice(owner)
      .then((raw) => {
        if (stale || raw === undefined) return;
        setRemembered(true);
        if (typeof raw !== "string") throw Error("Invalid saved voice");
        setPack({ voice: readVoice(raw), raw });
      })
      .catch(() => {
        if (!stale) setError(label("storage"));
      })
      .finally(() => {
        if (!stale) setBusy(false);
      });
    return () => {
      stale = true;
      document.removeEventListener("visibilitychange", hide);
      generation.current++;
      link.current?.close();
      audio.dispose();
    };
  }, [audio, label, owner]);
  useLayoutEffect(() => {
    if (!paired) return;
    const update = () => {
      const status: Status = [
        "status",
        performance.now(),
        room.status,
        room.consent,
        !!room.warning,
        soundLost,
      ];
      if (hybrid) status[6] = "hybrid";
      link.current?.send(status);
    };
    update();
    const timer = window.setInterval(update, 500);
    return () => clearInterval(timer);
  }, [paired, room.status, room.consent, room.warning, soundLost, hybrid]);
  const leave = (message: string) => {
    generation.current++;
    link.current?.close();
    link.current = null;
    canPlay.current = false;
    setSoundLost(false);
    audio.onInterruption = undefined;
    audio.dispose();
    roomRef.current.stop();
    setPhase("idle");
    setCode("");
    setError(message);
  };
  async function pair() {
    if ((!pack && !hybrid) || phase !== "idle" || busy) return;
    audio.cancel();
    const ticket = ++generation.current;
    setPhase("waiting");
    setError("");
    const failure = () => {
      if (ticket !== generation.current) return;
      if (!link.current) return leave(t("soundError"));
      canPlay.current = false;
      audio.dispose();
      setSoundLost(true);
    };
    try {
      await audio.unlock();
      if (ticket !== generation.current) return;
      canPlay.current = true;
      audio.onInterruption = failure;
      link.current = connect(
        peer,
        {
          show: setCode,
          receive(command: Command) {
            switch (command[0]) {
              case "speak": {
                if (!canPlay.current) break;
                const [, , id, ...keys] = command;
                void play(keys, () => {
                  if (ticket === generation.current && canPlay.current)
                    link.current?.send(["ended", id]);
                }).catch(failure);
                break;
              }
              case "play":
                if (canPlay.current) void play(command.slice(2) as string[]).catch(failure);
                break;
              case "cancel":
                audio.cancel();
                break;
              case "start":
                void roomRef.current.start();
                break;
              case "stop":
                roomRef.current.stop();
                break;
            }
          },
        },
        () => {
          setPhase("paired");
          setCode("");
        },
        () => leave(label("lost")),
      );
    } catch {
      failure();
    }
  }
  async function restore() {
    const ticket = generation.current;
    try {
      await audio.unlock();
      if (ticket !== generation.current) return;
      canPlay.current = true;
      setSoundLost(false);
    } catch {
      // Keep the warning and manual retry available; do not interrupt the mic.
    }
  }
  async function attach(file: File) {
    audio.cancel();
    setBusy(true);
    setError("");
    setPack(undefined);
    try {
      if (file.size > 1024) throw Error("Invalid link");
      const voice = await connectHybrid(await file.text());
      setHybrid(() => voice);
    } catch {
      setError(label("attachError"));
    } finally {
      setBusy(false);
    }
  }
  async function load(file: File) {
    audio.cancel();
    setBusy(true);
    setError("");
    try {
      if (file.size > 32 * 1024 * 1024) throw Error("Large voice");
      const raw = await file.text();
      setPack({ voice: readVoice(raw), raw });
    } catch {
      setError(t("loadError"));
    } finally {
      setBusy(false);
    }
  }
  async function remember() {
    setBusy(true);
    setError("");
    try {
      if (remembered) await forgetRoomVoice(owner);
      else if (pack) await rememberRoomVoice(owner, pack.raw);
      setRemembered(!remembered);
    } catch {
      setError(label("storage"));
    } finally {
      setBusy(false);
    }
  }
  const locked = phase !== "idle" || !!room.active || busy;
  return (
    <>
      <select
        aria-label={t("mac")}
        value={peer.club}
        disabled={locked}
        onChange={(e) => select(e.target.selectedIndex)}
      >
        {clubs.map((club) => (
          <option key={club.id} value={club.id}>
            {club.name}
          </option>
        ))}
      </select>
      <small>{label("tips")}</small>
      {hybrid && <strong>{label("hybrid")}</strong>}
      {pack && (
        <strong>
          {t("voice")} · {t(pack.voice.language)} · {t(pack.voice.tone)}
        </strong>
      )}
      {(pack || hybrid) && (
        <div className="atlas-actions">
          {!hybrid && <CuePace brisk={brisk} onChange={setBrisk} />}
          {phase === "idle" && (
            <>
              <button
                type="button"
                disabled={locked}
                onClick={() => {
                  setError("");
                  void play(soundCheck).catch(() => setError(t("soundError")));
                }}
              >
                {t("test")}
              </button>
              <button type="button" onClick={() => audio.cancel()}>
                {t("silence")}
              </button>
            </>
          )}
        </div>
      )}
      {phase === "idle" ? (
        <>
          {hybrid ? (
            <button
              type="button"
              disabled={locked}
              onClick={() => {
                audio.dispose();
                setHybrid(undefined);
                setError("");
              }}
            >
              {label("detach")}
            </button>
          ) : (
            <label className="atlas-import">
              {label("attach")}
              <input
                type="file"
                accept=".atlaslink"
                disabled={locked}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void attach(file);
                  event.target.value = "";
                }}
              />
            </label>
          )}
          {!hybrid && !remembered && (
            <label className="atlas-import">
              {t("import")}
              <input
                type="file"
                accept=".atlas"
                disabled={locked}
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void load(file);
                  event.target.value = "";
                }}
              />
            </label>
          )}
          {!hybrid && (pack || remembered) && (
            <>
              <button type="button" disabled={locked} onClick={() => void remember()}>
                {label(remembered ? "forget" : "save")}
              </button>
              <small>{label("private")}</small>
            </>
          )}
          <button
            type="button"
            className="atlas-enable"
            disabled={(!pack && !hybrid) || locked}
            onClick={() => void pair()}
          >
            {label("show")}
          </button>
        </>
      ) : (
        <>
          {code ? (
            <>
              <output aria-label={t("code")}>{code}</output>
              <small>{label("waiting")}</small>
            </>
          ) : (
            <strong role="status">{paired ? label("online") : t("pairing")}</strong>
          )}
          <button type="button" onClick={() => leave("")}>
            {t("disconnect")}
          </button>
        </>
      )}
      {soundLost && (
        <>
          <div role="alert">{t("soundError")}</div>
          <button type="button" onClick={() => void restore()}>
            {label("restore")}
          </button>
        </>
      )}
      {(error || room.warning) && (
        <div role="alert">{[error, room.warning].filter(Boolean).join(" ")}</div>
      )}
      {room.active}
      {paired && <small>{label("armed")}</small>}
      {room.settings}
    </>
  );
}
