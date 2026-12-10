// Must be imported before any server module.
const g = globalThis as unknown as { process?: unknown };
if (!g.process) {
  g.process = { env: {}, cwd: () => '/app' };
}
