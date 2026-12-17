/** Copy only the painted background surfaces, never another table or its controls. */
function localBackdrop(card: HTMLElement, rect: DOMRect) {
  const crop = document.createElement("div");
  crop.className = "mafia-night-before__material";
  const shell = card.closest(".app-shell");
  if (!shell) return crop;
  const layer = (element: Element | null | undefined, pseudo?: string) => {
    if (!element) return;
    const style = getComputedStyle(element, pseudo);
    if (pseudo && (style.content === "none" || style.content === "normal")) return;
    const r = element.getBoundingClientRect();
    const copy = document.createElement("div");
    Object.assign(copy.style, {
      position: "absolute",
      left: `${((r.left - rect.left) / rect.width) * 100}%`,
      top: `${((r.top - rect.top) / rect.height) * 100}%`,
      width: `${(r.width / rect.width) * 100}%`,
      height: `${(r.height / rect.height) * 100}%`,
      background: style.background,
      border: style.border,
      borderRadius: style.borderRadius,
      boxShadow: style.boxShadow,
      opacity: style.opacity,
    });
    crop.append(copy);
  };
  layer(shell.closest(".app-background-root")?.querySelector(":scope > .app-background"));
  layer(shell, "::before");
  layer(card.closest(".table-workspace"));
  layer(card.closest(".round-table"));
  layer(card.closest(".round-table"), "::before");
  return crop;
}

interface Backdrop {
  pixels: HTMLCanvasElement;
  bounds: DOMRect;
  glass: boolean;
}

/** A WebGPU frame can be discarded after one read. Crop every seat from the same copy. */
export function captureBackdrop(layer: HTMLCanvasElement): Backdrop {
  if (!layer.dispatchEvent(new Event("capture-card-material", { cancelable: true })))
    throw new Error("Card material unavailable");
  const pixels = document.createElement("canvas");
  pixels.width = layer.width;
  pixels.height = layer.height;
  const ctx = pixels.getContext("2d");
  if (!ctx) throw new Error("Card material unavailable");
  ctx.drawImage(layer, 0, 0);
  return {
    pixels,
    bounds: layer.getBoundingClientRect(),
    glass: layer.matches(".glass-scene-canvas"),
  };
}

/** The shared scene and table light are painted behind the DOM, not inside the button. */
function captureMaterial(face: HTMLElement, card: HTMLElement, layers: readonly Backdrop[]) {
  const rect = card.getBoundingClientRect();
  if (!rect.width || !rect.height) throw new Error("Card is not visible");
  if (!layers.some((layer) => layer.glass)) face.append(localBackdrop(card, rect));
  if (!layers.length) return;
  const pixels = document.createElement("canvas");
  pixels.className = "mafia-night-before__material";
  const scale = Math.min(window.devicePixelRatio || 1, 2);
  pixels.width = Math.max(1, Math.round(rect.width * scale));
  pixels.height = Math.max(1, Math.round(rect.height * scale));
  const ctx = pixels.getContext("2d");
  if (!ctx) throw new Error("Card material unavailable");
  for (const { pixels: layer, bounds } of layers) {
    if (!bounds.width || !bounds.height) continue;
    const sx = layer.width / bounds.width,
      sy = layer.height / bounds.height;
    ctx.drawImage(
      layer,
      (rect.x - bounds.x) * sx,
      (rect.y - bounds.y) * sy,
      rect.width * sx,
      rect.height * sy,
      0,
      0,
      pixels.width,
      pixels.height,
    );
  }
  face.append(pixels);
}

/** Keep only the already-visible card. Never reconstruct an outgoing role from game state. */
export function captureOutgoingCard(card: HTMLElement, backdrops: readonly Backdrop[]) {
  const style = getComputedStyle(card);
  const outgoing = document.createElement("div");
  outgoing.className = "mafia-night-before";
  outgoing.inert = true;
  outgoing.setAttribute("aria-hidden", "true");
  outgoing.style.borderRadius = style.borderRadius;
  // The crop includes the rim. Paint it behind the border, not inside the padding box.
  if (card.hasAttribute("data-player-glass")) captureMaterial(outgoing, card, backdrops);

  const face = document.createElement("div");
  face.className = "mafia-night-before__face";
  outgoing.append(face);
  for (const property of [
    "background",
    "border",
    "border-radius",
    "box-shadow",
    "color",
    "font",
    "text-align",
    "padding",
    "gap",
    "--liquid-state-rgb",
    "--liquid-card-rim",
    "--liquid-card-contrast-floor",
  ])
    face.style.setProperty(property, style.getPropertyValue(property));

  for (const child of card.children) {
    const s = getComputedStyle(child);
    if (s.display === "none" || s.visibility === "hidden" || s.opacity === "0") continue;
    const copy = child.cloneNode(true) as HTMLElement;
    // Keep public marks, masked artwork and the original label backing; don't
    // copy the native seat, its actions, or register a second interactive card.
    for (const property of ["position", "inset", "z-index", "background", "border-radius"])
      copy.style.setProperty(property, s.getPropertyValue(property));
    if (child instanceof HTMLCanvasElement && copy instanceof HTMLCanvasElement)
      copy.getContext("2d")?.drawImage(child, 0, 0);
    const originals = child.querySelectorAll("canvas");
    copy
      .querySelectorAll("canvas")
      .forEach((canvas, i) => canvas.getContext("2d")?.drawImage(originals[i]!, 0, 0));
    // cloneNode loses the privacy turn's visibility tracks. Freeze the side
    // actually on screen, upright, without the hidden side underneath it.
    if (child.matches(".printed-player-card[data-turning]")) {
      const incoming = child.querySelector(".printed-player-card__incoming")!;
      const side = getComputedStyle(incoming).visibility === "visible" ? "incoming" : "outgoing";
      const paper = copy.querySelector(`.printed-player-card__${side}`)!;
      paper.className = "printed-player-card__surface";
      copy.querySelector(".printed-player-card__motion")!.replaceChildren(paper);
      copy.removeAttribute("data-turning");
    }
    face.append(copy);
  }
  return outgoing;
}
