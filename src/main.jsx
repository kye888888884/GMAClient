import React from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import { AuthProvider } from "./auth/AuthContext";
import "./style.css";
import { lazyPanel } from "./components/lazyPanel";
import { previewTheme, savedTheme } from "./utils/colorThemes";

previewTheme(savedTheme());
const AppBoundary = lazyPanel(null, "GM Studio", true);

createRoot(document.getElementById("app")).render(
  <React.StrictMode>
    <AppBoundary>
      <AuthProvider>
        <App />
      </AuthProvider>
    </AppBoundary>
  </React.StrictMode>
);
