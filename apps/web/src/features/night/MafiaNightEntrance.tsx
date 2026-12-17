import { Component, useContext, type RefObject } from "react";
import type { GameState } from "@mafia/game-domain";
import {
  computeCardFront,
  createClubFireRenderer,
  type FirePoint,
  type FireRect,
  type FireSurface,
} from "../clubs/club-fire-renderer.js";
import { useVisualEffect } from "../effects/GraphicsProvider.js";
import { PlayerCardStyleContext } from "../theme/PlayerCardStyleContext.js";
import { captureBackdrop, captureOutgoingCard } from "./outgoing-night-card.js";

const duration = 750;
const glowRadius = 25; // Outermost shadow in mafia-night-light.css, in CSS pixels.
type Faces = Map<string, HTMLElement>;

/** An open ember edge, not the closed hole that consumes the club picker. */
function risingEdge(clip: FireRect, cut: number, time: number, seed: number): FireSurface {
  const [left, top, width, height] = clip;
  const front = Array.from({ length: 41 }, (_, i): FirePoint => {
    const x = i / 40;
    const t = time + seed;
    const ridge =
      0.034 * Math.sin(13 * x + t) +
      0.018 * Math.sin(29 * x - 2 * t) +
      0.012 * Math.sin(69 * x + t);
    return [left + width * x, top + height * (cut + ridge)];
  });
  return { front, clip, seed, kind: "burn", energy: 1, thickness: 0.48, openNormal: [0, -1] };
}

function ignite(stage: HTMLElement, faces: Faces) {
  const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  if (!motion || motion.matches || document.hidden) return;
  const lights = [...stage.querySelectorAll<HTMLElement>(".is-mafia-shooter > .mafia-night-light")];
  const cards = lights.map((light) => light.parentElement!);
  const previous = cards.map((card) => faces.get(card.parentElement!.dataset.seat!));
  const bounds = stage.getBoundingClientRect();
  if (!cards.length || previous.some((face) => !face) || !bounds.width || !bounds.height) return;
  const clips = cards.map((card): FireRect => {
    const r = card.getBoundingClientRect();
    return [r.left - bounds.left, r.top - bounds.top, r.width, r.height];
  });
  if (clips.some(([, , width, height]) => !width || !height)) return;
  const canvas = document.createElement("canvas");
  canvas.className = "mafia-night-burn";
  canvas.setAttribute("aria-hidden", "true");
  const outline = cards
    .map(
      (card) =>
        "M" +
        computeCardFront(card)
          .map(([x, y]) => `${x - bounds.left} ${y - bounds.top}`)
          .join("L") +
        "Z",
    )
    .join("");
  canvas.style.clipPath = `path("${outline}")`;
  let renderer;
  try {
    renderer = createClubFireRenderer(canvas);
  } catch {
    return; // The real, operational night board already has its settled light.
  }
  // WebKit cuts off the exterior glow of a masked button until the mask comes off.
  // Keep the live card painted and tappable under the old face. Clip only decoration.
  stage.append(canvas);
  cards.forEach((card, i) => {
    lights[i]!.style.clipPath = "inset(100%)";
    card.after(previous[i]!);
  });
  const listeners = new AbortController();
  let frame = 0;
  const stop = () => listeners.abort();
  listeners.signal.addEventListener(
    "abort",
    () => {
      cancelAnimationFrame(frame);
      window.clearTimeout(timeout);
      canvas.remove();
      lights.forEach((light, i) => {
        light.style.removeProperty("clip-path");
        previous[i]!.remove();
      });
      renderer.dispose(true);
    },
    { once: true },
  );
  const timeout = window.setTimeout(stop, duration + 160);
  const options = { signal: listeners.signal };
  document.addEventListener(
    "visibilitychange",
    () => {
      if (document.hidden) stop();
    },
    options,
  );
  motion.addEventListener(
    "change",
    () => {
      if (motion.matches) stop();
    },
    options,
  );
  window.addEventListener("resize", stop, options);
  window.addEventListener("scroll", stop, { ...options, capture: true });
  canvas.addEventListener("webglcontextlost", stop, options);
  const start = performance.now();
  const draw = (now: number) => {
    const progress = Math.max(0, (now - start) / duration);
    // Discipline or a board replacement can remove a shooter mid-sweep.
    if (progress >= 1 || document.hidden || lights.some((light) => !light.isConnected))
      return stop();
    // The linear part keeps the embers moving from the start; the fifth power gives the finish its rush.
    const travel = 0.4 * progress + 0.6 * progress ** 5;
    const cut = 1.07 - travel * 1.42; // Start below every ridge; clear its trailing char at the top.
    try {
      const surfaces = clips.map((clip, i) => {
        const surface = risingEdge(clip, cut, progress * 2, i + 1);
        const edge = surface.front.map(
          ([x, y]) => [(x - clip[0]) / clip[2], (y - clip[1]) / clip[3]] as const,
        );
        // Keep the old face intact and the glow hidden until the first ember reaches the rim.
        if (edge.every(([, y]) => y >= 1)) return surface;
        const first = edge[0]![1],
          last = edge[edge.length - 1]![1];
        // Extend the same sampled endpoints sideways so the exterior halo follows the rim too.
        const extended: readonly FirePoint[] = [[-1, first], ...edge, [2, last]];
        const ridge = extended.map(([x, y]) => `${x * 100}% ${y * 100}%`).join(",");
        previous[i]!.style.clipPath = `polygon(-100% -100%, ${ridge}, 200% -100%)`;
        lights[i]!.style.clipPath = edge.every(([, y]) => y * clip[3] <= -glowRadius)
          ? ""
          : `polygon(-100% 200%, ${ridge}, 200% 200%)`;
        return surface;
      });
      renderer.draw(bounds.width, bounds.height, now / 1000, surfaces);
      frame = requestAnimationFrame(draw);
    } catch {
      stop();
    }
  };
  draw(start);
  return listeners;
}

interface EntranceProps {
  board: RefObject<HTMLElement | null>;
  entryId?: string;
  shooting: boolean;
  players: GameState["players"];
}

/** Capture the outgoing DOM before React replaces the stage, not one paint after night starts. */
class NightSweep extends Component<EntranceProps & { enabled: boolean; style: string }> {
  private sweep?: AbortController;

  override getSnapshotBeforeUpdate(prev: Readonly<typeof this.props>): Faces | null {
    const { board, entryId, enabled, shooting, players } = this.props;
    if (!entryId || prev.entryId === entryId || !enabled || !shooting || document.hidden)
      return null;
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const stage = board.current?.querySelector(".table-stage");
    if (!stage || !motion || motion.matches) return null;
    try {
      const layers = [
        board.current
          ?.closest(".app-shell")
          ?.querySelector<HTMLCanvasElement>(".glass-scene-canvas[data-glass-background]"),
        stage.querySelector<HTMLCanvasElement>(".vgpu-table-lighting[data-vgpu-ready='true']"),
      ].filter(
        (canvas): canvas is HTMLCanvasElement =>
          !!canvas && getComputedStyle(canvas).visibility === "visible",
      );
      const backdrops = this.props.style === "glass" ? layers.map(captureBackdrop) : [];
      const faces: Faces = new Map();
      for (const { seat, status, team } of players) {
        if (status !== "active" || team !== "black") continue;
        const old = stage.querySelector<HTMLElement>(
          `.seat-anchor[data-seat="${seat}"] > .player-seat`,
        );
        if (!old) return null;
        faces.set(String(seat), captureOutgoingCard(old, backdrops));
      }
      return faces;
    } catch {
      return null; // Decoration must never interrupt an accepted move.
    }
  }

  override componentDidUpdate(
    prev: Readonly<typeof this.props>,
    _state: unknown,
    faces: Faces | null,
  ) {
    const { board, enabled, shooting, entryId, style } = this.props;
    if (!enabled || !shooting || entryId !== prev.entryId || style !== prev.style)
      this.sweep?.abort();
    const stage = faces && board.current?.querySelector<HTMLElement>(".table-stage");
    if (stage && faces) this.sweep = ignite(stage, faces);
  }

  override componentWillUnmount() {
    this.sweep?.abort();
  }
  override render() {
    return null;
  }
}

export function MafiaNightEntrance(props: EntranceProps) {
  const { style } = useContext(PlayerCardStyleContext);
  return <NightSweep {...props} enabled={useVisualEffect("ignition")} style={style} />;
}
