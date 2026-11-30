import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { BrowserRouter } from "react-router";
import { TRPCProvider } from "@/providers/trpc";
import { WorkspaceProvider } from "@/components/product/workspace-provider";
import { LocaleProvider } from "@/providers/locale";
import "./index.css";
import App from "./App";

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
