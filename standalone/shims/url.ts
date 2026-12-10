export function fileURLToPath(u: string | URL): string {
  return '/app/src/server/' + String(u).split('/').pop();
}
export default { fileURLToPath };
