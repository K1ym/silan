import { useState } from 'react';
import { ArrowDown, ArrowUpRight, Check, Copy } from 'lucide-react';
import type { SilanSiteCopy } from '../data/silanSiteCopy';
import { trackSiteEvent, type SiteLang } from '../lib/analytics';

interface SilanDownloadPageProps {
  copy: SilanSiteCopy;
  lang: SiteLang;
  onToggleLang: () => void;
}

export function SilanDownloadPage({ copy, lang, onToggleLang }: SilanDownloadPageProps) {
  const [copiedSource, setCopiedSource] = useState(false);
  const dl = copy.downloadPage;
  const homeHref = lang === 'en' ? '/en' : '/';
  const privacyHref = lang === 'en' ? '/en/privacy' : '/privacy';

  const handleCopyCommands = async () => {
    trackSiteEvent('cli_copy', 'download_source');
    try {
      await navigator.clipboard.writeText(dl.sourceSection.commands);
      setCopiedSource(true);
      window.setTimeout(() => setCopiedSource(false), 2400);
    } catch {
      setCopiedSource(false);
    }
  };

  return (
    <div className="sl-download-page">
      <section className="sl-download-hero">
        <div className="sl-container">
          <div className="sl-download-head">
            <div>
              <h1 className="sl-download-h1">{dl.heading}</h1>
              <p className="sl-download-meta">{dl.metaLine}</p>
            </div>
            <div className="sl-download-lead-col">
              <p className="sl-download-lead">{dl.lead}</p>
              <a
                href={dl.releasesUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="sl-sapphire-action"
                onClick={() => trackSiteEvent('github_click', 'download_releases_head')}
              >
                <span>{dl.releasesLabel}</span>
                <ArrowUpRight size={13} strokeWidth={1.6} aria-hidden="true" />
              </a>
            </div>
          </div>

          <div className="sl-sapphire-cols sl-download-platforms">
            {dl.platforms.map((platform) => (
              <article key={platform.id} className="sl-sapphire-col sl-download-col">
                <div className="sl-download-col-head">
                  <h2>{platform.title}</h2>
                  <span
                    className={`sl-download-status${platform.availableNow ? ' is-ready' : ''}`}
                  >
                    {platform.status}
                  </span>
                </div>
                <p>{platform.body}</p>
                <p className="sl-download-note">{platform.note}</p>
                <a
                  href={platform.actionHref}
                  target={platform.external ? '_blank' : undefined}
                  rel={platform.external ? 'noopener noreferrer' : undefined}
                  className={
                    platform.availableNow ? 'sl-sky-btn-primary sl-download-cta' : 'sl-sapphire-action'
                  }
                  onClick={() => {
                    if (platform.availableNow) {
                      trackSiteEvent('download_click', platform.id);
                    }
                  }}
                >
                  <span>{platform.actionLabel}</span>
                  {platform.external ? (
                    <ArrowUpRight size={14} strokeWidth={1.7} aria-hidden="true" />
                  ) : (
                    <ArrowDown size={13} strokeWidth={1.6} aria-hidden="true" />
                  )}
                </a>
              </article>
            ))}
          </div>

          <section id="source-run" className="sl-download-source">
            <div className="sl-download-source-grid">
              <div>
                <h2 className="sl-download-h2">{dl.sourceSection.heading}</h2>
                <p className="sl-download-source-lead">{dl.sourceSection.lead}</p>
                <p className="sl-download-req">{dl.sourceSection.requirements}</p>
                <p className="sl-download-dev-note">{dl.sourceSection.devNote}</p>
                <p className="sl-download-dev-note">{dl.sourceSection.licenseNote}</p>
              </div>

              <div className="sl-download-code-sheet">
                <div className="sl-download-code-bar">
                  <span>bash</span>
                  <button
                    type="button"
                    className="sl-download-copy-btn"
                    onClick={handleCopyCommands}
                  >
                    <span>{copiedSource ? dl.sourceSection.copiedLabel : dl.sourceSection.copyLabel}</span>
                    {copiedSource ? (
                      <Check size={13} strokeWidth={1.8} aria-hidden="true" />
                    ) : (
                      <Copy size={13} strokeWidth={1.6} aria-hidden="true" />
                    )}
                  </button>
                </div>
                <pre className="sl-download-pre">
                  <code>{dl.sourceSection.commands}</code>
                </pre>
              </div>
            </div>
          </section>
        </div>
      </section>

      <footer className="sl-colophon sl-download-colophon">
        <span className="sl-colophon-copy">{copy.closing.copyright}</span>
        <div className="sl-colophon-links">
          <a href={homeHref}>{lang === 'zh' ? '返回首页' : 'Home'}</a>
          <a
            href="https://app.silan.io"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => trackSiteEvent('webapp_click', 'download_footer')}
          >
            {copy.closing.links.web}
          </a>
          <a
            href="https://github.com/K1ym/silan"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => trackSiteEvent('github_click', 'download_footer')}
          >
            {copy.closing.links.github}
          </a>
          <a href={privacyHref}>{copy.closing.links.privacy}</a>
          <button type="button" className="sl-colophon-lang" onClick={onToggleLang}>
            {lang === 'zh' ? 'EN' : '中文'}
          </button>
        </div>
      </footer>
    </div>
  );
}
