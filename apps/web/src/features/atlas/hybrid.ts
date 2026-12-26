import { requiredClips } from "./playback.js";

// A link authorizes one local engine, not a configurable network destination.
const endpoint = "http://127.0.0.1:49736/cue";
const instant = ["stop", "warning", "expiry", "thanks"];
const dynamic = new Set(requiredClips.filter((key) => !instant.includes(key)));
export type HybridVoice = (
  keys: string[],
  signal: AbortSignal,
) => AsyncIterable<Float32Array<ArrayBuffer>>;

function decode(line: unknown, limit: number) {
  if (typeof line !== "string" || line.length > limit || !line.length) throw Error("Invalid PCM");
  const bytes = atob(line);
  if (bytes.length % 2 || bytes.length < 2) throw Error("Invalid PCM");
  const samples = new Float32Array(bytes.length / 2);
  for (let i = 0; i < samples.length; i++) {
    const n = bytes.charCodeAt(2 * i) | (bytes.charCodeAt(2 * i + 1) << 8);
    samples[i] = (n >= 32768 ? n - 65536 : n) / 32768;
  }
  return samples;
}

export async function connectHybrid(raw: string): Promise<HybridVoice> {
  const link = JSON.parse(raw);
  if (
    link?.version !== 1 ||
    link.origin !== location.origin ||
    location.origin === "null" ||
    typeof link.session !== "string" ||
    !/^[0-9a-f]{64}$/.test(link.session)
  )
    throw Error("Invalid local link");
  async function request(keys: string[], signal: AbortSignal) {
    const response = await fetch(endpoint, {
      method: "POST",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json", "X-Atlas-Session": link.session },
      body: JSON.stringify(keys),
      signal,
    });
    if (!response.ok || !response.body) throw Error("Voice unavailable");
    return response.body;
  }
  const initial = (await request([], AbortSignal.timeout(4000))).getReader();
  const text = new TextDecoder("utf-8", { fatal: true });
  let rawBank = "";
  let bytes = 0;
  try {
    while (true) {
      const { value, done } = await initial.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > 800_000) throw Error("Oversized voice bank");
      rawBank += text.decode(value, { stream: true });
    }
  } finally {
    void initial.cancel().catch(() => undefined);
  }
  const bank = JSON.parse(rawBank + text.decode());
  const prepared = new Map(
    instant.map((key) => {
      const pcm = decode(bank?.[key], 192000);
      if (pcm.length < 4800 || !pcm.some((x) => Math.abs(x) > 0.005))
        throw Error("Missing prepared voice");
      return [key, pcm] as const;
    }),
  );
  return async function* (keys, signal) {
    const cue = keys.length === 1 && prepared.get(keys[0]!);
    if (cue) {
      yield cue;
      return;
    }
    if (!keys.length || keys.length > 12 || !keys.every((key) => dynamic.has(key)))
      throw Error("Not a public call");
    const reader = (await request(keys, signal)).getReader();
    const cancel = () => void reader.cancel().catch(() => undefined);
    signal.addEventListener("abort", cancel, { once: true });
    const decoder = new TextDecoder("utf-8", { fatal: true });
    let pending = "";
    let end = false;
    let count = 0;
    let audible = false;
    try {
      while (true) {
        signal.throwIfAborted();
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        const lines = pending.split("\n");
        pending = lines.pop()!;
        if (pending.length > 32768) throw Error("Oversized frame");
        for (const line of lines) {
          if (end) throw Error("Trailing data");
          if (line === "end") {
            end = true;
            continue;
          }
          const pcm = decode(line, 32768);
          count += pcm.length;
          if (count > 24_000 * 18) throw Error("Oversized speech");
          audible ||= pcm.some((x) => Math.abs(x) > 0.005);
          yield pcm;
        }
      }
      if (!end || pending || decoder.decode() || !audible || count < 2400)
        throw Error("Incomplete speech");
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
    }
  };
}
