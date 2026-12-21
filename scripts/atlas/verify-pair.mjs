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
    for (const [key, field] of [
      ["start", "starts"],
      ["stop", "stops"],
    ]) {
      const method = window.AudioBufferSourceNode.prototype[key];
      window.AudioBufferSourceNode.prototype[key] = function (...args) {
        meter.speaker = this.context;
        meter[field]++;
        return method.apply(this, args);
      };
    }
    window.navigator.mediaDevices.getUserMedia = async () => {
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
let mac, tablet;
try {
  mac = await device(true);
  await mac
    .getByLabel("Import voice packs")
    .setInputFiles({ name: "test.atlas", mimeType: "application/json", buffer: pack });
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
  tablet = await device(false);
  await button(tablet, "Next player").waitFor();
  await button(tablet, "Atlas").tap();
  await tablet.getByLabel("Mac pairing code").fill(code);
  await button(tablet, "Pair Mac").tap();
  await tablet.getByText("Mac connected", { exact: true }).waitFor();
  assert.equal(await button(tablet, "Start recording").isDisabled(), true);
  assert.deepEqual(await mac.evaluate(() => [window.meter.starts, window.meter.mic]), [0, 0]);
  await button(tablet, "Sound check").tap();
  await mac.waitForFunction(() => window.meter.starts === 3);
  await button(tablet, "Stop sound").tap();
  await mac.waitForFunction(() => window.meter.stops >= 3);
  await mac.getByLabel("Everyone has agreed to recording").check();
  await button(tablet, "Start recording").tap();
  await button(tablet, "Stop recording").waitFor();
  await button(tablet, "Enable Atlas").tap();
  await button(tablet, "Run speaking round").tap();
  await mac.waitForFunction(() => window.meter.starts === 5);
  assert.equal(await button(tablet, "Pause timer").count(), 0);
  await button(tablet, "Pause timer").waitFor();
  assert.match(await button(tablet, "Pause timer").innerText(), /60/);
  await button(tablet, "Pause timer").tap();
  await button(tablet, "Resume timer").tap();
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
  await tablet.close();
  await mac.waitForFunction(() => window.meter.tracks[0].readyState === "ended");
  await button(mac, "Forget saved voice").click();
  await button(mac, "Remember voice on this Mac").waitFor();
  await mac.reload();
  await mac.getByLabel("Import voice packs").waitFor();
  assert.equal(await button(mac, "Show pairing code").isDisabled(), true);
  assert.deepEqual(errors, []);
  console.log(
    `Paired two Chromium contexts. Silent until requested, 3 Mac clips cancelled. Timed a full speech, warned, called time, saved and replayed one handover, started the second clock. Synthetic recording decoded (${duration.toFixed(2)} s), mute independent, disconnect stopped capture, voice restored and forgotten.`,
  );
} catch (error) {
  console.error(errors);
  for (const page of [mac, tablet])
    if (page && !page.isClosed())
      console.error(
        (await page.locator("body").innerText()).replace(/\d{6}/g, "[code]").slice(0, 500),
      );
  throw error;
} finally {
  await browser.close();
  await server.close();
}
