import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  type ReactNode,
} from 'react';
import type {
  DesktopCapabilities,
  P2FTransport,
  QuotaWarning,
  StorageAdapter,
} from '@p2f/types';
import { createHttpTransport } from './httpTransport.js';
import {
  createDesktopCapabilities,
  createTauriTransport,
  isTauriEnvironment,
} from './tauriTransport.js';
import { createLocalStorageAdapter } from './localStorageAdapter.js';
import { createTauriStorageAdapter } from './tauriStorageAdapter.js';
import { useAppStore } from '../stores/appStore.js';

export interface PlatformContextValue {
  transport: P2FTransport;
  storage: StorageAdapter;
  desktop: DesktopCapabilities;
}

const PlatformContext = createContext<PlatformContextValue | null>(null);
const loadedFontUrls = new Set<string>();

export interface PlatformProviderProps {
  children: ReactNode;
  transport?: P2FTransport;
  storage?: StorageAdapter;
  desktop?: DesktopCapabilities;
}

export function PlatformProvider({
  children,
  transport: customTransport,
  storage: customStorage,
  desktop: customDesktop,
}: PlatformProviderProps) {
  const setQuotaWarning = useAppStore((s) => s.setQuotaWarning);
  const setQuotaBreakdown = useAppStore((s) => s.setQuotaBreakdown);

  const value = useMemo<PlatformContextValue>(() => {
    const isTauri = isTauriEnvironment();
    const transport =
      customTransport ?? (isTauri ? createTauriTransport() : createHttpTransport());
    const storage =
      customStorage ??
      (isTauri ? createTauriStorageAdapter() : createLocalStorageAdapter());
    const desktop = customDesktop ?? createDesktopCapabilities();
    return { transport, storage, desktop };
  }, [customTransport, customStorage, customDesktop]);

  useEffect(() => {
    void value.storage.getQuotaBreakdown().then(setQuotaBreakdown).catch(() => {});
    const unsub = value.storage.onQuotaWarning?.((warning: QuotaWarning) => {
      setQuotaWarning(warning);
      setQuotaBreakdown(warning.breakdown);
    });
    return () => {
      unsub?.();
    };
  }, [value.storage, setQuotaBreakdown, setQuotaWarning]);

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const style = document.documentElement.style;
    const hdrLeft = value.transport.assetUrl('/assets/header-double-unique-left.webp');
    const hdrMid = value.transport.assetUrl('/assets/header-double-unique-middle.webp');
    const hdrRight = value.transport.assetUrl('/assets/header-double-unique-right.webp');
    const sep = value.transport.assetUrl('/assets/seperator-unique.webp');
    if (hdrLeft) style.setProperty('--p2f-uc-hdr-left', `url("${hdrLeft}")`);
    if (hdrMid) style.setProperty('--p2f-uc-hdr-mid', `url("${hdrMid}")`);
    if (hdrRight) style.setProperty('--p2f-uc-hdr-right', `url("${hdrRight}")`);
    if (sep) style.setProperty('--p2f-uc-sep', `url("${sep}")`);

    const fontUrl = value.transport.assetUrl('/assets/fontin-smallcaps-webfont.woff');
    if (
      fontUrl &&
      typeof FontFace !== 'undefined' &&
      document.fonts &&
      typeof document.fonts.add === 'function' &&
      !loadedFontUrls.has(fontUrl)
    ) {
      loadedFontUrls.add(fontUrl);
      try {
        const face = new FontFace('FoundryFontin', `url("${fontUrl}") format("woff")`, {
          display: 'swap',
        });
        void face
          .load()
          .then((loaded) => {
            document.fonts.add(loaded);
          })
          .catch(() => {
            loadedFontUrls.delete(fontUrl);
          });
      } catch {
        loadedFontUrls.delete(fontUrl);
      }
    }
  }, [value.transport]);

  return (
    <PlatformContext.Provider value={value}>{children}</PlatformContext.Provider>
  );
}

export function usePlatform(): PlatformContextValue {
  const ctx = useContext(PlatformContext);
  if (!ctx) {
    throw new Error('usePlatform must be used within a PlatformProvider.');
  }
  return ctx;
}
