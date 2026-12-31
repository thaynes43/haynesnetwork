'use client';

// ADR-130 / DESIGN-055 D-16 — a row's "More" menu: the media actions that are neither Fix nor Force Search, each named by its
// MEDIA_ACTIONS row, so a label is written in one place only (ADR-071). The list is an overlay: opening it moves nothing on
// the page (ADR-015 / hard rule 9). Structure only; `.action-menu*` in app.css has the token colours (hard rule 2).
import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { MEDIA_ACTIONS, type MediaActionType } from './action-registry';

export interface MediaActionMenuItem {
  action: MediaActionType;
  onFire: () => void;
}

export interface MediaActionMenuProps {
  items: readonly MediaActionMenuItem[];
  /** What the actions are about, for a screen reader: "More for S01E03 · Title". */
  about: string;
  testId?: string;
}

export function MediaActionMenu({ items, about, testId }: MediaActionMenuProps) {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLSpanElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLSpanElement>(null);

  useEffect(() => {
    if (!open) return;
    listRef.current?.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
    // The menu of a row at the bottom of the screen is brought into view.
    listRef.current?.scrollIntoView?.({ block: 'nearest' });
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  if (items.length === 0) return null;

  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (!open) return;
    if (e.key === 'Escape') {
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
      return;
    }
    if (e.key === 'Tab') {
      setOpen(false);
      return;
    }
    const step = e.key === 'ArrowDown' ? 1 : e.key === 'ArrowUp' ? -1 : 0;
    if (step === 0) return;
    e.preventDefault();
    const buttons = [...(listRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [])];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(at + step + buttons.length) % buttons.length]?.focus();
  };

  return (
    <span className="action-menu" ref={rootRef} onKeyDown={onKeyDown}>
      <button
        type="button"
        ref={triggerRef}
        className="btn sm action-menu__trigger"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`More for ${about}`}
        data-testid={testId}
        onClick={() => setOpen((v) => !v)}
      >
        More
        <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="m6 9 6 6 6-6" />
        </svg>
      </button>
      {open ? (
        <span className="action-menu__list" role="menu" aria-label={`More for ${about}`} ref={listRef}>
          {items.map(({ action, onFire }) => (
            <button
              key={action}
              type="button"
              role="menuitem"
              className="action-menu__item"
              data-action-type={action}
              onClick={() => {
                setOpen(false);
                triggerRef.current?.focus();
                onFire();
              }}
            >
              {MEDIA_ACTIONS[action].label}
            </button>
          ))}
        </span>
      ) : null}
    </span>
  );
}
