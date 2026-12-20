/* global URL, document, navigator, getComputedStyle, HTMLElement, HTMLCanvasElement, HTMLButtonElement, innerHeight, innerWidth, structuredClone, localStorage, crypto, TextEncoder, ErrorEvent, Event, performance, requestAnimationFrame, matchMedia */
import { chromium, expect, webkit } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import assert from "node:assert/strict";
import { enterManageSection, enterDeveloperSection } from "./workspace-menu-paths.mjs";
import { assertExactOrigin } from "./session-verifier-contracts.mjs";
import {
  assertLiveMusicSource,
  assertSetupMusicSources,
  installNativeFadeProbe,
  selectYouTubePlayer,
  verifyFilePlayers,
} from "./verify-file-players-ui.mjs";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { tsImport } from "tsx/esm/api";
import {
  assertCardSizes,
  assertCanonicalProjection,
  assertRailMaterial,
  assertSidebarFrame,
  assertPlayerLighting,
} from "./ui-presentation-contracts.mjs";

const { resolveBestMoveUiMode, runBestMoveScenarios } = await tsImport(
  "./verify-best-move-ui.mjs",
  import.meta.url,
);
const verificationMode = resolveBestMoveUiMode(process.env);
const filePlayersOnly = verificationMode === "file-players";
let terminalStage = "initialization";
const stage = (name) => {
  terminalStage = name;
  console.log(`UI_STAGE ${JSON.stringify({ mode: verificationMode, stage: name })}`);
  writeFileSync(
    (
      process.env.UI_FAILURE_SCREENSHOT ?? `.AI/mafia-dashboard-${verificationMode}-failure.png`
    ).replace(/\.png$/i, "-receipt.json"),
    JSON.stringify(
      {
        mode: verificationMode,
        stage: name,
        browser: process.env.UI_BROWSER ?? "chromium",
        viewport: [process.env.UI_VIEWPORT_WIDTH, process.env.UI_VIEWPORT_HEIGHT],
      },
      null,
      2,
    ),
  );
};

const baseUrl = process.env.APP_URL ?? "http://127.0.0.1:8080";
const expectedOrigin = new URL(baseUrl).origin;
if (filePlayersOnly) {
  const target = new URL(baseUrl);
  assert.ok(
    ["127.0.0.1", "[::1]"].includes(target.hostname) &&
      ["http:", "https:"].includes(target.protocol) &&
      !target.username &&
      !target.password,
    "File-player verification requires a loopback application URL",
  );
}
let browserAppUrl = baseUrl;
let storageMutationUrl;
const fulfillMock = async (route, response) => {
  assertExactOrigin(route.request().url(), expectedOrigin);
  await route.fulfill(response);
};
const unlockDeveloperMenu = async (page) => {
  const menuButton = page.getByRole("button", { name: "Open developer menu" });
  if (!(await menuButton.isVisible())) {
    await page.keyboard.press("Control+Alt+d");
    await page.keyboard.press("Meta+Alt+d");
    if (await menuButton.isVisible()) throw new Error("Retired developer shortcut unlocked Dev");
    const privacy = page.getByRole("button", { name: /^(Hide|Show) private info$/ });
    assert.equal(await page.getByText("Development only", { exact: true }).count(), 0);
    for (let tap = 0; tap < 4; tap += 1) await privacy.click();
    assert.equal(await menuButton.count(), 0, "Four privacy taps do not unlock Dev");
    await privacy.click();
  }
  await menuButton.waitFor();
};
const assertReadOnlyToolbar = async (page) => {
  const toolbar = page.getByLabel("Application tools");
  assert.equal(
    await toolbar.locator("button").count(),
    2,
    "Preview keeps only Save and Rules, not gameplay controls",
  );
  assert.equal(await toolbar.locator(".save-indicator").count(), 1);
  assert.equal(await toolbar.getByRole("button", { name: "Rules", exact: true }).count(), 1);
  return toolbar;
};
// Use existing card gesture routes, not removed authored key handlers.
const swipeCard = async (card, direction) => {
  await card.scrollIntoViewIfNeeded();
  const box = await card.boundingBox();
  if (box === null) throw new Error("Gesture card is not painted");
  const x = box.x + box.width / 2;
  const y = direction === "down" ? box.y + 8 : box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(
    direction === "horizontal" ? x + 72 : direction === "left" ? x - 72 : x,
    direction === "down" ? y + 72 : y,
    { steps: 8 },
  );
  await page.mouse.up();
};
const assertRetiredHorizontalGesture = async (card, label) => {
  const canonical = () =>
    page.evaluate(() => {
      const state = JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current
        .state;
      return JSON.stringify({ game: state.game, head: state.headEventId, events: state.events });
    });
  const before = await canonical();
  for (const direction of ["left", "horizontal"]) {
    await swipeCard(card, direction);
    if (await page.locator(".table-swipe-menu, .table-swipe-backdrop").count())
      throw new Error(`${label}: retired horizontal menu mounted`);
    if ((await canonical()) !== before)
      throw new Error(`${label}: horizontal drag changed canonical gameplay`);
  }
};
const assertSupportedTableLighting = async (page, label) => {
  const read = () =>
    page.locator(".app-shell").evaluate((shell) => {
      const table = document.querySelector(".round-table");
      if (!(table instanceof HTMLElement)) throw new Error("Missing round table");
      const canvas = table.querySelector(".vgpu-table-lighting");
      return {
        requested: shell.getAttribute("data-lighting-renderer-requested"),
        effective: shell.getAttribute("data-lighting-renderer"),
        status: shell.getAttribute("data-vgpu-status"),
        gpuReady: canvas?.getAttribute("data-vgpu-ready"),
        gpuVisibility: canvas === null ? null : getComputedStyle(canvas).visibility,
        cssBackground: getComputedStyle(table, "::before").backgroundImage,
      };
    });
  let evidence = await read();
  if (evidence.effective === "vgpu") {
    await page.locator('.vgpu-table-lighting[data-vgpu-ready="true"]').waitFor();
    evidence = await read();
  }
  const gpuLighting =
    evidence.effective === "vgpu" &&
    evidence.gpuReady === "true" &&
    evidence.gpuVisibility === "visible";
  const cssLighting =
    evidence.effective === "legacy" && evidence.cssBackground.includes("gradient");
  if (!gpuLighting && !cssLighting) {
    throw new Error(`${label} has no supported lighting outcome: ${JSON.stringify(evidence)}`);
  }
  return evidence;
};
const assertSupportedPlayerLighting = async (card, label) => {
  const read = () =>
    card.evaluate((element) => {
      const shell = element.closest(".app-shell");
      if (!(shell instanceof HTMLElement)) throw new Error("Missing application shell");
      const canvas = element.querySelector(".vgpu-player-lighting");
      const layer = element.querySelector(".active-player-lighting");
      const style = getComputedStyle(layer ?? element);
      const pulse =
        layer === null ? getComputedStyle(element) : getComputedStyle(layer, "::before");
      return {
        effective: shell.getAttribute("data-lighting-renderer"),
        quality: shell.dataset.quality,
        pulse:
          shell.dataset.playerPulse === "enabled" && Number(shell.dataset.playerPulseStrength) > 0,
        active:
          layer === null
            ? element.matches(
                ".is-voting-highlight, .is-goodbye-highlight, .is-sheriff-highlight, .is-mafia-shooter, .is-night-check-highlight",
              )
            : layer.getAttribute("data-active") === "true",
        opacity: parseFloat(style.opacity),
        ready: canvas?.getAttribute("data-vgpu-ready"),
        visibility: canvas === null ? style.visibility : getComputedStyle(canvas).visibility,
        canvasOpacity: canvas === null ? 0 : parseFloat(getComputedStyle(canvas).opacity),
        animation: pulse.animationName,
        shadow: pulse.boxShadow,
        content: layer === null ? "self" : pulse.content,
        reducedMotion: matchMedia("(prefers-reduced-motion: reduce)").matches,
      };
    });
  await settleSidePanel();
  let evidence = await read();
  if (evidence.effective === "vgpu") {
    await card.locator('.vgpu-player-lighting[data-vgpu-ready="true"]').waitFor();
    await card.evaluate(async (element) => {
      element.getBoundingClientRect();
      await Promise.all(
        element
          .getAnimations({ subtree: true })
          .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
          .map((animation) => animation.finished.catch(() => undefined)),
      );
    });
    evidence = await read();
  }
  assertPlayerLighting(evidence);
  console.log(`Player lighting PASS (${label}): ${JSON.stringify(evidence)}`);
  return evidence;
};
const assertVoteCountTypography = async (page) => {
  const evidence = await page.locator(".nomination-panel").evaluate((panel) => {
    const root = document.documentElement;
    const originalSize = root.style.fontSize;
    const originalZoom = root.style.zoom;
    const total = panel.querySelector(".nomination-total");
    const copy = panel.querySelector(".nomination-copy span");
    const candidate = panel.querySelector(".nomination-copy strong");
    if (
      !(total instanceof HTMLElement) ||
      !(copy instanceof HTMLElement) ||
      !(candidate instanceof HTMLElement)
    ) {
      throw new Error("Voting count typography requires a visible ballot");
    }
    const read = () => ({
      root: parseFloat(getComputedStyle(root).fontSize),
      total: parseFloat(getComputedStyle(total).fontSize),

      copy: parseFloat(getComputedStyle(copy).fontSize),
      candidate: parseFloat(getComputedStyle(candidate).fontSize),
      zoom: getComputedStyle(root).zoom,
      totalBox: total.getBoundingClientRect().width,
      countFits:
        total.getBoundingClientRect().right <= total.closest("li").getBoundingClientRect().right &&
        candidate.getBoundingClientRect().right <= total.getBoundingClientRect().left,
    });
    try {
      const normal = read();
      root.style.fontSize = "20px";
      const scaled = read();
      root.style.zoom = "1.25";
      const zoomed = read();
      const originalTotal = total.textContent;
      total.textContent = "10";
      const multiDigit = read();
      total.textContent = originalTotal;
      return { normal, scaled, zoomed, multiDigit };
    } finally {
      root.style.fontSize = originalSize;
      root.style.zoom = originalZoom;
    }
  });
  const near = (left, right) => Math.abs(left - right) < 0.05;
  for (const sample of Object.values(evidence)) {
    if (
      !near(sample.total, sample.root * 1.44) ||
      !near(sample.candidate, sample.root * 0.875) ||
      !near(sample.copy, sample.root * 0.8125) ||
      !sample.countFits
    ) {
      throw new Error(`Panel vote count sizing differs from 1.44rem: ${JSON.stringify(evidence)}`);
    }
  }
  if (evidence.zoomed.totalBox <= evidence.scaled.totalBox) {
    throw new Error(
      `Unrelated candidate text or zoom behavior changed: ${JSON.stringify(evidence)}`,
    );
  }
  console.log(`Voting count typography: ${JSON.stringify(evidence)}`);
};
const assertRolePresentation = async (page, { masked, roleLighting, phase }) => {
  const evidence = await page.locator(".game-shell").evaluate((shell) => {
    const cards = [...shell.querySelectorAll(".player-seat")];
    const roleCards = cards.filter((card) =>
      card.matches(".is-mafia-shooter, .is-sheriff-highlight, .is-night-check-highlight"),
    );
    return {
      phase: shell.className,
      roles: shell.querySelectorAll('.player-role-icon[role="img"]').length,
      roleFacesValid:
        cards.length === 10 &&
        cards.every((card) => {
          const roles = [...card.querySelectorAll('.player-role-icon[role="img"]')].map((icon) =>
            icon.getAttribute("aria-label"),
          );
          return (
            roles.length >= 1 &&
            roles.length <= (card.hasAttribute("data-player-exit") ? 2 : 1) &&
            roles.every((role) => Boolean(role?.trim())) &&
            new Set(roles).size === 1
          );
        }),
      counts: shell.querySelector(".team-counts")?.getAttribute("aria-label"),
      roleCards: roleCards.length,
      shootingLights: shell.querySelectorAll(".mafia-night-light").length,
      flames: shell.querySelectorAll(".mafia-night-light .mafia-flame-loop").length,
      wantsFlames: shell.closest(".app-shell")?.getAttribute("data-flames") === "on",
      litShooters: roleCards.filter((card) => {
        const light = card.querySelector(":scope > .mafia-night-light");
        if (!light || !card.matches(".status-active.is-mafia-shooter")) return false;
        const glow = getComputedStyle(light, "::before");
        return (
          glow.visibility === "visible" && glow.boxShadow !== "none" && parseFloat(glow.opacity) > 0
        );
      }).length,
      visibleRoleCanvases: roleCards.filter((card) => {
        const canvas = card.querySelector('.vgpu-player-lighting[data-vgpu-ready="true"]');
        return canvas !== null && getComputedStyle(canvas).visibility === "visible";
      }).length,
      roleCss: roleCards.some((card) => {
        const style = getComputedStyle(card);
        return style.animationName !== "none" || style.boxShadow !== "none";
      }),
      speaker: cards.some((card) => card.classList.contains("is-current")),
      renderer: shell.closest(".app-shell")?.getAttribute("data-lighting-renderer"),
    };
  });
  const lightsVisible =
    phase === "night-mafia"
      ? evidence.litShooters === evidence.roleCards &&
        evidence.shootingLights === evidence.roleCards &&
        evidence.visibleRoleCanvases === 0 &&
        evidence.flames === (evidence.wantsFlames ? evidence.roleCards : 0)
      : evidence.renderer === "vgpu"
        ? evidence.visibleRoleCanvases > 0
        : evidence.roleCss;
  if (
    !evidence.phase.includes(`phase-${phase}`) ||
    (masked ? evidence.roles !== 0 : !evidence.roleFacesValid) ||
    (evidence.counts?.includes("hidden") ?? false) !== masked ||
    (masked && evidence.roleCards !== 0) ||
    (phase !== "night-mafia" && evidence.shootingLights !== 0) ||
    (roleLighting && (evidence.roleCards === 0 || !lightsVisible))
  ) {
    throw new Error(
      `Role presentation leaked or was suppressed in ${phase}: ${JSON.stringify(evidence)}`,
    );
  }
  console.log(`Role presentation ${phase}: ${JSON.stringify(evidence)}`);
};
const evidencePath = (name) =>
  process.env.UI_SCREENSHOT
    ? process.env.UI_SCREENSHOT.replace(/\.png$/i, `-${name}.png`)
    : `.AI/mafia-dashboard-${name}.png`;
const screenshotPath = process.env.UI_SCREENSHOT ?? evidencePath("setup");
const settleSidePanel = () =>
  page.locator(".live-side-panel").evaluate(async (panel) => {
    panel.getBoundingClientRect();
    await Promise.all(
      [
        ...panel.querySelectorAll(
          ".music-dock, .music-dock-content, .panel-reveal, .panel-reveal-content, .youtube-player-video",
        ),
      ]
        .flatMap((node) => node.getAnimations())
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => undefined)),
    );
  });
const verifyFadeFooter = async (state, expectedInset) => {
  await settleSidePanel();
  const evidence = await page.locator(".live-side-panel").evaluate((panel) => {
    const dock = panel.querySelector(".youtube-dock");
    const controls = dock.querySelector(".live-music-controls");
    const bottomBorder = (element) => parseFloat(getComputedStyle(element).borderBottomWidth);
    const probe = document.createElement("div");
    probe.style.paddingBottom = "env(safe-area-inset-bottom)";
    document.body.append(probe);
    const safeArea = parseFloat(getComputedStyle(probe).paddingBottom);
    probe.remove();
    const panelBounds = panel.getBoundingClientRect();
    const dockBounds = dock.getBoundingClientRect();
    const controlsBounds = controls.getBoundingClientRect();
    const innerBottom = panelBounds.bottom - bottomBorder(panel);
    const normalPadding = innerWidth >= 1160 && innerHeight >= 720 ? 8 : 6;
    const expectedPadding = Math.max(normalPadding, safeArea - (innerHeight - innerBottom));
    return {
      panel: panelBounds.toJSON(),
      dock: dockBounds.toJSON(),
      controls: controlsBounds.toJSON(),
      panelPadding: getComputedStyle(panel).paddingBottom,
      controlPadding: getComputedStyle(controls).paddingBottom,
      normalPadding,
      expectedPadding,
      safeArea,
      viewport: { width: innerWidth, height: innerHeight },
      gaps: [
        innerBottom - dockBounds.bottom,
        dockBounds.bottom - bottomBorder(dock) - controlsBounds.bottom,
        ...[...controls.querySelectorAll("button")].map(
          (button) => innerBottom - expectedPadding - button.getBoundingClientRect().bottom,
        ),
      ],
      buttons: [...controls.querySelectorAll("button")].map((button) =>
        button.getBoundingClientRect().toJSON(),
      ),
      dockRows: getComputedStyle(dock).gridTemplateRows,
    };
  });
  await page.screenshot({ path: screenshotPath.replace(/\.png$/i, `-fade-${state}.png`) });
  if (
    evidence.gaps.some((gap) => Math.abs(gap) > 1) ||
    Math.abs(parseFloat(evidence.controlPadding) - evidence.expectedPadding) > 1 ||
    (expectedInset !== undefined && evidence.safeArea !== expectedInset) ||
    evidence.buttons.length !== 3 ||
    evidence.buttons.some(
      (button) =>
        button.width < 48 ||
        button.height < 48 ||
        evidence.viewport.height - button.bottom < evidence.safeArea,
    )
  ) {
    throw new Error(
      `Fade footer must meet the card border without a strip (${state}): ${JSON.stringify(evidence)}`,
    );
  }
  console.log(`Fade footer ${state}: ${JSON.stringify(evidence)}`);
};
const verifyFadeSafeAreas = async (state) => {
  if (browserName !== "chromium") return;
  const cdp = await context.newCDPSession(page);
  const panel = page.locator(".live-side-panel");
  const originalBounds = await panel.boundingBox();
  for (const bottom of [20, 34, 0]) {
    await cdp.send("Emulation.setSafeAreaInsetsOverride", {
      insets: { top: 0, right: 0, bottom, left: 0 },
    });
    // Reload so existing padding is recomputed under the new native environment.
    await page.reload({ waitUntil: "networkidle" });
    await page.locator(".game-shell.phase-day").waitFor();
    const bounds = await panel.boundingBox();
    if (
      Object.keys(originalBounds).some((key) => Math.abs(bounds[key] - originalBounds[key]) > 1)
    ) {
      throw new Error(`Safe-area spacing changed the card dimensions: ${JSON.stringify(bounds)}`);
    }
    await verifyFadeFooter(`${state}-safe-area-${bottom}px`, bottom);
    if (bottom > 0) {
      await page.locator(".music-panel-handle").click();
      await page.locator(".youtube-session-queue").waitFor();
      await verifyFadeFooter(`${state}-safe-area-${bottom}px-expanded`, bottom);
      await page.locator(".music-panel-handle").click();
      await page.locator(".music-hide").click();
      await expect(panel.locator(".timer-panel")).toBeVisible();
      await page.locator(".music-panel-handle").click();
      await verifyFadeFooter(`${state}-safe-area-${bottom}px-restored`, bottom);
      const fullscreen = page.getByRole("button", { name: "Enter fullscreen", exact: true });
      if (await fullscreen.isVisible()) {
        await fullscreen.click();
        await page.getByRole("button", { name: "Exit fullscreen", exact: true }).waitFor();
        await verifyFadeFooter(`${state}-safe-area-${bottom}px-fullscreen`, bottom);
        await page.getByRole("button", { name: "Exit fullscreen", exact: true }).click();
      }
    }
  }
  await cdp.detach();
};
const verifySidebar = async (home, nominees) => {
  await settleSidePanel();
  const rail = page.locator(".live-side-panel");
  await expect(page.locator(".timer-panel")).toHaveCount(1);
  await expect(rail.locator(".timer-panel")).toBeVisible();
  await expect(page.locator(".nomination-panel")).toHaveCount(nominees ? 1 : 0);
  const frame = await rail.evaluate((panel) => ({
    rail: panel.getBoundingClientRect().toJSON(),
    timer: panel.querySelector(".timer-panel").getBoundingClientRect().toJSON(),
    dock: panel.querySelector(".music-dock").getBoundingClientRect().toJSON(),
    rows: [...panel.querySelectorAll(".nomination-panel li")].map(
      (row) => row.getBoundingClientRect().x,
    ),
  }));
  assertSidebarFrame(frame, home, nominees);
  await rail.locator(".timer-panel button:enabled").first().click({ trial: true });
};
const verifyFixedTimer = async () => {
  const rail = page.locator(".live-side-panel.has-live-utilities");
  const timer = rail.locator(".timer-display");
  const originalTimer = await timer.elementHandle();
  const music = rail.locator(".youtube-dock");
  const originalMusic = await music.elementHandle();
  const handle = music.locator(".music-panel-handle");
  await page.evaluate(() => document.fonts.ready);
  const home = await rail.locator(".timer-panel").boundingBox();
  await verifySidebar(home, 0);
  const observeMotion = async (locator) => {
    await locator.evaluate((panel) => {
      panel.__motionSamples = new Promise((resolve) => {
        const frames = [];
        const started = performance.now();
        const sample = () => {
          frames.push({
            height: panel.getBoundingClientRect().height,
            timer: document
              .querySelector(".live-side-panel .timer-panel")
              ?.getBoundingClientRect()
              .toJSON(),
            time: performance.now() - started,
          });
          if (performance.now() - started < 420) requestAnimationFrame(sample);
          else resolve(frames);
        };
        sample();
      });
    });
    return async (direction) => {
      const frames = await locator.evaluate((panel) => panel.__motionSamples);
      const first = frames[0].height;
      const last = frames.at(-1).height;
      const low = Math.min(first, last),
        high = Math.max(first, last);
      const reduced = await page.evaluate(
        () => matchMedia("(prefers-reduced-motion: reduce)").matches,
      );
      if (
        high - low < 10 ||
        (direction === "collapse" ? last >= first : last <= first) ||
        (!reduced && !frames.some(({ height }) => height > low + 2 && height < high - 2))
      ) {
        throw new Error(`Panel ${direction} did not animate its height: ${JSON.stringify(frames)}`);
      }
      console.log(`Panel ${direction} frames: ${JSON.stringify(frames)}`);
      for (const { timer } of frames) {
        for (const key of ["x", "y", "width", "height"])
          assert.ok(
            Math.abs(timer[key] - home[key]) < 1,
            `Timer ${key} shifted during ${direction}`,
          );
      }
    };
  };
  await expect(music).toHaveAttribute("data-music-size", "player");
  await verifyFadeFooter("player-default");
  for (const seconds of [60, 30, 20, 10]) {
    const preset = page.getByRole("button", { name: `Start ${seconds} second timer`, exact: true });
    await preset.click();
    const feedback = await preset.evaluate((button) => ({
      animations: button.querySelector(".liquid-card-glass__light").getAnimations().length,
      transform: getComputedStyle(button).transform,
      reduced:
        matchMedia("(prefers-reduced-motion: reduce)").matches ||
        matchMedia("(prefers-reduced-transparency: reduce)").matches,
    }));
    if ((!feedback.reduced && feedback.animations !== 1) || feedback.transform !== "none") {
      throw new Error(
        `Timer +${seconds} must sweep its light, not its contents: ${JSON.stringify(feedback)}`,
      );
    }
  }
  await page.getByRole("button", { name: "Start 60 second timer", exact: true }).click();
  await page.getByRole("button", { name: "Pause timer", exact: true }).click();
  const paused = await timer.locator("strong").innerText();
  await music.getByRole("button", { name: "Hide music", exact: true }).click();
  await expect(music).toHaveAttribute("data-music-size", "hidden");
  await expect(music.getByRole("button")).toHaveCount(1);
  await expect(handle).toHaveAccessibleName("Show music player");
  await expect(music.getByRole("slider")).toHaveCount(0);
  await verifySidebar(home, 0);
  await expect(timer.locator("strong")).toHaveText(paused);
  await handle.press("Enter");
  await expect(music).toHaveAttribute("data-music-size", "player");
  await verifySidebar(home, 0);
  await verifyFadeFooter("player-restored");
  const queueContent = music.locator(".youtube-queue-reveal > .panel-reveal-content");
  const queueReveal = await observeMotion(queueContent);
  await handle.press("Space");
  await queueReveal("reveal");
  await music.locator(".youtube-session-queue").waitFor();
  await expect(music).toHaveAttribute("data-music-size", "playlist");
  await verifySidebar(home, 0);
  await verifyFadeFooter("player-expanded");
  await expect(timer.locator("strong")).toHaveText(paused);
  await rail.getByRole("button", { name: "Resume timer", exact: true }).click();
  await expect
    .poll(async () => Number(await timer.locator("strong").innerText()))
    .toBeLessThan(Number(paused));
  const queueCollapse = await observeMotion(queueContent);
  await handle.click();
  await queueCollapse("collapse");
  await rail.getByRole("button", { name: "Pause timer", exact: true }).click();
  await verifySidebar(home, 0);
  assert.ok(await timer.evaluate((node, original) => node === original, originalTimer));
  assert.ok(await music.evaluate((node, original) => node === original, originalMusic));
  await verifyFadeFooter("player-collapsed");
};
const tableScreenshotPath = process.env.UI_TABLE_SCREENSHOT ?? evidencePath("table");
const sidePanelScreenshotPath = process.env.UI_SIDE_PANEL_SCREENSHOT ?? evidencePath("side-panel");
const queueTagsScreenshotPath = process.env.UI_QUEUE_TAGS_SCREENSHOT ?? evidencePath("queue-tags");
const glassScreenshotPath = process.env.UI_GLASS_SCREENSHOT ?? evidencePath("malagas-glass");
const playersScreenshotPath = process.env.UI_PLAYERS_SCREENSHOT ?? evidencePath("players");
const selectionScreenshotPath =
  process.env.UI_SELECTION_SCREENSHOT ?? evidencePath("player-selection");
const previewScreenshotPath =
  process.env.UI_HISTORY_PREVIEW_SCREENSHOT ?? evidencePath("log-preview-ipad");
const timelineScreenshotPath = process.env.UI_TIMELINE_SCREENSHOT ?? evidencePath("timeline-ipad");
const timelineRightScreenshotPath = timelineScreenshotPath.replace(/\.png$/i, "-right.png");
const carCrashScreenshotPath =
  process.env.UI_CAR_CRASH_SCREENSHOT ?? evidencePath("car-crash-zero-votes-ipad");
const testNicknames = Array.from({ length: 11 }, (_, index) =>
  process.env.UI_LAYOUT_ONLY === "1" && index === 1
    ? "Александра".repeat(8)
    : `UI Player ${index + 1}`,
);
const emptyStatistics = {
  hostedGames: 0,
  gamesPlayed: 0,
  wins: 0,
  losses: 0,
  redGames: 0,
  redWins: 0,
  blackGames: 0,
  blackWins: 0,
  sheriffGames: 0,
  citizenGames: 0,
  mafiaGames: 0,
  donGames: 0,
  totalFouls: 0,
  eliminations: 0,
  redCards: 0,
};
const testPlayers = testNicknames.map((nickname, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`,
  nickname,
  consent: false,
  firstName: null,
  lastName: null,
  email: null,
  consentAt: null,
  createdAt: "2026-08-18T00:00:00.000Z",
  updatedAt: "2026-08-18T00:00:00.000Z",
  lastPlayedAt: null,
  statistics: emptyStatistics,
}));
const testClub = {
  id: "00000000-0000-4000-8000-000000000101",
  name: "Mafia Malaga",
  city: "Málaga",
  headerLogo: null,
  cardLogo: null,
  language: "en",
  role: "manager",
  createdAt: "2026-08-21T00:00:00.000Z",
  updatedAt: "2026-08-21T00:00:00.000Z",
};
const testUserId = "00000000-0000-4000-8000-000000000001";
let mockMusicConnection = filePlayersOnly ? "disconnected" : "connected";
const browserName = process.env.UI_BROWSER ?? "chromium";
const viewportWidth = Number(process.env.UI_VIEWPORT_WIDTH ?? "");
const viewportHeight = Number(process.env.UI_VIEWPORT_HEIGHT ?? "");
const headerOnly = process.env.UI_HEADER_ONLY === "1";
const federationOnly = process.env.UI_FEDERATION_ONLY === "1";
const bestMoveOnly = process.env.UI_BEST_MOVE_ONLY === "1";
const rulesSketchbookOnly = process.env.UI_RULES_SKETCHBOOK_ONLY === "1";
const fancyFeaturesOnly = process.env.UI_FANCY_FEATURES_ONLY === "1";
const privacyOnly = process.env.UI_PRIVACY_ONLY === "1";
const layoutOnly = process.env.UI_LAYOUT_ONLY === "1";
const musicOnly = process.env.UI_MUSIC_ONLY === "1";
const hardeningOnly = process.env.UI_HARDENING_ONLY === "1";
const verifyVgpuSelection = process.env.UI_VERIFY_VGPU === "1";
const contextOptions = {
  ...(filePlayersOnly ? { serviceWorkers: "block" } : {}),
  // Default also ends in the integrated federation journey, which exercises native tap.
  hasTouch: true,
  isMobile: layoutOnly && browserName === "webkit",
  viewport:
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0 &&
    Number.isFinite(viewportHeight) &&
    viewportHeight > 0
      ? { width: viewportWidth, height: viewportHeight }
      : browserName === "webkit"
        ? { width: 1376, height: 1032 }
        : { width: 1366, height: 1024 },
};
let ownedProfile;
if (filePlayersOnly && browserName === "webkit") {
  // WebKit's private context cannot persist real selected Files in IndexedDB.
  const directory = resolve(".AI");
  mkdirSync(directory, { recursive: true });
  ownedProfile = mkdtempSync(`${directory}/.webkit-file-players-`);
}
const browser = ownedProfile
  ? null
  : browserName === "webkit"
    ? await webkit.launch({ headless: true })
    : await chromium.launch({ channel: "chrome", headless: true });
const removeOwnedProfile = () => {
  if (ownedProfile) rmSync(ownedProfile, { recursive: true, force: true });
};
if (ownedProfile) process.once("exit", removeOwnedProfile);
const context = ownedProfile
  ? await webkit
      .launchPersistentContext(ownedProfile, { ...contextOptions, headless: true, timeout: 10_000 })
      .catch((error) => {
        removeOwnedProfile();
        throw error;
      })
  : await browser.newContext(contextOptions);
const closeBrowser = async () => {
  try {
    if (browser) await browser.close();
    else await context.close();
  } finally {
    removeOwnedProfile();
  }
};
const page = context.pages()[0] ?? (await context.newPage());
stage("start");
// These journeys use synthetic account/playlist data, including after reload.
// Genuine provider and physical-device qualification are separate acceptance lanes.
await page.addInitScript(() => {
  class FakeYouTubePlayer {
    constructor(elementId, options) {
      const mount = document.getElementById(elementId);
      if (!mount) throw new Error(`Missing mocked YouTube mount: ${elementId}`);
      this.options = options;
      this.volume = 65;
      this.volumeChanges = [];
      this.played = false;
      this.state = -1;
      this.videoIds = [];
      this.position = 0;
      this.startedAt = 0;
      this.commands = [];
      this.iframe = document.createElement("iframe");
      this.iframe.id = elementId;
      this.iframe.className = mount.className;
      this.iframe.src = "about:blank";
      this.iframe.title = "Synthetic YouTube player";
      mount.replaceWith(this.iframe);
      window.__uiYouTubePlayer = this;
      setTimeout(() => options.events?.onReady?.({ target: this }), 0);
    }
    playVideo() {
      this.commands.push("play");
      this.position = this.getCurrentTime();
      this.startedAt = performance.now();
      this.played = true;
      this.state = 1;
      this.options.events?.onStateChange?.({ target: this, data: 1 });
    }
    pauseVideo() {
      this.commands.push("pause");
      this.position = this.getCurrentTime();
      this.state = 2;
      this.options.events?.onStateChange?.({ target: this, data: 2 });
    }
    cuePlaylist(videoIds, index = 0) {
      this.commands.push("cue");
      this.videoIds = [...videoIds];
      this.playlistIndex = index;
      this.position = 0;
      this.state = 5;
      this.options.events?.onStateChange?.({ target: this, data: 5 });
    }
    loadPlaylist(videoIds, index = 0) {
      this.commands.push("load");
      this.videoIds = [...videoIds];
      this.playlistIndex = index;
      this.position = 0;
      this.startedAt = performance.now();
      this.state = 1;
      this.options.events?.onStateChange?.({ target: this, data: 1 });
    }
    playVideoAt(index) {
      this.playlistIndex = index;
      this.position = 0;
      this.startedAt = performance.now();
      this.playVideo();
    }
    setVolume(volume) {
      this.volume = volume;
      this.volumeChanges.push(volume);
    }
    getVolume() {
      return this.volume;
    }
    getIframe() {
      return this.iframe;
    }
    getPlaylistIndex() {
      return this.playlistIndex ?? 0;
    }
    getPlaylist() {
      return this.videoIds;
    }
    getCurrentTime() {
      return Math.min(
        this.getDuration(),
        this.position + (this.state === 1 ? (performance.now() - this.startedAt) / 1_000 : 0),
      );
    }
    getDuration() {
      return this.videoIds[this.playlistIndex] === undefined ? 0 : 60;
    }
    getVideoUrl() {
      const videoId = this.videoIds[this.playlistIndex];
      return videoId === undefined ? "" : `https://www.youtube.com/watch?v=${videoId}`;
    }
    seekTo(seconds, allowSeekAhead) {
      this.commands.push(["seek", seconds, allowSeekAhead]);
      this.position = Math.max(0, Math.min(this.getDuration(), seconds));
      this.startedAt = performance.now();
      // Like the SDK, cue is not pause: seeking from CUED starts playback.
      if (this.state !== 1 && this.state !== 2) this.playVideo();
    }
    getPlayerState() {
      return this.state;
    }
    destroy() {
      this.commands.push("destroy");
      this.iframe.remove();
    }
  }
  window.YT = {
    Player: FakeYouTubePlayer,
    PlayerState: { PLAYING: 1, PAUSED: 2, ENDED: 0, BUFFERING: 3, CUED: 5 },
  };
});
const pageErrors = [];
const routeErrors = [];
const providerRequests = [];
const unexpectedExternalRequests = [];
if (filePlayersOnly) {
  await context.route(
    (url) => ["http:", "https:"].includes(url.protocol) && url.origin !== expectedOrigin,
    async (route) => {
      const url = new URL(route.request().url());
      // The focused loopback-only run uses fallback system fonts.
      if (
        url.hostname === "fonts.googleapis.com" &&
        route.request().resourceType() === "stylesheet"
      ) {
        await route.fulfill({ contentType: "text/css", body: "" });
        return;
      }
      unexpectedExternalRequests.push(`${url.origin}${url.pathname}`);
      await route.abort();
    },
  );
  await page.addInitScript(installNativeFadeProbe);
}
await page.route(
  (url) =>
    ["youtube.com", "youtube-nocookie.com", "ytimg.com", "googlevideo.com"].some(
      (host) => url.hostname === host || url.hostname.endsWith(`.${host}`),
    ),
  async (route) => {
    const url = new URL(route.request().url());
    providerRequests.push(`${url.origin}${url.pathname}`);
    await route.abort();
  },
);
page.on("response", (response) => {
  if (response.status() >= 400)
    console.warn(
      `browser HTTP ${response.status()} ${response.request().method()} ${response.url()}`,
    );
});

page.on("console", (message) =>
  console.log(
    `browser console [${message.type()}]${message.type() === "error" ? ` ${message.text()}` : ""}`,
  ),
);
page.on("pageerror", (error) => {
  pageErrors.push(error.message);
  console.error(`browser page error: ${error.stack ?? error.message}`);
});
const assertNoPageErrors = () => {
  if (pageErrors.length > 0) {
    throw new Error(`Browser page errors occurred: ${pageErrors.join(" | ")}`);
  }
  if (routeErrors.length > 0) {
    throw new Error(`Unexpected verifier API requests occurred: ${routeErrors.join(" | ")}`);
  }
  if (providerRequests.length > 0) {
    throw new Error(`Real provider requested by mocked journey: ${providerRequests.join(" | ")}`);
  }
  if (unexpectedExternalRequests.length > 0) {
    throw new Error(`Unexpected external requests: ${unexpectedExternalRequests.join(" | ")}`);
  }
};

const measureMusic = () =>
  page.locator(".youtube-dock").evaluate((dock) => {
    const box = (element) => {
      if (!(element instanceof HTMLElement)) throw new Error("Missing music layout element");
      const { x, y, width, height, bottom } = element.getBoundingClientRect();
      return { x, y, width, height, bottom };
    };
    const queue = dock.querySelector(".youtube-session-queue");
    const rail = dock.closest(".live-side-panel.has-live-utilities");
    return {
      dock: box(dock),
      rail: rail ? box(rail) : null,
      timer: rail ? box(rail.querySelector(".timer-panel")) : null,
      seek: box(dock.querySelector(".music-seek-bar")),
      controls: [
        dock.querySelector(".music-dock-heading"),
        dock.querySelector(".live-music-controls"),
        ...dock.querySelectorAll(".live-music-controls button"),
      ].map(box),
      video: box(dock.querySelector(".youtube-player-video")),
      queue: queue ? box(queue.closest(".youtube-queue-reveal")) : null,
      queueContentHeight: queue
        ? [...queue.children].reduce((height, child) => {
            const style = getComputedStyle(child);
            return (
              height +
              child.getBoundingClientRect().height +
              parseFloat(style.marginTop) +
              parseFloat(style.marginBottom)
            );
          }, 0) +
          parseFloat(getComputedStyle(queue).paddingTop) +
          parseFloat(getComputedStyle(queue).paddingBottom) +
          1
        : 0,
      viewportHeight: innerHeight,
    };
  });

const readRailMaterial = () =>
  page.locator(".live-side-panel").evaluate((rail) => {
    const canvas = document.querySelector(".glass-scene-canvas");
    const style = getComputedStyle(rail);
    return {
      status: rail.closest(".app-shell")?.getAttribute("data-glass-status"),
      sceneVisible: canvas !== null && getComputedStyle(canvas).visibility === "visible",
      sceneWidth: canvas?.width ?? 0,
      sceneHeight: canvas?.height ?? 0,
      painted: Number(canvas?.getAttribute("data-glass-draws")) > 0,
      reducedTransparency: matchMedia("(prefers-reduced-transparency: reduce)").matches,
      backdrop: style.backdropFilter || style.webkitBackdropFilter || "none",
      background: style.backgroundColor,
    };
  });

const verifyMusicExpansion = async (label, expectedRows = 5) => {
  const handle = page.getByRole("button", { name: "Music player panel handle", exact: true });
  const queue = page.locator(".youtube-session-queue");
  await queue.waitFor({ state: "hidden" });
  await settleSidePanel();
  await assertLiveMusicSource(page, "youtube");
  const compact = await measureMusic();
  const player = await page.locator(".youtube-player-video").elementHandle();
  await handle.dispatchEvent("touchstart", {
    touches: [{ identifier: 3, clientX: 100, clientY: 100 }],
  });
  await handle.dispatchEvent("touchend", {
    changedTouches: [{ identifier: 3, clientX: 102, clientY: 35 }],
  });
  await page.locator(".youtube-dock.is-expanded").waitFor();
  await page.waitForFunction((count) => {
    const list = document.querySelector(".youtube-session-queue ol");
    return list !== null && list.children.length === count;
  }, expectedRows);
  const picker = page.getByRole("combobox", { name: "YouTube Music playlist" });
  await picker.waitFor();
  await settleSidePanel();
  await assertLiveMusicSource(page, "youtube");
  const headingGeometry = await page
    .locator(".youtube-session-queue-heading")
    .evaluate((header) => {
      const title = header.querySelector("h2").getBoundingClientRect();
      const select = header.querySelector("select").getBoundingClientRect();
      const bounds = header.getBoundingClientRect();
      return { title: title.toJSON(), select: select.toJSON(), bounds: bounds.toJSON() };
    });
  if (
    headingGeometry.select.left < headingGeometry.title.right ||
    headingGeometry.select.right > headingGeometry.bounds.right + 1 ||
    Math.abs(
      (headingGeometry.title.top + headingGeometry.title.bottom) / 2 -
        (headingGeometry.select.top + headingGeometry.select.bottom) / 2,
    ) > 1
  )
    throw new Error(
      `Playlist picker must fit beside Session queue: ${JSON.stringify(headingGeometry)}`,
    );
  const expanded = await measureMusic();
  if (compact.timer) await verifySidebar(compact.timer, 0);
  if (label !== "setup") {
    await liveAdvance.getByRole("button", { name: "Mafia asleep" }).click({ trial: true });
  }
  await page.screenshot({
    path: screenshotPath.replace(/\.png$/i, `-music-${label}.png`),
    fullPage: true,
  });
  const near = (left, right) => Math.abs(left - right) <= 1;
  if (
    expanded.controls.some(
      (control, index) =>
        !near(control.width, compact.controls[index].width) ||
        !near(control.height, compact.controls[index].height),
    )
  ) {
    throw new Error(
      `Expanded music controls stretched (${label}): ${JSON.stringify({ compact, expanded })}`,
    );
  }
  if (
    !near(compact.dock.width, expanded.dock.width) ||
    !near(compact.dock.bottom, expanded.dock.bottom) ||
    expanded.dock.y < 0 ||
    expanded.dock.bottom > expanded.viewportHeight + 1 ||
    (expanded.rail &&
      (expanded.dock.y < expanded.timer.bottom ||
        !near(expanded.dock.bottom, expanded.rail.bottom))) ||
    !near(expanded.controls[0].bottom, expanded.video.y) ||
    !near(expanded.video.bottom, expanded.queue.y) ||
    !near(expanded.queue.bottom, expanded.seek.y) ||
    !near(expanded.seek.bottom, expanded.controls[1].y) ||
    !near(compact.seek.bottom, compact.controls[1].y) ||
    compact.seek.height <= 0 ||
    expanded.seek.height <= 0
  ) {
    throw new Error(
      `Expanded music must stay bounded beneath the timer (${label}): ${JSON.stringify({ compact, expanded })}`,
    );
  }
  const scroll = await queue.evaluate((element) => {
    element.scrollTop = element.scrollHeight;
    return { top: element.scrollTop, height: element.clientHeight, content: element.scrollHeight };
  });
  if (
    expanded.queueContentHeight > expanded.queue.height + 1 &&
    (scroll.top <= 0 || Math.abs(scroll.top + scroll.height - scroll.content) > 1)
  ) {
    throw new Error(
      `Expanded queue cannot scroll to its end (${label}): ${JSON.stringify(scroll)}`,
    );
  }
  await handle.dispatchEvent("touchstart", {
    touches: [{ identifier: 4, clientX: 100, clientY: 35 }],
  });
  await handle.dispatchEvent("touchend", {
    changedTouches: [{ identifier: 4, clientX: 102, clientY: 100 }],
  });
  await page.locator(".youtube-dock:not(.is-expanded)").waitFor();
  await handle.dispatchEvent("click", { detail: 1 }); // Consume the swipe's compatibility click.
  await queue.waitFor({ state: "hidden" });
  if (compact.timer) await verifySidebar(compact.timer, 0);
  if (await picker.isVisible()) throw new Error("Collapsed player exposes playlist picker");
  if (
    !(await player.evaluate(
      (element) =>
        element.isConnected && element === document.querySelector(".youtube-player-video"),
    ))
  ) {
    throw new Error("Expansion remounted the music player");
  }
  console.log(`Music geometry PASS (${label}): ${JSON.stringify({ compact, expanded, scroll })}`);
};

const namedControlRules = [
  "aria-allowed-attr",
  "aria-command-name",
  "aria-dialog-name",
  "aria-hidden-focus",
  "aria-input-field-name",
  "aria-required-attr",
  "aria-required-children",
  "aria-required-parent",
  "aria-roles",
  "aria-toggle-field-name",
  "aria-valid-attr-value",
  "aria-valid-attr",
  "button-name",
  "frame-title",
  "input-button-name",
  "label",
  "link-name",
  "select-name",
];
const assertAccessibleControls = async (label) => {
  const { violations } = await new AxeBuilder({ page }).withRules(namedControlRules).analyze();
  if (violations.length === 0) return;
  throw new Error(
    `${label} has unnamed or invalid controls: ${JSON.stringify(
      violations.map(({ id, nodes }) => ({
        id,
        targets: nodes.flatMap(({ target }) => target),
      })),
    )}`,
  );
};
const coreTargetSelectors = [
  ".app-fixed-toolbar button",
  ".player-seat",
  ".seat-actions button",
  ".table-advance button",
  ".table-night-center button",
  ".timer-panel button",
  ".nomination-panel button",
  ".panel-swipe-handle",
  ".music-hide",
  ".live-music-controls button",
  ".table-swipe-menu button",
];
const assertCoreTargets = async (label, selectors = coreTargetSelectors) => {
  const undersized = await page.evaluate((selectors) => {
    return [...document.querySelectorAll(selectors.join(","))]
      .filter((element) => element instanceof HTMLElement && element.getClientRects().length > 0)
      .map((element) => {
        const bounds = element.getBoundingClientRect();
        return {
          label:
            element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.className,
          width: bounds.width,
          height: bounds.height,
        };
      })
      .filter(({ width, height }) => width < 47.9 || height < 47.9);
  }, selectors);
  if (undersized.length > 0)
    throw new Error(`${label} has core targets below 48px: ${JSON.stringify(undersized)}`);
};
const assertCoreLayout = async (label, selectors = coreTargetSelectors) => {
  const findings = await page.evaluate((selectors) => {
    const elements = [...document.querySelectorAll(selectors.join(","))].filter(
      (element) => element instanceof HTMLElement && element.getClientRects().length > 0,
    );
    const targets = elements.map((element) => {
      const bounds = element.getBoundingClientRect();
      const seat = element.closest(".seat-anchor")?.getAttribute("data-seat");
      const name =
        element.getAttribute("aria-label") ?? element.textContent?.trim() ?? element.className;
      return {
        label: seat === null || seat === undefined ? name : `${name} [seat ${seat}]`,
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
      };
    });
    const outside = targets.filter(
      ({ left, right, top, bottom }) =>
        left < -0.1 || right > innerWidth + 0.1 || top < -0.1 || bottom > innerHeight + 0.1,
    );
    const overlaps = [];
    for (let leftIndex = 0; leftIndex < targets.length; leftIndex += 1) {
      for (let rightIndex = leftIndex + 1; rightIndex < targets.length; rightIndex += 1) {
        const left = targets[leftIndex];
        const right = targets[rightIndex];
        if (
          Math.min(left.right, right.right) - Math.max(left.left, right.left) > 0.5 &&
          Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 0.5
        )
          overlaps.push([left, right]);
      }
    }
    return {
      pageOverflow:
        document.documentElement.scrollWidth > innerWidth + 1 ||
        document.documentElement.scrollHeight > innerHeight + 1,
      outside,
      overlaps,
    };
  }, selectors);
  if (findings.pageOverflow || findings.outside.length > 0 || findings.overlaps.length > 0)
    throw new Error(
      `${label} has clipped or overlapping core controls: ${JSON.stringify(findings)}`,
    );
};
const assertNativeControl = async (locator, label) => {
  const nextMarker = `focus-${Date.now()}-${Math.random()}`;
  await locator.focus();
  const hasExpectedNext = await locator.evaluate((element, marker) => {
    const focusable = [
      ...document.querySelectorAll(
        'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])',
      ),
    ].filter(
      (candidate) =>
        candidate instanceof HTMLElement &&
        candidate.tabIndex >= 0 &&
        candidate.getClientRects().length > 0 &&
        getComputedStyle(candidate).visibility !== "hidden",
    );
    const currentIndex = focusable.indexOf(element);
    const next = currentIndex === -1 ? undefined : focusable[(currentIndex + 1) % focusable.length];
    if (!(next instanceof HTMLElement)) return false;
    next.dataset.verifierFocusMarker = marker;
    return true;
  }, nextMarker);
  if (!hasExpectedNext) throw new Error(`${label} has no expected next focus target`);
  const forwardKey = browserName === "webkit" ? "Alt+Tab" : "Tab";
  const backwardKey = browserName === "webkit" ? "Alt+Shift+Tab" : "Shift+Tab";
  await page.keyboard.press(forwardKey);
  const movedToExpectedNext = await page.evaluate(
    (marker) =>
      document.activeElement instanceof HTMLElement &&
      document.activeElement.dataset.verifierFocusMarker === marker,
    nextMarker,
  );
  if (!movedToExpectedNext) {
    throw new Error(`${label} did not move to the next control with ${forwardKey}`);
  }
  await page.keyboard.press(backwardKey);
  await page.evaluate((marker) => {
    for (const element of document.querySelectorAll("[data-verifier-focus-marker]")) {
      if (element instanceof HTMLElement && element.dataset.verifierFocusMarker === marker)
        delete element.dataset.verifierFocusMarker;
    }
  }, nextMarker);
  if (!(await locator.evaluate((element) => document.activeElement === element))) {
    throw new Error(`${label} is not reachable in the expected focus order`);
  }
  const focus = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { outlineStyle: style.outlineStyle, outlineWidth: style.outlineWidth };
  });
  // Plan 12 removes focus-only decoration, not native control operation.
  if (focus.outlineStyle !== "none" && Number.parseFloat(focus.outlineWidth) > 0)
    throw new Error(`${label} retains a focus-only outline: ${JSON.stringify(focus)}`);
  console.log(
    `Native control PASS: ${label}; forward/reverse Tab, no focus-only outline ${JSON.stringify(focus)}`,
  );
};

const installTimerAudioStub = () => {
  window.__mafiaAudioStarts = [];
  class VerifierAudioContext {
    currentTime = 5;
    destination = {};
    createOscillator() {
      return {
        frequency: { value: 0 },
        connect: () => undefined,
        disconnect: () => undefined,
        start: (when = this.currentTime) => window.__mafiaAudioStarts.push(when - this.currentTime),
        stop: () => undefined,
      };
    }
    createGain() {
      return {
        gain: {
          setValueAtTime: () => undefined,
          exponentialRampToValueAtTime: () => undefined,
        },
        connect: () => undefined,
      };
    }
    resume() {
      return Promise.resolve();
    }
  }
  Object.defineProperty(window, "AudioContext", {
    configurable: true,
    value: VerifierAudioContext,
  });
};
if (!filePlayersOnly) await page.addInitScript(installTimerAudioStub);

await page.addInitScript(() => {
  window.__mafiaVerifierCheckpointEnvelope = async (envelope, game) => {
    const root = envelope.current.state.events.find((entry) => entry.parentEventId === null);
    if (root === undefined) throw new Error("Expected a persisted replay root");
    const canonical = (value) =>
      Array.isArray(value)
        ? value.map(canonical)
        : value === null || typeof value !== "object"
          ? value
          : Object.fromEntries(
              Object.entries(value)
                .filter(([, entry]) => entry !== undefined)
                .sort(([left], [right]) => left.localeCompare(right))
                .map(([key, entry]) => [key, canonical(entry)]),
            );
    const digest = await crypto.subtle.digest(
      "SHA-256",
      new TextEncoder().encode(JSON.stringify(canonical(game))),
    );
    Object.assign(root, {
      sequence: 1,
      parentEventId: null,
      type: "game.checkpointed",
      payload: {},
      phaseBefore: game.phase,
      phaseAfter: game.phase,
      dayBefore: game.day,
      dayAfter: game.day,
      stateHashAfter: `sha256:${Array.from(new Uint8Array(digest), (byte) =>
        byte.toString(16).padStart(2, "0"),
      ).join("")}`,
    });
    envelope.current.state.game = game;
    envelope.current.state.initialGame = { replayVersion: 3, game };
    envelope.current.state.events = [root];
    envelope.current.state.headEventId = root.id;
    // Reject invalid fixture preconditions at their producer, before touching browser storage.
    await window.__mafiaVerifierAssertCanonical(envelope.current.state);
  };
});

// Same-origin inert document for storage fixture changes; the dev proxy need not run an API.
await page.route("**/health/ready", (route) =>
  fulfillMock(route, { contentType: "text/html", body: "<!doctype html><title>Fixture</title>" }),
);
await page.route("**/health/version", (route) =>
  fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({ version: "1.0.0" }),
  }),
);
await page.route("**/api/**", async (route) => {
  const request = route.request();
  assertExactOrigin(request.url(), expectedOrigin);
  const pathname = new URL(request.url()).pathname;
  if (!pathname.startsWith("/api/")) {
    await route.fallback();
    return;
  }
  routeErrors.push(`${request.method()} ${pathname}`);
  await fulfillMock(route, { status: 500, contentType: "application/json", body: "{}" });
});

await page.route("**/api/auth/session", async (route) => {
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({
      configured: true,
      user: {
        id: testUserId,
        email: "ui@example.com",
        name: "UI Verification",
        picture: null,
      },
    }),
  });
});
await page.route("**/api/clubs", async (route) => {
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({ clubs: [testClub] }),
  });
});
await page.route("**/api/clubs/*", async (route) => {
  const request = route.request();
  assertExactOrigin(request.url(), expectedOrigin);
  if (
    request.method() !== "PUT" ||
    new URL(request.url()).pathname !== `/api/clubs/${testClub.id}`
  ) {
    routeErrors.push(`${request.method()} ${new URL(request.url()).pathname}`);
    await fulfillMock(route, { status: 400, contentType: "application/json", body: "{}" });
    return;
  }
  const update = request.postDataJSON();
  if (update.language !== "en" && update.language !== "ru") {
    routeErrors.push("Invalid club language update");
    await fulfillMock(route, { status: 400, contentType: "application/json", body: "{}" });
    return;
  }
  Object.assign(testClub, { language: update.language });
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({ club: testClub }),
  });
});
await page.route("**/api/music/oauth/status", async (route) => {
  const connected = mockMusicConnection === "connected";
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({
      configured: mockMusicConnection !== "unavailable",
      connected,
      accountLabel: connected ? "ui@example.com" : null,
    }),
  });
});
await page.route("**/api/music/playlists", async (route) => {
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({
      playlists: [
        { id: "test-playlist", title: "Mafia Chill", itemCount: 12 },
        { id: "test-mafia-rock", title: "Mafia Rock", itemCount: 4 },
        { id: "test-mafia-classy", title: "  mafia Classy", itemCount: 4 },
        { id: "test-mafia-dnb", title: "Mafia Drum and Bass", itemCount: 4 },
        { id: "test-other", title: "Road trip", itemCount: 4 },
        { id: "test-nonprefix", title: "Best of Mafia", itemCount: 4 },
        ...(musicOnly
          ? [0, 4, 40].map((count) => ({
              id: `test-queue-${count}`,
              title: `Mafia Geometry queue ${count}`,
              itemCount: count,
            }))
          : []),
      ],
    }),
  });
});
await page.route("**/api/music/playlists/*/items", async (route) => {
  const geometryQueue = new URL(route.request().url()).pathname.match(
    /test-queue-(0|4|40)\/items$/,
  );
  if (musicOnly && geometryQueue) {
    await fulfillMock(route, {
      contentType: "application/json",
      body: JSON.stringify({
        items: Array.from({ length: Number(geometryQueue[1]) }, (_, index) => ({
          videoId: `geometry-track-${index}`,
          title: `Geometry track ${index + 1}`,
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: index,
        })),
      }),
    });
    return;
  }
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({
      items: [
        {
          videoId: "ui-track-1",
          title: "UI verification track",
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: 0,
        },
        {
          videoId: "ui-track-2",
          title: "UI verification middle",
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: 1,
        },
        {
          videoId: "ui-track-3",
          title: "UI verification finale",
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: 2,
        },
        {
          videoId: "ui-track-4",
          title: "UI verification opening two",
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: 3,
        },
        {
          videoId: "ui-track-5",
          title: "UI verification ordinary two",
          channelTitle: "UI verification",
          thumbnailUrl: null,
          position: 4,
        },
      ],
    }),
  });
});
await page.route("**/api/players*", async (route) => {
  if (route.request().method() !== "GET") {
    routeErrors.push(`${route.request().method()} ${new URL(route.request().url()).pathname}`);
    await fulfillMock(route, { status: 400, contentType: "application/json", body: "{}" });
    return;
  }
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({ players: testPlayers }),
  });
});
const mockSessions = new Map();
let snapshotRevision = 0;
const mockSnapshot = (gameId, mutation) => {
  snapshotRevision += 1;
  const session = {
    gameId,
    name: mutation.name,
    revision: snapshotRevision,
    duplicate: false,
    status: mutation.results === null ? "active" : "completed",
    hostName: mutation.state.hostName,
    phase: mutation.state.game?.phase ?? "setup-role-draw",
    day: mutation.state.game?.day ?? 0,
    updatedAt: "2026-08-18T00:00:00.000Z",
    state: mutation.state,
    results: mutation.results,
  };
  mockSessions.set(gameId, session);
  return session;
};
await page.route("**/api/game-sessions", async (route) => {
  if (route.request().method() === "POST") {
    await fulfillMock(route, {
      status: 201,
      contentType: "application/json",
      body: JSON.stringify(mockSnapshot(crypto.randomUUID(), route.request().postDataJSON())),
    });
    return;
  }
  if (route.request().method() !== "GET") {
    routeErrors.push(`${route.request().method()} /api/game-sessions`);
  }
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({
      sessions: [...mockSessions.values()].filter(({ status }) => status === "active"),
    }),
  });
});
await page.route("**/api/game-sessions?*", async (route) => {
  if (route.request().method() !== "GET") {
    routeErrors.push(`${route.request().method()} /api/game-sessions?status`);
  }
  await fulfillMock(route, {
    contentType: "application/json",
    body: JSON.stringify({ sessions: [] }),
  });
});
await page.route("**/api/game-sessions/**", async (route) => {
  const request = route.request();
  const gameId = new URL(request.url()).pathname.split("/").at(-1);
  if (request.method() === "GET") {
    const session = mockSessions.get(gameId);
    await fulfillMock(route, {
      status: session === undefined ? 404 : 200,
      contentType: "application/json",
      body: JSON.stringify(session === undefined ? {} : { session }),
    });
    return;
  }
  if (request.method() === "DELETE") {
    const requestUrl = new URL(request.url());
    const validDelete =
      /^\/api\/game-sessions\/[0-9a-f-]{36}$/i.test(requestUrl.pathname) &&
      requestUrl.search === "";
    if (!validDelete) {
      routeErrors.push(`DELETE ${requestUrl.pathname}`);
      await fulfillMock(route, { status: 400, contentType: "application/json", body: "{}" });
      return;
    }
    mockSessions.delete(gameId);
    await fulfillMock(route, { status: 204, body: "" });
    return;
  }
  if (request.method() !== "PUT") {
    await fulfillMock(route, { status: 404, contentType: "application/json", body: "{}" });
    return;
  }
  const mutation = request.postDataJSON();
  const requestPath = new URL(request.url()).pathname;
  const valid =
    /^\/api\/game-sessions\/[0-9a-f-]{36}$/i.test(requestPath) &&
    typeof mutation.name === "string" &&
    typeof mutation.mutationId === "string" &&
    mutation.state !== null &&
    typeof mutation.state === "object" &&
    Object.hasOwn(mutation.state, "game") &&
    Object.hasOwn(mutation, "results");
  if (!valid) {
    routeErrors.push(`PUT ${requestPath}`);
    await fulfillMock(route, { status: 400, contentType: "application/json", body: "{}" });
    return;
  }
  await fulfillMock(route, {
    status: 200,
    contentType: "application/json",
    body: JSON.stringify(mockSnapshot(gameId, mutation)),
  });
});

const domain = await tsImport("../packages/game-domain/src/index.ts", import.meta.url);
const { getActiveBranch } = await tsImport(
  "../apps/web/src/features/game/game-history.ts",
  import.meta.url,
);
const { buildTimeline, englishTimelineText } = await tsImport(
  "../apps/web/src/features/timeline/timeline-model.ts",
  import.meta.url,
);
const { createSampleGameHistory } = await tsImport(
  "../apps/web/src/features/timeline/sample-game-data.ts",
  import.meta.url,
);
const assertCanonicalState = (state) => {
  return assertCanonicalProjection(domain, getActiveBranch, state);
};
await page.exposeFunction("__mafiaVerifierAssertCanonical", (state) => {
  assertCanonicalState(state);
});
const { runFederationScenarios, currentSetupState, expectedBallotAction, tableActionCheck } =
  await tsImport("./verify-federation-ui.mjs", import.meta.url);
const liveAdvance = page.locator(".live-side-panel .timer-advance");
const checkAction = tableActionCheck(page);
const assertBallotFinishAvailability = async (state, label) => {
  assertCanonicalState(state);
  const action = expectedBallotAction(state.game);
  const buttons = liveAdvance.locator("button");
  await expect(buttons, label).toHaveText([action]);
  const incomplete = state.game.players.some(
    ({ status, seat }) => status === "active" && state.game.voteAssignments[seat] === undefined,
  );
  if (state.game.ballot.dispute || (action === "Finish voting" && incomplete))
    await expect(buttons, label).toBeDisabled();
  else await expect(buttons, label).toBeEnabled();
};
const federationApi = {
  sessions: mockSessions,
  clean: assertNoPageErrors,
  seed: (gameId, state) =>
    mockSnapshot(gameId, {
      name: "Federation UI verification",
      state,
      results: null,
    }),
};
const verifyFederationJourney = async () => {
  const size = page.viewportSize();
  await runFederationScenarios({
    page,
    baseUrl,
    club: testClub,
    players: testPlayers,
    api: federationApi,
    evidenceDir:
      process.env.FEDERATION_UI_EVIDENCE_DIR ??
      `.AI/federation-ui/${browserName}-${size.width}x${size.height}`,
  });
};
const restoreCurrentSetup = async ({ unlock = true } = {}) => {
  // A selector-free current unfinished setup with the same fresh policy.
  const state = currentSetupState();
  const gameId = crypto.randomUUID();
  federationApi.seed(gameId, state);
  await page.goto(new URL("/health/ready", expectedOrigin).href);
  await page.evaluate(
    ({ clubId, gameId, state }) => {
      localStorage.setItem(
        "mafia-dashboard.game-session.v5",
        JSON.stringify({
          version: 5,
          clubId,
          gameId,
          creationId: null,
          revision: 1,
          current: { name: "Restored current regression setup", state, results: null },
          outbox: [],
          failed: false,
          clearFailed: false,
          clearingGameId: null,
          removed: false,
          legacyGameId: null,
        }),
      );
    },
    { clubId: testClub.id, gameId, state },
  );
  await page.goto(browserAppUrl, { waitUntil: "networkidle" });
  await page.getByRole("heading", { name: "Select players", exact: true }).waitFor();
  if (unlock) await unlockDeveloperMenu(page);
};

try {
  if (filePlayersOnly) {
    page.setDefaultTimeout(5_000);
    page.setDefaultNavigationTimeout(15_000);
    await restoreCurrentSetup({ unlock: false });
    await verifyFilePlayers({
      page,
      stage,
      clubId: testClub.id,
      userId: testUserId,
      setMockMusicConnection: (connection) => {
        mockMusicConnection = connection;
      },
      assertAccessibleControls,
      settleSidePanel,
    });
    assertNoPageErrors();
    stage("complete");
    await closeBrowser();
    process.exit(0);
  }
  if (verificationMode === "ledger") {
    stage("ledger");
    const { runLedgerScenarios } = await tsImport("./verify-ledger-ui.mjs", import.meta.url);
    await runLedgerScenarios({
      page,
      baseUrl,
      club: testClub,
      players: testPlayers,
      api: federationApi,
      evidenceDir:
        process.env.LEDGER_UI_EVIDENCE_DIR ??
        `.AI/ledger-ui/${browserName}-${page.viewportSize().width}x${page.viewportSize().height}`,
    });
    assertNoPageErrors();
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (verificationMode === "player-cards") {
    stage("player-cards");
    const { runPlayerCardStyleScenarios } = await tsImport(
      "./verify-player-card-styles-ui.mjs",
      import.meta.url,
    );
    await runPlayerCardStyleScenarios({
      page,
      baseUrl,
      club: testClub,
      players: testPlayers,
      api: federationApi,
      evidenceDir:
        process.env.PLAYER_CARDS_UI_EVIDENCE_DIR ??
        `.AI/player-cards-ui/${browserName}-${page.viewportSize().width}x${page.viewportSize().height}`,
    });
    assertNoPageErrors();
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (bestMoveOnly) {
    stage("best-move");
    await runBestMoveScenarios({
      page,
      baseUrl,
      club: testClub,
      players: testPlayers,
      api: federationApi,
      evidenceDir:
        process.env.BEST_MOVE_UI_EVIDENCE_DIR ??
        `.AI/best-move-ui/${browserName}-${page.viewportSize().width}x${page.viewportSize().height}`,
    });
    assertNoPageErrors();
    console.log("Best Move integrated verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (fancyFeaturesOnly) {
    stage("fancy-features");
    const { runFancyFeaturesScenarios } = await tsImport(
      "./verify-fancy-features-ui.mjs",
      import.meta.url,
    );
    await runFancyFeaturesScenarios({
      page,
      baseUrl,
      club: testClub,
      players: testPlayers,
      api: federationApi,
      evidenceDir: process.env.FANCY_UI_EVIDENCE_DIR ?? `.AI/reports/fancy-features/${browserName}`,
    });
    assertNoPageErrors();
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (rulesSketchbookOnly) {
    stage("rules-sketchbook");
    const { runRulesSketchbookScenarios } = await tsImport(
      "./verify-rules-sketchbook-ui.mjs",
      import.meta.url,
    );
    await runRulesSketchbookScenarios({
      page,
      baseUrl,
      club: testClub,
      players: testPlayers,
      api: federationApi,
      evidenceDir:
        process.env.RULES_SKETCHBOOK_UI_EVIDENCE_DIR ??
        `.AI/reports/rules-sketchbook/integration-browser/${browserName}-${page.viewportSize().width}x${page.viewportSize().height}`,
    });
    assertNoPageErrors();
    console.log("Rules sketchbook integrated verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (federationOnly) {
    stage("federation");
    await verifyFederationJourney();
    assertNoPageErrors();
    console.log("Federation-only integrated verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  await page.goto(browserAppUrl, { waitUntil: "networkidle" });
  assertExactOrigin(page.url(), expectedOrigin);
  browserAppUrl = page.url();
  storageMutationUrl = new URL("/health/ready", browserAppUrl).href;
  if ((await page.title()) !== "La Verdad") throw new Error("Unexpected page title");
  const clubPortal = page.getByRole("heading", { name: "The city sleeps. The game begins." });
  if (await clubPortal.isVisible()) {
    await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
  }
  await unlockDeveloperMenu(page);
  const setupHeading = page.getByRole("heading", { name: "Select players", exact: true });
  if (!(await setupHeading.isVisible())) {
    await page.getByRole("heading", { name: "Players & statistics" }).waitFor();
    await page.getByRole("article", { name: "Player UI Player 1", exact: true }).waitFor();
    await page.screenshot({ path: playersScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Back to game", exact: true }).click();
  }
  await setupHeading.waitFor();
  await restoreCurrentSetup();
  if (process.env.UI_SIDE_PANEL_ONLY === "1") {
    await selectYouTubePlayer(page);
    await verifyFixedTimer();
    await page.getByRole("button", { name: "Select available players" }).click();
    const available = page.getByRole("button", { name: /^Mark UI Player \d+ available$/ });
    for (let index = 0; index < 11; index += 1) await available.first().click();
    await page.getByRole("button", { name: "Close available players" }).click();
    await page.getByRole("combobox", { name: "Host player" }).click();
    await page.getByRole("option", { name: "UI Player 11", exact: true }).click();
    await page.getByRole("button", { name: "Assign players" }).click();
    await page.locator(".player-setup-card").evaluate((element) => {
      element.scrollTop = element.scrollHeight;
    });
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    await page.getByRole("heading", { name: "Role giveaway" }).waitFor();
    await verifyFadeFooter("live-collapsed");
    await verifyFixedTimer();
    const fullscreen = page.getByRole("button", { name: "Enter fullscreen" });
    if (await fullscreen.isVisible()) {
      await fullscreen.click();
      await page.getByRole("button", { name: "Exit fullscreen" }).waitFor();
      await verifyFadeFooter("fullscreen");
      await page.getByRole("button", { name: "Exit fullscreen" }).click();
    }
    for (let index = 0; index < 10; index += 1) {
      await page
        .getByRole("button", { name: /^Draw role for / })
        .first()
        .click();
    }
    await page.getByRole("button", { name: "Begin Mafia planning stage" }).click();
    await page.getByRole("button", { name: "Mafia asleep" }).click();
    await page.getByRole("button", { name: "Begin round zero" }).click();
    await verifyFadeFooter("day-one-no-nominees");
    await verifyFadeSafeAreas("day-one-no-nominees");
    for (let index = 0; index < 3; index += 1) {
      const current = await page.locator(".player-seat.is-current .seat-name").innerText();
      await page.getByRole("button", { name: `Nominate ${current}`, exact: true }).click();
      await verifyFadeFooter(`nominees-${index + 1}`);
      await page.getByRole("button", { name: "Next player", exact: true }).click();
    }
    const firstRow = page.locator(".nomination-panel li").first();
    const nomineeName = (await firstRow.locator(".nomination-copy strong").innerText()).replace(
      /^#\d+\s+/,
      "",
    );
    await page.getByRole("button", { name: `Support ${nomineeName}`, exact: true }).click();
    await firstRow.locator(".nomination-support-count", { hasText: "+1" }).waitFor();
    const rowGeometry = await firstRow.evaluate((row) => {
      const name = row.querySelector(".nomination-copy strong");
      const initiator = row.querySelector(".nomination-initiator");
      const count = row.querySelector(".nomination-support-count");
      const center = (node) => {
        const box = node.getBoundingClientRect();
        return box.y + box.height / 2;
      };
      return {
        centers: [name, initiator, count].map(center),
        font: parseFloat(getComputedStyle(name).fontSize),
        primary: getComputedStyle(name).color,
        secondary: getComputedStyle(initiator).color,
        count: count.textContent,
        text: row.textContent,
      };
    });
    if (
      Math.max(...rowGeometry.centers) - Math.min(...rowGeometry.centers) > 1 ||
      rowGeometry.font < 14 ||
      rowGeometry.primary === rowGeometry.secondary ||
      /Initiated by|Additional supporters/.test(rowGeometry.text)
    ) {
      throw new Error(
        `Voting attribution must be larger, single-line and differently colored: ${JSON.stringify(rowGeometry)}`,
      );
    }
    await verifyFadeFooter("nominees-supported");
    const timerHome = await page.locator(".timer-panel").boundingBox();
    await verifySidebar(timerHome, 3);
    const nextPlayer = liveAdvance.getByRole("button", { name: "Next player", exact: true });
    for (const count of [4, 5]) {
      await nextPlayer.click();
      const current = await page.locator(".player-seat.is-current .seat-name").innerText();
      await page.getByRole("button", { name: `Nominate ${current}`, exact: true }).click();
      await verifySidebar(timerHome, count);
      const last = page.locator(".live-side-panel .nomination-panel li:last-child");
      await last.scrollIntoViewIfNeeded();
      await expect(last).toBeInViewport({ ratio: 0.95 });
      await verifyFadeFooter(`nominees-${count}`);
    }
    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "details");
    await page.locator("#manage-menu-drawer select").selectOption("ru");
    await page.locator('html[lang="ru"]').waitFor();
    await page.locator(".manage-toolbar-button").click();
    await page.getByRole("button", { name: "Быстрое затухание музыки", exact: true }).waitFor();
    await verifyFadeFooter("russian-nominees");
    await selectYouTubePlayer(page, "ru");
    await page.locator(".music-panel-handle").click();
    await page.locator(".youtube-session-queue").waitFor();
    await verifyFadeFooter("russian-nominees-expanded");
    await assertLiveMusicSource(page, "youtube", "ru");
    await page.locator(".music-panel-handle").click();
    await verifyFadeSafeAreas("russian-nominees");
    await page.locator(".manage-toolbar-button").click();
    await enterManageSection(page, "details", "ru");
    await page.locator("#manage-menu-drawer select").selectOption("en");
    await page.locator('html[lang="en"]').waitFor();
    await page.getByRole("button", { name: "Close Manage menu" }).click();
    while (await nextPlayer.count()) await nextPlayer.click();
    await liveAdvance.getByRole("button", { name: "Begin voting" }).click();
    await page.locator(".music-panel-handle").click();
    await expect(page.locator(".youtube-session-queue")).toBeVisible();
    await verifySidebar(timerHome, 5);
    const order = page.locator(".live-side-panel").getByRole("region", { name: "Voting order" });
    const nominees = order.getByRole("button");
    await expect(nominees).toHaveCount(5);
    await checkAction("Next candidate");
    await nominees.last().click();
    await expect(nominees.last()).toHaveAttribute("aria-pressed", "true");
    await expect(order.locator(".nomination-total").last()).toHaveText("10");
    await nominees.first().click();
    await expect(nominees.first()).toHaveAttribute("aria-pressed", "true");
    await expect(firstRow.locator(".nomination-support-count")).toHaveText("+1");
    await checkAction("Finish voting");
    await liveAdvance.getByRole("button", { name: "Finish voting" }).click({ trial: true });
    await expect(page.locator(".youtube-session-queue")).toBeVisible();
    await page.getByRole("button", { name: "Hide music", exact: true }).click();
    await verifySidebar(timerHome, 5);
    await page.getByRole("button", { name: "Show music player" }).click();
    await verifySidebar(timerHome, 5);
    await checkAction("Finish voting");
    assertNoPageErrors();
    console.log("Fixed timer, voting order and music verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  if (layoutOnly) {
    stage("setup-layout");
    const { verifyIpadLayout } = await import("./verify-ipad-layout.mjs");
    await verifyIpadLayout(page, {
      assertNativeControl,
      assertCoreLayout,
      assertCoreTargets,
      longNickname: testNicknames[1],
    });
    assertNoPageErrors();
    console.log("iPad layout verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  await assertAccessibleControls("Player setup");
  const manageButton = page.getByRole("button", { name: "Open Manage menu" });
  await assertNativeControl(manageButton, "Manage trigger");
  await page.keyboard.press("Enter");
  const manageHeading = page.getByRole("heading", { name: "Menu", exact: true });
  await manageHeading.waitFor();
  await assertAccessibleControls("Manage drawer");
  await page.keyboard.press("Escape");
  if (!(await manageHeading.isVisible())) throw new Error("Custom drawer Escape is retired");
  await page.getByRole("button", { name: "Close Manage menu" }).click();
  if (await manageHeading.isVisible()) throw new Error("Manage Close did not dismiss the drawer");
  const saveButton = page.getByRole("button", {
    name: "Saved to server · tap to check connection",
  });
  await saveButton.waitFor();
  const saveIndicator = await saveButton.evaluate(async (button) => {
    const original = button.dataset.status;
    const colors = {};
    for (const status of ["saved", "saving", "offline"]) {
      button.dataset.status = status;
      await new Promise(window.requestAnimationFrame);
      colors[status] = getComputedStyle(button).color;
    }
    button.dataset.status = original;
    return { tagName: button.tagName, original, colors };
  });
  if (saveIndicator.tagName !== "BUTTON" || saveIndicator.original !== "saved") {
    throw new Error("The Save indicator must be an interactive saved-state button");
  }
  if (new Set(Object.values(saveIndicator.colors)).size !== 3) {
    throw new Error(
      `Saved, retrying, and offline Save colors must be visually distinct: ${JSON.stringify(saveIndicator.colors)}`,
    );
  }
  if (headerOnly) {
    stage("header-gameplay");
    if ((await page.getByText("Development only", { exact: true }).count()) !== 1) {
      throw new Error("Five-tap unlock must immediately expose development-only setup tools");
    }
    await page.evaluate(() => {
      console.error(new Error("Verifier console error"));
      window.dispatchEvent(
        new ErrorEvent("error", {
          message: "Verifier window error",
          error: new Error("Verifier window error"),
        }),
      );
      const rejection = new Event("unhandledrejection");
      Object.defineProperty(rejection, "reason", { value: new Error("Verifier promise error") });
      window.dispatchEvent(rejection);
    });
    await page.getByRole("button", { name: "Open developer menu" }).click();
    await enterDeveloperSection(page, "testing");
    assert.equal(await page.getByRole("button", { name: "Enable dev mode" }).count(), 0);
    assert.equal(
      await page.getByRole("button", { name: "Show undealt role preview" }).isEnabled(),
      true,
    );
    assert.deepEqual(
      await page
        .getByLabel("Application tools")
        .locator("button")
        .evaluateAll((buttons) =>
          buttons.slice(0, 3).map((button) => button.getAttribute("aria-label")),
        ),
      ["Rules", "Undo last action", "Open game log"],
    );
    if ((await page.getByRole("button", { name: /table center shadow/i }).count()) !== 0) {
      throw new Error("The permanent table-center shadow must not expose a Dev setting");
    }
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await enterDeveloperSection(page, "diagnostics");
    await page.getByRole("button", { name: "Console" }).click();
    await page.getByRole("heading", { name: "Console", exact: true }).waitFor();
    for (const message of [
      "Verifier console error",
      "Verifier window error",
      "Verifier promise error",
    ]) {
      await page.getByText(message, { exact: true }).waitFor();
    }
    const consoleGeometry = await page.locator(".error-console-screen").evaluate((screen) => {
      const box = screen.getBoundingClientRect();
      const list = screen.querySelector(".error-console-list");
      return {
        left: box.left,
        top: box.top,
        width: box.width,
        height: box.height,
        viewportWidth: innerWidth,
        viewportHeight: innerHeight,
        documentHeight: document.documentElement.scrollHeight,
        listScrollable:
          list instanceof HTMLElement ? list.scrollHeight >= list.clientHeight : false,
      };
    });
    if (
      Math.abs(consoleGeometry.left) > 1 ||
      Math.abs(consoleGeometry.top) > 1 ||
      Math.abs(consoleGeometry.width - consoleGeometry.viewportWidth) > 1 ||
      Math.abs(consoleGeometry.height - consoleGeometry.viewportHeight) > 1 ||
      consoleGeometry.documentHeight > consoleGeometry.viewportHeight + 1
    ) {
      throw new Error(`Console must fill the fixed viewport: ${JSON.stringify(consoleGeometry)}`);
    }
    await page.getByRole("button", { name: "Clear console" }).click();
    await page.getByText("No errors have been captured.").waitFor();
    await page.getByRole("button", { name: "Rules", exact: true }).click();
    const consoleRules = page.locator("dialog.rules-sketchbook[open]");
    await consoleRules.waitFor();
    await consoleRules.locator(".rs-close").click();
    await page.getByRole("heading", { name: "Console", exact: true }).waitFor();
    await page.getByRole("button", { name: "Back" }).click();
    await setupHeading.waitFor();

    await page.getByRole("button", { name: "Select available players" }).click();
    const availablePlayers = page.getByRole("button", { name: /^Mark UI Player \d+ available$/ });
    if ((await availablePlayers.count()) !== 11) {
      throw new Error("Expected eleven players in the availability picker");
    }
    for (let playerIndex = 0; playerIndex < 11; playerIndex += 1) {
      await availablePlayers.first().click();
    }
    await page.getByRole("button", { name: "Close available players" }).click();
    await page.getByRole("combobox", { name: "Host player" }).click();
    await page.getByRole("option", { name: testNicknames[10], exact: true }).click();
    await page.getByRole("button", { name: "Assign players" }).click();
    const startGame = page.getByRole("button", { name: "Start game" });
    await startGame.waitFor();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Start game" && !button.disabled,
      ),
    );
    if ((await page.getByRole("button", { name: /set up music/i }).count()) !== 0) {
      throw new Error("Music setup must not remain on the game-setup screen");
    }
    const playerSetupActions = page.getByRole("group", { name: "Player setup actions" });
    const actionRowGeometry = await playerSetupActions.getByRole("button").evaluateAll((buttons) =>
      buttons.map((button) => {
        const box = button.getBoundingClientRect();
        return { text: button.textContent?.trim(), top: box.top, left: box.left, right: box.right };
      }),
    );
    if (
      actionRowGeometry.length !== 3 ||
      actionRowGeometry.some(({ top }) => Math.abs(top - actionRowGeometry[0].top) > 1) ||
      actionRowGeometry.some((_, index) =>
        index === 0 ? false : actionRowGeometry[index - 1].right > actionRowGeometry[index].left,
      )
    ) {
      throw new Error(
        `Player setup actions must share one non-overlapping row when labels fit: ${JSON.stringify(actionRowGeometry)}`,
      );
    }
    const wrappedActionGeometry = await playerSetupActions.evaluate((group) => {
      const previousWidth = group.style.width;
      group.style.width = "220px";
      const groupBox = group.getBoundingClientRect();
      const buttons = [...group.querySelectorAll("button")].map((button) => {
        const box = button.getBoundingClientRect();
        return { top: box.top, width: box.width };
      });
      group.style.width = previousWidth;
      return { groupWidth: groupBox.width, buttons };
    });
    const wrappedRows = wrappedActionGeometry.buttons.reduce((rows, button) => {
      const key = Math.round(button.top);
      rows.set(key, [...(rows.get(key) ?? []), button]);
      return rows;
    }, new Map());
    if (
      wrappedRows.size < 2 ||
      [...wrappedRows.values()].some(
        (row) => row.length === 1 && Math.abs(row[0].width - wrappedActionGeometry.groupWidth) > 1,
      )
    ) {
      throw new Error(
        `Wrapped player setup actions must fill singleton rows: ${JSON.stringify(wrappedActionGeometry)}`,
      );
    }
    const firstSeat = page.getByRole("combobox", { name: "Seat 1 player" });
    await page.waitForFunction(
      (button) => button instanceof HTMLButtonElement && button.value !== "",
      await firstSeat.elementHandle(),
    );
    const firstSeatName = await firstSeat.evaluate((button) => button.value);
    await page.getByRole("button", { name: "Clear Seat 1", exact: true }).click();
    if (
      (await firstSeat.evaluate((button) => button.value)) !== "" ||
      (await startGame.isEnabled())
    ) {
      throw new Error("Clearing Seat 1 must empty the seat and disable Start game");
    }
    await firstSeat.click();
    await page.getByRole("option", { name: firstSeatName, exact: true }).click();
    await page.waitForFunction(() =>
      [...document.querySelectorAll("button")].some(
        (button) => button.textContent?.trim() === "Start game" && !button.disabled,
      ),
    );
    const playerControlGeometry = await firstSeat.evaluate((input) => {
      const control = input.closest(".player-combobox-control");
      const clear = control?.querySelector(".player-combobox-clear");
      const chevron = control?.querySelector(".player-combobox-chevron");
      if (
        !(input instanceof HTMLElement) ||
        !(clear instanceof HTMLElement) ||
        !(chevron instanceof HTMLElement)
      ) {
        throw new Error("Expected the player browse button, Clear button, and down arrow");
      }
      const inputBox = input.getBoundingClientRect();
      const clearBox = clear.getBoundingClientRect();
      const chevronBox = chevron.getBoundingClientRect();
      return {
        inputCenterY: inputBox.top + inputBox.height / 2,
        clearCenterY: clearBox.top + clearBox.height / 2,
        chevronCenterY: chevronBox.top + chevronBox.height / 2,
        clearRight: clearBox.right,
        chevronLeft: chevronBox.left,
      };
    });
    if (
      Math.abs(playerControlGeometry.inputCenterY - playerControlGeometry.clearCenterY) > 1 ||
      Math.abs(playerControlGeometry.inputCenterY - playerControlGeometry.chevronCenterY) > 1 ||
      playerControlGeometry.clearRight > playerControlGeometry.chevronLeft
    ) {
      throw new Error(
        `Clear must sit left of a vertically centered arrow: ${JSON.stringify(playerControlGeometry)}`,
      );
    }
    const playerControlsScreenshotPath = screenshotPath.replace(/\.png$/i, "-player-controls.png");
    await page.screenshot({ path: playerControlsScreenshotPath, fullPage: true });

    await page.getByRole("button", { name: "Open developer menu" }).click();
    await enterDeveloperSection(page, "visual");
    if ((await page.getByRole("button", { name: /Day\/night table indication/i }).count()) !== 0) {
      throw new Error("The static Day/night tint must not expose a Dev setting");
    }
    if ((await page.getByRole("button", { name: "Reload music player" }).count()) !== 0) {
      throw new Error("Reload music player must stay inside the music setup submenu");
    }
    const nativeRange = page.getByLabel("Player glow pulse speed", { exact: true });
    const rangeBefore = await nativeRange.inputValue();
    await assertNativeControl(nativeRange, "Developer native range");
    await nativeRange.press("Home");
    await nativeRange.press("ArrowRight");
    const expectedNativeRange = await nativeRange.evaluate((input) =>
      String(Number(input.min) + Number(input.step)),
    );
    if ((await nativeRange.inputValue()) !== expectedNativeRange)
      throw new Error("Native range ArrowRight did not change its value by one step");
    await nativeRange.fill(rangeBefore);
    await page.getByRole("button", { name: "Close developer menu" }).click();
    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "music");
    const musicSetup = page.getByRole("region", { name: "Music player setup" });
    await musicSetup.getByRole("button", { name: "YouTube Music", exact: true }).click();
    await assertSetupMusicSources(page, "youtube");
    await musicSetup.getByRole("button", { name: "Reload music player" }).waitFor();
    if (
      (await musicSetup.getByLabel("Low").count()) !== 0 ||
      (await musicSetup.getByLabel("High").count()) !== 0 ||
      (await musicSetup.getByRole("combobox").count()) !== 0 ||
      (await musicSetup.getByRole("checkbox").count()) !== 0
    ) {
      throw new Error("Music setup must not expose playlist selection or app volume presets");
    }
    await page.screenshot({ path: screenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Close Manage menu" }).click();
    if (await page.getByRole("button", { name: "Hide private info" }).count())
      await page.getByRole("button", { name: "Hide private info" }).click();
    await startGame.click();
    for (let roleIndex = 0; roleIndex < 10; roleIndex += 1) {
      await page
        .getByRole("button", { name: /^Draw role for / })
        .first()
        .click();
    }
    const drawnRoles = page.locator('.role-draw-card .player-role-icon[role="img"]');
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll(".role-draw-card")].length === 10 &&
        [...document.querySelectorAll(".role-draw-card")].every((card) => {
          const roles = card.querySelectorAll('.player-role-icon[role="img"]');
          return roles.length === 1 && Boolean(roles[0].getAttribute("aria-label")?.trim());
        }),
    );
    if ((await drawnRoles.count()) !== 10) {
      throw new Error(
        "Deliberate role giveaway must retain all drawn role artwork under the mask toggle",
      );
    }
    await page.screenshot({
      path: tableScreenshotPath.replace(/\.png$/i, "-role-giveaway.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Begin Mafia planning stage" }).click();
    await page.locator(".game-shell.is-table-cycle-night").waitFor();
    await page.waitForTimeout(620);
    await assertRolePresentation(page, {
      masked: false,
      roleLighting: true,
      phase: "mafia-planning",
    });
    const centerShadowStyle = await page.locator(".table-center").evaluate((center) => {
      const shadow = getComputedStyle(center, "::before");
      return { display: shadow.display, backgroundImage: shadow.backgroundImage };
    });
    if (
      centerShadowStyle.display === "none" ||
      !centerShadowStyle.backgroundImage.includes("radial-gradient")
    ) {
      throw new Error(
        `The permanent table-center shadow is missing: ${JSON.stringify(centerShadowStyle)}`,
      );
    }
    const nightCycleStyle = await assertSupportedTableLighting(page, "Night table lighting");
    const nightCycleScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-night-cycle.png");
    await page.screenshot({ path: nightCycleScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Mafia asleep" }).click();
    await page.getByRole("button", { name: "Begin round zero" }).click();
    await page.locator(".game-shell.is-table-cycle-day").waitFor();
    await page.waitForTimeout(620);
    await page.locator('.save-indicator[data-status="saved"]').waitFor();
    const stateBeforePrivacy = await page.evaluate(() =>
      JSON.stringify(
        JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      ),
    );
    await assertRolePresentation(page, { masked: true, roleLighting: false, phase: "day" });
    await page.screenshot({
      path: tableScreenshotPath.replace(/\.png$/i, "-role-day-masked.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Show private info" }).click();
    await assertRolePresentation(page, { masked: false, roleLighting: false, phase: "day" });
    await page.screenshot({
      path: tableScreenshotPath.replace(/\.png$/i, "-role-day-visible.png"),
      fullPage: true,
    });
    await page.getByRole("button", { name: "Hide private info" }).click();
    await assertRolePresentation(page, { masked: true, roleLighting: false, phase: "day" });
    const stateAfterPrivacy = await page.evaluate(() =>
      JSON.stringify(
        JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      ),
    );
    if (stateAfterPrivacy !== stateBeforePrivacy)
      throw new Error("Daytime mask toggles changed canonical state or event hashes");
    const dayCycleStyle = await assertSupportedTableLighting(page, "Day table lighting");
    const dayCycleScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-day-cycle.png");
    await page.screenshot({ path: dayCycleScreenshotPath, fullPage: true });
    if (verifyVgpuSelection) {
      await page.getByRole("button", { name: "Open developer menu" }).click();
      await enterDeveloperSection(page, "visual");
      if (
        (await page.locator(".app-shell").getAttribute("data-lighting-renderer-requested")) !==
        "vgpu"
      ) {
        await page.getByRole("combobox", { name: "Graphics quality" }).selectOption("balanced");
      }
      await page.getByRole("button", { name: "Close developer menu" }).click();
      await page.waitForFunction(() => {
        const shell = document.querySelector(".app-shell");
        return (
          document.querySelector(".vgpu-table-lighting")?.getAttribute("data-vgpu-ready") ===
            "true" || shell?.getAttribute("data-vgpu-status") === "fallback"
        );
      });
      const rendererState = await assertSupportedTableLighting(page, "WebKit V-GPU selection");
      let fallbackVisible = false;
      if (rendererState.effective === "legacy") {
        await page.getByRole("button", { name: "Open developer menu" }).click();
        await enterDeveloperSection(page, "visual");
        fallbackVisible = await page
          .getByText("V-GPU unavailable — using existing CSS")
          .isVisible();
        await page.getByRole("button", { name: "Close developer menu" }).click();
      }
      if (
        rendererState.requested !== "vgpu" ||
        (rendererState.effective !== "vgpu" &&
          (rendererState.effective !== "legacy" || !fallbackVisible))
      ) {
        throw new Error(
          `WebKit V-GPU selection did not become ready or fall back: ${JSON.stringify({ ...rendererState, fallbackVisible })}`,
        );
      }
    }
    await assertAccessibleControls("live day");
    const keyboardSeat = page.getByRole("button", {
      name: `Nominate ${firstSeatName}`,
      exact: true,
    });
    await assertNativeControl(keyboardSeat, "Live player card");
    const beforeRetiredShortcut = await page.evaluate(
      () =>
        JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state
          .headEventId,
    );
    await page.keyboard.press("f");
    await page.keyboard.press("Shift+F10");
    if ((await page.locator(".table-swipe-menu").count()) !== 0)
      throw new Error("Retired player shortcut opened the custom menu");
    if (
      (await page.evaluate(
        () =>
          JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state
            .headEventId,
      )) !== beforeRetiredShortcut
    )
      throw new Error("Retired F/Shift+F10 mutated canonical state");
    await assertRetiredHorizontalGesture(keyboardSeat, "Live player card");
    await assertCoreTargets("live day");
    await assertCoreLayout("live day");

    // GameUtilityPanels intentionally renders Voting order only after a nomination.
    if (await page.locator(".nomination-panel").count())
      throw new Error("Empty Day must not render Voting order");
    const geometryNominee = page.locator('.seat-anchor[data-seat="1"] .player-seat');
    await geometryNominee.click();
    await page.getByRole("region", { name: "Voting order", exact: true }).waitFor();
    const sidePanelGeometry = await page.evaluate(() => {
      const box = (selector) => {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
        const bounds = element.getBoundingClientRect();
        return {
          left: bounds.left,
          right: bounds.right,
          top: bounds.top,
          bottom: bounds.bottom,
          width: bounds.width,
          height: bounds.height,
        };
      };
      const style = (selector) => {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
        const computed = getComputedStyle(element);
        return {
          borderTopLeftRadius: Number.parseFloat(computed.borderTopLeftRadius),
          borderTopRightRadius: Number.parseFloat(computed.borderTopRightRadius),
          borderLeftWidth: Number.parseFloat(computed.borderLeftWidth),
          borderRightWidth: Number.parseFloat(computed.borderRightWidth),
          borderTopWidth: Number.parseFloat(computed.borderTopWidth),
          borderBottomWidth: Number.parseFloat(computed.borderBottomWidth),
        };
      };
      const rail = document.querySelector(".live-side-panel.has-live-utilities");
      if (!(rail instanceof HTMLElement)) throw new Error("Missing unified live side panel");
      return {
        main: box(".table-workspace"),
        rail: box(".live-side-panel.has-live-utilities"),
        inset: parseFloat(getComputedStyle(rail).getPropertyValue("--rail-inset")),
        timerSection: box('.utility-panel-section[data-panel="timer"]'),
        votingSection: box('.utility-panel-section[data-panel="voting"]'),
        timer: box(".timer-panel"),
        voting: box(".nomination-panel"),
        music: box(".live-side-panel .youtube-dock"),
        railStyle: style(".live-side-panel.has-live-utilities"),
        votingStyle: style('.utility-panel-section[data-panel="voting"]'),
        musicStyle: style(".live-side-panel .youtube-dock"),
        handles: [...rail.querySelectorAll(".panel-swipe-handle")].map((element) => {
          const bounds = element.getBoundingClientRect();
          return { width: bounds.width, height: bounds.height };
        }),
        viewportWidth: innerWidth,
        documentHeight: document.documentElement.scrollHeight,
        viewportHeight: innerHeight,
      };
    });
    const near = (actual, expected, tolerance = 1) => Math.abs(actual - expected) <= tolerance;
    const railContent = {
      left: sidePanelGeometry.rail.left + sidePanelGeometry.railStyle.borderLeftWidth,
      right: sidePanelGeometry.rail.right - sidePanelGeometry.railStyle.borderRightWidth,
      top: sidePanelGeometry.rail.top + sidePanelGeometry.railStyle.borderTopWidth,
      bottom: sidePanelGeometry.rail.bottom - sidePanelGeometry.railStyle.borderBottomWidth,
      width:
        sidePanelGeometry.rail.width -
        sidePanelGeometry.railStyle.borderLeftWidth -
        sidePanelGeometry.railStyle.borderRightWidth,
    };
    const expectedSidePanelGeometry =
      sidePanelGeometry.viewportWidth >= 1160
        ? { edge: 14, mainWidth: 918, gap: 14, railWidth: 406 }
        : { edge: 7, mainWidth: sidePanelGeometry.viewportWidth - 356, gap: 7, railWidth: 335 };
    if (
      !near(sidePanelGeometry.main.left, expectedSidePanelGeometry.edge) ||
      !near(sidePanelGeometry.main.width, expectedSidePanelGeometry.mainWidth) ||
      !near(
        sidePanelGeometry.rail.left - sidePanelGeometry.main.right,
        expectedSidePanelGeometry.gap,
      ) ||
      !near(sidePanelGeometry.rail.width, expectedSidePanelGeometry.railWidth) ||
      !near(
        sidePanelGeometry.viewportWidth - sidePanelGeometry.rail.right,
        expectedSidePanelGeometry.edge,
      )
    ) {
      throw new Error(
        `Unified side-panel geometry violates its approved viewport contract: ${JSON.stringify({
          expectedSidePanelGeometry,
          sidePanelGeometry,
        })}`,
      );
    }
    if (
      sidePanelGeometry.inset < 7 ||
      !near(sidePanelGeometry.timer.top - railContent.top, sidePanelGeometry.inset) ||
      !near(sidePanelGeometry.timer.left - railContent.left, sidePanelGeometry.inset) ||
      !near(railContent.right - sidePanelGeometry.timer.right, sidePanelGeometry.inset) ||
      !near(sidePanelGeometry.voting.left - railContent.left, sidePanelGeometry.inset) ||
      !near(railContent.right - sidePanelGeometry.voting.right, sidePanelGeometry.inset) ||
      !near(sidePanelGeometry.music.width, railContent.width)
    ) {
      throw new Error(
        `Integrated pane widths violate the utility-inset/music-flush contract: ${JSON.stringify(
          sidePanelGeometry,
        )}`,
      );
    }
    if (
      !near(sidePanelGeometry.music.left, railContent.left, 0.1) ||
      !near(sidePanelGeometry.music.right, railContent.right, 0.1) ||
      !near(sidePanelGeometry.music.bottom, railContent.bottom, 0.1)
    ) {
      throw new Error(`Music must meet the pane edges: ${JSON.stringify(sidePanelGeometry)}`);
    }
    if (
      sidePanelGeometry.musicStyle.borderLeftWidth !== 0 ||
      sidePanelGeometry.musicStyle.borderRightWidth !== 0 ||
      sidePanelGeometry.musicStyle.borderBottomWidth !== 0
    ) {
      throw new Error(
        `Pane edge radii and music chrome are not integrated: ${JSON.stringify(sidePanelGeometry)}`,
      );
    }
    if (
      sidePanelGeometry.votingStyle.borderTopWidth !== 0 ||
      sidePanelGeometry.votingSection.top <= sidePanelGeometry.timerSection.bottom ||
      sidePanelGeometry.votingSection.bottom > sidePanelGeometry.music.top + 1
    ) {
      throw new Error(
        `Voting must fit between the timer actions and music without a border: ${JSON.stringify(
          sidePanelGeometry,
        )}`,
      );
    }
    if (
      sidePanelGeometry.handles.length !== 1 ||
      sidePanelGeometry.handles.some(({ width, height }) => width < 44 || height < 44)
    ) {
      throw new Error(
        `Panel swipe handles are not touch-sized: ${JSON.stringify(sidePanelGeometry)}`,
      );
    }
    if (sidePanelGeometry.documentHeight > sidePanelGeometry.viewportHeight + 1) {
      throw new Error(
        `Music is not pinned inside a non-scrolling rail: ${JSON.stringify(sidePanelGeometry)}`,
      );
    }

    const timerHome = await page.locator(".timer-panel").boundingBox();
    await verifySidebar(timerHome, 1);
    await page.getByRole("region", { name: "Timer controls" }).waitFor();
    await page.getByRole("region", { name: "Voting order" }).waitFor();

    const musicHandle = page.getByRole("button", { name: "Music player panel handle" });
    const playerNodeId = await page.locator(".youtube-player-video").evaluate((player) => {
      player.dataset.verifierNode = crypto.randomUUID();
      return player.dataset.verifierNode;
    });
    await page.screenshot({ path: sidePanelScreenshotPath, fullPage: true });
    await geometryNominee.click();
    if (await page.locator(".nomination-panel").count())
      throw new Error("Removing the sole nomination must remove Voting order");
    if (hardeningOnly) {
      stage("hardening-ballot");
      // The matrix must reach live ballot controls; the rail geometry alone is insufficient.
      const currentName = await page.locator(".player-seat.is-current .seat-name").innerText();
      await page.getByRole("button", { name: `Nominate ${currentName}`, exact: true }).click();
      await page.getByRole("button", { name: "Next player" }).click();
      const otherName = await page.locator(".player-seat.is-current .seat-name").innerText();
      await page.getByRole("button", { name: `Nominate ${otherName}`, exact: true }).click();
      while (await page.getByRole("button", { name: "Next player" }).count()) {
        await page.getByRole("button", { name: "Next player" }).click();
      }
      await page.getByRole("button", { name: "Begin voting" }).click();
      await assertVoteCountTypography(page);
      await assertAccessibleControls("Matrix ballot");
      await assertCoreTargets("Matrix ballot");
      await verifySidebar(timerHome, 2);
      await checkAction("Next candidate");
      const voteGeometry = await page.locator(".table-vote-center").evaluate(async (center) => {
        await document.fonts.ready;
        const board = center.closest(".table-workspace").getBoundingClientRect();
        const advance = document
          .querySelector(".live-side-panel .timer-advance button")
          .getBoundingClientRect();
        const measure = () => {
          const count = center.querySelector(".game-details").getBoundingClientRect();
          return {
            count: count.toJSON(),
            inside:
              count.left >= board.left &&
              count.right <= board.right &&
              count.top >= board.top &&
              count.bottom <= board.bottom,
            gap: Math.max(
              advance.left - count.right,
              count.left - advance.right,
              advance.top - count.bottom,
              count.top - advance.bottom,
            ),
          };
        };
        const identity = center.querySelector(".table-player-name");
        const original = identity.textContent;
        try {
          const normal = measure();
          // Exercise the permitted three-line identity, not a randomly short drawn name.
          identity.textContent = "A candidate with a longer display name";
          return [normal, measure()];
        } finally {
          identity.textContent = original;
        }
      });
      if (voteGeometry.some(({ inside, gap }) => !inside || gap < 4)) {
        await page.screenshot({
          path: tableScreenshotPath.replace(/\.png$/i, "-count-overlap.png"),
        });
        const settledGeometry = await page
          .locator(".table-vote-center")
          .evaluate(async (center) => {
            await document.fonts.ready;
            await Promise.all(
              document
                .getAnimations()
                .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
                .map((animation) => animation.finished.catch(() => undefined)),
            );
            const count = center.querySelector(".game-details").getBoundingClientRect();
            const advance = document
              .querySelector(".live-side-panel .timer-advance button")
              .getBoundingClientRect();
            return {
              count: count.toJSON(),
              advance: advance.toJSON(),
              text: center.textContent,
              transform: getComputedStyle(center).transform,
              rootFont: getComputedStyle(document.documentElement).fontSize,
              zoom: getComputedStyle(document.documentElement).zoom,
            };
          });
        console.log(
          "Count overlap after fonts/transitions settled:",
          JSON.stringify(settledGeometry),
        );
        throw new Error(
          `Voting count is obscured by the next action: ${JSON.stringify(voteGeometry)}`,
        );
      }
      await page.screenshot({
        path: tableScreenshotPath.replace(/\.png$/i, "-ballot-before-layout.png"),
        fullPage: true,
      });
      const ballotSelectors = coreTargetSelectors.filter(
        (selector) => selector !== ".live-music-controls button",
      );
      await assertCoreLayout("Matrix ballot", ballotSelectors);
      if (viewportWidth === 1000) {
        const utilities = page.locator(".live-side-panel .nomination-panel ol");
        const scroll = await utilities.evaluate((panel) => {
          panel.scrollTop = panel.scrollHeight;
          const bounds = panel.getBoundingClientRect();
          const last = panel.querySelector("li:last-child").getBoundingClientRect();
          return {
            scrolled: panel.scrollTop,
            content: panel.scrollHeight,
            height: panel.clientHeight,
            lastVisible: last.top >= bounds.top - 1 && last.bottom <= bounds.bottom + 1,
          };
        });
        if (!scroll.lastVisible || (scroll.content > scroll.height + 1 && scroll.scrolled <= 0)) {
          throw new Error(`Voting order cannot reach the last nominee: ${JSON.stringify(scroll)}`);
        }
        await assertCoreLayout("Matrix compact final nominee/footer", [
          ".nomination-panel li:last-child .nomination-row-target",
          ".live-side-panel .timer-advance button",
          ".timer-panel button",
          ".live-music-controls button",
        ]);
        await utilities.evaluate((panel) => {
          panel.scrollTop = 0;
        });
      } else {
        await assertCoreLayout("Matrix ballot");
      }
      const order = page.getByRole("region", { name: "Voting order" });
      const candidates = order.getByRole("button");
      if ((await candidates.count()) !== 2) throw new Error("Expected two selectable nominees");
      const first = await candidates.nth(0).getAttribute("aria-label");
      const last = await candidates.nth(1).getAttribute("aria-label");
      const snapshot = () =>
        page.evaluate(
          () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
        );
      const beforeNavigation = await snapshot();
      const [firstCandidateSeat] = beforeNavigation.game.turnOrder;
      await assertNativeControl(candidates.nth(0), "First nominee");
      await page.keyboard.press("Enter");
      if ((await candidates.nth(0).getAttribute("aria-pressed")) !== "true") {
        throw new Error("Keyboard nominee selection did not set a non-color pressed state");
      }
      await checkAction("Next candidate");
      await expect(liveAdvance.getByRole("button", { name: "Next candidate" })).toBeEnabled();
      const afterNavigation = await snapshot();
      const navigationEvents = afterNavigation.events.slice(beforeNavigation.events.length);
      if (
        navigationEvents.length !== 1 ||
        navigationEvents[0].type !== "voting.candidate-selected" ||
        JSON.stringify(afterNavigation.game.voteAssignments) !==
          JSON.stringify(beforeNavigation.game.voteAssignments)
      ) {
        throw new Error(
          `Nominee navigation changed allocations or skipped canonical selection: ${JSON.stringify(navigationEvents)}`,
        );
      }
      assertCanonicalState(afterNavigation);
      const voterSeat = await page
        .locator(".player-seat:not(.is-inactive)")
        .first()
        .evaluate((card) => card.closest("[data-seat]")?.getAttribute("data-seat"));
      if (voterSeat === undefined || voterSeat === null)
        throw new Error("No eligible matrix voter");
      const voter = page.locator(`.seat-anchor[data-seat="${voterSeat}"] .player-seat`);
      const voterName = await voter.locator(".seat-name").innerText();
      await assertNativeControl(voter, "Ballot voter");
      await page.keyboard.press("Enter");
      await page
        .getByRole("button", { name: new RegExp(`^${voterName} voted for seat `) })
        .waitFor();
      if (!(await voter.getAttribute("aria-label"))?.includes("voted for seat")) {
        throw new Error(
          `Keyboard ballot selection has no explicit voter status: ${await voter.getAttribute("aria-label")}`,
        );
      }
      await voter.click();
      if (!(await voter.getAttribute("aria-label"))?.startsWith("Vote as ")) {
        throw new Error("Tapping selected voter did not remove the assignment");
      }
      await candidates.nth(1).click();
      await checkAction("Finish voting");
      const finish = liveAdvance.getByRole("button", { name: "Finish voting" });
      if (!(await finish.isEnabled()))
        throw new Error("Deliberate last nominee selection did not fill the remainder");
      await voter.click();
      const removedAssignment = await snapshot();
      if (Object.hasOwn(removedAssignment.game.voteAssignments, voterSeat))
        throw new Error("Removed remainder assignment survived");
      await assertBallotFinishAvailability(removedAssignment, "Matrix removed remainder");
      await page.locator('.save-indicator[data-status="saved"]').waitFor();
      await page.reload();
      await page.getByRole("status", { name: "Voting candidate" }).waitFor();
      const reloadedAssignment = await snapshot();
      if (Object.hasOwn(reloadedAssignment.game.voteAssignments, voterSeat))
        throw new Error("Refresh silently refilled a removed voter");
      await assertBallotFinishAvailability(reloadedAssignment, "Matrix restored partial ballot");
      const reloadedOrder = page.getByRole("region", { name: "Voting order" });
      await reloadedOrder
        .getByRole("button", { name: new RegExp(`^#${firstCandidateSeat} `) })
        .click();
      const ballotVoter = page.locator(`.seat-anchor[data-seat="${voterSeat}"] .player-seat`);
      await ballotVoter.click();
      await checkAction("Finish voting");
      if (!(await finish.isEnabled()))
        throw new Error("Corrected earlier nominee ballot is incomplete");
      await assertAccessibleControls("Matrix corrected ballot");
      await assertCoreTargets("Matrix corrected ballot");
      await assertCoreLayout(
        "Matrix corrected ballot",
        viewportWidth === 1000 ? ballotSelectors : coreTargetSelectors,
      );
      await page.screenshot({
        path: tableScreenshotPath.replace(/\.png$/i, "-corrected-ballot.png"),
        fullPage: true,
      });
      const beforeFinish = await snapshot();
      if (beforeFinish.game.phase !== "voting")
        throw new Error("Nominee jump implied voting completion");
      await page.getByRole("button", { name: "Open Manage menu" }).click();
      await enterManageSection(page, "details");
      await page.locator("#manage-menu-drawer select").selectOption("ru");
      await page.locator('html[lang="ru"]').waitFor();
      await page.locator(".game-shell.phase-voting").waitFor();
      if (JSON.stringify(await snapshot()) !== JSON.stringify(beforeFinish)) {
        throw new Error("Club language change mutated the canonical ballot");
      }
      await page.locator(".manage-toolbar-button").click();
      await assertCoreTargets("Matrix Russian ballot");
      await assertCoreLayout(
        "Matrix Russian ballot",
        viewportWidth === 1000 ? ballotSelectors : coreTargetSelectors,
      );
      await page.screenshot({
        path: tableScreenshotPath.replace(/\.png$/i, "-russian-ballot.png"),
        fullPage: true,
      });
      await page.locator(".manage-toolbar-button").click();
      await enterManageSection(page, "details", "ru");
      await page.locator("#manage-menu-drawer select").selectOption("en");
      await page.locator('html[lang="en"]').waitFor();
      await page.getByRole("button", { name: "Close Manage menu" }).click();
      if (JSON.stringify(await snapshot()) !== JSON.stringify(beforeFinish)) {
        throw new Error("Switching back to English mutated the canonical ballot");
      }
      await page.emulateMedia({ reducedMotion: "reduce" });
      const motion = await page
        .locator(".nomination-panel li.is-voting-highlight")
        .evaluate((item) => ({
          item: getComputedStyle(item).animationName,
          halo: getComputedStyle(item, "::after").animationName,
        }));
      if (motion.item !== "none" || motion.halo !== "none") {
        throw new Error(
          `Reduced motion still animates the selected nominee: ${JSON.stringify(motion)}`,
        );
      }
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await assertNativeControl(finish, "Finish voting");
      await page.keyboard.press("Enter");
      if ((await snapshot()).game.phase === "voting")
        throw new Error("Finish voting did not resolve the corrected ballot");
      console.log(
        `Matrix ballot correction: PASS (${browserName} ${viewportWidth}x${viewportHeight}, ${first}, ${last})`,
      );
      if (await page.getByRole("button", { name: "Hide private info" }).count()) {
        await page.getByRole("button", { name: "Hide private info" }).click();
      }
      const previewPhase = (await snapshot()).game.phase;
      await assertRolePresentation(page, {
        masked: true,
        roleLighting: false,
        phase: previewPhase,
      });
      const previewBefore = JSON.stringify(await snapshot());
      const previewDay = assertCanonicalState(await snapshot()).find(
        ({ entry, after }) => entry.phaseBefore !== "day" && after.phase === "day",
      );
      if (!previewDay) throw new Error("Matrix preview lacks a canonical Day boundary");
      await page.getByRole("button", { name: "Open game log" }).click();
      await page
        .getByRole("button", {
          name: `Preview state after log #${previewDay.entry.sequence}`,
          exact: true,
        })
        .click();
      await page.getByRole("heading", { name: /preview/i }).waitFor();
      if (
        await page
          .locator(".table-advance button")
          .filter({ hasText: /Finish voting|Finish the game/ })
          .count()
      ) {
        throw new Error("Preview exposed a live Finish action");
      }
      await assertReadOnlyToolbar(page);
      await page.locator(".game-shell.is-history-preview.phase-day").waitFor();
      await assertRolePresentation(page, {
        masked: true,
        roleLighting: false,
        phase: "day",
      });
      await page.screenshot({
        path: tableScreenshotPath.replace(/\.png$/i, "-read-only-preview.png"),
        fullPage: true,
      });
      await page.getByRole("button", { name: "Exit preview" }).click();
      if (JSON.stringify(await snapshot()) !== previewBefore)
        throw new Error("Read-only preview changed canonical state");
      console.log(
        `Matrix preview/privacy/reduced motion: PASS (${browserName} ${viewportWidth}x${viewportHeight})`,
      );
      // A rooted near-win is only a precondition: the winning shot, Undo and Finish
      // below must all be real host actions (never a fixture-injected outcome).
      await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
      const targetSeat = await page.evaluate(async () => {
        const key = "mafia-dashboard.game-session.v5";
        const envelope = JSON.parse(localStorage.getItem(key));
        const game = structuredClone(envelope.current.state.initialGame.game);
        const citizens = game.players.filter((player) => player.team === "red");
        if (
          citizens.length !== 7 ||
          game.players.filter((player) => player.team === "black").length !== 3
        ) {
          throw new Error("Near-win fixture needs the ten-player 7:3 draw");
        }
        const victim = citizens.find((player) => player.role === "citizen");
        if (victim === undefined)
          throw new Error("Near-win fixture needs an active citizen target");
        const retained = new Set([
          victim.seat,
          ...citizens
            .filter((player) => player.seat !== victim.seat)
            .slice(0, 3)
            .map((player) => player.seat),
        ]);
        game.players = game.players.map((player) =>
          player.team === "red" && !retained.has(player.seat)
            ? { ...player, status: "eliminated" }
            : player,
        );
        game.phase = "night-mafia";
        game.day = 2;
        game.completedGameNights = game.day;
        game.currentTurnIndex = 0;
        game.winner = null;
        game.shotAssignments = {};
        game.voteAssignments = {};
        game.nominations = [];
        await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
        envelope.current.state.resetReturnEventId = null;
        envelope.current.results = null;
        envelope.outbox = [];
        envelope.failed = false;
        localStorage.setItem(key, JSON.stringify(envelope));
        return victim.seat;
      });
      await page.goto(browserAppUrl, { waitUntil: "networkidle" });
      if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0) {
        await page.locator(".club-playing-card:not(.new-club-card)").first().click();
      }
      await page.locator(".game-shell.phase-night-mafia").waitFor();
      for (const mask of ["Show private info", "Hide private info"]) {
        const toggle = page.getByRole("button", { name: mask });
        if (await toggle.count()) await toggle.click();
        await assertRolePresentation(page, {
          masked: false,
          roleLighting: true,
          phase: "night-mafia",
        });
      }
      const threeShooterEnvelope = await page.evaluate(() =>
        localStorage.getItem("mafia-dashboard.game-session.v5"),
      );
      if (threeShooterEnvelope === null) throw new Error("Missing rooted three-shooter state");
      for (const remaining of [2, 1]) {
        await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
        await page.evaluate(
          async ({ raw, remaining }) => {
            const envelope = JSON.parse(raw);
            const game = structuredClone(envelope.current.state.initialGame.game);
            const shooters = game.players.filter((player) => player.team === "black");
            if (shooters.length !== 3)
              throw new Error("Reduced-shooter fixture needs three original Mafia");
            const eliminated = new Set(shooters.slice(remaining).map((player) => player.seat));
            game.players = game.players.map((player) =>
              eliminated.has(player.seat) ? { ...player, status: "eliminated" } : player,
            );
            await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
            envelope.outbox = [];
            envelope.failed = false;
            localStorage.setItem("mafia-dashboard.game-session.v5", JSON.stringify(envelope));
          },
          { raw: threeShooterEnvelope, remaining },
        );
        await page.goto(browserAppUrl, { waitUntil: "networkidle" });
        if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
          await page.locator(".club-playing-card:not(.new-club-card)").first().click();
        await page.locator(".game-shell.phase-night-mafia").waitFor();
        const reducedButtons = page.locator(".seat-actions .shooter-button");
        if ((await reducedButtons.count()) !== remaining * 10)
          throw new Error(`Expected ${remaining} shooter controls per target`);
        await assertCoreTargets(`Matrix ${remaining}-shooter night`);
        await assertCoreLayout(`Matrix ${remaining}-shooter night`);
        await page.screenshot({
          path: tableScreenshotPath.replace(/\.png$/i, `-night-${remaining}-shooters.png`),
          fullPage: true,
        });
        console.log(
          `Matrix ${remaining}-shooter night layout: PASS (${browserName} ${viewportWidth}x${viewportHeight})`,
        );
      }
      await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
      await page.evaluate(
        (raw) => localStorage.setItem("mafia-dashboard.game-session.v5", raw),
        threeShooterEnvelope,
      );
      await page.goto(browserAppUrl, { waitUntil: "networkidle" });
      if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
        await page.locator(".club-playing-card:not(.new-club-card)").first().click();
      await page.locator(".game-shell.phase-night-mafia").waitFor();
      await assertAccessibleControls("Matrix deciding night");
      if ((await page.locator(".seat-actions .shooter-button").count()) !== 30)
        throw new Error("Restored deciding night did not expose three shooters per target");
      await page.screenshot({
        path: tableScreenshotPath.replace(/\.png$/i, "-night-shooters.png"),
        fullPage: true,
      });
      await assertCoreTargets("Matrix deciding night action");
      await assertCoreLayout("Matrix deciding night action");
      const individualShot = page
        .locator(`.seat-anchor[data-seat="${targetSeat}"] .shooter-button`)
        .first();
      await individualShot.click();
      if ((await individualShot.getAttribute("aria-pressed")) !== "true")
        throw new Error("Individual shooter target did not indicate selection");
      await individualShot.click();
      if ((await individualShot.getAttribute("aria-pressed")) !== "false")
        throw new Error("Individual shooter target did not clear selection");
      const nearWin = await snapshot();
      const shoot = async () => {
        await page.locator(`.seat-anchor[data-seat="${targetSeat}"] .player-seat`).click();
        await page.getByRole("button", { name: "Evaluate Mafia shots" }).click();
        await page.locator(".game-shell.phase-night-mafia-result").waitFor();
        await page.getByRole("button", { name: "Continue night" }).click();
        await page.locator(".game-shell.phase-finished").waitFor();
        const result = await snapshot();
        if (result.game.winner !== "black" || result.events.length <= nearWin.events.length) {
          throw new Error("The deciding night action did not produce a canonical black win");
        }
        await page.screenshot({
          path: tableScreenshotPath.replace(/\.png$/i, "-night-win.png"),
          fullPage: true,
        });
      };
      await shoot();
      stage("hardening-outcome");
      // Animated departure is covered by the privacy journey; measure settled input targets here.
      await page.waitForFunction(
        () => document.querySelector(".player-seat[data-player-exit]") === null,
      );
      await assertAccessibleControls("Matrix pending outcome");
      await assertCoreTargets("Matrix pending outcome");
      await assertCoreLayout("Matrix pending outcome");
      const undo = page.getByRole("button", { name: /^Undo last action/ });
      if (!(await undo.isEnabled())) throw new Error("Winning action prematurely locked Undo");
      await assertNativeControl(undo, "Pending outcome Undo");
      await page.keyboard.press("Enter");
      await page.locator(".game-shell.phase-night-mafia-result").waitFor();
      if ((await snapshot()).game.winner !== null)
        throw new Error("Undo did not retract the night win");
      await page.getByRole("button", { name: "Continue night" }).click();
      await page.locator(".game-shell.phase-finished").waitFor();
      if ((await snapshot()).game.winner !== "black")
        throw new Error("Repeating the decisive Continue did not restore the win");
      console.log(
        "Matrix finish controls",
        JSON.stringify(await page.locator(".table-advance button").allTextContents()),
        JSON.stringify(await page.locator(".save-indicator").getAttribute("data-status")),
      );
      const finishGame = page.getByRole("button", { name: "Finish the game" });
      await assertNativeControl(finishGame, "Finish game");
      const completionAttempts = [];
      let completedGameId = null;
      await page.route("**/api/game-sessions/**", async (route) => {
        const request = route.request();
        if (request.method() !== "PUT") return route.fallback();
        const mutation = request.postDataJSON();
        if (mutation.results === null) return route.fallback();
        completedGameId = new URL(request.url()).pathname.split("/").at(-1);
        completionAttempts.push(mutation);
        if (completionAttempts.length !== 1) return route.fallback();
        await fulfillMock(route, {
          status: 400,
          contentType: "application/json",
          body: JSON.stringify({ error: "Verifier rejected first completion snapshot" }),
        });
      });
      await page.keyboard.press("Enter");
      const blockedSave = page.getByRole("button", { name: /^Save blocked ·/ });
      await blockedSave.waitFor();
      if (await undo.isEnabled()) throw new Error("Rejected Finish did not lock Undo");
      if (await page.getByRole("button", { name: "Game upload blocked" }).isEnabled())
        throw new Error("Rejected Finish still permits completion");
      const blockedEnvelope = await page.evaluate(() =>
        JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")),
      );
      if (
        blockedEnvelope.current.results?.winner !== "black" ||
        blockedEnvelope.outbox.length !== 1 ||
        blockedEnvelope.current.state.events.filter(({ type }) => type === "game.completed")
          .length !== 1
      )
        throw new Error(
          "Rejected completion did not retain one terminal event and pending snapshot",
        );
      await page.getByRole("button", { name: "Open game log" }).click();
      await page.getByRole("button", { name: "Preview state after log #1" }).click();
      if (await page.getByRole("button", { name: "Reset game to this state" }).isEnabled())
        throw new Error("Rejected Finish permitted a destructive Reset");
      await page.getByRole("button", { name: "Exit preview" }).click();
      await blockedSave.click();
      await page.getByRole("heading", { name: "Select players", exact: true }).waitFor();
      if (
        completionAttempts.length !== 2 ||
        new Set(completionAttempts.map(({ mutationId }) => mutationId)).size !== 1
      )
        throw new Error("Retry did not reuse exactly one completion mutation");
      const completedSession = mockSessions.get(completedGameId);
      if (
        completedSession?.results?.winner !== "black" ||
        completedSession.state.events.filter(({ type }) => type === "game.completed").length !== 1
      )
        throw new Error("Retry did not persist exactly one completed result and event");
      if (
        (await page.evaluate(() => localStorage.getItem("mafia-dashboard.game-session.v5"))) !==
        null
      )
        throw new Error("Acknowledged completion left local game state behind");
      console.log(
        `Matrix rejected Finish, locked Undo/Reset, retry: PASS (${browserName} ${viewportWidth}x${viewportHeight})`,
      );
      console.log(
        `Matrix night outcome, Undo, repeat, Finish: PASS (${browserName} ${viewportWidth}x${viewportHeight}; target ${targetSeat})`,
      );
      assertNoPageErrors();
      console.log(
        `UI hardening verification: PASS (${viewportWidth}x${viewportHeight}, ${browserName})`,
      );
      stage("complete");
      await browser.close();
      process.exit(0);
    }
    await musicHandle.dispatchEvent("touchstart", {
      touches: [{ identifier: 4, clientX: 100, clientY: 100 }],
    });
    await musicHandle.dispatchEvent("touchend", {
      changedTouches: [{ identifier: 4, clientX: 102, clientY: 35 }],
    });
    await page.locator(".youtube-dock.is-expanded").waitFor();
    await musicHandle.dispatchEvent("touchstart", {
      touches: [{ identifier: 5, clientX: 100, clientY: 35 }],
    });
    await musicHandle.dispatchEvent("touchend", {
      changedTouches: [{ identifier: 5, clientX: 102, clientY: 100 }],
    });
    await page.locator(".youtube-dock:not(.is-expanded)").waitFor();
    const playerNodeAfterGestures = await page
      .locator(".youtube-player-video")
      .getAttribute("data-verifier-node");
    if (playerNodeAfterGestures !== playerNodeId) {
      throw new Error("Panel gestures remounted the persistent music player");
    }

    stage("glass-rail");
    await page.locator(".glass-surface.live-side-panel.has-live-utilities").waitFor();
    await page.waitForFunction(
      () =>
        !["initializing", "inactive"].includes(
          document.querySelector(".app-shell")?.getAttribute("data-glass-status"),
        ),
    );
    const glassEvidence = await page.evaluate(() => {
      const rail = document.querySelector(".live-side-panel.has-live-utilities");
      const surface = rail;
      if (!(surface instanceof HTMLElement)) throw new Error("Live rail glass surface is missing");
      const style = getComputedStyle(surface);
      const computedFilter = style.backdropFilter || style.webkitBackdropFilter || "";
      const filterReference = computedFilter.match(/url\((?:["']?)([^"')]+)(?:["']?)\)/)?.[1];
      const encodedFilterId = filterReference?.slice(filterReference.lastIndexOf("#") + 1);
      const filterId = encodedFilterId ? decodeURIComponent(encodedFilterId) : null;
      const matchingFilter = filterId === null ? null : document.getElementById(filterId);
      const filterBelongsToRail =
        rail instanceof HTMLElement &&
        matchingFilter?.namespaceURI === "http://www.w3.org/2000/svg" &&
        matchingFilter.localName === "filter" &&
        rail.contains(matchingFilter);
      const railBounds = rail?.getBoundingClientRect();
      const visible = (selector) => {
        const element = document.querySelector(selector);
        if (!(element instanceof HTMLElement)) return false;
        const bounds = element.getBoundingClientRect();
        return (
          bounds.width > 0 && bounds.height > 0 && getComputedStyle(element).display !== "none"
        );
      };
      return {
        mode: surface.className,
        computedFilter,
        filterId,
        matchingFilterId: filterBelongsToRail ? matchingFilter.id : null,
        playerNode: document
          .querySelector(".youtube-player-video")
          ?.getAttribute("data-verifier-node"),
        rail: railBounds
          ? {
              left: railBounds.left,
              top: railBounds.top,
              width: railBounds.width,
              height: railBounds.height,
            }
          : null,
        timerVisible: visible(".timer-panel"),
        votingVisible: visible(".nomination-panel"),
        musicVisible: visible(".youtube-dock"),
      };
    });
    if (
      !glassEvidence.mode.includes("glass-surface") ||
      glassEvidence.playerNode !== playerNodeId ||
      glassEvidence.rail === null ||
      !near(glassEvidence.rail.left, sidePanelGeometry.rail.left) ||
      !near(glassEvidence.rail.top, sidePanelGeometry.rail.top) ||
      !near(glassEvidence.rail.width, sidePanelGeometry.rail.width) ||
      !near(glassEvidence.rail.height, sidePanelGeometry.rail.height) ||
      !glassEvidence.timerVisible ||
      glassEvidence.votingVisible ||
      !glassEvidence.musicVisible
    ) {
      throw new Error(`Live glass rail is invalid: ${JSON.stringify(glassEvidence)}`);
    }
    assertRailMaterial(await readRailMaterial());
    await page.screenshot({ path: glassScreenshotPath, fullPage: true });

    const durableBeforePreview = await page.evaluate(() =>
      localStorage.getItem("mafia-dashboard.game-session.v5"),
    );
    const persistedCheckpoint = JSON.parse(durableBeforePreview ?? "null");
    const replayFrames = assertCanonicalState(persistedCheckpoint.current.state);
    const rootFrame = replayFrames.find(({ entry }) => entry.parentEventId === null);
    const dayFrame = replayFrames.find(
      ({ entry, after }) => entry.phaseBefore !== "day" && after.phase === "day" && after.day === 1,
    );
    if (rootFrame === undefined || dayFrame === undefined)
      throw new Error("Preview requires a canonical root and Day 1 boundary");
    const rootCheckpoint = rootFrame.entry;
    const dayCheckpoint = dayFrame.entry;
    if (rootCheckpoint?.phaseAfter !== "mafia-planning" || dayCheckpoint?.phaseAfter !== "day") {
      throw new Error("Opening preview boundaries must preserve Mafia planning and Day semantics");
    }
    const timeline = buildTimeline(replayFrames, englishTimelineText);
    const rootMarker = timeline.markers.find(({ eventId }) => eventId === rootCheckpoint.id);
    const dayMarker = timeline.markers.find(({ eventId }) => eventId === dayCheckpoint.id);
    if (!rootMarker || !dayMarker)
      throw new Error("Canonical preview boundaries lack semantic timeline markers");
    stage("history-preview");
    await page.getByRole("button", { name: "Open game log" }).click();
    await page
      .getByRole("button", {
        name: `Preview state after log #${rootCheckpoint.sequence}`,
        exact: true,
      })
      .click();
    await page.getByRole("heading", { name: /preview/i }).waitFor();
    await page.locator(`.game-shell.phase-${rootFrame.after.phase}`).waitFor();
    const previewActions = await page
      .locator("main button:not([disabled]):visible")
      .allTextContents();
    assert.deepEqual(
      previewActions.map((text) => text.trim()),
      ["Table", "Ledger", "Exit preview", "Reset game to this state"],
      "Read-only Preview must allow switching views, Exit and Reset, but no gameplay actions",
    );
    await page.getByRole("region", { name: "Timer controls" }).waitFor();
    if (await page.getByRole("region", { name: "Voting order" }).count())
      throw new Error("Night-root preview exposed a stale daytime voting panel");
    const previewTools = await assertReadOnlyToolbar(page);
    await previewTools.getByRole("button", { name: "Rules", exact: true }).click();
    const previewRules = page.locator("dialog.rules-sketchbook[open]");
    await previewRules.waitFor();
    await previewRules.locator(".rs-close").click();
    await page.getByRole("heading", { name: /preview/i }).waitFor();
    await page.screenshot({ path: previewScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Exit preview" }).click();
    await page.getByRole("heading", { name: "Zero round" }).waitFor();
    const durableAfterPreview = await page.evaluate(() =>
      localStorage.getItem("mafia-dashboard.game-session.v5"),
    );
    if (durableAfterPreview !== durableBeforePreview) {
      throw new Error("Read-only preview changed the durable game head, revision, or outbox");
    }

    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "game");
    await page.getByRole("button", { name: "Past game timeline" }).click();
    await page.getByRole("heading", { name: "Game timeline" }).waitFor();
    await page.getByText(new RegExp(`Checkpoint #${timeline.markers.at(-1).sequence}$`)).waitFor();
    if ((await page.locator(".timeline-marker").count()) !== timeline.markers.length) {
      throw new Error("The current Timeline differs from its canonical semantic projection");
    }
    const hiddenLivePanel = page.locator(".live-side-panel[hidden]");
    await hiddenLivePanel.waitFor({ state: "attached" });
    if (await hiddenLivePanel.isVisible()) {
      throw new Error("Hidden live controls must not render over the timeline at any breakpoint");
    }
    await page
      .locator(".timeline-marker")
      .filter({ hasText: new RegExp(`^#${dayMarker.sequence}$`) })
      .click();
    await page.getByRole("button", { name: "Preview timeline checkpoint" }).click();
    await page.getByRole("heading", { name: /preview/i }).waitFor();
    await page.getByRole("heading", { name: "Zero round" }).waitFor();
    await page.getByRole("button", { name: "Exit preview" }).click();
    await page.getByRole("heading", { name: "Zero round" }).waitFor();

    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "game");
    await page.getByRole("button", { name: "Past game timeline" }).click();
    await page.getByRole("heading", { name: "Game timeline" }).waitFor();
    await page
      .locator(".timeline-marker")
      .filter({ hasText: new RegExp(`^#${rootMarker.sequence}$`) })
      .click();
    const resetTarget = rootCheckpoint;
    if (resetTarget === undefined || persistedCheckpoint.current.state.headEventId === null) {
      throw new Error("Reset verifier fixture has no canonical target or active head");
    }
    const resetSave = page.waitForResponse((response) => {
      if (response.request().method() !== "PUT") return false;
      const requestPath = new URL(response.url()).pathname;
      const snapshot = response.request().postDataJSON();
      return (
        requestPath === `/api/game-sessions/${persistedCheckpoint.gameId}` &&
        snapshot?.state?.headEventId === resetTarget.id &&
        snapshot?.state?.resetReturnEventId === null &&
        snapshot?.state?.events?.at(-1)?.id === resetTarget.id
      );
    });
    page.once("dialog", (dialog) => dialog.accept());
    await page.getByRole("button", { name: "Reset game to timeline checkpoint" }).click();
    await expect(page.locator(".phase-mafia-planning .game-header h1")).toHaveText("Night 1");
    if (!(await resetSave).ok()) throw new Error("Destructive snapshot Reset failed");

    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "game");
    await page.getByRole("button", { name: "Past game timeline" }).click();
    await page.getByRole("heading", { name: "Game timeline" }).waitFor();
    await page.getByRole("button", { name: "Generate sample game data" }).click();
    if (
      (await page.getByRole("button", { name: /show private info|hide private info/i }).count()) !==
        0 ||
      (await page.getByText(/Scroll timeline/i).count()) !== 0 ||
      (await page.getByText("Visibility", { exact: true }).count()) !== 0 ||
      (await page.getByRole("button", { name: "Private event" }).count()) !== 0
    ) {
      throw new Error("Timeline still exposes retired private-view, Scroll, or Visibility chrome");
    }
    if ((await page.getByRole("button", { name: /Don checked/i }).count()) === 0) {
      throw new Error(
        "Timeline must show real host-secret check labels without private-view redaction",
      );
    }
    const sampleTimeline = buildTimeline(createSampleGameHistory().frames, englishTimelineText);
    for (const region of sampleTimeline.regions) {
      await page.getByText(region.label, { exact: true }).waitFor();
    }
    const timelineGeometry = await page.evaluate(() => ({
      documentScroll: document.scrollingElement?.scrollHeight ?? 0,
      viewportHeight: innerHeight,
      markerCount: document.querySelectorAll(".timeline-marker").length,
      regionCount: document.querySelectorAll(".timeline-region").length,
    }));
    if (
      timelineGeometry.documentScroll > timelineGeometry.viewportHeight + 1 ||
      timelineGeometry.markerCount !== sampleTimeline.markers.length ||
      timelineGeometry.regionCount !== sampleTimeline.regions.length
    ) {
      throw new Error(
        `Timeline geometry/contents are invalid: ${JSON.stringify(timelineGeometry)}`,
      );
    }
    await page.screenshot({ path: timelineScreenshotPath, fullPage: true });
    await page.locator(".timeline-track-scroll").evaluate((track) => {
      track.scrollLeft = track.scrollWidth;
    });
    await page.screenshot({ path: timelineRightScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Back", exact: true }).click();
    await expect(page.locator(".phase-mafia-planning .game-header h1")).toHaveText("Night 1");
    await page.getByRole("button", { name: "Mafia asleep" }).click();
    await page.getByRole("button", { name: "Begin round zero" }).click();
    await page.getByRole("heading", { name: "Zero round" }).waitFor();

    for (const seconds of [60, 30, 10]) {
      await page.getByRole("button", { name: `Start ${seconds} second timer` }).click();
      await page.getByRole("button", { name: "Pause timer" }).click();
    }
    const timerAudioStarts = await page.evaluate(() => window.__mafiaAudioStarts);
    if (
      timerAudioStarts.length !== 3 ||
      timerAudioStarts.some((delay, index) => Math.abs(delay - [50, 20, 0][index]) > 0.001)
    ) {
      throw new Error(`Timer warning chimes were not scheduled at 10 seconds: ${timerAudioStarts}`);
    }

    if ((await page.getByRole("button", { name: /^Red card / }).count()) !== 0) {
      throw new Error("Day player cards must not expose a direct red-card button");
    }
    if ((await page.locator(".table-center button").count()) !== 0) {
      throw new Error("Day table center must not contain a Start player turn button");
    }
    // Current Day surface is the native nomination card with a downward foul gesture,
    // not the retired pair of duplicate Foul/Nominate buttons.
    await assertCoreTargets("Day nomination and foul gesture cards", [".player-seat"]);
    if ((await page.locator('.player-seat[title="Swipe down to issue a foul"]').count()) !== 10)
      throw new Error("Every active Day card must expose its downward-foul hint");

    const firstPlayerCard = page.locator(".player-seat.is-current");
    const firstPlayerLabel = await firstPlayerCard.getAttribute("aria-label");
    const firstPlayerMatch = [
      null,
      await firstPlayerCard.evaluate((card) => card.closest(".seat-anchor").dataset.seat),
      await firstPlayerCard.locator(".seat-name").innerText(),
    ];
    if (firstPlayerMatch === undefined || firstPlayerMatch === null) {
      throw new Error(`Could not identify the first speaker: ${firstPlayerLabel ?? "missing"}`);
    }
    await assertRetiredHorizontalGesture(firstPlayerCard, "Day speaker");

    const nominatorCard = page.locator(".player-seat.is-current");
    const nominatorLabel = await nominatorCard.getAttribute("aria-label");
    const nominatorMatch = [
      null,
      await nominatorCard.evaluate((card) => card.closest(".seat-anchor").dataset.seat),
      await nominatorCard.locator(".seat-name").innerText(),
    ];
    if (nominatorMatch === undefined || nominatorMatch === null) {
      throw new Error(`Could not identify the next speaker: ${nominatorLabel ?? "missing"}`);
    }
    const nominatorSeat = Number(nominatorMatch[1]);
    const nominatorName = nominatorMatch[2];
    await swipeCard(nominatorCard, "down");
    await page.getByRole("button", { name: `Nominate ${nominatorName}`, exact: true }).click();
    await page
      .getByRole("img", { name: `Initiated by #${nominatorSeat} ${nominatorName}`, exact: true })
      .waitFor();
    const showPrivateInfo = page.getByRole("button", { name: "Show private info" });
    if ((await showPrivateInfo.count()) > 0) await showPrivateInfo.click();
    const statusLayout = await nominatorCard.evaluate((card) => {
      const name = card.querySelector(".seat-name");
      const box = card.getBoundingClientRect();
      const rects = [...card.querySelectorAll(".card-status-slot")].map((element) => ({
        label: element.getAttribute("aria-label"),
        rect: element.getBoundingClientRect().toJSON(),
      }));
      const inside = (r) =>
        r.width > 0 &&
        r.height > 0 &&
        r.left >= box.left &&
        r.right <= box.right &&
        r.top >= box.top &&
        r.bottom <= box.bottom;
      return {
        nickname: name?.textContent,
        nameInside:
          name !== null &&
          inside(name.getBoundingClientRect()) &&
          name.checkVisibility({ opacityProperty: true, visibilityProperty: true }),
        roles: card.querySelectorAll('.player-role-icon[role="img"]').length,
        roleInside: [...card.querySelectorAll('.player-role-icon[role="img"]')].every((role) =>
          inside(role.getBoundingClientRect()),
        ),
        nomination: card.querySelectorAll(".card-nomination-symbol").length,
        fouls: card.querySelectorAll(".foul-dot").length,
        rects,
        slotsInside: rects.every(({ rect }) => inside(rect)),
      };
    });
    if (
      statusLayout.nickname !== nominatorName ||
      !statusLayout.nameInside ||
      statusLayout.roles !== 1 ||
      !statusLayout.roleInside ||
      statusLayout.nomination !== 1 ||
      statusLayout.fouls !== 1 ||
      statusLayout.rects.length !== 2 ||
      !statusLayout.slotsInside
    ) {
      throw new Error(
        `Nickname, role and public nomination/foul slots must remain visible and bounded: ${JSON.stringify(statusLayout)}`,
      );
    }
    await page.screenshot({ path: tableScreenshotPath, fullPage: true });

    const nextPlayer = page.getByRole("button", { name: "Next player" });
    await nextPlayer.click();
    const secondNominatorCard = page.locator(".player-seat.is-current");
    const secondNominatorLabel = await secondNominatorCard.getAttribute("aria-label");
    const secondNominatorMatch = [
      null,
      await secondNominatorCard.evaluate((card) => card.closest(".seat-anchor").dataset.seat),
      await secondNominatorCard.locator(".seat-name").innerText(),
    ];
    if (secondNominatorMatch === undefined || secondNominatorMatch === null) {
      throw new Error(
        `Could not identify the second speaker: ${secondNominatorLabel ?? "missing"}`,
      );
    }
    await page
      .getByRole("button", { name: `Nominate ${secondNominatorMatch[2]}`, exact: true })
      .click();
    while ((await nextPlayer.count()) > 0) await nextPlayer.click();
    await page.getByRole("button", { name: "Begin voting" }).click();
    const votingCandidate = page.getByRole("status", { name: "Voting candidate" });
    await votingCandidate.waitFor();
    await assertVoteCountTypography(page);
    await expect(votingCandidate.locator(".table-player-name")).toHaveText(nominatorName);
    await expect(
      page.locator(".nomination-panel li[aria-current] .nomination-row-target"),
    ).toHaveAccessibleName(`#${nominatorSeat} ${nominatorName}`);
    if ((await page.locator('.player-seat[title="Swipe down to issue a foul"]').count()) !== 10) {
      throw new Error("Voting must retain a downward-foul route for every active player");
    }
    const toggleVoterIndex = await page
      .locator(".player-seat")
      .evaluateAll((cards) => cards.findIndex((card) => !card.classList.contains("is-inactive")));
    if (toggleVoterIndex < 0) throw new Error("Expected an unassigned voter card");
    const toggleVoter = page.locator(".player-seat").nth(toggleVoterIndex);
    await toggleVoter.click();
    const selectedAfterFirstTap = await toggleVoter.evaluate((card) =>
      card.classList.contains("is-current"),
    );
    await toggleVoter.click();
    const voteToggleState = {
      selectedAfterFirstTap,
      selectedAfterSecondTap: await toggleVoter.evaluate((card) =>
        card.classList.contains("is-current"),
      ),
      labelAfterSecondTap: await toggleVoter.getAttribute("aria-label"),
      candidateTextAfterSecondTap: await votingCandidate.innerText(),
    };
    if (
      !voteToggleState.selectedAfterFirstTap ||
      voteToggleState.selectedAfterSecondTap ||
      !voteToggleState.labelAfterSecondTap?.startsWith("Vote as ") ||
      !voteToggleState.candidateTextAfterSecondTap.includes("0 votes")
    ) {
      throw new Error(
        `Tapping a voting card twice must remove its vote: ${JSON.stringify(voteToggleState)}`,
      );
    }
    await toggleVoter.click();
    await page.locator(".player-seat:not(.is-inactive)").nth(1).click();
    const votingHighlight = page.locator(".player-seat.is-current");
    if ((await votingHighlight.count()) !== 2) {
      throw new Error("Every voter for the current candidate must remain highlighted");
    }
    await page.waitForTimeout(320);
    const votingHighlightStyle = await assertSupportedPlayerLighting(
      votingHighlight.first(),
      "Selected voting card",
    );
    const votingScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-voting.png");
    await page.screenshot({ path: votingScreenshotPath, fullPage: true });
    await checkAction("Next candidate");
    await liveAdvance.getByRole("button", { name: "Next candidate" }).click();
    const autoVotingHighlight = page.locator(".player-seat.is-current");
    if ((await autoVotingHighlight.count()) !== 8) {
      throw new Error("Every auto-assigned voter for the final candidate must be highlighted");
    }
    const autoVotingScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-voting-auto.png");
    await page.screenshot({ path: autoVotingScreenshotPath, fullPage: true });
    await checkAction("Finish voting");
    const finishVoting = liveAdvance.getByRole("button", { name: "Finish voting" });
    if (!(await finishVoting.isEnabled())) throw new Error("A complete ballot must be finishable");
    const removedVoter = autoVotingHighlight.first();
    const removedVoterName = await removedVoter.locator(".seat-name").innerText();
    const removedSeat = await removedVoter.evaluate((card) =>
      Number(card.closest("[data-seat]")?.getAttribute("data-seat")),
    );
    await removedVoter.click();
    if ((await autoVotingHighlight.count()) !== 7)
      throw new Error("Removing an automatic assignment retained public voter emphasis");
    await assertBallotFinishAvailability(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      ),
      "Header removed remainder",
    );
    await page.waitForFunction((seat) => {
      const snapshot = localStorage.getItem("mafia-dashboard.game-session.v5");
      if (snapshot === null) return false;
      const saved = JSON.parse(snapshot);
      return (
        saved.current?.state?.game?.phase === "voting" &&
        saved.current.state.game.voteAssignments[seat] === undefined
      );
    }, removedSeat);
    const beforeVoteReload = await page.evaluate(
      () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
    );
    let releaseProfiles;
    const profilesReady = new Promise((resolve) => {
      releaseProfiles = resolve;
    });
    const delayedProfiles = async (route) => {
      await profilesReady;
      await route.fallback();
    };
    await page.route("**/api/players*", delayedProfiles);
    try {
      await page.reload();
      await page.getByRole("status", { name: "Voting candidate" }).waitFor();
      const anonymousVoter = page.locator(`.seat-anchor[data-seat="${removedSeat}"] .player-seat`);
      assert.equal(
        await anonymousVoter.getAttribute("aria-label"),
        "Vote as Anonymous player for Anonymous player",
        "Ballot renders before the delayed player directory is ready",
      );
      const anonymousState = await page.evaluate(
        () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      );
      assert.deepEqual(anonymousState, beforeVoteReload, "Unloaded names changed canonical state");
      assertCanonicalState(anonymousState);
    } finally {
      releaseProfiles();
      await page.unroute("**/api/players*", delayedProfiles);
    }
    const restoredVoter = page.getByRole("button", {
      name: `Vote as ${removedVoterName} for ${secondNominatorMatch[2]}`,
      exact: true,
    });
    await restoredVoter.waitFor({ state: "visible", timeout: 5000 });
    if ((await restoredVoter.count()) !== 1) {
      throw new Error("Reload must retain a removed vote without refilling it");
    }
    const afterVoteReload = await page.evaluate(
      () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
    );
    assert.equal(
      afterVoteReload.game.voteAssignments[removedSeat],
      undefined,
      "Reload refilled the removed vote",
    );
    assert.deepEqual(
      afterVoteReload,
      beforeVoteReload,
      "Reload changed the persisted canonical state",
    );
    assertCanonicalState(afterVoteReload);
    const order = page.getByRole("region", { name: "Voting order" });
    await order.getByRole("button", { name: `#${nominatorSeat} ${nominatorName}` }).click();
    if (
      (await page.evaluate(
        (seat) =>
          JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state.game
            .voteAssignments[seat],
        removedSeat,
      )) !== undefined
    )
      throw new Error("Selecting an earlier nominee refilled a cleared vote");
    await assertBallotFinishAvailability(
      await page.evaluate(
        () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      ),
      "Header earlier nominee",
    );
    await order
      .getByRole("button", { name: `#${secondNominatorMatch[1]} ${secondNominatorMatch[2]}` })
      .click();
    if (!(await finishVoting.isEnabled()) || (await autoVotingHighlight.count()) !== 8) {
      throw new Error(
        "Deliberately reselecting the last nominee must refill only the unassigned remainder",
      );
    }
    await page
      .getByRole("button", {
        name: `${removedVoterName} voted for seat ${secondNominatorMatch[1]}`,
      })
      .click();
    await order.getByRole("button", { name: `#${nominatorSeat} ${nominatorName}` }).click();
    if (
      (await page.evaluate(
        (seat) =>
          JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state.game
            .voteAssignments[seat],
        removedSeat,
      )) !== undefined
    )
      throw new Error("Removing after reselection refilled the cleared vote");
    await page
      .getByRole("button", { name: `Vote as ${removedVoterName} for ${nominatorName}` })
      .click();
    if (!(await finishVoting.isEnabled()))
      throw new Error("Correction on an earlier nominee must complete the ballot");
    const corrected = page.getByRole("button", {
      name: `${removedVoterName} voted for seat ${nominatorSeat}`,
    });
    if (
      (await corrected.count()) !== 1 ||
      (await page.locator(".player-seat.is-current").count()) !== 3
    ) {
      throw new Error(
        "Reassigned voter must have one assignment and be highlighted for the selected nominee",
      );
    }
    await order
      .getByRole("button", { name: `#${secondNominatorMatch[1]} ${secondNominatorMatch[2]}` })
      .click();
    // Leave the complete ballot open: a disciplinary red card still cancels voting.
    // Pick an auto-assigned citizen: a randomized Don/Sheriff red card changes the
    // later check stages, which this verifier exercises independently.
    const redCardTargetSeat = await page.evaluate((candidateSeat) => {
      const raw = localStorage.getItem("mafia-dashboard.game-session.v5");
      if (raw === null) throw new Error("Expected a saved ballot");
      const game = JSON.parse(raw).current?.state?.game;
      const citizen = game?.players?.find(
        (player) =>
          player.role === "citizen" &&
          player.status === "active" &&
          player.fouls === 0 &&
          game.voteAssignments[player.seat] === candidateSeat,
      );
      if (citizen === undefined) throw new Error("Expected an auto-assigned active citizen");
      return citizen.seat;
    }, Number(secondNominatorMatch[1]));
    const redCardTarget = page.locator(
      `.seat-anchor[data-seat="${redCardTargetSeat}"] .player-seat.is-current`,
    );

    // A fourth foul requires explicit timing, but no second announcement acknowledgement.
    for (let foul = 0; foul < 4; foul += 1) {
      await swipeCard(redCardTarget, "down");
    }
    await page.getByRole("combobox", { name: "Occurrence timing" }).selectOption("open-voting");
    await page.getByRole("button", { name: "Confirm discipline", exact: true }).click();
    await expect(page.getByRole("button", { name: /Announce removal/ })).toHaveCount(0);
    const cancellation = page.getByRole("status", { name: "Voting cancelled" });
    await expect(cancellation).toHaveText("Voting cancelled");
    const explain = page.getByRole("button", { name: "Why was voting cancelled?", exact: true });
    await expect(explain).toHaveAttribute("aria-haspopup", "dialog");
    await expect(explain).toHaveText("");
    const cancelledState = () =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
      );
    const beforeRuling = await cancelledState();
    await explain.click();
    const book = page.locator("dialog.rules-sketchbook[open]");
    await expect(book.locator(".rs-body[data-reading-key='discipline'] mark")).toHaveText(
      "Removal may cancel the current or next eligible ballot — not a series of future ballots.",
    );
    await page.keyboard.press("Escape");
    await expect(book).toHaveCount(0);
    await expect(cancellation).toBeVisible();
    assert.deepEqual(await cancelledState(), beforeRuling);
    await checkAction("Begin night");
    const cancellationScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-voting-cancelled.png",
    );
    await page.screenshot({ path: cancellationScreenshotPath, fullPage: true });
    const canBurn = await page.evaluate(() => {
      if (
        document.hidden ||
        matchMedia("(prefers-reduced-motion: reduce)").matches ||
        document.querySelector(".app-shell")?.getAttribute("data-fancy-features") !== "on"
      )
        return false;
      const gl = document.createElement("canvas").getContext("webgl");
      gl?.getExtension("WEBGL_lose_context")?.loseContext();
      return gl !== null;
    });
    const burn = page.locator(".game-shell .mafia-night-burn");
    await expect(burn).toHaveCount(0);
    await Promise.all([
      canBurn && burn.waitFor({ state: "attached", timeout: 4_000 }),
      page.getByRole("button", { name: "Begin night" }).click(),
    ]);
    await page.locator(".game-shell.phase-night-mafia .table-status").waitFor();
    await expect(burn).toHaveCount(0);
    await assertRolePresentation(page, { masked: false, roleLighting: true, phase: "night-mafia" });
    await page.screenshot({
      path: tableScreenshotPath.replace(/\.png$/i, "-role-night-visible.png"),
      fullPage: true,
    });
    if (privacyOnly) {
      assertNoPageErrors();
      console.log("Focused voting typography and phase-aware role presentation: PASS");
      stage("complete");
      await browser.close();
      process.exit(0);
    }
    const shotLogCount = page.locator(".log-toolbar-button .toolbar-count");
    const logCountBeforeShots = Number(await shotLogCount.innerText());
    const firstShot = page.getByRole("button", { name: /^Assign shooter \d+ to target / }).first();
    await firstShot.click();
    const selectedShot = page.locator(".shooter-button.is-selected");
    if ((await selectedShot.count()) !== 1 || !(await selectedShot.isEnabled())) {
      throw new Error("A selected Mafia shot must stay enabled so it can be toggled off");
    }
    const shotToggleScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-mafia-shot-toggle.png",
    );
    await page.screenshot({ path: shotToggleScreenshotPath, fullPage: true });
    await selectedShot.click();
    if (
      (await page.locator(".shooter-button.is-selected").count()) !== 0 ||
      Number(await shotLogCount.innerText()) !== logCountBeforeShots
    ) {
      throw new Error("Toggling Mafia shots must not write to the game log");
    }
    const shooterCount = await page
      .locator(".seat-anchor")
      .first()
      .locator(".shooter-button")
      .count();
    const targetCard = page
      .locator("button.player-seat.status-active")
      .filter({ has: page.getByRole("img", { name: "citizen", exact: true }) })
      .first();
    const targetName = await targetCard.locator(".seat-name").innerText();
    const targetSeat = await targetCard.evaluate((card) =>
      Number(card.closest(".seat-anchor").dataset.seat),
    );
    await targetCard.click();
    if ((await page.locator(".shooter-button.is-selected").count()) !== shooterCount) {
      throw new Error("Clicking a player card must assign every active Mafia shot");
    }
    await targetCard.click();
    if ((await page.locator(".shooter-button.is-selected").count()) !== 0) {
      throw new Error("Clicking the selected player card again must clear every Mafia shot");
    }
    await targetCard.click();
    if (Number(await shotLogCount.innerText()) !== logCountBeforeShots) {
      throw new Error("Assigning Mafia shots must not write to the game log");
    }
    await page.locator('.save-indicator[data-status="saved"]').waitFor();
    const durableBeforeNightTimeline = await page.evaluate(() =>
      localStorage.getItem("mafia-dashboard.game-session.v5"),
    );
    await page.getByRole("button", { name: "Open Manage menu" }).click();
    await enterManageSection(page, "game");
    await page.getByRole("button", { name: "Past game timeline" }).click();
    await page.getByRole("heading", { name: "Game timeline" }).waitFor();
    if ((await page.locator(".timeline-marker").count()) === 0) {
      const diagnostics = await page.locator(".timeline-screen").evaluate((screen) => ({
        currentGame: screen.querySelector('select[aria-label="Completed game"]')?.value,
        text: screen.textContent?.slice(0, 500),
      }));
      await page.getByRole("button", { name: "Back" }).click();
      await page.getByRole("button", { name: "Open developer menu" }).click();
      await enterDeveloperSection(page, "diagnostics");
      await page.getByRole("button", { name: "Console" }).click();
      diagnostics.console = (await page.locator(".error-console-screen").innerText()).slice(-1800);
      diagnostics.history = await page.evaluate(() => {
        const raw = localStorage.getItem("mafia-dashboard.game-session.v5");
        if (raw === null) return null;
        const state = JSON.parse(raw).current?.state;
        return {
          baseline: state?.initialGame?.game && {
            phase: state.initialGame.game.phase,
            day: state.initialGame.game.day,
          },
          headEventId: state?.headEventId,
          displayed: state?.game && {
            phase: state.game.phase,
            day: state.game.day,
            currentTurnIndex: state.game.currentTurnIndex,
            voteAssignments: state.game.voteAssignments,
          },
          events: state?.events?.map((entry) => ({
            id: entry.id,
            type: entry.type,
            payload: entry.payload,
            phaseBefore: entry.phaseBefore,
            phaseAfter: entry.phaseAfter,
            dayBefore: entry.dayBefore,
            dayAfter: entry.dayAfter,
            stateHashAfter: entry.stateHashAfter,
          })),
        };
      });
      throw new Error(`Current game timeline has no markers: ${JSON.stringify(diagnostics)}`);
    }
    await page.locator(".timeline-marker").first().click();
    await page.getByRole("button", { name: "Back" }).click();
    await page.locator(".game-shell.phase-night-mafia .table-status").waitFor();
    await checkAction(
      "Reset shot assignments",
      "Observed multiple shooting",
      "Evaluate Mafia shots",
    );
    const evaluateShots = liveAdvance.getByRole("button", { name: "Evaluate Mafia shots" });
    const assignmentSummary = await page
      .locator(".table-night-center .game-details > span")
      .innerText();
    const selectedAfterTimeline = await page.locator(".shooter-button.is-selected").count();
    const evaluateDisabled = await evaluateShots.isDisabled();
    const durableAfterNightTimeline = await page.evaluate(() =>
      localStorage.getItem("mafia-dashboard.game-session.v5"),
    );
    const beforeDraft = JSON.parse(durableBeforeNightTimeline ?? "null");
    const afterDraft = JSON.parse(durableAfterNightTimeline ?? "null");
    const changedEnvelopeFields = Object.keys(afterDraft ?? {}).filter(
      (key) => JSON.stringify(beforeDraft?.[key]) !== JSON.stringify(afterDraft[key]),
    );
    const changedStateFields = Object.keys(afterDraft?.current?.state ?? {}).filter(
      (key) =>
        JSON.stringify(beforeDraft?.current?.state?.[key]) !==
        JSON.stringify(afterDraft.current.state[key]),
    );
    if (
      selectedAfterTimeline !== shooterCount ||
      assignmentSummary !== `${shooterCount} of ${shooterCount} shooters assigned` ||
      evaluateDisabled ||
      changedEnvelopeFields.some((field) => field !== "revision" && field !== "outbox") ||
      changedStateFields.length > 0 ||
      (afterDraft?.outbox?.length ?? 0) > (beforeDraft?.outbox?.length ?? 0)
    ) {
      throw new Error(
        `Timeline browsing stranded the Mafia draft: ${JSON.stringify({ assignmentSummary, shooterCount, selectedAfterTimeline, evaluateDisabled, changedEnvelopeFields, changedStateFields })}`,
      );
    }
    const acceptedShotRequest = page.waitForRequest((request) => {
      if (request.method() !== "PUT") return false;
      if (!/\/api\/game-sessions\/[^/]+$/.test(new URL(request.url()).pathname)) return false;
      return request.postDataJSON().state?.events?.at(-1)?.type === "mafia.shots-resolved";
    });
    await evaluateShots.click();
    const acceptedShotEvent = (await acceptedShotRequest).postDataJSON().state.events.at(-1);
    if (
      acceptedShotEvent?.replayVersion !== 3 ||
      acceptedShotEvent?.type !== "mafia.shots-resolved" ||
      typeof acceptedShotEvent?.parentEventId !== "string" ||
      !Number.isInteger(acceptedShotEvent?.sequence) ||
      acceptedShotEvent.sequence < 2 ||
      !/^sha256:[0-9a-f]{64}$/.test(acceptedShotEvent?.stateHashAfter ?? "") ||
      !Array.isArray(acceptedShotEvent?.payload?.shots) ||
      acceptedShotEvent.payload.shots.length !== shooterCount ||
      acceptedShotEvent.payload.shots.some(
        ({ shooterSeat, targetSeat, secret }) =>
          !Number.isInteger(shooterSeat) || !Number.isInteger(targetSeat) || secret !== true,
      ) ||
      typeof acceptedShotEvent?.payload?.result?.kind !== "string"
    ) {
      throw new Error("Mafia evaluation emitted an invalid canonical private event");
    }
    if ((await page.getByRole("button", { name: "Re-evaluate Mafia shots" }).count()) !== 0) {
      throw new Error("Mafia result must not offer Re-evaluate Mafia shots");
    }
    const logCountAfterEvaluation = Number(await shotLogCount.innerText());
    if (logCountAfterEvaluation - logCountBeforeShots !== 1) {
      throw new Error(
        `Evaluating Mafia shots must log one accepted resolution containing all ${shooterCount} shots: ${logCountBeforeShots} -> ${logCountAfterEvaluation}`,
      );
    }
    assert.equal(acceptedShotEvent.payload.result.kind, "kill");
    assert.equal(acceptedShotEvent.payload.result.targetSeat, targetSeat);
    const result = page.getByRole("status", { name: "Deceased player", exact: true });
    await expect(result.locator(".table-player-name")).toHaveText(targetName);
    await expect(result.locator(".game-details")).toContainText(`Seat ${targetSeat}`);
    const resultGeometry = await result.evaluate((status) => {
      const bounds = status.getBoundingClientRect();
      const center = status.closest(".table-center").getBoundingClientRect();
      const style = getComputedStyle(status);
      return {
        bounds: bounds.toJSON(),
        center: center.toJSON(),
        border: style.borderTopWidth,
        background: style.backgroundImage,
      };
    });
    assert.equal(resultGeometry.border, "0px");
    assert.equal(resultGeometry.background, "none");
    assert.ok(resultGeometry.bounds.left >= resultGeometry.center.left - 1);
    assert.ok(resultGeometry.bounds.right <= resultGeometry.center.right + 1);
    const mafiaResultScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-mafia-result.png");
    await page.screenshot({ path: mafiaResultScreenshotPath, fullPage: true });
    await checkAction("Continue night");
    await liveAdvance.getByRole("button", { name: "Continue night" }).click();
    await page.locator(".game-shell.phase-night-don .table-status").waitFor();
    if ((await page.getByRole("button", { name: /^Red card / }).count()) !== 0) {
      throw new Error("Don check must use swipe Red without inline Red buttons");
    }
    await checkAction("Skip Don check", "Don check");
    await liveAdvance.getByRole("button", { name: "Skip Don check" }).click();
    await page.locator(".game-shell.phase-night-sheriff .table-status").waitFor();
    if ((await page.getByRole("button", { name: /^Red card / }).count()) !== 0) {
      throw new Error("Sheriff check must use swipe Red without inline Red buttons");
    }
    await checkAction("Skip Sheriff check", "Sheriff check");
    await liveAdvance.getByRole("button", { name: "Skip Sheriff check" }).click();
    stage("header-best-move");
    await page.locator(".game-shell.phase-best-move .table-status").waitFor();
    const postNightHighlight = page.locator(".player-seat.is-voting-highlight");
    if ((await postNightHighlight.count()) !== 1) {
      throw new Error("The night victim must stay brightly highlighted during Best move");
    }
    await page.waitForTimeout(320);
    const postNightHighlightStyle = await assertSupportedPlayerLighting(
      postNightHighlight,
      "Post-night victim",
    );
    const bestMoveScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-best-move.png");
    await page.screenshot({ path: bestMoveScreenshotPath, fullPage: true });
    const bestMoveSeats = await page.evaluate(() => {
      const game = JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state
        .game;
      return game.players
        .filter((p) => p.seat !== game.bestMove.playerSeat)
        .slice(0, 3)
        .map((p) => p.seat);
    });
    await checkAction("Skip Best Move", "Record Best Move");
    await expect(liveAdvance.getByRole("button", { name: "Skip Best Move" })).toBeEnabled();
    assert.equal(await page.locator(".table-stage input, .table-stage select").count(), 0);
    assert.equal(
      await page.getByRole("button", { name: "Record Best Move", exact: true }).isDisabled(),
      true,
    );
    for (const seat of bestMoveSeats) {
      await page
        .getByRole("button", { name: `Select player ${seat} for Best Move`, exact: true })
        .click();
      assert.equal(
        await page
          .getByRole("button", { name: `Deselect player ${seat} from Best Move`, exact: true })
          .getAttribute("aria-pressed"),
        "true",
      );
    }
    await page.getByRole("button", { name: "Record Best Move", exact: true }).click();
    await page.locator('.save-indicator[data-status="saved"]').waitFor();
    const recordedBestMove = await page.evaluate(
      () => JSON.parse(localStorage.getItem("mafia-dashboard.game-session.v5")).current.state,
    );
    assert.equal(recordedBestMove.game.phase, "night-resolution");
    assert.deepEqual(recordedBestMove.game.bestMove.selectedSeats, bestMoveSeats);
    assert.equal(recordedBestMove.game.bestMove.completionReason, "complete-list");
    assert.equal(Object.hasOwn(recordedBestMove.game.bestMove, "readbackAcknowledged"), false);
    assert.equal(recordedBestMove.events.at(-1).type, "best-move.recorded");
    assert.deepEqual(recordedBestMove.events.at(-1).payload, {});
    assertCanonicalProjection(domain, getActiveBranch, recordedBestMove);
    await page.locator(".game-shell.phase-night-resolution .table-status").waitFor();
    await expect(result.locator(".table-player-name")).toHaveText(targetName);
    await expect(result.locator(".game-details")).toContainText(`Seat ${targetSeat}`);
    await expect(page.getByRole("button", { name: /^Red card / })).toHaveCount(0);
    await checkAction("Announce morning");
    const nightCompleteScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-night-complete.png",
    );
    await page.screenshot({ path: nightCompleteScreenshotPath, fullPage: true });
    await liveAdvance.getByRole("button", { name: "Announce morning", exact: true }).click();
    await page.locator(".game-shell.phase-goodbye-speech .table-status").waitFor();
    if ((await page.locator(".player-seat.is-voting-highlight").count()) !== 1) {
      throw new Error("The night victim must stay brightly highlighted during the goodbye speech");
    }
    const goodbyeScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-goodbye.png");
    await page.screenshot({ path: goodbyeScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: /^Begin day \d+$/ }).click();
    await page.getByRole("heading", { name: /^Day \d+$/ }).waitFor();
    if ((await page.locator(".player-seat.is-voting-highlight").count()) !== 0) {
      throw new Error("The post-night voting-fire highlight must end when the day starts");
    }
    await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const storageKey = "mafia-dashboard.game-session.v5";
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) throw new Error("Expected a persisted game session");
      const envelope = JSON.parse(raw);
      const game = structuredClone(envelope.current.state.initialGame?.game);
      if (game === null || game === undefined)
        throw new Error("Expected a persisted replay baseline");
      const activeSeats = game.players
        .filter((player) => player.status === "active")
        .slice(0, 3)
        .map((player) => player.seat);
      game.phase = "car-crash-decision";
      game.day = Math.max(2, game.day);
      game.completedGameNights = game.day;
      game.carCrashSeats = activeSeats;
      game.carCrashVotes = {};
      game.voteAssignments = {};
      game.votingRound = "repeat";
      game.winner = null;
      await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
      envelope.current.state.resetReturnEventId = null;
      envelope.current.results = null;
      envelope.outbox = [];
      envelope.failed = false;
      window.localStorage.setItem(storageKey, JSON.stringify(envelope));
    });
    await page.goto(browserAppUrl, { waitUntil: "networkidle" });
    if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
      await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
    await page.locator(".game-shell.phase-car-crash-decision .table-status").waitFor();
    await expect(page.getByRole("status", { name: "Car-crash decision" })).toContainText(
      "Eliminate-all vote",
    );
    if (
      (await page.getByRole("button", { name: /^Eliminate (all|both) nominees$/ }).count()) !== 0 ||
      (await page.getByRole("button", { name: /^Keep (all|both) nominees$/ }).count()) !== 0
    ) {
      throw new Error("The eliminate-all ballot must not expose separate Eliminate/Keep buttons");
    }
    await checkAction("Finish voting");
    const zeroVoteResolve = liveAdvance.getByRole("button", { name: "Finish voting" });
    if (!(await zeroVoteResolve.isEnabled())) {
      throw new Error("Zero eliminate-all votes must be immediately resolvable");
    }
    await page.screenshot({ path: carCrashScreenshotPath, fullPage: true });
    await zeroVoteResolve.click();
    await page.locator(".game-shell.phase-car-crash-result .table-status").waitFor();
    await page
      .getByRole("status", { name: "Car-crash result" })
      .getByText("Players stay")
      .waitFor();
    const keptResultActivePlayers = await page.locator(".player-seat.status-active").count();
    if (
      (await page.locator('.player-seat[title="Swipe down to issue a foul"]').count()) !==
        keptResultActivePlayers ||
      (await page.locator(".player-seat.is-provisional-deceased").count()) !== 0
    ) {
      throw new Error(
        "A kept car-crash result must retain every active player's downward-foul route without provisional deaths",
      );
    }
    await page.getByRole("button", { name: "Continue" }).click();
    await page.locator(".game-shell.phase-night-mafia").waitFor();
    await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const storageKey = "mafia-dashboard.game-session.v5";
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) throw new Error("Expected a persisted game session");
      const envelope = JSON.parse(raw);
      const game = structuredClone(envelope.current.state.initialGame?.game);
      if (game === null || game === undefined)
        throw new Error("Expected a persisted replay baseline");
      game.phase = "car-crash-decision";
      game.day = Math.max(2, game.day);
      game.completedGameNights = game.day;
      game.carCrashSeats = game.players
        .filter((player) => player.status === "active")
        .slice(0, 3)
        .map((player) => player.seat);
      game.carCrashVotes = {};
      game.voteAssignments = {};
      game.votingRound = "repeat";
      game.winner = null;
      await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
      envelope.current.state.resetReturnEventId = null;
      envelope.current.results = null;
      envelope.outbox = [];
      envelope.failed = false;
      window.localStorage.setItem(storageKey, JSON.stringify(envelope));
    });
    await page.goto(browserAppUrl, { waitUntil: "networkidle" });
    if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
      await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
    const eliminateVotes = page.getByRole("button", {
      name: /^Vote as .* to eliminate all car-crash players$/,
    });
    for (let index = 0; index < 6; index += 1) await eliminateVotes.nth(index).click();
    const decisionActivePlayers = await page.locator(".player-seat.status-active").count();
    if (
      (await page.locator('.player-seat[title="Swipe down to issue a foul"]').count()) !==
      decisionActivePlayers
    ) {
      throw new Error("Car-crash voting must retain every active player's downward-foul route");
    }
    await checkAction("Finish voting");
    await liveAdvance.getByRole("button", { name: "Finish voting" }).click();
    await page.locator(".game-shell.phase-car-crash-result .table-status").waitFor();
    await page.getByRole("status", { name: "Car-crash result" }).getByText("Eliminated").waitFor();
    if (
      (await page.locator(".player-seat.is-provisional-deceased").count()) !== 3 ||
      (await page.locator('.player-seat[title="Swipe down to issue a foul"]').count()) !==
        decisionActivePlayers
    ) {
      throw new Error(
        "Every car-crash participant must be provisional while every active downward-foul route remains available",
      );
    }
    const carCrashResultScreenshotPath = carCrashScreenshotPath.replace(
      /\.png$/i,
      "-eliminated-result.png",
    );
    await page.screenshot({ path: carCrashResultScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Continue" }).click();
    await page.locator(".game-shell.phase-goodbye-speech .table-status").waitFor();
    await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const storageKey = "mafia-dashboard.game-session.v5";
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) throw new Error("Expected a persisted game session");
      const envelope = JSON.parse(raw);
      const game = structuredClone(envelope.current.state.initialGame?.game);
      if (game === null || game === undefined)
        throw new Error("Expected a persisted replay baseline");
      game.phase = "night-don";
      game.day = Math.max(1, game.day);
      game.players = game.players.map((player) =>
        player.role === "don" || player.role === "sheriff"
          ? { ...player, status: "eliminated" }
          : player,
      );
      // These owners were eliminated during this night; their check rights remain snapshotted.
      game.nightCheckEligibility = { don: true, sheriff: true };
      game.carCrashSeats = undefined;
      game.carCrashVotes = undefined;
      game.carCrashResult = undefined;
      game.votingCancellation = undefined;
      game.goodbyeSeats = undefined;
      game.goodbyeNext = undefined;
      game.bestMove = undefined;
      game.checkResult = undefined;
      game.winner = null;
      await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
      envelope.current.state.resetReturnEventId = null;
      envelope.current.results = null;
      envelope.outbox = [];
      envelope.failed = false;
      window.localStorage.setItem(storageKey, JSON.stringify(envelope));
    });
    await page.goto(browserAppUrl, { waitUntil: "networkidle" });
    if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
      await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
    const assertDeceasedOwnerCheckActions = async (label) => {
      await checkAction(`Skip ${label}`, label);
      await expect(liveAdvance.getByRole("button", { name: label, exact: true })).toBeDisabled();
      await expect(liveAdvance.getByRole("button", { name: `Skip ${label}` })).toBeEnabled();
      await expect(page.getByRole("button", { name: new RegExp(`^${label} `) })).toHaveCount(10);
      if (
        (await page.locator(".player-seat.status-eliminated.is-night-check-highlight").count()) !==
          1 ||
        (await page.locator(".player-seat.status-active:enabled").count()) === 0 ||
        (await page.locator(".seat-actions button:visible").count()) !== 0 ||
        (await page.locator(".table-center button:visible").count()) !== 0 ||
        (await page.getByRole("button", { name: /^Red card |^Foul / }).count()) !== 0
      ) {
        throw new Error(
          `A same-night deceased owner must retain a playable ${label} without direct discipline actions`,
        );
      }
    };
    await page.locator(".game-shell.phase-night-don .table-status").waitFor();
    await assertDeceasedOwnerCheckActions("Don check");
    const deadDonScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-dead-don-check.png");
    await page.screenshot({ path: deadDonScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Skip Don check" }).click();
    await page.locator(".game-shell.phase-night-sheriff .table-status").waitFor();
    await assertDeceasedOwnerCheckActions("Sheriff check");
    const deadSheriffScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-dead-sheriff-check.png",
    );
    await page.screenshot({ path: deadSheriffScreenshotPath, fullPage: true });
    await page.getByRole("button", { name: "Skip Sheriff check" }).click();
    await page.locator(".game-shell.phase-night-resolution .table-status").waitFor();
    await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
    const staleGoodbyeFixture = await page.evaluate(async () => {
      const storageKey = "mafia-dashboard.game-session.v5";
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) throw new Error("Expected a persisted game session");
      const envelope = JSON.parse(raw);
      const game = structuredClone(envelope.current.state.initialGame?.game);
      if (game === null || game === undefined)
        throw new Error("Expected a persisted replay baseline");
      const earlierSeat = game.players[0]?.seat;
      const speaker = game.players.find(
        (player) => player.status === "active" && player.seat !== earlierSeat,
      );
      if (earlierSeat === undefined || speaker === undefined) {
        throw new Error("Expected an earlier Best move victim and another active player");
      }
      game.phase = "goodbye-speech";
      game.day = Math.max(1, game.day);
      game.players = game.players.map((player) =>
        player.seat === speaker.seat ? { ...player, status: "eliminated" } : player,
      );
      game.bestMove = {
        playerSeat: earlierSeat,
        selectedSeats: [],
        mafiaHits: 0,
        completionReason: "declined",
        readbackAcknowledged: true,
      };
      game.goodbyeSeats = [speaker.seat];
      game.goodbyeNext = "day";
      await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
      envelope.current.state.resetReturnEventId = null;
      envelope.current.results = null;
      envelope.current.state.legacyLog = [];
      envelope.outbox = [];
      envelope.failed = false;
      window.localStorage.setItem(storageKey, JSON.stringify(envelope));
      return { earlierSeat, speakerSeat: speaker.seat, speakerId: speaker.id };
    });
    const speakerDisplayName = testPlayers.find(
      ({ id }) => id === staleGoodbyeFixture.speakerId,
    )?.nickname;
    if (speakerDisplayName === undefined) throw new Error("Expected speaker in display directory");
    await page.goto(browserAppUrl, { waitUntil: "networkidle" });
    if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
      await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
    await page.locator(".game-shell.phase-goodbye-speech .table-status").waitFor();
    const staleGoodbyeHighlights = page.locator(".player-seat.is-voting-highlight");
    const staleGoodbyeHighlightState = {
      count: await staleGoodbyeHighlights.count(),
      earlierHighlighted: await page
        .getByRole("button", { name: new RegExp(`^Seat ${staleGoodbyeFixture.earlierSeat}:`) })
        .evaluate((card) => card.classList.contains("is-voting-highlight")),
      speakerHighlighted: await page
        .getByRole("button", {
          name: `Seat ${staleGoodbyeFixture.speakerSeat}: ${speakerDisplayName}`,
        })
        .evaluate((card) => card.classList.contains("is-voting-highlight")),
    };
    if (
      staleGoodbyeHighlightState.count !== 1 ||
      staleGoodbyeHighlightState.earlierHighlighted ||
      !staleGoodbyeHighlightState.speakerHighlighted
    ) {
      throw new Error(
        `Only the current goodbye speaker may be highlighted: ${JSON.stringify(staleGoodbyeHighlightState)}`,
      );
    }
    const goodbyeTransitionStyle = await assertSupportedPlayerLighting(
      staleGoodbyeHighlights,
      "Goodbye card",
    );
    const staleGoodbyeScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-goodbye-stale-best-move.png",
    );
    await page.screenshot({ path: staleGoodbyeScreenshotPath, fullPage: true });
    await page.goto(storageMutationUrl, { waitUntil: "domcontentloaded" });
    await page.evaluate(async () => {
      const storageKey = "mafia-dashboard.game-session.v5";
      const raw = window.localStorage.getItem(storageKey);
      if (raw === null) throw new Error("Expected a persisted game session");
      const envelope = JSON.parse(raw);
      const game = structuredClone(envelope.current.state.initialGame?.game);
      if (game === null || game === undefined)
        throw new Error("Expected a persisted replay baseline");
      game.phase = "finished";
      game.day = Math.max(1, game.day);
      // Rendering-only precondition; real deciding actions and Finish are covered by hardening.
      game.players = game.players.map((player) =>
        player.team === "black" ? { ...player, status: "eliminated" } : player,
      );
      game.winner = "red";
      game.goodbyeSeats = undefined;
      game.goodbyeNext = undefined;
      await window.__mafiaVerifierCheckpointEnvelope(envelope, game);
      envelope.current.state.resetReturnEventId = null;
      envelope.current.results = null;
      envelope.current.state.legacyLog = [];
      envelope.outbox = [];
      envelope.failed = false;
      window.localStorage.setItem(storageKey, JSON.stringify(envelope));
    });
    await page.goto(browserAppUrl, { waitUntil: "networkidle" });
    if ((await page.locator(".club-playing-card:not(.new-club-card)").count()) > 0)
      await page.locator(".club-playing-card:not(.new-club-card)").first().click();
    await page.waitForTimeout(950);
    await page.getByRole("heading", { level: 1, name: "Citizens won" }).waitFor();
    await page.locator(".winner-card strong").getByText("Citizens won", { exact: true }).waitFor();
    if ((await page.locator(".game-shell .phase-banner").count()) !== 0) {
      throw new Error("Finished game must not repeat the phase title in a banner");
    }
    const finishScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-finished.png");
    await page.screenshot({ path: finishScreenshotPath, fullPage: true });
    assertNoPageErrors();
    console.log(
      `Focused iPad gameplay verification: PASS ${JSON.stringify({ consoleGeometry, actionRowGeometry, wrappedActionGeometry, timerAudioStarts, centerShadowStyle, sidePanelGeometry, glassEvidence, playerControlGeometry, statusLayout, voteToggleState, votingHighlightStyle, postNightHighlightStyle, staleGoodbyeHighlightState, goodbyeTransitionStyle, nightCycleStyle, dayCycleStyle, resultGeometry, playerControlsScreenshotPath, sidePanelScreenshotPath, glassScreenshotPath, nightCycleScreenshotPath, dayCycleScreenshotPath, tableScreenshotPath, votingScreenshotPath, autoVotingScreenshotPath, cancellationScreenshotPath, shotToggleScreenshotPath, mafiaResultScreenshotPath, nightCompleteScreenshotPath, bestMoveScreenshotPath, goodbyeScreenshotPath, staleGoodbyeScreenshotPath, finishScreenshotPath, previewScreenshotPath, timelineScreenshotPath, timelineRightScreenshotPath, carCrashScreenshotPath, carCrashResultScreenshotPath, deadDonScreenshotPath, deadSheriffScreenshotPath })}`,
    );
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  await page.getByRole("button", { name: "Select available players" }).click();
  const availablePlayers = page.getByRole("button", { name: /^Mark UI Player \d+ available$/ });
  if ((await availablePlayers.count()) !== 11) {
    throw new Error("Expected eleven players in the availability picker");
  }
  for (let playerIndex = 0; playerIndex < 11; playerIndex += 1) {
    await availablePlayers.first().click();
  }
  await page.getByRole("button", { name: "Close available players" }).click();
  await page.getByRole("combobox", { name: "Host player" }).click();
  await page.getByRole("option", { name: testNicknames[10], exact: true }).click();
  await page.getByRole("button", { name: "Assign players" }).click();
  const playerSelectors = page.getByRole("combobox", { name: /^Seat \d+ player$/ });
  if ((await playerSelectors.count()) !== 10) throw new Error("Expected ten player selectors");
  await page.waitForFunction(() => {
    const seats = [
      ...document.querySelectorAll(
        'button[role="combobox"][aria-label^="Seat "][aria-label$=" player"]',
      ),
    ];
    return (
      seats.length === 10 &&
      seats.every((button) => button instanceof HTMLButtonElement && button.value !== "")
    );
  });
  const selectedPlayerNames = await playerSelectors.evaluateAll((selectors) =>
    selectors.map((selector) => {
      if (!(selector instanceof HTMLButtonElement))
        throw new Error("Expected native player browse button");
      return selector.value;
    }),
  );
  const selectedPlayers = selectedPlayerNames.flatMap((nickname) => {
    const player = testPlayers.find((candidate) => candidate.nickname === nickname);
    return player === undefined ? [] : [player];
  });
  if (
    selectedPlayers.length !== 10 ||
    new Set(selectedPlayers.map(({ id }) => id)).size !== 10 ||
    selectedPlayers.some(({ id }) => id === testPlayers[10].id)
  ) {
    throw new Error(
      `Assigned seats must contain ten unique non-host players: ${JSON.stringify(selectedPlayerNames)}`,
    );
  }
  await page.screenshot({ path: selectionScreenshotPath, fullPage: true });

  await page.getByRole("button", { name: "Open Manage menu" }).click();
  await enterManageSection(page, "music");
  const musicSetup = page.getByRole("region", { name: "Music player setup" });
  await musicSetup.getByRole("button", { name: "YouTube Music", exact: true }).click();
  await assertSetupMusicSources(page, "youtube");
  await expect(musicSetup.getByRole("combobox")).toHaveCount(0);
  await expect(musicSetup.getByRole("checkbox")).toHaveCount(0);
  await musicSetup.getByRole("button", { name: "Disconnect account" }).waitFor();
  await musicSetup.getByRole("button", { name: "Reload music player" }).waitFor();
  await page.getByRole("button", { name: "Close Manage menu" }).click();
  const queueHandle = page.getByRole("button", { name: "Music player panel handle" });
  await queueHandle.click();
  await page
    .getByRole("combobox", { name: "YouTube Music playlist" })
    .selectOption("test-playlist");
  await page.screenshot({ path: screenshotPath, fullPage: true });
  await queueHandle.click();
  stage("music-setup");
  await verifyMusicExpansion("setup");
  if (musicOnly) {
    await page.getByRole("button", { name: "Start game", exact: true }).click();
    for (let roleIndex = 0; roleIndex < 10; roleIndex += 1) {
      await page
        .getByRole("button", { name: /^Draw role for / })
        .first()
        .click();
    }
    await page.getByRole("button", { name: "Begin Mafia planning stage" }).click();
    await verifyMusicExpansion("live-player");
    const home = await page.locator(".timer-panel").boundingBox();
    await page.getByRole("button", { name: "Hide music", exact: true }).click();
    await verifySidebar(home, 0);
    await page.getByRole("button", { name: "Show music player", exact: true }).click();
    for (const count of [0, 4, 40]) {
      await queueHandle.click();
      await page
        .getByRole("combobox", { name: "YouTube Music playlist" })
        .selectOption(`test-queue-${count}`);
      await queueHandle.click();
      await verifyMusicExpansion(`live-${count}`, count);
      await verifySidebar(home, 0);
    }
    assertNoPageErrors();
    console.log("Focused music geometry verification: PASS");
    stage("complete");
    await browser.close();
    process.exit(0);
  }
  await queueHandle.click();
  const queue = page.getByRole("region", { name: "Session playlist queue" });
  const finaleRow = queue.getByRole("listitem").filter({ hasText: "UI verification finale" });
  const finaleContent = finaleRow.locator(".queue-item-content");
  const revealTrackTypes = async (row, content, identifier) => {
    await content.dispatchEvent("touchstart", {
      touches: [{ identifier, clientX: 180, clientY: 40 }],
    });
    await content.dispatchEvent("touchend", {
      changedTouches: [{ identifier, clientX: 80, clientY: 42 }],
    });
    if (
      !(await row.evaluate((candidate) => candidate.classList.contains("is-queue-tags-revealed")))
    ) {
      throw new Error("Queue browser fixture did not reveal the track-type tray");
    }
    await content.dispatchEvent("click");
  };
  await revealTrackTypes(finaleRow, finaleContent, 9);
  await finaleRow
    .getByRole("button", { name: "Mark UI verification finale for Role giveaway" })
    .click();
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll(".youtube-session-queue li")].find((candidate) =>
      candidate.textContent?.includes("UI verification finale"),
    );
    return row?.getAttribute("data-initial-stage") === "true";
  });
  const initialMarkerColor = await finaleRow.evaluate(
    (row) => getComputedStyle(row, "::before").backgroundColor,
  );
  await revealTrackTypes(finaleRow, finaleContent, 10);
  await page.waitForTimeout(180);
  const initialAction = finaleRow.getByRole("button", {
    name: "Unmark UI verification finale for Role giveaway",
  });
  await initialAction.evaluate(async (button) => {
    await Promise.all(
      button
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const initialActionStyle = await initialAction.evaluate((button) => {
    const style = getComputedStyle(button);
    return {
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
      fontWeight: style.fontWeight,
    };
  });
  await finaleRow
    .getByRole("button", { name: "Mark UI verification finale for Critical endgame" })
    .click();
  await page.waitForFunction(() => {
    const row = [...document.querySelectorAll(".youtube-session-queue li")].find((candidate) =>
      candidate.textContent?.includes("UI verification finale"),
    );
    return (
      row?.getAttribute("data-initial-stage") === "false" &&
      row.getAttribute("data-endgame") === "true"
    );
  });
  const endgameMarkerColor = await finaleRow.evaluate(
    (row) => getComputedStyle(row, "::before").backgroundColor,
  );
  await revealTrackTypes(finaleRow, finaleContent, 11);
  await page.waitForTimeout(180);
  const endgameAction = finaleRow.getByRole("button", {
    name: "Unmark UI verification finale for Critical endgame",
  });
  await endgameAction.evaluate(async (button) => {
    await Promise.all(
      button
        .getAnimations()
        .filter((animation) => animation.effect?.getTiming().iterations !== Infinity)
        .map((animation) => animation.finished.catch(() => {})),
    );
  });
  const endgameActionStyle = await endgameAction.evaluate((button) => {
    const style = getComputedStyle(button);
    return {
      backgroundColor: style.backgroundColor,
      boxShadow: style.boxShadow,
      fontWeight: style.fontWeight,
    };
  });
  if (
    initialMarkerColor !== "rgb(53, 201, 120)" ||
    endgameMarkerColor !== "rgb(228, 75, 85)" ||
    initialActionStyle.backgroundColor !== "rgb(22, 133, 83)" ||
    endgameActionStyle.backgroundColor !== "rgb(167, 43, 53)" ||
    !initialActionStyle.boxShadow.includes("inset") ||
    !endgameActionStyle.boxShadow.includes("inset") ||
    Number(initialActionStyle.fontWeight) < 700 ||
    Number(endgameActionStyle.fontWeight) < 700
  ) {
    throw new Error(
      `Queue markers or pressed actions are not visually distinct: ${JSON.stringify({ initialMarkerColor, endgameMarkerColor, initialActionStyle, endgameActionStyle })}`,
    );
  }
  await page.screenshot({ path: queueTagsScreenshotPath, fullPage: true });
  await finaleRow.getByRole("button", { name: "Play UI verification finale next" }).click();
  if (
    !(await queue.getByRole("listitem").nth(1).innerText()).includes("UI verification finale") ||
    (await finaleRow.evaluate(
      (row) =>
        row.classList.contains("is-queue-tags-revealed") ||
        row.classList.contains("is-next") ||
        row.getAttribute("data-initial-stage") !== "false" ||
        row.getAttribute("data-endgame") !== "true",
    )) ||
    (await finaleRow
      .getByRole("button", { name: "Play UI verification finale next" })
      .getAttribute("aria-pressed")) !== null
  ) {
    throw new Error("Play next must move the row without leaving tray or selected-row state");
  }
  const markInitial = async (title, identifier) => {
    const row = queue.getByRole("listitem").filter({ hasText: title });
    const content = row.locator(".queue-item-content");
    await revealTrackTypes(row, content, identifier);
    await row.getByRole("button", { name: `Mark ${title} for Role giveaway` }).click();
  };
  await markInitial("UI verification track", 12);
  await markInitial("UI verification opening two", 13);
  await queueHandle.click();
  await page.getByRole("button", { name: "Start game" }).click();
  await page.getByRole("heading", { name: "Role giveaway" }).waitFor();
  await assertAccessibleControls("Role giveaway");
  const keyboardRoleCard = page.getByRole("button", { name: /^Draw role for / }).first();
  await assertNativeControl(keyboardRoleCard, "Role card");
  await page.keyboard.press("Shift+F10");
  if (await page.getByRole("dialog", { name: "Choose role" }).count())
    throw new Error("Retired role shortcut opened the role chooser");
  await swipeCard(keyboardRoleCard, "horizontal");
  const manualRoleDialog = page.getByRole("dialog", { name: "Choose role" });
  await manualRoleDialog.waitFor();
  await page.keyboard.press("Escape");
  if (!(await manualRoleDialog.isVisible()))
    throw new Error("Custom role-chooser Escape is retired");
  await manualRoleDialog.getByRole("button", { name: "Cancel", exact: true }).click();
  if (await manualRoleDialog.isVisible()) throw new Error("Role chooser Cancel did not dismiss");
  await queueHandle.click();
  const openingRows = await queue.getByRole("listitem").evaluateAll((rows) =>
    rows.map((row) => ({
      title: row.textContent ?? "",
      initial: row.getAttribute("data-initial-stage") === "true",
      endgame: row.getAttribute("data-endgame") === "true",
    })),
  );
  const openingPlayer = await page.evaluate(() => {
    const player = window.__uiYouTubePlayer;
    return {
      played: player?.played ?? false,
      playlistIndex: player?.playlistIndex ?? null,
      videoIds: player?.videoIds ?? [],
      volumeChanges: player?.volumeChanges ?? [],
    };
  });
  const openingCurrentVideoId = openingRows[0]?.title.includes("opening two")
    ? "ui-track-4"
    : "ui-track-1";
  const openingNextVideoId = openingRows[1]?.title.includes("ordinary two")
    ? "ui-track-5"
    : "ui-track-2";
  if (
    openingRows.length !== 5 ||
    openingRows[0]?.initial !== true ||
    openingRows[1]?.initial !== false ||
    openingRows[1]?.endgame !== false ||
    openingRows.at(-1)?.initial !== true ||
    openingRows.slice(1, -1).some(({ initial }) => initial) ||
    openingPlayer.played !== true ||
    openingPlayer.playlistIndex !== 0 ||
    openingPlayer.videoIds[0] !== openingCurrentVideoId ||
    openingPlayer.videoIds.length !== openingRows.length ||
    openingPlayer.volumeChanges[0] !== 0
  ) {
    throw new Error(
      `Start game did not build and fade the constrained opening queue: ${JSON.stringify({ openingRows, openingPlayer })}`,
    );
  }
  await page.evaluate(() => {
    const player = window.__uiYouTubePlayer;
    player.state = 0;
    player.options.events.onStateChange({ target: player, data: 0 });
    if (player.playlistIndex === 0) {
      player.playlistIndex = 1;
      player.state = 1;
      player.options.events.onStateChange({ target: player, data: 1 });
    }
  });
  await page.waitForFunction((expected) => {
    const player = window.__uiYouTubePlayer;
    return player.videoIds[player.playlistIndex] === expected;
  }, openingNextVideoId);
  await queueHandle.click();

  for (const { nickname } of selectedPlayers) {
    await page.getByRole("button", { name: `Draw role for ${nickname}`, exact: true }).click();
  }
  await page.getByRole("button", { name: "Begin Mafia planning stage" }).click();
  await expect(page.locator(".phase-mafia-planning .game-header h1")).toHaveText("Night 1");
  // Later live controls require Day 1, not the planning table. Advance through real controls.
  await page.getByRole("button", { name: "Mafia asleep" }).click();
  await page.getByRole("button", { name: "Begin round zero" }).click();
  // Header/privacy/hardening terminate in their reachable gameplay branch above.
  stage("fullscreen-live-geometry");
  const enterFullscreen = page.getByRole("button", { name: "Enter fullscreen" });
  const fullscreenCapability = await page.evaluate(() => {
    const standalone =
      navigator.standalone === true || matchMedia("(display-mode: standalone)").matches;
    return (
      !standalone &&
      ((typeof document.documentElement.requestFullscreen === "function" &&
        document.fullscreenEnabled !== false) ||
        (typeof document.documentElement.webkitRequestFullscreen === "function" &&
          document.webkitFullscreenEnabled !== false))
    );
  });
  if ((await enterFullscreen.count()) !== (fullscreenCapability ? 1 : 0))
    throw new Error("Fullscreen affordance differs from native capability/standalone gate");
  if (fullscreenCapability) {
    await enterFullscreen.click();
    await page.waitForFunction(() =>
      Boolean(document.fullscreenElement || document.webkitFullscreenElement),
    );
    await page.getByRole("button", { name: "Exit fullscreen" }).waitFor();
  } else
    console.log(
      "Fullscreen unsupported/standalone: native gate PASS; continuing live layout and gameplay",
    );
  await assertAccessibleControls("Fullscreen live game");
  await assertCoreTargets("Fullscreen live game");
  await assertCoreLayout("Fullscreen live game");
  if ((await page.locator(".player-seat").count()) !== 10) {
    throw new Error("Expected ten player seats on the live table");
  }
  if ((await page.locator(".host-seat").count()) !== 0) {
    throw new Error("The live table must not render a Host tile");
  }
  // Measure both conditional states; create the populated panel through its real card action.
  if (await page.locator(".nomination-panel").count())
    throw new Error("Empty Day must not render Voting order");
  await page.locator('.seat-anchor[data-seat="1"] .player-seat').click();
  await page.getByRole("region", { name: "Voting order", exact: true }).waitFor();
  const geometry = await page.evaluate(() => {
    const box = (selector) => {
      const element = document.querySelector(selector);
      if (!(element instanceof HTMLElement)) throw new Error(`Missing ${selector}`);
      const bounds = element.getBoundingClientRect();
      return {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        width: bounds.width,
        height: bounds.height,
      };
    };
    const appShell = document.querySelector(".app-shell");
    if (!(appShell instanceof HTMLElement)) throw new Error("Missing application shell");
    const table = document.querySelector(".round-table");
    if (!(table instanceof HTMLElement)) throw new Error("Missing round table");
    const headerTitle = document.querySelector(".game-shell .game-header h1");
    if (!(headerTitle instanceof HTMLElement)) throw new Error("Missing game header title");
    const headerTitleBox = headerTitle.getBoundingClientRect();
    const cards = [...document.querySelectorAll(".table-card")].map((element) => {
      const box = element.getBoundingClientRect();
      return {
        label: element.getAttribute("aria-label"),
        layoutWidth: parseFloat(getComputedStyle(element).width),
        layoutHeight: parseFloat(getComputedStyle(element).height),
        scale:
          getComputedStyle(element).scale === "none"
            ? 1
            : parseFloat(getComputedStyle(element).scale),
        emphasized: element.matches(".has-active-emphasis .is-current"),
        voted: element.matches(".is-voted:not(.is-current)"),
        left: box.left,
        right: box.right,
        top: box.top,
        bottom: box.bottom,
        width: box.width,
        height: box.height,
        centerX: box.left + box.width / 2,
        centerY: box.top + box.height / 2,
      };
    });
    const seatActions = [...document.querySelectorAll(".seat-actions")].map((element) => {
      const bounds = element.getBoundingClientRect();
      return {
        left: bounds.left,
        right: bounds.right,
        top: bounds.top,
        bottom: bounds.bottom,
        owner: element
          .closest(".seat-anchor")
          ?.querySelector(".table-card")
          ?.getAttribute("aria-label"),
      };
    });
    const phaseTitleBox = box(".game-shell .game-header h1");
    const phaseTitleObstructions = [...document.querySelectorAll(".seat-actions")].filter(
      (element) => {
        const bounds = element.getBoundingClientRect();
        return !(
          bounds.right <= phaseTitleBox.left ||
          bounds.left >= phaseTitleBox.right ||
          bounds.bottom <= phaseTitleBox.top ||
          bounds.top >= phaseTitleBox.bottom
        );
      },
    );
    return {
      appScroll: { left: appShell.scrollLeft, top: appShell.scrollTop },
      cards,
      seatActions,
      essential: {
        game: box(".game-shell"),
        header: box(".game-header"),
        phaseTitle: phaseTitleBox,
        toolbar: box(".app-fixed-toolbar"),
        table: box(".table-workspace"),
        rail: box(".live-side-panel.has-live-utilities"),
        timer: box(".timer-panel"),
        voting: box(".nomination-panel"),
        music: box(".live-side-panel .youtube-dock"),
      },
      headerTitle: {
        left: headerTitleBox.left,
        right: headerTitleBox.right,
        top: headerTitleBox.top,
        bottom: headerTitleBox.bottom,
      },
      phaseTitleObstructionCount: phaseTitleObstructions.length,
      viewportWidth: innerWidth,
      viewportHeight: innerHeight,
      documentWidth: document.documentElement.scrollWidth,
      documentHeight: document.documentElement.scrollHeight,
    };
  });
  if (geometry.cards.length !== 10) throw new Error("Expected ten player cards with no host tile");
  if (geometry.appScroll.left !== 0 || geometry.appScroll.top !== 0) {
    throw new Error(
      `Live application shell retained scrolling: ${JSON.stringify(geometry.appScroll)}`,
    );
  }
  for (const [name, bounds] of Object.entries(geometry.essential)) {
    if (
      bounds.width <= 0 ||
      bounds.height <= 0 ||
      bounds.left < -1 ||
      bounds.top < -1 ||
      bounds.right > geometry.viewportWidth + 1 ||
      bounds.bottom > geometry.viewportHeight + 1
    ) {
      throw new Error(`${name} is outside the fixed viewport: ${JSON.stringify(bounds)}`);
    }
  }
  const fullscreenExitSafeArea = fullscreenCapability
    ? await page.locator(".fullscreen-button").boundingBox()
    : null;
  if (
    fullscreenExitSafeArea !== null &&
    geometry.headerTitle.left < fullscreenExitSafeArea.x + fullscreenExitSafeArea.width &&
    geometry.headerTitle.right > fullscreenExitSafeArea.x &&
    geometry.headerTitle.top < fullscreenExitSafeArea.y + fullscreenExitSafeArea.height &&
    geometry.headerTitle.bottom > fullscreenExitSafeArea.y
  ) {
    throw new Error(
      `Game header title overlaps the fullscreen exit safe area: ${JSON.stringify(geometry.headerTitle)}`,
    );
  }
  assertCardSizes(geometry.cards);
  assertRailMaterial(await readRailMaterial());

  for (let leftIndex = 0; leftIndex < geometry.cards.length; leftIndex += 1) {
    for (let rightIndex = leftIndex + 1; rightIndex < geometry.cards.length; rightIndex += 1) {
      const left = geometry.cards[leftIndex];
      const right = geometry.cards[rightIndex];
      if (left === undefined || right === undefined) continue;
      const overlaps =
        Math.min(left.right, right.right) > Math.max(left.left, right.left) &&
        Math.min(left.bottom, right.bottom) > Math.max(left.top, right.top);
      if (overlaps)
        throw new Error(`${left.label ?? "Table card"} overlaps ${right.label ?? "Table card"}`);
    }
  }
  if (geometry.documentWidth > geometry.viewportWidth) {
    throw new Error("Live layout clips horizontally");
  }
  if (geometry.documentHeight > geometry.viewportHeight + 1) {
    throw new Error(
      `Primary live layout scrolls vertically (${geometry.documentHeight}px > ${geometry.viewportHeight}px)`,
    );
  }
  if (geometry.phaseTitleObstructionCount > 0) {
    throw new Error(
      `Phase title is obstructed by ${geometry.phaseTitleObstructionCount} seat control group(s)`,
    );
  }
  for (const card of geometry.cards) {
    if (card.top < 0 || card.bottom > geometry.viewportHeight) {
      throw new Error(`${card.label ?? "Table card"} is outside the fixed viewport`);
    }
  }
  for (const actions of geometry.seatActions) {
    if (
      actions.left < 0 ||
      actions.right > geometry.viewportWidth ||
      actions.top < 0 ||
      actions.bottom > geometry.viewportHeight
    ) {
      throw new Error(`Seat actions are outside the fixed viewport: ${JSON.stringify(actions)}`);
    }
    for (const card of geometry.cards) {
      if (card.label === actions.owner) continue;
      const overlaps =
        Math.min(actions.right, card.right) - Math.max(actions.left, card.left) > 1 &&
        Math.min(actions.bottom, card.bottom) - Math.max(actions.top, card.top) > 1;
      if (overlaps) {
        throw new Error(
          `${actions.owner ?? "Seat"} actions overlap ${card.label ?? "another card"}`,
        );
      }
    }
  }

  for (const seconds of [60, 30, 10]) {
    await page.getByRole("button", { name: `Start ${seconds} second timer` }).click();
    await page.getByRole("button", { name: "Pause timer" }).click();
  }
  const audioStarts = await page.evaluate(() => window.__mafiaAudioStarts);
  if (
    audioStarts.length !== 3 ||
    audioStarts.some((delay, index) => Math.abs(delay - [50, 20, 0][index]) > 0.001)
  ) {
    throw new Error(`Timer warning chimes were not scheduled at 10 seconds: ${audioStarts}`);
  }
  const musicDock = page.getByRole("region", { name: "Table music dock", exact: true });
  await musicDock.getByRole("button", { name: "Music fade in", exact: true }).waitFor();
  await musicDock.getByRole("button", { name: "Quick music fade out", exact: true }).waitFor();
  await musicDock.getByRole("button", { name: "Slow music fade out", exact: true }).waitFor();
  if (
    (await page.getByLabel("Choose next YouTube track").count()) !== 0 ||
    (await page.getByRole("button", { name: "Set next track" }).count()) !== 0
  ) {
    throw new Error(
      "YouTube playlist order must not expose an application-level next-track override",
    );
  }
  await page.locator(".game-shell.phase-day").waitFor();
  const dayTitleGeometry = await page.evaluate(() => {
    const title = document.querySelector(".game-shell .game-header h1");
    if (!(title instanceof HTMLElement)) throw new Error("Missing day phase title");
    const titleBox = title.getBoundingClientRect();
    const obstructions = [...document.querySelectorAll(".seat-actions, .table-card")]
      .filter((element) => {
        const box = element.getBoundingClientRect();
        return !(
          box.right <= titleBox.left ||
          box.left >= titleBox.right ||
          box.bottom <= titleBox.top ||
          box.top >= titleBox.bottom
        );
      })
      .map((element) => {
        const box = element.getBoundingClientRect();
        return {
          className: element.className,
          label: element.getAttribute("aria-label"),
          rect: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
        };
      });
    return {
      title: {
        left: titleBox.left,
        right: titleBox.right,
        top: titleBox.top,
        bottom: titleBox.bottom,
      },
      obstructions,
    };
  });
  if (dayTitleGeometry.obstructions.length > 0) {
    throw new Error(`Day phase title obstruction: ${JSON.stringify(dayTitleGeometry)}`);
  }
  const activeSeat = page.locator('.player-seat[aria-current="step"]');
  await activeSeat.waitFor();
  await assertSupportedPlayerLighting(activeSeat, "Current player card");
  const selectLightingRenderer = async (value) => {
    await page.getByRole("button", { name: "Open developer menu" }).click();
    await enterDeveloperSection(page, "visual");
    const requestedRenderer = await page
      .locator(".app-shell")
      .getAttribute("data-lighting-renderer-requested");
    const wantsVgpu = value === "vgpu";
    if ((requestedRenderer === "vgpu") !== wantsVgpu) {
      const quality = page.getByRole("combobox", { name: "Graphics quality" });
      await quality.focus();
      await quality.selectOption(wantsVgpu ? "balanced" : "saver");
    }
    await page.getByRole("button", { name: "Close developer menu" }).click();
  };

  await selectLightingRenderer("legacy");
  await page.locator('.app-shell[data-lighting-renderer="legacy"]').waitFor();
  const legacyEvidence = await activeSeat.evaluate((card) => {
    const table = document.querySelector(".round-table");
    return {
      cardAnimation: getComputedStyle(card).animationName,
      tableBackground: table === null ? "" : getComputedStyle(table, "::before").backgroundImage,
    };
  });
  legacyEvidence.publicLight = await assertSupportedPlayerLighting(
    activeSeat,
    "CSS persistent public lighting",
  );
  if (!legacyEvidence.tableBackground.includes("gradient")) {
    throw new Error(`Legacy lighting changed: ${JSON.stringify(legacyEvidence)}`);
  }
  const legacyLightingScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-legacy.png");
  stage("legacy-and-reduced-motion-lighting");
  await page.screenshot({ path: legacyLightingScreenshotPath, fullPage: true });

  await page.emulateMedia({ reducedMotion: "reduce" });
  const reducedMotionEvidence = await activeSeat.evaluate((card) => {
    const table = document.querySelector(".round-table");
    return {
      player: getComputedStyle(card).animationName,
      tableBackground: table === null ? "" : getComputedStyle(table, "::before").backgroundImage,
    };
  });
  if (
    reducedMotionEvidence.player !== "none" ||
    !reducedMotionEvidence.tableBackground.includes("gradient")
  ) {
    throw new Error(
      `Reduced motion must preserve static CSS lighting: ${JSON.stringify(reducedMotionEvidence)}`,
    );
  }
  await assertSupportedPlayerLighting(activeSeat, "Reduced-motion static public lighting");
  await page.emulateMedia({ reducedMotion: "no-preference" });

  await selectLightingRenderer("vgpu");
  await page.locator('.app-shell[data-lighting-renderer-requested="vgpu"]').waitFor();
  await page.waitForFunction(() => {
    const shell = document.querySelector(".app-shell");
    return (
      (document.querySelector(".vgpu-table-lighting")?.getAttribute("data-vgpu-ready") === "true" &&
        document
          .querySelector('.player-seat[aria-current="step"] .vgpu-player-lighting')
          ?.getAttribute("data-vgpu-ready") === "true") ||
      shell?.getAttribute("data-vgpu-status") === "fallback"
    );
  });
  const effectiveVgpuRenderer = await page
    .locator(".app-shell")
    .getAttribute("data-lighting-renderer");
  let fallbackVisible = false;
  if (effectiveVgpuRenderer === "legacy") {
    await page.getByRole("button", { name: "Open developer menu" }).click();
    await enterDeveloperSection(page, "visual");
    fallbackVisible = await page.getByText("V-GPU unavailable — using existing CSS").isVisible();
    await page.getByRole("button", { name: "Close developer menu" }).click();
  }
  const vgpuEvidence = await page.evaluate(() => ({
    requested: document
      .querySelector(".app-shell")
      ?.getAttribute("data-lighting-renderer-requested"),
    effective: document.querySelector(".app-shell")?.getAttribute("data-lighting-renderer"),
    tableReady: document.querySelector(".vgpu-table-lighting")?.getAttribute("data-vgpu-ready"),
    playerReady: document
      .querySelector('.player-seat[aria-current="step"] .vgpu-player-lighting')
      ?.getAttribute("data-vgpu-ready"),
    playerCanvas: (() => {
      const canvas = document.querySelector(
        '.player-seat[aria-current="step"] .vgpu-player-lighting',
      );
      if (!(canvas instanceof HTMLCanvasElement)) return null;
      const bounds = canvas.getBoundingClientRect();
      return {
        width: canvas.width,
        height: canvas.height,
        cssWidth: bounds.width,
        cssHeight: bounds.height,
      };
    })(),
  }));
  vgpuEvidence.fallbackVisible = fallbackVisible;
  if (
    vgpuEvidence.requested !== "vgpu" ||
    (vgpuEvidence.effective === "vgpu"
      ? vgpuEvidence.tableReady !== "true" || vgpuEvidence.playerReady !== "true"
      : vgpuEvidence.effective !== "legacy" || !vgpuEvidence.fallbackVisible)
  ) {
    throw new Error(
      `V-GPU renderer neither became ready nor fell back: ${JSON.stringify(vgpuEvidence)}`,
    );
  }
  const vgpuTableLightingEvidence = await assertSupportedTableLighting(
    page,
    "V-GPU table lighting",
  );
  const vgpuPlayerLightingEvidence = await assertSupportedPlayerLighting(
    activeSeat,
    "V-GPU current player card",
  );
  const vgpuLightingScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-vgpu.png");
  await page.screenshot({ path: vgpuLightingScreenshotPath, fullPage: true });
  let vgpuPlayerLightingScreenshotPath = null;
  let vgpuPlayerCanvasScreenshotPath = null;
  if (vgpuEvidence.effective === "vgpu") {
    vgpuPlayerLightingScreenshotPath = tableScreenshotPath.replace(/\.png$/i, "-vgpu-player.png");
    const vgpuPlayerBox = await activeSeat.boundingBox();
    if (vgpuPlayerBox === null) throw new Error("V-GPU current player card has no layout box");
    await page.screenshot({
      path: vgpuPlayerLightingScreenshotPath,
      clip: {
        x: Math.max(0, vgpuPlayerBox.x - 24),
        y: Math.max(0, vgpuPlayerBox.y - 24),
        width: vgpuPlayerBox.width + 48,
        height: vgpuPlayerBox.height + 48,
      },
    });
    vgpuPlayerCanvasScreenshotPath = tableScreenshotPath.replace(
      /\.png$/i,
      "-vgpu-player-canvas.png",
    );
    const isolationStyle = await page.addStyleTag({
      content: `
        .player-seat[aria-current="step"] {
          background: #000 !important;
          border-color: transparent !important;
          box-shadow: none !important;
        }
        .player-seat[aria-current="step"] > :not(.vgpu-player-lighting, .active-player-lighting) {
          visibility: hidden !important;
        }
      `,
    });
    await activeSeat.locator(".vgpu-player-lighting").screenshot({
      path: vgpuPlayerCanvasScreenshotPath,
    });
    await isolationStyle.evaluate((style) => style.remove());
  }

  await page.getByRole("button", { name: "Open developer menu" }).click();
  await enterDeveloperSection(page, "visual");
  if (await page.getByRole("button", { name: /player LEDs/i }).count()) {
    throw new Error("The retired Player LEDs switch must not be offered");
  }
  await page.getByRole("button", { name: "Close developer menu" }).click();
  const alwaysEnabledPlayerLightingEvidence = await assertSupportedPlayerLighting(
    activeSeat,
    "Always-enabled current player card",
  );
  const independentTableLightingEvidence = await assertSupportedTableLighting(
    page,
    "Independent table lighting",
  );
  await page.getByRole("button", { name: "Open developer menu" }).click();
  await enterDeveloperSection(page, "visual");
  await page.getByRole("button", { name: "Disable player glow pulse" }).click();
  await page.getByLabel("Player glow pulse speed").fill("2.5");
  await page.getByLabel("Player glow pulse strength").fill("40");
  await page.getByRole("button", { name: "Close developer menu" }).click();
  await page
    .locator(
      '.app-shell[data-player-pulse="disabled"][data-player-pulse-speed="2.5"][data-player-pulse-strength="0.4"]',
    )
    .waitFor();
  const playerPulseEvidence = await page.locator(".app-shell").evaluate((shell) => ({
    enabled: shell.getAttribute("data-player-pulse"),
    speed: shell.getAttribute("data-player-pulse-speed"),
    strength: shell.getAttribute("data-player-pulse-strength"),
  }));
  if (
    playerPulseEvidence.enabled !== "disabled" ||
    playerPulseEvidence.speed !== "2.5" ||
    playerPulseEvidence.strength !== "0.4"
  ) {
    throw new Error(
      `Player pulse controls did not persist live values: ${JSON.stringify(playerPulseEvidence)}`,
    );
  }
  await page.getByRole("button", { name: "Open developer menu" }).click();
  await enterDeveloperSection(page, "visual");
  await page.getByRole("button", { name: "Enable player glow pulse" }).click();
  await page.getByLabel("Player glow pulse speed").fill("1");
  await page.getByLabel("Player glow pulse strength").fill("5");
  await page.getByRole("button", { name: "Close developer menu" }).click();
  await page
    .locator(
      '.app-shell[data-player-pulse="enabled"][data-player-pulse-speed="1"][data-player-pulse-strength="0.05"]',
    )
    .waitFor();
  await page.screenshot({ path: tableScreenshotPath, fullPage: true });
  if (fullscreenCapability) {
    await page.getByRole("button", { name: "Exit fullscreen" }).click();
    await page.waitForFunction(
      () => !document.fullscreenElement && !document.webkitFullscreenElement,
    );
  }
  assertNoPageErrors();
  // Retain ordinary UI regressions, then qualify the single current canonical path.
  console.log("Legacy UI regression journey: PASS (federation journey still required)");
  await page.goto(new URL("/health/ready", expectedOrigin).href);
  await page.evaluate(() => localStorage.clear());
  mockSessions.clear();
  await verifyFederationJourney();
  assertNoPageErrors();
  stage("complete");
  console.log(
    `UI browser verification: PASS ${JSON.stringify({ playersScreenshotPath, selectionScreenshotPath, screenshotPath, tableScreenshotPath, legacyLightingScreenshotPath, vgpuLightingScreenshotPath, vgpuPlayerLightingScreenshotPath, vgpuPlayerCanvasScreenshotPath, vgpuEvidence, vgpuTableLightingEvidence, vgpuPlayerLightingEvidence, reducedMotionEvidence, alwaysEnabledPlayerLightingEvidence, independentTableLightingEvidence, playerPulseEvidence })}`,
  );
} catch (error) {
  console.error(
    `UI_TERMINAL ${JSON.stringify({ mode: verificationMode, stage: terminalStage, result: "FAIL", error: error.message })}`,
  );
  if (!page.isClosed()) {
    const diagnostic = await page
      .evaluate(() => ({
        phase: document.querySelector(".game-shell")?.className,
        body: document.body.innerText,
        state: localStorage.getItem("mafia-dashboard.game-session.v5"),
        boxes: [
          ...document.querySelectorAll(
            ".game-header h1, .fullscreen-button, .round-table, .player-seat, .live-side-panel, .table-vote-center, .table-advance button",
          ),
        ].map((element) => ({
          selector: element.className,
          label: element.getAttribute("aria-label"),
          box: element.getBoundingClientRect().toJSON(),
          scale: getComputedStyle(element).scale,
        })),
      }))
      .catch(() => null);
    writeFileSync(
      (
        process.env.UI_FAILURE_SCREENSHOT ?? screenshotPath.replace(/\.png$/i, "-failure.png")
      ).replace(/\.png$/i, "-diagnostic.json"),
      JSON.stringify(
        {
          mode: verificationMode,
          stage: terminalStage,
          error: error.message,
          pageErrors,
          routeErrors,
          diagnostic,
        },
        null,
        2,
      ),
    );
    await page
      .screenshot({
        path:
          process.env.UI_FAILURE_SCREENSHOT ?? screenshotPath.replace(/\.png$/i, "-failure.png"),
        animations: "disabled",
      })
      .catch(() => {});
  }
  throw error;
} finally {
  await closeBrowser();
}
