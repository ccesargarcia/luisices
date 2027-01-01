import { useCallback, useRef, useState } from 'react';

interface BannerRotationSettings {
  interval: number;
  autoPlay: boolean;
}

export function useCatalogBannerRotationDraft() {
  const [interval, setInterval] = useState(5);
  const [autoPlay, setAutoPlay] = useState(true);
  const hasLocalChanges = useRef(false);

  const updateInterval = useCallback((value: number) => {
    hasLocalChanges.current = true;
    setInterval(value);
  }, []);

  const updateAutoPlay = useCallback((value: boolean) => {
    hasLocalChanges.current = true;
    setAutoPlay(value);
  }, []);

  const hydrate = useCallback((settings: BannerRotationSettings) => {
    if (hasLocalChanges.current) return;
    setInterval(settings.interval);
    setAutoPlay(settings.autoPlay);
  }, []);

  const markPersisted = useCallback(() => {
    hasLocalChanges.current = false;
  }, []);

  return { interval, autoPlay, updateInterval, updateAutoPlay, hydrate, markPersisted };
}
