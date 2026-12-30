import { useCallback, useEffect, useRef, useState } from 'react';
import { ArrowLeft, ArrowRight, Check, Lock, RotateCcw } from 'lucide-react';
import type { SilanSiteCopy } from '../data/silanSiteCopy';
import { useSmoothScrollVar } from '../lib/scrollMotion';

interface SilanWorkspaceProps {
  copy: SilanSiteCopy;
  lang: 'zh' | 'en';
}

const SCENE_COUNT = 3;

export function SilanWorkspace({ copy, lang }: SilanWorkspaceProps) {
  const wrapRef = useRef<HTMLElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const viewportRef = useRef<HTMLDivElement>(null);

  const [activeScene, setActiveScene] = useState(0);
  const [editedKyoto, setEditedKyoto] = useState(false);
  const [gateState, setGateState] = useState<'pending' | 'approved' | 'held'>('pending');
  const [pausedIds, setPausedIds] = useState<Record<string, boolean>>({});
  const [dissolvingIds, setDissolvingIds] = useState<Record<string, boolean>>({});
  const [forgottenIds, setForgottenIds] = useState<Record<string, boolean>>({});

  const ws = copy.workspace;
  const boundary = copy.chapters.boundary;
  const memory = copy.chapters.memory;
  const visibleMemories = memory.items.slice(0, 2).filter((item) => !forgottenIds[item.id]);

  // Smooth vertical-to-horizontal full-bleed film glide + subtle internal art parallax
  const handleReelProgress = useCallback((p: number) => {
    const track = trackRef.current;
    const vp = viewportRef.current;
    if (!track || !vp || typeof window === 'undefined') return;
    if (window.innerWidth <= 900) return;

    const maxShift = vp.clientWidth * (SCENE_COUNT - 1);
    const x = -maxShift * p;
    track.style.transform = `translate3d(${x.toFixed(2)}px, 0, 0)`;

    const exact = p * (SCENE_COUNT - 1);
    const nearest = Math.round(exact);
    setActiveScene((prev) => (prev === nearest ? prev : nearest));

    // Whisper-subtle horizontal depth parallax inside each full-bleed scene (NEVER dizzying!)
    const scenes = Array.from(track.children) as HTMLElement[];
    scenes.forEach((scene, i) => {
      const delta = Math.max(-1, Math.min(1, i - exact));
      scene.style.setProperty('--scene-delta', delta.toFixed(4));
    });
  }, []);

  useSmoothScrollVar(wrapRef, '--reel-p', 'sticky', handleReelProgress, 0.22);

  // Sync mobile native horizontal swipe index
  useEffect(() => {
    const vp = viewportRef.current;
    if (!vp) return;
    const onSwipe = () => {
      if (window.innerWidth > 900) return;
      const w = Math.max(1, vp.clientWidth);
      setActiveScene(Math.max(0, Math.min(SCENE_COUNT - 1, Math.round(vp.scrollLeft / w))));
    };
    vp.addEventListener('scroll', onSwipe, { passive: true });
    return () => vp.removeEventListener('scroll', onSwipe);
  }, []);

  const jumpToScene = useCallback((idx: number) => {
    const clamped = Math.max(0, Math.min(SCENE_COUNT - 1, idx));
    const wrap = wrapRef.current;
    const vp = viewportRef.current;
    if (!wrap || typeof window === 'undefined') return;

    if (window.innerWidth > 900) {
      const topAbs = window.scrollY + wrap.getBoundingClientRect().top;
      const travel = Math.max(1, wrap.offsetHeight - window.innerHeight);
      const frac = clamped / (SCENE_COUNT - 1);
      window.scrollTo({
        top: Math.round(topAbs + travel * frac),
        behavior: 'smooth',
      });
    } else if (vp) {
      const wrapTop = window.scrollY + wrap.getBoundingClientRect().top;
      window.scrollTo({ top: Math.max(0, Math.round(wrapTop)), behavior: 'smooth' });
      vp.scrollTo({ left: clamped * vp.clientWidth, behavior: 'smooth' });
      setActiveScene(clamped);
    }
  }, []);

  useEffect(() => {
    const onJump = (ev: Event) => {
      const idx = (ev as CustomEvent<number>).detail;
      if (typeof idx === 'number') jumpToScene(idx);
    };
    window.addEventListener('silan:jump-scene', onJump);
    return () => window.removeEventListener('silan:jump-scene', onJump);
  }, [jumpToScene]);

  const handleForget = (id: string) => {
    setDissolvingIds((prev) => ({ ...prev, [id]: true }));
    window.setTimeout(() => {
      setForgottenIds((prev) => ({ ...prev, [id]: true }));
      setDissolvingIds((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
    }, 360);
  };

  const chapterLabels = lang === 'zh' ? ['共写', '边界', '记忆'] : ['Desk', 'Boundary', 'Memory'];

  return (
    <section id="reel" ref={wrapRef} className="sl-film-section">
      <div className="sl-film-sticky">
        <div ref={viewportRef} className="sl-film-viewport">
          <div ref={trackRef} className="sl-film-track">
            {/* SCENE 1 · FULL-BLEED COBALT SILK DESK (NO WHITE PAGE CUT, NO ROUNDED CARD!) */}
            <article className="sl-scene sl-scene-desk">
              <div className="sl-scene-cobalt-field" aria-hidden="true" />
              <div className="sl-scene-inner sl-scene-desk-grid">
                <div className="sl-scene-copy">
                  <h2 className="sl-scene-h2">
                    {ws.stageBeats[0].heading.split('\n').map((line, i) => (
                      <span key={i} className="sl-line">
                        {line}
                      </span>
                    ))}
                  </h2>
                  <p className="sl-scene-body">{ws.stageBeats[0].body}</p>
                  <button
                    type="button"
                    className="sl-hairline-action"
                    onClick={() => setEditedKyoto((v) => !v)}
                  >
                    {editedKyoto ? (
                      <>
                        <RotateCcw size={13} strokeWidth={1.6} />
                        <span>{ws.kyotoToggleResetLabel}</span>
                      </>
                    ) : (
                      <span>{ws.kyotoToggleLabel} →</span>
                    )}
                  </button>
                </div>

                {/* Whisper-quiet translucent ink sheet floating inside cobalt space */}
                <div className="sl-floating-manuscript">
                  <div className="sl-ms-head">
                    <span>{ws.kyotoTitle}</span>
                    <span className="sl-ms-meta">{ws.sidebarBrandSub}</span>
                  </div>

                  <div className={`sl-ms-human${editedKyoto ? ' is-edited' : ''}`}>
                    <span className="sl-ms-lock">
                      <Lock size={11} strokeWidth={1.7} />
                      <span>{ws.kyotoEditLabel}</span>
                    </span>
                    <p>
                      {editedKyoto ? ws.kyotoAltEditBody : ws.kyotoEditBody}
                      <span className="sl-ink-caret" aria-hidden="true" />
                    </p>
                  </div>

                  <div className={`sl-ms-row${editedKyoto ? ' is-adapted' : ''}`}>
                    <div className="sl-ms-row-top">
                      <strong>{editedKyoto ? ws.kyotoAltFollowTitle : ws.kyotoRows[0].title}</strong>
                      <span>12:30</span>
                    </div>
                    <p>{editedKyoto ? ws.kyotoAltFollowMeta : ws.kyotoRows[0].meta}</p>
                  </div>

                  <div className="sl-ms-row">
                    <div className="sl-ms-row-top">
                      <strong>{ws.kyotoRows[1].title}</strong>
                      <span>15:00</span>
                    </div>
                    <p>{ws.kyotoRows[1].meta}</p>
                  </div>
                </div>
              </div>
            </article>

            {/* SCENE 2 · 100% FULL-BLEED COLLAB PAINTING (TWO HANDS ACROSS LIGHT) */}
            <article className="sl-scene sl-scene-art">
              <div className="sl-scene-bg-wrap" aria-hidden="true">
                <img
                  src="/art/couture/collab.jpg"
                  alt={boundary.artAlt}
                  className="sl-scene-bg"
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="sl-scene-scrim-left" aria-hidden="true" />

              <div className="sl-scene-inner sl-scene-art-layout">
                <div className="sl-scene-copy">
                  <h2 className="sl-scene-h2">
                    {boundary.heading.split('\n').map((line, i) => (
                      <span key={i} className="sl-line">
                        {line}
                      </span>
                    ))}
                  </h2>
                  <p className="sl-scene-body">{boundary.body}</p>

                  {/* Bare hairline confirmation moment directly in the cobalt sky — ZERO clunky popup box */}
                  <div className="sl-sky-slip">
                    <div className="sl-sky-slip-meta">
                      <span>{boundary.slipStatus}</span>
                      <span>{boundary.recipientValue}</span>
                    </div>
                    <p className="sl-sky-slip-title">{boundary.slipTitle}</p>
                    <div className="sl-sky-actions">
                      <button
                        type="button"
                        className={`sl-sky-btn-primary${gateState === 'approved' ? ' is-done' : ''}`}
                        onClick={() => setGateState('approved')}
                      >
                        {gateState === 'approved' && <Check size={13} strokeWidth={2} />}
                        <span>{boundary.approveBtn}</span>
                      </button>
                      <button
                        type="button"
                        className={`sl-sky-btn-bare${gateState === 'held' ? ' is-done' : ''}`}
                        onClick={() => setGateState('held')}
                      >
                        {boundary.holdBtn}
                      </button>
                    </div>
                    {gateState !== 'pending' && (
                      <p className="sl-sky-receipt" role="status">
                        {gateState === 'approved' ? boundary.approvedNote : boundary.heldNote}
                      </p>
                    )}
                  </div>
                </div>
              </div>
            </article>

            {/* SCENE 3 · 100% FULL-BLEED MEMORY PAINTING (HAND RELEASING FORGET-ME-NOTS) */}
            <article className="sl-scene sl-scene-art">
              <div className="sl-scene-bg-wrap" aria-hidden="true">
                <img
                  src="/art/couture/memory.jpg"
                  alt={memory.artAlt}
                  className="sl-scene-bg sl-scene-bg-memory"
                  loading="lazy"
                  decoding="async"
                />
              </div>
              <div className="sl-scene-scrim-left" aria-hidden="true" />

              <div className="sl-scene-inner sl-scene-art-layout">
                <div className="sl-scene-copy">
                  <h2 className="sl-scene-h2">
                    {memory.heading.split('\n').map((line, i) => (
                      <span key={i} className="sl-line">
                        {line}
                      </span>
                    ))}
                  </h2>
                  <p className="sl-scene-body">{memory.body}</p>

                  {/* Whisper-quiet hairline memory lines directly in open sky */}
                  <div className="sl-sky-memories">
                    {visibleMemories.length === 0 ? (
                      <div className="sl-sky-mem-empty" role="status">
                        <p>{memory.forgottenEmpty}</p>
                        <button
                          type="button"
                          className="sl-hairline-action"
                          onClick={() => {
                            setForgottenIds({});
                            setPausedIds({});
                          }}
                        >
                          {memory.restoreBtn}
                        </button>
                      </div>
                    ) : (
                      visibleMemories.map((item) => {
                        const paused = Boolean(pausedIds[item.id]);
                        const dissolving = Boolean(dissolvingIds[item.id]);
                        return (
                          <div
                            key={item.id}
                            className={`sl-sky-mem-row${paused ? ' is-paused' : ''}${dissolving ? ' is-dissolving' : ''}`}
                          >
                            <p className="sl-sky-mem-text">{item.text}</p>
                            <div className="sl-sky-mem-foot">
                              <span>
                                {item.source}
                                {paused ? ` · ${memory.pausedTag}` : ''}
                              </span>
                              <div className="sl-sky-mem-btns">
                                <button
                                  type="button"
                                  onClick={() =>
                                    setPausedIds((prev) => ({ ...prev, [item.id]: !prev[item.id] }))
                                  }
                                >
                                  {paused ? memory.resumeBtn : memory.pauseBtn}
                                </button>
                                <button type="button" onClick={() => handleForget(item.id)}>
                                  {memory.forgetBtn}
                                </button>
                              </div>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>
              </div>
            </article>
          </div>
        </div>

        {/* Whisper-Quiet Bottom Gallery Rail (NO bulky pills, NO sci-fi HUD) */}
        <div className="sl-film-rail">
          <div className="sl-film-chapters" role="tablist" aria-label={ws.spaceName}>
            {chapterLabels.map((label, idx) => (
              <button
                key={label}
                type="button"
                role="tab"
                aria-selected={activeScene === idx}
                className={`sl-film-ch${activeScene === idx ? ' is-active' : ''}`}
                onClick={() => jumpToScene(idx)}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="sl-film-progress" aria-hidden="true">
            <div className="sl-film-progress-fill" />
          </div>

          <div className="sl-film-arrows">
            <button
              type="button"
              className="sl-film-arrow"
              aria-label={lang === 'zh' ? '上一幕' : 'Previous scene'}
              disabled={activeScene === 0}
              onClick={() => jumpToScene(activeScene - 1)}
            >
              <ArrowLeft size={15} strokeWidth={1.5} />
            </button>
            <button
              type="button"
              className="sl-film-arrow"
              aria-label={lang === 'zh' ? '下一幕' : 'Next scene'}
              disabled={activeScene === SCENE_COUNT - 1}
              onClick={() => jumpToScene(activeScene + 1)}
            >
              <ArrowRight size={15} strokeWidth={1.5} />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
