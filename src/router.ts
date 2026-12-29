import { useEffect, useState } from 'react';

export type AppRoute = 'slicin' | 'keyin' | 'about';

function parseHashRoute(): AppRoute {
  if (typeof window === 'undefined') return 'slicin';
  const raw = window.location.hash.replace(/^#\/?/, '').trim().toLowerCase();
  if (raw === 'keyin' || raw.startsWith('keyin/')) return 'keyin';
  if (raw === 'about' || raw.startsWith('about/')) return 'about';
  return 'slicin';
}

export function navigateTo(route: AppRoute): void {
  if (typeof window === 'undefined') return;
  const targetHash = route === 'slicin' ? '#/' : `#/${route}`;
  if (window.location.hash !== targetHash) {
    window.location.hash = targetHash;
  }
}

export function useAppRoute(): AppRoute {
  const [route, setRoute] = useState<AppRoute>(() => parseHashRoute());

  useEffect(() => {
    const onHashChange = () => setRoute(parseHashRoute());
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    document.title = route === 'about' ? 'about · slicin' : route;
  }, [route]);

  return route;
}
