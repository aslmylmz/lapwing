// GPL-2.0-only. Run from brand with npm run build:demo. Output is a self-contained static folder.
import { build } from 'esbuild';
import { mkdir, copyFile, readFile, writeFile } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import * as examples from './demo/examples.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const outdir = path.join(root, 'dist');
await mkdir(outdir, { recursive: true });
const result = await build({
  absWorkingDir: root, entryPoints: ['demo/demo.js', 'demo/demo.css'], bundle: true,
  outdir, format: 'esm', splitting: true, chunkNames: 'assets/[name]-[hash]', minify: true, target: 'es2022',
  define: { EXAMPLES: JSON.stringify(examples) },
  external: ['./marsh.svg'], metafile: true, legalComments: 'none',
  banner: { js: '/*! Lapwing GPL-2.0-only · https://github.com/aslmylmz/lapwing · See LICENSE.txt */' },
});
const files = Object.keys(result.metafile.outputs).map(file => path.relative(outdir, path.resolve(root, file)));
for (const file of ['demo/index.html', 'demo/marsh.svg', 'logo/lapwing-icon.svg', 'logo/lapwing-mark.svg', 'logo/lapwing-wordmark.svg']) {
  const name = path.basename(file);
  await copyFile(path.join(root, file), path.join(outdir, name));
  files.push(name);
}
const license = async name => readFile(path.join(root, name), 'utf8');
await writeFile(path.join(outdir, 'LICENSE.txt'), 'Lapwing · https://github.com/aslmylmz/lapwing\n' +
  await license('../LICENSE') + '\nThree.js\n' + await license('node_modules/three/LICENSE'));
files.push('LICENSE.txt');
const target = process.argv[2];
if (target) await mkdir(path.join(target, 'assets'), { recursive: true });
for (const name of files) {
  const file = path.join(outdir, name);
  console.log(name, gzipSync(await readFile(file)).length, 'bytes gzip');
  if (target) await copyFile(file, path.join(target, name));
}
