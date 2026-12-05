// Runs before first paint so a saved theme never flashes the wrong one.
try { const t = (localStorage.getItem("kanvas-theme") || localStorage.getItem("lanes-theme")); if (t) document.documentElement.dataset.theme = t; } catch {}
