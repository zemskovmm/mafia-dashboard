import type { ReactNode } from "react";

export const TimerFacePlacement = ({ children }: { readonly children: ReactNode }) => (
  <div className="timer-face-home">{children}</div>
);
