import type { ModelCli } from '@/lib/contracts';
import type { MessageKey } from '@/lib/i18n/messages';

export interface ConnectionInfo {
  name: MessageKey;
  summary: MessageKey;
  help: MessageKey;
  url: string;
  tone: 'teal' | 'orange' | 'blue' | 'indigo' | 'neutral' | 'amber';
  mark: string;
}

export const clients = {
  codex: {
    name: 'settings.models.codex.name',
    summary: 'settings.models.codex.summary',
    help: 'settings.models.codex.help',
    url: 'https://developers.openai.com/codex/auth/',
    tone: 'teal',
    mark: '>_',
  },
  claude: {
    name: 'settings.models.claude.name',
    summary: 'settings.models.claude.summary',
    help: 'settings.models.claude.help',
    url: 'https://code.claude.com/docs/en/legal-and-compliance',
    tone: 'orange',
    mark: '✳',
  },
  agy: {
    name: 'settings.models.agy.name',
    summary: 'settings.models.agy.summary',
    help: 'settings.models.agy.help',
    url: 'https://antigravity.google/docs/plans/',
    tone: 'blue',
    mark: 'A',
  },
  copilot: {
    name: 'settings.models.copilot.name',
    summary: 'settings.models.copilot.summary',
    help: 'settings.models.copilot.help',
    url: 'https://docs.github.com/en/copilot/how-tos/copilot-cli/set-up-copilot-cli/authenticate-copilot-cli',
    tone: 'neutral',
    mark: 'GH',
  },
  kimi: {
    name: 'settings.models.kimi.name',
    summary: 'settings.models.kimi.summary',
    help: 'settings.models.kimi.help',
    url: 'https://www.kimi.com/help/kimi-code/membership-guide',
    tone: 'blue',
    mark: 'K',
  },
  vibe: {
    name: 'settings.models.vibe.name',
    summary: 'settings.models.vibe.summary',
    help: 'settings.models.vibe.help',
    url: 'https://docs.mistral.ai/vibe/code/cli',
    tone: 'orange',
    mark: 'M',
  },
  qwen: {
    name: 'settings.models.qwencli.name',
    summary: 'settings.models.qwencli.summary',
    help: 'settings.models.qwencli.help',
    url: 'https://help.aliyun.com/zh/model-studio/qwen-code',
    tone: 'indigo',
    mark: 'Q',
  },
  opencode: {
    name: 'settings.models.opencode.name',
    summary: 'settings.models.opencode.summary',
    help: 'settings.models.opencode.help',
    url: 'https://opencode.ai/docs/console/go/',
    tone: 'neutral',
    mark: 'O',
  },
} satisfies Record<ModelCli, ConnectionInfo>;

export const codingPlans: { info: ConnectionInfo; tools: ModelCli[] }[] = [
  {
    info: {
      name: 'settings.models.glmplan.name',
      summary: 'settings.models.glmplan.summary',
      help: 'settings.models.glmplan.help',
      url: 'https://docs.z.ai/devpack/overview',
      tone: 'blue',
      mark: 'GL',
    },
    tools: ['claude', 'opencode'],
  },
  {
    info: {
      name: 'settings.models.miniplan.name',
      summary: 'settings.models.miniplan.summary',
      help: 'settings.models.miniplan.help',
      url: 'https://platform.minimax.io/docs/api-reference/api-overview',
      tone: 'orange',
      mark: 'M',
    },
    tools: ['claude'],
  },
  {
    info: {
      name: 'settings.models.aliplan.name',
      summary: 'settings.models.aliplan.summary',
      help: 'settings.models.aliplan.help',
      url: 'https://www.alibabacloud.com/help/en/model-studio/coding-plan',
      tone: 'indigo',
      mark: 'Q',
    },
    tools: ['claude', 'qwen', 'opencode'],
  },
  {
    info: {
      name: 'settings.models.arkplan.name',
      summary: 'settings.models.arkplan.summary',
      help: 'settings.models.arkplan.help',
      url: 'https://docs.volcengine.com/docs/ark/coding-plan-personal-faq',
      tone: 'blue',
      mark: 'D',
    },
    tools: ['claude', 'opencode'],
  },
  {
    info: {
      name: 'settings.models.tencentplan.name',
      summary: 'settings.models.tencentplan.summary',
      help: 'settings.models.tencentplan.help',
      url: 'https://cloud.tencent.com/document/product/1823/130092',
      tone: 'teal',
      mark: 'T',
    },
    tools: ['claude'],
  },
];

export const oauthGuides = [
  {
    name: 'settings.models.googlecloud.name',
    summary: 'settings.models.googlecloud.summary',
    help: 'settings.models.googlecloud.help',
    url: 'https://docs.cloud.google.com/vertex-ai/generative-ai/docs/start/gcp-auth',
    tone: 'blue',
    mark: 'G',
    billing: 'settings.models.metered',
  },
  {
    name: 'settings.models.openrouter.name',
    summary: 'settings.models.openrouter.summary',
    help: 'settings.models.openrouter.help',
    url: 'https://openrouter.ai/docs/guides/overview/auth/oauth',
    tone: 'indigo',
    mark: 'OR',
    billing: 'settings.models.metered',
  },
  {
    name: 'settings.models.hf.name',
    summary: 'settings.models.hf.summary',
    help: 'settings.models.hf.help',
    url: 'https://huggingface.co/docs/hub/oauth',
    tone: 'amber',
    mark: 'HF',
    billing: 'settings.models.hfCredit',
  },
] as const;

export const apiCatalog = [
  {
    name: 'settings.models.api.openai',
    summary: 'settings.models.api.openai.models',
    provider: 'openai',
    tone: 'teal',
    mark: 'O',
    url: 'https://developers.openai.com/api/docs/quickstart/',
  },
  {
    name: 'settings.models.api.anthropic',
    summary: 'settings.models.api.anthropic.models',
    provider: 'anthropic',
    tone: 'orange',
    mark: 'A',
    url: 'https://platform.claude.com/docs/en/get-started',
  },
  {
    name: 'settings.models.api.gemini',
    summary: 'settings.models.api.gemini.models',
    provider: 'google',
    tone: 'blue',
    mark: 'G',
    url: 'https://ai.google.dev/gemini-api/docs/quickstart',
  },
  {
    name: 'settings.models.api.deepseek',
    summary: 'settings.models.api.deepseek.models',
    provider: 'deepseek',
    tone: 'blue',
    mark: 'D',
    url: 'https://api-docs.deepseek.com/',
  },
  {
    name: 'settings.models.api.qwen',
    summary: 'settings.models.api.qwen.models',
    provider: 'openai-compatible',
    tone: 'indigo',
    mark: 'Q',
    url: 'https://help.aliyun.com/zh/model-studio/compatibility-of-openai-with-dashscope',
  },
  {
    name: 'settings.models.api.zhipu',
    summary: 'settings.models.api.zhipu.models',
    provider: 'openai-compatible',
    tone: 'blue',
    mark: 'Z',
    url: 'https://docs.bigmodel.cn/cn/guide/develop/openai/introduction',
  },
  {
    name: 'settings.models.api.moonshot',
    summary: 'settings.models.api.moonshot.models',
    provider: 'openai-compatible',
    tone: 'neutral',
    mark: 'K',
    url: 'https://platform.moonshot.cn/docs/overview',
  },
  {
    name: 'settings.models.api.minimax',
    summary: 'settings.models.api.minimax.models',
    provider: 'openai-compatible',
    tone: 'orange',
    mark: 'M',
    url: 'https://platform.minimaxi.com/docs/api-reference/text-openai-api',
  },
  {
    name: 'settings.models.api.ark',
    summary: 'settings.models.api.ark.models',
    provider: 'openai-compatible',
    tone: 'blue',
    mark: 'D',
    url: 'https://www.volcengine.com/docs/82379/1330626',
  },
  {
    name: 'settings.models.api.tencent',
    summary: 'settings.models.api.tencent.models',
    provider: 'openai-compatible',
    tone: 'teal',
    mark: 'T',
    url: 'https://cloud.tencent.com/document/product/1729/111007',
  },
  {
    name: 'settings.models.api.baidu',
    summary: 'settings.models.api.baidu.models',
    provider: 'openai-compatible',
    tone: 'blue',
    mark: 'B',
    url: 'https://cloud.baidu.com/doc/qianfan-api/s/wmwbl48n4?tab=guide',
  },
  {
    name: 'settings.models.api.xai',
    summary: 'settings.models.api.xai.models',
    provider: 'xai',
    tone: 'neutral',
    mark: 'x',
    url: 'https://docs.x.ai/developers/quickstart',
  },
  {
    name: 'settings.models.api.mistral',
    summary: 'settings.models.api.mistral.models',
    provider: 'mistral',
    tone: 'orange',
    mark: 'M',
    url: 'https://docs.mistral.ai/inference/quickstarts/send-your-first-request',
  },
  {
    name: 'settings.models.api.cohere',
    summary: 'settings.models.api.cohere.models',
    provider: 'openai-compatible',
    tone: 'teal',
    mark: 'C',
    url: 'https://docs.cohere.com/docs/compatibility-api',
  },
  {
    name: 'settings.models.api.perplexity',
    summary: 'settings.models.api.perplexity.models',
    provider: 'openai-compatible',
    tone: 'teal',
    mark: 'P',
    url: 'https://docs.perplexity.ai/docs/agent-api/migrate-from-sonar/overview',
  },
  {
    name: 'settings.models.api.routerapi',
    summary: 'settings.models.api.routerapi.models',
    provider: 'openai-compatible',
    tone: 'indigo',
    mark: 'OR',
    url: 'https://openrouter.ai/docs/quickstart',
  },
  {
    name: 'settings.models.api.hfapi',
    summary: 'settings.models.api.hfapi.models',
    provider: 'openai-compatible',
    tone: 'amber',
    mark: 'HF',
    url: 'https://huggingface.co/docs/inference-providers/index',
  },
  {
    name: 'settings.models.api.compatible',
    summary: 'settings.models.api.compatible.models',
    provider: 'openai-compatible',
    tone: 'neutral',
    mark: '＋',
    url: '',
  },
] as const;
