import { useEffect, useState, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { IconButton } from '../ui/IconButton';
import { Sheet } from '../ui/Sheet';

// The record panel that opens beside a Manage list. On a wide screen it is a sticky side column.
// On a phone it is a Sheet.

const WIDE = '(min-width: 1024px)';

// Tracks whether the screen is 1024 px or wider. False when there is no window (server render).
function useWide(): boolean {
  const [wide, setWide] = useState(() => typeof window !== 'undefined' && window.matchMedia?.(WIDE).matches === true);
  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const query = window.matchMedia(WIDE);
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  return wide;
}

interface Props {
  open: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}

export function ManagePanel({ open, title, onClose, children }: Props) {
  const wide = useWide();
  if (!open) return null;
  if (!wide) {
    return (
      <Sheet open={open} title={title} onClose={onClose}>
        {children}
      </Sheet>
    );
  }
  return (
    <aside aria-label={title} className="sticky top-4 max-h-[calc(100vh-2rem)] overflow-y-auto border border-line-strong bg-surface-1 p-3">
      <div className="flex justify-end">
        <IconButton icon={X} label="Close" onClick={onClose} />
      </div>
      {children}
    </aside>
  );
}
