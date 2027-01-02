import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import type { SilanSiteCopy } from '../data/silanSiteCopy';
import { trackSiteEvent, type SiteLang } from '../lib/analytics';

interface SilanNavProps {
  copy: SilanSiteCopy;
  lang: SiteLang;
  onToggleLang: () => void;
  isDownloadPage?: boolean;
}

export function SilanNav({ copy, lang, onToggleLang, isDownloadPage = false }: SilanNavProps) {
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => {
      setScrolled(window.scrollY > 40);
    };
    onScroll();
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!menuOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menuOpen]);

  const homeHref = lang === 'en' ? '/en' : '/';

  const jumpToScene = (idx: number) => {
    setMenuOpen(false);
    if (isDownloadPage) {
      window.location.href = homeHref;
      return;
    }
    window.dispatchEvent(new CustomEvent('silan:jump-scene', { detail: idx }));
  };

  const navItems =
    lang === 'zh'
      ? [
          { idx: 0, label: '桌面' },
          { idx: 1, label: '边界' },
          { idx: 2, label: '记忆' },
        ]
      : [
          { idx: 0, label: 'Desk' },
          { idx: 1, label: 'Boundaries' },
          { idx: 2, label: 'Memory' },
        ];

  const downloadHref = lang === 'en' ? '/en/download' : '/download';
  const brandHref = isDownloadPage ? homeHref : '#top';

  return (
    <header className={`sl-nav${scrolled || menuOpen || isDownloadPage ? ' is-scrolled' : ''}`}>
      <div className="sl-nav-inner">
        <nav className="sl-nav-left" aria-label={lang === 'zh' ? '主导航' : 'Primary navigation'}>
          {isDownloadPage ? (
            <a href={homeHref} className="sl-nav-link">
              {lang === 'zh' ? '返回首页' : 'Back to Home'}
            </a>
          ) : (
            navItems.map((item) => (
              <button
                key={item.label}
                type="button"
                className="sl-nav-link"
                onClick={() => jumpToScene(item.idx)}
              >
                {item.label}
              </button>
            ))
          )}
        </nav>

        <a
          href={brandHref}
          className="sl-nav-brand"
          aria-label="Silan"
          onClick={() => setMenuOpen(false)}
        >
          <img
            src="/brand/silan-logo-mono.svg"
            alt=""
            width={18}
            height={18}
            className="sl-nav-logo"
          />
          <span>SILAN</span>
        </a>

        <div className="sl-nav-right">
          <button
            type="button"
            className="sl-nav-lang"
            onClick={onToggleLang}
            aria-label={lang === 'zh' ? 'Switch to English' : '切换至中文'}
          >
            {lang === 'zh' ? 'EN' : '中文'}
          </button>
          <a
            href="https://app.silan.io"
            target="_blank"
            rel="noopener noreferrer"
            className="sl-nav-webapp"
            onClick={() => trackSiteEvent('webapp_click', 'nav')}
          >
            {copy.nav.openWeb}
          </a>
          <button
            type="button"
            className="sl-nav-menu-btn"
            aria-label={copy.nav.menuLabel}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((prev) => !prev)}
          >
            {menuOpen ? <X size={20} strokeWidth={1.6} /> : <Menu size={20} strokeWidth={1.6} />}
          </button>
        </div>
      </div>

      {menuOpen && (
        <div className="sl-mobile-drawer">
          <nav className="sl-mobile-links" aria-label={lang === 'zh' ? '移动端导航' : 'Mobile navigation'}>
            {navItems.map((item) => (
              <button key={item.label} type="button" onClick={() => jumpToScene(item.idx)}>
                {item.label}
              </button>
            ))}
            <a href="#surfaces" onClick={() => setMenuOpen(false)}>
              {copy.nav.surfaces}
            </a>
            <a
              href={downloadHref}
              onClick={() => {
                trackSiteEvent('download_click', 'mobile_nav');
                setMenuOpen(false);
              }}
            >
              {copy.nav.download}
            </a>
            <a
              href="https://app.silan.io"
              target="_blank"
              rel="noopener noreferrer"
              onClick={() => {
                trackSiteEvent('webapp_click', 'mobile_nav');
                setMenuOpen(false);
              }}
            >
              {copy.nav.openWeb} ↗
            </a>
          </nav>
        </div>
      )}
    </header>
  );
}
