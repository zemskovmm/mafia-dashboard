import { createContext } from "react";

export const BallotConfirmation = createContext<
  ((count: number, commit: () => void) => void) | null
>(null);
