// Process diagnostics for the resident roles (added 2026-12-05). Behaviour is unchanged; it only records:
// - every process warning (such as pg's "client.query() when the client is already executing a query") with its
//   time and the stack of the code that raised it, which Node's own warning line leaves out;
// - a timestamp on every console.error line, so failures in the err logs can be matched to other events;
// - event-loop stalls of a second or more, which make new PostgreSQL connections time out;
// - the time and code when the process exits.
import { monitorEventLoopDelay } from 'node:perf_hooks';

export function installProcessDiagnostics(role) {
  const stamp = () => new Date().toISOString();
  const error = console.error.bind(console);
  console.error = (...args) => error(`[${stamp()}]`, ...args);
  process.on('warning', warning => {
    error(JSON.stringify({
      event: 'process_warning', role, at: stamp(), name: warning.name, code: warning.code, message: warning.message,
      stack: String(warning.stack ?? '').split('\n').slice(1, 14).map(line => line.trim()),
    }));
  });
  const delay = monitorEventLoopDelay({ resolution: 20 });
  delay.enable();
  setInterval(() => {
    const maxMs = Math.round(delay.max / 1e6);
    if (maxMs >= 1000) {
      error(JSON.stringify({ event: 'event_loop_stall', role, at: stamp(), maxMs, p99Ms: Math.round(delay.percentile(99) / 1e6) }));
    }
    delay.reset();
  }, 10_000).unref();
  process.on('exit', code => error(JSON.stringify({ event: 'process_exit', role, at: stamp(), code })));
}
