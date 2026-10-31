import { createRoot } from "react-dom/client";
import "@svar-ui/react-gantt/all.css";
import "@fontsource-variable/inter";
import "@fontsource-variable/geist-mono";
import "./theme.css";
import "./app.css";
import { App } from "./App";

createRoot(document.getElementById("root")!).render(<App />);
