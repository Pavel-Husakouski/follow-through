// One-shot: infer per-root token usage by summing `[model] delta usage` lines
// in each root's log.txt, and cross-check against the written usage.json.
// Usage: node scripts/infer-usage.mjs <root> [root...]
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const roots = process.argv.slice(2);
if (roots.length === 0) {
    console.error('Usage: node scripts/infer-usage.mjs <root> [root...]');
    process.exit(1);
}
const dataDir = path.resolve(import.meta.dirname, '../data');
const DELTA = /\[model\] delta usage: (\{.*\})/;

const grand = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokensProcessed: 0 };

for (const root of roots) {
    const dir = path.join(dataDir, root);
    const log = readFileSync(path.join(dir, 'log.txt'), 'utf8');

    const sum = { input: 0, output: 0, cacheCreation: 0, cacheRead: 0, tokensProcessed: 0 };
    let calls = 0;
    for (const line of log.split('\n')) {
        const m = line.match(DELTA);
        if (!m) continue;
        const u = JSON.parse(m[1]);
        sum.input += u.input;
        sum.output += u.output;
        sum.cacheCreation += u.cacheCreation ?? 0;
        sum.cacheRead += u.cacheRead ?? 0;
        sum.tokensProcessed += u.tokensProcessed;
        calls++;
    }

    grand.input += sum.input;
    grand.output += sum.output;
    grand.cacheCreation += sum.cacheCreation;
    grand.cacheRead += sum.cacheRead;
    grand.tokensProcessed += sum.tokensProcessed;

    const usagePath = path.join(dir, 'usage.json');
    const reported = existsSync(usagePath) ? JSON.parse(readFileSync(usagePath, 'utf8')) : null;
    const match = reported && reported.tokensProcessed === sum.tokensProcessed ? 'OK' : 'MISMATCH';

    console.log(`${root}`);
    console.log(`  calls:    ${calls}`);
    console.log(`  inferred: ${JSON.stringify(sum)}`);
    console.log(`  usage.json: ${reported ? JSON.stringify(reported) : '(none)'}  [${match}]`);
}

console.log(`\nGRAND TOTAL (all roots): ${JSON.stringify(grand)}`);
