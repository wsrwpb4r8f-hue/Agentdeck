import React, { useEffect } from 'react';
import type { ToastKind } from '../app-types';

export function Modal(props: {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') props.onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [props]);
  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) props.onClose();
      }}
    >
      <div className="modal" style={{ maxWidth: props.width || 640 }}>
        <div className="modal-head">
          <span>{props.title}</span>
          <button className="btn ghost small icon" onClick={props.onClose} aria-label="close">
            ✕
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer && <div className="modal-foot">{props.footer}</div>}
      </div>
    </div>
  );
}

export interface ToastItem {
  id: number;
  text: string;
  kind: ToastKind;
}

export function Toasts(props: { items: ToastItem[]; onClose: (id: number) => void }) {
  return (
    <div className="toasts">
      {props.items.map((it) => (
        <div key={it.id} className={`toast ${it.kind}`}>
          <span style={{ flex: 1 }}>{it.text}</span>
          <button className="toast-close" onClick={() => props.onClose(it.id)} aria-label="dismiss">
            ✕
          </button>
        </div>
      ))}
    </div>
  );
}

export function Spinner() {
  return <span className="spinner" />;
}

export function EmptyState(props: { emoji?: string; title: string; desc?: React.ReactNode; children?: React.ReactNode }) {
  return (
    <div className="empty">
      {props.emoji && <div className="empty-emoji">{props.emoji}</div>}
      <h3>{props.title}</h3>
      {props.desc && <p>{props.desc}</p>}
      {props.children}
    </div>
  );
}

export function QuotaBar(props: { percent: number | null; state: string }) {
  const cls = props.percent === null ? 'muted' : props.state === 'empty' ? 'danger' : props.state === 'low' ? 'warn' : props.state === 'due' ? 'accent' : 'ok';
  const width = props.percent === null ? 0 : Math.max(0, Math.min(100, props.percent));
  return (
    <div className="bar">
      <div className={`bar-fill ${cls}`} style={{ width: `${width}%` }} />
    </div>
  );
}

export function Toggle(props: { checked: boolean; onChange: (v: boolean) => void; label?: React.ReactNode; disabled?: boolean }) {
  return (
    <label className="checkbox">
      <input type="checkbox" checked={props.checked} disabled={props.disabled} onChange={(e) => props.onChange(e.target.checked)} />
      {props.label && <span>{props.label}</span>}
    </label>
  );
}
