import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { Note } from '../../core/types';
import type { ViewProps } from '../app-types';
import { renderMarkdown } from '../lib/markdown';
import { downloadText, formatTime } from '../lib/format';

export function NotesView(props: ViewProps & { pendingNoteId?: string | null; onPendingNoteConsumed?: () => void }) {
  const { state, t, lang, act, toast } = props;
  const notes = state.notes;
  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(notes[0]?.id || null);

  useEffect(() => {
    if (props.pendingNoteId && notes.some((n) => n.id === props.pendingNoteId)) {
      setSelectedId(props.pendingNoteId);
      props.onPendingNoteConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pendingNoteId]);
  const [preview, setPreview] = useState(false);
  const [draftTitle, setDraftTitle] = useState('');
  const [draftContent, setDraftContent] = useState('');
  const [draftSource, setDraftSource] = useState('');
  const [dirty, setDirty] = useState(false);
  const [savedAt, setSavedAt] = useState<string>('');
  const timerRef = useRef<number | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return notes;
    return notes.filter((n) => (n.title + '\n' + n.content).toLowerCase().includes(q));
  }, [notes, search]);

  const selected = notes.find((n) => n.id === selectedId) || null;

  // load note into draft when selection changes
  useEffect(() => {
    const n = notes.find((x) => x.id === selectedId);
    setDraftTitle(n?.title || '');
    setDraftContent(n?.content || '');
    setDraftSource(n?.source || '');
    setDirty(false);
    setSavedAt(n?.updatedAt || '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  // if the selected note disappears (deleted), clear selection
  useEffect(() => {
    if (selectedId && !notes.some((n) => n.id === selectedId)) {
      setSelectedId(notes[0]?.id || null);
    }
  }, [notes, selectedId]);

  // autosave with debounce
  useEffect(() => {
    if (!dirty || !selectedId) return;
    if (timerRef.current) window.clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      void (async () => {
        const res = await act<{ ok: boolean; note: Note }>('note.save', {
          note: { id: selectedId, title: draftTitle.trim() || t('notes.newTitle'), content: draftContent, source: draftSource },
        });
        if (res?.ok) {
          setDirty(false);
          setSavedAt(new Date().toISOString());
        }
      })();
    }, 700);
    return () => {
      if (timerRef.current) window.clearTimeout(timerRef.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [draftTitle, draftContent, draftSource, dirty, selectedId]);

  const createNote = async () => {
    const res = await act<{ ok: boolean; note: Note }>('note.save', { note: { title: t('notes.newTitle'), content: '' } });
    if (res?.ok) {
      setSelectedId(res.note.id);
      setPreview(false);
    }
  };

  const removeNote = async (n: Note) => {
    if (!window.confirm(t('notes.deleteConfirm', { name: n.title }))) return;
    await act('note.delete', { id: n.id });
    if (selectedId === n.id) setSelectedId(null);
  };

  const exportCurrent = () => {
    if (!selected) return;
    const md = `# ${draftTitle || t('common.untitled')}\n\n${draftContent}\n`;
    const file = `${(draftTitle || 'note').replace(/[\\/:*?"<>|]+/g, '_').slice(0, 40)}.md`;
    downloadText(file, md, 'text/markdown;charset=utf-8');
    toast(t('notes.exported', { file }), 'success');
  };

  const exportAll = () => {
    if (notes.length === 0) return;
    const md = notes.map((n) => `# ${n.title}\n\n${n.source ? `> ${t('notes.source', { src: n.source })}\n\n` : ''}${n.content}`).join('\n\n---\n\n');
    const file = `agentdeck-notes-${new Date().toISOString().slice(0, 10)}.md`;
    downloadText(file, md, 'text/markdown;charset=utf-8');
    toast(t('notes.exported', { file }), 'success');
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">📒 {t('notes.title')}</h1>
          <div className="page-sub">{t('notes.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn" disabled={notes.length === 0} onClick={exportAll}>
            ⬇ {t('notes.exportAll')}
          </button>
          <button className="btn primary" onClick={() => void createNote()}>
            ＋ {t('notes.new')}
          </button>
        </div>
      </div>

      <div className="notes-layout">
        <div>
          <input className="input mb8" value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('notes.search')} />
          <div className="notes-list">
            {filtered.length === 0 && <div className="hint" style={{ padding: 10 }}>{t('notes.empty')}</div>}
            {filtered.map((n) => (
              <button key={n.id} className={`note-item ${n.id === selectedId ? 'active' : ''}`} onClick={() => setSelectedId(n.id)}>
                <div className="ntitle">{n.title || t('common.untitled')}</div>
                <div className="nmeta">
                  {formatTime(n.updatedAt)}
                  {n.source ? ` · ${n.source}` : ''}
                </div>
                <div className="nmeta">{n.content.replace(/\s+/g, ' ').slice(0, 60) || '—'}</div>
              </button>
            ))}
          </div>
        </div>

        <div className="card card-pad" style={{ minHeight: 420 }}>
          {selected ? (
            <>
              <div className="row wrap mb8">
                <input className="input grow" style={{ fontSize: 16, fontWeight: 700, background: 'transparent', border: 'none', padding: '4px 2px' }} value={draftTitle} onChange={(e) => { setDraftTitle(e.target.value); setDirty(true); }} placeholder={t('notes.titlePlaceholder')} />
                <div className="tabs">
                  <button className={`tab ${!preview ? 'active' : ''}`} onClick={() => setPreview(false)}>
                    ✏️ {t('notes.edit')}
                  </button>
                  <button className={`tab ${preview ? 'active' : ''}`} onClick={() => setPreview(true)}>
                    👁 {t('notes.preview')}
                  </button>
                </div>
              </div>
              <div className="row wrap small muted mb8" style={{ gap: 10 }}>
                {draftSource && <span>{t('notes.source', { src: draftSource })}</span>}
                <span>{t('notes.updatedAt', { time: formatTime(savedAt || selected.updatedAt) })}</span>
                <span>{dirty ? '…' : '✓ ' + t('notes.saved')}</span>
                <span style={{ flex: 1 }} />
                <button className="btn small" onClick={exportCurrent}>
                  ⬇ {t('notes.exportMd')}
                </button>
                <button className="btn small danger" onClick={() => void removeNote(selected)}>
                  🗑 {t('common.delete')}
                </button>
              </div>
              {preview ? (
                <div className="markdown" style={{ minHeight: 320 }} dangerouslySetInnerHTML={{ __html: renderMarkdown(draftContent || '_' + t('common.noData') + '_') }} />
              ) : (
                <textarea
                  className="input"
                  style={{ minHeight: 320, fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace', fontSize: 13 }}
                  value={draftContent}
                  onChange={(e) => {
                    setDraftContent(e.target.value);
                    setDirty(true);
                  }}
                  placeholder={t('notes.contentPlaceholder')}
                />
              )}
            </>
          ) : (
            <div className="empty" style={{ border: 'none', background: 'transparent' }}>
              <div className="empty-emoji">📒</div>
              <h3>{t('notes.empty')}</h3>
              <p>{t('notes.emptyEditor')}</p>
              <button className="btn primary" onClick={() => void createNote()}>
                ＋ {t('notes.new')}
              </button>
            </div>
          )}
        </div>
      </div>
      <div className="hint mt8">{lang === 'en' ? 'Notes are stored locally in your AgentDeck data file — never uploaded.' : '笔记仅保存在本机 AgentDeck 数据文件中，不会上传到任何服务器。'}</div>
    </div>
  );
}
