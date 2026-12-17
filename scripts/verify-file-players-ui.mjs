/* global URL, document, innerHeight, innerWidth, getComputedStyle, indexedDB, File, crypto, localStorage, requestAnimationFrame */
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { Buffer } from "node:buffer";
import { expect } from "@playwright/test";
import { enterManageSection } from "./workspace-menu-paths.mjs";
const sourceLabels = {
  en: { group: "Music source", local: "Local music", ipad: "iPad files", youtube: "YouTube Music" },
  ru: {
    group: "Источник музыки",
    local: "Музыка с устройства",
    ipad: "Файлы iPad",
    youtube: "YouTube Music",
  },
};
const sources = ["local", "ipad", "youtube"];
const sourceGroup = (page, locale) =>
  page
    .locator("#manage-music-setup")
    .getByRole("group", { name: sourceLabels[locale].group, exact: true });
const sourceButton = (page, source, locale) =>
  sourceGroup(page, locale).getByRole("button", {
    name: sourceLabels[locale][source],
    exact: true,
  });

async function selectMusicSource(page, source, locale = "en") {
  await page
    .getByRole("button", {
      name: locale === "ru" ? "Открыть меню управления" : "Open Manage menu",
      exact: true,
    })
    .click();
  await enterManageSection(page, "music", locale);
  await sourceButton(page, source, locale).click();
  await assertSetupMusicSources(page, source, locale);
  await page
    .locator("#manage-menu-drawer")
    .getByRole("button", { name: locale === "ru" ? "Закрыть меню" : "Close menu", exact: true })
    .click();
  await assertLiveMusicSource(page, source, locale);
}

// Follow the host's actual Preferences route rather than seeding the choice.
export async function selectYouTubePlayer(page, locale = "en") {
  await selectMusicSource(page, "youtube", locale);
}

export async function assertLiveMusicSource(page, selected, locale = "en") {
  const dock = page.locator(".music-dock");
  await expect(dock).toHaveAttribute("data-source", selected);
  for (const source of sources) {
    await expect(
      dock.getByRole("button", {
        name: sourceLabels[locale][source],
        exact: true,
        includeHidden: true,
      }),
    ).toHaveCount(0);
  }
}

export async function assertSetupMusicSources(page, selected, locale = "en") {
  await expect(sourceGroup(page, locale).getByRole("button")).toHaveCount(sources.length);
  for (const source of sources) {
    const button = sourceButton(page, source, locale);
    await expect(button).toBeVisible();
    await expect(button).toBeEnabled();
    await expect(button).toHaveAttribute("aria-pressed", String(source === selected));
    await button.click({ trial: true });
    const hit = await button.evaluate((element) => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return (
        element.tagName === "BUTTON" &&
        element.type === "button" &&
        width >= 48 &&
        height >= 48 &&
        left >= -1 &&
        top >= -1 &&
        right <= innerWidth + 1 &&
        bottom <= innerHeight + 1 &&
        element.contains(document.elementFromPoint(left + width / 2, top + height / 2))
      );
    });
    assert.ok(hit, `${sourceLabels[locale][source]} must be a reachable native button`);
  }
}

// Observe the App's actual graph, without replacing AudioContext, modifying its
// output, injecting media events, or granting autoplay in the browser.
export function installNativeFadeProbe() {
  const prototype = (window.AudioContext ?? window.webkitAudioContext)?.prototype;
  if (!prototype) return;
  const { createGain, createMediaElementSource } = prototype;
  const contexts = new WeakMap();
  const gains = new WeakMap();
  prototype.createMediaElementSource = function (media) {
    const node = createMediaElementSource.call(this, media);
    contexts.set(media, this);
    return node;
  };
  prototype.createGain = function () {
    const node = createGain.call(this);
    gains.set(this, node);
    return node;
  };
  window.__uiNativeFade = (media) => {
    const context = contexts.get(media);
    const node = gains.get(context);
    return node ? { gain: node.gain.value, state: context.state } : null;
  };
}

function tone(name, duration, frequency) {
  const sampleRate = 8_000;
  const samples = sampleRate * duration;
  const buffer = Buffer.alloc(44 + 2 * samples);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // mono
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(2 * sampleRate, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(2 * samples, 40);
  for (let sample = 0; sample < samples; sample++) {
    buffer.writeInt16LE(
      Math.round(2_000 * Math.sin((2 * Math.PI * sample * frequency) / sampleRate)),
      44 + 2 * sample,
    );
  }
  return {
    duration,
    sha256: createHash("sha256").update(buffer).digest("hex"),
    file: { name, mimeType: "audio/wav", buffer },
  };
}

const visible = (target) => expect(target).toBeVisible();
const near = (a, b) => Math.abs(a - b) <= 1;
const trackNames = (tracks) => tracks.map(({ file }) => file.name);

function fileDeck(page, source) {
  const name = sourceLabels.en[source];
  const controlName = source === "local" ? "local music" : name;
  const region = page.locator(".music-dock").getByRole("region", { name, exact: true });
  return {
    name,
    region,
    toggle: page
      .locator(".music-dock")
      .getByRole("button", { name: `${name} playlist`, exact: true }),
    rows: region.getByRole("listitem"),
    add: region.getByRole("button", { name: "Add music", exact: true }),
    range: region.getByRole("slider", { name: `${name} position`, exact: true }),
    audio: page.locator(`.music-dock [data-deck="${source}"] audio`),
    fadeIn: region.getByRole("button", { name: `Fade in ${controlName}`, exact: true }),
    quickFade: region.getByRole("button", { name: `Quick fade out ${controlName}`, exact: true }),
  };
}

async function playlist(deck, tracks) {
  await expect(deck.toggle).toHaveAttribute("aria-expanded", "true");
  await expect(deck.rows.locator(":scope > span")).toHaveText(trackNames(tracks));
  await expect(deck.add).toBeEnabled();
  if (tracks.length > 0) {
    assert.ok(
      await deck.add.evaluate((button) => {
        const list = button.parentElement.querySelector("ol");
        return (
          Boolean(list.compareDocumentPosition(button) & 4) &&
          list.getBoundingClientRect().bottom <= button.getBoundingClientRect().top + 1
        );
      }),
      `${deck.name}: Add music must follow the track list, not precede it`,
    );
  }
}

async function openFileChooser(page, deck) {
  const [chooser] = await Promise.all([page.waitForEvent("filechooser"), deck.add.click()]);
  assert.ok(chooser.isMultiple(), `${deck.name}: Add music must open a multi-file picker`);
  return chooser;
}

async function pickFiles(page, deck, tracks, expected = tracks) {
  const chooser = await openFileChooser(page, deck);
  await chooser.setFiles(tracks.map(({ file }) => file));
  await playlist(deck, expected);
}

const media = (deck) =>
  deck.audio.evaluate((audio) => ({
    native: audio instanceof window.HTMLAudioElement,
    paused: audio.paused,
    duration: audio.duration,
    time: audio.currentTime,
    seeking: audio.seeking,
    src: audio.currentSrc,
    error: audio.error?.code ?? null,
  }));

async function prepared(deck, track) {
  await expect(deck.range).toBeEnabled();
  if (track) {
    await expect(deck.range).toHaveAttribute("aria-valuetext", `0:00 of 0:${track.duration}`);
  }
  const state = await media(deck);
  assert.ok(
    state.native &&
      state.paused &&
      Number.isFinite(state.duration) &&
      state.duration > 0 &&
      (!track || (state.duration === track.duration && state.time === 0)) &&
      state.src.startsWith("blob:") &&
      state.error === null,
    `${deck.name} was not prepared without playback: ${JSON.stringify(state)}`,
  );
}

async function seekByPointer(range, fraction) {
  await expect(range).toBeEnabled();
  const box = await range.boundingBox();
  await range.click({ position: { x: box.width * fraction, y: box.height / 2 } });
  const { value, max } = await range.evaluate((input) => ({
    value: input.valueAsNumber,
    max: Number(input.max),
  }));
  assert.ok(
    Math.abs(value / max - fraction) < 0.08,
    `Native range click did not select the expected neighborhood: ${value}/${max}`,
  );
  return value;
}

async function seekPaused(deck, fraction) {
  const before = await media(deck);
  const target = await seekByPointer(deck.range, fraction);
  await expect
    .poll(
      async () => {
        const state = await media(deck);
        return state.paused && !state.seeking && Math.abs(state.time - target) < 0.08;
      },
      { message: `${deck.name}: native playhead did not move while paused` },
    )
    .toBe(true);
  const after = await media(deck);
  assert.equal(after.src, before.src);
  assert.equal(after.duration, before.duration);
  return after.time;
}

async function playPrepared(deck) {
  const before = await media(deck);
  await deck.fadeIn.click();
  await expect
    .poll(
      async () => {
        const state = await media(deck);
        return !state.paused && state.src === before.src && state.time > before.time + 0.25;
      },
      { message: `${deck.name}: real native playhead never advanced` },
    )
    .toBe(true);
  await expect
    .poll(() => deck.audio.evaluate((audio) => window.__uiNativeFade?.(audio)), {
      message: `${deck.name}: native fade-in must reach full gain`,
    })
    .toEqual({ state: "running", gain: 1 });
  return media(deck);
}

async function fadeAndPause(deck) {
  const before = await media(deck);
  await deck.quickFade.click();
  const ramp = await deck.audio.evaluate(
    (audio) =>
      new Promise((resolve) => {
        const until = window.performance.now() + 1_000;
        const sample = () => {
          const output = window.__uiNativeFade?.(audio);
          if (
            !audio.paused &&
            output?.state === "running" &&
            output.gain > 0.05 &&
            output.gain < 0.95
          )
            resolve(output.gain);
          else if (audio.paused || window.performance.now() >= until) resolve(null);
          else requestAnimationFrame(sample);
        };
        sample();
      }),
  );
  assert.notEqual(ramp, null, `${deck.name}: no real intermediate native gain during Quick fade`);
  await expect.poll(async () => (await media(deck)).paused, { timeout: 1_800 }).toBe(true);
  const after = await media(deck);
  assert.ok(
    after.time > before.time + 0.25 && after.time < before.time + 1.25,
    JSON.stringify({ before, after }),
  );
  assert.equal(after.src, before.src);
  assert.equal(after.error, null);
  return { name: deck.name, before, ramp, after };
}

async function storedFiles(page, clubId, userId, playlists) {
  const rows = await page.evaluate(async () => {
    const db = await new Promise((resolve, reject) => {
      const request = indexedDB.open("mafia-dashboard.local-music");
      request.onupgradeneeded = () => request.transaction.abort(); // verification never seeds data
      request.onerror = () => reject(request.error);
      request.onsuccess = () => resolve(request.result);
    });
    try {
      const entries = await new Promise((resolve, reject) => {
        const request = db
          .transaction("tracks", "readonly")
          .objectStore("tracks")
          .index("by-library")
          .getAll();
        request.onerror = () => reject(request.error);
        request.onsuccess = () => resolve(request.result);
      });
      return Promise.all(
        entries.map(async ({ clubId, libraryKey, file }) => ({
          clubId,
          key: JSON.parse(libraryKey),
          name: file.name,
          mime: file.type,
          isFile: file instanceof File,
          sha256: Array.from(
            new Uint8Array(await crypto.subtle.digest("SHA-256", await file.arrayBuffer())),
            (byte) => byte.toString(16).padStart(2, "0"),
          ).join(""),
        })),
      );
    } finally {
      db.close();
    }
  });
  const expected = [
    ["ipad", playlists[1]],
    ["local", playlists[0]],
  ].flatMap(([deck, tracks]) =>
    tracks.map(({ file, sha256 }) => ({
      clubId,
      key: [clubId, userId, deck],
      name: file.name,
      mime: file.mimeType,
      isFile: true,
      sha256,
    })),
  );
  assert.deepEqual(rows, expected);
  return rows;
}

async function timeline(range, label) {
  await visible(range);
  const result = await range.evaluate((input) => {
    const bar = input.closest(".music-seek-bar");
    const controls = bar.nextElementSibling;
    const frame = bar.parentElement.querySelector("iframe");
    const embed = frame?.closest(".youtube-player-frame");
    const frameBox = frame?.getBoundingClientRect();
    const visibleFrameBottom =
      frameBox && embed && getComputedStyle(embed).overflowY !== "visible"
        ? Math.min(frameBox.bottom, embed.getBoundingClientRect().bottom)
        : frameBox?.bottom;
    const bounds = input.getBoundingClientRect();
    const blockers = [0.25, 0.5, 0.65].flatMap((fraction) => {
      const hit = document.elementFromPoint(
        bounds.x + bounds.width * fraction,
        bounds.y + bounds.height / 2,
      );
      return hit === input ? [] : [hit?.outerHTML.split(">")[0] ?? "outside viewport"];
    });
    return {
      bar: bar.getBoundingClientRect().toJSON(),
      controls: controls?.matches(".live-music-controls")
        ? controls.getBoundingClientRect().toJSON()
        : null,
      frame: frameBox?.toJSON() ?? null,
      visibleFrameBottom: visibleFrameBottom ?? null,
      timeText: bar.querySelector(".music-seek-bar-time").textContent,
      width: innerWidth,
      height: innerHeight,
      blockers,
      pageOwned: input.ownerDocument === document && input.closest("iframe") === null,
    };
  });
  const { bar, controls, visibleFrameBottom, width, height, timeText, blockers, pageOwned } =
    result;
  assert.ok(
    pageOwned &&
      blockers.length === 0 &&
      controls &&
      near(bar.bottom, controls.top) &&
      bar.height > 0 &&
      bar.width > 0 &&
      bar.left >= -1 &&
      bar.right <= width + 1 &&
      bar.top >= -1 &&
      controls.bottom <= height + 1 &&
      /\d:\d\d \/ \d:\d\d/.test(timeText) &&
      (visibleFrameBottom === null || visibleFrameBottom <= bar.top + 1),
    `${label}: timeline not visible and reachable directly above its own fades: ${JSON.stringify(result)}`,
  );
  console.log(`Timeline PASS (${label}): ${JSON.stringify(result)}`);
}

const youtube = (page) =>
  page.evaluate(() => {
    const player = window.__uiYouTubePlayer;
    return {
      state: player?.getPlayerState(),
      position: player?.getCurrentTime(),
      index: player?.getPlaylistIndex(),
      videos: player?.getPlaylist(),
      commands: player?.commands,
    };
  });

async function seekYouTube(page, range, fraction, state) {
  const before = await youtube(page);
  assert.equal(before.state, state);
  const position = await seekByPointer(range, fraction);
  const after = await youtube(page);
  assert.deepEqual(after.commands.slice(0, -1), before.commands);
  const [command, target, allowSeekAhead] = after.commands.at(-1);
  assert.ok(command === "seek" && Math.abs(target - position) < 0.3 && allowSeekAhead === true);
  assert.equal(after.state, state);
  assert.equal(after.index, before.index);
  assert.deepEqual(after.videos, before.videos);
  assert.ok(Math.abs(after.position - position) < 0.3, JSON.stringify(after));
  return after;
}

const gameProjection = (page) =>
  page.evaluate(() => {
    const {
      gameId,
      current: { state: gameState },
    } = JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5"));
    return { gameId, gameState };
  });

export async function verifyFilePlayers({
  page,
  stage,
  clubId,
  userId,
  setMockMusicConnection,
  assertAccessibleControls,
  settleSidePanel,
}) {
  const dock = page.getByRole("region", { name: "Table music dock", exact: true });
  const decks = { local: fileDeck(page, "local"), ipad: fileDeck(page, "ipad") };
  const playlists = [
    [tone("Deck one A.wav", 20, 220), tone("Deck one B.wav", 22, 330)],
    [tone("Deck two A.wav", 24, 440), tone("Deck two B.wav", 26, 550)],
  ];
  const playerHandle = dock.getByRole("button", { name: "Music player panel handle", exact: true });
  const playerRange = dock.getByRole("slider", { name: "Track position", exact: true });
  const youtubeFrame = dock.locator('iframe[title="Synthetic YouTube player"]');
  const playerFadeIn = dock.getByRole("button", { name: "Music fade in", exact: true });
  const picker = dock.getByRole("combobox", { name: "YouTube Music playlist", exact: true });
  const connect = dock.getByRole("link", { name: "Connect YouTube Music account", exact: true });
  const queueTitles = dock.locator(".youtube-session-queue .queue-item-title");
  const assertMounted = async (source, { connected = false } = {}) => {
    await settleSidePanel();
    await assertLiveMusicSource(page, source);
    const file = source !== "youtube";
    // Count the DOM nodes, not only visible roles: inactive players must be unmounted.
    await expect(dock.locator(".local-music-player")).toHaveCount(file ? 1 : 0);
    await expect(dock.locator("audio")).toHaveCount(file ? 1 : 0);
    if (file) await visible(decks[source].region);
    if (file || !connected) {
      await expect(playerHandle).toHaveCount(0);
      await expect(dock.locator(".youtube-player-video, iframe")).toHaveCount(0);
    } else {
      await visible(playerHandle);
      await expect(connect).toHaveCount(0);
    }
  };
  const game = await gameProjection(page);
  const musicWrites = [];
  page.on("request", (request) => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith("/api/music/") && request.method() !== "GET")
      musicWrites.push(`${request.method()} ${path}`);
  });

  stage("file-players-fresh-default-and-add");
  for (const [i, source] of ["local", "ipad"].entries()) {
    if (source === "ipad") await selectMusicSource(page, source);
    await assertMounted(source);
    const deck = decks[source];
    await expect(deck.range).toBeDisabled();
    await expect(deck.toggle).toHaveAttribute("aria-expanded", "false");
    await deck.toggle.click();
    await playlist(deck, []);
    await pickFiles(page, deck, playlists[i]);
    await prepared(deck, playlists[i][0]);
    await deck.toggle.click();
  }
  assert.deepEqual(await gameProjection(page), game);
  const persisted = await storedFiles(page, clubId, userId, playlists);
  await assertAccessibleControls("Selected file player");

  stage("file-players-disconnected-youtube");
  await selectYouTubePlayer(page);
  await visible(connect);
  await assertMounted("youtube");
  await expect(connect).toHaveAttribute("href", "/api/music/oauth/start");
  await connect.click({ trial: true }); // Check reachability without starting external OAuth.
  setMockMusicConnection("unavailable");
  await page.reload({ waitUntil: "domcontentloaded" });
  const unavailable = dock.getByRole("button", {
    name: "Connect YouTube Music account unavailable",
    exact: true,
  });
  await visible(unavailable);
  await expect(unavailable).toBeDisabled();
  await assertMounted("youtube");
  await selectMusicSource(page, "ipad");
  await expect(unavailable).toHaveCount(0);

  stage("file-players-reload-and-native-fades");
  await page.reload({ waitUntil: "domcontentloaded" });
  const pausedSeeks = [];
  const fades = [];
  let outgoingAudio;
  for (const [source, tracks] of [
    ["ipad", playlists[1]],
    ["local", playlists[0]],
  ]) {
    stage(`file-players-native-${source}`);
    if (outgoingAudio) {
      await selectMusicSource(page, source);
      await expect
        .poll(() => outgoingAudio.evaluate((audio) => !audio.isConnected && audio.paused))
        .toBe(true);
    }
    await assertMounted(source);
    const deck = decks[source];
    await prepared(deck);
    await timeline(deck.range, `${deck.name} compact`);
    const timer = page.locator(".live-side-panel .timer-panel");
    const home = await timer.boundingBox();
    await deck.toggle.click();
    await playlist(deck, tracks);
    await settleSidePanel();
    await timeline(deck.range, `${deck.name} expanded`);
    const rail = await page.locator(".live-side-panel").boundingBox();
    const player = await dock.boundingBox();
    assert.ok(
      player.y >= home.y + home.height && near(player.y + player.height, rail.y + rail.height),
      `${deck.name} must stay below the clock and meet the bottom of the sidebar`,
    );
    assert.deepEqual(await timer.boundingBox(), home);
    await deck.add.click({ trial: true });
    await assertLiveMusicSource(page, source);
    await deck.region
      .getByRole("button", { name: `Select ${tracks[1].file.name}`, exact: true })
      .click();
    await prepared(deck, tracks[1]);
    await deck.toggle.click();
    pausedSeeks.push(await seekPaused(deck, 0.25));
    await playPrepared(deck);
    fades.push(await fadeAndPause(deck));

    stage(`file-players-edit-during-playback-${source}`);
    const before = await playPrepared(deck);
    outgoingAudio = await deck.audio.elementHandle();
    const expectUninterrupted = async () => {
      const after = await media(deck);
      assert.ok(await outgoingAudio.evaluate((audio) => audio.isConnected));
      assert.ok(!after.paused && after.src === before.src && after.time >= before.time);
    };
    await selectMusicSource(page, source);
    await expectUninterrupted();
    await dock.getByRole("button", { name: "Hide music", exact: true }).click();
    await expect(dock.getByRole("button")).toHaveCount(1);
    await expect(deck.range).toBeHidden();
    await expectUninterrupted();
    await dock.getByRole("button", { name: "Show music player", exact: true }).click();
    await visible(deck.range);
    await expectUninterrupted();
    await deck.toggle.click();
    const extra = tone("Late addition.wav", 2, 660);
    await pickFiles(page, deck, [extra], [...tracks, extra]);
    await expectUninterrupted();
    await (await openFileChooser(page, deck)).setFiles([]);
    await playlist(deck, [...tracks, extra]);
    await expectUninterrupted();
    await deck.region
      .getByRole("button", { name: `Remove ${extra.file.name}`, exact: true })
      .click();
    await playlist(deck, tracks);
    await expectUninterrupted();
    await expect.poll(async () => (await media(deck)).time).toBeGreaterThan(before.time);
  }
  assert.deepEqual(await storedFiles(page, clubId, userId, playlists), persisted);
  assert.deepEqual(await gameProjection(page), game);
  console.log(
    `Native file playback, fade and IndexedDB PASS: ${JSON.stringify({ persisted, pausedSeeks, fades })}`,
  );

  stage("file-players-connected-explicit-source");
  await selectMusicSource(page, "ipad");
  await expect
    .poll(() => outgoingAudio.evaluate((audio) => !audio.isConnected && audio.paused))
    .toBe(true);
  await prepared(decks.ipad);
  setMockMusicConnection("connected");
  await page.reload({ waitUntil: "domcontentloaded" });
  await assertMounted("ipad");
  await prepared(decks.ipad);
  await selectYouTubePlayer(page);
  await assertMounted("youtube", { connected: true });
  await expect(playerHandle).toHaveAttribute("aria-expanded", "false");
  await expect(picker).toHaveCount(0);

  stage("file-players-synthetic-youtube-timeline");
  await playerHandle.click();
  await picker.selectOption("test-playlist");
  // Selecting the provider playlist (unlike switching sources) updates its
  // existing game snapshot field. Check both sides of that permitted change.
  const gameWithPlaylist = {
    ...game,
    gameState: { ...game.gameState, playlistId: "test-playlist" },
  };
  await expect.poll(() => gameProjection(page)).toEqual(gameWithPlaylist);
  await expect.poll(async () => (await youtube(page)).state).toBe(5);
  assert.ok((await youtube(page)).commands.every((command) => command === "cue"));
  await expect(playerRange).toBeDisabled(); // CUED seek is unsafe in the real API.
  const frame = await youtubeFrame.elementHandle();
  await playerFadeIn.click();
  await expect.poll(async () => (await youtube(page)).state).toBe(1);
  await expect(playerRange).toBeEnabled();
  await settleSidePanel();
  await assertLiveMusicSource(page, "youtube");
  await timeline(playerRange, "connected expanded / synthetic YouTube");
  // Selection is a fixture step, not proof of the separate expanded queue layout.
  const pickerHit = await picker.evaluate((select) => {
    const { x, y, width, height } = select.getBoundingClientRect();
    const hit = document.elementFromPoint(x + width / 2, y + height / 2);
    return { x, y, width, height, hit: hit === select, hitTag: hit?.tagName };
  });
  assert.ok(
    pickerHit.hit,
    `Expanded YouTube queue picker is occluded: ${JSON.stringify(pickerHit)}`,
  );
  await picker.click({ trial: true });
  await assertAccessibleControls("Connected expanded music");
  const beforeCollapse = await youtube(page);
  await playerHandle.click();
  await expect(playerHandle).toHaveAttribute("aria-expanded", "false");
  await settleSidePanel();
  await assertLiveMusicSource(page, "youtube");
  await timeline(playerRange, "connected compact / synthetic YouTube");
  await selectYouTubePlayer(page); // Clicking the selected source itself must be a no-op.
  const afterCollapse = await youtube(page);
  assert.deepEqual(afterCollapse.commands, beforeCollapse.commands);
  assert.equal(afterCollapse.state, 1);
  assert.ok(afterCollapse.position >= beforeCollapse.position);
  const playingSeek = await seekYouTube(page, playerRange, 0.4, 1);

  await dock.getByRole("button", { name: "Hide music", exact: true }).click();
  await expect(dock.getByRole("button")).toHaveCount(1);
  await expect(playerRange).toBeHidden();
  await expect.poll(async () => (await youtube(page)).state).toBe(2);
  await dock.getByRole("button", { name: "Show music player", exact: true }).click();
  await settleSidePanel();
  assert.equal((await youtube(page)).state, 2, "Reopening YouTube must not autoplay");
  await playerFadeIn.click();
  await expect.poll(async () => (await youtube(page)).state).toBe(1);

  await dock.getByRole("button", { name: "Quick music fade out", exact: true }).click();
  await expect.poll(async () => (await youtube(page)).state).toBe(2);
  await playerHandle.click();
  await expect(playerHandle).toHaveAttribute("aria-expanded", "true");
  await settleSidePanel();
  const pausedSeek = await seekYouTube(page, playerRange, 0.65, 2);
  assert.ok(
    await frame.evaluate(
      (iframe) => iframe.isConnected && iframe === window.__uiYouTubePlayer.getIframe(),
    ),
  );
  await playerHandle.click();
  assert.deepEqual(await youtube(page), pausedSeek);
  console.log(`Synthetic YouTube seeks PASS: ${JSON.stringify({ playingSeek, pausedSeek })}`);

  stage("file-players-preserve-queue-on-switch-and-reload");
  await playerHandle.click();
  const originalTitles = await queueTitles.allTextContents();
  assert.equal(originalTitles.length, 5);
  await dock.getByRole("button", { name: "Play UI verification finale next", exact: true }).click();
  const [first, second, finale, ...rest] = originalTitles;
  const savedTitles = [first, finale, second, ...rest];
  await expect(queueTitles).toHaveText(savedTitles);
  await playerFadeIn.click();
  await expect.poll(async () => (await youtube(page)).state).toBe(1);
  await selectMusicSource(page, "local"); // Setup remains reachable with the live queue expanded.
  await assertMounted("local");
  await prepared(decks.local);
  assert.ok(!(await frame.evaluate((iframe) => iframe.isConnected)));
  await expect.poll(async () => (await youtube(page)).commands).toContain("destroy");
  await decks.local.toggle.click();
  await playlist(decks.local, playlists[0]);

  await page.reload({ waitUntil: "domcontentloaded" });
  await assertMounted("local"); // Explicit local wins over the saved YouTube playlist.
  await prepared(decks.local);
  await selectYouTubePlayer(page);
  const verifyRememberedQueue = async () => {
    await assertMounted("youtube", { connected: true });
    await expect(playerHandle).toHaveAttribute("aria-expanded", "false");
    await expect.poll(async () => (await youtube(page)).state).toBe(5);
    assert.ok((await youtube(page)).commands.every((command) => command === "cue"));
    await playerHandle.click();
    await expect(picker).toHaveValue("test-playlist");
    await expect(queueTitles).toHaveText(savedTitles);
    await playerHandle.click();
  };
  await verifyRememberedQueue();

  stage("file-players-legacy-youtube-default");
  // Reopen the same stored playlist/queue in the older representation, before a source was saved.
  await page.evaluate((club) => {
    const key = `mafia-dashboard.music-preferences.v1.${club}`;
    const { version, lastPlaylistId, queueOrder, initialStageEntryKeys, endgameEntryKeys } =
      JSON.parse(localStorage.getItem(key));
    localStorage.setItem(
      key,
      JSON.stringify({
        version,
        lastPlaylistId,
        queueOrder,
        initialStageEntryKeys,
        endgameEntryKeys,
      }),
    );
  }, clubId);
  await page.reload({ waitUntil: "domcontentloaded" });
  await verifyRememberedQueue();
  assert.deepEqual(await storedFiles(page, clubId, userId, playlists), persisted);
  assert.deepEqual(await gameProjection(page), gameWithPlaylist);
  assert.deepEqual(
    musicWrites,
    [],
    "Music controls must not mutate the provider or upload file data",
  );
  console.log("Exclusive source switching and preserved file/YouTube playlists: PASS (mock API)");
}
