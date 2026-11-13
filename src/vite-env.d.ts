/// <reference types="vite/client" />

declare module "*.css";

/**
 * The deployment's runtime configuration: `public/config.js`, loaded by index.html before the
 * bundle and rewritten by the nginx image at start-up (PLAN-rule-editor-split-origin.md SO1).
 */
interface CumbaEditorConfig {
  /** The REST app's origin (`https://host[:port]`); empty = this page's origin. */
  apiBaseUrl?: string;
}

interface Window {
  __CUMBA_EDITOR_CONFIG__?: CumbaEditorConfig;
}
