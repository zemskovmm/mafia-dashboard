// Exercise a local rehearsal with real Web Audio and a synthetic room microphone.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { chromium } from "@playwright/test";

const [file, ...packs] = process.argv.slice(2);
assert.ok(file?.endsWith(".html"));
const browser = await chromium.launch({
  executablePath: process.env.ATLAS_CHROMIUM,
  chromiumSandbox: true,
  args: ["--mute-audio", "--use-fake-device-for-media-stream", "--use-fake-ui-for-media-stream"],
});
try {
  const page = await browser.newPage({
    offline: true,
    viewport: { width: 1024, height: 768 },
    acceptDownloads: true,
  });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err.message.slice(0, 120)));
  page.on("request", (req) => {
    if (/^https?:/.test(req.url())) errors.push("Unexpected network request");
  });
  await page.addInitScript(() => {
    const meter = (window.meter = { starts: 0, stops: 0, mic: 0, tracks: [] });
    for (const [key, field] of [
      ["start", "starts"],
      ["stop", "stops"],
    ]) {
      const method = window.AudioBufferSourceNode.prototype[key];
      window.AudioBufferSourceNode.prototype[key] = function (...args) {
        meter[field]++;
        return method.apply(this, args);
      };
    }
    window.navigator.mediaDevices.getUserMedia = async () => {
      meter.mic++;
      const ctx = new window.AudioContext();
      await ctx.resume();
      const osc = ctx.createOscillator(),
        dest = ctx.createMediaStreamDestination();
      osc.connect(dest);
      osc.start();
      meter.tracks = dest.stream.getTracks();
      return dest.stream;
    };
  });
  await page.goto(pathToFileURL(file).href);
  const btn = (name) => page.getByRole("button", { name, exact: true });
  const count = () => page.evaluate(() => window.meter.starts);
  const cue = (i) => page.locator(`[data-cue="${i}"]`);
  const sounds = async (action, amount) => {
    const before = await count();
    await action();
    await page.waitForFunction((n) => window.meter.starts >= n, before + amount);
    assert.equal(await count(), before + amount);
  };
  await btn("English UI").click();
  assert.equal(await page.locator("[data-cue]").count(), 23);
  await cue(0).click();
  assert.equal(await count(), 0);
  await btn("Atlas").click();
  assert.equal(await page.evaluate(() => window.meter.mic), 0);
  assert.equal(await btn("Start recording").isDisabled(), true);
  if (packs.length) await page.getByLabel("Import voice packs").setInputFiles(packs);
  await page.waitForFunction(() => window.document.querySelectorAll("select option").length === 8);
  const voice = page.locator("select");
  const options = await voice.locator("option").evaluateAll((nodes) => nodes.map((el) => el.value));
  assert.equal(new Set(options).size, 8);
  for (const id of options) {
    await voice.selectOption(id);
    await sounds(() => btn("Sound check").click(), 3);
    await btn("Stop sound").click();
  }
  console.log("Verified silent startup, explicit consent gate and all eight voice previews.");
  for (const lang of ["ru", "en"]) {
    await voice.selectOption(`${lang}-calm`);
    await btn("Enable Atlas").click();
    const sizes = [1, 2, 3, 2, 2, 2, 2, 2, 2, 2, 2, 2, 4, 1, 3, 2, 4, 1, 2, 1, 3, 1, 1];
    for (const [i, n] of sizes.entries()) {
      await sounds(() => cue(i).click(), n);
      if (i === 13) {
        await sounds(() => btn("Say stop").click(), 1);
        await sounds(() => btn("Say count: 5").click(), 1);
      }
      if (i === 19) {
        await sounds(() => btn("Call Don").click(), 1);
        await sounds(() => btn("Call Sheriff").click(), 1);
      }
    }
    const stopped = await page.evaluate(() => window.meter.stops);
    await btn("Mute Atlas").click();
    assert.ok((await page.evaluate(() => window.meter.stops)) > stopped);
    const after = await count();
    await cue(3).click();
    assert.equal(await count(), after);
    await btn("Atlas").click();
    console.log(lang, "23 guided transitions, vote count, stop, private-window calls, mute passed");
  }
  await page.getByLabel("Everyone has agreed to recording").check();
  await btn("Start recording").click();
  await btn("Stop recording").waitFor();
  await btn("Enable Atlas").click();
  await btn("Mute Atlas").click();
  await btn("Stop recording").waitFor();
  await page.waitForTimeout(2600);
  await btn("Stop recording").click();
  await page.waitForFunction(
    () =>
      window.meter.tracks.length > 0 && window.meter.tracks.every((t) => t.readyState === "ended"),
  );
  await btn("Atlas").click();
  const saved = page.getByRole("button", { name: /^Download/ });
  await saved.first().waitFor();
  const download = async (locator) => {
    const [file] = await Promise.all([page.waitForEvent("download"), locator.click()]);
    const raw = await readFile(await file.path());
    assert.ok(raw.length > 1024);
    assert.match(file.suggestedFilename(), /^atlas-room-.*\.(webm|m4a|ogg)$/);
    const duration = await page.evaluate(
      async (data) => {
        const ctx = new window.AudioContext();
        try {
          return (await ctx.decodeAudioData(Uint8Array.from(data).buffer)).duration;
        } finally {
          await ctx.close();
        }
      },
      [...raw],
    );
    assert.ok(duration > 1);
    return raw.length;
  };
  const bytes = await download(saved.first());
  await page.reload();
  await btn("English UI").click();
  await btn("Atlas").click();
  assert.equal(await download(saved.first()), bytes);
  await page.getByLabel("Everyone has agreed to recording").check();
  await btn("Start recording").click();
  await btn("Stop recording").waitFor();
  const records = () =>
    page.evaluate(async () => {
      const db = await new Promise((resolve) => {
        const req = window.indexedDB.open("atlas-room-v1");
        req.onsuccess = () => resolve(req.result);
      });
      const tx = db.transaction("audio");
      const keys = tx.objectStore("audio").getAllKeys();
      await new Promise((resolve) => {
        tx.oncomplete = resolve;
      });
      db.close();
      return keys.result.filter((key) => key[1] === "takes").length;
    });
  await page.waitForTimeout(2600);
  assert.equal(await records(), 2);
  await page.reload();
  await btn("English UI").click();
  await btn("Atlas").click();
  assert.equal(await records(), 2);
  await saved.nth(1).waitFor();
  const recovered = await download(saved.first());
  console.log(
    "Synthetic room recording, release, reload and interrupted-take recovery decoded:",
    bytes,
    recovered,
    "bytes",
  );
  await page.evaluate(async () => {
    const db = await new Promise((resolve) => {
      const req = window.indexedDB.open("atlas-room-v1");
      req.onsuccess = () => resolve(req.result);
    });
    const tx = db.transaction("audio", "readwrite");
    for (const owner of ["different-club", "different-host"]) {
      const id = new Date().toISOString();
      tx.objectStore("audio").add({ id, type: "audio/webm", complete: true }, [owner, "takes", id]);
    }
    await new Promise((resolve) => {
      tx.oncomplete = resolve;
    });
    db.close();
  });
  await page.reload();
  await btn("English UI").click();
  await btn("Atlas").click();
  await saved.nth(1).waitFor();
  assert.equal(await records(), 4);
  assert.equal(await saved.count(), 2);
  console.log("Only the current owner’s recordings were offered.");
  for (const width of [390, 820, 1024, 1366]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(
      await page.evaluate(() => {
        const root = window.document.documentElement;
        const dialog = window.document.querySelector("dialog");
        return root.scrollWidth <= root.clientWidth && dialog.scrollWidth <= dialog.clientWidth + 1;
      }),
    );
  }
  assert.deepEqual(errors, []);
  console.log("Responsive layout, no page exceptions or external requests.");
} finally {
  await browser.close();
}
