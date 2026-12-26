import { requiredClips } from "./playback.js";

export type Peer = { club: string; manager: string };
export type Capture = "idle" | "waiting" | "recording" | "saving";
export type Status = ["status", number, Capture, boolean, boolean, boolean, "hybrid"?];
export type Feedback = Status | ["ended", number];
export type Command =
  | ["play", number, ...string[]]
  | ["speak", number, number, ...string[]]
  | ["start", number]
  | ["stop"]
  | ["cancel"];
export interface Link {
  close(): void;
  send(message: Command | Feedback): void;
}

const publicKeys = new Set([...requiredClips, "thanks"]);
const validId = (id: unknown) => typeof id === "number" && Number.isSafeInteger(id) && id > 0;
function isCommand([action, stamp, ...keys]: unknown[]) {
  if (action === "cancel" || action === "stop") return stamp === undefined;
  if (!Number.isFinite(stamp)) return false;
  if (action === "start") return keys.length === 0;
  if (action === "speak" && !validId(keys.shift())) return false;
  return (
    (action === "play" || action === "speak") &&
    keys.length > 0 &&
    keys.length <= 12 &&
    keys.every((key) => typeof key === "string" && publicKeys.has(key))
  );
}
function isFeedback(value: unknown[]) {
  if (value[0] === "ended") return value.length === 2 && validId(value[1]);
  const [action, stamp, capture, consent, warning, soundLost] = value;
  return (
    (value.length === 6 || (value.length === 7 && value[6] === "hybrid")) &&
    action === "status" &&
    Number.isFinite(stamp) &&
    typeof capture === "string" &&
    ["idle", "waiting", "recording", "saving"].includes(capture) &&
    typeof consent === "boolean" &&
    typeof warning === "boolean" &&
    typeof soundLost === "boolean"
  );
}

type Endpoint =
  | { code: string; receive: (feedback: Feedback) => void }
  | { show: (code: string) => void; receive: (command: Command) => void };

// Only the rendezvous uses HTTPS. No STUN/TURN providers and no media tracks.
// An ordered channel preserves cancellation order. Never reconnect or queue work.
export function connect(
  peer: Peer,
  endpoint: Endpoint,
  opened: (completion: boolean) => void,
  lost: () => void,
): Link {
  const lifetime = new AbortController();
  const { signal } = lifetime;
  let rtc: RTCPeerConnection | undefined;
  let wire: RTCDataChannel | undefined;
  let heartbeat: number | undefined;
  let authorize: number | undefined;
  let last = 0;
  const deadline = window.setTimeout(() => fail(), "code" in endpoint ? 18000 : 130000);
  function close() {
    if (signal.aborted) return;
    lifetime.abort();
    clearTimeout(deadline);
    clearInterval(heartbeat);
    clearInterval(authorize);
    window.removeEventListener("pagehide", fail);
    document.removeEventListener("visibilitychange", visibility);
    wire?.close();
    rtc?.close();
  }
  function fail() {
    if (signal.aborted) return;
    close();
    lost();
  }
  function visibility() {
    if (document.hidden) fail();
  }
  function send(message: Command | Feedback | ["ping"]) {
    if (signal.aborted) return;
    if (message[0] !== "ping" && !("code" in endpoint ? isCommand(message) : isFeedback(message)))
      return fail();
    if (wire?.readyState !== "open" || wire.bufferedAmount > 4096) return fail();
    try {
      wire.send(JSON.stringify(message));
    } catch {
      fail();
    }
  }
  async function post(data: object) {
    signal.throwIfAborted();
    const response = await fetch("/api/atlas/pair", {
      method: "POST",
      headers: { "content-type": "application/json", "x-club-id": peer.club },
      body: JSON.stringify({ manager: peer.manager, ...data }),
      signal: AbortSignal.any([signal, AbortSignal.timeout(8000)]),
      cache: "no-store",
    });
    if (!response.ok) throw Error("Pairing failed");
    const result = await response.json();
    signal.throwIfAborted();
    return result;
  }
  async function negotiate() {
    const pc = (rtc = new RTCPeerConnection({ iceServers: [] }));
    const channel = (wire = pc.createDataChannel("atlas-v1", { negotiated: true, id: 0 }));
    channel.onclose = channel.onerror = fail;
    pc.onconnectionstatechange = () => {
      if (["failed", "disconnected", "closed"].includes(pc.connectionState)) fail();
    };
    channel.onopen = () => {
      if (signal.aborted) return;
      clearTimeout(deadline);
      last = performance.now();
      heartbeat = window.setInterval(() => {
        if (performance.now() - last > 3000) return fail();
        send(["ping"]);
      }, 750);
      authorize = window.setInterval(() => void post({ action: "check" }).catch(fail), 30000);
      opened(offer?.completion === true);
    };
    channel.onmessage = ({ data }) => {
      if (signal.aborted) return;
      if (typeof data !== "string" || data.length > 512 || performance.now() - last > 3000)
        return fail();
      try {
        const value = JSON.parse(data);
        if (!Array.isArray(value)) return fail();
        last = performance.now();
        if (value.length === 1 && value[0] === "ping") return;
        if ("code" in endpoint) {
          if (!isFeedback(value)) return fail();
          endpoint.receive(value as Feedback);
        } else {
          if (!isCommand(value)) return fail();
          // Echo a recent receiver clock sample: no synchronized device clocks needed.
          if (value.length > 1 && (last - value[1] > 2000 || last < value[1])) return fail();
          endpoint.receive(value as Command);
        }
      } catch {
        fail();
      }
    };
    const offer = "code" in endpoint ? await post({ action: "join", code: endpoint.code }) : null;
    if (offer) await pc.setRemoteDescription({ type: "offer", sdp: offer.sdp });
    await pc.setLocalDescription();
    if (pc.iceGatheringState !== "complete") {
      await new Promise<void>((resolve) => {
        const finish = () => resolve();
        signal.addEventListener("abort", finish, { once: true });
        pc.onicegatheringstatechange = () => {
          if (pc.iceGatheringState === "complete") finish();
        };
      });
    }
    const sdp = pc.localDescription?.sdp;
    if ("code" in endpoint) {
      await post({ action: "answer", ticket: offer.ticket, sdp });
      return;
    }
    const { ticket, code } = await post({ action: "offer", sdp, completion: true });
    endpoint.show(code);
    while (!signal.aborted) {
      await new Promise((resolve) => window.setTimeout(resolve, 1200));
      const answer = await post({ action: "poll", ticket });
      if (answer.sdp) {
        await pc.setRemoteDescription({ type: "answer", sdp: answer.sdp });
        return;
      }
    }
  }
  window.addEventListener("pagehide", fail);
  document.addEventListener("visibilitychange", visibility);
  void negotiate().catch(fail);
  return { close, send };
}
