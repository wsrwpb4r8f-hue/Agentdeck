import React, { useMemo, useRef, useState } from 'react';
import type { ViewProps } from '../app-types';
import { KB_LIMITS } from '../../core/knowledge';

interface DocMeta {
  id: string;
  collectionId: string;
  name: string;
  source: string;
  chars: number;
  updatedAt: string;
}

/** v0.4 local knowledge base (RAG): collections, document import, BM25 search with citations. */
export function KnowledgeView(props: ViewProps) {
  const { state, t, act, toast, dispatchRaw } = props;
  const [collectionId, setCollectionId] = useState('');
  const [newName, setNewName] = useState('');
  const [newDesc, setNewDesc] = useState('');
  const [docs, setDocs] = useState<DocMeta[]>([]);
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Array<{ docId: string; docName: string; collectionName: string; score: number; snippet: string }>>([]);
  const [busy, setBusy] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);
  const folderRef = useRef<HTMLInputElement>(null);
  const [rejected, setRejected] = useState<Array<{ name: string; reason: string }>>([]);

  const collections = state.knowledgeCollections || [];
  const activeId = collectionId || collections[0]?.id || '';
  const active = collections.find((c) => c.id === activeId) || null;

  const counts = useMemo(() => {
    const m = new Map<string, number>();
    for (const d of state.knowledgeDocs || []) m.set(d.collectionId, (m.get(d.collectionId) || 0) + 1);
    return m;
  }, [state.knowledgeDocs]);

  const loadDocs = async (cid: string) => {
    if (!cid) {
      setDocs([]);
      return;
    }
    try {
      const res = await dispatchRaw<{ docs: DocMeta[] }>('knowledge.docs', { collectionId: cid });
      setDocs(res.docs || []);
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    }
  };

  React.useEffect(() => {
    void loadDocs(activeId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeId, state.knowledgeDocs.length]);

  const createCollection = async () => {
    if (!newName.trim()) {
      toast(t('kb.needName'), 'warn');
      return;
    }
    const res = await act<{ collection: { id: string } }>('knowledge.collectionSave', { collection: { name: newName.trim(), description: newDesc.trim() } });
    if (res?.collection) {
      setNewName('');
      setNewDesc('');
      setCollectionId(res.collection.id);
      toast(t('common.saved'), 'success');
    }
  };

  const removeCollection = async (id: string, name: string) => {
    if (!window.confirm(t('kb.deleteConfirm', { name }))) return;
    await act('knowledge.collectionDelete', { id });
    if (collectionId === id) setCollectionId('');
    toast(t('common.saved'), 'success');
  };

  const importFiles = async (files: FileList | null, sourceLabel: string) => {
    const list = Array.from(files || []).slice(0, KB_LIMITS.maxFolderFiles);
    if (list.length === 0) return;
    if (!activeId) {
      toast(t('kb.needCollection'), 'warn');
      return;
    }
    setBusy('import');
    setRejected([]);
    const accepted: Array<{ name: string; content: string; source: string }> = [];
    const skipped: Array<{ name: string; reason: string }> = [];
    let totalBytes = 0;
    for (const file of list) {
      const ext = (/\.([a-z0-9]+)$/i.exec(file.name)?.[1] || '').toLowerCase();
      if (!KB_LIMITS.allowedExtensions.includes(ext)) {
        skipped.push({ name: file.name, reason: t('kb.skipExt', { ext: ext || '?' }) });
        continue;
      }
      if (file.size > KB_LIMITS.maxSingleFileBytes) {
        skipped.push({ name: file.name, reason: t('kb.skipSize', { kb: Math.round(KB_LIMITS.maxSingleFileBytes / 1024) }) });
        continue;
      }
      totalBytes += file.size;
      if (totalBytes > KB_LIMITS.maxFolderTotalBytes) {
        skipped.push({ name: file.name, reason: t('kb.skipTotal', { mb: Math.round(KB_LIMITS.maxFolderTotalBytes / 1024 / 1024) }) });
        break;
      }
      const text = await file.text().catch(() => '');
      if (text.includes('\u0000')) {
        skipped.push({ name: file.name, reason: t('kb.skipBinary') });
        continue;
      }
      accepted.push({ name: file.name, content: text, source: sourceLabel });
    }
    try {
      if (accepted.length > 0) {
        const res = await act<{ accepted: number; rejected: Array<{ name: string; reason: string }> }>('knowledge.addDocs', {
          collectionId: activeId,
          docs: accepted,
        });
        if (res) {
          toast(t('kb.imported', { ok: res.accepted, skip: (res.rejected || []).length + skipped.length }), res.accepted > 0 ? 'success' : 'warn');
          setRejected([...skipped, ...(res.rejected || [])]);
        }
      } else {
        setRejected(skipped);
        toast(t('kb.nothingImported'), 'warn');
      }
      await loadDocs(activeId);
    } finally {
      setBusy('');
    }
  };

  const search = async () => {
    if (!query.trim()) return;
    setBusy('search');
    try {
      const res = await dispatchRaw<{ hits: Array<{ docId: string; docName: string; collectionName: string; score: number; snippet: string }> }>('knowledge.search', {
        query: query.trim(),
        ...(activeId ? {} : {}),
        limit: 10,
      });
      setHits(res.hits || []);
    } catch (err) {
      toast((err as Error)?.message || String(err), 'error');
    } finally {
      setBusy('');
    }
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">📚 {t('kb.title')}</h1>
          <div className="page-sub">{t('kb.sub')}</div>
        </div>
        <div className="page-actions">
          <span className={`badge ${state.settings.knowledge.enabled ? 'ok' : 'muted'}`}>
            {state.settings.knowledge.enabled ? t('kb.enabled') : t('kb.disabled')}
          </span>
        </div>
      </div>

      <div className="banner info">ℹ️ {t('kb.localOnly', { docs: (state.knowledgeDocs || []).length, topK: state.settings.knowledge.topK })}</div>

      <div className="grid-2">
        <div className="card card-pad">
          <div className="card-title mb8">🗂️ {t('kb.collections')}</div>
          <div className="row wrap mb8" style={{ gap: 6 }}>
            {collections.length === 0 && <div className="hint">{t('kb.noCollections')}</div>}
            {collections.map((c) => (
              <button
                key={c.id}
                className={`chip-btn ${activeId === c.id ? 'on' : ''}`}
                onClick={() => setCollectionId(c.id)}
                onContextMenu={(e) => {
                  e.preventDefault();
                  void removeCollection(c.id, c.name);
                }}
              >
                {c.name} ({counts.get(c.id) || 0})
              </button>
            ))}
          </div>
          {active && (
            <div className="row between wrap mb8">
              <div className="small muted">{active.description || t('kb.noDesc')}</div>
              <button className="btn small ghost danger" onClick={() => void removeCollection(active.id, active.name)}>
                🗑 {t('kb.deleteCollection')}
              </button>
            </div>
          )}
          <div className="grid-2">
            <div className="field">
              <span className="label">{t('kb.newName')}</span>
              <input className="input" value={newName} onChange={(e) => setNewName(e.target.value)} placeholder={t('kb.newNamePlaceholder')} />
            </div>
            <div className="field">
              <span className="label">{t('kb.newDesc')}</span>
              <input className="input" value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder={t('common.optional')} />
            </div>
          </div>
          <button className="btn small primary mt8" onClick={() => void createCollection()}>
            ＋ {t('kb.createCollection')}
          </button>
        </div>

        <div className="card card-pad">
          <div className="card-title mb8">📥 {t('kb.import')}</div>
          <div className="hint mb8">{t('kb.importHint', { mb: Math.round(KB_LIMITS.maxFolderTotalBytes / 1024 / 1024), files: KB_LIMITS.maxFolderFiles })}</div>
          <div className="row wrap" style={{ gap: 8 }}>
            <button className="btn small" disabled={!activeId || busy === 'import'} onClick={() => fileRef.current?.click()}>
              📄 {t('kb.pickFiles')}
            </button>
            <button className="btn small" disabled={!activeId || busy === 'import'} onClick={() => folderRef.current?.click()}>
              📁 {t('kb.pickFolder')}
            </button>
            {busy === 'import' && <span className="small muted">{t('kb.importing')}</span>}
          </div>
          <input
            ref={fileRef}
            type="file"
            multiple
            accept=".md,.markdown,.txt,.json,.csv,.tsv,.log,.yml,.yaml,.xml"
            style={{ display: 'none' }}
            onChange={(e) => {
              void importFiles(e.target.files, t('kb.sourceFiles'));
              e.target.value = '';
            }}
          />
          <input
            ref={folderRef}
            type="file"
            multiple
            // webkitdirectory is supported by Chromium (Electron renderer) and Chrome/Edge browsers.
            {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
            style={{ display: 'none' }}
            onChange={(e) => {
              void importFiles(e.target.files, t('kb.sourceFolder'));
              e.target.value = '';
            }}
          />
          {rejected.length > 0 && (
            <div className="mt8 small" style={{ color: 'var(--warn)' }}>
              {rejected.slice(0, 6).map((r) => (
                <div key={r.name}>⚠️ {r.name}：{r.reason}</div>
              ))}
              {rejected.length > 6 && <div>… {t('kb.moreSkipped', { n: rejected.length - 6 })}</div>}
            </div>
          )}
          <div className="label mt12">{t('kb.docsOf', { name: active?.name || '—' })}</div>
          {docs.length === 0 ? (
            <div className="hint">{t('kb.noDocs')}</div>
          ) : (
            <div className="table-wrap" style={{ maxHeight: 260, overflow: 'auto' }}>
              <table className="table">
                <thead>
                  <tr>
                    <th>{t('kb.docName')}</th>
                    <th>{t('kb.docChars')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td className="small" title={d.source}>
                        {d.name}
                      </td>
                      <td className="small">{d.chars}</td>
                      <td>
                        <button
                          className="btn small ghost danger"
                          onClick={() => {
                            void act('knowledge.deleteDoc', { id: d.id }).then(() => loadDocs(activeId));
                          }}
                        >
                          ✕
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>

      <div className="card card-pad mt12">
        <div className="card-title mb8">🔎 {t('kb.search')}</div>
        <div className="row wrap">
          <input className="input grow" value={query} onChange={(e) => setQuery(e.target.value)} placeholder={t('kb.searchPlaceholder')} onKeyDown={(e) => e.key === 'Enter' && void search()} />
          <button className="btn primary" disabled={busy === 'search' || !query.trim()} onClick={() => void search()}>
            {t('common.search')}
          </button>
        </div>
        {hits.length === 0 ? (
          <div className="hint mt8">{t('kb.searchEmpty')}</div>
        ) : (
          <div className="mt12">
            {hits.map((h, i) => (
              <div key={`${h.docId}-${i}`} className="card card-pad mb8" style={{ background: 'var(--panel-2)' }}>
                <div className="row between wrap">
                  <b>
                    [{i + 1}] 《{h.docName}》
                  </b>
                  <span className="badge muted">
                    {h.collectionName} · {t('kb.score')} {h.score}
                  </span>
                </div>
                <div className="small muted mt8" style={{ whiteSpace: 'pre-wrap' }}>
                  {h.snippet}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
