/**
 * Lectio R1 — Explicit Browse <-> Focus <-> Edit Block Interaction State Machine
 *
 * Formal Invariants (see docs/FORMAL_INVARIANTS.md):
 *  - I1 (Browse-First Safe Click): single/double/triple click on prose or outliner text
 *    NEVER transitions from browse/focus into edit mode. Native word/paragraph selection
 *    is preserved on double/triple click.
 *  - I2 (Zero Leaf-Zoom Black Hole): clicking a bullet toggles collapse for branches and
 *    only focuses leaf nodes; zooming into a leaf node is refused.
 */

export type BlockInteractionMode = 'browse' | 'focus' | 'edit';

export type BlockInteractionState =
  | { mode: 'browse'; focusedBlockId: null }
  | { mode: 'focus'; focusedBlockId: string }
  | { mode: 'edit'; focusedBlockId: string };

export type BlockInteractionEvent =
  | { type: 'SINGLE_CLICK_TEXT'; blockId: string }
  | { type: 'DOUBLE_CLICK_TEXT'; blockId: string }
  | { type: 'TRIPLE_CLICK_TEXT'; blockId: string }
  | { type: 'CLICK_BULLET'; blockId: string; hasChildren: boolean }
  | { type: 'EXPLICIT_EDIT'; blockId: string }
  | { type: 'INSERT_NEW_BLOCK'; blockId: string }
  | { type: 'PRESS_KEY'; key: string; hasTextSelection?: boolean; modifier?: boolean }
  | { type: 'BLUR_COMMIT' }
  | { type: 'CLEAR_FOCUS' };

export type BlockInteractionEffect = 'none' | 'toggle_collapse' | 'focus_only' | 'enter_edit' | 'exit_edit';

export interface BlockInteractionTransition {
  state: BlockInteractionState;
  effect: BlockInteractionEffect;
}

export const INITIAL_BLOCK_INTERACTION_STATE: BlockInteractionState = {
  mode: 'browse',
  focusedBlockId: null,
};

export function createBlockInteractionState(): BlockInteractionState {
  return INITIAL_BLOCK_INTERACTION_STATE;
}

export function reduceBlockInteraction(
  state: BlockInteractionState,
  event: BlockInteractionEvent,
): BlockInteractionTransition {
  switch (event.type) {
    case 'SINGLE_CLICK_TEXT':
    case 'DOUBLE_CLICK_TEXT':
    case 'TRIPLE_CLICK_TEXT': {
      // Never hijack browse/focus into edit mode.
      // If already editing the SAME block, preserve edit session.
      if (state.mode === 'edit' && state.focusedBlockId === event.blockId) {
        return { state, effect: 'none' };
      }
      return {
        state: { mode: 'focus', focusedBlockId: event.blockId },
        effect: state.mode === 'edit' ? 'exit_edit' : 'focus_only',
      };
    }

    case 'CLICK_BULLET': {
      if (event.hasChildren) {
        return {
          state: { mode: 'focus', focusedBlockId: event.blockId },
          effect: 'toggle_collapse',
        };
      }
      return {
        state: { mode: 'focus', focusedBlockId: event.blockId },
        effect: 'focus_only',
      };
    }

    case 'EXPLICIT_EDIT':
    case 'INSERT_NEW_BLOCK':
      return {
        state: { mode: 'edit', focusedBlockId: event.blockId },
        effect: 'enter_edit',
      };

    case 'PRESS_KEY': {
      if (event.modifier) return { state, effect: 'none' };
      const k = event.key;
      if (k === 'Escape') {
        if (state.mode === 'edit') {
          return {
            state: { mode: 'focus', focusedBlockId: state.focusedBlockId },
            effect: 'exit_edit',
          };
        }
        if (state.mode === 'focus') {
          return {
            state: INITIAL_BLOCK_INTERACTION_STATE,
            effect: 'none',
          };
        }
        return { state, effect: 'none' };
      }
      if (
        (k === 'e' || k === 'E' || k === 'Enter') &&
        state.mode === 'focus' &&
        !event.hasTextSelection
      ) {
        return {
          state: { mode: 'edit', focusedBlockId: state.focusedBlockId },
          effect: 'enter_edit',
        };
      }
      return { state, effect: 'none' };
    }

    case 'BLUR_COMMIT':
      if (state.mode === 'edit') {
        return {
          state: { mode: 'focus', focusedBlockId: state.focusedBlockId },
          effect: 'exit_edit',
        };
      }
      return { state, effect: 'none' };

    case 'CLEAR_FOCUS':
      return {
        state: INITIAL_BLOCK_INTERACTION_STATE,
        effect: state.mode === 'edit' ? 'exit_edit' : 'none',
      };
  }
}

/**
 * Guard Bullet Zoom: only branch nodes (nodes with >= 1 child) can become zoomRootId.
 * Leaf nodes refuse zoom and keep currentZoomRootId intact (prevents 0-row black hole).
 */
export function resolveSafeZoomRootId(
  nodes: readonly { id: string; parent_id: string | null }[],
  requestedNodeId: string | null,
  currentZoomRootId: string | null,
): string | null {
  if (requestedNodeId === null) return null;
  if (!nodes.some((n) => n.id === requestedNodeId)) return currentZoomRootId;
  const hasChildren = nodes.some((n) => n.parent_id === requestedNodeId);
  return hasChildren ? requestedNodeId : currentZoomRootId;
}
