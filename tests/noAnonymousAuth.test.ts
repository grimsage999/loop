// L6: anonymous sign-in is removed. Loop has no guest Firebase accounts; the
// no-account path is the in-memory demo (/?demo=1), which never touches Firebase.
import { describe, expect, it } from 'bun:test';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const p = join(dir, name);
    if (statSync(p).isDirectory()) return sourceFiles(p);
    return /\.(t|j)sx?$/.test(name) ? [p] : [];
  });
}

describe('L6: no anonymous sign-in', () => {
  const files = sourceFiles(join(import.meta.dir, '..', 'src'));

  it('no source file under src/ references signInAnonymously', () => {
    expect(files.length).toBeGreaterThan(0);
    const offenders = files.filter((f) => readFileSync(f, 'utf8').includes('signInAnonymously'));
    expect(offenders).toEqual([]);
  });

  it('the sign-in screen offers the demo, not a guest session', () => {
    const gate = readFileSync(join(import.meta.dir, '..', 'src', 'components', 'AuthGate.jsx'), 'utf8');
    expect(gate).not.toContain('Continue as guest');
    expect(gate).toContain('Try the demo');
  });
});
