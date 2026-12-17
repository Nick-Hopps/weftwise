'use client';

import {
  createContext,
  useContext,
  useMemo,
  useState,
  type ReactNode,
  type Dispatch,
  type SetStateAction,
} from 'react';

/** 同一篇正文只维护一套滚动监听。停靠和抽屉只提供目录与进度的显示位置。 */
export interface ReadingDock {
  outline: HTMLElement;
  progress: HTMLElement;
  onNavigate?: () => void;
}
const Dock = createContext<{
  infoSlot: HTMLDivElement | null;
  setInfoSlot: Dispatch<SetStateAction<HTMLDivElement | null>>;
  actionSlot: HTMLDivElement | null;
  setActionSlot: Dispatch<SetStateAction<HTMLDivElement | null>>;
  slots: ReadingDock | null;
  setSlots: Dispatch<SetStateAction<ReadingDock | null>>;
} | null>(null);

export function ReadingDockProvider({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<ReadingDock | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  const [infoSlot, setInfoSlot] = useState<HTMLDivElement | null>(null);
  const value = useMemo(
    () => ({ slots, setSlots, actionSlot, setActionSlot, infoSlot, setInfoSlot }),
    [slots, actionSlot, infoSlot],
  );
  return <Dock.Provider value={value}>{children}</Dock.Provider>;
}

export function useReadingDock() {
  return useContext(Dock);
}
