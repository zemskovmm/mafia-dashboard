import { lazy, StrictMode, Suspense } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { installErrorConsole } from "./features/console/error-console.js";
import { I18nProvider } from "./i18n/I18nProvider.js";

installErrorConsole();
const root = document.getElementById("root");
if (root === null) throw new Error("Missing #root element");
const Room = lazy(() => import("./features/atlas/Room.js"));
const companion = new URLSearchParams(location.search).get("atlas") === "room";

createRoot(root).render(
  <StrictMode>
    <I18nProvider>
      {companion ? (
        <Suspense fallback="Atlas…">
          <Room />
        </Suspense>
      ) : (
        <App />
      )}
    </I18nProvider>
  </StrictMode>,
);
