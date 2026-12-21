import { randomInt, randomUUID } from "node:crypto";
import type { FastifyReply } from "fastify";
import { z } from "zod";
import { createFixedWindowLimiter } from "./http-security.js";

const manager = z.string().min(1).max(256);
const ticket = z.uuid();
const sdp = z
  .string()
  .max(16384)
  .refine((value) => {
    const media = value.split(/\r?\n/).filter((line) => line.startsWith("m="));
    return (
      value.startsWith("v=0") &&
      media.length === 1 &&
      /^m=application \d+ UDP\/DTLS\/SCTP webrtc-datachannel$/.test(media[0] ?? "")
    );
  });
const signal = z.discriminatedUnion("action", [
  z.strictObject({
    action: z.literal("offer"),
    manager,
    sdp,
    completion: z.literal(true).optional(),
  }),
  z.strictObject({ action: z.literal("join"), manager, code: z.string().regex(/^\d{6}$/) }),
  z.strictObject({ action: z.literal("answer"), manager, ticket, sdp }),
  z.strictObject({ action: z.literal("poll"), manager, ticket }),
  z.strictObject({ action: z.literal("check"), manager }),
]);

// A single-use rendezvous, not a game session. No signalling data goes to storage.
// A process restart or split across replicas requires a fresh pairing code.
interface Pending {
  expires: number;
  code: string;
  offer: string;
  completion: boolean;
  receiver: string;
  controller?: string;
  answer?: string;
}
export function atlasPairing() {
  const pending = new Map<string, Pending>();
  const attempts = createFixedWindowLimiter({ limit: 12, windowMs: 60_000 });
  const traffic = createFixedWindowLimiter({ limit: 150, windowMs: 60_000 });
  return (user: string, club: string, body: unknown, reply: FastifyReply) => {
    const request = signal.safeParse(body);
    if (!request.success) return reply.code(400).send({ error: "invalid_signal" });
    const data = request.data;
    if (user !== data.manager) return reply.code(403).send({ error: "manager_changed" });
    const limited = () => reply.code(429).send({ error: "pairing_busy" });
    if (!traffic.consume(user).allowed) return limited();
    if (data.action === "check") return { ok: true };
    if ((data.action === "join" || data.action === "offer") && !attempts.consume(user).allowed)
      return limited();
    const key = JSON.stringify([club, user]);
    const pair = pending.get(key);
    if (data.action === "offer") {
      if (!pair && pending.size >= 256) return limited();
      const entry: Pending = {
        expires: Date.now() + 120_000,
        code: String(randomInt(100000, 1000000)),
        receiver: randomUUID(),
        offer: data.sdp,
        completion: data.completion === true,
      };
      pending.set(key, entry);
      setTimeout(() => {
        if (pending.get(key)?.receiver === entry.receiver) pending.delete(key);
      }, 120_000).unref();
      return { code: entry.code, ticket: entry.receiver };
    }
    if (pair && pair.expires > Date.now()) {
      if (data.action === "join" && !pair.controller && data.code === pair.code) {
        pair.controller = randomUUID();
        return { ticket: pair.controller, sdp: pair.offer, completion: pair.completion };
      }
      if (data.action === "answer" && data.ticket === pair.controller && !pair.answer) {
        pair.answer = data.sdp;
        return { ok: true };
      }
      if (data.action === "poll" && data.ticket === pair.receiver) {
        if (pair.answer) pending.delete(key);
        return { sdp: pair.answer ?? null };
      }
    }
    return reply.code(404).send({ error: "pairing_unavailable" });
  };
}
