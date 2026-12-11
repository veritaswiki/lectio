import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { describe, it } from 'node:test';
import { buildAuthStatus } from '../server/auth/authCodec.ts';
import type { AuthUser, OutlinerNode } from '../shared/types.ts';
import {
  extractAcronym,
  isClozeCardLike,
  isDailyNoteLike,
  rankPaletteItems,
  scorePaletteCandidate,
  stepPaletteSelection,
  type PaletteScoreCandidate,
} from '../src/ui/commandPaletteScoring.ts';
import { enforceFocusWithinContainer, type FocusableElementLike } from '../src/ui/focusRestore.ts';
import { resolveHeaderAuthState } from '../src/ui/headerAuthModel.ts';
import {
  applyOutlinerBlockCommand,
  captureEditableCaret,
  classifyOutlinerKeyCommand,
  createOutlinerErgonomicsState,
  indentOutlinerBlock,
  moveOutlinerBlockSibling,
  outdentOutlinerBlock,
  restoreEditableCaret,
  runScrollLockedBlockMove,
  type CaretTargetLike,
} from '../src/ui/outlinerBlockErgonomics.ts';

const ROOT = path.resolve(import.meta.dirname, '..');

function makeNode(
  id: string,
  parentId: string | null,
  ord: number,
  text: string,
  collapsed = false,
): OutlinerNode {
  return {
    id,
    doc_id: 'doc_p0_8',
    parent_id: parentId,
    ord,
    text,
    collapsed,
    portal_target_id: null,
    aliases: [],
    updated_at: 1,
  };
}

function makeAuthUser(role: 'user' | 'owner'): AuthUser {
  return {
    id: role === 'owner' ? 'usr_owner_p08' : 'usr_member_p08',
    username: role === 'owner' ? 'owner_p08' : 'member_p08',
    display_name: role === 'owner' ? 'Owner P08' : 'Member P08',
    email: null,
    email_verified: false,
    role,
    tier: role === 'owner' ? 'vip' : 'free',
    effective_tier: role === 'owner' ? 'vip' : 'free',
    tier_expires_at: null,
    rwkv_enabled: role === 'owner',
    storage_quota_mb: 512,
    max_topics: null,
    max_cards: null,
    created_at: 1_700_000_000_000,
  };
}

function makeFocusEl(opts?: {
  connected?: boolean;
  disabled?: boolean;
  hidden?: boolean;
}): FocusableElementLike & { focusCalls: Array<{ preventScroll?: boolean } | undefined> } {
  const focusCalls: Array<{ preventScroll?: boolean } | undefined> = [];
  return {
    focusCalls,
    isConnected: opts?.connected ?? true,
    offsetParent: {},
    hasAttribute: (name: string) =>
      (name === 'disabled' && Boolean(opts?.disabled)) ||
      (name === 'hidden' && Boolean(opts?.hidden)),
    closest: () => null,
    focus: (focusOpts?: { preventScroll?: boolean }) => {
      focusCalls.push(focusOpts);
    },
  };
}

function getSiblings(nodes: readonly OutlinerNode[], parentId: string | null): OutlinerNode[] {
  return nodes.filter((n) => n.parent_id === parentId).sort((a, b) => a.ord - b.ord);
}

describe('P0-8 Deliverable 1: Ranked Cmd+K scoring, keyboard nav, and zero focus leak', () => {
  it('ranks exact > prefix > acronym_exact > acronym_prefix > word_prefix > substring > keyword > snippet', () => {
    const items: PaletteScoreCandidate[] = [
      { id: 'snip', label: 'Unrelated Topic', kind: 'document', snippet: 'mentions qc in body' },
      { id: 'kw', label: 'Archive Box', kind: 'action', keywords: 'qc capture inbox' },
      { id: 'sub', label: 'My qc notes', kind: 'note' },
      { id: 'acro-pfx', label: 'Quick Capture Modal', kind: 'action' },
      { id: 'acro-exact', label: 'Quick Capture', kind: 'action' },
      { id: 'pfx', label: 'QC Workflow', kind: 'document' },
      { id: 'exact', label: 'QC', kind: 'recent', recencyRank: 2 },
    ];

    const ranked = rankPaletteItems('qc', items);
    assert.deepEqual(
      ranked.map((r) => r.id),
      ['exact', 'pfx', 'acro-exact', 'acro-pfx', 'sub', 'kw', 'snip'],
    );
    assert.equal(ranked[0]!.tier, 'exact');
    assert.equal(ranked[1]!.tier, 'prefix');
    assert.equal(ranked[2]!.tier, 'acronym_exact');
    assert.equal(ranked[2]!.matchedAcronym, true);
    assert.equal(ranked[3]!.tier, 'acronym_prefix');
    assert.equal(ranked[3]!.matchedAcronym, true);
  });

  it('extracts acronyms across whitespace, camelCase, and punctuation and classifies daily/cloze items', () => {
    assert.equal(extractAcronym('Reading Atelier'), 'ra');
    assert.equal(extractAcronym('DailyOutlinerView'), 'dov');
    assert.equal(extractAcronym('FSRS-6 Review Queue'), 'f6rq');
    assert.equal(isDailyNoteLike('2026-12-11 日记'), true);
    assert.equal(isDailyNoteLike('Scratchpad', ['daily']), true);
    assert.equal(isDailyNoteLike('Atomic Note', ['philosophy']), false);
    assert.equal(isClozeCardLike('Method of {{c1::loci}}'), true);
    assert.equal(isClozeCardLike('Plain question', 'cloze'), true);
    assert.equal(isClozeCardLike('Plain question', 'qa'), false);
  });

  it('scores recent documents, daily notes, cloze cards, and quick actions deterministically without inverting tiers', () => {
    const corpus: PaletteScoreCandidate[] = [
      { id: 'doc-1', label: 'Spaced Repetition Notes', kind: 'document' },
      { id: 'daily-1', label: '2026-12-11 Daily Review', kind: 'daily', keywords: 'daily journal' },
      { id: 'cloze-1', label: 'SR Algorithm Cloze', kind: 'cloze', keywords: 'fsrs rwkv' },
      { id: 'recent-1', label: 'SR Guide', kind: 'recent', recencyRank: 0 },
      { id: 'action-1', label: 'Start Review', kind: 'action', isContextual: true },
    ];

    const ranked = rankPaletteItems('sr', corpus);
    assert.deepEqual(
      ranked.map((r) => r.id),
      ['recent-1', 'cloze-1', 'action-1', 'doc-1'],
    );
    assert.equal(ranked[0]!.tier, 'prefix');
    assert.equal(ranked[1]!.tier, 'prefix');
    assert.equal(ranked[2]!.tier, 'acronym_exact');
    assert.equal(ranked[3]!.tier, 'acronym_prefix');

    const dailyRanked = rankPaletteItems('2026-12-11', corpus);
    assert.equal(dailyRanked[0]!.id, 'daily-1');
    assert.equal(dailyRanked[0]!.tier, 'prefix');

    assert.equal(scorePaletteCandidate('zzzz-no-match', corpus[0]!), null);
  });

  it('steps keyboard selection cleanly with wrap-around and enforces zero focus leak outside palette container', () => {
    const keys = ['r1', 'r2', 'r3'];
    assert.equal(stepPaletteSelection(null, keys, 'next'), 'r1');
    assert.equal(stepPaletteSelection('r1', keys, 'next'), 'r2');
    assert.equal(stepPaletteSelection('r3', keys, 'next'), 'r1');
    assert.equal(stepPaletteSelection('r1', keys, 'prev'), 'r3');
    assert.equal(stepPaletteSelection('r2', keys, 'first'), 'r1');
    assert.equal(stepPaletteSelection('r2', keys, 'last'), 'r3');
    assert.equal(stepPaletteSelection('r1', [], 'next'), null);

    const paletteInput = makeFocusEl();
    const bgEditor = makeFocusEl();
    const dialogContainer = {
      contains: (node: unknown) => node === paletteInput,
      querySelectorAll: () => [paletteInput],
    };

    assert.equal(enforceFocusWithinContainer(dialogContainer, paletteInput, paletteInput), false);
    assert.equal(paletteInput.focusCalls.length, 0);

    assert.equal(enforceFocusWithinContainer(dialogContainer, bgEditor, paletteInput), true);
    assert.equal(paletteInput.focusCalls.length, 1);
    assert.deepEqual(paletteInput.focusCalls[0], { preventScroll: true });

    const paletteSrc = fs.readFileSync(path.join(ROOT, 'src/app/CommandPalette.tsx'), 'utf8');
    const modelSrc = fs.readFileSync(path.join(ROOT, 'src/app/commandPaletteModel.ts'), 'utf8');
    assert.match(modelSrc, /rankPaletteItems/);
    assert.match(paletteSrc, /buildContentPaletteRows/);
    assert.match(paletteSrc, /stepPaletteSelection/);
    assert.match(paletteSrc, /enforceFocusWithinContainer/);
    assert.match(paletteSrc, /document\.addEventListener\('focusin', onFocusIn, true\)/);
  });
});

describe('P0-8 Deliverable 2: Keyboard-first outliner block moves, caret, undo/redo, and zero scroll jump', () => {
  it('classifies Alt+Up/Alt+Down, Tab/Shift+Tab, and Cmd/Ctrl+Z/Shift+Z without triggering during IME', () => {
    assert.equal(classifyOutlinerKeyCommand({ key: 'ArrowUp', altKey: true }), 'move_up');
    assert.equal(classifyOutlinerKeyCommand({ key: 'ArrowDown', altKey: true }), 'move_down');
    assert.equal(classifyOutlinerKeyCommand({ key: 'Tab' }), 'indent');
    assert.equal(classifyOutlinerKeyCommand({ key: 'Tab', shiftKey: true }), 'outdent');
    assert.equal(classifyOutlinerKeyCommand({ key: 'z', metaKey: true }), 'undo');
    assert.equal(classifyOutlinerKeyCommand({ key: 'z', metaKey: true, shiftKey: true }), 'redo');
    assert.equal(classifyOutlinerKeyCommand({ key: 'y', ctrlKey: true }), 'redo');
    assert.equal(classifyOutlinerKeyCommand({ key: 'Tab', isComposing: true }), null);
    assert.equal(classifyOutlinerKeyCommand({ key: 'ArrowUp', altKey: false }), null);
  });

  it('reorders siblings via Alt+Up/Alt+Down preserving subtrees, contiguous ord, caret offset, and boundary no-ops', () => {
    const initial = createOutlinerErgonomicsState(
      [
        makeNode('a', null, 0, 'Alpha block'),
        makeNode('b', null, 1, 'Beta block with caret'),
        makeNode('b1', 'b', 0, 'Beta child'),
        makeNode('c', null, 2, 'Gamma block'),
      ],
      { focusedNodeId: 'b', editingNodeId: 'b', caret: { start: 5, end: 10 } },
    );

    const movedUp = applyOutlinerBlockCommand(initial, 'move_up');
    assert.deepEqual(getSiblings(movedUp.nodes, null).map((n) => n.id), ['b', 'a', 'c']);
    assert.deepEqual(getSiblings(movedUp.nodes, null).map((n) => n.ord), [0, 1, 2]);
    assert.equal(movedUp.nodes.find((n) => n.id === 'b1')?.parent_id, 'b');
    assert.deepEqual(movedUp.caret, { start: 5, end: 10 });
    assert.equal(movedUp.undoStack.length, 1);

    const atTopNoop = applyOutlinerBlockCommand(movedUp, 'move_up');
    assert.equal(atTopNoop.undoStack.length, 1);
    assert.deepEqual(getSiblings(atTopNoop.nodes, null).map((n) => n.id), ['b', 'a', 'c']);

    const movedDown = applyOutlinerBlockCommand(atTopNoop, 'move_down');
    assert.deepEqual(getSiblings(movedDown.nodes, null).map((n) => n.id), ['a', 'b', 'c']);
    assert.deepEqual(movedDown.caret, { start: 5, end: 10 });
    assert.equal(movedDown.undoStack.length, 2);

    const directNoop = moveOutlinerBlockSibling(movedDown.nodes, 'c', 1);
    assert.equal(directNoop.moved, false);
  });

  it('indents/outdents via Tab/Shift+Tab respecting zoomRootId, expanding collapsed parents, and preserving undo/redo + caret', () => {
    const base = createOutlinerErgonomicsState(
      [
        makeNode('root', null, 0, 'Root'),
        makeNode('p1', 'root', 0, 'Parent 1', true),
        makeNode('p2', 'root', 1, 'Parent 2 editable'),
      ],
      { zoomRootId: 'root', focusedNodeId: 'p2', editingNodeId: 'p2', caret: { start: 9, end: 9 } },
    );

    const blockedOutdent = applyOutlinerBlockCommand(base, 'outdent');
    assert.equal(blockedOutdent.undoStack.length, 0);
    assert.equal(blockedOutdent.nodes.find((n) => n.id === 'p2')?.parent_id, 'root');

    const indented = applyOutlinerBlockCommand(blockedOutdent, 'indent');
    assert.equal(indented.nodes.find((n) => n.id === 'p2')?.parent_id, 'p1');
    assert.equal(indented.nodes.find((n) => n.id === 'p1')?.collapsed, false);
    assert.deepEqual(indented.caret, { start: 9, end: 9 });
    assert.equal(indented.undoStack.length, 1);

    const outdented = applyOutlinerBlockCommand(indented, 'outdent');
    assert.equal(outdented.nodes.find((n) => n.id === 'p2')?.parent_id, 'root');
    assert.deepEqual(outdented.caret, { start: 9, end: 9 });
    assert.equal(outdented.undoStack.length, 2);

    const undone1 = applyOutlinerBlockCommand(outdented, 'undo');
    assert.equal(undone1.nodes.find((n) => n.id === 'p2')?.parent_id, 'p1');
    assert.deepEqual(undone1.caret, { start: 9, end: 9 });
    assert.equal(undone1.redoStack.length, 1);

    const undone2 = applyOutlinerBlockCommand(undone1, 'undo');
    assert.equal(undone2.nodes.find((n) => n.id === 'p2')?.parent_id, 'root');
    assert.equal(undone2.redoStack.length, 2);

    const redone1 = applyOutlinerBlockCommand(undone2, 'redo');
    assert.equal(redone1.nodes.find((n) => n.id === 'p2')?.parent_id, 'p1');
    assert.deepEqual(redone1.caret, { start: 9, end: 9 });

    assert.equal(indentOutlinerBlock(base.nodes, 'p1').moved, false);
    assert.equal(outdentOutlinerBlock(base.nodes, 'p1', 'root').moved, false);
  });

  it('maintains zero scroll jump and exact caret offset across 60 rapid interleaved block moves', () => {
    let state = createOutlinerErgonomicsState(
      [
        makeNode('b0', null, 0, 'Zero anchor block'),
        makeNode('b1', null, 1, 'First moving block with long text'),
        makeNode('b2', null, 2, 'Second sibling block'),
        makeNode('b3', null, 3, 'Third sibling block'),
      ],
      { focusedNodeId: 'b1', editingNodeId: 'b1', caret: { start: 13, end: 19 } },
    );

    const scrollEl = { scrollTop: 640 };
    let simulatedRectTop = 220;
    const makeFakeInput = (text: string, start: number, end: number): CaretTargetLike & {
      getBoundingClientRect: () => { top: number };
      preventScrollUsed: boolean;
    } => ({
      value: text,
      selectionStart: start,
      selectionEnd: end,
      preventScrollUsed: false,
      getBoundingClientRect: () => ({ top: simulatedRectTop }),
      focus(opts?: { preventScroll?: boolean }) {
        this.preventScrollUsed = Boolean(opts?.preventScroll);
        if (!opts?.preventScroll) scrollEl.scrollTop += 180;
      },
      setSelectionRange(s: number, e: number) {
        this.selectionStart = s;
        this.selectionEnd = e;
      },
    });

    const inputEl = makeFakeInput('First moving block with long text', 13, 19);
    assert.deepEqual(captureEditableCaret(inputEl), { start: 13, end: 19 });
    assert.equal(restoreEditableCaret(inputEl, { start: 13, end: 19 }), true);
    assert.equal(inputEl.preventScrollUsed, true);

    const sequence = ['move_down', 'indent', 'outdent', 'move_up', 'move_down', 'move_up'] as const;
    for (let i = 0; i < 60; i += 1) {
      const cmd = sequence[i % sequence.length]!;
      const beforeScroll = scrollEl.scrollTop;
      const moveRes = runScrollLockedBlockMove({
        scrollEl,
        targetEl: inputEl,
        blockIndex: 1,
        execute: () => {
          state = applyOutlinerBlockCommand(state, cmd, { caret: captureEditableCaret(inputEl) });
          simulatedRectTop = 220;
          return state;
        },
        resolveAfterTarget: () => inputEl,
      });
      assert.equal(scrollEl.scrollTop, beforeScroll);
      assert.equal(moveRes.scrollDelta, 0);
      assert.equal(inputEl.selectionStart, 13);
      assert.equal(inputEl.selectionEnd, 19);
      assert.deepEqual(state.caret, { start: 13, end: 19 });
    }
  });
});

describe('P0-8 Deliverable 3: Local-mode and guest-mode header clarity', () => {
  it('guarantees zero auth chrome in local mode and strictly one unobtrusive sign-in affordance in guest preview', () => {
    const localOff = buildAuthStatus('off', 'all', null);
    const guestOpen = buildAuthStatus('open', 'disabled', null);
    const guestInvite = buildAuthStatus('invite', 'disabled', null);
    const singleAnon = buildAuthStatus('single', 'owner-only', null);
    const hostedUser = buildAuthStatus('open', 'per-user', makeAuthUser('user'));
    const hostedOwner = buildAuthStatus('invite', 'owner-only', makeAuthUser('owner'));

    for (const localCase of [null, undefined, localOff] as const) {
      const header = resolveHeaderAuthState(localCase);
      assert.equal(header.mode, 'local');
      assert.equal(header.showAnyAuthChrome, false);
      assert.equal(header.showTopbarSignIn, false);
      assert.equal(header.showGuestStrip, false);
      assert.equal(header.showStripSignIn, false);
      assert.equal(header.totalHeaderSignInAffordances, 0);
      assert.equal(header.allowAuthModal, false);
      assert.equal(header.showAccountCommands, false);
      assert.equal(header.showAdminCommands, false);
    }

    for (const guestCase of [guestOpen, guestInvite] as const) {
      const visible = resolveHeaderAuthState(guestCase, { stripDismissed: false });
      assert.equal(visible.mode, 'guest_preview');
      assert.equal(visible.showAnyAuthChrome, true);
      assert.equal(visible.showTopbarSignIn, true);
      assert.equal(visible.showGuestStrip, true);
      assert.equal(visible.showStripSignIn, false);
      assert.equal(visible.totalHeaderSignInAffordances, 1);
      assert.equal(visible.allowAuthModal, true);

      const dismissed = resolveHeaderAuthState(guestCase, { stripDismissed: true });
      assert.equal(dismissed.showGuestStrip, false);
      assert.equal(dismissed.showTopbarSignIn, true);
      assert.equal(dismissed.totalHeaderSignInAffordances, 1);
    }

    const singleState = resolveHeaderAuthState(singleAnon);
    assert.equal(singleState.mode, 'hosted_signin_required');
    assert.equal(singleState.showTopbarSignIn, true);
    assert.equal(singleState.showGuestStrip, false);
    assert.equal(singleState.totalHeaderSignInAffordances, 1);

    const userState = resolveHeaderAuthState(hostedUser);
    assert.equal(userState.mode, 'hosted_authenticated');
    assert.equal(userState.showAnyAuthChrome, false);
    assert.equal(userState.totalHeaderSignInAffordances, 0);
    assert.equal(userState.showAccountCommands, true);
    assert.equal(userState.showAdminCommands, false);

    const ownerState = resolveHeaderAuthState(hostedOwner);
    assert.equal(ownerState.mode, 'hosted_authenticated');
    assert.equal(ownerState.showAnyAuthChrome, false);
    assert.equal(ownerState.totalHeaderSignInAffordances, 0);
    assert.equal(ownerState.showAccountCommands, true);
    assert.equal(ownerState.showAdminCommands, true);
  });

  it('wires resolveHeaderAuthState into AppTopbar and GuestPreviewStrip without duplicate sign-in chrome', () => {
    const topbarSrc = fs.readFileSync(path.join(ROOT, 'src/app/AppTopbar.tsx'), 'utf8');
    const stripSrc = fs.readFileSync(path.join(ROOT, 'src/app/GuestPreviewStrip.tsx'), 'utf8');
    const appSrc = fs.readFileSync(path.join(ROOT, 'src/app/App.tsx'), 'utf8');

    assert.match(topbarSrc, /resolveHeaderAuthState/);
    assert.match(topbarSrc, /data-guest-auth-trigger="true"/);
    assert.match(topbarSrc, /topbar-guest-signin/);
    assert.match(stripSrc, /resolveHeaderAuthState/);
    assert.match(stripSrc, /headerAuth\.showStripSignIn/);
    assert.match(appSrc, /useOutlinerErgonomics/);
    assert.match(appSrc, /authStatus=\{store\.authStatus\}/);
  });
});
