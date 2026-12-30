import { useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowUpRight, Check, Copy, Plus } from 'lucide-react';
import type { SilanSiteCopy } from '../data/silanSiteCopy';
import { submitWaitlistEmail, trackSiteEvent, type SiteLang } from '../lib/analytics';
import { useSmoothScrollVar } from '../lib/scrollMotion';

interface SilanCobaltAndClosingProps {
  copy: SilanSiteCopy;
  lang: SiteLang;
  onToggleLang: () => void;
}

export function SilanCobaltAndClosing({ copy, lang, onToggleLang }: SilanCobaltAndClosingProps) {
  const closingRef = useRef<HTMLElement>(null);
  useSmoothScrollVar(closingRef, '--closing-p', 'enter-full', undefined, 0.14);

  const [copiedCli, setCopiedCli] = useState(false);
  const [openFaq, setOpenFaq] = useState<number | null>(null);
  const [email, setEmail] = useState('');
  const [honeypot, setHoneypot] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [statusMessage, setStatusMessage] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  const handleCopyCli = async (cmd: string) => {
    trackSiteEvent('cli_copy', 'surfaces');
    try {
      await navigator.clipboard.writeText(cmd);
      setCopiedCli(true);
      window.setTimeout(() => setCopiedCli(false), 2400);
    } catch {
      setCopiedCli(false);
    }
  };

  const handleSubmit = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (submitting) return;
    const trimmed = email.trim();
    if (!trimmed || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
      setStatusMessage({ kind: 'err', text: copy.closing.statusMessages.invalidEmail });
      return;
    }
    if (honeypot.trim() !== '') {
      setStatusMessage({ kind: 'ok', text: copy.closing.statusMessages.success });
      return;
    }
    setSubmitting(true);
    setStatusMessage(null);
    const res = await submitWaitlistEmail(trimmed, lang);
    setSubmitting(false);
    if (res.ok) {
      setEmail('');
      setStatusMessage({
        kind: 'ok',
        text: res.alreadyJoined
          ? copy.closing.statusMessages.alreadyJoined
          : copy.closing.statusMessages.success,
      });
      return;
    }
    if (res.error === 'invalid_email') {
      setStatusMessage({ kind: 'err', text: copy.closing.statusMessages.invalidEmail });
    } else if (res.error === 'rate_limited') {
      setStatusMessage({ kind: 'err', text: copy.closing.statusMessages.rateLimited });
    } else {
      setStatusMessage({ kind: 'err', text: copy.closing.statusMessages.error });
    }
  };

  const downloadHref = lang === 'en' ? '/en/download' : '/download';
  const privacyHref = lang === 'en' ? '/en/privacy' : '/privacy';

  return (
    <>
      {/* Seamless Deep Sapphire Breath — bridging Memory directly into Rembrandt Storm */}
      <section id="surfaces" className="sl-sapphire-band">
        <div className="sl-container">
          <div className="sl-sapphire-head">
            <h2 className="sl-sapphire-h2">
              {copy.cobaltBand.heading.split('\n').map((line, idx) => (
                <span key={idx} className="sl-line">
                  {line}
                </span>
              ))}
            </h2>
            <p className="sl-sapphire-lead">{copy.cobaltBand.lead}</p>
          </div>

          <div className="sl-sapphire-cols">
            {copy.cobaltBand.pillars.map((pillar) => (
              <div key={pillar.title} className="sl-sapphire-col">
                <h3>{pillar.title}</h3>
                <p>{pillar.body}</p>
                {pillar.isCli ? (
                  <button
                    type="button"
                    className="sl-sapphire-action"
                    onClick={() => handleCopyCli(pillar.actionLabel)}
                  >
                    <code>{copiedCli ? pillar.cliCopiedLabel : pillar.actionLabel}</code>
                    {copiedCli ? <Check size={13} strokeWidth={1.8} /> : <Copy size={13} strokeWidth={1.6} />}
                  </button>
                ) : (
                  <a
                    href={pillar.actionHref}
                    target={pillar.external ? '_blank' : undefined}
                    rel={pillar.external ? 'noopener noreferrer' : undefined}
                    className="sl-sapphire-action"
                    onClick={() => pillar.event && trackSiteEvent(pillar.event, 'surfaces')}
                  >
                    <span>{pillar.actionLabel}</span>
                    {pillar.external ? (
                      <ArrowUpRight size={13} strokeWidth={1.6} />
                    ) : (
                      <ArrowRight size={13} strokeWidth={1.6} />
                    )}
                  </a>
                )}
              </div>
            ))}
          </div>

          {/* Ultra-quiet collapsed FAQ lines inside the exact same sapphire space */}
          <div id="faq" className="sl-sapphire-faq">
            {copy.faq.items.slice(0, 4).map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className={`sl-sfaq-item${isOpen ? ' is-open' : ''}`}>
                  <button
                    type="button"
                    className="sl-sfaq-q"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? null : idx)}
                  >
                    <span>{item.q}</span>
                    <Plus size={15} strokeWidth={1.4} className="sl-sfaq-icon" aria-hidden="true" />
                  </button>
                  <div className="sl-sfaq-panel">
                    <div className="sl-sfaq-panel-inner">
                      <p className="sl-sfaq-a">{item.a}</p>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* 100% Full-Bleed Rembrandt 1633 Velvet Cobalt Storm Closing (NO shrinking frame!) */}
      <footer id="waitlist" ref={closingRef} className="sl-closing">
        <div className="sl-closing-art-wrap" aria-hidden="true">
          <img
            src="/art/couture/closing.jpg"
            alt={
              lang === 'zh'
                ? '伦勃朗《加利利海的风暴》丝绒钴蓝真迹尾幕'
                : 'Rembrandt The Storm on the Sea of Galilee in Silan Velvet Cobalt'
            }
            className="sl-closing-art"
            loading="lazy"
            decoding="async"
          />
        </div>
        <div className="sl-closing-top-melt" aria-hidden="true" />
        <div className="sl-closing-veil" aria-hidden="true" />

        <div className="sl-closing-inner">
          <div className="sl-closing-altar">
            <h2 className="sl-closing-motto">{copy.closing.mottoPrimary}</h2>
            <p className="sl-closing-sub">{copy.closing.mottoSecondary}</p>

            <form className="sl-waitlist-form" onSubmit={handleSubmit} noValidate>
              <input
                type="text"
                tabIndex={-1}
                autoComplete="off"
                aria-hidden="true"
                className="sl-hp"
                value={honeypot}
                onChange={(e) => setHoneypot(e.target.value)}
              />
              <label htmlFor="silan-waitlist-email" className="sl-sr-only">
                {copy.closing.emailPlaceholder}
              </label>
              <input
                id="silan-waitlist-email"
                type="email"
                inputMode="email"
                autoComplete="email"
                placeholder={copy.closing.emailPlaceholder}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="sl-waitlist-input"
                disabled={submitting}
              />
              <button type="submit" className="sl-waitlist-submit" disabled={submitting}>
                <span>{submitting ? copy.closing.submittingLabel : copy.closing.submitLabel}</span>
                <ArrowRight size={14} strokeWidth={1.7} aria-hidden="true" />
              </button>
            </form>

            {statusMessage && (
              <p
                className={`sl-waitlist-status${statusMessage.kind === 'err' ? ' is-error' : ''}`}
                role="status"
              >
                {statusMessage.text}
              </p>
            )}
          </div>

          <div className="sl-colophon">
            <span className="sl-colophon-copy">{copy.closing.copyright}</span>
            <div className="sl-colophon-links">
              <a href={downloadHref} onClick={() => trackSiteEvent('download_click', 'footer')}>
                {copy.closing.links.download}
              </a>
              <a
                href="https://app.silan.io"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackSiteEvent('webapp_click', 'footer')}
              >
                {copy.closing.links.web}
              </a>
              <a
                href="https://github.com/K1ym/silan"
                target="_blank"
                rel="noopener noreferrer"
                onClick={() => trackSiteEvent('github_click', 'footer')}
              >
                {copy.closing.links.github}
              </a>
              <a href={privacyHref}>{copy.closing.links.privacy}</a>
              <button type="button" className="sl-colophon-lang" onClick={onToggleLang}>
                {lang === 'zh' ? 'EN' : '中文'}
              </button>
            </div>
          </div>
        </div>
      </footer>
    </>
  );
}
