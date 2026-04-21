/** Buffer circulaire des 50 derniers console.log/warn/error (debug temporaire) */

const MAX = 50;
const buffer = [];

function push(level, args) {
  try {
    const msg = args.map(a => {
      if (typeof a === 'string') return a;
      try { return JSON.stringify(a); } catch (_) { return String(a); }
    }).join(' ');
    buffer.push({ ts: new Date().toISOString(), level, msg });
    if (buffer.length > MAX) buffer.shift();
  } catch (_) {}
}

const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origError = console.error.bind(console);

console.log = function (...args) { push('log', args); origLog(...args); };
console.warn = function (...args) { push('warn', args); origWarn(...args); };
console.error = function (...args) { push('error', args); origError(...args); };

function getBuffer() { return buffer.slice(); }

module.exports = { getBuffer };
