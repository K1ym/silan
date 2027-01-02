import { useEffect, useState } from 'react';
import { SILAN_COPY } from './data/silanSiteCopy';
import { SilanNav } from './components/SilanNav';
import { SilanHero } from './components/SilanHero';
import { SilanWorkspace } from './components/SilanWorkspace';
import { SilanCobaltAndClosing } from './components/SilanCobaltAndClosing';
import { SilanDownloadPage } from './components/SilanDownloadPage';
import { getInitialLang, persistLangPreference, type SiteLang } from './lib/analytics';

function detectIsDownloadPage(): boolean {
  if (typeof window === 'undefined') return false;
  const pathname = window.location.pathname.replace(/\/+$/, '');
  if (pathname === '/download' || pathname === '/en/download') return true;
  return document.documentElement.getAttribute('data-initial-page') === 'download';
}

export function App() {
  const [lang, setLang] = useState<SiteLang>(() => getInitialLang());
  const [isDownloadPage] = useState<boolean>(() => detectIsDownloadPage());
  const copy = SILAN_COPY[lang];
  const activeTitle = isDownloadPage ? copy.downloadPage.pageTitle : copy.pageTitle;

  useEffect(() => {
    document.title = activeTitle;
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [activeTitle, lang]);

  const handleToggleLang = () => {
    const next: SiteLang = lang === 'zh' ? 'en' : 'zh';
    setLang(next);
    persistLangPreference(next);
  };

  return (
    <div className="sl-root">
      <SilanNav
        copy={copy}
        lang={lang}
        onToggleLang={handleToggleLang}
        isDownloadPage={isDownloadPage}
      />
      <main>
        {isDownloadPage ? (
          <SilanDownloadPage copy={copy} lang={lang} onToggleLang={handleToggleLang} />
        ) : (
          <>
            <SilanHero copy={copy} lang={lang} />
            <SilanWorkspace copy={copy} lang={lang} />
            <SilanCobaltAndClosing copy={copy} lang={lang} onToggleLang={handleToggleLang} />
          </>
        )}
      </main>
    </div>
  );
}

export default App;
