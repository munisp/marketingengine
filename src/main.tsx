import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { TRPCProvider } from "@/providers/trpc";
import { WorkspaceProvider } from "@/components/product/workspace-provider";
import { LocaleProvider } from "@/providers/locale";
import "./index.css";
import App from "./App";

// After a deploy, an open tab still runs the old build and asks for chunk files that no longer exist.
// Vite fires vite:preloadError when such an import fails: reload once to pick up the new build
// (the flag stops a reload loop if the chunk is missing for another reason).
window.addEventListener("vite:preloadError", (event) => {
  if (sessionStorage.getItem("chunk-reload") === "1") return;
  sessionStorage.setItem("chunk-reload", "1");
  event.preventDefault();
  window.location.reload();
});
window.addEventListener("load", () => {
  window.setTimeout(() => sessionStorage.removeItem("chunk-reload"), 10_000);
});

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <TRPCProvider>
      <BrowserRouter>
        <LocaleProvider>
          <WorkspaceProvider>
            <App />
          </WorkspaceProvider>
        </LocaleProvider>
      </BrowserRouter>
    </TRPCProvider>
  </StrictMode>,
);

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  window.addEventListener("load", () => {
    void navigator.serviceWorker.register("/sw.js");
  });
}
