// Run with node --import tsx. Two separate browser profiles, real WebRTC,
// Fastify injection and a synthetic voice and microphone. No listening API.
import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import { fileURLToPath, URL } from "node:url";
import { chromium } from "@playwright/test";
import { build } from "vite";
import { buildApp } from "../../apps/server/src/app.ts";
import { requiredClips } from "../../apps/web/src/features/atlas/playback.ts";
import { checkpoint, currentSetupState, envelope } from "../verify-federation-ui.mjs";
import {
  advanceSetupPhase,
  beginRoleDraw,
  completeRoleDraw,
  createGame,
  createSeededRandom,
  createSetup,
  drawRoleForSeat,
  replayGameLog,
} from "../../packages/game-domain/src/index.ts";

const wholeGame = process.argv.includes("--whole-game");
const hybrid = process.argv.includes("--hybrid");
const requests = [];
const origin = "http://127.0.0.1:57831";
const club = {
  id: "991563f2-4cbb-4a2d-b1ab-aef8df48b15b",
  role: "manager",
  language: "en",
  name: "Atlas fixture",
  city: "Local",
  cardLogo: null,
  headerLogo: null,
  bestMoveEnabled: false,
};
const user = { id: "atlas-fixture", email: "test@example.test", name: "Host", picture: null };
const gameId = "00000000-0000-4000-8000-000000000399";
const seats = Array.from({ length: 10 }, (_, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  seat: index + 1,
}));
let setup = beginRoleDraw(createSetup(seats), createSeededRandom(23));
for (const { seat } of seats) setup = drawRoleForSeat(setup, seat);
let day = createGame(completeRoleDraw(setup));
while (day.phase !== "day") day = advanceSetupPhase(day);
const initial = checkpoint(day, { ...currentSetupState(), setup: null }, gameId);
const session = envelope(club.id, gameId, initial);
const saved = [];
const server = await buildApp({
  publicAppUrl: origin,
  authenticateRequest: async () => user,
  googleAuth: { configured: true },
  stores: {
    clubs: { listForUser: async () => [club], getRole: async () => "manager" },
    games: {
      listActive: async () => [],
      listCompleted: async () => [],
      save: async (operation) => {
        assert.equal(operation.gameId, gameId);
        assert.equal(operation.clubId, club.id);
        saved.push(operation.state);
        return {
          ...operation,
          revision: session.revision + saved.length,
          duplicate: false,
          updatedAt: new Date().toISOString(),
          status: "active",
        };
      },
    },
    players: {
      list: async () =>
        seats.map(({ id, seat }) => ({
          id,
          nickname: `Fixture ${seat}`,
          consent: false,
          clubAccess: "none",
          firstName: null,
          lastName: null,
          email: null,
          consentAt: null,
          lastPlayedAt: null,
          createdAt: "2026-08-18T00:00:00.000Z",
          updatedAt: "2026-08-18T00:00:00.000Z",
          statistics: { gamesPlayed: 0, wins: 0, losses: 0 },
        })),
    },
    tournaments: { list: async () => [] },
  },
});
const { output } = await build({
  root: fileURLToPath(new URL("../../apps/web/", import.meta.url)),
  logLevel: "silent",
  build: { write: false },
});
const assets = new Map(output.map((file) => [file.fileName, file]));
const wav = Buffer.alloc(48044);
wav.write("RIFF");
wav.writeUInt32LE(wav.length - 8, 4);
wav.write("WAVEfmt ", 8);
wav.writeUInt32LE(16, 16);
wav.writeUInt16LE(1, 20);
wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(24000, 24);
wav.writeUInt32LE(48000, 28);
wav.writeUInt16LE(2, 32);
wav.writeUInt16LE(16, 34);
wav.write("data", 36);
wav.writeUInt32LE(wav.length - 44, 40);
// Exercise non-silent PCM even with browser output muted.
for (let i = 0; i < 24000; i++)
  wav.writeInt16LE(Math.round(2000 * Math.sin((i * Math.PI) / 24)), 44 + 2 * i);
const pack = Buffer.from(
  JSON.stringify({
    version: 1,
    language: "ru",
    tone: "calm",
    names: [],
    clips: Object.fromEntries(requiredClips.map((key) => [key, wav.toString("base64")])),
  }),
);
const browser = await chromium.launch({
  executablePath: process.env.ATLAS_CHROMIUM,
  chromiumSandbox: true,
  args: ["--mute-audio", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
const errors = [];
async function device(mac) {
  const page = await browser.newPage({ viewport: { width: 1366, height: 1024 }, hasTouch: true });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message.slice(0, 100)));
  await page.route("**/*", async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (hybrid && mac && url.href === "http://127.0.0.1:49736/cue") {
      // Intercept the exact loopback URL. Never contact an installed voice service.
      const headers = {
        "access-control-allow-origin": origin,
        "access-control-allow-methods": "POST",
        "access-control-allow-headers": "content-type, x-atlas-session",
      };
      if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
      assert.equal(request.method(), "POST");
      assert.equal(request.headers()["x-atlas-session"], "a".repeat(64));
      const keys = request.postDataJSON();
      requests.push(keys);
      const frame = wav.subarray(44, 24044).toString("base64");
      if (!keys.length)
        return route.fulfill({
          headers,
          json: { stop: frame, warning: frame, expiry: frame, thanks: frame },
        });
      return route.fulfill({
        headers,
        contentType: "application/x-atlas-pcm",
        body: `${frame}\n`.repeat(4) + "end\n",
      });
    }
    if (url.origin !== origin) return route.abort();
    const path = url.pathname;
    if (path.startsWith("/api/") || path.startsWith("/health/")) {
      const fixtureSave =
        !mac && request.method() === "PUT" && path === `/api/game-sessions/${gameId}`;
      if (
        (request.method() !== "GET" && path !== "/api/atlas/pair" && !fixtureSave) ||
        (mac &&
          !["/api/atlas/pair", "/api/auth/session", "/api/clubs", "/health/version"].includes(path))
      ) {
        errors.push(`Unexpected request: ${path}`);
        return route.abort();
      }
      const response = await server.inject({
        url: path + url.search,
        method: request.method(),
        headers: request.headers(),
        payload: request.postData() ?? undefined,
      });
      if (response.statusCode >= 400) errors.push(`${path}: ${response.statusCode}`);
      return route.fulfill({
        status: response.statusCode,
        contentType: "application/json",
        body: response.body,
      });
    }
    const asset = assets.get(path === "/" ? "index.html" : path.slice(1));
    if (!asset) return route.abort();
    return route.fulfill({
      body: asset.type === "chunk" ? asset.code : Buffer.from(asset.source),
      contentType:
        path === "/"
          ? "text/html"
          : path.endsWith(".css")
            ? "text/css"
            : path.endsWith(".js")
              ? "text/javascript"
              : "application/octet-stream",
    });
  });
  await page.addInitScript(() => {
    const meter = (window.meter = { starts: 0, stops: 0, mic: 0, tracks: [] });
    const createChannel = window.RTCPeerConnection.prototype.createDataChannel;
    window.RTCPeerConnection.prototype.createDataChannel = function (...args) {
      const channel = createChannel.apply(this, args);
      meter.channel = channel;
      channel.addEventListener("message", ({ data }) => {
        const [kind, value] = JSON.parse(data);
        if (kind === "status") meter.stamp = value;
        if (kind === "ended" && value === meter.pending) {
          meter.ack = window.performance.now() - meter.sent;
        }
        if (kind === "speak") {
          meter.call = { received: window.performance.now(), clips: [] };
        }
      });
      return channel;
    };
    for (const [key, field] of [
      ["start", "starts"],
      ["stop", "stops"],
    ]) {
      const method = window.AudioBufferSourceNode.prototype[key];
      window.AudioBufferSourceNode.prototype[key] = function (...args) {
        meter.speaker = this.context;
        if (key === "start" && meter.call) {
          const call = meter.call;
          const at = args[0];
          const duration = this.buffer.duration;
          const now = window.performance.now();
          const end = now + (at - this.context.currentTime + duration) * 1000;
          const clip = { at, duration, scheduled: now - call.received };
          call.clips.push(clip);
          this.addEventListener(
            "ended",
            () => {
              clip.late = window.performance.now() - end;
            },
            { once: true },
          );
        }
        meter[field]++;
        return method.apply(this, args);
      };
    }
    window.navigator.mediaDevices.getUserMedia = async (constraints) => {
      if (constraints?.video) throw Error("No camera permission in paired play");
      meter.mic++;
      const ctx = new window.AudioContext();
      const osc = ctx.createOscillator();
      const dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      meter.tracks = dest.stream.getTracks();
      return dest.stream;
    };
  });
  if (!mac) {
    await page.goto(`${origin}/health/version`);
    await page.evaluate((fixture) => {
      window.localStorage.setItem("mafia-dashboard.game-session.v5", JSON.stringify(fixture));
    }, session);
  }
  await page.goto(`${origin}/${mac ? "?atlas=room" : ""}`);
  return page;
}
const button = (page, name) => page.getByRole("button", { name, exact: true });
// Only the synthetic controller sends these calls. No pending host action owns their IDs.
async function sample(room, controller, index, gapMs) {
  await controller.evaluate((i) => {
    const m = window.meter;
    m.pending = 10000 + i;
    m.ack = null;
    m.sent = window.performance.now();
    m.channel.send(JSON.stringify(["speak", m.stamp, m.pending, "player1", "minute"]));
  }, index);
  await controller.waitForFunction(() => window.meter.ack !== null);
  const ack = await controller.evaluate(() => window.meter.ack);
  const clips = await room.evaluate(() => window.meter.call.clips);
  assert.equal(clips.length, 2);
  const [first, last] = clips;
  assert.ok(Number.isFinite(last.late));
  const audio = (first.duration + last.duration) * 1000;
  const gap = (last.at - first.at - first.duration) * 1000;
  assert.ok(Math.abs(audio - 2000) < 1);
  assert.ok(Math.abs(gap - gapMs) <= 5);
  return {
    schedule: first.scheduled,
    gap,
    endLag: last.late,
    ack,
    abovePCM: ack - audio,
    overhead: ack - audio - gap,
  };
}
function report(category, rows, budget) {
  const p95 = Object.fromEntries(
    Object.keys(rows[0]).map((key) => {
      const values = rows.map((row) => row[key]).sort((a, b) => a - b);
      return [key, values[Math.ceil(values.length * 0.95) - 1]];
    }),
  );
  console.log(
    category,
    rows.length,
    "speaker p95 ms",
    JSON.stringify(p95, (_, value) =>
      typeof value === "number" ? Number(value.toFixed(2)) : value,
    ),
  );
  assert.ok(p95.schedule <= budget, `${category} scheduling exceeded ${budget} ms`);
}
async function benchmark(pace, gapMs) {
  const cold = [],
    warm = [];
  for (let i = 0; i < 5; i++) {
    const room = await device(true);
    const controller = await device(false);
    try {
      await room
        .getByLabel("Import voice packs")
        .setInputFiles({ name: "test.atlas", mimeType: "application/json", buffer: pack });
      assert.equal(
        await button(room, "Original").getAttribute("aria-pressed", { timeout: 2000 }),
        "true",
      );
      await button(room, "Show pairing code").click();
      const pin = await room.getByLabel("Mac pairing code").innerText();
      await button(controller, "Atlas").tap();
      await controller.getByLabel("Mac pairing code").fill(pin);
      await button(controller, "Pair Mac").tap();
      await controller.waitForFunction(() => window.meter.stamp);
      await button(room, pace).click();
      assert.equal(await button(controller, "Brisk").count(), 0);
      assert.equal(await room.evaluate(() => window.meter.starts), 0);
      // Each controller restores its synthetic checkpoint before pairing.
      const restored = saved.length;
      cold.push(await sample(room, controller, 0, gapMs));
      if (i === 4) {
        report(`${pace} cold`, cold, 500);
        for (let j = 1; j <= 20; j++) warm.push(await sample(room, controller, j, gapMs));
        report(`${pace} warm`, warm, 150);
      }
      assert.equal(saved.length, restored);
    } finally {
      await controller.context().close();
      await room.context().close();
    }
  }
  assert.ok(
    saved.every(
      (state) => state.events.length === 1 && state.events[0].type === "game.checkpointed",
    ),
  );
}
async function verifyHybrid() {
  const mac = await device(true);
  await mac.getByLabel("Connect local Studio (.atlaslink)").setInputFiles({
    name: "Room.atlaslink",
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify({ version: 1, origin, session: "a".repeat(64) })),
  });
  await button(mac, "Sound check").click();
  await mac.waitForFunction(() => window.meter.starts === 4);
  await button(mac, "Stop sound").click();
  await button(mac, "Show pairing code").click();
  const code = await mac.getByLabel("Mac pairing code").innerText();
  const tablet = await device(false);
  await button(tablet, "Next player").waitFor();
  await button(tablet, "Atlas").tap();
  await tablet.getByLabel("Mac pairing code").fill(code);
  await button(tablet, "Pair Mac").tap();
  await tablet.getByText("Mac connected", { exact: true }).waitFor();
  await tablet.evaluate(() => {
    const m = window.meter;
    m.pending = 9999;
    m.sent = window.performance.now();
    m.channel.send(JSON.stringify(["speak", m.stamp, m.pending, "thanks"]));
  });
  await tablet.waitForFunction(() => window.meter.ack > 0);
  assert.deepEqual(requests, [[], ["morning", "player1", "minute"]]);
  await tablet.getByLabel("Automate whole game").check();
  await button(tablet, "Close").tap();
  await button(tablet, "Start Auto").tap();
  await mac.waitForFunction(() => window.meter.starts === 9);
  await tablet.waitForTimeout(1200);
  assert.equal(await button(tablet, "Pause timer").count(), 0);
  await button(tablet, "Pause timer").waitFor();
  assert.deepEqual(requests, [[], ["morning", "player1", "minute"], ["player1", "minute"]]);
  await button(tablet, "Mute Atlas").tap();
  assert.deepEqual(await tablet.evaluate(() => [window.meter.starts, window.meter.mic]), [0, 0]);
  assert.equal(await mac.evaluate(() => window.meter.mic), 0);
  assert.deepEqual(errors, []);
  console.log(
    "Paired hybrid: no pack, single warmup, prepared thanks, streamed speaker, timer gated on final frame, no microphone.",
  );
}
async function verifyPack() {
  await benchmark("Original", 80);
  await benchmark("Brisk", 35);
  const mac = await device(true);
  await mac
    .getByLabel("Import voice packs")
    .setInputFiles({ name: "test.atlas", mimeType: "application/json", buffer: pack });
  for (const pace of ["Original", "Brisk"]) {
    await button(mac, pace).click();
    const before = await mac.evaluate(() => window.meter.starts);
    await button(mac, "Sound check").click();
    await mac.waitForFunction((n) => window.meter.starts === n + 3, before);
    await button(mac, "Stop sound").click();
  }
  await button(mac, "Remember voice on this Mac").click();
  await button(mac, "Forget saved voice").waitFor();
  const originalId = user.id;
  user.id = "another-manager";
  await mac.reload();
  await mac.getByLabel("Import voice packs").waitFor();
  await mac.waitForFunction(() => !window.document.querySelector("input[type=file]")?.disabled);
  assert.equal(await button(mac, "Show pairing code").isDisabled(), true);
  user.id = originalId;
  await mac.reload();
  await button(mac, "Forget saved voice").waitFor();
  await button(mac, "Show pairing code").click();
  const code = await mac.getByLabel("Mac pairing code").innerText();
  assert.match(code, /^\d{6}$/);
  const tablet = await device(false);
  await button(tablet, "Next player").waitFor();
  await button(tablet, "Atlas").tap();
  await tablet.getByLabel("Mac pairing code").fill(code);
  await button(tablet, "Pair Mac").tap();
  await tablet.getByText("Mac connected", { exact: true }).waitFor();
  assert.equal(await button(tablet, "Start recording").isDisabled(), true);
  assert.deepEqual(await mac.evaluate(() => [window.meter.starts, window.meter.mic]), [0, 0]);
  await button(mac, "Brisk").click();
  await button(tablet, "Sound check").tap();
  await mac.waitForFunction(() => window.meter.starts === 3);
  await button(tablet, "Stop sound").tap();
  await mac.waitForFunction(() => window.meter.stops >= 3);
  await mac.getByLabel("Everyone has agreed to recording").check();
  await button(tablet, "Start recording").tap();
  await button(tablet, "Stop recording").waitFor();
  if (wholeGame) {
    await tablet.getByLabel("Automate whole game").check();
    await button(tablet, "Close").tap();
    await button(tablet, "Start Auto").tap();
  } else {
    await button(tablet, "Enable Atlas").tap();
    await button(tablet, "Run speaking round").tap();
  }
  await mac.waitForFunction(() => window.meter.starts === 5);
  await tablet.waitForTimeout(1200); // First clip ended; second must still gate the clock.
  assert.equal(await button(tablet, "Pause timer").count(), 0);
  await button(tablet, "Pause timer").waitFor();
  assert.match(await button(tablet, "Pause timer").innerText(), /60/);
  await button(tablet, wholeGame ? "Pause Auto" : "Pause timer").tap();
  await button(tablet, "Resume timer").waitFor();
  // The timer face reserves two taps within 350 ms for reset, not resume.
  if (!wholeGame) await tablet.waitForTimeout(400);
  await button(tablet, wholeGame ? "Resume Auto" : "Resume timer").tap();
  await button(tablet, "Pause timer").waitFor();
  assert.equal(
    await button(tablet, "Pause timer").count(),
    1,
    "Expected a running countdown after resume",
  );
  await mac.waitForFunction(() => window.meter.starts === 7, null, { timeout: 70000 });
  assert.equal(saved.at(-1)?.game.currentTurnIndex ?? 0, 0);
  await mac.waitForFunction(() => window.meter.starts === 9);
  await button(tablet, "Pause timer").waitFor();
  const state = saved.at(-1);
  assert.equal(state.game.currentTurnIndex, 1);
  assert.deepEqual(
    state.events.map((event) => event.type),
    ["game.checkpointed", "turn.completed"],
  );
  assert.deepEqual(replayGameLog(state.initialGame, state.events).game, state.game);
  if (wholeGame) {
    assert.equal(await button(tablet, "Pause Auto").count(), 1);
    assert.doesNotMatch(JSON.stringify(state), /whole-game|autoHost|observation/);
  }
  await button(tablet, "Mute Atlas").tap();
  assert.equal(await button(tablet, "Stop automation").count(), 0);
  assert.equal(await button(tablet, "Pause timer").count(), 1);
  assert.equal(await mac.evaluate(() => window.meter.tracks[0].readyState), "live");
  await mac.evaluate(() => window.meter.speaker.suspend());
  await mac.getByRole("alert").waitFor();
  assert.equal(await mac.evaluate(() => window.meter.tracks[0].readyState), "live");
  await button(mac, "Restore sound").click();
  await tablet.waitForTimeout(2300);
  await button(tablet, "Stop recording").tap();
  const [download] = await Promise.all([
    mac.waitForEvent("download"),
    mac.getByRole("button", { name: /^Download/ }).click(),
  ]);
  assert.equal(await download.failure(), null);
  const recording = [];
  for await (const part of await download.createReadStream()) recording.push(part);
  const duration = await mac.evaluate(
    async (data) => {
      const ctx = new window.AudioContext();
      return (await ctx.decodeAudioData(Uint8Array.from(data).buffer)).duration;
    },
    Array.from(Buffer.concat(recording)),
  );
  assert.ok(duration > 1);
  assert.deepEqual(await tablet.evaluate(() => [window.meter.starts, window.meter.mic]), [0, 0]);
  await button(tablet, "Atlas").tap();
  assert.equal(await button(tablet, "Start recording").isDisabled(), true);
  await mac.getByLabel("Everyone has agreed to recording").check();
  await button(tablet, "Start recording").tap();
  await button(tablet, "Stop recording").waitFor();
  if (wholeGame) {
    await tablet.reload();
    await button(tablet, "Start Auto").waitFor();
    assert.equal(await button(tablet, "Start Auto").isDisabled(), true);
    assert.equal(await button(tablet, "Pause Auto").count(), 0);
    assert.equal(await tablet.evaluate(() => window.meter.mic), 0);
  }
  await tablet.close();
  await mac.waitForFunction(() => window.meter.tracks[0].readyState === "ended");
  await button(mac, "Forget saved voice").click();
  await button(mac, "Remember voice on this Mac").waitFor();
  await mac.reload();
  await mac.getByLabel("Import voice packs").waitFor();
  assert.equal(await button(mac, "Show pairing code").isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log(
    `Paired two Chromium contexts (${wholeGame ? "whole game" : "one round"}). Silent until requested, 3 Mac clips cancelled. Timed a full speech, warned, called time, saved and replayed one handover, started the second clock. Synthetic recording decoded (${duration.toFixed(2)} s), mute independent, disconnect stopped capture, voice restored and forgotten.`,
  );
}
try {
  if (hybrid) await verifyHybrid();
  else await verifyPack();
} catch (error) {
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await server.close();
}
