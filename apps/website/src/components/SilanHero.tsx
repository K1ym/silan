import { useRef } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { SilanSiteCopy } from '../data/silanSiteCopy';
import { trackSiteEvent, type SiteLang } from '../lib/analytics';
import { usePointerDepth, useSmoothScrollVar } from '../lib/scrollMotion';

interface SilanHeroProps {
  copy: SilanSiteCopy;
  lang: SiteLang;
}

export function SilanHero({ copy, lang }: SilanHeroProps) {
  const heroRef = useRef<HTMLElement>(null);
  useSmoothScrollVar(heroRef, '--hero-p', 'hero-exit', undefined, 0.14);
  usePointerDepth(heroRef);

  const downloadHref = lang === 'en' ? '/en/download' : '/download';

  return (
    <section id="top" ref={heroRef} className="sl-hero">
      <div className="sl-hero-art-layer">
        <img
          src="/art/couture/hero.jpg"
          alt={copy.hero.artAlt}
          className="sl-hero-art"
          fetchPriority="high"
          decoding="async"
        />
      </div>
      <div className="sl-hero-top-sky" aria-hidden="true" />
      <div className="sl-hero-bottom-melt" aria-hidden="true" />

      <div className="sl-hero-center">
        <h1 className="sl-hero-wordmark">SILAN</h1>
        <p className="sl-hero-category">{copy.hero.category}</p>
        <p className="sl-hero-thesis">{copy.hero.headline}</p>
        <div className="sl-hero-actions">
          <a href="#waitlist" className="sl-hero-action">
            {copy.hero.primaryCta}
          </a>
          <a
            href={downloadHref}
            className="sl-hero-action"
            onClick={() => trackSiteEvent('download_click', 'hero')}
          >
            {copy.hero.secondaryCta}
          </a>
          <a
            href="https://app.silan.io"
            target="_blank"
            rel="noopener noreferrer"
            className="sl-hero-action sl-hero-action-ext"
            onClick={() => trackSiteEvent('webapp_click', 'hero')}
          >
            <span>app.silan.io</span>
            <ArrowUpRight size={14} strokeWidth={1.6} aria-hidden="true" />
          </a>
        </div>
      </div>
    </section>
  );
}
