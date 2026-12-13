import type { LiteApi } from '@shared/types';

declare global {
  interface Window {
    lite: LiteApi;
  }
}

export const api: LiteApi = window.lite;
