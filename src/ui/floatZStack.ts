export const FLOAT_Z_MIN = 70;
export const FLOAT_Z_MAX = 78;

export interface FloatZEntry {
  id: number;
  setZ: (z: number) => void;
}

let nextFloatPanelId = 1;
let floatZStack: FloatZEntry[] = [];

const clampFloatZ = (z: number): number => Math.min(FLOAT_Z_MAX, Math.max(FLOAT_Z_MIN, z));

function syncFloatZStack(): void {
  const count = floatZStack.length;
  const span = FLOAT_Z_MAX - FLOAT_Z_MIN;
  floatZStack.forEach((entry, index) => {
    const z =
      count <= span + 1
        ? FLOAT_Z_MIN + index
        : FLOAT_Z_MIN + Math.round((index / Math.max(1, count - 1)) * span);
    entry.setZ(clampFloatZ(z));
  });
}

export const allocateFloatPanelId = (): number => nextFloatPanelId++;

export const getInitialFloatZIndex = (): number => clampFloatZ(FLOAT_Z_MIN + floatZStack.length);

export function registerFloatPanel(entry: FloatZEntry): void {
  floatZStack = [...floatZStack.filter((item) => item.id !== entry.id), entry];
  syncFloatZStack();
}

export function focusFloatPanel(id: number): void {
  const idx = floatZStack.findIndex((item) => item.id === id);
  if (idx < 0 || idx === floatZStack.length - 1) return;
  const next = [...floatZStack];
  const [moved] = next.splice(idx, 1);
  next.push(moved!);
  floatZStack = next;
  syncFloatZStack();
}

export function unregisterFloatPanel(id: number): void {
  const next = floatZStack.filter((item) => item.id !== id);
  if (next.length === floatZStack.length) return;
  floatZStack = next;
  syncFloatZStack();
}

export function resetFloatZStack(): void {
  floatZStack = [];
  nextFloatPanelId = 1;
}
