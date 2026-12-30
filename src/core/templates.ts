import type { PromptTemplate } from './types';
import { nowIso, shortId } from './util';

const BASE_TS = '2026-01-01T00:00:00.000Z';

interface BuiltinSeed {
  id: string;
  name: string;
  nameEn: string;
  description: string;
  descriptionEn: string;
  category: string;
  content: string;
}

const SEEDS: BuiltinSeed[] = [
  {
    id: 'tpl_price_guard',
    name: '比价排雷',
    nameEn: 'Price & Pitfall Check',
    description: '对比价格与隐藏成本，列出消费陷阱和避坑清单',
    descriptionEn: 'Compare prices, hidden costs and consumer traps',
    category: '消费决策',
    content:
      '你是精明的消费顾问。请帮我对比以下商品/服务的价格与隐藏成本，列出常见「雷点」（虚假原价、捆绑收费、自动续费、参数虚标等），给出购买建议与可执行的避坑清单：\n\n{{input}}',
  },
  {
    id: 'tpl_code_review',
    name: '代码评审',
    nameEn: 'Code Review',
    description: '从正确性、安全、可读性、性能与测试角度评审代码',
    descriptionEn: 'Review code for correctness, security, readability, performance and tests',
    category: '研发',
    content:
      '请作为资深工程师评审以下代码：先指出正确性与安全风险，再给出可读性、性能与测试方面的改进建议，最后提供修改后的完整代码：\n\n{{input}}',
  },
  {
    id: 'tpl_translate_polish',
    name: '翻译润色',
    nameEn: 'Translate & Polish',
    description: '自然地道地翻译并润色，附调整说明',
    descriptionEn: 'Translate and polish naturally, with notes on changes',
    category: '写作',
    content:
      '请将以下内容翻译并润色为自然、地道、符合目标语境的表达，保留专有名词；先给出译文，再用 3 条要点说明你做的调整：\n\n{{input}}',
  },
  {
    id: 'tpl_brainstorm',
    name: '头脑风暴',
    nameEn: 'Brainstorm',
    description: '围绕主题给出多个不重复的想法并排序',
    descriptionEn: 'Generate ranked, non-duplicate ideas around a topic',
    category: '创意',
    content:
      '请围绕以下主题进行头脑风暴：给出至少 10 个不重复的想法，按「可行性 × 价值」排序，并挑出 3 个最值得立刻尝试的方案说明第一步怎么做：\n\n{{input}}',
  },
  {
    id: 'tpl_doc_summary',
    name: '文档总结',
    nameEn: 'Document Summary',
    description: '提炼结论、关键数据、行动项与待确认问题',
    descriptionEn: 'Extract conclusions, key data, action items and open questions',
    category: '办公',
    content:
      '请总结以下文档：用 5 句话给出核心结论，列出关键数据与行动项（谁、做什么、何时），并标注 3 个仍需确认的问题：\n\n{{input}}',
  },
];

export function buildBuiltinTemplates(): PromptTemplate[] {
  return SEEDS.map((s) => ({
    id: s.id,
    name: s.name,
    nameEn: s.nameEn,
    description: s.description,
    descriptionEn: s.descriptionEn,
    category: s.category,
    content: s.content,
    builtin: true,
    createdAt: BASE_TS,
    updatedAt: BASE_TS,
  }));
}

export function newCustomTemplate(input: { name: string; description?: string; category?: string; content: string }): PromptTemplate {
  const ts = nowIso();
  return {
    id: `tpl_${shortId()}`,
    name: input.name.trim() || '未命名模板',
    description: input.description || '',
    category: input.category || '自定义',
    content: input.content,
    builtin: false,
    createdAt: ts,
    updatedAt: ts,
  };
}

/** Fill {{input}} (or append when missing). Extra variables are ignored safely. */
export function renderTemplate(content: string, vars: { input?: string } = {}): string {
  const input = vars.input ?? '';
  if (content.includes('{{input}}')) return content.split('{{input}}').join(input);
  if (!input) return content;
  return `${content}\n\n${input}`;
}
