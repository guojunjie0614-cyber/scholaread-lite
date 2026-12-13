import fs from 'node:fs';
import { paths } from './paths.js';
import type { DeepPartial, ProviderConfig, Settings } from '../shared/types.js';
import { magpieReasoningEffort } from './magpie.js';
import { compatibleSettings, magpieBaseUrl, ollamaBaseUrl, textEndpoint } from './provider-url.js';
import { DEFAULT_MODELS, PROVIDER_URLS, isHttpProvider, providerAddress, providerUrl, type HttpProvider } from '../shared/provider-endpoints.js';
import { REASONING_EFFORTS } from '../shared/model-reasoning.js';

const DEFAULTS: Settings = {
  targetLang: 'zh-CN',
  theme: 'auto',
  translate: {
    activeProvider: 'openai',
    concurrency: 4,
    providers: {
      magpie: { baseUrl: PROVIDER_URLS.magpie, model: '', temperature: 0.2 },
      openai: {
        baseUrl: PROVIDER_URLS.openai,
        apiKey: '',
        model: DEFAULT_MODELS.openai,
        temperature: 0.2,
      },
      deepseek: {
        baseUrl: PROVIDER_URLS.deepseek,
        apiKey: '',
        model: DEFAULT_MODELS.deepseek,
        temperature: 0.2,
      },
      ollama: { baseUrl: PROVIDER_URLS.ollama, model: DEFAULT_MODELS.ollama },
      deepl: { apiKey: '', endpoint: PROVIDER_URLS.deepl },
      google: { apiKey: '', endpoint: PROVIDER_URLS.google },
      echo: {},
    },
  },
  reading: { fontSize: 17, lineHeight: 1.85, maxWidth: 760, fontFamily: 'serif' },
  reflow: { keepFigures: true },
};

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function deepMerge<T>(base: T, patch: unknown): T {
  if (!isObject(base) || !isObject(patch)) return (patch === undefined ? base : patch) as T;
  const out: Record<string, unknown> = { ...base };
  for (const [key, value] of Object.entries(patch)) {
    if (value === undefined || key === '__proto__' || key === 'constructor' || key === 'prototype') continue;
    const current = out[key];
    out[key] = isObject(current) && isObject(value) ? deepMerge(current, value) : value;
  }
  return out as T;
}

// Translate legacy text-service baseUrl before defaults can mask it with endpoint.
function mergeSettings(base: Settings, patch: DeepPartial<Settings>): Settings {
  const input = structuredClone(patch);
  for (const id of ['deepl', 'google'] as const) {
    const config = input?.translate?.providers?.[id];
    if (config?.baseUrl !== undefined) {
      config.endpoint ??= config.baseUrl;
      delete config.baseUrl;
    }
  }
  return deepMerge(structuredClone(base), input);
}

function normalizeProvider(id: HttpProvider, draft: ProviderConfig, previous: ProviderConfig, change?: ProviderConfig): ProviderConfig {
  let config = { ...draft };
  if (id === 'deepl' || id === 'google') config.endpoint = textEndpoint(id, draft);
  else if (id === 'magpie') config.baseUrl = magpieBaseUrl(providerAddress(id, draft));
  else if (id === 'ollama') config.baseUrl = ollamaBaseUrl(providerAddress(id, draft));
  else {
    // A mode inferred from the previous route must not silently carry to a new host.
    const reset = change?.baseUrl !== undefined && change.api === undefined && previous.api === 'responses'
      && previous.baseUrl !== change.baseUrl;
    config = compatibleSettings(id, reset ? { ...draft, api: 'chat-completions' } : draft);
  }
  // A partial address patch must not inherit credentials from the previous origin.
  if (config.apiKey) {
    const origin = new URL(providerAddress(id, config)).origin;
    if (change?.apiKey && change.apiKeyOrigin === undefined && change.apiKey !== previous?.apiKey) {
      config.apiKeyOrigin = origin;
    }
    const inheritedAcrossOrigins = change?.apiKey === undefined && previous?.apiKeyOrigin !== origin;
    if (inheritedAcrossOrigins || config.apiKeyOrigin !== origin) config.apiKey = '';
  }
  if (!config.apiKey) delete config.apiKeyOrigin;
  return config;
}

function decodeSettings(text: string): Settings {
  const parsed: unknown = JSON.parse(text);
  if (!isObject(parsed) || ['reading', 'reflow', 'translate'].some(key => parsed[key] !== undefined && !isObject(parsed[key]))) {
    throw new Error('invalid settings document');
  }
  const providers = isObject(parsed.translate) ? parsed.translate.providers : undefined;
  if (providers !== undefined && (!isObject(providers) || Object.values(providers).some(value => !isObject(value)))) {
    throw new Error('invalid provider settings');
  }
  const raw = parsed as DeepPartial<Settings>;
  const result = mergeSettings(DEFAULTS, raw);
  for (const [id, saved] of Object.entries(result.translate.providers)) {
    if (!isHttpProvider(id) || !saved) continue;
    // Respect a complete /responses or /chat/completions URL on the very first read,
    // even if the previous application did not persist an explicit protocol field.
    const config = (id === 'openai' || id === 'deepseek') && providerUrl(providerAddress(id, saved))
      ? compatibleSettings(id, saved) : saved;
    result.translate.providers[id] = config;
    if (!config.apiKey) continue;
    // Older versions ignored Google's address and DeepL's baseUrl. A formerly inert
    // override must never receive a credential or a paper just because the app updated.
    const legacy = raw.translate?.providers?.[id];
    const oldAddress = id === 'google' ? PROVIDER_URLS.google : id === 'deepl'
      ? legacy?.endpoint ?? PROVIDER_URLS.deepl : legacy?.baseUrl ?? PROVIDER_URLS[id];
    const boundOrigin = config.apiKeyOrigin ?? providerUrl(oldAddress)?.origin;
    if (boundOrigin && boundOrigin === providerUrl(providerAddress(id, config))?.origin) {
      config.apiKeyOrigin = boundOrigin;
    } else {
      config.apiKey = '';
      delete config.apiKeyOrigin;
    }
  }
  return result;
}

let cache: Settings | null = null;
let readFailure: 'invalid' | 'unreadable' | undefined;

function loadSettings(): Settings {
  readFailure = undefined;
  let text: string;
  try {
    text = fs.readFileSync(paths.config(), 'utf8');
  } catch (error) {
    // Missing at first launch is expected. Other I/O failures say nothing about file contents.
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') readFailure = 'unreadable';
    return structuredClone(DEFAULTS);
  }
  try { return decodeSettings(text); }
  catch {
    readFailure = 'invalid';
    return structuredClone(DEFAULTS);
  }
}

export const settings = {
  get(): Settings {
    return cache ??= loadSettings();
  },

  set(patch: DeepPartial<Settings>): Settings {
    // Recheck an existing file before replacing it: it could have been damaged or
    // repaired since startup. Failed reads never replace a known good runtime snapshot.
    try {
      if (!cache || readFailure || fs.statSync(paths.config(), { throwIfNoEntry: false })?.isFile()) {
        const current = loadSettings();
        if (!readFailure) cache = current;
      }
    } catch { readFailure = 'unreadable'; }
    if (readFailure === 'invalid') throw new Error('config.json 内容无效，原文件未覆盖。请备份并修复配置文件后重试。');
    if (readFailure === 'unreadable') throw new Error('无法读取 config.json，原文件未覆盖。请检查文件位置与访问权限后重试。');
    const previous = settings.get();
    const next = mergeSettings(previous, patch);
    const active = next.translate.activeProvider;
    if (active !== 'echo' && !isHttpProvider(active)) throw new Error('请选择可用的翻译服务');
    if (!Number.isInteger(next.translate.concurrency) || next.translate.concurrency < 1 || next.translate.concurrency > 16) {
      throw new Error('翻译并发数必须是 1–16 的整数');
    }
    for (const [id, config] of Object.entries(next.translate.providers)) {
      if (!config || typeof config !== 'object') throw new Error('翻译服务配置无效');
      if (config.reasoningEffort !== undefined && !REASONING_EFFORTS.includes(config.reasoningEffort)) {
        throw new Error(`${id} 的思考程度无效，请重新选择`);
      }
      if (!isHttpProvider(id)) continue;
      const change = patch.translate?.providers?.[id];
      if (!change && id !== active) continue;
      if (!providerUrl(providerAddress(id, config))) throw new Error('请输入有效的 HTTP(S) 接口地址，不得包含账号、密钥或片段');
      next.translate.providers[id] = normalizeProvider(id, config, previous.translate.providers[id], change);
    }
    if (active === 'magpie') {
      const config = next.translate.providers.magpie;
      if (typeof config?.model !== 'string' || !config.model.trim()) throw new Error('请先获取并选择 Magpie 模型');
      magpieReasoningEffort(config);
      config.model = config.model.trim();
    }
    const tmp = `${paths.config()}.tmp`;
    try {
      fs.writeFileSync(tmp, JSON.stringify(next, null, 2), { mode: 0o600 });
      fs.renameSync(tmp, paths.config());
    } catch (error) {
      throw Object.assign(new Error('无法保存本机设置。请检查目录权限和可用空间，原设置未更改。'), {
        code: (error as NodeJS.ErrnoException).code,
      });
    }
    cache = next;
    try {
      fs.chmodSync(paths.config(), 0o600);
    } catch {
      /* 忽略不支持 chmod 的文件系统 */
    }
    return next;
  },

  providers() {
    return [
      {
        id: 'magpie',
        label: 'Magpie 网关',
        needsKey: false,
        needsBaseUrl: true,
        hint: '连接本机 Magpie，直接选择网关已启用的模型，无需另外填写 API Key',
      },
      {
        id: 'openai',
        label: 'OpenAI 兼容接口',
        needsKey: true,
        needsBaseUrl: true,
        defaultModel: DEFAULT_MODELS.openai,
        hint: '任何兼容 /chat/completions 的服务都可用（OpenAI、SiliconFlow、Azure 网关、vLLM…）',
      },
      {
        id: 'deepseek',
        label: 'DeepSeek',
        needsKey: true,
        needsBaseUrl: true,
        defaultModel: DEFAULT_MODELS.deepseek,
        hint: PROVIDER_URLS.deepseek,
      },
      {
        id: 'ollama',
        label: '本地 Ollama',
        needsKey: false,
        needsBaseUrl: true,
        defaultModel: DEFAULT_MODELS.ollama,
        hint: '完全离线，需先 `ollama pull qwen2.5:7b`',
      },
      {
        id: 'deepl',
        label: 'DeepL',
        needsKey: true,
        needsBaseUrl: false,
        hint: '免费额度用 api-free.deepl.com，付费版改 api.deepl.com',
      },
      {
        id: 'google',
        label: 'Google 翻译',
        needsKey: true,
        needsBaseUrl: false,
        hint: '需要启用 Cloud Translation API 的 key',
      },
      {
        id: 'echo',
        label: 'Echo（调试用，不联网）',
        needsKey: false,
        needsBaseUrl: false,
        hint: '原样回显，用于验证排版与缓存',
      },
    ];
  },
};

export { DEFAULTS };
