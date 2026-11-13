// The deployment's runtime configuration (PLAN-rule-editor-split-origin.md SO1), loaded by
// index.html before the bundle; src/api/client.ts reads it. apiBaseUrl "" = the API is on this
// page's origin: the SPA bundled into the rest jar, or nginx proxying /api. The nginx image
// rewrites this file at every container start from API_BASE_URL (docker/20-cumba-api-base.envsh),
// e.g. "https://editor-api.example.com" for an API on a host of its own.
window.__CUMBA_EDITOR_CONFIG__ = { apiBaseUrl: "" };
