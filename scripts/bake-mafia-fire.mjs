/* global navigator, GPUTextureUsage, GPUBufferUsage, GPUMapMode */
// Authoring only: node scripts/bake-mafia-fire.mjs > new-fire.webp
// The original fourteen-layer shader runs here, never on a player's device.
import { Buffer } from "node:buffer";
import { chromium } from "@playwright/test";
import sharp from "sharp";

// Two seconds at 60 fps, arranged in twelve columns and ten rows.
const width = 128 * 12;
const height = 176 * 10;
const shader = /* wgsl */ `
const red = vec3f(1.0, 0.19, 0.15);
fn fire_hash(p: vec3f) -> f32 {
  let q = fract(p * 0.3183099 + vec3f(0.11, 0.27, 0.37));
  let r = q * 17.0;
  return fract(r.x * r.y * r.z * (r.x + r.y + r.z));
}

fn fire_noise(p: vec3f) -> f32 {
  let cell = floor(p);
  let f = fract(p);
  let u = f * f * (3.0 - 2.0 * f);
  return mix(
    mix(
      mix(fire_hash(cell), fire_hash(cell + vec3f(1.0, 0.0, 0.0)), u.x),
      mix(fire_hash(cell + vec3f(0.0, 1.0, 0.0)), fire_hash(cell + vec3f(1.0, 1.0, 0.0)), u.x),
      u.y,
    ),
    mix(
      mix(fire_hash(cell + vec3f(0.0, 0.0, 1.0)), fire_hash(cell + vec3f(1.0, 0.0, 1.0)), u.x),
      mix(fire_hash(cell + vec3f(0.0, 1.0, 1.0)), fire_hash(cell + vec3f(1.0, 1.0, 1.0)), u.x),
      u.y,
    ),
    u.z,
  );
}

fn fire_fbm(p: vec3f) -> f32 {
  return 0.57 * fire_noise(p)
    + 0.28 * fire_noise(p * 2.07 + vec3f(3.1))
    + 0.15 * fire_noise(p * 4.13 + vec3f(8.3));
}

fn screen_to_straight_alpha(screenEmission: vec3f) -> vec4f {
  let emission = clamp(screenEmission, vec3f(0.0), vec3f(1.0));
  let alpha = max(max(emission.r, emission.g), emission.b);
  if (alpha <= 0.0001) {
    return vec4f(0.0);
  }
  // Fixed prototype reference material; production card gradients can differ.
  let backdrop = vec3f(23.0 / 255.0, 20.0 / 255.0, 22.0 / 255.0);
  let screened = 1.0 - (1.0 - backdrop) * (1.0 - emission);
  let colour = clamp(
    (screened - backdrop * (1.0 - alpha)) / alpha,
    vec3f(0.0),
    vec3f(1.0),
  );
  return vec4f(colour, alpha);
}

fn player_fire(uv: vec2f, seconds: f32) -> vec3f {
  let x = uv.x;
  let y = uv.y;
  let t = seconds * 1.6 * 0.65;
  let rise = y / 0.85;
  var sum = vec3f(0.0);
  var absorption = 0.0;
  for (var i = 0; i < 14; i++) {
    let z = f32(i) / 13.0 - 0.5;
    var p = vec3f(x * 5.3, rise * 3.2 - t * 2.0, z * 2.0 + 9.0);
    let bend = fire_fbm(vec3f(x * 3.0, rise * 2.0 - t * 0.75, z + 7.0));
    p.x += (bend - 0.5) * (1.2 + rise * 2.1);
    p.y += 0.5 * fire_fbm(p * 0.65 + vec3f(4.0));
    let noise = fire_fbm(p);
    let detail = fire_noise(p * 7.1 + vec3f(0.0, -t, 0.0));
    let root = 0.24 + 0.22 * fire_noise(vec3f(x * 7.0, 0.0, 4.0));
    let field = noise - rise * 0.53 + root - 0.47 - abs(z) * 0.19;
    var body = smoothstep(-0.025, 0.055, field)
      * (1.0 - smoothstep(0.16, 0.30, field));
    body *= 0.65 + 0.35 * detail;
    let tip = 1.0 - smoothstep(0.64, 1.05, rise);
    let density = body * tip * 0.15;
    let temperature = clamp(field * 2.8 + (1.0 - rise) * 0.4 + detail * 0.14, 0.0, 1.0);
    // Shade the outline's semantic hue; hotter sheets lighten without turning yellow.
    var colour = red * mix(0.78, 1.0, smoothstep(0.06, 0.5, temperature));
    colour = mix(colour, mix(red, vec3f(1.0), 0.35), pow(temperature, 3.0));
    sum += (1.0 - absorption) * colour * density;
    absorption += (1.0 - absorption) * density * 0.64;
  }
  // Protect card content in the same way as the reference sample.
  let side = pow(abs(x * 2.0 - 1.0), 1.4);
  let reading = 1.0 - 0.77 * exp(-pow(abs((x - 0.5) / 0.29), 4.0) - pow(abs((y - 0.52) / 0.24), 4.0));
  let edge = smoothstep(0.0, 0.025, x) * smoothstep(0.0, 0.025, 1.0 - x);
  let base = exp(-y * 24.0) * (0.55 + 0.45 * fire_noise(vec3f(x * 44.0, t * 0.7, 1.0)));
  sum += red * 0.27 * base;
  sum *= 0.50 * 1.5 * reading * edge * mix(0.65, 1.0, side);
  return sum;
}

@vertex fn vertex(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
  let p = array(vec2f(-1, -1), vec2f(-1, 3), vec2f(3, -1));
  return vec4f(p[i], 0, 1);
}

@fragment fn fragment(@builtin(position) position: vec4f) -> @location(0) vec4f {
  let tile = position.xy / vec2f(128.0, 176.0);
  let seconds = (floor(tile.y) * 12.0 + floor(tile.x)) / 60.0;
  let uv = vec2f(fract(tile.x), 1.0 - fract(tile.y));
  // Crossfade the last quarter second into the lead-in, before converting to alpha.
  var light = player_fire(uv, seconds + 0.25);
  if (seconds > 1.75) {
    light = mix(light, player_fire(uv, seconds - 1.75), smoothstep(1.75, 2.0, seconds));
  }
  return screen_to_straight_alpha(light);
}
`;

const browser = await chromium.launch({ channel: "chromium" });
try {
  const page = await browser.newPage();
  await page.route("**/*", (route) =>
    route.fulfill({ contentType: "text/html", body: "<!doctype html>" }),
  );
  await page.goto("https://bake.test/");
  const pixels = await page.evaluate(
    async ({ width, height, shader }) => {
      const adapter = await navigator.gpu?.requestAdapter();
      if (!adapter) throw new Error("WebGPU is required to bake the flame atlas");
      const gpu = await adapter.requestDevice();
      const module = gpu.createShaderModule({ code: shader });
      const format = "rgba8unorm";
      const pipeline = await gpu.createRenderPipelineAsync({
        layout: "auto",
        vertex: { module, entryPoint: "vertex" },
        fragment: { module, entryPoint: "fragment", targets: [{ format }] },
      });
      const texture = gpu.createTexture({
        size: [width, height],
        format,
        usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC,
      });
      const data = gpu.createBuffer({
        size: width * height * 4,
        usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
      });
      const encoder = gpu.createCommandEncoder();
      const pass = encoder.beginRenderPass({
        colorAttachments: [{ view: texture.createView(), loadOp: "clear", storeOp: "store" }],
      });
      pass.setPipeline(pipeline);
      pass.draw(3);
      pass.end();
      encoder.copyTextureToBuffer({ texture }, { buffer: data, bytesPerRow: width * 4 }, [
        width,
        height,
      ]);
      gpu.queue.submit([encoder.finish()]);
      await data.mapAsync(GPUMapMode.READ);
      return new Uint8Array(data.getMappedRange()).toBase64();
    },
    { width, height, shader },
  );
  const atlas = await sharp(Buffer.from(pixels, "base64"), { raw: { width, height, channels: 4 } })
    .webp({ quality: 80, alphaQuality: 75, effort: 6 })
    .toBuffer();
  process.stdout.write(atlas);
} finally {
  await browser.close();
}
