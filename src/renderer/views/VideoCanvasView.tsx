import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Storyboard, VideoChannel, VideoScene } from '../../core/types';
import type { ViewProps } from '../app-types';
import { VIDEO_PROVIDER_PRESETS, getVideoPreset } from '../../core/video';
import { createImageAttachment } from '../../core/attachments';

interface Props extends ViewProps {}

const CARD_W = 300;
const CARD_H = 250;

export function VideoCanvasView(props: Props) {
  const { state, t, lang, act, toast } = props;
  const boards = state.storyboards;
  const channels = state.videoChannels;

  const [selectedId, setSelectedId] = useState<string>(boards[0]?.id || '');
  const [board, setBoard] = useState<Storyboard | null>(boards.find((b) => b.id === selectedId) || boards[0] || null);
  const [view, setView] = useState({ scale: 1, tx: 20, ty: 20 });
  const [connectFrom, setConnectFrom] = useState<string | null>(null);
  const [showChannels, setShowChannels] = useState(false);
  const [channelDraft, setChannelDraft] = useState({
    presetId: 'custom-rest',
    name: '',
    baseUrl: '',
    apiKey: '',
    model: '',
    submitPath: '',
    statusPath: '',
    taskIdPath: '',
    videoUrlPath: '',
  });
  const dragRef = useRef<{ sceneId: string; startX: number; startY: number; origX: number; origY: number } | null>(null);
  const panRef = useRef<{ startX: number; startY: number; tx: number; ty: number } | null>(null);

  // keep local board in sync when selected or the server copy changes (and no active drag)
  useEffect(() => {
    const src = boards.find((b) => b.id === selectedId) || boards[0] || null;
    if (!dragRef.current) {
      setBoard(src);
      if (src && src.id !== selectedId) setSelectedId(src.id);
    }
  }, [boards, selectedId]);

  const persist = useCallback(
    async (next: Storyboard) => {
      setBoard(next);
      await act('storyboard.save', { storyboard: next });
    },
    [act],
  );

  const updateScene = (sceneId: string, patch: Partial<VideoScene>, save = false) => {
    if (!board) return;
    const next: Storyboard = {
      ...board,
      scenes: board.scenes.map((s) => (s.id === sceneId ? { ...s, ...patch, updatedAt: new Date().toISOString() } : s)),
    };
    setBoard(next);
    if (save) void persist(next);
  };

  const addScene = () => {
    if (!board) return;
    const id = `scene_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    const idx = board.scenes.length;
    const scene: VideoScene = {
      id,
      title: t('canvas.scene.defaultTitle', { n: idx + 1 }),
      prompt: '',
      x: 40 + (idx % 4) * (CARD_W + 40),
      y: 40 + Math.floor(idx / 4) * (CARD_H + 50),
      referenceImages: [],
      channelId: channels[0]?.id || null,
      status: 'idle',
      videoUrl: null,
      error: null,
      updatedAt: new Date().toISOString(),
    };
    void persist({ ...board, scenes: [...board.scenes, scene] });
  };

  const removeScene = (sceneId: string) => {
    if (!board) return;
    if (!window.confirm(t('canvas.scene.deleteConfirm'))) return;
    void persist({
      ...board,
      scenes: board.scenes.filter((s) => s.id !== sceneId),
      connections: board.connections.filter((c) => c.from !== sceneId && c.to !== sceneId),
    });
  };

  const addBoard = async () => {
    const res = await act<{ ok: boolean; storyboard: Storyboard }>('storyboard.save', { storyboard: { name: t('canvas.board.newName'), scenes: [], connections: [] } });
    if (res?.storyboard) setSelectedId(res.storyboard.id);
  };

  const deleteBoard = async () => {
    if (!board || boards.length <= 1) return;
    if (!window.confirm(t('canvas.board.deleteConfirm', { name: board.name }))) return;
    await act('storyboard.delete', { id: board.id });
    const next = boards.find((b) => b.id !== board.id);
    if (next) setSelectedId(next.id);
  };

  const uploadRef = (sceneId: string) => async (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(e.target.files || []);
    e.target.value = '';
    if (!board) return;
    const scene = board.scenes.find((s) => s.id === sceneId);
    if (!scene) return;
    const refs = [...scene.referenceImages];
    for (const f of files) {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const fr = new FileReader();
        fr.onload = () => resolve(String(fr.result || ''));
        fr.onerror = () => reject(new Error('读取图片失败'));
        fr.readAsDataURL(f);
      }).catch(() => '');
      if (!dataUrl) continue;
      if (refs.length >= 4) {
        toast(t('canvas.refs.max'), 'warn');
        break;
      }
      const res = createImageAttachment(f.name, dataUrl);
      if (!res.ok) {
        toast(res.error || t('canvas.refs.invalid'), 'error');
        continue;
      }
      refs.push(dataUrl);
    }
    if (refs.length !== scene.referenceImages.length) {
      void persist({ ...board, scenes: board.scenes.map((s) => (s.id === sceneId ? { ...s, referenceImages: refs.slice(0, 4), updatedAt: new Date().toISOString() } : s)) });
    }
  };

  const generate = async (scene: VideoScene) => {
    if (!board) return;
    if (!scene.prompt.trim()) {
      toast(t('canvas.needPrompt'), 'warn');
      return;
    }
    const channelId = scene.channelId || channels[0]?.id;
    if (!channelId) {
      toast(t('canvas.needChannel'), 'warn');
      return;
    }
    updateScene(scene.id, { status: 'running', error: null });
    const res = await act<{ ok: boolean; status: string; message: string; videoUrl?: string; error?: string }>('video.generate', {
      channelId,
      prompt: scene.prompt,
      referenceImages: scene.referenceImages,
      storyboardId: board.id,
      sceneId: scene.id,
      pollIntervalMs: 400,
      maxPolls: 6,
    });
    if (!res) return;
    if (res.ok) toast(t('canvas.generated'), 'success');
    else toast(res.message || res.error || t('studio.card.error'), res.status === 'unconfigured' ? 'warn' : 'error');
  };

  const saveChannel = async () => {
    const d = channelDraft;
    const preset = getVideoPreset(d.presetId);
    const res = await act('videoChannel.save', {
      channel: {
        presetId: d.presetId,
        name: d.name.trim() || preset?.name || '视频通道',
        baseUrl: d.baseUrl.trim() || preset?.baseUrl || '',
        apiKey: d.apiKey,
        model: d.model.trim() || preset?.model || '',
        submitPath: d.submitPath.trim() || preset?.submitPath || '/video/generations',
        statusPath: d.statusPath.trim() || preset?.statusPath || '',
        taskIdPath: d.taskIdPath.trim() || preset?.taskIdPath || '',
        videoUrlPath: d.videoUrlPath.trim() || preset?.videoUrlPath || '',
      },
    });
    if (res) {
      toast(t('canvas.channel.saved'), 'success');
      setChannelDraft({ presetId: 'custom-rest', name: '', baseUrl: '', apiKey: '', model: '', submitPath: '', statusPath: '', taskIdPath: '', videoUrlPath: '' });
    }
  };

  const removeChannel = async (ch: VideoChannel) => {
    if (!window.confirm(t('canvas.channel.deleteConfirm', { name: ch.name }))) return;
    await act('videoChannel.delete', { id: ch.id });
  };

  // ---- pointer interactions ----
  const onSceneMouseDown = (e: React.MouseEvent, scene: VideoScene) => {
    if ((e.target as HTMLElement).closest('textarea,input,button,select,a,video,label')) return;
    e.stopPropagation();
    dragRef.current = { sceneId: scene.id, startX: e.clientX, startY: e.clientY, origX: scene.x, origY: scene.y };
    window.addEventListener('mousemove', onMouseMove);
    window.addEventListener('mouseup', onMouseUp);
  };
  const onMouseMove = useCallback((e: MouseEvent) => {
    if (dragRef.current) {
      const d = dragRef.current;
      const dx = (e.clientX - d.startX) / view.scale;
      const dy = (e.clientY - d.startY) / view.scale;
      setBoard((prev) => (prev ? { ...prev, scenes: prev.scenes.map((s) => (s.id === d.sceneId ? { ...s, x: Math.round(d.origX + dx), y: Math.round(d.origY + dy) } : s)) } : prev));
    } else if (panRef.current) {
      const p = panRef.current;
      setView((v) => ({ ...v, tx: p.tx + (e.clientX - p.startX), ty: p.ty + (e.clientY - p.startY) }));
    }
  }, [view.scale]);
  const onMouseUp = useCallback(() => {
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
    if (dragRef.current) {
      dragRef.current = null;
      setBoard((prev) => {
        if (prev) void act('storyboard.save', { storyboard: prev });
        return prev;
      });
    }
    panRef.current = null;
  }, [onMouseMove, act]);
  useEffect(() => () => {
    window.removeEventListener('mousemove', onMouseMove);
    window.removeEventListener('mouseup', onMouseUp);
  }, [onMouseMove, onMouseUp]);

  const onCanvasWheel = (e: React.WheelEvent) => {
    e.preventDefault();
    const delta = e.deltaY > 0 ? -0.1 : 0.1;
    setView((v) => ({ ...v, scale: Math.max(0.4, Math.min(2, Math.round((v.scale + delta) * 100) / 100)) }));
  };

  const sceneMap = useMemo(() => new Map((board?.scenes || []).map((s) => [s.id, s] as const)), [board]);
  const connections = board?.connections || [];

  return (
    <div className="content no-scroll" style={{ display: 'flex', flexDirection: 'column' }}>
      <div className="page-head" style={{ marginBottom: 8 }}>
        <div>
          <h1 className="page-title">🎬 {t('canvas.title')}</h1>
          <div className="page-sub">{t('canvas.sub')}</div>
        </div>
        <div className="page-actions">
          <select className="input small-select" value={board?.id || ''} onChange={(e) => setSelectedId(e.target.value)}>
            {boards.map((b) => (
              <option key={b.id} value={b.id}>{b.name}</option>
            ))}
          </select>
          <button className="btn small" onClick={() => void addBoard()}>＋ {t('canvas.board.new')}</button>
          {boards.length > 1 && (
            <button className="btn small ghost danger" onClick={() => void deleteBoard()}>🗑</button>
          )}
          <button className={`btn small ${showChannels ? 'active' : ''}`} onClick={() => setShowChannels((v) => !v)}>
            🔌 {t('canvas.channels.title')} ({channels.length})
          </button>
          <button className="btn primary small" onClick={addScene}>＋ {t('canvas.scene.add')}</button>
        </div>
      </div>

      {showChannels && (
        <div className="card card-pad mb8">
          <div className="card-title">🔌 {t('canvas.channels.title')}</div>
          <div className="hint mb8">{t('canvas.channels.hint')}</div>
          {channels.length === 0 && <div className="hint mb8">{t('canvas.channels.empty')}</div>}
          <div className="row wrap mb12" style={{ gap: 8 }}>
            {channels.map((ch) => {
              const preset = getVideoPreset(ch.presetId);
              const ready = !!ch.baseUrl && (!(preset?.requiresKey ?? true) || !!ch.apiKey);
              return (
                <div key={ch.id} className="chip" style={{ padding: '6px 10px' }}>
                  <b>{ch.name}</b>{' '}
                  <span className="small muted">({preset?.name || ch.presetId})</span>{' '}
                  <span className={`badge ${ready ? 'ok' : 'warn'}`}>{ready ? t('canvas.channel.ready') : t('canvas.channel.unconfigured')}</span>{' '}
                  <button className="btn small ghost danger" onClick={() => void removeChannel(ch)}>✕</button>
                </div>
              );
            })}
          </div>
          <div className="grid-4">
            <div className="field">
              <span className="label">{t('canvas.channel.preset')}</span>
              <select
                className="input"
                value={channelDraft.presetId}
                onChange={(e) => {
                  const p = getVideoPreset(e.target.value);
                  setChannelDraft({
                    ...channelDraft,
                    presetId: e.target.value,
                    baseUrl: p?.baseUrl || '',
                    model: p?.model || '',
                    submitPath: p?.submitPath || '',
                    statusPath: p?.statusPath || '',
                    taskIdPath: p?.taskIdPath || '',
                    videoUrlPath: p?.videoUrlPath || '',
                  });
                }}
              >
                {VIDEO_PROVIDER_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{lang === 'en' ? p.nameEn : p.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.name')}</span>
              <input className="input" value={channelDraft.name} onChange={(e) => setChannelDraft({ ...channelDraft, name: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.baseUrl')}</span>
              <input className="input mono" value={channelDraft.baseUrl} onChange={(e) => setChannelDraft({ ...channelDraft, baseUrl: e.target.value })} placeholder="https://…" />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.apiKey')}</span>
              <input className="input mono" type="password" value={channelDraft.apiKey} onChange={(e) => setChannelDraft({ ...channelDraft, apiKey: e.target.value })} placeholder={t('canvas.channel.apiKeyPlaceholder')} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.model')}</span>
              <input className="input" value={channelDraft.model} onChange={(e) => setChannelDraft({ ...channelDraft, model: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.submitPath')}</span>
              <input className="input mono" value={channelDraft.submitPath} onChange={(e) => setChannelDraft({ ...channelDraft, submitPath: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.statusPath')}</span>
              <input className="input mono" value={channelDraft.statusPath} onChange={(e) => setChannelDraft({ ...channelDraft, statusPath: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.taskIdPath')}</span>
              <input className="input mono" value={channelDraft.taskIdPath} onChange={(e) => setChannelDraft({ ...channelDraft, taskIdPath: e.target.value })} />
            </div>
            <div className="field">
              <span className="label">{t('canvas.channel.videoUrlPath')}</span>
              <input className="input mono" value={channelDraft.videoUrlPath} onChange={(e) => setChannelDraft({ ...channelDraft, videoUrlPath: e.target.value })} />
            </div>
            <div className="field" style={{ alignSelf: 'end' }}>
              <button className="btn primary" onClick={() => void saveChannel()}>＋ {t('canvas.channel.add')}</button>
            </div>
          </div>
          {getVideoPreset(channelDraft.presetId) && (
            <div className="hint mt8">ℹ️ {lang === 'en' ? getVideoPreset(channelDraft.presetId)?.hintEn : getVideoPreset(channelDraft.presetId)?.hint}</div>
          )}
        </div>
      )}

      <div className="canvas-wrap">
        <div className="canvas-side">
          <div className="card card-pad">
            <div className="card-title" style={{ fontSize: 13 }}>🛠 {t('canvas.side.tools')}</div>
            <div className="row wrap" style={{ gap: 6 }}>
              <button className="btn small" onClick={() => setView({ scale: 1, tx: 20, ty: 20 })}>{t('canvas.zoom.reset')}</button>
              <button className="btn small" onClick={() => setView((v) => ({ ...v, scale: Math.min(2, v.scale + 0.1) }))}>＋</button>
              <button className="btn small" onClick={() => setView((v) => ({ ...v, scale: Math.max(0.4, v.scale - 0.1) }))}>－</button>
              <span className="hint">{Math.round(view.scale * 100)}%</span>
            </div>
            <div className="hint mt8">{t('canvas.side.hint')}</div>
            {connectFrom && (
              <div className="banner info mt8">
                {t('canvas.connect.pick', { title: board?.scenes.find((s) => s.id === connectFrom)?.title || '' })}{' '}
                <button className="btn small ghost" onClick={() => setConnectFrom(null)}>{t('common.cancel')}</button>
              </div>
            )}
            {connections.length > 0 && (
              <>
                <div className="label mt12">{t('canvas.connect.list')}</div>
                {connections.map((c, i) => (
                  <div key={`${c.from}-${c.to}-${i}`} className="row between small" style={{ gap: 6, marginTop: 4 }}>
                    <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {sceneMap.get(c.from)?.title || c.from} → {sceneMap.get(c.to)?.title || c.to}
                    </span>
                    <button
                      className="btn small ghost danger"
                      onClick={() => board && void persist({ ...board, connections: board.connections.filter((_, idx) => idx !== i) })}
                    >
                      ✕
                    </button>
                  </div>
                ))}
              </>
            )}
          </div>
          <div className="card card-pad mt8">
            <div className="card-title" style={{ fontSize: 13 }}>🖼 {t('canvas.side.scenes')} ({board?.scenes.length || 0})</div>
            {(board?.scenes || []).map((s) => (
              <div key={s.id} className="row between small" style={{ gap: 6, marginTop: 4 }}>
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{s.title}</span>
                <span className={`badge ${s.status === 'done' ? 'ok' : s.status === 'error' ? 'danger' : s.status === 'running' ? 'accent' : 'muted'}`}>{t(`canvas.status.${s.status}`)}</span>
              </div>
            ))}
          </div>
        </div>

        <div
          className="canvas-viewport"
          onMouseDown={(e) => {
            if (e.target !== e.currentTarget && !(e.target as HTMLElement).classList.contains('canvas-world')) return;
            panRef.current = { startX: e.clientX, startY: e.clientY, tx: view.tx, ty: view.ty };
            window.addEventListener('mousemove', onMouseMove);
            window.addEventListener('mouseup', onMouseUp);
          }}
          onWheel={onCanvasWheel}
        >
          {!board || board.scenes.length === 0 ? (
            <div className="canvas-empty">
              <div style={{ fontSize: 32 }}>🎬</div>
              <div>{t('canvas.empty')}</div>
              <button className="btn primary" onClick={addScene}>＋ {t('canvas.scene.add')}</button>
            </div>
          ) : null}
          <div
            className="canvas-world"
            style={{ transform: `translate(${view.tx}px, ${view.ty}px) scale(${view.scale})`, transformOrigin: '0 0' }}
          >
            <svg className="canvas-svg" width={4000} height={3000}>
              {connections.map((c, i) => {
                const a = sceneMap.get(c.from);
                const b = sceneMap.get(c.to);
                if (!a || !b) return null;
                const x1 = a.x + CARD_W;
                const y1 = a.y + CARD_H / 2;
                const x2 = b.x;
                const y2 = b.y + CARD_H / 2;
                const mx = (x1 + x2) / 2;
                return <path key={i} d={`M ${x1} ${y1} C ${mx} ${y1}, ${mx} ${y2}, ${x2} ${y2}`} className="canvas-link" />;
              })}
            </svg>
            {(board?.scenes || []).map((scene) => (
              <div
                key={scene.id}
                className={`scene-card ${scene.status === 'running' ? 'running' : ''}`}
                style={{ left: scene.x, top: scene.y, width: CARD_W }}
                onMouseDown={(e) => onSceneMouseDown(e, scene)}
              >
                <div className="scene-head">
                  <input className="scene-title" value={scene.title} onChange={(e) => updateScene(scene.id, { title: e.target.value })} onBlur={() => board && void persist(board)} />
                  <button className="btn small ghost danger" title={t('common.delete')} onClick={() => removeScene(scene.id)}>✕</button>
                </div>
                <textarea
                  className="input scene-prompt"
                  rows={3}
                  value={scene.prompt}
                  onChange={(e) => updateScene(scene.id, { prompt: e.target.value })}
                  onBlur={() => board && void persist(board)}
                  placeholder={t('canvas.scene.promptPlaceholder')}
                />
                <div className="scene-refs">
                  {scene.referenceImages.map((img, i) => (
                    <div key={i} className="scene-ref">
                      <img src={img} alt={`ref ${i + 1}`} />
                      <button
                        className="scene-ref-x"
                        onClick={() =>
                          board && void persist({ ...board, scenes: board.scenes.map((s) => (s.id === scene.id ? { ...s, referenceImages: s.referenceImages.filter((_, idx) => idx !== i) } : s)) })
                        }
                      >
                        ✕
                      </button>
                    </div>
                  ))}
                  {scene.referenceImages.length < 4 && (
                    <label className="scene-ref-add" title={t('canvas.refs.add')}>
                      ＋
                      <input type="file" accept="image/*" multiple style={{ display: 'none' }} onChange={(e) => void uploadRef(scene.id)(e)} />
                    </label>
                  )}
                </div>
                <div className="scene-row">
                  <select
                    className="input small-select grow"
                    value={scene.channelId || channels[0]?.id || ''}
                    onChange={(e) => updateScene(scene.id, { channelId: e.target.value }, true)}
                  >
                    {channels.length === 0 && <option value="">{t('canvas.needChannel')}</option>}
                    {channels.map((ch) => (
                      <option key={ch.id} value={ch.id}>{ch.name}</option>
                    ))}
                  </select>
                  <button className="btn small" onClick={() => setConnectFrom(scene.id)} title={t('canvas.connect.start')}>🔗</button>
                  {connectFrom && connectFrom !== scene.id && (
                    <button
                      className="btn small primary"
                      onClick={() => {
                        if (!board) return;
                        if (!board.connections.some((c) => c.from === connectFrom && c.to === scene.id)) {
                          void persist({ ...board, connections: [...board.connections, { from: connectFrom, to: scene.id }] });
                        }
                        setConnectFrom(null);
                      }}
                    >
                      {t('canvas.connect.here')}
                    </button>
                  )}
                  <button className="btn small primary" disabled={scene.status === 'running'} onClick={() => void generate(scene)}>
                    {scene.status === 'running' ? t('canvas.generating') : `▶ ${t('canvas.generate')}`}
                  </button>
                </div>
                {scene.status === 'error' && scene.error && <div className="scene-error" title={scene.error}>⚠️ {scene.error}</div>}
                {scene.status === 'done' && scene.videoUrl && (
                  <div className="scene-video">
                    <video src={scene.videoUrl} controls preload="metadata" />
                    <a href={scene.videoUrl} target="_blank" rel="noreferrer" className="small">↗ {t('canvas.openVideo')}</a>
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>
      <div className="hint mt8">ⓘ {t('canvas.honesty')}</div>
    </div>
  );
}
