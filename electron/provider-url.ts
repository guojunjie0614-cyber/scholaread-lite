import type { ProviderConfig } from '../shared/types.js';
import { PROVIDER_URLS, providerAddress, providerUrl } from '../shared/provider-endpoints.js';

const ENDPOINT_SUFFIX = /(?:\/chat\/completions|\/completions|\/responses|\/models)+$/i;
const OLLAMA_SUFFIX = /(?:\/api\/chat|\/api\/tags|\/v1\/chat\/completions|\/v1\/models|\/models|\/v1)+$/i;
const probedBaseUrls = new Map<string, string>();

function checkedUrl(raw: string, label: string): URL {
  const url = providerUrl(raw);
  if (!url) throw new Error(`${label}地址必须是有效的 HTTP(S) 地址，不得包含账号、密钥或片段`);
  return url;
}

function normalizedBase(url: URL, path: string): string {
  // Do not append path segments after the query or strip slashes in a query value.
  return url.origin + path.replace(/\/+$/, '') + url.search;
}

export function requestUrl(base: string, suffix: string): string {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/+$/, '') + '/' + suffix;
  return url.href;
}

export function magpieBaseUrl(value: string): string {
  const url = checkedUrl(value, 'Magpie 网关');
  return normalizedBase(url, url.pathname.replace(/\/+$/, '').replace(ENDPOINT_SUFFIX, '') || '/v1');
}

export function ollamaBaseUrl(raw = ''): string {
  const url = checkedUrl(raw.trim() || PROVIDER_URLS.ollama, 'Ollama 接口');
  return normalizedBase(url, url.pathname.replace(/\/+$/, '').replace(OLLAMA_SUFFIX, ''));
}

export function textEndpoint(provider: 'google' | 'deepl', config: ProviderConfig): string {
  const url = checkedUrl(providerAddress(provider, config), provider === 'google' ? 'Google 翻译' : 'DeepL');
  if (url.pathname === '/') url.pathname = new URL(PROVIDER_URLS[provider]).pathname;
  return url.href;
}

function probeKey(url: URL, preset: string): string {
  return JSON.stringify([preset, url.origin, url.search]);
}

/** Keep a bare-origin probe local to this provider and gateway tenant. */
export function pinProbedBaseUrl(base: string, preset: string): void {
  const url = new URL(base);
  probedBaseUrls.set(probeKey(url, preset), base);
}

/** An explicit path is authoritative. A bare gateway can implement either root or /v1. */
export function openaiCompatibleBaseCandidates(
  raw: string,
  fallback: string = PROVIDER_URLS.openai,
  label = 'OpenAI 兼容接口',
): string[] {
  const url = checkedUrl(raw.trim() || fallback, label);
  const supplied = url.pathname.replace(/\/+$/, '');
  const path = supplied.replace(ENDPOINT_SUFFIX, '');
  if (path) return [normalizedBase(url, path)];
  if (supplied) return [normalizedBase(url, url.origin === new URL(fallback).origin ? '/v1' : '')];
  const root = normalizedBase(url, '');
  const v1 = normalizedBase(url, '/v1');
  const pin = probedBaseUrls.get(probeKey(url, fallback));
  const local = /^(?:127\.0\.0\.1|localhost|\[::1\])$|\.(?:localhost|local)$/i.test(url.hostname);
  return pin === root || (!pin && local) ? [root, v1] : [v1, root];
}

export function openaiCompatibleBaseUrl(raw: string): string {
  return openaiCompatibleBaseCandidates(raw)[0];
}

/** Never persist the first guess for a custom host: discovery can change the order later. */
export function compatibleSettings(provider: 'openai' | 'deepseek', config: ProviderConfig): ProviderConfig {
  const preset = PROVIDER_URLS[provider];
  const url = checkedUrl(providerAddress(provider, config), provider === 'deepseek' ? 'DeepSeek 接口' : 'OpenAI 兼容接口');
  const path = url.pathname.replace(/\/+$/, '');
  // Keep an explicit root /chat/completions or /responses distinguishable from an unprobed bare host.
  const base = path.replace(ENDPOINT_SUFFIX, '') || (url.origin === new URL(preset).origin ? '/v1' : path);
  const api = /\/responses$/i.test(path) ? 'responses' : /\/chat\/completions$/i.test(path) ? 'chat-completions' : undefined;
  return { ...config, baseUrl: normalizedBase(url, base), ...(api ? { api } : {}) };
}

export function checkedKey(config: ProviderConfig, url: string): string {
  if (config.apiKeyOrigin !== undefined && config.apiKeyOrigin !== new URL(url).origin) {
    throw new Error('接口地址已更改，请重新输入 API Key');
  }
  return config.apiKey?.trim() ?? '';
}

/** Some gateways echo the request URL or authorization header in their error text. */
export function safeProviderError(message: string, apiKey?: string): string {
  const key = apiKey?.trim();
  if (key) {
    const escaped = new URLSearchParams({ key }).toString().slice(4);
    for (const value of new Set([key, encodeURIComponent(key), escaped])) {
      message = message.replaceAll(value, '[redacted]');
    }
  }
  return message.replace(/(?:Bearer|DeepL-Auth-Key)\s+[^\s"',}]+/gi, '[redacted]')
    .replace(/([?&](?:key|api[-_]?key|token|access[-_]?token)=)[^&\s"']+/gi, '$1[redacted]');
}
