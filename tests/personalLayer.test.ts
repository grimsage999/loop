// L19: the personal layer (lists, Today, reminders, shared lists) is hidden
// unless VITE_PERSONAL_LAYER=true. The flag is read when App.tsx loads, so each
// case renders in its own process. Bun exposes process.env as import.meta.env.
import { describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { isPersonalLayerEnabled } from '../src/lib/features';

const root = join(import.meta.dir, '..');

// Renders the app shell (sidebar + mobile nav) and the Templates view to text.
const script = `
  import { createElement as h } from 'react';
  import { renderToStaticMarkup } from 'react-dom/server';
  import App, { TemplatesPlaceholderView } from './src/App.tsx';
  import { isPersonalLayerEnabled } from './src/lib/features.ts';
  const noop = () => {};
  const templates = h(TemplatesPlaceholderView, {
    showPersonal: isPersonalLayerEnabled(import.meta.env),
    onStartRun: noop, onOpenCreateList: noop, onLoadDemoData: noop, hasLists: false, onUseTemplate: noop,
  });
  console.log(JSON.stringify({ shell: renderToStaticMarkup(h(App)), templates: renderToStaticMarkup(templates) }));
`;

function render(flag: string): { shell: string; templates: string } {
  const env: Record<string, string | undefined> = { ...process.env, VITE_PERSONAL_LAYER: flag };
  delete env.VITE_FIREBASE_CONFIG;
  const proc = Bun.spawnSync(['bun', '--no-env-file', '-e', script], { cwd: root, env });
  if (proc.exitCode !== 0) throw new Error(proc.stderr.toString());
  return JSON.parse(proc.stdout.toString().trim().split('\n').pop()!);
}

const SHELL_ENTRY_POINTS = ['Today', 'My Lists', '>Lists<', 'Create new list', 'New List', 'Load sample lists'];
const TEMPLATE_ENTRY_POINTS = ['Personal Life', 'Use template', 'Load sample lists', 'Create personal list', 'personal routines'];

describe('L19: personal layer flag', () => {
  it('is on only for the exact value "true"', () => {
    expect(isPersonalLayerEnabled({ VITE_PERSONAL_LAYER: 'true' })).toBe(true);
    for (const v of [undefined, '', 'false', '0', '1']) {
      expect(isPersonalLayerEnabled({ VITE_PERSONAL_LAYER: v })).toBe(false);
    }
    expect(isPersonalLayerEnabled(undefined)).toBe(false);
  });

  it('off: no personal entry points; store navigation stays', () => {
    const { shell, templates } = render('');
    expect(SHELL_ENTRY_POINTS.filter((t) => shell.includes(t))).toEqual([]);
    expect(TEMPLATE_ENTRY_POINTS.filter((t) => templates.includes(t))).toEqual([]);
    expect(shell).toContain('Store Ops');
    expect(shell).toContain('Templates');
    expect(templates).toContain('Store checklists');
  }, 20000);

  it('on: every personal entry point is back', () => {
    const { shell, templates } = render('true');
    expect(SHELL_ENTRY_POINTS.filter((t) => !shell.includes(t))).toEqual([]);
    expect(TEMPLATE_ENTRY_POINTS.filter((t) => !templates.includes(t))).toEqual([]);
    expect(shell).toContain('Store Ops');
  }, 20000);
});
