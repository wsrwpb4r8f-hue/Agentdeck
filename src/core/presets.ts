import type { AutoSwitchStrategy, ImageChannel, PlatformPreset, TextProviderPresetId } from './types';

export const APP_NAME = 'AgentDeck';
export const APP_VERSION = '0.4.0';

/** Web AI platforms: each account gets its own persistent Electron session partition. */
export const PLATFORM_PRESETS: PlatformPreset[] = [
  {
    id: 'muse',
    name: 'Muse',
    nameEn: 'Muse · Meta',
    url: 'https://muse.ai',
    color: '#7c5cff',
    hosts: ['muse.ai', 'meta.com'],
    kind: 'web',
    note: 'Meta 系 AI，独立隔离登录',
    noteEn: 'Meta AI — isolated login',
  },
  {
    id: 'hark',
    name: 'Hark',
    nameEn: 'Hark',
    url: 'https://app.hark.com',
    color: '#ff8a3d',
    hosts: ['hark.com'],
    kind: 'web',
    note: '每日 / 每月双额度，支持 Google / Apple 登录',
    noteEn: 'Daily / monthly quota; Google / Apple sign-in',
  },
  {
    id: 'cue',
    name: 'Cue (Manus)',
    nameEn: 'Cue (Manus)',
    url: 'https://cue.im',
    color: '#20c997',
    hosts: ['cue.im', 'manus.im'],
    kind: 'web',
    note: 'Manus 推出的个人 AI Agent，积分制',
    noteEn: 'Personal AI agent by Manus — credit based',
  },
  {
    id: 'chatgpt',
    name: 'ChatGPT',
    nameEn: 'ChatGPT',
    url: 'https://chatgpt.com',
    color: '#10a37f',
    hosts: ['chatgpt.com', 'openai.com'],
    kind: 'web',
    note: '5 小时 / 周限额，手动记录更直观',
    noteEn: '5h / weekly limits — track manually',
  },
  {
    id: 'claude',
    name: 'Claude',
    nameEn: 'Claude',
    url: 'https://claude.ai',
    color: '#d97757',
    hosts: ['claude.ai', 'anthropic.com'],
    kind: 'web',
    note: 'Anthropic Claude 网页版',
    noteEn: 'Anthropic Claude web',
  },
  {
    id: 'gemini',
    name: 'Gemini',
    nameEn: 'Gemini',
    url: 'https://gemini.google.com',
    color: '#4285f4',
    hosts: ['gemini.google.com', 'google.com'],
    kind: 'web',
    note: 'Google 账号登录；被拦时可用 Cookie 导入',
    noteEn: 'Google sign-in; use cookie import if blocked',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    nameEn: 'DeepSeek',
    url: 'https://chat.deepseek.com',
    color: '#4d6bfe',
    hosts: ['deepseek.com'],
    kind: 'web',
    note: '网页版免费用，DeepThink 深度思考',
    noteEn: 'Free web chat with DeepThink',
  },
  {
    id: 'kimi',
    name: 'Kimi',
    nameEn: 'Kimi',
    url: 'https://www.kimi.com',
    color: '#6366f1',
    hosts: ['kimi.com', 'moonshot.cn'],
    kind: 'web',
    note: '月之暗面 Kimi 网页版',
    noteEn: 'Moonshot Kimi web',
  },
  {
    id: 'grok',
    name: 'Grok',
    nameEn: 'Grok',
    url: 'https://grok.com',
    color: '#94a3b8',
    hosts: ['grok.com', 'x.ai', 'x.com'],
    kind: 'web',
    note: 'xAI Grok 网页版',
    noteEn: 'xAI Grok web',
  },
  {
    id: 'doubao',
    name: '豆包',
    nameEn: 'Doubao',
    url: 'https://www.doubao.com/chat/',
    color: '#3b82f6',
    hosts: ['doubao.com'],
    kind: 'web',
    note: '字节豆包，手机号 / 扫码登录',
    noteEn: 'ByteDance Doubao — phone / QR login',
  },
  {
    id: 'perplexity',
    name: 'Perplexity',
    nameEn: 'Perplexity',
    url: 'https://www.perplexity.ai',
    color: '#20b8cd',
    hosts: ['perplexity.ai'],
    kind: 'web',
    note: 'AI 搜索，Pro 有每日额度',
    noteEn: 'AI search — daily Pro quota',
  },
];

export const CUSTOM_PLATFORM_ID = 'custom';

export function getPlatformPreset(id: string): PlatformPreset | undefined {
  return PLATFORM_PRESETS.find((p) => p.id === id);
}

export function platformDisplayName(platformId: string, fallback?: string, lang: 'zh' | 'en' = 'zh'): string {
  const p = getPlatformPreset(platformId);
  if (p) return lang === 'en' ? p.nameEn : p.name;
  return fallback || (lang === 'en' ? 'Custom site' : '自定义 AI 网址');
}

export interface TextProviderPreset {
  id: TextProviderPresetId;
  name: string;
  nameEn: string;
  baseUrl: string;
  model: string;
  keyless?: boolean;
  freeTier?: boolean;
  color: string;
  hint: string;
  hintEn: string;
}

export const TEXT_PROVIDER_PRESETS: TextProviderPreset[] = [
  {
    id: 'openai',
    name: 'OpenAI',
    nameEn: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
    color: '#10a37f',
    hint: '官方 API，按量计费；模型名可随时修改',
    hintEn: 'Official API, pay per token',
  },
  {
    id: 'deepseek',
    name: 'DeepSeek',
    nameEn: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    color: '#4d6bfe',
    hint: 'OpenAI 兼容；支持「查询余额」半自动查看账户余额',
    hintEn: 'OpenAI-compatible; supports semi-auto balance query',
  },
  {
    id: 'anthropic-gateway',
    name: 'Claude 兼容网关',
    nameEn: 'Claude-compatible gateway',
    baseUrl: 'https://your-gateway.example.com/v1',
    model: 'claude-sonnet-4',
    color: '#d97757',
    hint: '填写 One-API / New-API 等提供 OpenAI 兼容接口的 Claude 网关',
    hintEn: 'Any OpenAI-compatible gateway exposing Claude models',
  },
  {
    id: 'gemini',
    name: 'Gemini（OpenAI 兼容）',
    nameEn: 'Gemini (OpenAI-compatible)',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-2.5-flash',
    freeTier: true,
    color: '#4285f4',
    hint: 'Google AI Studio 提供免费层；具体额度与限制以平台实时规则为准',
    hintEn: 'Google AI Studio free tier; limits follow the provider’s live rules',
  },
  {
    id: 'kimi',
    name: 'Kimi（Moonshot）',
    nameEn: 'Kimi (Moonshot)',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'moonshot-v1-8k',
    color: '#6366f1',
    hint: 'OpenAI 兼容；支持「查询余额」半自动查看',
    hintEn: 'OpenAI-compatible; semi-auto balance query supported',
  },
  {
    id: 'openrouter',
    name: 'OpenRouter（含 :free 免费模型）',
    nameEn: 'OpenRouter (incl. :free models)',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-r1:free',
    freeTier: true,
    color: '#8b5cf6',
    hint: '模型名以 :free 结尾为免费模型；具体额度与限流以平台实时规则为准',
    hintEn: 'Models ending with :free are free; limits follow the provider’s live rules',
  },
  {
    id: 'siliconflow',
    name: 'SiliconFlow 硅基流动',
    nameEn: 'SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: '',
    freeTier: true,
    color: '#06b6d4',
    hint: '部分模型免费；填写控制台中的完整模型名。具体额度与限制以平台实时规则为准',
    hintEn: 'Some models are free; enter the exact model name from the console',
  },
  {
    id: 'ollama',
    name: 'Ollama（本地）',
    nameEn: 'Ollama (local)',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'llama3.2',
    keyless: true,
    color: '#a3a3a3',
    hint: '本机模型，无需 API Key',
    hintEn: 'Local model, no API key needed',
  },
  {
    id: 'custom',
    name: '自定义 OpenAI 兼容端点',
    nameEn: 'Custom OpenAI-compatible endpoint',
    baseUrl: '',
    model: '',
    color: '#64748b',
    hint: '任何提供 POST /chat/completions 的端点',
    hintEn: 'Any endpoint exposing POST /chat/completions',
  },
];

export function getTextProviderPreset(id: string): TextProviderPreset | undefined {
  return TEXT_PROVIDER_PRESETS.find((p) => p.id === id);
}

export interface ImageChannelPreset {
  id: string;
  name: string;
  nameEn: string;
  kind: ImageChannel['kind'];
  baseUrl: string;
  model: string;
  apiKey: string;
  freeTier?: boolean;
  hint: string;
  hintEn: string;
}

export const IMAGE_CHANNEL_PRESETS: ImageChannelPreset[] = [
  {
    id: 'pollinations',
    name: 'Pollinations · Flux（免费，无需 Key）',
    nameEn: 'Pollinations · Flux (free, no key)',
    kind: 'pollinations',
    baseUrl: 'https://image.pollinations.ai',
    model: 'flux',
    apiKey: '',
    freeTier: true,
    hint: '免费公网图像生成接口，无需 API Key；高峰期可能排队',
    hintEn: 'Free public image generation endpoint, no API key; may queue at peak times',
  },
  {
    id: 'openai-images',
    name: 'OpenAI Images（DALL·E / gpt-image）',
    nameEn: 'OpenAI Images (DALL·E / gpt-image)',
    kind: 'openai-images',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-image-1',
    apiKey: '',
    hint: 'POST /v1/images/generations；模型可改为 dall-e-3 或兼容网关模型',
    hintEn: 'POST /v1/images/generations; model can be dall-e-3 or gateway models',
  },
  {
    id: 'gemini-imagen',
    name: 'Gemini Imagen（Google AI）',
    nameEn: 'Gemini Imagen (Google AI)',
    kind: 'gemini-imagen',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
    model: 'imagen-3.0-generate-002',
    apiKey: '',
    hint: 'Imagen :predict 或 gemini-*-image :generateContent；Key 来自 Google AI Studio',
    hintEn: 'Imagen :predict or gemini-*-image :generateContent; key from Google AI Studio',
  },
  {
    id: 'siliconflow-images',
    name: 'SiliconFlow 生图（OpenAI 兼容）',
    nameEn: 'SiliconFlow Images (OpenAI-compatible)',
    kind: 'openai-images',
    baseUrl: 'https://api.siliconflow.cn/v1',
    model: '',
    apiKey: '',
    freeTier: true,
    hint: '填写控制台中的生图模型名（如 Kwai-Kolors 系列）。具体额度以平台实时规则为准',
    hintEn: 'Enter the exact image model name from the console. Limits follow the provider’s live rules',
  },
];

export const STRATEGY_LABELS: Record<AutoSwitchStrategy, { zh: string; en: string }> = {
  remaining_desc: { zh: '优先剩余最多', en: 'Most remaining first' },
  soonest_reset: { zh: '优先最快重置', en: 'Soonest reset first' },
  round_robin: { zh: '轮询均摊', en: 'Round robin' },
};
