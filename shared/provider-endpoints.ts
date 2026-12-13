import type { ProviderConfig } from './types.js';

/** Editable presets, never a replacement for a configured gateway. */
export const PROVIDER_URLS = {
  magpie: 'http://127.0.0.1:3425/v1',
  openai: 'https://api.openai.com/v1',
  deepseek: 'https://api.deepseek.com/v1',
  ollama: 'http://127.0.0.1:11434',
  deepl: 'https://api-free.deepl.com/v2/translate',
  google: 'https://translation.googleapis.com/language/translate/v2',
} as const;
export const DEFAULT_MODELS = {
  openai: 'gpt-4o-mini', deepseek: 'deepseek-chat', ollama: 'qwen2.5:7b', magpie: '',
  deepl: 'deepl', google: 'google', echo: 'echo',
} as const;

export type HttpProvider = keyof typeof PROVIDER_URLS;
export function isHttpProvider(id: string): id is HttpProvider {
  return Object.hasOwn(PROVIDER_URLS, id);
}

export function providerAddress(id: HttpProvider, config: ProviderConfig): string {
  const endpoint = id === 'deepl' || id === 'google' ? config.endpoint : undefined;
  return endpoint ?? config.baseUrl ?? PROVIDER_URLS[id];
}

const CREDENTIAL_PARAM = /^(?:key|api[-_]?key|access[-_]?token|token|auth(?:orization)?|password|secret|signature|sig|x-api-key)$/i;
export function providerUrl(raw: string): URL | undefined {
  if (typeof raw !== 'string' || !/^https?:\/\//i.test(raw.trim())) return;
  try {
    const url = new URL(raw.trim());
    if (url.username || url.password || url.hash || [...url.searchParams.keys()].some(key => CREDENTIAL_PARAM.test(key))) return;
    return url;
  } catch {
    return;
  }
}

/** Run during editing, before debounced model lookup can use the draft. */
export function editProviderAddress(id: string, current: ProviderConfig, value: string): ProviderConfig {
  const field = id === 'deepl' || id === 'google' ? 'endpoint' : 'baseUrl';
  const url = providerUrl(value);
  const previous = providerUrl(current[field] ?? '');
  const retain = url && url.origin === (current.apiKeyOrigin ?? previous?.origin);
  const routeChanged = url?.origin !== previous?.origin || url?.pathname !== previous?.pathname;
  return {
    [field]: value,
    ...(!retain && current.apiKey ? { apiKey: '', apiKeyOrigin: undefined } : {}),
    ...(routeChanged && (id === 'openai' || id === 'deepseek') && current.api === 'responses' ? { api: 'chat-completions' } : {}),
  };
}

export function editProviderKey(current: ProviderConfig, apiKey: string): ProviderConfig {
  const origin = providerUrl(current.endpoint ?? current.baseUrl ?? '')?.origin;
  return { apiKey, apiKeyOrigin: apiKey.trim() ? (origin ?? '') : undefined };
}
