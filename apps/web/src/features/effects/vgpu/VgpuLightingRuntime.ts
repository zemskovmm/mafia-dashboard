import type { Effect, Frame, FrameLoopHandle, Gpu, Surface } from "vgpu";
import type * as VgpuModule from "vgpu";
import { DEFAULT_PLAYER_PULSE, type PlayerPulseSettings } from "../lighting-preferences.js";
import { vgpuLightingShader } from "./lighting-shader.js";

export type VgpuLightingModule = Pick<
  typeof VgpuModule,
  "clock" | "effect" | "frame" | "frameLoop" | "init" | "surface"
>;

export type VgpuLightingDescriptor =
  | Readonly<{
      kind: "player";
      primary: readonly [number, number, number];
      secondary: readonly [number, number, number];
    }>
  | Readonly<{ kind: "table"; cycle: "day" | "night" }>;

export const lightingPadding = { player: 96, table: 24 } as const;
const variants = { player: 0, day: 1, night: 2 } as const;

export interface VgpuLightingRegistration {
  readonly ready: Promise<void>;
  readonly dispose: () => void;
}

export interface VgpuLightingRuntime {
  readonly ready: Promise<void>;
  readonly register: (
    canvas: HTMLCanvasElement,
    descriptor: VgpuLightingDescriptor,
  ) => VgpuLightingRegistration;
  readonly setReducedMotion: (reduced: boolean) => void;
  readonly setPlayerPulse: (settings: PlayerPulseSettings) => void;
  readonly dispose: () => void;
}

interface RuntimeEntry {
  readonly canvas: HTMLCanvasElement;
  readonly emitter: Element;
  readonly surface: Surface;
  readonly effect: Effect;
  readonly descriptor: VgpuLightingDescriptor;
  active: boolean;
  ready: boolean;
  cornerRadius: string;
}

const tableColours = {
  day: {
    primary: [1, 0.68, 0.28] as const,
    secondary: [1, 0.88, 0.61] as const,
  },
  night: {
    primary: [0.29, 0.4, 0.85] as const,
    secondary: [0.57, 0.7, 1] as const,
  },
};

const configFor = (entry: RuntimeEntry, time: number, pulse: PlayerPulseSettings) => {
  const descriptor = entry.descriptor;
  const colours = descriptor.kind === "table" ? tableColours[descriptor.cycle] : descriptor;
  const dpr = entry.surface.dpr;
  const padding = lightingPadding[descriptor.kind] * dpr;
  const radius = Number.parseFloat(entry.cornerRadius) || 0;
  const cornerRadius = entry.cornerRadius.endsWith("%")
    ? (Math.max(0, Math.min(...entry.surface.size) - padding * 2) * radius) / 100
    : radius * dpr;
  return {
    resolution: entry.surface.size,
    time,
    variant: variants[descriptor.kind === "table" ? descriptor.cycle : descriptor.kind],
    primary: [...colours.primary, 1],
    secondary: [...colours.secondary, 1],
    geometry: [padding, cornerRadius, dpr, 0],
    pulse: [pulse.speed, pulse.enabled ? pulse.strength : 0, 0, 0],
  };
};

class Runtime implements VgpuLightingRuntime {
  readonly #entries = new Set<RuntimeEntry>();
  readonly #clock;
  readonly #offError;
  readonly #resizeObserver;
  readonly ready: Promise<void>;
  #resolveReady!: () => void;
  #readyResolved = false;
  #loop: FrameLoopHandle | undefined;
  #disposed = false;
  #failed = false;
  #reducedMotion = false;
  #playerPulse: PlayerPulseSettings = DEFAULT_PLAYER_PULSE;

  constructor(
    readonly module: VgpuLightingModule,
    readonly gpu: Gpu,
    readonly onError: (error: unknown) => void,
  ) {
    this.ready = new Promise((resolve) => {
      this.#resolveReady = resolve;
    });
    this.#clock = module.clock(gpu);
    this.#offError = gpu.onError((error) => this.#fail(error));
    this.#resizeObserver = new ResizeObserver((changes) => {
      for (const entry of this.#entries) {
        if (changes.some((change) => change.target === entry.canvas)) {
          entry.cornerRadius = getComputedStyle(entry.emitter).borderTopLeftRadius;
        }
      }
      this.#renderOnce();
    });
    void gpu.gpu.lost.then((info) => {
      if (!this.#disposed) this.#fail(new Error(`WebGPU device lost: ${info.message}`));
    });
  }

  register(
    canvas: HTMLCanvasElement,
    descriptor: VgpuLightingDescriptor,
  ): VgpuLightingRegistration {
    try {
      return this.#register(canvas, descriptor);
    } catch (error) {
      this.#fail(error);
      return { ready: Promise.reject(error), dispose: () => undefined };
    }
  }

  #register(
    canvas: HTMLCanvasElement,
    descriptor: VgpuLightingDescriptor,
  ): VgpuLightingRegistration {
    if (this.#disposed) throw new Error("V-GPU lighting runtime is disposed");
    const target = this.module.surface(this.gpu, canvas, {
      alphaMode: "premultiplied",
      autoResize: true,
      clearColor: [0, 0, 0, 0],
      dpr: [1, 2],
      label: `mafia-lighting-${descriptor.kind}`,
    });
    let shader: Effect;
    try {
      shader = this.module.effect(this.gpu, vgpuLightingShader, {
        blend: "alpha",
        label: `mafia-lighting-${descriptor.kind}`,
      });
    } catch (error) {
      target.dispose();
      throw error;
    }
    const emitter = canvas.closest(".player-seat, .round-table") ?? canvas;
    const entry: RuntimeEntry = {
      canvas,
      emitter,
      surface: target,
      effect: shader,
      descriptor,
      active: true,
      ready: false,
      cornerRadius: getComputedStyle(emitter).borderTopLeftRadius,
    };
    this.#entries.add(entry);
    this.#resizeObserver.observe(canvas);
    const capture = (event: Event) => {
      if (!this.#renderOnce()) event.preventDefault();
    };
    if (descriptor.kind === "table") canvas.addEventListener("capture-card-material", capture);
    let compileTimeout: ReturnType<typeof setTimeout>;
    const compiled = shader.compile({ colors: [target.format] }).then(() => {
      if (!entry.active || this.#disposed) return;
      entry.ready = true;
      if (this.#renderOnce()) {
        this.#syncLoop();
        this.#markReady();
      }
    });
    const timedOut = new Promise<never>((_resolve, reject) => {
      compileTimeout = setTimeout(
        () => reject(new Error("V-GPU lighting shader compilation timed out")),
        8_000,
      );
    });
    const ready = Promise.race([compiled, timedOut])
      .catch((error: unknown) => {
        if (entry.active && !this.#disposed) this.#fail(error);
        throw error;
      })
      .finally(() => clearTimeout(compileTimeout));
    return {
      ready,
      dispose: () => {
        if (!entry.active) return;
        entry.active = false;
        this.#entries.delete(entry);
        this.#resizeObserver.unobserve(canvas);
        canvas.removeEventListener("capture-card-material", capture);
        target.dispose();
        this.#syncLoop();
      },
    };
  }

  setReducedMotion(reduced: boolean): void {
    if (this.#disposed || reduced === this.#reducedMotion) return;
    this.#reducedMotion = reduced;
    this.#syncLoop();
    if (reduced) this.#renderOnce();
  }

  setPlayerPulse(settings: PlayerPulseSettings): void {
    if (this.#disposed) return;
    this.#playerPulse = settings;
    this.#renderOnce();
    this.#syncLoop();
  }

  dispose(): void {
    if (this.#disposed) return;
    this.#disposed = true;
    this.#stopLoop();
    this.#offError();
    this.#resizeObserver.disconnect();
    for (const entry of this.#entries) {
      entry.active = false;
      entry.surface.dispose();
    }
    this.#entries.clear();
    this.gpu.dispose();
  }

  #animated(entry: RuntimeEntry): boolean {
    return (
      entry.descriptor.kind === "table" ||
      (this.#playerPulse.enabled && this.#playerPulse.strength > 0)
    );
  }

  #syncLoop(): void {
    if (
      this.#disposed ||
      this.#reducedMotion ||
      ![...this.#entries].some((entry) => entry.ready && this.#animated(entry))
    ) {
      this.#stopLoop();
      return;
    }
    if (this.#loop) return;
    this.#loop = this.module.frameLoop(this.gpu, (currentFrame) => {
      try {
        this.#render(currentFrame, this.#clock.time, true);
      } catch (error) {
        this.#fail(error);
      }
    });
  }

  #stopLoop(): void {
    this.#loop?.stop();
    this.#loop = undefined;
  }

  #renderOnce(): boolean {
    if (this.#disposed) return false;
    try {
      this.module.frame(this.gpu, (currentFrame) =>
        this.#render(currentFrame, this.#reducedMotion ? 0 : this.#clock.time),
      );
      return true;
    } catch (error) {
      this.#fail(error);
      return false;
    }
  }

  #markReady(): void {
    if (this.#readyResolved) return;
    this.#readyResolved = true;
    this.#resolveReady();
  }

  #render(currentFrame: Frame, time: number, animatedOnly = false): void {
    for (const entry of this.#entries) {
      if (!entry.active || !entry.ready || (animatedOnly && !this.#animated(entry))) continue;
      entry.effect.set({ cfg: configFor(entry, time, this.#playerPulse) });
      currentFrame.pass({ target: entry.surface, clear: [0, 0, 0, 0] }, (pass) =>
        pass.draw(entry.effect),
      );
    }
  }

  #fail(error: unknown): void {
    if (this.#disposed || this.#failed) return;
    this.#failed = true;
    try {
      this.onError(error);
    } finally {
      this.dispose();
    }
  }
}

export const createVgpuLightingRuntime = async (
  module: VgpuLightingModule,
  options: Readonly<{ onError: (error: unknown) => void }>,
): Promise<VgpuLightingRuntime> => {
  const gpu = await module.init();
  try {
    return new Runtime(module, gpu, options.onError);
  } catch (error) {
    gpu.dispose();
    throw error;
  }
};

let lightingModule: Promise<typeof VgpuModule> | undefined;
export const preloadVgpuLighting = (): Promise<typeof VgpuModule> => {
  lightingModule ??= import("vgpu").catch((error: unknown) => {
    lightingModule = undefined;
    throw error;
  });
  return lightingModule;
};

export const loadVgpuLightingRuntime = async (
  options: Readonly<{ onError: (error: unknown) => void }>,
): Promise<VgpuLightingRuntime> => createVgpuLightingRuntime(await preloadVgpuLighting(), options);
