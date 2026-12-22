import { useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { Icon } from './Icons';

export interface ContextMenuAction {
  id: string;
  label: string;
  icon: string;
  tone?: 'normal' | 'warn';
  disabled?: boolean;
  onSelect: () => void;
}

export interface ContextMenuState {
  x: number;
  y: number;
  title?: string;
  actions: ContextMenuAction[];
}

export function ItemContextMenu({
  menu,
  onClose,
}: {
  menu: ContextMenuState | null;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!menu) return;
    const onPointerDown = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onDismiss = () => onClose();
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', onDismiss);
    window.addEventListener('resize', onDismiss);
    window.addEventListener('scroll', onDismiss, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', onDismiss);
      window.removeEventListener('resize', onDismiss);
      window.removeEventListener('scroll', onDismiss, true);
    };
  }, [menu, onClose]);

  if (!menu || typeof document === 'undefined') return null;

  const menuW = 224;
  const estH = 38 + menu.actions.length * 36;
  const left = Math.max(8, Math.min(menu.x, window.innerWidth - menuW - 8));
  const top = Math.max(8, Math.min(menu.y, window.innerHeight - estH - 8));

  return createPortal(
    <div
      ref={ref}
      className="ctx-menu popover-surface"
      role="menu"
      style={{ left, top, width: menuW }}
      onContextMenu={(e) => e.preventDefault()}
    >
      {menu.title ? (
        <div className="ctx-menu-head" title={menu.title}>
          {menu.title}
        </div>
      ) : null}
      {menu.actions.map((act) => (
        <button
          key={act.id}
          type="button"
          role="menuitem"
          className={`ctx-menu-item ${act.tone === 'warn' ? 'tone-warn' : ''}`}
          disabled={act.disabled}
          onClick={() => {
            onClose();
            act.onSelect();
          }}
        >
          <Icon name={act.icon} />
          <span>{act.label}</span>
        </button>
      ))}
    </div>,
    document.body,
  );
}
