import React from 'react';
import { isModifiedClick } from '../../services/manageNav';

// A name that opens another record: a plain click opens it in place, a modified click opens the real link in a new tab.
export const RecordLink: React.FC<{ href: string; onOpen: () => void; className?: string; title?: string; children: React.ReactNode }> = ({
  href,
  onOpen,
  className,
  title,
  children,
}) => (
  <a
    href={href}
    className={className}
    title={title}
    onClick={(e) => {
      if (isModifiedClick(e)) return;
      e.preventDefault();
      onOpen();
    }}
  >
    {children}
  </a>
);
