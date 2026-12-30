import { useEffect, useState } from 'react';
import { SILAN_COPY } from './data/silanSiteCopy';
import { SilanNav } from './components/SilanNav';
import { SilanHero } from './components/SilanHero';
import { SilanWorkspace } from './components/SilanWorkspace';
import { SilanCobaltAndClosing } from './components/SilanCobaltAndClosing';
import { getInitialLang, persistLangPreference, type SiteLang } from './lib/analytics';

export function App() {
  const [lang, setLang] = useState<SiteLang>(() => getInitialLang());
  const copy = SILAN_COPY[lang];

  useEffect(() => {
    document.title = copy.pageTitle;
    document.documentElement.lang = lang === 'en' ? 'en' : 'zh-CN';
  }, [copy.pageTitle, lang]);

  const handleToggleLang = () => {
    const next: SiteLang = lang === 'zh' ? 'en' : 'zh';
    setLang(next);
    persistLangPreference(next);
  };

  return (
    <div className="sl-root">
      <SilanNav copy={copy} lang={lang} onToggleLang={handleToggleLang} />
      <main>
        <SilanHero copy={copy} lang={lang} />
        <SilanWorkspace copy={copy} lang={lang} />
        <SilanCobaltAndClosing copy={copy} lang={lang} onToggleLang={handleToggleLang} />
      </main>
    </div>
  );
}

export default App;
