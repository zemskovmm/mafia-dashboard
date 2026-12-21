// Standalone entry only: no dashboard boot, authentication, session sync or API.
import { createRoot } from "react-dom/client";
import { TableRehearsal } from "./TableRehearsal.js";
import { embeddedVoices } from "./practice.js";
import "../../styles/app.css";
import "../theme/GameButtonGlass.css";
import "./practice.css";

createRoot(document.getElementById("root")!).render(<TableRehearsal voices={embeddedVoices()} />);
