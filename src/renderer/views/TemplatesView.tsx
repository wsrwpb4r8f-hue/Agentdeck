import React, { useMemo, useState } from 'react';
import type { PromptTemplate } from '../../core/types';
import type { ViewProps } from '../app-types';
import { Modal, Toggle } from '../components/ui';

interface TemplatesProps extends ViewProps {
  onApply: (tpl: PromptTemplate) => void;
}

export function TemplatesView(props: TemplatesProps) {
  const { state, t, lang, bridge, act, toast } = props;
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<PromptTemplate | 'new' | null>(null);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return state.templates;
    return state.templates.filter((x) => [x.name, x.nameEn || '', x.description, x.descriptionEn || '', x.category, x.content].join(' ').toLowerCase().includes(q));
  }, [state.templates, search]);

  const remove = async (tpl: PromptTemplate) => {
    if (!window.confirm(t('templates.deleteConfirm', { name: tpl.name }))) return;
    await act('template.delete', { id: tpl.id });
  };

  const copy = async (tpl: PromptTemplate) => {
    try {
      await bridge.clipboardWrite(tpl.content);
      toast(t('app.toast.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  const resetBuiltins = async () => {
    const res = await act('template.reset', {});
    if (res) toast(t('templates.resetDone'), 'success');
  };

  return (
    <div>
      <div className="page-head">
        <div>
          <h1 className="page-title">📝 {t('templates.title')}</h1>
          <div className="page-sub">{t('templates.sub')}</div>
        </div>
        <div className="page-actions">
          <button className="btn" onClick={() => void resetBuiltins()}>
            ♻️ {t('templates.resetBuiltins')}
          </button>
          <button className="btn primary" onClick={() => setEditing('new')}>
            ＋ {t('templates.add')}
          </button>
        </div>
      </div>

      <div className="toolbar">
        <input className="input grow" style={{ minWidth: 260, maxWidth: 420 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('templates.search')} />
        <span className="muted small">{filtered.length} / {state.templates.length}</span>
      </div>

      {filtered.length === 0 ? (
        <div className="empty">
          <div className="empty-emoji">📝</div>
          <h3>{t('templates.empty')}</h3>
        </div>
      ) : (
        <div className="tpl-grid">
          {filtered.map((tpl) => {
            const name = lang === 'en' && tpl.nameEn ? tpl.nameEn : tpl.name;
            const desc = lang === 'en' && tpl.descriptionEn ? tpl.descriptionEn : tpl.description;
            return (
              <div key={tpl.id} className="tpl-card">
                <div className="row wrap" style={{ gap: 6 }}>
                  <span style={{ fontWeight: 720, fontSize: 14 }}>{name}</span>
                  <span className={`badge ${tpl.builtin ? 'accent' : 'muted'}`}>{tpl.builtin ? t('templates.builtin') : t('templates.custom')}</span>
                  <span className="chip">{tpl.category}</span>
                </div>
                <div className="small muted">{desc || '—'}</div>
                <div className="tpl-preview">{tpl.content}</div>
                <div className="row wrap" style={{ gap: 6, marginTop: 'auto' }}>
                  <button className="btn small primary" onClick={() => props.onApply(tpl)}>
                    🚀 {t('templates.apply')}
                  </button>
                  <button className="btn small" onClick={() => void copy(tpl)}>
                    📋 {t('common.copy')}
                  </button>
                  <button className="btn small" onClick={() => setEditing(tpl)}>
                    ⚙️ {t('common.edit')}
                  </button>
                  <button className="btn small ghost danger" onClick={() => void remove(tpl)}>
                    🗑
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {editing && (
        <TemplateModal
          template={editing === 'new' ? null : editing}
          t={t}
          act={act}
          toast={toast}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  );
}

function TemplateModal(props: {
  template: PromptTemplate | null;
  t: ViewProps['t'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  onClose: () => void;
}) {
  const { template, t, act, toast } = props;
  const [name, setName] = useState(template?.name || '');
  const [nameEn, setNameEn] = useState(template?.nameEn || '');
  const [description, setDescription] = useState(template?.description || '');
  const [category, setCategory] = useState(template?.category || '自定义');
  const [content, setContent] = useState(template?.content || '');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    setSaving(true);
    try {
      const res = await act<{ ok: boolean; template: PromptTemplate }>('template.save', {
        template: {
          ...(template ? { id: template.id } : {}),
          name: name.trim() || t('common.untitled'),
          nameEn: nameEn.trim() || undefined,
          description: description.trim(),
          category: category.trim() || '自定义',
          content,
        },
      });
      if (res?.ok) {
        toast(t('templates.modal.saved', { name: res.template.name }), 'success');
        props.onClose();
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      title={template ? t('templates.modal.edit', { name: template.name }) : t('templates.modal.new')}
      onClose={props.onClose}
      width={620}
      footer={
        <>
          <button className="btn" onClick={props.onClose}>
            {t('common.cancel')}
          </button>
          <button className="btn primary" disabled={saving || !content.trim()} onClick={() => void save()}>
            {saving ? t('app.loading') : t('common.save')}
          </button>
        </>
      }
    >
      <div className="grid-2">
        <div className="field">
          <span className="label">{t('templates.modal.name')}</span>
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </div>
        <div className="field">
          <span className="label">English name (optional)</span>
          <input className="input" value={nameEn} onChange={(e) => setNameEn(e.target.value)} />
        </div>
      </div>
      <div className="grid-2">
        <div className="field">
          <span className="label">{t('templates.modal.description')}</span>
          <input className="input" value={description} onChange={(e) => setDescription(e.target.value)} />
        </div>
        <div className="field">
          <span className="label">{t('templates.modal.category')}</span>
          <input className="input" value={category} onChange={(e) => setCategory(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <span className="label">{t('templates.modal.content')}</span>
        <textarea className="input" rows={7} value={content} onChange={(e) => setContent(e.target.value)} />
        <span className="hint">{t('templates.modal.contentHint')}</span>
      </div>
    </Modal>
  );
}

export { Toggle };
