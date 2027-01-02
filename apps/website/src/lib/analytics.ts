export type SiteLang = 'zh' | 'en';

export type TrackedEvent = 'download_click' | 'webapp_click' | 'cli_copy' | 'github_click';

export function detectSystemLang(): SiteLang {
  try {
    const langs =
      typeof navigator !== 'undefined' && Array.isArray(navigator.languages) && navigator.languages.length
        ? navigator.languages
        : [typeof navigator !== 'undefined' ? navigator.language : 'zh'];
    for (const raw of langs) {
      if (!raw) continue;
      if (/^(?:zh|yue)(?:$|[-_])/i.test(raw)) return 'zh';
      return 'en';
    }
  } catch {
    // ignore
  }
  return 'zh';
}

export function getInitialLang(): SiteLang {
  if (typeof window === 'undefined') return 'zh';
  const params = new URLSearchParams(window.location.search);
  const ql = params.get('lang');
  if (ql === 'zh' || ql === 'en') return ql;
  if (window.location.pathname.startsWith('/en')) return 'en';
  const htmlInitial = document.documentElement.getAttribute('data-initial-lang');
  if (htmlInitial === 'en' || htmlInitial === 'zh') return htmlInitial;
  return 'zh';
}

export function persistLangPreference(lang: SiteLang): void {
  const sys = detectSystemLang();
  try {
    localStorage.setItem('silan_lang_v2', JSON.stringify({ v: lang, sys }));
  } catch {
    // ignore storage failures
  }
  try {
    document.cookie = `silan_lang_v2=${lang}.${sys}; path=/; max-age=31536000; SameSite=Lax`;
  } catch {
    // ignore cookie failures
  }
  if (typeof window !== 'undefined' && window.history && typeof window.history.replaceState === 'function') {
    const pathname = window.location.pathname.replace(/\/+$/, '') || '/';
    const isDownload =
      pathname === '/download' ||
      pathname === '/en/download' ||
      document.documentElement.getAttribute('data-initial-page') === 'download';
    const targetPath = isDownload
      ? lang === 'en'
        ? '/en/download'
        : '/download'
      : lang === 'en'
        ? '/en'
        : '/';
    if (window.location.pathname !== targetPath) {
      window.history.replaceState(null, '', `${targetPath}${window.location.search}${window.location.hash}`);
    }
  }
  document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
}

export function trackSiteEvent(event: TrackedEvent, target: string): void {
  try {
    const payload = JSON.stringify({
      event,
      path: typeof window !== 'undefined' ? window.location.pathname : '/',
      target,
    });
    if (typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      navigator.sendBeacon('/api/event', new Blob([payload], { type: 'application/json' }));
      return;
    }
    fetch('/api/event', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: payload,
      keepalive: true,
    }).catch(() => {});
  } catch {
    // never interrupt navigation
  }
}

export interface WaitlistResponse {
  ok: boolean;
  alreadyJoined?: boolean;
  error?: 'invalid_email' | 'rate_limited' | 'bad_request' | 'server_error' | 'network_error';
}

export async function submitWaitlistEmail(email: string, lang: SiteLang): Promise<WaitlistResponse> {
  try {
    const res = await fetch('/api/waitlist', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        email: email.trim(),
        lang,
        platforms: [],
        website: '',
      }),
    });
    const data = (await res.json().catch(() => ({}))) as WaitlistResponse;
    if (res.status === 429) {
      return { ok: false, error: 'rate_limited' };
    }
    if (!res.ok) {
      return { ok: false, error: data.error || 'bad_request' };
    }
    return { ok: Boolean(data.ok), alreadyJoined: Boolean(data.alreadyJoined) };
  } catch {
    return { ok: false, error: 'network_error' };
  }
}
