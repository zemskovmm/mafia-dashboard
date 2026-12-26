import { describe, expect, it, vi } from "vitest";
import { buildApp } from "./app.js";
import type { GoogleAuthPort } from "./google-auth.js";
import type { ApplicationStores } from "./storage-contracts.js";

const unexpectedAccess = vi.fn(async () => {
  throw new Error("HTTP security smoke tests must not access persistence");
});
const stores: ApplicationStores = {
  events: { read: unexpectedAccess },
  games: {
    create: unexpectedAccess,
    save: unexpectedAccess,
    clear: unexpectedAccess,
    get: unexpectedAccess,
    listActive: unexpectedAccess,
    listCompleted: unexpectedAccess,
    readStatisticsInputs: unexpectedAccess,
  },
  tournaments: { list: unexpectedAccess, create: unexpectedAccess, assign: unexpectedAccess },
  players: {
    getRoleIcons: unexpectedAccess,
    list: unexpectedAccess,
    get: unexpectedAccess,
    create: unexpectedAccess,
    update: unexpectedAccess,
    delete: unexpectedAccess,
  },
  clubs: {
    listForUser: unexpectedAccess,
    getRole: unexpectedAccess,
    create: unexpectedAccess,
    claimClubAccess: unexpectedAccess,
    update: unexpectedAccess,
    delete: unexpectedAccess,
  },
  ready: unexpectedAccess,
};

const buildLimitedAuthApp = async (trustedProxyHops: 0 | 1 = 0) => {
  const googleAuth: GoogleAuthPort = {
    configured: true,
    createAuthorizationUrl: vi.fn(
      (state: string) => `https://accounts.example.test?state=${state}`,
    ),
    completeAuthorization: unexpectedAccess,
    getUserForSession: vi.fn(async () => null),
    endSession: unexpectedAccess,
  };
  const app = await buildApp({
    stores,
    googleAuth,
    trustedProxyHops,
    authRateLimit: { limit: 1, windowMs: 10_000 },
  });
  await app.ready();
  return app;
};

const expectSecurityHeaders = (
  headers: Record<string, string | string[] | number | undefined>,
  label: string,
) => {
  const policy = headers["content-security-policy"];
  expect(policy, label).toContain("default-src 'self'");
  expect(policy, label).toContain("base-uri 'self'");
  expect(policy, label).toContain("object-src 'none'");
  expect(policy, label).toContain("frame-ancestors 'none'");
  expect(policy, label).toContain("script-src 'self' https://www.youtube.com");
  expect(policy, label).toContain(
    "frame-src https://www.youtube.com https://www.youtube-nocookie.com",
  );
  expect(policy, label).toContain("style-src 'self' 'unsafe-inline' https://fonts.googleapis.com");
  expect(policy, label).toContain("font-src 'self' https://fonts.gstatic.com");
  expect(policy, label).toContain("img-src 'self' data: blob: https:");
  expect(String(policy).split(";"), label).toContain("media-src 'self' blob:");
  expect(policy, label).toContain("connect-src 'self'");
  expect(policy, label).toContain("form-action 'self'");
  expect(headers["x-frame-options"], label).toBe("DENY");
  expect(headers["x-content-type-options"], label).toBe("nosniff");
  expect(headers["referrer-policy"], label).toBe("strict-origin-when-cross-origin");
  expect(headers["permissions-policy"], label).toBe("picture-in-picture=()");
};

describe("server HTTP security policy", () => {
  it("only allows the fixed hybrid loopback endpoint on the Mac room entry", async () => {
    const app = await buildLimitedAuthApp();
    try {
      for (const url of ["/", "/?atlas=room", "/api/health", "/?atlas=room&other=1"]) {
        const { headers } = await app.inject({ method: "GET", url });
        const connect = String(headers["content-security-policy"])
          .split(";")
          .find((s) => s.startsWith("connect-src"));
        expect(connect).toBe(
          url === "/?atlas=room"
            ? "connect-src 'self' http://127.0.0.1:49736/cue"
            : "connect-src 'self'",
        );
      }
    } finally {
      await app.close();
    }
  });

  it("pairs one Atlas controller only for the same manager and club, without game storage", async () => {
    const club = "991563f2-4cbb-4a2d-b1ab-aef8df48b15b";
    const other = "4be44cc1-eaa2-43fa-97dc-a256e9b8734a";
    const user = { id: "alice", email: "a@example.test", name: "A", picture: null };
    const app = await buildApp({
      stores: {
        ...stores,
        clubs: { ...stores.clubs, getRole: async (id) => (id === "member" ? "user" : "manager") },
      },
      authenticateRequest: async (req) => {
        const id = req.headers["x-test-user"];
        return typeof id === "string" && id ? { ...user, id } : null;
      },
    });
    const post = (body: object, id = user.id, target = club) =>
      app.inject({
        method: "POST",
        url: "/api/atlas/pair",
        headers: { "x-test-user": id, "x-club-id": target },
        payload: { manager: id, ...body },
      });
    const sdp = "v=0\r\nm=application 9 UDP/DTLS/SCTP webrtc-datachannel\r\n";
    const offer = { action: "offer", sdp };
    try {
      expect((await post(offer, "")).statusCode).toBe(401);
      expect((await post(offer, "member")).statusCode).toBe(403);
      expect((await post({ ...offer, manager: "bob" })).statusCode).toBe(403);
      expect((await post({ ...offer, game: {} })).statusCode).toBe(400);
      expect((await post({ ...offer, sdp: `${sdp}m=audio 9 RTP/AVP 0\r\n` })).statusCode).toBe(400);
      const made = await post(offer);
      expect(made.statusCode).toBe(200);
      expect(made.headers["cache-control"]).toBe("no-store");
      const { code, ticket } = made.json();
      expect(code).toMatch(/^\d{6}$/);
      const join = { action: "join", code };
      const poll = { action: "poll", ticket };
      expect((await post(join, "bob")).statusCode).toBe(404);
      expect((await post(join, "alice", other)).statusCode).toBe(404);
      expect((await post(poll)).json()).toEqual({ sdp: null });
      const claimed = (await post(join)).json();
      expect(claimed.sdp).toBe(sdp);
      expect(claimed.completion).toBeFalsy();
      expect(claimed.ticket).not.toBe(ticket);
      expect((await post(join)).statusCode).toBe(404);
      const answer = { action: "answer", ticket: claimed.ticket, sdp };
      expect((await post(answer, "bob")).statusCode).toBe(404);
      expect((await post(answer)).statusCode).toBe(200);
      expect((await post(answer)).statusCode).toBe(404);
      expect((await post(poll)).json()).toEqual({ sdp });
      expect((await post(poll)).statusCode).toBe(404);
      const capable = (await post({ ...offer, completion: true })).json();
      expect((await post({ ...join, code: capable.code })).json()).toMatchObject({
        sdp,
        completion: true,
      });
      const second = (await post(offer)).json();
      const now = Date.now();
      vi.spyOn(Date, "now").mockReturnValue(now + 121_000);
      expect((await post({ ...join, code: second.code })).statusCode).toBe(404);
    } finally {
      vi.restoreAllMocks();
      await app.close();
    }
  });

  it("ignores forwarding headers from direct peers", async () => {
    const app = await buildLimitedAuthApp();

    const first = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "192.0.2.10",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    const spoofed = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "192.0.2.10",
      headers: { "x-forwarded-for": "198.51.100.11" },
    });

    expect(first.statusCode).toBe(302);
    expect(spoofed.statusCode).toBe(429);
    await app.close();
  });

  it("distinguishes direct peers by socket address", async () => {
    const app = await buildLimitedAuthApp();

    const first = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "192.0.2.10",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    const second = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "192.0.2.11",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });

    expect(first.statusCode).toBe(302);
    expect(second.statusCode).toBe(302);
    await app.close();
  });

  it("gives clients behind one trusted proxy independent auth limiter buckets", async () => {
    const app = await buildLimitedAuthApp(1);

    const first = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": "198.51.100.10" },
    });
    const second = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": "198.51.100.11" },
    });

    expect(first.statusCode).toBe(302);
    expect(second.statusCode).toBe(302);
    await app.close();
  });

  it("ignores untrusted forwarding prefixes behind one proxy", async () => {
    const app = await buildLimitedAuthApp(1);

    const first = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": "203.0.113.10, 198.51.100.10" },
    });
    const spoofed = await app.inject({
      method: "GET",
      url: "/api/auth/google/start",
      remoteAddress: "10.0.0.5",
      headers: { "x-forwarded-for": "203.0.113.11, 198.51.100.10" },
    });

    expect(first.statusCode).toBe(302);
    expect(spoofed.statusCode).toBe(429);
    expect(spoofed.headers["retry-after"]).toBe("10");
    expect(spoofed.json()).toEqual({ error: "auth_rate_limited" });
    await app.close();
  });

  it.each([
    ["http://mafia.example.test", false],
    ["https://mafia.example.test", true],
    ["HTTPS://mafia.example.test", true],
  ])("sets a compatible response baseline for %s", async (publicAppUrl, secure) => {
    const app = await buildApp({ stores, publicAppUrl });
    await app.ready();

    const live = await app.inject({ method: "GET", url: "/health/live" });
    const session = await app.inject({ method: "GET", url: "/api/auth/session" });

    expectSecurityHeaders(live.headers, "health");
    expectSecurityHeaders(session.headers, "session");
    expect(session.headers["cache-control"]).toBe("no-store");
    if (secure) {
      expect(live.headers["strict-transport-security"]).toBe("max-age=31536000");
      expect(live.headers["content-security-policy"]).toContain("upgrade-insecure-requests");
    } else {
      expect(live.headers["strict-transport-security"]).toBeUndefined();
      expect(live.headers["content-security-policy"]).not.toContain("upgrade-insecure-requests");
    }
    await app.close();
  });
});
