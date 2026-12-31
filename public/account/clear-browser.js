/* global document, localStorage, sessionStorage */
// Fallback for browsers without Clear-Site-Data support. Only the confirmed
// success page includes this script, and only on explicit opt-in.
const statusLine = document.getElementById('local-status');
if (statusLine) {
  try {
    localStorage.clear();
    sessionStorage.clear();
    statusLine.textContent =
      'Local drafts and settings in this browser were cleared.';
  } catch {
    // Leave the manual cleanup instructions visible.
  }
}
