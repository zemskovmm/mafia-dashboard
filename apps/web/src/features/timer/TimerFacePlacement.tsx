import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";

interface TimerFacePlacementProps {
  readonly active: boolean;
  readonly target?: HTMLDivElement | null;
  readonly children: ReactNode;
}

/** Only the face leaves the clipped rail. Keep its grid cell for the return trip. */
export const TimerFacePlacement = ({ active, target, children }: TimerFacePlacementProps) => {
  const home = useRef<HTMLDivElement>(null);
  const interrupted = useRef<string | null>(null);
  const scrolledHome = useRef<{ top: number; bounds: DOMRect } | null>(null);
  const [returnTarget, setReturnTarget] = useState<HTMLDivElement | null>(null);
  const host = active ? (target ?? returnTarget) : null;

  // On stacked screens the compact controls sit below the table. Opening the
  // fixed player shortens the page, so remember where the host scrolled first.
  useLayoutEffect(() => {
    const cell = home.current;
    const shell = cell?.closest(".app-shell");
    if (!cell || !shell || target) return;
    if (scrolledHome.current && active && cell.offsetWidth) {
      shell.scrollTop = scrolledHome.current.top;
    }
    const remember = () => {
      scrolledHome.current =
        shell.scrollTop > 0 ? { top: shell.scrollTop, bounds: cell.getBoundingClientRect() } : null;
    };
    remember();
    shell.addEventListener("scroll", remember);
    return () => shell.removeEventListener("scroll", remember);
  }, [active, target]);

  useLayoutEffect(() => {
    if (!host || !home.current) {
      setReturnTarget(null);
      interrupted.current = null;
      return;
    }
    const motion = window.matchMedia?.("(prefers-reduced-motion: reduce)");
    const origin = (target && scrolledHome.current?.bounds) || home.current.getBoundingClientRect();
    const destination = host.getBoundingClientRect();
    if (!host.animate || motion?.matches || !destination.width || !origin.width) {
      interrupted.current = null;
      setReturnTarget(null);
      return;
    }

    // Keep the portal alive until the reverse animation reaches the inline cell.
    if (target) setReturnTarget(target);
    const dx = origin.left - destination.left + (origin.width - destination.width) / 2;
    const dy = origin.top - destination.top + (origin.height - destination.height) / 2;
    const atHome = `translate(${dx}px, ${dy}px) scale(${origin.width / destination.width}, ${origin.height / destination.height})`;
    const from = interrupted.current ?? (target ? atHome : "none");
    interrupted.current = null;
    const animation = host.animate([{ transform: from }, { transform: target ? "none" : atHome }], {
      duration: 300,
      easing: "ease-in-out",
      fill: target ? "none" : "forwards",
    });
    const settle = () => {
      motion?.removeEventListener?.("change", finish);
      window.removeEventListener("resize", finish);
      if (!target) setReturnTarget(null);
    };
    const finish = () => animation.finish();
    animation.onfinish = settle;
    animation.oncancel = settle;
    motion?.addEventListener?.("change", finish);
    window.addEventListener("resize", finish);
    return () => {
      if (animation.playState === "running") interrupted.current = getComputedStyle(host).transform;
      motion?.removeEventListener?.("change", finish);
      window.removeEventListener("resize", finish);
      animation.onfinish = null;
      animation.oncancel = null;
      animation.cancel();
    };
  }, [host, target]);

  return (
    <div className="timer-face-home" ref={home}>
      {host ? createPortal(children, host) : children}
    </div>
  );
};
