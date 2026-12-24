import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

await build({
    entryPoints: [path.join(root, 'src/run.ts')],
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node20',
    outfile: path.join(root, 'dist/run.js'),
    sourcemap: 'inline',
    banner: {
        js: "import { createRequire as __followThroughCreateRequire } from 'node:module'; const require = __followThroughCreateRequire(import.meta.url);",
    },
    logLevel: 'info',
});
