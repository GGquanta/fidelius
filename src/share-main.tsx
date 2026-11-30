import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { ShareView } from "./pages/ShareView";
import { ToastHost, useTheme } from "./ui";
import "./index.css";

function ShareRoot() {
  useTheme();
  return (
    <ToastHost>
      <ShareView />
    </ToastHost>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ShareRoot />
  </StrictMode>,
);
