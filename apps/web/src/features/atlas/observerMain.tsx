import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { RoomObserver } from "./RoomObserver.js";
import { I18nProvider } from "../../i18n/I18nProvider.js";

// Standalone Vite development entry: no dashboard, pairing, sign-in or remote fonts.
const root = document.getElementById("root");
if (import.meta.env.DEV && root) {
  createRoot(root).render(
    <StrictMode>
      <I18nProvider>
        <RoomObserver />
      </I18nProvider>
    </StrictMode>,
  );
}
