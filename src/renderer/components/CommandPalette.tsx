import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AppData } from '../../core/types';
import type { Translator } from '../i18n';
import { buildPaletteItems, executePaletteAction, searchPaletteItems, type PaletteHandlers, type PaletteItem } from '../lib/command-palette';

/** Sleek command palette modal (v0.2) — opened with Ctrl/Cmd+K or the global shortcut. */
export function CommandPalette(props: {
  open: boolean;
  state: AppData;
  lang: 'zh' | 'en';
  t: Translator;
  handlers: PaletteHandlers;
  onClose: () => void;
}) {
  const { open, state, lang, t, handlers, onClose } = props;
  const [query, setQuery] = useState('');
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const items = useMemo(() => buildPaletteItems(state, lang, t), [state, lang, t]);
  const results = useMemo(() => searchPaletteItems(items, query, 40), [items, query]);

  useEffect(() => {
    if (open) {
      setQuery('');
      setActive(0);
      window.setTimeout(() => inputRef.current?.focus(), 10);
    }
  }, [open]);

  useEffect(() => {
    setActive(0);
  }, [query]);

  if (!open) return null;

  const run = (item: PaletteItem | undefined) => {
    if (!item) return;
    executePaletteAction(item.action, handlers);
    onClose();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActive((a) => (results.length ? (a + 1) % results.length : 0));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActive((a) => (results.length ? (a - 1 + results.length) % results.length : 0));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      run(results[active]);
    }
  };

  return (
    <div
      className="modal-backdrop palette-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="palette" role="dialog" aria-label={t('palette.title')}>
        <div className="palette-head">
          <span className="palette-icon">⌘</span>
          <input
            ref={inputRef}
            className="palette-input"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={onKeyDown}
            placeholder={t('palette.placeholder')}
            autoFocus
          />
          <kbd className="palette-kbd">Esc</kbd>
        </div>
        <div className="palette-list" ref={listRef}>
          {results.length === 0 && <div className="palette-empty">{t('palette.empty')}</div>}
          {results.map((item, idx) => (
            <button
              key={item.id}
              className={`palette-item ${idx === active ? 'active' : ''}`}
              onMouseEnter={() => setActive(idx)}
              onClick={() => run(item)}
            >
              <span className="palette-item-ico">{item.icon}</span>
              <span className="palette-item-main">
                <span className="palette-item-label">{item.label}</span>
                {item.sublabel && <span className="palette-item-sub">{item.sublabel}</span>}
              </span>
              <span className="palette-item-cat">{t(`palette.cat.${item.category}`)}</span>
            </button>
          ))}
        </div>
        <div className="palette-foot">
          <span>↑↓ {t('palette.hint.nav')}</span>
          <span>↵ {t('palette.hint.run')}</span>
          <span>Esc {t('palette.hint.close')}</span>
          <span className="palette-foot-r">{t('palette.shortcutHint')}</span>
        </div>
      </div>
    </div>
  );
}
