import { useEffect } from 'react';
import {
  reduceBlockInteraction,
  type BlockInteractionState,
} from '../../../shared/editorInteractionState.ts';

export function useBlockFocusKey(
  interaction: BlockInteractionState,
  editingIndex: number | null,
  onStartEditBlock: (idx: number) => void,
  onInteractionChange: (next: BlockInteractionState) => void,
): void {
  useEffect(() => {
    const onFocusKey = (e: KeyboardEvent) => {
      if (editingIndex !== null) return;
      if (interaction.mode !== 'focus' || interaction.focusedBlockId === null) return;
      const active = document.activeElement as HTMLElement | null;
      if (
        active &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable)
      ) {
        return;
      }
      const sel = window.getSelection();
      const hasTextSelection = Boolean(sel && !sel.isCollapsed && sel.toString().trim().length > 0);
      const res = reduceBlockInteraction(interaction, {
        type: 'PRESS_KEY',
        key: e.key,
        hasTextSelection,
        modifier: e.metaKey || e.ctrlKey || e.altKey,
      });
      if (res.effect === 'enter_edit') {
        e.preventDefault();
        const idx = Number(interaction.focusedBlockId);
        if (!Number.isNaN(idx)) onStartEditBlock(idx);
      } else if (res.state !== interaction) {
        onInteractionChange(res.state);
      }
    };
    window.addEventListener('keydown', onFocusKey);
    return () => window.removeEventListener('keydown', onFocusKey);
  }, [editingIndex, interaction, onInteractionChange, onStartEditBlock]);
}
