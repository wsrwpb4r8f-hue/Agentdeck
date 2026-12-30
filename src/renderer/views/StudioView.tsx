import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AnswerRating,
  ApiProvider,
  ChatAttachment,
  ChatResult,
  ChatTarget,
  ModeId,
  OrchestrationEvent,
  OrchestrationRequest,
  PlatformQuotaSummary,
  PromptTemplate,
  TokenUsage,
} from '../../core/types';
import type { ViewProps } from '../app-types';
import { extractErrorMessage } from '../bridge';
import { Spinner } from '../components/ui';
import { renderMarkdown } from '../lib/markdown';
import { formatMs, formatTime, platformColor, switchMessage, translateReason } from '../lib/format';
import { ATTACHMENT_LIMITS, createAttachmentFromBytes, createImageAttachment, createTextAttachment, isTextDocument } from '../../core/attachments';
import { ArtifactPane } from '../components/ArtifactPane';
import { StudioRunOptions, defaultRunOptions, type RunOptions } from '../components/StudioRunOptions';
import type { Citation, ModelPreset, ThinkingLevel } from '../../core/types';
import { buildLeaderboard } from '../../core/usage';
import {
  buildConsensusPrompt,
  buildReportMarkdown,
  buildRetryRequest,
  clearStudioDraft,
  failedCardParticipants,
  loadStudioDraft,
  saveStudioDraft,
  type DraftStorage,
} from '../lib/studio-state';
import { EndpointsPanel } from './EndpointsPanel';
import { ImageStudio } from './ImageStudio';

interface StudioProps extends ViewProps {
  pendingTemplate: PromptTemplate | null;
  onTemplateConsumed: () => void;
  openWeb: (accountId: string) => void;
  studioIntent?: { tab: StudioTab; mode?: ModeId; nonce: number } | null;
  onIntentConsumed?: () => void;
}

export type StudioTab = 'chat' | 'image' | 'endpoints' | 'saved';

interface CardState {
  participant: string;
  stage: string;
  label: string;
  providerId: string;
  providerName: string;
  model: string;
  text: string;
  status: 'pending' | 'streaming' | 'done' | 'error';
  ms?: number;
  chars?: number;
  usage?: TokenUsage;
  error?: string;
  switchedFrom?: string;
  switchNote?: string;
  /** v0.4: streaming metrics measured from real stream timing. */
  ttftMs?: number | null;
  tps?: number | null;
  tpsSource?: 'usage' | 'char_estimate' | 'unavailable';
  /** v0.4: separate thinking/reasoning trace. */
  reasoningText?: string;
  /** v0.4: how many PII items were shielded before sending. */
  piiTotal?: number;
  route?: ChatResult['route'];
}

interface RunState {
  requestId: string;
  mode: ModeId;
  prompt: string;
  systemPrompt?: string;
  attachments?: ChatAttachment[];
  order: string[];
  cards: Record<string, CardState>;
  stageTitles: Record<string, string>;
  results: ChatResult[];
  aborted: boolean;
  running: boolean;
  startedAt: string;
  /** v0.4: knowledge-base citations attached to this run. */
  citations?: Citation[];
}

const MODES: Array<{ id: ModeId; icon: string }> = [
  { id: 'broadcast', icon: '📣' },
  { id: 'discussion', icon: '🗣️' },
  { id: 'review', icon: '🧐' },
  { id: 'relay', icon: '🔗' },
];

function reduceRunEvent(prev: RunState, ev: OrchestrationEvent): RunState {
  const next: RunState = { ...prev, cards: { ...prev.cards }, order: [...prev.order], stageTitles: { ...prev.stageTitles }, results: [...prev.results] };
  switch (ev.type) {
    case 'stage':
      next.stageTitles[ev.stage] = ev.title;
      break;
    case 'citations':
      next.citations = ev.citations;
      break;
    case 'reasoning': {
      const card = next.cards[ev.participant];
      if (card) next.cards[ev.participant] = { ...card, reasoningText: (card.reasoningText || '') + ev.text, status: 'streaming' };
      break;
    }
    case 'start': {
      const existing = next.cards[ev.participant];
      next.cards[ev.participant] = {
        ...(existing || {}),
        participant: ev.participant,
        stage: ev.stage,
        label: ev.label,
        providerId: ev.providerId,
        providerName: ev.providerName,
        model: ev.model,
        text: '',
        status: 'pending',
      };
      if (!next.order.includes(ev.participant)) next.order.push(ev.participant);
      break;
    }
    case 'delta': {
      const card = next.cards[ev.participant];
      if (card) next.cards[ev.participant] = { ...card, text: card.text + ev.text, status: 'streaming' };
      break;
    }
    case 'switch': {
      const card = next.cards[ev.participant];
      const note = `${ev.from} → ${ev.to}（${translateReason(ev.reason, 'zh')}）`;
      if (card) next.cards[ev.participant] = { ...card, switchNote: note };
      break;
    }
    case 'done': {
      const r = ev.result;
      const card = next.cards[r.participant];
      next.cards[r.participant] = {
        ...(card || { participant: r.participant, stage: r.stage, providerId: r.providerId, providerName: r.providerName, model: r.model }),
        label: r.label,
        providerName: r.providerName,
        model: r.model,
        text: r.text || card?.text || '',
        status: 'done',
        ms: r.ms,
        chars: r.chars,
        usage: r.usage,
        error: r.error,
        switchedFrom: r.switchedFrom,
        ttftMs: r.ttftMs ?? card?.ttftMs ?? null,
        tps: r.tps ?? null,
        tpsSource: r.tpsSource,
        reasoningText: r.reasoningText || card?.reasoningText,
        piiTotal: r.pii?.total ?? 0,
        route: r.route,
      };
      if (!next.order.includes(r.participant)) next.order.push(r.participant);
      break;
    }
    case 'error': {
      const card = next.cards[ev.participant];
      next.cards[ev.participant] = {
        ...(card || { participant: ev.participant, stage: ev.stage, providerId: ev.participant, providerName: ev.participant, model: '', text: '' }),
        stage: ev.stage,
        label: ev.label || card?.label || ev.participant,
        status: 'error',
        error: ev.message,
      };
      if (!next.order.includes(ev.participant)) next.order.push(ev.participant);
      break;
    }
    case 'complete':
      next.results = ev.results;
      next.aborted = ev.aborted === true;
      next.running = false;
      break;
  }
  return next;
}

function buildReport(run: RunState, t: ViewProps['t'], lang: 'zh' | 'en', ratings: AnswerRating[] = []): string {
  return buildReportMarkdown(run, { t, lang, ratings, timeLabel: formatTime(run.startedAt) });
}

interface RetryInfo {
  runRequestId: string;
  participant: string;
  label?: string;
  stage: string;
}

/** Apply a single-target retry event onto the matching original card without touching other cards. */
function applyRetryEvent(prev: RunState, info: RetryInfo, ev: OrchestrationEvent): RunState {
  const next: RunState = { ...prev, cards: { ...prev.cards }, order: [...prev.order], stageTitles: { ...prev.stageTitles }, results: [...prev.results] };
  const participant = info.participant;
  const existing = next.cards[participant];
  switch (ev.type) {
    case 'start': {
      next.cards[participant] = {
        ...(existing || {
          participant,
          stage: info.stage,
          label: info.label || ev.label,
          providerId: ev.providerId,
          providerName: ev.providerName,
          model: ev.model,
          text: '',
        }),
        participant,
        stage: info.stage,
        label: info.label || existing?.label || ev.label,
        providerId: ev.providerId,
        providerName: ev.providerName,
        model: ev.model,
        status: 'pending',
        text: '',
        error: undefined,
        switchNote: undefined,
      };
      if (!next.order.includes(participant)) next.order.push(participant);
      break;
    }
    case 'delta': {
      const card = next.cards[participant];
      if (card) next.cards[participant] = { ...card, text: card.text + ev.text, status: 'streaming' };
      break;
    }
    case 'switch': {
      const card = next.cards[participant];
      if (card) next.cards[participant] = { ...card, switchNote: `${ev.from} → ${ev.to}（${translateReason(ev.reason, 'zh')}）` };
      break;
    }
    case 'done': {
      const r = ev.result;
      const card = next.cards[participant];
      next.cards[participant] = {
        ...(card || { participant, stage: info.stage, label: info.label || r.label, providerId: r.providerId, providerName: r.providerName, model: r.model, text: '' }),
        label: info.label || r.label,
        providerName: r.providerName,
        model: r.model || card?.model || '',
        text: r.text || card?.text || '',
        status: 'done',
        ms: r.ms,
        chars: r.chars,
        usage: r.usage,
        error: r.error,
        switchedFrom: r.switchedFrom,
      };
      if (!next.order.includes(participant)) next.order.push(participant);
      break;
    }
    case 'error': {
      const card = next.cards[participant];
      next.cards[participant] = {
        ...(card || { participant, stage: info.stage, label: info.label || ev.label, providerId: ev.participant, providerName: ev.participant, model: '', text: '' }),
        status: 'error',
        error: ev.message,
      };
      if (!next.order.includes(participant)) next.order.push(participant);
      break;
    }
    case 'stage':
    case 'complete':
      break;
  }
  return next;
}

export function StudioView(props: StudioProps) {
  const { state, quotaSummary, t, lang, bridge, act, dispatchRaw, refresh, toast } = props;
  const [tab, setTab] = useState<StudioTab>('chat');

  useEffect(() => {
    if (props.pendingTemplate) {
      setTab('chat');
    }
  }, [props.pendingTemplate]);

  useEffect(() => {
    if (props.studioIntent) {
      setTab(props.studioIntent.tab);
      props.onIntentConsumed?.();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.studioIntent?.nonce]);

  return (
    <div className="content no-scroll">
      <div className="studio-head">
        <div className="row between wrap" style={{ alignItems: 'flex-start' }}>
          <div>
            <h1 className="page-title">🧪 {t('studio.title')}</h1>
            <div className="page-sub">{t('studio.sub')}</div>
          </div>
          <div className="tabs sticky-tabs">
            <button className={`tab ${tab === 'chat' ? 'active' : ''}`} onClick={() => setTab('chat')}>
              💬 {t('studio.tab.chat')}
            </button>
            <button className={`tab ${tab === 'image' ? 'active' : ''}`} onClick={() => setTab('image')}>
              🎨 {t('studio.tab.image')}
            </button>
            <button className={`tab ${tab === 'endpoints' ? 'active' : ''}`} onClick={() => setTab('endpoints')}>
              🔌 {t('studio.tab.endpoints')} ({state.providers.length})
            </button>
            <button className={`tab ${tab === 'saved' ? 'active' : ''}`} onClick={() => setTab('saved')}>
              🏆 {t('studio.tab.saved')} ({state.ratings.length})
            </button>
          </div>
        </div>
        {quotaSummary.length > 0 && (
          <WebAccountStrip quotaSummary={quotaSummary} t={t} lang={lang} act={act} toast={toast} openWeb={props.openWeb} />
        )}
      </div>

      <div className="studio-body">
        {tab === 'chat' && (
          <ChatWorkbench
            state={state}
            t={t}
            lang={lang}
            bridge={bridge}
            act={act}
            dispatchRaw={dispatchRaw}
            refresh={refresh}
            toast={toast}
            pendingTemplate={props.pendingTemplate}
            onTemplateConsumed={props.onTemplateConsumed}
            initialMode={props.studioIntent?.mode}
            intentNonce={props.studioIntent?.nonce}
            goEndpoints={() => setTab('endpoints')}
          />
        )}
        {tab === 'image' && <ImageStudio {...props} />}
        {tab === 'endpoints' && <EndpointsPanel {...props} />}
        {tab === 'saved' && <SavedPanel ratings={state.ratings} t={t} lang={lang} act={act} toast={toast} bridge={bridge} />}
      </div>
    </div>
  );
}

function WebAccountStrip(props: {
  quotaSummary: PlatformQuotaSummary[];
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  openWeb: (id: string) => void;
}) {
  const { quotaSummary, t, lang, act, toast } = props;
  const switchNext = async (s: PlatformQuotaSummary) => {
    const current = s.accounts.find((a) => a.priority)?.accountId || null;
    const res = await act<{ ok: boolean; to: { id: string; name: string } | null; message: string }>('account.autoSwitch', {
      platformId: s.platformId,
      fromId: current || undefined,
      manual: true,
      reason: lang === 'en' ? 'manual switch' : '手动切换',
    });
    if (!res) return;
    toast(switchMessage(res as never, lang, t), res.ok ? 'success' : 'warn');
    if (res.to) props.openWeb(res.to.id);
  };
  return (
    <div className="web-strip">
      <span className="small muted" style={{ alignSelf: 'center' }}>
        {t('studio.webStrip.title')}:
      </span>
      {quotaSummary.map((s) => {
        const priority = s.accounts.find((a) => a.priority);
        const target = priority || s.accounts.find((a) => a.quota.usable) || s.accounts[0];
        const usable = s.usableCount;
        return (
          <div key={s.platformId} className="web-strip-item">
            <span className="dot" style={{ background: platformColor(s.platformId) }} />
            <b>{lang === 'en' ? s.platformNameEn : s.platformName}</b>
            <span className="muted">
              {priority ? t('studio.webStrip.priority', { name: priority.name }) : t('studio.webStrip.none')} · {t('studio.webStrip.usable', { n: usable })}
            </span>
            <button
              className="btn small"
              disabled={!target}
              onClick={() => target && props.openWeb(target.accountId)}
              title={target ? target.name : t('studio.webStrip.noneFound')}
            >
              🌐 {t('common.open')}
            </button>
            <button className="btn small" onClick={() => void switchNext(s)} title={t('quota.nextAvailable')}>
              ⏭ {t('studio.webStrip.switch')}
            </button>
          </div>
        );
      })}
    </div>
  );
}

function ChatWorkbench(props: {
  state: ViewProps['state'];
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  bridge: ViewProps['bridge'];
  act: ViewProps['act'];
  dispatchRaw: ViewProps['dispatchRaw'];
  refresh: ViewProps['refresh'];
  toast: ViewProps['toast'];
  pendingTemplate: PromptTemplate | null;
  onTemplateConsumed: () => void;
  initialMode?: ModeId;
  intentNonce?: number;
  goEndpoints: () => void;
}) {
  const { state, t, lang, act, dispatchRaw, toast } = props;
  const providers = state.providers;

  const [mode, setMode] = useState<ModeId>(state.settings.defaultMode || 'broadcast');
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [ratingBusy, setRatingBusy] = useState<string>('');

  useEffect(() => {
    if (props.initialMode) setMode(props.initialMode);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.intentNonce]);
  const [selected, setSelected] = useState<string[]>([]);
  const [hostId, setHostId] = useState<string>('');
  const [draftId, setDraftId] = useState<string>('');
  const [reviewerIds, setReviewerIds] = useState<string[]>([]);
  const [reviserId, setReviserId] = useState<string>('');
  const [relayChain, setRelayChain] = useState<string[]>([]);
  const [prompt, setPrompt] = useState<string>('');
  const [systemPrompt, setSystemPrompt] = useState<string>('');
  const [temperature, setTemperature] = useState<string>('');
  const [maxTokens, setMaxTokens] = useState<string>('');
  const [showAdvanced, setShowAdvanced] = useState<boolean>(false);
  const [run, setRun] = useState<RunState | null>(null);
  const [runOptions, setRunOptions] = useState<RunOptions>(() => defaultRunOptions(state));
  const [artifactFor, setArtifactFor] = useState<string>('');
  const resultsRef = useRef<HTMLDivElement>(null);
  const retryMapRef = useRef<Map<string, RetryInfo>>(new Map());
  const activeRetryIdsRef = useRef<Set<string>>(new Set());
  const participantReqRef = useRef<Map<string, string>>(new Map());
  const retrySeqRef = useRef(0);
  const draftRestoredRef = useRef(false);

  const localDraftStorage = (): DraftStorage | null => {
    try {
      return window.localStorage;
    } catch {
      return null;
    }
  };

  // v0.3: restore composer draft on mount (survives view switches / accidental close)
  useEffect(() => {
    const d = loadStudioDraft(localDraftStorage());
    if (d && !draftRestoredRef.current) {
      draftRestoredRef.current = true;
      if (d.prompt) setPrompt(d.prompt);
      if (d.systemPrompt) setSystemPrompt(d.systemPrompt);
      toast(t('studio.draft.restored'), 'info');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // autosave draft (debounced)
  useEffect(() => {
    const timer = window.setTimeout(() => saveStudioDraft(localDraftStorage(), { prompt, systemPrompt }), 400);
    return () => window.clearTimeout(timer);
  }, [prompt, systemPrompt]);

  // prune selections referencing deleted providers
  useEffect(() => {
    const ids = new Set(providers.map((p) => p.id));
    setSelected((prev) => prev.filter((id) => ids.has(id)));
    setReviewerIds((prev) => prev.filter((id) => ids.has(id)));
    setRelayChain((prev) => prev.filter((id) => ids.has(id)));
    if (hostId && !ids.has(hostId)) setHostId('');
    if (draftId && !ids.has(draftId)) setDraftId('');
    if (reviserId && !ids.has(reviserId)) setReviserId('');
  }, [providers, hostId, draftId, reviserId]);

  // default selections for review mode
  useEffect(() => {
    if (mode === 'review') {
      if (!draftId && providers[0]) setDraftId(providers[0].id);
      if (reviewerIds.length === 0 && providers.length > 0) {
        const candidate = providers.find((p) => p.id !== (draftId || providers[0].id));
        if (candidate) setReviewerIds([candidate.id]);
      }
    }
  }, [mode, providers, draftId, reviewerIds]);

  useEffect(() => {
    const off = props.bridge.onChatEvent((ev) => {
      if (ev.type === 'switch') {
        props.toast(t('studio.switch.toast', { from: ev.from, to: ev.to, reason: translateReason(ev.reason, lang) }), 'warn');
      }
      if (ev.type === 'error' && ev.participant === 'orchestrator') {
        props.toast(ev.message, 'error');
      }
      const retryInfo = retryMapRef.current.get(ev.requestId);
      if (retryInfo) {
        setRun((prev) => {
          if (!prev || prev.requestId !== retryInfo.runRequestId) return prev;
          return applyRetryEvent(prev, retryInfo, ev);
        });
        if (ev.type === 'complete') {
          retryMapRef.current.delete(ev.requestId);
          activeRetryIdsRef.current.delete(ev.requestId);
          const cur = participantReqRef.current.get(retryInfo.participant);
          if (cur === ev.requestId) participantReqRef.current.delete(retryInfo.participant);
        }
        return;
      }
      setRun((prev) => {
        if (!prev || prev.requestId !== ev.requestId) return prev;
        return reduceRunEvent(prev, ev);
      });
    });
    return off;
  }, [props.bridge, props.toast, t, lang]);

  // consume pending template from Templates view
  useEffect(() => {
    if (!props.pendingTemplate) return;
    const tpl = props.pendingTemplate;
    setPrompt((prev) => {
      if (!prev.trim()) return tpl.content;
      if (tpl.content.includes('{{input}}')) return tpl.content.split('{{input}}').join(prev.trim());
      return `${tpl.content}\n\n${prev.trim()}`;
    });
    props.toast(t('templates.applied', { name: lang === 'en' && tpl.nameEn ? tpl.nameEn : tpl.name }), 'success');
    props.onTemplateConsumed();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.pendingTemplate]);

  const providerById = useCallback((id: string) => providers.find((p) => p.id === id), [providers]);
  const labelOf = (id: string) => {
    const p = providerById(id);
    return p ? `${p.name} · ${p.model || '—'}` : id;
  };

  const toggleSelected = (id: string) => {
    setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const toggleReviewer = (id: string) => {
    setReviewerIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };
  const addRelay = (id: string) => setRelayChain((prev) => [...prev, id]);
  const moveRelay = (idx: number, dir: -1 | 1) => {
    setRelayChain((prev) => {
      const next = [...prev];
      const j = idx + dir;
      if (j < 0 || j >= next.length) return prev;
      [next[idx], next[j]] = [next[j], next[idx]];
      return next;
    });
  };

  const running = run?.running === true;

  const buildRequest = (requestId: string): OrchestrationRequest | null => {
    const base = {
      requestId,
      mode,
      prompt: prompt.trim(),
      systemPrompt: systemPrompt.trim() || undefined,
      attachments: attachments.length > 0 ? attachments : undefined,
      temperature: temperature === '' ? undefined : Number(temperature),
      maxTokens: maxTokens === '' ? undefined : Number(maxTokens),
      thinking: runOptions.thinking,
      thinkingExtraJson: runOptions.thinkingExtraJson.trim() || undefined,
      conversationId: runOptions.conversationId || undefined,
      knowledgeCollectionIds: runOptions.knowledgeCollectionIds.length > 0 ? runOptions.knowledgeCollectionIds : undefined,
      mcpToolIds: runOptions.mcpToolIds.length > 0 ? runOptions.mcpToolIds : undefined,
    };
    if (mode === 'broadcast' || mode === 'discussion') {
      if (selected.length === 0) {
        toast(t('studio.prompt.needTargets'), 'warn');
        return null;
      }
      const targets: ChatTarget[] = selected.map((id) => ({ providerId: id }));
      if (mode === 'discussion') return { ...base, mode, targets, host: hostId ? { providerId: hostId } : undefined };
      return { ...base, mode: 'broadcast', targets };
    }
    if (mode === 'review') {
      if (!draftId) {
        toast(t('studio.prompt.needTargets'), 'warn');
        return null;
      }
      return {
        ...base,
        mode: 'review',
        targets: [],
        draft: { providerId: draftId },
        reviewers: reviewerIds.filter((id) => id !== draftId).map((id) => ({ providerId: id })),
        reviser: reviserId ? { providerId: reviserId } : undefined,
      };
    }
    if (relayChain.length === 0) {
      toast(t('studio.prompt.needTargets'), 'warn');
      return null;
    }
    return { ...base, mode: 'relay', targets: relayChain.map((id) => ({ providerId: id })) };
  };

  const abortRequest = (requestId: string) => {
    void dispatchRaw('chat.abort', { requestId }).catch(() => undefined);
  };

  const abortAllRetries = () => {
    for (const id of activeRetryIdsRef.current) abortRequest(id);
    activeRetryIdsRef.current.clear();
    retryMapRef.current.clear();
    participantReqRef.current.clear();
  };

  const send = async () => {
    if (running) return;
    if (!prompt.trim()) {
      toast(t('studio.prompt.needPrompt'), 'warn');
      return;
    }
    const requestId = `req_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
    const request = buildRequest(requestId);
    if (!request) return;
    // A new main run cleanly cancels any leftover in-flight retries so streams never interleave.
    abortAllRetries();
    setRun({
      requestId,
      mode,
      prompt: request.prompt,
      systemPrompt: request.systemPrompt,
      attachments: request.attachments,
      order: [],
      cards: {},
      stageTitles: {},
      results: [],
      aborted: false,
      running: true,
      startedAt: new Date().toISOString(),
      citations: [],
    });
    try {
      await dispatchRaw('chat.start', { request });
      setAttachments([]);
      clearStudioDraft(localDraftStorage());
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
      setRun((prev) => (prev ? { ...prev, running: false } : prev));
    }
  };

  /** Re-run ONLY the given cards' exact provider + model concurrently (other cards untouched). */
  const retryCards = (targets: CardState[]) => {
    if (!run) return;
    const runId = run.requestId;
    for (const card of targets) {
      if (!card.providerId) continue;
      const prevReq = participantReqRef.current.get(card.participant);
      if (prevReq) abortRequest(prevReq); // cancel any prior in-flight stream for this card
      const reqId = `retry_${runId}_${card.participant}_${++retrySeqRef.current}`;
      const info: RetryInfo = { runRequestId: runId, participant: card.participant, label: card.label, stage: card.stage };
      retryMapRef.current.set(reqId, info);
      activeRetryIdsRef.current.add(reqId);
      participantReqRef.current.set(card.participant, reqId);
      setRun((prev) => {
        if (!prev || prev.requestId !== runId) return prev;
        const existing = prev.cards[card.participant];
        if (!existing) return prev;
        return {
          ...prev,
          cards: { ...prev.cards, [card.participant]: { ...existing, status: 'pending', text: '', error: undefined, switchNote: undefined } },
        };
      });
      const request = buildRetryRequest({
        requestId: reqId,
        prompt: run.prompt,
        systemPrompt: run.systemPrompt,
        attachments: run.attachments,
        card: { providerId: card.providerId, model: card.model },
      });
      void dispatchRaw('chat.start', { request }).catch((err) => {
        retryMapRef.current.delete(reqId);
        activeRetryIdsRef.current.delete(reqId);
        toast(extractErrorMessage(err), 'error');
        setRun((prev) => {
          if (!prev || prev.requestId !== runId) return prev;
          const existing = prev.cards[card.participant];
          if (!existing) return prev;
          return { ...prev, cards: { ...prev.cards, [card.participant]: { ...existing, status: 'error', error: extractErrorMessage(err) } } };
        });
      });
    }
  };

  /** One-click Consensus / Disagreements / Unique Insights across current broadcast results. */
  const summarizeConsensus = () => {
    if (!run) return;
    const done = run.order
      .map((pid) => run.cards[pid])
      .filter((c): c is CardState => !!c && c.status === 'done' && c.text.trim().length > 0 && c.participant !== 'consensus');
    if (done.length < 2) {
      toast(t('studio.consensus.needTwo'), 'warn');
      return;
    }
    const first = done[0];
    const runId = run.requestId;
    const prevReq = participantReqRef.current.get('consensus');
    if (prevReq) abortRequest(prevReq);
    const reqId = `retry_${runId}_consensus_${++retrySeqRef.current}`;
    const info: RetryInfo = { runRequestId: runId, participant: 'consensus', label: t('studio.consensus.label'), stage: 'consensus' };
    retryMapRef.current.set(reqId, info);
    activeRetryIdsRef.current.add(reqId);
    participantReqRef.current.set('consensus', reqId);
    const consensusPrompt = buildConsensusPrompt(run.prompt, done.map((c) => ({ label: c.label || c.providerName, text: c.text })));
    setRun((prev) => {
      if (!prev || prev.requestId !== runId) return prev;
      const existing = prev.cards['consensus'];
      const card: CardState = existing
        ? { ...existing, status: 'pending', text: '', error: undefined, switchNote: undefined, providerId: first.providerId, providerName: first.providerName, model: first.model, stage: 'consensus', label: t('studio.consensus.label') }
        : { participant: 'consensus', stage: 'consensus', label: t('studio.consensus.label'), providerId: first.providerId, providerName: first.providerName, model: first.model, text: '', status: 'pending' };
      return {
        ...prev,
        cards: { ...prev.cards, consensus: card },
        order: prev.order.includes('consensus') ? prev.order : [...prev.order, 'consensus'],
        stageTitles: { ...prev.stageTitles, consensus: t('studio.consensus.title') },
      };
    });
    const request = buildRetryRequest({ requestId: reqId, prompt: consensusPrompt, card: { providerId: first.providerId, model: first.model } });
    toast(t('studio.consensus.started'), 'info');
    void dispatchRaw('chat.start', { request }).catch((err) => {
      retryMapRef.current.delete(reqId);
      activeRetryIdsRef.current.delete(reqId);
      toast(extractErrorMessage(err), 'error');
    });
  };

  /** Apply a saved multi-model preset: mode, participants, system prompt, thinking depth, knowledge & MCP toggles. */
  const applyPreset = (preset: ModelPreset) => {
    setMode(preset.mode);
    const ids = preset.targets.map((tgt) => tgt.providerId);
    if (preset.mode === 'review') {
      const draftTarget = preset.draft || preset.targets[0];
      if (draftTarget) setDraftId(draftTarget.providerId);
      setReviewerIds((preset.reviewers || []).map((r) => r.providerId));
      if (preset.reviser) setReviserId(preset.reviser.providerId);
    } else if (preset.mode === 'relay') {
      setRelayChain(ids);
    } else {
      setSelected(ids);
      if (preset.host) setHostId(preset.host.providerId);
    }
    setSystemPrompt(preset.systemPrompt || '');
    if (preset.temperature !== undefined) setTemperature(String(preset.temperature));
    if (preset.maxTokens !== undefined && preset.maxTokens !== null) setMaxTokens(String(preset.maxTokens));
    setRunOptions((prev) => ({
      ...prev,
      presetId: preset.id,
      thinking: preset.thinking,
      thinkingExtraJson: preset.thinkingExtraJson || '',
      knowledgeCollectionIds: preset.knowledgeCollectionIds || [],
      mcpToolIds: preset.mcpToolIds || [],
    }));
    toast(t('studio.preset.applied', { name: preset.name }), 'success');
  };

  /** Save the current mode + participant selection + run options as a reusable preset. */
  const savePreset = async (name: string): Promise<boolean> => {
    const targets = mode === 'review' ? (draftId ? [{ providerId: draftId }] : []) : mode === 'relay' ? relayChain.map((id) => ({ providerId: id })) : selected.map((id) => ({ providerId: id }));
    if (targets.length === 0) {
      toast(t('studio.preset.needTargets'), 'warn');
      return false;
    }
    const res = await act<{ preset: ModelPreset }>('modelPreset.save', {
      preset: {
        name,
        mode,
        targets,
        ...(mode === 'discussion' && hostId ? { host: { providerId: hostId } } : {}),
        ...(mode === 'review' && (draftId || reviewerIds.length > 0 || reviserId)
          ? {
              ...(draftId ? { draft: { providerId: draftId } } : {}),
              reviewers: reviewerIds.map((id) => ({ providerId: id })),
              ...(reviserId ? { reviser: { providerId: reviserId } } : {}),
            }
          : {}),
        systemPrompt,
        thinking: runOptions.thinking,
        thinkingExtraJson: runOptions.thinkingExtraJson.trim() || undefined,
        knowledgeCollectionIds: runOptions.knowledgeCollectionIds,
        mcpToolIds: runOptions.mcpToolIds,
        ...(temperature !== '' ? { temperature: Number(temperature) } : {}),
        ...(maxTokens !== '' ? { maxTokens: Number(maxTokens) } : {}),
      },
    });
    if (!res?.preset) return false;
    setRunOptions((prev) => ({ ...prev, presetId: res.preset.id }));
    return true;
  };

  const addAttachmentFiles = async (files: FileList | null) => {
    const list = Array.from(files || []);
    if (list.length === 0) return;
    let images = attachments.filter((a) => a.kind === 'image').length;
    let docs = attachments.filter((a) => a.kind === 'text').length;
    const next = [...attachments];
    for (const f of list) {
      if (f.type.startsWith('image/')) {
        if (images >= ATTACHMENT_LIMITS.maxImages) {
          toast(t('studio.attach.tooManyImages', { n: ATTACHMENT_LIMITS.maxImages }), 'warn');
          break;
        }
        const dataUrl = await new Promise<string>((resolve) => {
          const fr = new FileReader();
          fr.onload = () => resolve(String(fr.result || ''));
          fr.onerror = () => resolve('');
          fr.readAsDataURL(f);
        });
        const res = createImageAttachment(f.name, dataUrl);
        if (!res.ok || !res.attachment) {
          toast(res.error || t('studio.attach.invalid'), 'error');
          continue;
        }
        next.push(res.attachment);
        images++;
      } else if (isTextDocument(f.name, f.type) || /^(image|application|video)\//i.test(f.type) || !f.type) {
        // v0.4: strict path — magic bytes decide the real type; unsupported formats are blocked with a reason.
        const bytes = new Uint8Array(await f.arrayBuffer().catch(() => new ArrayBuffer(0)));
        if (bytes.length === 0) {
          toast(t('studio.attach.emptyFile', { name: f.name }), 'warn');
          continue;
        }
        const strict = createAttachmentFromBytes(f.name, bytes, f.type);
        if (!strict.ok || !strict.attachment) {
          toast(strict.error || t('studio.attach.invalid'), 'error');
          continue;
        }
        if (strict.attachment.kind === 'text') {
          if (docs >= ATTACHMENT_LIMITS.maxTextDocs) {
            toast(t('studio.attach.tooManyDocs', { n: ATTACHMENT_LIMITS.maxTextDocs }), 'warn');
            break;
          }
          next.push(strict.attachment);
          docs++;
        } else {
          if (images >= ATTACHMENT_LIMITS.maxImages) {
            toast(t('studio.attach.tooManyImages', { n: ATTACHMENT_LIMITS.maxImages }), 'warn');
            break;
          }
          next.push(strict.attachment);
          images++;
        }
      } else if (isTextDocument(f.name, f.type)) {
        if (docs >= ATTACHMENT_LIMITS.maxTextDocs) {
          toast(t('studio.attach.tooManyDocs', { n: ATTACHMENT_LIMITS.maxTextDocs }), 'warn');
          break;
        }
        const text = await f.text().catch(() => '');
        const res = createTextAttachment(f.name, f.type || 'text/plain', text);
        if (!res.ok || !res.attachment) {
          toast(res.error || t('studio.attach.invalid'), 'error');
          continue;
        }
        next.push(res.attachment);
        docs++;
      } else {
        toast(t('studio.attach.unsupported', { name: f.name }), 'warn');
      }
    }
    setAttachments(next);
  };

  const saveRating = async (card: CardState, patch: Partial<Pick<AnswerRating, 'stars' | 'favorite' | 'tags'>>) => {
    if (!run) return;
    const key = `${card.participant}`;
    setRatingBusy(key);
    try {
      await act('rating.save', {
        rating: {
          runId: run.requestId,
          participant: card.participant,
          providerId: card.providerId,
          providerName: card.providerName,
          model: card.model,
          stage: card.stage,
          label: card.label,
          mode: run.mode,
          prompt: run.prompt,
          text: card.text,
          ...patch,
        },
      });
    } finally {
      setRatingBusy('');
    }
  };

  const stop = async () => {
    if (!run) return;
    // Abort the main request AND every in-flight retry/consensus stream.
    for (const id of activeRetryIdsRef.current) abortRequest(id);
    activeRetryIdsRef.current.clear();
    retryMapRef.current.clear();
    participantReqRef.current.clear();
    try {
      await dispatchRaw('chat.abort', { requestId: run.requestId });
    } catch {
      /* ignore */
    }
  };

  const copyReport = async () => {
    if (!run) return;
    try {
      await props.bridge.clipboardWrite(buildReport(run, t, lang, state.ratings));
      toast(t('studio.report.copied'), 'success');
    } catch (err) {
      toast(extractErrorMessage(err), 'error');
    }
  };

  const downloadReport = async () => {
    if (!run) return;
    const md = buildReport(run, t, lang, state.ratings);
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `agentdeck-report-${Date.now()}.md`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1500);
    toast(t('studio.report.exported', { file: a.download }), 'success');
  };

  const copyCard = async (c: CardState) => {
    try {
      await props.bridge.clipboardWrite(c.text);
      toast(t('app.toast.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  const saveCardToNote = async (c: CardState) => {
    const title = `${t(`studio.stage.${c.stage}`)} · ${c.label}`;
    const res = await act('note.save', { note: { title, content: c.text, source: c.label } });
    if (res) toast(t('studio.card.savedNote', { title }), 'success');
  };

  const selectTemplate = (tplId: string) => {
    const tpl = state.templates.find((x) => x.id === tplId);
    if (!tpl) return;
    setPrompt((prev) => {
      if (!prev.trim()) return tpl.content;
      if (tpl.content.includes('{{input}}')) return tpl.content.split('{{input}}').join(prev.trim());
      return `${tpl.content}\n\n${prev.trim()}`;
    });
  };

  const cards = run ? run.order.map((pid) => run.cards[pid]).filter(Boolean) : [];

  // group cards by consecutive stage for sectioned rendering
  const sections = useMemo(() => {
    const out: Array<{ stage: string; cards: CardState[] }> = [];
    for (const c of cards) {
      const last = out[out.length - 1];
      if (last && last.stage === c.stage) last.cards.push(c);
      else out.push({ stage: c.stage, cards: [c] });
    }
    return out;
  }, [cards]);

  const needsSelected = mode === 'broadcast' || mode === 'discussion';
  const canSend = prompt.trim().length > 0 && providers.length > 0;

  return (
    <div>
      <div className="mode-grid">
        {MODES.map((m) => (
          <button key={m.id} className={`mode-card ${mode === m.id ? 'active' : ''}`} onClick={() => setMode(m.id)}>
            <div className="mtitle">
              {m.icon} {t(`studio.mode.${m.id}.name`)}
            </div>
            <div className="mdesc">{t(`studio.mode.${m.id}.desc`)}</div>
          </button>
        ))}
      </div>

      <StudioRunOptions
        state={state}
        t={t}
        lang={lang}
        act={act}
        toast={toast}
        value={runOptions}
        onChange={setRunOptions}
        onApplyPreset={(preset) => applyPreset(preset)}
        onSavePreset={(name) => savePreset(name)}
      />

      {providers.length === 0 ? (
        <div className="empty" style={{ marginBottom: 14 }}>
          <div className="empty-emoji">🔌</div>
          <h3>{t('endpoints.empty.title')}</h3>
          <p>{t('studio.participants.empty')}</p>
          <button className="btn primary" onClick={props.goEndpoints}>
            ＋ {t('endpoints.add')}
          </button>
        </div>
      ) : (
        <div className="card card-pad mb12">
          {needsSelected && (
            <>
              <div className="row between wrap mb8">
                <span className="label">{t(mode === 'broadcast' ? 'studio.participants.broadcast' : 'studio.participants.discussion')}</span>
                <span className="hint">{t('studio.participants.selected', { n: selected.length })}</span>
              </div>
              <div className="participants mb12">
                {providers.map((p) => {
                  const idx = selected.indexOf(p.id);
                  const cooling = !!p.cooldownUntil && Date.parse(p.cooldownUntil) > Date.now();
                  return (
                    <button key={p.id} type="button" className={`pchip ${idx >= 0 ? 'selected' : ''}`} onClick={() => toggleSelected(p.id)} title={p.baseUrl}>
                      <span className="dot" style={{ background: p.color || '#64748b' }} />
                      {p.name} <span className="muted small">{p.model || '—'}</span>
                      {idx >= 0 && <span className="order">{idx + 1}</span>}
                      {cooling && <span title={t('quota.cooldownActive')}>❄</span>}
                    </button>
                  );
                })}
              </div>
              {mode === 'discussion' && (
                <div className="field">
                  <span className="label">{t('studio.participants.host')}</span>
                  <select className="input small-select" value={hostId} onChange={(e) => setHostId(e.target.value)}>
                    <option value="">{t('studio.participants.hostAuto')}</option>
                    {(selected.length > 0 ? selected.map((id) => providerById(id)).filter(Boolean) : providers).map((p) => (
                      <option key={(p as ApiProvider).id} value={(p as ApiProvider).id}>
                        {(p as ApiProvider).name} · {(p as ApiProvider).model}
                      </option>
                    ))}
                  </select>
                </div>
              )}
            </>
          )}

          {mode === 'review' && (
            <>
              <div className="field">
                <span className="label">{t('studio.participants.reviewDraft')}</span>
                <div className="participants">
                  {providers.map((p) => (
                    <button key={p.id} type="button" className={`pchip ${draftId === p.id ? 'selected' : ''}`} onClick={() => setDraftId(p.id)}>
                      <span className="dot" style={{ background: p.color || '#64748b' }} />
                      {p.name} <span className="muted small">{p.model || '—'}</span>
                    </button>
                  ))}
                </div>
              </div>
              <div className="field">
                <span className="label">{t('studio.participants.reviewReviewers')}</span>
                <div className="participants">
                  {providers.map((p) => {
                    const idx = reviewerIds.indexOf(p.id);
                    const isDraft = p.id === draftId;
                    return (
                      <button
                        key={p.id}
                        type="button"
                        className={`pchip ${idx >= 0 ? 'selected' : ''} ${isDraft ? 'disabled' : ''}`}
                        onClick={() => !isDraft && toggleReviewer(p.id)}
                        title={isDraft ? t('studio.participants.reviewSameAsDraft') : p.model}
                      >
                        <span className="dot" style={{ background: p.color || '#64748b' }} />
                        {p.name} <span className="muted small">{p.model || '—'}</span>
                        {idx >= 0 && <span className="order">{idx + 1}</span>}
                      </button>
                    );
                  })}
                </div>
              </div>
              <div className="field">
                <span className="label">{t('studio.participants.reviewReviser')}</span>
                <select className="input small-select" value={reviserId} onChange={(e) => setReviserId(e.target.value)}>
                  <option value="">{t('studio.participants.reviewSameAsDraft')}</option>
                  {providers.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} · {p.model}
                    </option>
                  ))}
                </select>
              </div>
            </>
          )}

          {mode === 'relay' && (
            <>
              <div className="row between wrap mb8">
                <span className="label">{t('studio.participants.relay')}</span>
                <span className="hint">{t('studio.participants.inChain', { n: relayChain.length })}</span>
              </div>
              <div className="participants mb8">
                {providers.map((p) => (
                  <button key={p.id} type="button" className="pchip" onClick={() => addRelay(p.id)}>
                    ＋ <span className="dot" style={{ background: p.color || '#64748b' }} />
                    {p.name} <span className="muted small">{p.model || '—'}</span>
                  </button>
                ))}
              </div>
              <div className="chain-list">
                {relayChain.length === 0 && <div className="hint">{t('studio.relay.empty')}</div>}
                {relayChain.map((id, idx) => (
                  <div key={`${id}-${idx}`} className="chain-item">
                    <span className="order badge accent">{idx + 1}</span>
                    <span className="grow">{labelOf(id)}</span>
                    <button className="btn small ghost" disabled={idx === 0} onClick={() => moveRelay(idx, -1)} title={t('studio.relay.up')}>
                      ↑
                    </button>
                    <button className="btn small ghost" disabled={idx === relayChain.length - 1} onClick={() => moveRelay(idx, 1)} title={t('studio.relay.down')}>
                      ↓
                    </button>
                    <button className="btn small ghost danger" onClick={() => setRelayChain((prev) => prev.filter((_, i) => i !== idx))} title={t('studio.relay.remove')}>
                      ✕
                    </button>
                  </div>
                ))}
              </div>
            </>
          )}
        </div>
      )}

      <div className="prompt-area">
        <div className="row between wrap mb8">
          <span className="label">{t('studio.prompt.label')}</span>
          <div className="row">
            <select
              className="input small-select"
              value=""
              onChange={(e) => {
                if (e.target.value) selectTemplate(e.target.value);
              }}
            >
              <option value="">📝 {t('studio.prompt.useTemplate')}</option>
              {state.templates.map((tpl) => (
                <option key={tpl.id} value={tpl.id}>
                  {lang === 'en' && tpl.nameEn ? tpl.nameEn : tpl.name}
                </option>
              ))}
            </select>
            <button className="btn small ghost" onClick={() => setShowAdvanced((v) => !v)}>
              ⚙️ {t('studio.prompt.advanced')}
            </button>
          </div>
        </div>
        <textarea className="input" rows={4} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder={t('studio.prompt.placeholder')} disabled={running} />
        {prompt.includes('{{input}}') && <div className="hint mt8" style={{ color: 'var(--warn)' }}>💡 {t('studio.prompt.replaceHint')}</div>}

        {/* v0.3: multimodal attachments */}
        <div className="attach-bar mt8">
          <label className="btn small">
            📎 {t('studio.attach.add')}
            <input
              type="file"
              multiple
              accept="image/png,image/jpeg,image/webp,image/gif,.txt,.md,.markdown,.json,.csv,.tsv,.log,.yaml,.yml,.xml,text/*"
              style={{ display: 'none' }}
              disabled={running}
              onChange={(e) => {
                void addAttachmentFiles(e.target.files);
                e.target.value = '';
              }}
            />
          </label>
          <span className="hint">{t('studio.attach.hint', { maxImages: ATTACHMENT_LIMITS.maxImages, maxMB: ATTACHMENT_LIMITS.maxImageBytes / 1024 / 1024 })}</span>
        </div>
        {attachments.length > 0 && (
          <div className="attach-list mt8">
            {attachments.map((a) => (
              <div key={a.id} className="attach-item">
                {a.kind === 'image' ? <img src={a.data} alt={a.name} className="attach-thumb" /> : <span className="attach-doc">📄</span>}
                <span className="attach-name" title={a.name}>{a.name}</span>
                <button className="btn small ghost danger" onClick={() => setAttachments((prev) => prev.filter((x) => x.id !== a.id))} title={t('common.delete')}>✕</button>
              </div>
            ))}
          </div>
        )}
        {attachments.some((a) => a.kind === 'image') && <div className="hint mt8">{t('studio.attach.visionNote')}</div>}

        {showAdvanced && (
          <div className="mt12">
            <div className="field">
              <span className="label">{t('studio.prompt.system')}</span>
              <textarea className="input" rows={2} value={systemPrompt} onChange={(e) => setSystemPrompt(e.target.value)} placeholder={t('studio.prompt.systemPlaceholder')} disabled={running} />
            </div>
            <div className="grid-2">
              <div className="field">
                <span className="label">{t('studio.prompt.temperature')}</span>
                <input className="input" type="number" step="0.1" min="0" max="2" value={temperature} onChange={(e) => setTemperature(e.target.value)} disabled={running} />
              </div>
              <div className="field">
                <span className="label">{t('studio.prompt.maxTokens')}</span>
                <input className="input" type="number" min="1" value={maxTokens} onChange={(e) => setMaxTokens(e.target.value)} disabled={running} />
              </div>
            </div>
          </div>
        )}

        <div className="row wrap mt8">
          {running ? (
            <button className="btn danger" onClick={() => void stop()}>
              ⏹ {t('studio.prompt.stop')}
            </button>
          ) : (
            <button className="btn primary" disabled={!canSend} onClick={() => void send()}>
              🚀 {t('studio.prompt.send')}
            </button>
          )}
          {running && (
            <span className="row muted small">
              <Spinner /> {t('studio.prompt.running')}
            </span>
          )}
          <span style={{ flex: 1 }} />
          {run && cards.length > 0 && !running && (
            <>
              <button className="btn small" onClick={() => void copyReport()}>
                📋 {t('studio.report.copy')}
              </button>
              <button className="btn small" onClick={() => void downloadReport()}>
                ⬇ {t('studio.report.download')}
              </button>
            </>
          )}
        </div>
      </div>

      {artifactFor && run && (
        <ArtifactPane
          text={run.cards[artifactFor]?.text || ''}
          title={run.cards[artifactFor]?.label || artifactFor}
          t={t}
          toast={toast}
          bridge={props.bridge}
          onClose={() => setArtifactFor('')}
        />
      )}
      <div ref={resultsRef}>
        {!run || cards.length === 0 ? (
          <div className="empty">
            <div className="empty-emoji">✨</div>
            <h3>{t('studio.result.empty.title')}</h3>
            <p>{t('studio.result.empty.desc')}</p>
          </div>
        ) : (
          <>
            {run.aborted && <div className="banner warn">⏹ {t('studio.aborted')}</div>}
            {run.citations && run.citations.length > 0 && (
              <div className="banner info" style={{ alignItems: 'flex-start' }}>
                <div>
                  <b>📚 {t('studio.citations.title', { n: run.citations.length })}</b>
                  <div className="small" style={{ marginTop: 4 }}>
                    {run.citations.map((c) => (
                      <span key={c.index} className="chip" style={{ marginRight: 6, marginTop: 4 }} title={c.snippet}>
                        [{c.index}] 《{c.docName}》· {c.collectionName}
                      </span>
                    ))}
                  </div>
                </div>
              </div>
            )}
            {(() => {
              const failedIds = failedCardParticipants(cards);
              const doneCount = cards.filter((c) => c.status === 'done' && c.text.trim().length > 0 && c.participant !== 'consensus').length;
              const retrying = cards.some((c) => c.status === 'pending' && !!participantReqRef.current.get(c.participant));
              return (
                <div className="row wrap mb8" style={{ gap: 8 }}>
                  {failedIds.length > 0 && (
                    <button className="btn small danger" disabled={retrying} onClick={() => retryCards(cards.filter((c) => c.status === 'error'))}>
                      🔁 {t('studio.retry.failed', { n: failedIds.length })}
                    </button>
                  )}
                  {doneCount >= 2 && (
                    <button className="btn small primary" onClick={summarizeConsensus}>
                      🧠 {t('studio.consensus.button')}
                    </button>
                  )}
                </div>
              );
            })()}
            {sections.map((sec, si) => {
              const isGrid = sec.stage === 'broadcast' || sec.stage === 'answers' || sec.stage === 'review';
              const multi = sec.stage === 'relay' || sec.stage === 'broadcast';
              const title = run.stageTitles[sec.stage] || t(`studio.stage.${sec.stage}`);
              return (
                <div key={`${sec.stage}-${si}`}>
                  {(sections.length > 1 || sec.stage !== 'broadcast') && (
                    <div className="stage-title">
                      {multi && sec.stage === 'relay' ? `${title} · #${si + 1}` : title}
                    </div>
                  )}
                  {isGrid ? (
                    <div className="answer-grid">
                      {sec.cards.map((c) => (
                        <AnswerCard
                          key={c.participant}
                          card={c}
                          t={t}
                          lang={lang}
                          rating={state.ratings.find((r) => r.runId === run.requestId && r.participant === c.participant)}
                          ratingBusy={ratingBusy === c.participant}
                          onRate={(patch) => void saveRating(c, patch)}
                          onRetry={c.providerId ? () => retryCards([c]) : undefined}
                          onCopy={() => void copyCard(c)}
                          onSaveNote={() => void saveCardToNote(c)}
                          onOpenArtifacts={() => setArtifactFor(c.participant)}
                        />
                      ))}
                    </div>
                  ) : (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                      {sec.cards.map((c) => (
                        <AnswerCard
                          key={c.participant}
                          card={c}
                          t={t}
                          lang={lang}
                          rating={state.ratings.find((r) => r.runId === run.requestId && r.participant === c.participant)}
                          ratingBusy={ratingBusy === c.participant}
                          onRate={(patch) => void saveRating(c, patch)}
                          onRetry={c.providerId ? () => retryCards([c]) : undefined}
                          onCopy={() => void copyCard(c)}
                          onSaveNote={() => void saveCardToNote(c)}
                          onOpenArtifacts={() => setArtifactFor(c.participant)}
                        />
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </>
        )}
      </div>
    </div>
  );
}

function AnswerCard(props: {
  card: CardState;
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  rating?: AnswerRating;
  ratingBusy?: boolean;
  onRate?: (patch: Partial<Pick<AnswerRating, 'stars' | 'favorite' | 'tags'>>) => void;
  onRetry?: () => void;
  onCopy: () => void;
  onSaveNote: () => void;
  onOpenArtifacts?: () => void;
}) {
  const { card: c, t } = props;
  const [showReasoning, setShowReasoning] = React.useState(false);
  const statusText =
    c.status === 'done' ? t('studio.card.done') : c.status === 'error' ? t('studio.card.error') : c.status === 'streaming' ? t('studio.card.streaming') : t('studio.card.pending');
  const statusCls = c.status === 'done' ? 'ok' : c.status === 'error' ? 'danger' : c.status === 'streaming' ? 'accent' : 'muted';
  const special = c.stage === 'summary' || c.stage === 'revise' || c.stage === 'draft';
  return (
    <div className={`answer-card ${c.status === 'error' ? 'error' : ''} ${special ? 'summary' : ''}`}>
      <div className="answer-head">
        <span className="who">{c.label || c.providerName}</span>
        {c.usage?.totalTokens ? <span className="badge muted">Tokens {c.usage.totalTokens}</span> : null}
        <span className="spacer" />
        <span className={`badge ${statusCls}`}>
          {c.status === 'streaming' && <Spinner />} {statusText}
        </span>
      </div>
      {c.status === 'error' && props.onRetry && (
        <div className="row mt8">
          <button className="btn small primary" onClick={props.onRetry} title={t('studio.retry.oneHint')}>
            🔁 {t('studio.retry.one')} · {c.model || c.providerName}
          </button>
        </div>
      )}
      {c.switchedFrom && <div className="switch-note">🔁 {t('studio.card.switched', { from: c.switchedFrom, to: c.providerName })}</div>}
      {c.switchNote && !c.switchedFrom && <div className="switch-note">🔁 {c.switchNote}</div>}
      {c.reasoningText && (
        <div className="reasoning-fold">
          <button className="btn small ghost" onClick={() => setShowReasoning((v) => !v)}>
            🧠 {showReasoning ? t('studio.reasoning.hide') : t('studio.reasoning.show')} ({c.reasoningText.length} {t('common.characters')})
          </button>
          {showReasoning && (
            <pre className="reasoning-body mono small">{c.reasoningText}</pre>
          )}
        </div>
      )}
      <div className="answer-body markdown">
        {c.status === 'error' ? (
          <div style={{ color: 'var(--danger)' }}>⚠️ {c.error}</div>
        ) : c.text ? (
          <>
            <span dangerouslySetInnerHTML={{ __html: renderMarkdown(c.text) }} />
            {c.status === 'streaming' && <span className="cursor-blink" />}
          </>
        ) : (
          <span className="placeholder">{c.status === 'pending' ? t('studio.card.pending') + '…' : t('studio.card.streaming') + '…'}</span>
        )}
      </div>
      <div className="answer-foot">
        {c.ms !== undefined && <span>⏱ {formatMs(c.ms)}</span>}
        {typeof c.ttftMs === 'number' && <span>· {t('studio.card.ttft')} {formatMs(c.ttftMs)}</span>}
        {typeof c.tps === 'number' && (
          <span title={c.tpsSource === 'usage' ? t('studio.card.tps.usage') : t('studio.card.tps.estimate')}>
            · {t('studio.card.tps')} {c.tps}
            {c.tpsSource === 'char_estimate' ? '*' : ''}
          </span>
        )}
        {c.tpsSource === 'char_estimate' && <span className="small muted" title={t('studio.card.tps.estimate')}>*{t('studio.card.tps.charEstimate')}</span>}
        {c.piiTotal ? <span title={t('studio.card.piiHint')}>· 🛡 {t('studio.card.pii', { n: c.piiTotal })}</span> : null}
        {c.route && (
          <span title={c.route.failoverReason || t('studio.card.route.hint')}>
            · 🛰 {c.route.strategy}
            {c.route.failoverOccurred ? ' 🔁' : ''}
            {c.route.sticky ? ' 🧷' : ''}
          </span>
        )}
        {c.chars !== undefined && <span>· {c.chars} {t('common.characters')}</span>}
        {c.usage?.promptTokens !== undefined && c.usage?.completionTokens !== undefined && (
          <span>
            · {t('studio.card.tokens', { n: c.usage.totalTokens ?? c.usage.promptTokens + c.usage.completionTokens })}
          </span>
        )}
        <span className="spacer" />
        {c.text && (
          <>
            <button className="btn small ghost" onClick={props.onCopy}>
              📋 {t('studio.card.copy')}
            </button>
            <button className="btn small ghost" onClick={props.onSaveNote}>
              📝 {t('studio.card.saveNote')}
            </button>
            {props.onOpenArtifacts && (
              <button className="btn small ghost" onClick={props.onOpenArtifacts} title={t('artifact.title')}>
                🧩 {t('artifact.open')}
              </button>
            )}
          </>
        )}
      </div>
      {c.status === 'done' && c.text && props.onRate && (
        <RatingBar rating={props.rating} busy={props.ratingBusy === true} t={t} onRate={props.onRate} />
      )}
    </div>
  );
}

/** v0.2: 1-5 stars + favorite + freeform tags saved in the local store. */
const QUICK_TAGS = ['准确', '简洁', '详细', '有幻觉', '跑题', '有用'];

function RatingBar(props: { rating?: AnswerRating; busy: boolean; t: ViewProps['t']; onRate: (patch: Partial<Pick<AnswerRating, 'stars' | 'favorite' | 'tags'>>) => void }) {
  const { rating, t, busy, onRate } = props;
  const [tagText, setTagText] = useState((rating?.tags || []).join(', '));
  useEffect(() => {
    setTagText((rating?.tags || []).join(', '));
  }, [rating?.id, rating?.tags.join(',')]);
  const tags = rating?.tags || [];
  const stars = rating?.stars || 0;
  const toggleTag = (tag: string) => {
    const next = tags.includes(tag) ? tags.filter((x) => x !== tag) : [...tags, tag];
    onRate({ tags: next });
  };
  const commitTags = () => {
    const next = tagText
      .split(/[,，]/)
      .map((x) => x.trim())
      .filter(Boolean);
    if (JSON.stringify(next) !== JSON.stringify(tags)) onRate({ tags: next });
  };
  return (
    <div className="rating-bar">
      <div className="rating-stars" aria-label={t('studio.rating.stars')}>
        {[1, 2, 3, 4, 5].map((n) => (
          <button
            key={n}
            className={`star-btn ${n <= stars ? 'on' : ''}`}
            disabled={busy}
            title={t('studio.rating.starN', { n })}
            onClick={() => onRate({ stars: stars === n ? 0 : n })}
          >
            {n <= stars ? '★' : '☆'}
          </button>
        ))}
        <span className="small muted">{stars > 0 ? `${stars}/5` : t('studio.rating.unrated')}</span>
        <button className={`btn small ghost ${rating?.favorite ? 'active' : ''}`} disabled={busy} onClick={() => onRate({ favorite: !(rating?.favorite === true) })}>
          {rating?.favorite ? '❤️' : '🤍'} {t('studio.rating.favorite')}
        </button>
      </div>
      <div className="rating-tags">
        {QUICK_TAGS.map((tg) => (
          <button key={tg} className={`chip-btn ${tags.includes(tg) ? 'on' : ''}`} disabled={busy} onClick={() => toggleTag(tg)}>
            {tg}
          </button>
        ))}
        <input
          className="input rating-tag-input"
          value={tagText}
          disabled={busy}
          placeholder={t('studio.rating.tagsPlaceholder')}
          onChange={(e) => setTagText(e.target.value)}
          onBlur={commitTags}
          onKeyDown={(e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              commitTags();
            }
          }}
        />
      </div>
    </div>
  );
}

/** v0.2: Saved / Leaderboard panel — searchable favorites + per-model average rating. */
function SavedPanel(props: {
  ratings: AnswerRating[];
  t: ViewProps['t'];
  lang: ViewProps['lang'];
  act: ViewProps['act'];
  toast: ViewProps['toast'];
  bridge: ViewProps['bridge'];
}) {
  const { ratings, t, lang, act, toast, bridge } = props;
  const [search, setSearch] = useState('');
  const [favOnly, setFavOnly] = useState(false);
  const [tagFilter, setTagFilter] = useState('');
  const [expanded, setExpanded] = useState<string>('');

  const allTags = useMemo(() => {
    const m = new Map<string, number>();
    for (const r of ratings) for (const tg of r.tags) m.set(tg, (m.get(tg) || 0) + 1);
    return [...m.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([tg, n]) => ({ tg, n }));
  }, [ratings]);
  const leaderboard = useMemo(() => buildLeaderboard(ratings), [ratings]);
  const q = search.trim().toLowerCase();
  const filtered = ratings.filter((r) => {
    if (favOnly && !r.favorite) return false;
    if (tagFilter && !r.tags.includes(tagFilter)) return false;
    if (!q) return true;
    return [r.model, r.providerName, r.label, r.text, r.prompt, ...r.tags].join('\n').toLowerCase().includes(q);
  });

  const toggleFav = async (r: AnswerRating) => {
    await act('rating.toggleFavorite', { id: r.id, favorite: !r.favorite });
  };
  const remove = async (r: AnswerRating) => {
    if (!window.confirm(t('studio.saved.deleteConfirm'))) return;
    await act('rating.delete', { id: r.id });
  };
  const copyText = async (r: AnswerRating) => {
    try {
      await bridge.clipboardWrite(r.text);
      toast(t('app.toast.copied'), 'success');
    } catch {
      toast(t('common.copyFailed'), 'error');
    }
  };

  return (
    <div>
      <div className="card card-pad mb12">
        <div className="card-title">🏆 {t('studio.saved.leaderboard')}</div>
        <div className="hint mb8">{t('studio.saved.leaderboardHint')}</div>
        {leaderboard.length === 0 ? (
          <div className="hint">{t('studio.saved.empty')}</div>
        ) : (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>{t('studio.saved.model')}</th>
                  <th>{t('studio.saved.avgStars')}</th>
                  <th>{t('studio.saved.ratedCount')}</th>
                  <th>{t('studio.saved.favorites')}</th>
                  <th>{t('studio.saved.topTags')}</th>
                </tr>
              </thead>
              <tbody>
                {leaderboard.map((row, i) => (
                  <tr key={row.model}>
                    <td>{i + 1}</td>
                    <td className="mono">{row.model}<div className="small muted">{row.providerNames.join(' · ')}</div></td>
                    <td>{row.avgStars !== null ? `⭐ ${row.avgStars}` : '—'}</td>
                    <td>{row.ratedCount}</td>
                    <td>{row.favoriteCount}</td>
                    <td>{row.topTags.map((x) => `${x.tag}(${x.count})`).join(', ') || '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card card-pad">
        <div className="row between wrap mb8">
          <div className="card-title" style={{ marginBottom: 0 }}>⭐ {t('studio.saved.title')} ({filtered.length} / {ratings.length})</div>
          <label className="checkbox">
            <input type="checkbox" checked={favOnly} onChange={(e) => setFavOnly(e.target.checked)} />
            {t('studio.saved.favOnly')}
          </label>
        </div>
        <div className="row wrap mb8">
          <input className="input grow" style={{ minWidth: 220 }} value={search} onChange={(e) => setSearch(e.target.value)} placeholder={t('studio.saved.searchPlaceholder')} />
        </div>
        {allTags.length > 0 && (
          <div className="row wrap mb8" style={{ gap: 6 }}>
            <button className={`chip-btn ${tagFilter === '' ? 'on' : ''}`} onClick={() => setTagFilter('')}>{t('common.all')}</button>
            {allTags.map(({ tg, n }) => (
              <button key={tg} className={`chip-btn ${tagFilter === tg ? 'on' : ''}`} onClick={() => setTagFilter(tagFilter === tg ? '' : tg)}>
                #{tg} ({n})
              </button>
            ))}
          </div>
        )}
        {filtered.length === 0 ? (
          <div className="hint">{t('studio.saved.empty')}</div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
            {filtered.map((r) => (
              <div key={r.id} className="card card-pad" style={{ background: 'var(--panel-2)' }}>
                <div className="row between wrap">
                  <div>
                    <b>{r.label || r.providerName}</b> <span className="small muted mono">{r.model}</span>{' '}
                    <span className="badge muted">{r.mode}{r.stage ? ` / ${r.stage}` : ''}</span>{' '}
                    {r.stars > 0 && <span className="badge accent">⭐ {r.stars}/5</span>} {r.favorite && <span className="badge warn">❤️</span>}
                  </div>
                  <div className="row wrap" style={{ gap: 6 }}>
                    <button className="btn small ghost" onClick={() => void toggleFav(r)}>{r.favorite ? '❤️' : '🤍'} {t('studio.rating.favorite')}</button>
                    <button className="btn small ghost" onClick={() => void copyText(r)}>📋 {t('studio.card.copy')}</button>
                    <button className="btn small ghost" onClick={() => setExpanded(expanded === r.id ? '' : r.id)}>{expanded === r.id ? t('studio.saved.collapse') : t('studio.saved.expand')}</button>
                    <button className="btn small ghost danger" onClick={() => void remove(r)}>🗑</button>
                  </div>
                </div>
                <div className="small muted mt8">
                  {formatTime(r.updatedAt)} · {t('studio.saved.prompt')}: {(r.prompt || '').slice(0, 90)}{(r.prompt || '').length > 90 ? '…' : ''}
                </div>
                {r.tags.length > 0 && (
                  <div className="row wrap mt8" style={{ gap: 5 }}>
                    {r.tags.map((tg) => (
                      <span key={tg} className="chip">#{tg}</span>
                    ))}
                  </div>
                )}
                <div className="markdown mt8 small" style={{ maxHeight: expanded === r.id ? 'none' : 96, overflow: 'hidden' }}>
                  {expanded === r.id ? (
                    <span dangerouslySetInnerHTML={{ __html: renderMarkdown(r.text) }} />
                  ) : (
                    <span>{r.text.slice(0, 240)}{r.text.length > 240 ? '…' : ''}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
      <div className="hint mt8">{lang === 'en' ? 'Ratings are stored locally in your AgentDeck data file — never uploaded.' : '评分 / 标签 / 收藏仅保存在本机 AgentDeck 数据文件中，不会上传。'}</div>
    </div>
  );
}
