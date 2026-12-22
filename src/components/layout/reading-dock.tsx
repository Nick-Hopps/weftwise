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

/** 同一篇正文只维护一套滚动监听。停靠和抽屉只提供目录、批注与进度的显示位置。 */
export interface ReadingDock {
  outline: HTMLElement;
  progress: HTMLElement;
  onNavigate?: () => void;
}
const Dock = createContext<{
  infoSlot: HTMLDivElement | null;
  setInfoSlot: Dispatch<SetStateAction<HTMLDivElement | null>>;
  notesSlot: HTMLDivElement | null;
  setNotesSlot: Dispatch<SetStateAction<HTMLDivElement | null>>;
  notesCount: number;
  setNotesCount: Dispatch<SetStateAction<number>>;
  actionSlot: HTMLDivElement | null;
  setActionSlot: Dispatch<SetStateAction<HTMLDivElement | null>>;
  slots: ReadingDock | null;
  setSlots: Dispatch<SetStateAction<ReadingDock | null>>;
  openSource: ((sourceId: string) => void) | null;
  setOpenSource: Dispatch<SetStateAction<((sourceId: string) => void) | null>>;
} | null>(null);

export function ReadingDockProvider({ children }: { children: ReactNode }) {
  const [slots, setSlots] = useState<ReadingDock | null>(null);
  const [actionSlot, setActionSlot] = useState<HTMLDivElement | null>(null);
  const [infoSlot, setInfoSlot] = useState<HTMLDivElement | null>(null);
  const [notesSlot, setNotesSlot] = useState<HTMLDivElement | null>(null);
  const [notesCount, setNotesCount] = useState(0);
  const [openSource, setOpenSource] = useState<((sourceId: string) => void) | null>(null);
  const value = useMemo(
    () => ({
      slots,
      setSlots,
      actionSlot,
      setActionSlot,
      infoSlot,
      setInfoSlot,
      notesSlot,
      setNotesSlot,
      notesCount,
      setNotesCount,
      openSource,
      setOpenSource,
    }),
    [slots, actionSlot, infoSlot, notesSlot, notesCount, openSource],
  );
  return <Dock.Provider value={value}>{children}</Dock.Provider>;
}

export function useReadingDock() {
  return useContext(Dock);
}
