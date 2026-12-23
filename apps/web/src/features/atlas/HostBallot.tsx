import type { ReactNode, RefObject } from "react";
import { BallotConfirmation } from "./BallotConfirmation.js";
import type { AtlasHandle } from "./clock.js";

// The function is invoked only by explicit ballot controls. Resolve the current
// controller at tap time: a mounted table is not permission to automate it.
export function HostBallot({
  control,
  children,
}: {
  control: RefObject<AtlasHandle | null>;
  children: ReactNode;
}) {
  return (
    <BallotConfirmation.Provider
      value={(count, commit) => {
        const host = control.current;
        if (host?.confirmCount) host.confirmCount(count, commit);
        else commit();
      }}
    >
      {children}
    </BallotConfirmation.Provider>
  );
}
