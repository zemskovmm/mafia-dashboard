import { useState } from "react";
import { X } from "lucide-react";
import { isCasperPlayer } from "@mafia/game-domain";
import type { PlayerProfile } from "../../api/client.js";
import { LiquidCardGlass } from "../theme/LiquidCardGlass.js";
import { useMessages } from "../../i18n/I18nProvider.js";
import { gameMessages } from "../../i18n/messages/game.js";

interface AvailablePlayersScreenProps {
  readonly players: readonly PlayerProfile[];
  readonly showDevPlayers?: boolean;
  readonly onShowDevPlayersChange?: (show: boolean) => void;
  readonly availablePlayerIds: ReadonlySet<string>;
  readonly onAvailabilityChange: (playerId: string, available: boolean) => void;
  readonly onClose: () => void;
}

const PersonIcon = ({ available }: Readonly<{ available: boolean }>) => (
  <svg
    viewBox="0 0 48 48"
    aria-hidden="true"
    className="person-icon availability-player-icon"
    data-availability-state={available ? "selected" : "unselected"}
  >
    <circle cx="24" cy="15" r="8" />
    <path d="M9 43c1.3-11.1 6.3-16.7 15-16.7S37.7 31.9 39 43" />
  </svg>
);

export const AvailablePlayersScreen = ({
  players,
  showDevPlayers = false,
  onShowDevPlayersChange,
  availablePlayerIds,
  onAvailabilityChange,
  onClose,
}: AvailablePlayersScreenProps) => {
  const { t } = useMessages(gameMessages);
  const [query, setQuery] = useState("");
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const humanPlayers = players.filter((player) => !isCasperPlayer(player));
  const availableCount = humanPlayers.filter(({ id }) => availablePlayerIds.has(id)).length;
  const visiblePlayers = humanPlayers.filter((player) =>
    [player.nickname, player.firstName, player.lastName, player.email]
      .filter((value): value is string => value !== null)
      .some((value) => value.toLocaleLowerCase().includes(normalizedQuery)),
  );

  return (
    <main className="setup-shell is-player-setup is-availability-setup">
      <section className="wizard-card player-setup-card availability-selection-card">
        <header className="availability-selection-header">
          <div>
            <p className="eyebrow">{t("available.gameSetup")}</p>
            <h1>{t("available.heading")}</h1>
          </div>
          <button
            type="button"
            className="availability-close-button"
            aria-label={t("available.close")}
            onClick={onClose}
          >
            <X aria-hidden="true" />
          </button>
        </header>

        <label className="availability-search" htmlFor="availability-search">
          <span>{t("available.search")}</span>
          <input
            id="availability-search"
            type="search"
            aria-label={t("available.searchLabel")}
            value={query}
            placeholder={t("available.searchPlaceholder")}
            onChange={(event) => setQuery(event.currentTarget.value)}
          />
        </label>

        <div className="availability-count">
          <span>
            {t("available.count", { available: availableCount, registered: humanPlayers.length })}
          </span>
          {onShowDevPlayersChange && (
            <label className="setup-switch">
              {t("available.showDevPlayers")}
              <input
                type="checkbox"
                role="switch"
                checked={showDevPlayers}
                onChange={(event) => onShowDevPlayersChange(event.currentTarget.checked)}
              />
              <span className="setup-switch-track" aria-hidden="true" />
            </label>
          )}
        </div>

        {visiblePlayers.length === 0 ? (
          <div className="availability-empty">{t("available.empty")}</div>
        ) : (
          <div
            className="availability-player-grid"
            role="group"
            aria-label={t("available.playerAvailability")}
          >
            {visiblePlayers.map((player) => {
              const available = availablePlayerIds.has(player.id);
              const availabilityState = available ? "selected" : "unselected";
              return (
                <button
                  key={player.id}
                  type="button"
                  className={`table-card player-seat availability-player-card${
                    available ? " is-availability-selected" : ""
                  }`}
                  aria-label={t("available.mark", {
                    name: player.nickname,
                    availability: t(available ? "available.unavailable" : "available.available"),
                  })}
                  aria-pressed={available}
                  data-player-glass="availability"
                  data-availability-state={availabilityState}
                  onClick={() => onAvailabilityChange(player.id, !available)}
                >
                  <LiquidCardGlass />
                  <PersonIcon available={available} />
                  <span className="seat-name">{player.nickname}</span>
                  <span className="state-badge">
                    {player.devOnly ? `${t("available.practice")} · ` : ""}
                    {t(available ? "available.selected" : "available.tapToSelect")}
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </section>
    </main>
  );
};
