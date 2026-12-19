import type { ReactNode } from "react";

interface TableStatusProps {
  readonly className?: string;
  readonly status: ReactNode;
  readonly player?: string;
  readonly children?: ReactNode;
  readonly label?: string;
  readonly shootingLayout?: string;
}

/** A missing player leaves the middle row vacant. Ledger uses the same content in flow. */
export const TableStatus = ({
  className = "",
  status,
  player,
  children,
  label,
  shootingLayout,
}: TableStatusProps) => (
  <div
    className={`table-status ${className}`}
    role="status"
    aria-label={label}
    data-shooting-layout={shootingLayout}
  >
    {typeof status === "string" ? <span className="table-prompt">{status}</span> : status}
    {player && <strong className="table-player-name">{player}</strong>}
    {children && <div className="game-details">{children}</div>}
  </div>
);
