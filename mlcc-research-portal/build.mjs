import { cp, mkdir } from 'node:fs/promises';

export const publicFiles = [
  'index.html', 'app.js', 'core.mjs', 'styles.css', 'portal.css', 'portal-ui.mjs', 'portal-roles.mjs', 'assets',
];

if (process.argv[1]?.endsWith('build.mjs')) {
  const directory = new URL('./dist/', import.meta.url);
  await mkdir(directory, { recursive: true });
  for (const file of publicFiles) {
    await cp(new URL(file, import.meta.url), new URL(file, directory), { recursive: true });
  }
}
