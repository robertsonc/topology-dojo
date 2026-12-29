/**
 * Content-Security-Policy for every browser-facing response. `script-src 'self'`
 * (no `'unsafe-inline'`) is the key line: it blocks inline event handlers such
 * as an injected `<image onerror=…>`, so even a rendering-layer escaping miss on
 * untrusted topology data cannot execute script. The app has no inline scripts
 * and no runtime eval; all scripts (the app bundle + the vendored engine) are
 * same-origin. Styles keep `'unsafe-inline'` because the UI and login page use
 * inline `style="…"`/`<style>`; fonts/images allow `data:` for Vite-inlined
 * assets and inline SVG. `frame-ancestors 'none'` adds clickjacking protection.
 *
 * The dev server sends it too (vite.config.ts), so the browser tests run under
 * the policy visitors get: without it, image upload read its file through a
 * `blob:` URL, passed every check and was blocked in production.
 */
export const CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "frame-ancestors 'none'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "style-src 'self' 'unsafe-inline'",
  "script-src 'self'",
  "connect-src 'self'",
].join('; ');
