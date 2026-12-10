// Minimal browser stand-in for node:path.
export function resolve(...parts: string[]): string {
  return parts.filter(Boolean).join('/').replace(/\/+/g, '/');
}
export function join(...parts: string[]): string {
  return resolve(...parts);
}
export function dirname(p: string): string {
  const i = p.lastIndexOf('/');
  return i > 0 ? p.slice(0, i) : '/';
}
export default { resolve, join, dirname };
