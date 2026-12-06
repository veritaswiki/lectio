import { createContext, use, type ReactNode } from 'react';
import type { PinboardController } from './usePinnedCards.ts';

const PinboardContext = createContext<PinboardController | null>(null);

export interface PinboardProviderProps {
  value: PinboardController;
  children: ReactNode;
}

export function PinboardProvider({ value, children }: PinboardProviderProps) {
  return <PinboardContext value={value}>{children}</PinboardContext>;
}

/** Optional consumer hook using React 19 `use(Context)` — returns null outside provider. */
export function usePinboard(): PinboardController | null {
  return use(PinboardContext);
}
