/** Only the development launcher may opt in to the fixed loopback Vite server. */
export const DEV_ORIGIN = 'http://localhost:5273';

export function devServerUrl(env: NodeJS.ProcessEnv, isPackaged: boolean): string | undefined {
  if (isPackaged !== false || env.NODE_ENV !== 'development') return;
  const url = env.VITE_DEV_SERVER_URL;
  if (url === DEV_ORIGIN || url === DEV_ORIGIN + '/') return DEV_ORIGIN;
}

export function isDevPage(url: URL): boolean {
  return url.protocol === 'http:' && url.origin === DEV_ORIGIN && !url.username && !url.password;
}
