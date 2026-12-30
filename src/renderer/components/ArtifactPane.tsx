import React, { useMemo, useState } from 'react';
import { extractArtifacts, buildHtmlPreviewDoc, artifactMime, type Artifact } from '../../core/artifacts';
import type { ViewProps } from '../app-types';

/**
 * v0.4 Artifact right-hand preview pane.
 * - HTML → rendered inside `<iframe sandbox="" srcdoc=...>` (empty sandbox: no scripts, no same-origin,
 *   no forms, no popups) so model-generated markup can never run code against the app.
 * - Mermaid → source + export (no remote renderer is loaded; nothing executes).
 * - Code / Markdown → plain text with download.
 */
export function ArtifactPane(props: { text: string; title: string; t: ViewProps['t']; toast: ViewProps['toast']; bridge: ViewProps['bridge']; onClose: () => void }) {
  const { text, title, t, toast, bridge, onClose } = props;
  const artifacts = useMemo(() => extractArtifacts(text), [text]);
  const [activeId, setActiveId] = useState<string>(artifacts[0]?.id || '');
  const active: Artifact | undefined = artifacts.find((a) => a.id === activeId) || artifacts[0];

  const download = async (a: Artifact) => {
    try {
      const blob = new Blob([a.content], { type: artifactMime(a.kind) });
      const url = URL.createObjectURL(blob);
      const el = document.createElement('a');
      el.href = url;
      el.download = a.filename;
      document.body.appendChild(el);
      el.click();
      document.body.removeChild(el);
      window.setTimeout(() => URL.revokeObjectURL(url), 1500);
      toast(t('artifact.downloaded', { file: a.filename }), 'success');
    } catch (err) {
      toast((err as Error)?.message || t('common.copyFailed'), 'error');
    }
  };

  const copy = async (a: Artifact) => {
    try {
      await bridge.clipboardWrite(a.content);
      toast(t('app.toast.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  return (
    <div className="artifact-pane">
      <div className="row between wrap artist-head">
        <div className="row" style={{ gap: 6 }}>
          <b>🧩 {t('artifact.title')}</b>
          <span className="small muted" title={title}>
            {title.slice(0, 40)}
          </span>
        </div>
        <button className="btn small ghost" onClick={onClose}>
          ✕
        </button>
      </div>
      {artifacts.length === 0 ? (
        <div className="hint mt8">{t('artifact.empty')}</div>
      ) : (
        <>
          <div className="row wrap mt8" style={{ gap: 6 }}>
            {artifacts.map((a) => (
              <button key={a.id} className={`chip-btn ${active?.id === a.id ? 'on' : ''}`} onClick={() => setActiveId(a.id)} title={a.filename}>
                {a.kind === 'html' ? '🌐' : a.kind === 'mermaid' ? '🧭' : a.kind === 'markdown' ? '📄' : '💻'} {a.title}
              </button>
            ))}
          </div>
          {active && (
            <div className="mt8">
              <div className="row between wrap mb8">
                <span className="small mono muted">{active.filename}</span>
                <span className="row" style={{ gap: 6 }}>
                  <button className="btn small ghost" onClick={() => void copy(active)}>
                    📋 {t('common.copy')}
                  </button>
                  <button className="btn small primary" onClick={() => void download(active)}>
                    ⬇ {t('artifact.download')}
                  </button>
                </span>
              </div>
              {active.kind === 'html' ? (
                <>
                  <iframe
                    className="artifact-frame"
                    title={`artifact-${active.id}`}
                    sandbox=""
                    referrerPolicy="no-referrer"
                    srcDoc={buildHtmlPreviewDoc(active.content)}
                  />
                  <div className="hint mt8">🔒 {t('artifact.htmlSandbox')}</div>
                </>
              ) : active.kind === 'mermaid' ? (
                <>
                  <pre className="artifact-code mono">{active.content}</pre>
                  <div className="hint mt8">🧭 {t('artifact.mermaid')}</div>
                </>
              ) : (
                <pre className="artifact-code mono">{active.content}</pre>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
