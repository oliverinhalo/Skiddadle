import QR from 'qrcode';
import {
  type ReactNode, type RefObject, useEffect, useId, useLayoutEffect, useMemo, useRef, useState,
  useSyncExternalStore,
} from 'react';
import { play } from '../fx';
import type { MapEngine } from '../map/engine';
import { Icon, type IconName } from './icons';

// ---- toasts ---------------------------------------------------------------------

export interface Toast {
  id: number;
  text: string;
  tone: 'plain' | 'hunter' | 'runner' | 'warn';
}
let toasts: Toast[] = [];
let toastId = 0;
const toastSubs = new Set<() => void>();
const setToasts = (next: Toast[]) => {
  toasts = next;
  toastSubs.forEach((fn) => fn());
};

export function toast(text: string, tone: Toast['tone'] = 'plain') {
  const id = ++toastId;
  setToasts([...toasts.filter((t) => t.text !== text).slice(-1), { id, text, tone }]);
  setTimeout(() => setToasts(toasts.filter((t) => t.id !== id)), 4200);
}

export function Toasts() {
  const list = useSyncExternalStore((fn) => {
    toastSubs.add(fn);
    return () => void toastSubs.delete(fn);
  }, () => toasts);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {list.map((t) => <div key={t.id} className={`toast tone-${t.tone}`}>{t.text}</div>)}
    </div>
  );
}

/** A clock whose digits roll as they change. */
export function Digits({ children }: { children: string }) {
  return <span className="digits">{[...children].map((c, i) => <i key={`${children.length - i}${c}`}>{c}</i>)}</span>;
}

// ---- controls --------------------------------------------------------------------

export function Stepper({ label, value, shown, steps, onChange, disabled }: {
  label: string;
  value: number;
  shown: string;
  /** Sensible stops, so one tap is always a meaningful change. */
  steps: readonly number[];
  onChange: (v: number) => void;
  disabled?: boolean;
}) {
  const down = steps.findLast((s) => s < value);
  const up = steps.find((s) => s > value);
  const id = useId();
  const go = (v: number | undefined) => {
    if (v === undefined) return;
    play('tap');
    onChange(v);
  };
  return (
    <div className="row" role="group" aria-labelledby={id}>
      <span className="row-label" id={id}>{label}</span>
      <span className="stepper">
        <button type="button" aria-label={`Less: ${label}`} disabled={disabled || down === undefined} onClick={() => go(down)}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10" /></svg>
        </button>
        <output>{shown}</output>
        <button type="button" aria-label={`More: ${label}`} disabled={disabled || up === undefined} onClick={() => go(up)}>
          <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M3 8h10M8 3v10" /></svg>
        </button>
      </span>
    </div>
  );
}

export function Toggle({ label, hint, value, onChange }: {
  label: string; hint?: string; value: boolean; onChange: (v: boolean) => void;
}) {
  return (
    <label className="row">
      <span className="row-label">{label}{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" className="switch" checked={value}
        onChange={(e) => { play('tap'); onChange(e.target.checked); }} />
    </label>
  );
}

export function Segmented<T extends string>({ label, value, options, onChange }: {
  label: string; value: T; options: { value: T; label: string }[]; onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value}
          onClick={() => { play('tap'); onChange(o.value); }}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function IconButton({ icon, label, onClick, className = '', turn }: {
  icon: IconName; label: string; onClick: () => void; className?: string; turn?: number;
}) {
  return (
    <button type="button" className={`icon-button ${className}`} aria-label={label} title={label} onClick={onClick}>
      <Icon name={icon} turn={turn} />
    </button>
  );
}

export function HoldButton({ children, onHeld, className = '' }: {
  children: ReactNode; onHeld: () => void; className?: string;
}) {
  const [holding, setHolding] = useState(false);
  const timer = useRef(0);
  const stop = () => {
    clearTimeout(timer.current);
    setHolding(false);
  };
  const start = () => {
    if (holding) return;
    setHolding(true);
    play('tap');
    timer.current = window.setTimeout(() => {
      stop();
      onHeld();
    }, 1000);
  };
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button type="button" className={`button hold ${holding ? 'holding' : ''} ${className}`}
      onPointerDown={start} onPointerUp={stop} onPointerLeave={stop} onPointerCancel={stop}
      onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && !e.repeat && start()} onKeyUp={stop}
      onContextMenu={(e) => e.preventDefault()}>
      <span>{children}</span>
    </button>
  );
}

export function Sheet({ title, onClose, children, className = '' }: {
  title: string; onClose: () => void; children: ReactNode; className?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const id = useId();
  useEffect(() => {
    const d = ref.current!;
    d.showModal();
    return () => d.close();
  }, []);
  return (
    <dialog ref={ref} className={`sheet ${className}`} aria-labelledby={id}
      onCancel={(e) => { e.preventDefault(); onClose(); }}
      onClick={(e) => e.target === ref.current && onClose()}>
      <div className="sheet-body">
        <header>
          <h2 id={id}>{title}</h2>
          <IconButton icon="close" label="Close" onClick={onClose} />
        </header>
        {children}
      </div>
    </dialog>
  );
}

export function QrCode({ text }: { text: string }) {
  const { size, path } = useMemo(() => {
    const { modules } = QR.create(text, { errorCorrectionLevel: 'M' });
    let d = '';
    for (let y = 0; y < modules.size; y++) {
      for (let x = 0; x < modules.size; x++) if (modules.get(y, x)) d += `M${x} ${y}h1v1h-1z`;
    }
    return { size: modules.size, path: d };
  }, [text]);
  return (
    <svg className="qr" viewBox={`-3 -3 ${size + 6} ${size + 6}`} role="img" aria-label="QR code to join this game" shapeRendering="crispEdges">
      <rect x="-3" y="-3" width={size + 6} height={size + 6} fill="#fff" />
      <path d={path} fill="#111" />
    </svg>
  );
}

// ---- layout ------------------------------------------------------------------------

export const wide = matchMedia('(min-width: 900px), (orientation: landscape) and (min-width: 600px)');

/** Tells the map which part of itself is hidden, and calls back when that changes. */
export function useClearance(map: MapEngine, panel: RefObject<HTMLElement | null>, top: number, after: () => void) {
  const latest = useRef(after);
  latest.current = after;
  useLayoutEffect(() => {
    const el = panel.current;
    if (!el) return;
    let first = true;
    const measure = () => {
      const r = el.getBoundingClientRect();
      map.setPadding(
        wide.matches ? { left: r.right, top } : { bottom: Math.max(0, window.innerHeight - r.top), top },
      );
      if (first) latest.current();
      first = false;
    };
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    measure();
    return () => watch.disconnect();
  }, [map, panel, top]);
}
