import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildAppCommands, type AppCommandBuilderInput } from '../src/app/appCommandsBuilder.ts';
import { SYMBIOTE_SHORTCUT_GROUPS } from '../src/app/shortcuts.ts';
import { resolveActiveLayoutPreset } from '../src/app/useLayoutConfig.ts';
import {
  captureFocusTarget,
  cycleFocusInContainer,
  findWorkspaceFallbackTarget,
  isRestorableElement,
  restoreFocusTarget,
  type FocusDocumentLike,
  type FocusableElementLike,
} from '../src/ui/focusRestore.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

function makeMockEl(opts?: {
  connected?: boolean;
  disabled?: boolean;
  hidden?: boolean;
  offsetParent?: unknown;
}): FocusableElementLike & { focusCalls: Array<{ preventScroll?: boolean } | undefined> } {
  const focusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  const disabled = opts?.disabled ?? false;
  const hidden = opts?.hidden ?? false;
  return {
    focusCalls,
    isConnected: opts?.connected ?? true,
    offsetParent: opts && 'offsetParent' in opts ? opts.offsetParent : {},
    hasAttribute: (name: string) =>
      (name === 'disabled' && disabled) || (name === 'hidden' && hidden),
    closest: () => null,
    focus: (focusOpts?: { preventScroll?: boolean }) => {
      focusCalls.push(focusOpts);
    },
  };
}

function hexToRgb(hex: string): [number, number, number] {
  const clean = hex.replace('#', '');
  return [
    parseInt(clean.slice(0, 2), 16),
    parseInt(clean.slice(2, 4), 16),
    parseInt(clean.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrastRatio(fgHex: string, bgHex: string): number {
  const l1 = relativeLuminance(fgHex);
  const l2 = relativeLuminance(bgHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

function extractCssVar(block: string, varName: string): string {
  const re = new RegExp(`${varName}\\s*:\\s*(#[0-9A-Fa-f]{6})`);
  const m = block.match(re);
  assert.ok(m && m[1], `Expected ${varName} hex token in block`);
  return m[1];
}

function makeCommandInput(
  mode: 'read' | 'daily' | 'whiteboard' | 'memory' | 'system',
): AppCommandBuilderInput {
  return {
    store: {
      snapshot: { docs: [] },
      authStatus: null,
      undoAvailable: 0,
      lastUndoLabel: '',
      triggerUndo: async () => {},
      redoAvailable: 0,
      lastRedoLabel: '',
      triggerRedo: async () => {},
      trashCount: 0,
      setSystemTab: () => {},
      setMode: () => {},
      setMemorySubMode: () => {},
      setTheme: () => {},
      importTextbook: async () => null,
      refreshSnapshot: async () => null,
      activeHookTopicId: null,
      setActiveHookTopicId: async () => {},
    },
    layout: { marginOpen: false },
    updateLayout: () => {},
    readingPrefs: { showUnseenVocab: true, defaultTtsRate: 1 },
    updateReadingPrefs: () => {},
    isDarkTheme: false,
    supportsLibraryDrawer: true,
    effectiveDrawerOpen: false,
    effectiveDrawerPinned: false,
    setDrawerOpen: () => {},
    toggleDrawerPin: () => {},
    zenMode: false,
    setZenMode: () => {},
    setTrashOpen: () => {},
    setCaptureOpen: () => {},
    setCustomizerOpen: () => {},
    setLexiconSubTab: () => {},
    onOpenGraph: () => {},
    currentMode: mode,
    toast: () => {},
  };
}

describe('focusRestore deterministic focus lifecycle', () => {
  it('captures valid active elements and rejects body, disabled, or disconnected nodes', () => {
    const body = makeMockEl();
    const btn = makeMockEl();
    const disabled = makeMockEl({ disabled: true });
    const detached = makeMockEl({ connected: false });

    const doc: FocusDocumentLike = {
      activeElement: btn,
      body,
      documentElement: {},
      contains: (node: unknown) => node === btn || node === body || node === disabled,
    };

    assert.equal(captureFocusTarget(doc), btn);
    doc.activeElement = body;
    assert.equal(captureFocusTarget(doc), null);
    doc.activeElement = disabled;
    assert.equal(captureFocusTarget(doc), null);
    doc.activeElement = detached;
    assert.equal(captureFocusTarget(doc), null);
    assert.equal(isRestorableElement(btn, doc), true);
  });

  it('restores saved element, respects transferred focus, and falls back to workspace target', () => {
    const trigger = makeMockEl();
    const dialogInput = makeMockEl();
    const movedOutside = makeMockEl();
    const fallbackMain = makeMockEl();

    const doc: FocusDocumentLike = {
      activeElement: dialogInput,
      body: {},
      contains: (node: unknown) =>
        node === trigger || node === dialogInput || node === movedOutside || node === fallbackMain,
      querySelector: (sel: string) => (sel === '[data-workspace-focus-target]' ? fallbackMain : null),
    };
    const dialogContainer = { contains: (node: unknown) => node === dialogInput };

    assert.equal(restoreFocusTarget(trigger, { doc, container: dialogContainer }), true);
    assert.equal(trigger.focusCalls.length, 1);
    assert.deepEqual(trigger.focusCalls[0], { preventScroll: true });

    doc.activeElement = movedOutside;
    assert.equal(restoreFocusTarget(trigger, { doc, container: dialogContainer }), false);
    assert.equal(trigger.focusCalls.length, 1);

    assert.equal(restoreFocusTarget(trigger, { doc, container: dialogContainer, force: true }), true);
    assert.equal(trigger.focusCalls.length, 2);

    const detachedTrigger = makeMockEl({ connected: false });
    doc.activeElement = dialogInput;
    assert.equal(findWorkspaceFallbackTarget(doc), fallbackMain);
    assert.equal(restoreFocusTarget(detachedTrigger, { doc, container: dialogContainer }), true);
    assert.equal(fallbackMain.focusCalls.length, 1);
  });

  it('cycles focus forward and backward while skipping hidden or disabled nodes', () => {
    const first = makeMockEl();
    const hidden = makeMockEl({ hidden: true });
    const zeroLayout = makeMockEl({ offsetParent: null });
    const second = makeMockEl();
    const container = {
      querySelectorAll: () => [first, hidden, zeroLayout, second],
    };

    assert.equal(cycleFocusInContainer(container, first, false), true);
    assert.equal(second.focusCalls.length, 1);

    assert.equal(cycleFocusInContainer(container, second, false), true);
    assert.equal(first.focusCalls.length, 1);

    assert.equal(cycleFocusInContainer(container, first, true), true);
    assert.equal(second.focusCalls.length, 2);

    assert.equal(cycleFocusInContainer(container, {}, true), true);
    assert.equal(second.focusCalls.length, 3);
  });
});

describe('unified CommandPalette scopes and shortcuts', () => {
  it('exposes scoped actions across read, daily, whiteboard, and capture with transfersFocus', () => {
    const cmds = buildAppCommands(makeCommandInput('read'));
    const byId = new Map(cmds.map((c) => [c.id, c]));

    for (const id of [
      'open-reading-atelier',
      'open-daily-outliner',
      'open-spatial-whiteboard',
      'open-memory-workspace',
      'open-system-settings',
      'quick-capture',
      'quick-capture-inbox',
      'outliner-focus-today',
      'outliner-new-block',
      'whiteboard-fit-view',
      'whiteboard-new-card',
      'open-knowledge-graph',
    ]) {
      assert.ok(byId.has(id), `Missing command ${id}`);
    }

    assert.equal(byId.get('quick-capture')?.scope, 'capture');
    assert.equal(byId.get('quick-capture')?.transfersFocus, true);
    assert.equal(byId.get('outliner-focus-today')?.scope, 'daily');
    assert.equal(byId.get('whiteboard-fit-view')?.scope, 'whiteboard');
    assert.equal(byId.get('open-daily-outliner')?.transfersFocus, true);
    assert.equal(byId.get('open-spatial-whiteboard')?.transfersFocus, true);
  });

  it('registers unified G-chord and mode-specific shortcuts in SYMBIOTE_SHORTCUT_GROUPS', () => {
    const allItems = SYMBIOTE_SHORTCUT_GROUPS.flatMap((sec) => sec.items);
    const byId = new Map(allItems.map((item) => [item.id, item]));
    assert.ok(byId.has('goto-chords'));
    assert.ok(byId.get('goto-chords')?.keys.some((k) => k.includes('W')));
    assert.ok(byId.has('outliner-zoom'));
    assert.ok(byId.has('whiteboard-fit'));
  });
});

describe('performance invariants and layout preset resolution', () => {
  it('resolves all six WorkspaceLayoutPanel presets deterministically', () => {
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: false, marginDock: 'right', marginTabOrder: ['extracts'] }),
      'focus',
    );
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: true, marginDock: 'bottom', marginTabOrder: ['extracts'] }),
      'research',
    );
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: true, marginDock: 'float', marginTabOrder: ['extracts'] }),
      'floating',
    );
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: true, marginDock: 'left', marginTabOrder: ['extracts'] }),
      'mirrored',
    );
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: true, marginDock: 'right', marginTabOrder: ['vocab', 'extracts'] }),
      'language',
    );
    assert.equal(
      resolveActiveLayoutPreset({ marginOpen: true, marginDock: 'right', marginTabOrder: ['extracts', 'vocab'] }),
      'standard',
    );
  });

  it('enforces React.memo and ResizeObserver rAF throttling across workspace components', () => {
    const paletteSrc = readRepoFile('src/app/CommandPalette.tsx');
    assert.match(paletteSrc, /captureFocusTarget/);
    assert.match(paletteSrc, /restoreFocusTarget/);
    assert.match(paletteSrc, /cycleFocusInContainer/);

    for (const file of [
      'src/app/LibraryTree.tsx',
      'src/app/LibraryTreeRow.tsx',
      'src/app/KnowledgeDrawer.tsx',
      'src/app/WorkspaceLayoutPanel.tsx',
      'src/app/AppTopbar.tsx',
      'src/app/FloatingLearningDock.tsx',
    ]) {
      assert.match(readRepoFile(file), /\bmemo\(/, `Expected memo() in ${file}`);
    }

    const treeSrc = readRepoFile('src/app/LibraryTree.tsx');
    const roStart = treeSrc.indexOf('new ResizeObserver');
    const roEnd = treeSrc.indexOf('ro?.observe', roStart);
    assert.ok(roStart > 0 && roEnd > roStart);
    assert.doesNotMatch(
      treeSrc.slice(roStart, roEnd),
      /getComputedStyle/,
      'ResizeObserver callback must not call getComputedStyle',
    );
    assert.match(treeSrc.slice(roStart, roEnd), /requestAnimationFrame/);

    const motionSrc = readRepoFile('src/ui/motion.ts');
    assert.match(motionSrc, /requestAnimationFrame/);
  });
});

describe('Apple/Braun contrast tokens and mobile 44px touch targets', () => {
  it('meets WCAG AA (>= 4.5:1) contrast for ink-1, ink-2, and ink-3 across all three themes', () => {
    const tokens = readRepoFile('src/styles/tokens.css');
    const warmStart = tokens.indexOf(':root{');
    const crispStart = tokens.indexOf("[data-theme='crisp']{");
    const darkStart = tokens.indexOf("[data-theme='dark']{");
    assert.ok(warmStart >= 0 && crispStart > warmStart && darkStart > crispStart);

    const blocks: Array<[string, string]> = [
      ['Warm Paper', tokens.slice(warmStart, crispStart)],
      ['Crisp White', tokens.slice(crispStart, darkStart)],
      ['Carbon Noir', tokens.slice(darkStart, tokens.indexOf('\n', darkStart) + 1)],
    ];

    for (const [name, block] of blocks) {
      const bgCanvas = extractCssVar(block, '--bg-canvas');
      for (const inkVar of ['--ink-1', '--ink-2', '--ink-3']) {
        const ink = extractCssVar(block, inkVar);
        const ratio = contrastRatio(ink, bgCanvas);
        assert.ok(
          ratio >= 4.5,
          `${name} ${inkVar} (${ink}) on --bg-canvas (${bgCanvas}) ratio ${ratio.toFixed(2)} < 4.5`,
        );
      }
    }
  });

  it('provides 44px mobile touch targets, list containment, and stays within CSS byte budget', () => {
    const shell = readRepoFile('src/styles/shell.css');
    const overlays = readRepoFile('src/styles/overlays.css');
    assert.match(shell, /contain:layout style/);
    assert.match(shell, /min-height:44px/);
    assert.match(overlays, /min-height:44px/);

    const stylesDir = path.join(ROOT, 'src/styles');
    const cssFiles = fs.readdirSync(stylesDir).filter((f) => f.endsWith('.css'));
    assert.ok(cssFiles.length <= 5, `CSS file count ${cssFiles.length} exceeds 5`);
    const totalBytes = cssFiles.reduce(
      (sum, f) => sum + fs.statSync(path.join(stylesDir, f)).size,
      0,
    );
    assert.ok(totalBytes <= 199680, `CSS total bytes ${totalBytes} exceeds 199680`);
  });
});
