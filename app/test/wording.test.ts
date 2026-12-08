/**
 * Product rule: the primary UI hides blockchain mechanics. No fees jargon, no seed phrases,
 * no node endpoints, no token vocabulary in anything a user reads in the app.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const FORBIDDEN = /\b(gas|gwei|seed phrase|mnemonic|rpc|mint(ing|ed)?|wallet|private key|nft|token id|on-chain|onchain|blockchain)\b/i;

const files = (dir: string): string[] =>
  readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(p) ? [p] : [];
  });

/** string literals and JSX text, without comments and identifiers */
function userVisibleText(src: string): string[] {
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
  const out: string[] = [];
  for (const m of noComments.matchAll(/'([^'\n]*)'|"([^"\n]*)"|`([^`]*)`/g)) out.push(m[1] ?? m[2] ?? m[3] ?? '');
  for (const m of noComments.matchAll(/>([^<>{}]+)</g)) out.push(m[1] ?? '');
  return out.filter((s) => /[a-z]{3,}\s/i.test(s)); // sentences, not class names / import paths
}

describe('UI wording', () => {
  const dirs = ['src/ui', 'src/vault', 'src/adapters/identity', 'src/adapters/storage', 'src/adapters/account'];
  // export.ts builds README.md for the command-line tools inside the export archive (technical
  // documentation that has to name their flags), not app UI.
  const exempt = new Set([join('src', 'vault', 'export.ts')]);
  for (const f of dirs.flatMap(files).filter((f) => !exempt.has(f))) {
    it(f, () => {
      const hits = userVisibleText(readFileSync(f, 'utf8')).filter((s) => FORBIDDEN.test(s));
      expect(hits).toEqual([]);
    });
  }
});
