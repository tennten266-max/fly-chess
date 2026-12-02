import { cpSync, existsSync, mkdirSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const pkgRoot = join(root, 'node_modules', 'stockfish');
const outDir = join(root, 'public', 'stockfish');

if (!existsSync(pkgRoot)) {
  console.warn('[copy-stockfish] stockfish package not found, skipping');
  process.exit(0);
}

const candidateDirs = [join(pkgRoot, 'bin'), join(pkgRoot, 'src')].filter((d) => existsSync(d));
mkdirSync(outDir, { recursive: true });

let copied = 0;
for (const dir of candidateDirs) {
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.js') || name.endsWith('.wasm')) {
      cpSync(join(dir, name), join(outDir, name));
      copied++;
    }
  }
}

console.log(`[copy-stockfish] Copied ${copied} Stockfish engine asset(s) to public/stockfish/`);
