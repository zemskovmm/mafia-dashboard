import { afterEach, expect, it, vi } from "vitest";
import { AtlasAudio } from "./playback.js";
import { connectHybrid } from "./hybrid.js";

const session = JSON.stringify({ version: 1, origin: location.origin, session: "a".repeat(64) });
const pcm = btoa("\x01\x20".repeat(4800));
const bank = { stop: pcm, warning: pcm, expiry: pcm, thanks: pcm };
function fixture() {
  const nodes: AudioBufferSourceNode[] = [];
  const audio = new AtlasAudio(
    () =>
      ({
        state: "running",
        currentTime: 0,
        resume: vi.fn(),
        createBuffer: (_: number, n: number, rate: number) => ({
          duration: n / rate,
          copyToChannel: vi.fn(),
        }),
        createBufferSource: () => {
          const node = {
            start: vi.fn(),
            stop: vi.fn(),
            connect: vi.fn(),
            disconnect: vi.fn(),
          } as unknown as AudioBufferSourceNode;
          nodes.push(node);
          return node;
        },
      }) as unknown as AudioContext,
  );
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(bank));
  vi.stubGlobal("fetch", fetcher);
  return { audio, nodes, fetcher };
}
afterEach(() => vi.unstubAllGlobals());

it("rejects an oversized local response even if the required clips are present", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue(Response.json({ ...bank, extra: "a".repeat(800000) })),
  );
  await expect(connectHybrid(session)).rejects.toThrow();
});

it("does not acknowledge audio that ends while the engine is still generating", async () => {
  const { audio, nodes, fetcher } = fixture();
  const voice = await connectHybrid(session);
  let pipe!: ReadableStreamDefaultController<Uint8Array>;
  fetcher.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          pipe = c;
        },
      }),
    ),
  );
  const done = vi.fn();
  const playing = audio.stream(voice, ["vote10"], done);
  pipe.enqueue(new TextEncoder().encode(pcm + "\n"));
  await vi.waitFor(() => expect(nodes).toHaveLength(1));
  nodes[0]!.onended?.(new Event("ended"));
  expect(done).not.toHaveBeenCalled();
  pipe.close();
  await expect(playing).rejects.toThrow();
  expect(done).not.toHaveBeenCalled();
});

it("binds to this origin, prepares urgent calls once and never sends arbitrary speech", async () => {
  const { audio, nodes, fetcher } = fixture();
  await expect(
    connectHybrid(session.replace(location.origin, "https://elsewhere.invalid")),
  ).rejects.toThrow();
  expect(fetcher).not.toHaveBeenCalled();
  const voice = await connectHybrid(session);
  for (const cue of Object.keys(bank)) await audio.stream(voice, [cue]);
  expect(nodes).toHaveLength(4);
  await expect(audio.stream(voice, ["name1"])).rejects.toThrow();
  await expect(audio.stream(voice, ["secret text"])).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]).toMatchObject([
    "http://127.0.0.1:49736/cue",
    { credentials: "omit", redirect: "error", body: "[]" },
  ]);
});

it("plays before the stream closes but acknowledges only the last natural end and a complete response", async () => {
  const { audio, nodes, fetcher } = fixture();
  const voice = await connectHybrid(session);
  let pipe!: ReadableStreamDefaultController<Uint8Array>;
  fetcher.mockResolvedValueOnce(
    new Response(
      new ReadableStream({
        start(c) {
          pipe = c;
        },
      }),
    ),
  );
  const done = vi.fn();
  const playing = audio.stream(voice, ["tie", "player8", "short"], done);
  const send = (s: string) => pipe.enqueue(new TextEncoder().encode(s));
  send(pcm.slice(0, 100));
  send(pcm.slice(100) + "\n");
  await vi.waitFor(() => expect(nodes).toHaveLength(1));
  expect(fetcher.mock.calls[1]?.[1]?.body).toBe('["tie","player8","short"]');
  send(pcm + "\nend\n");
  pipe.close();
  await playing;
  nodes[0]!.onended?.(new Event("ended"));
  expect(done).not.toHaveBeenCalled();
  nodes[1]!.onended?.(new Event("ended"));
  expect(done).toHaveBeenCalledOnce();
});

it("aborts an unfinished read on mute, rejects truncation and never acknowledges stale ends", async () => {
  const { audio, nodes, fetcher } = fixture();
  const voice = await connectHybrid(session);
  const done = vi.fn();
  const response = new ReadableStream({
    start(c) {
      c.enqueue(new TextEncoder().encode(pcm + "\n"));
    },
  });
  fetcher.mockResolvedValueOnce(new Response(response));
  const playing = audio.stream(voice, ["vote7"], done);
  await vi.waitFor(() => expect(nodes).toHaveLength(1));
  const end = nodes[0]!.onended;
  audio.cancel();
  await playing;
  expect(fetcher.mock.calls[1]?.[1]?.signal?.aborted).toBe(true);
  expect(nodes[0]?.stop).toHaveBeenCalled();
  end?.call(nodes[0]!, new Event("ended"));
  fetcher.mockResolvedValueOnce(new Response(pcm + "\n"));
  await expect(audio.stream(voice, ["count3"], done)).rejects.toThrow();
  expect(done).not.toHaveBeenCalled();
});
