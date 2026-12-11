import {
  alignItems,
  type WhiteboardAction,
  type WhiteboardHistorySnap,
  type WhiteboardState,
} from './whiteboardStateTypes.ts';
import {
  clampCardSize,
  clampZoom,
  expandSectionsForItems,
  normalizeMarquee,
  rectsIntersect,
  WHITEBOARD_UNDO_LIMIT,
  type WorldRect,
} from './whiteboardTypes.ts';

export * from './whiteboardStateTypes.ts';

function cloneSnap(s: WhiteboardState): WhiteboardHistorySnap {
  return {
    items: s.items.map((it) => ({ ...it })),
    sections: s.sections.map((sec) => ({ ...sec })),
    edges: s.edges.map((e) => ({ ...e })),
  };
}

function pushUndo(s: WhiteboardState): WhiteboardHistorySnap[] {
  return [...s.undoStack.slice(-(WHITEBOARD_UNDO_LIMIT - 1)), cloneSnap(s)];
}

export function createInitialWhiteboardState(): WhiteboardState {
  return {
    mode: 'idle',
    boardId: null,
    viewport: { x: 64, y: 64, zoom: 1 },
    items: [],
    sections: [],
    edges: [],
    selectedItemIds: [],
    selectedSectionId: null,
    selectedEdgeId: null,
    editingItemId: null,
    marqueeStart: null,
    marqueeCurrent: null,
    connectingFromId: null,
    connectingPointer: null,
    undoStack: [],
    redoStack: [],
    dirtyVersion: 0,
  };
}

export function whiteboardReducer(state: WhiteboardState, action: WhiteboardAction): WhiteboardState {
  switch (action.type) {
    case 'LOAD_BOARD': {
      const { board, items, sections, edges } = action.detail;
      return {
        ...createInitialWhiteboardState(),
        boardId: board.id,
        viewport: { x: board.viewport_x, y: board.viewport_y, zoom: clampZoom(board.viewport_zoom) },
        items,
        sections,
        edges,
      };
    }
    case 'SET_MODE':
      return {
        ...state,
        mode: action.mode,
        editingItemId: action.mode === 'editing_inline' ? state.editingItemId : null,
        connectingFromId: action.mode === 'connecting' ? state.connectingFromId : null,
        connectingPointer: action.mode === 'connecting' ? state.connectingPointer : null,
        marqueeStart: action.mode === 'selecting_marquee' ? state.marqueeStart : null,
        marqueeCurrent: action.mode === 'selecting_marquee' ? state.marqueeCurrent : null,
      };
    case 'SET_VIEWPORT':
      return {
        ...state,
        viewport: {
          x: Math.round(action.viewport.x * 10) / 10,
          y: Math.round(action.viewport.y * 10) / 10,
          zoom: clampZoom(action.viewport.zoom),
        },
        dirtyVersion: action.markDirty ? state.dirtyVersion + 1 : state.dirtyVersion,
      };
    case 'SELECT_ITEMS': {
      const ids = action.additive
        ? Array.from(new Set([...state.selectedItemIds, ...action.ids]))
        : Array.from(new Set(action.ids));
      return { ...state, selectedItemIds: ids, selectedSectionId: null, selectedEdgeId: null };
    }
    case 'SELECT_SECTION':
      return { ...state, selectedItemIds: [], selectedSectionId: action.id, selectedEdgeId: null, editingItemId: null };
    case 'SELECT_EDGE':
      return { ...state, selectedItemIds: [], selectedSectionId: null, selectedEdgeId: action.id, editingItemId: null };
    case 'CLEAR_SELECTION':
      return {
        ...state,
        mode: 'idle',
        selectedItemIds: [],
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
        connectingFromId: null,
        connectingPointer: null,
        marqueeStart: null,
        marqueeCurrent: null,
      };
    case 'BEGIN_MARQUEE':
      return {
        ...state,
        mode: 'selecting_marquee',
        marqueeStart: action.start,
        marqueeCurrent: action.start,
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
      };
    case 'UPDATE_MARQUEE': {
      if (state.mode !== 'selecting_marquee' || !state.marqueeStart) return state;
      const box: WorldRect = normalizeMarquee(state.marqueeStart, action.current);
      return {
        ...state,
        marqueeCurrent: action.current,
        selectedItemIds: state.items.filter((it) => rectsIntersect(box, it)).map((it) => it.id),
      };
    }
    case 'END_MARQUEE':
      return { ...state, mode: 'idle', marqueeStart: null, marqueeCurrent: null };
    case 'BEGIN_DRAG':
      return { ...state, mode: 'dragging_items', selectedItemIds: action.itemIds, undoStack: pushUndo(state), redoStack: [] };
    case 'MOVE_ITEMS':
      return {
        ...state,
        items: state.items.map((it) => {
          const pt = action.deltas[it.id];
          return pt ? { ...it, x: Math.round(pt.x), y: Math.round(pt.y), updated_at: Date.now() } : it;
        }),
      };
    case 'END_DRAG': {
      const movedSet = new Set(state.selectedItemIds);
      const moved = state.items.filter((it) => movedSet.has(it.id));
      return {
        ...state,
        mode: 'idle',
        sections: expandSectionsForItems(state.sections, moved),
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'BEGIN_RESIZE':
      return {
        ...state,
        mode: 'resizing_item',
        selectedItemIds: [action.itemId],
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
        undoStack: pushUndo(state),
        redoStack: [],
      };
    case 'RESIZE_ITEM': {
      const size = clampCardSize(action.width, action.height);
      return {
        ...state,
        items: state.items.map((it) =>
          it.id === action.id ? { ...it, width: size.width, height: size.height, updated_at: Date.now() } : it,
        ),
      };
    }
    case 'END_RESIZE': {
      const resizedSet = new Set(state.selectedItemIds);
      const resized = state.items.filter((it) => resizedSet.has(it.id));
      return {
        ...state,
        mode: 'idle',
        sections: expandSectionsForItems(state.sections, resized),
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'BEGIN_CONNECT':
      return { ...state, mode: 'connecting', connectingFromId: action.fromId, connectingPointer: action.pointer };
    case 'UPDATE_CONNECT':
      return state.mode === 'connecting' ? { ...state, connectingPointer: action.pointer } : state;
    case 'COMPLETE_CONNECT': {
      if (!state.connectingFromId || state.connectingFromId === action.toId) {
        return { ...state, mode: 'idle', connectingFromId: null, connectingPointer: null };
      }
      if (state.edges.some((e) => e.source_item_id === action.edge.source_item_id && e.target_item_id === action.edge.target_item_id)) {
        return { ...state, mode: 'idle', connectingFromId: null, connectingPointer: null };
      }
      return {
        ...state,
        mode: 'idle',
        connectingFromId: null,
        connectingPointer: null,
        undoStack: pushUndo(state),
        redoStack: [],
        edges: [...state.edges, action.edge],
        selectedEdgeId: action.edge.id,
        selectedItemIds: [],
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'CANCEL_CONNECT':
      return { ...state, mode: 'idle', connectingFromId: null, connectingPointer: null };
    case 'ENTER_EDIT':
      return { ...state, mode: 'editing_inline', editingItemId: action.itemId, selectedItemIds: [action.itemId], selectedSectionId: null, selectedEdgeId: null };
    case 'EXIT_EDIT':
      return { ...state, mode: 'idle', editingItemId: null };
    case 'ADD_ITEM':
      return {
        ...state,
        mode: action.edit ? 'editing_inline' : 'idle',
        editingItemId: action.edit ? action.item.id : null,
        undoStack: pushUndo(state),
        redoStack: [],
        items: [...state.items, action.item],
        selectedItemIds: [action.item.id],
        selectedSectionId: null,
        selectedEdgeId: null,
        dirtyVersion: state.dirtyVersion + 1,
      };
    case 'PATCH_ITEM':
      return {
        ...state,
        undoStack: action.pushHistory ? pushUndo(state) : state.undoStack,
        redoStack: action.pushHistory ? [] : state.redoStack,
        items: state.items.map((it) => (it.id === action.id ? { ...it, ...action.patch, updated_at: Date.now() } : it)),
        dirtyVersion: state.dirtyVersion + 1,
      };
    case 'ADD_SECTION':
      return {
        ...state,
        mode: 'idle',
        undoStack: pushUndo(state),
        redoStack: [],
        sections: [...state.sections, action.section],
        selectedSectionId: action.section.id,
        selectedItemIds: [],
        dirtyVersion: state.dirtyVersion + 1,
      };
    case 'PATCH_SECTION':
      return {
        ...state,
        undoStack: action.pushHistory ? pushUndo(state) : state.undoStack,
        redoStack: action.pushHistory ? [] : state.redoStack,
        sections: state.sections.map((s) => (s.id === action.id ? { ...s, ...action.patch, updated_at: Date.now() } : s)),
        dirtyVersion: state.dirtyVersion + 1,
      };
    case 'PATCH_EDGE':
      return {
        ...state,
        undoStack: pushUndo(state),
        redoStack: [],
        edges: state.edges.map((e) => (e.id === action.id ? { ...e, ...action.patch, updated_at: Date.now() } : e)),
        dirtyVersion: state.dirtyVersion + 1,
      };
    case 'DELETE_SELECTED': {
      if (state.selectedItemIds.length === 0 && !state.selectedSectionId && !state.selectedEdgeId) return state;
      const itemSet = new Set(state.selectedItemIds);
      return {
        ...state,
        mode: 'idle',
        undoStack: pushUndo(state),
        redoStack: [],
        items: state.items.filter((it) => !itemSet.has(it.id)),
        sections: state.sections.filter((s) => s.id !== state.selectedSectionId),
        edges: state.edges.filter((e) => e.id !== state.selectedEdgeId && !itemSet.has(e.source_item_id) && !itemSet.has(e.target_item_id)),
        selectedItemIds: [],
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'SET_SELECTED_COLOR': {
      const itemSet = new Set(state.selectedItemIds);
      return {
        ...state,
        undoStack: pushUndo(state),
        redoStack: [],
        items: itemSet.size > 0 ? state.items.map((it) => (itemSet.has(it.id) ? { ...it, color: action.color } : it)) : state.items,
        sections: state.selectedSectionId ? state.sections.map((s) => (s.id === state.selectedSectionId ? { ...s, color: action.color } : s)) : state.sections,
        edges: state.selectedEdgeId ? state.edges.map((e) => (e.id === state.selectedEdgeId ? { ...e, color: action.color } : e)) : state.edges,
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'ALIGN_SELECTED':
      if (state.selectedItemIds.length < 2) return state;
      return { ...state, undoStack: pushUndo(state), redoStack: [], items: alignItems(state.items, state.selectedItemIds, action.op), dirtyVersion: state.dirtyVersion + 1 };
    case 'UNDO': {
      const prev = state.undoStack[state.undoStack.length - 1];
      if (!prev) return state;
      return {
        ...state,
        mode: 'idle',
        items: prev.items,
        sections: prev.sections,
        edges: prev.edges,
        undoStack: state.undoStack.slice(0, -1),
        redoStack: [...state.redoStack.slice(-(WHITEBOARD_UNDO_LIMIT - 1)), cloneSnap(state)],
        selectedItemIds: [],
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
    case 'REDO': {
      const next = state.redoStack[state.redoStack.length - 1];
      if (!next) return state;
      return {
        ...state,
        mode: 'idle',
        items: next.items,
        sections: next.sections,
        edges: next.edges,
        undoStack: [...state.undoStack.slice(-(WHITEBOARD_UNDO_LIMIT - 1)), cloneSnap(state)],
        redoStack: state.redoStack.slice(0, -1),
        selectedItemIds: [],
        selectedSectionId: null,
        selectedEdgeId: null,
        editingItemId: null,
        dirtyVersion: state.dirtyVersion + 1,
      };
    }
  }
}
