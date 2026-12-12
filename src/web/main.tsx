import "@basis-app/ui/tokens.css";
import "@basis-app/ui/parts.css";
import "@basis-app/ui/three-columns.css";
import "@basis-app/workbench/workbench.css";
import "./panel.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { browserLanguage, panelTexts } from "./texts.ts";

const language = browserLanguage();
document.documentElement.lang = language;
const texts = panelTexts(language);
document.title = texts.t("ccp.brand");

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App texts={texts} />
  </StrictMode>,
);
