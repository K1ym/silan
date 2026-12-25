import { useCallback, useEffect, useMemo, useState } from "react";
import { Badge, Button, Icon, Input } from "@silan/ui";
import { cx } from "@silan/ui/foundation";
import type { SilanW3aClient } from "../../transport/w3a-client.ts";
import { describeDaemonError } from "../../transport/live-actions.ts";
import { DaemonApiError } from "../../transport/types.ts";
import type {
  MarginNote,
  NoteBacklinkSummary,
  NoteDocument,
  WikiLintReport,
} from "../../transport/w3a-types.ts";
import {
  createDemoBacklinks,
  createDemoMarginNotes,
  createDemoWikiLint,
  createDemoWikiPages,
  formatWikiStatusLabel,
  parseWikiLinkSegments,
} from "./wiki-memory-helpers.ts";

export interface WikiSectionProps {
  isLive: boolean;
  w3a: SilanW3aClient;
  activeSpaceId: string | null;
  onNotify: (message: string) => void;
}

export function WikiSection({ isLive, w3a, activeSpaceId, onNotify }: WikiSectionProps) {
  const [query, setQuery] = useState("");
  const [pages, setPages] = useState<readonly NoteDocument[]>(() => (isLive ? [] : createDemoWikiPages()));
  const [selectedPageId, setSelectedPageId] = useState<string | null>(() =>
    isLive ? null : createDemoWikiPages()[0]?.id ?? null,
  );
  const [backlinks, setBacklinks] = useState<NoteBacklinkSummary | null>(() =>
    isLive ? null : createDemoBacklinks("wiki_cold_chain"),
  );
  const [marginNotes, setMarginNotes] = useState<readonly MarginNote[]>(() =>
    isLive ? [] : createDemoMarginNotes("wiki_cold_chain"),
  );
  const [lint, setLint] = useState<WikiLintReport | null>(() => (isLive ? null : createDemoWikiLint()));
  const [lastBatchId, setLastBatchId] = useState<string | null>(() => (isLive ? null : "wbatch_demo_01"));
  const [loading, setLoading] = useState(false);
  const [compiling, setCompiling] = useState(false);
  const [undoing, setUndoing] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadPagesAndLint = useCallback(
    async (searchText?: string) => {
      if (!isLive) {
        const all = createDemoWikiPages();
        const q = (searchText ?? "").trim().toLowerCase();
        const filtered = q
          ? all.filter((p) => p.title.toLowerCase().includes(q) || p.blocks.some((b) => b.content.toLowerCase().includes(q)))
          : all;
        setPages(filtered);
        setLint(createDemoWikiLint());
        setSelectedPageId((prev) => (prev && filtered.some((p) => p.id === prev) ? prev : filtered[0]?.id ?? null));
        return;
      }
      setLoading(true);
      setErrorMsg(null);
      try {
        const [pagesRes, lintRes] = await Promise.all([
          w3a.listWikiPages({ q: searchText?.trim() || undefined }),
          w3a.getWikiLint(),
        ]);
        setPages(pagesRes.pages);
        setLint(lintRes);
        setSelectedPageId((prev) => {
          if (prev && pagesRes.pages.some((p) => p.id === prev)) return prev;
          return pagesRes.pages[0]?.id ?? null;
        });
      } catch (err) {
        setErrorMsg(describeDaemonError(err, "读取个人知识页失败"));
      } finally {
        setLoading(false);
      }
    },
    [isLive, w3a],
  );

  useEffect(() => {
    void loadPagesAndLint("");
  }, [loadPagesAndLint]);

  const selectedPage = useMemo(
    () => pages.find((p) => p.id === selectedPageId) ?? pages[0] ?? null,
    [pages, selectedPageId],
  );

  useEffect(() => {
    if (!selectedPage) {
      setBacklinks(null);
      setMarginNotes([]);
      return;
    }
    if (!isLive) {
      setBacklinks(createDemoBacklinks(selectedPage.id));
      setMarginNotes(createDemoMarginNotes(selectedPage.id));
      return;
    }
    let cancelled = false;
    void (async () => {
      try {
        const [bl, mn] = await Promise.all([
          w3a.getWikiBacklinks(selectedPage.id),
          w3a.listMarginNotes({ noteId: selectedPage.id }),
        ]);
        if (cancelled) return;
        setBacklinks(bl);
        setMarginNotes(mn.marginNotes);
      } catch (err) {
        if (!cancelled) setErrorMsg(describeDaemonError(err, "加载双向关联与纸边边注失败"));
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [isLive, selectedPage, w3a]);

  const pageLookup = useMemo(() => {
    const map = new Map<string, NoteDocument>();
    for (const p of pages) {
      map.set(p.id, p);
      map.set(p.title.trim().toLowerCase(), p);
      if (p.canonicalSlug) map.set(p.canonicalSlug.trim().toLowerCase(), p);
      for (const alias of p.aliases ?? []) map.set(alias.trim().toLowerCase(), p);
    }
    return map;
  }, [pages]);

  const handleJumpWikiTarget = (target: string, knownNoteId?: string | null) => {
    if (knownNoteId && pages.some((p) => p.id === knownNoteId)) {
      setSelectedPageId(knownNoteId);
      return;
    }
    const found = pageLookup.get(target.trim().toLowerCase());
    if (found) {
      setSelectedPageId(found.id);
      return;
    }
    onNotify(`关联页「${target}」尚未生成，整理知识页或记笔记后会自动连通。`);
  };

  const handleCompileWiki = async () => {
    if (!isLive) {
      setLastBatchId(`wbatch_demo_${Date.now()}`);
      onNotify("已完成一轮个人知识页整理，随时支持一键撤销。");
      return;
    }
    setCompiling(true);
    setErrorMsg(null);
    try {
      const res = await w3a.compileWiki({
        ...(activeSpaceId ? { spaceId: activeSpaceId } : {}),
        autoTriggered: false,
      });
      setLint(res.lint);
      if (res.batch.createdNoteIds.length > 0 || res.batch.updatedNoteIds.length > 0) {
        setLastBatchId(res.batch.batchId);
      }
      await loadPagesAndLint(query);
      onNotify(res.reason || res.batch.receiptSummary || "已完成个人知识页整理。");
    } catch (err) {
      const msg = describeDaemonError(err, "整理个人知识页失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setCompiling(false);
    }
  };

  const handleUndoLastCompile = async () => {
    if (!lastBatchId || undoing) return;
    if (!isLive) {
      setLastBatchId(null);
      onNotify("已一键撤销本轮知识页整理，你手改过的段落完好保留。");
      return;
    }
    setUndoing(true);
    setErrorMsg(null);
    try {
      const res = await w3a.undoWikiBatch(lastBatchId);
      if (res.status === "Restored") {
        setLastBatchId(null);
        await loadPagesAndLint(query);
        onNotify(`已撤销本轮整理：恢复 ${res.restoredNoteIds.length} 页，移除 ${res.deletedSeedNoteIds.length} 页新建草稿。`);
      } else if (res.status === "AlreadyUndone") {
        setLastBatchId(null);
        onNotify("该轮整理此前已经撤销过。");
      } else {
        onNotify("检测到你已手动修订部分页面，已保留你的手改内容未做覆盖。");
      }
    } catch (err) {
      if (
        err instanceof DaemonApiError &&
        err.status === 409 &&
        (err.body as { readonly status?: string } | null)?.status === "ConflictPreservedUserEdit"
      ) {
        setLastBatchId(null);
        onNotify("检测到你已手动修订部分页面，已保留你的手改内容未做覆盖。");
        return;
      }
      const msg = describeDaemonError(err, "撤销知识页整理失败");
      setErrorMsg(msg);
      onNotify(msg);
    } finally {
      setUndoing(false);
    }
  };

  const handleMarginAction = async (mn: MarginNote, action: "accept" | "dismiss" | "ignore") => {
    if (!isLive) {
      setMarginNotes((prev) => prev.filter((item) => item.id !== mn.id));
      onNotify(action === "accept" ? "已采纳该条纸边边注。" : action === "dismiss" ? "已收起该条边注。" : "已暂缓提醒。");
      return;
    }
    try {
      await w3a.actOnMarginNote(mn.id, action);
      setMarginNotes((prev) => prev.filter((item) => item.id !== mn.id));
      onNotify(action === "accept" ? "已采纳该条纸边边注。" : action === "dismiss" ? "已收起该条边注。" : "已稍后提醒。");
    } catch (err) {
      const msg = describeDaemonError(err, "处理纸边边注失败");
      setErrorMsg(msg);
      onNotify(msg);
    }
  };

  return (
    <div className="w3a-stack" data-wiki-section="">
      <div className="wb-section-card">
        <div className="w3a-row">
          <div className="w3a-inline-form" style={{ flex: 1 }}>
            <div className="w3a-inline-form-grow">
              <Input
                size="sm"
                value={query}
                onValueChange={setQuery}
                placeholder="搜索个人知识页标题或内容…"
                leading={<Icon name="search" size="xs" />}
                clearable
                aria-label="搜索个人知识页"
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void loadPagesAndLint(query);
                  }
                }}
              />
            </div>
            <Button size="sm" variant="secondary" onClick={() => void loadPagesAndLint(query)}>
              查找
            </Button>
          </div>
          <div className="w3a-page-actions">
            <Button
              size="sm"
              variant="secondary"
              loading={compiling}
              leading={<Icon name="refresh-cw" size="xs" />}
              data-wiki-compile-btn=""
              onClick={() => void handleCompileWiki()}
            >
              整理知识页
            </Button>
            {lastBatchId ? (
              <Button
                size="sm"
                variant="ghost"
                loading={undoing}
                leading={<Icon name="rotate-ccw" size="xs" />}
                data-wiki-undo-btn=""
                onClick={() => void handleUndoLastCompile()}
              >
                一键撤销整理
              </Button>
            ) : null}
          </div>
        </div>
        {lint ? (
          <div className="w3a-muted w3a-tabular">
            共 {lint.scannedPages} 页知识 · {lint.totalLinks} 条双向关联
            {lint.unresolvedCount > 0 ? ` · ${lint.unresolvedCount} 处待建关联页` : " · 关联结构完整"}
          </div>
        ) : null}
      </div>

      {errorMsg ? (
        <div className="w3a-banner w3a-banner-danger" role="alert">
          <div className="w3a-banner-left">
            <Icon name="alert-circle" size="xs" />
            <span>{errorMsg}</span>
          </div>
          <Button size="sm" variant="ghost" onClick={() => setErrorMsg(null)}>
            关闭
          </Button>
        </div>
      ) : null}

      {loading ? (
        <div className="w3a-empty-box">正在加载个人知识页…</div>
      ) : pages.length === 0 ? (
        <div className="w3a-empty-box" data-wiki-empty="">
          <Icon name="book-open" size="md" />
          <span>当前还没有沉淀出的个人知识页。在日常对话或今日随手记积累内容后，点击「整理知识页」即可自动归纳。</span>
        </div>
      ) : (
        <div className="w3a-wiki-layout">
          <aside className="wb-section-card" aria-label="个人知识页目录">
            <span className="wb-ctx-sec-head">知识页列表（{pages.length}）</span>
            <div className="w3a-stack-sm">
              {pages.map((p) => {
                const active = selectedPage?.id === p.id;
                return (
                  <button
                    key={p.id}
                    type="button"
                    data-wiki-page-item={p.id}
                    aria-current={active ? "page" : undefined}
                    className={cx("w3a-wiki-nav-item", active && "is-active")}
                    onClick={() => setSelectedPageId(p.id)}
                  >
                    <span className="w3a-wiki-nav-title">{p.title}</span>
                    <span className="w3a-wiki-nav-meta">
                      <Badge variant="outline">{formatWikiStatusLabel(p.wikiStatus)}</Badge>
                    </span>
                  </button>
                );
              })}
            </div>
          </aside>

          {selectedPage ? (
            <div className="w3a-wiki-reading-split">
              <article className="wb-section-card" data-wiki-reader={selectedPage.id}>
                <div className="w3a-row">
                  <div>
                    <h2 className="wb-note-heading">{selectedPage.title}</h2>
                    <p className="w3a-card-sub w3a-tabular">
                      第 {selectedPage.revision} 版 · 更新于{" "}
                      {new Date(selectedPage.updatedAtMs).toLocaleDateString("zh-CN")}
                    </p>
                  </div>
                  <Badge variant="soft" tone="neutral">
                    {formatWikiStatusLabel(selectedPage.wikiStatus)}
                  </Badge>
                </div>

                <div className="w3a-stack">
                  {selectedPage.blocks.map((blk) => {
                    const segs = parseWikiLinkSegments(blk.content);
                    return (
                      <p key={blk.id} className="w3a-body-text">
                        {segs.map((seg, idx) => {
                          if (seg.kind === "text") return <span key={idx}>{seg.text}</span>;
                          const target = seg.target ?? seg.text;
                          const resolved = pageLookup.has(target.trim().toLowerCase());
                          return (
                            <button
                              key={idx}
                              type="button"
                              data-wikilink-target={target}
                              className={cx("w3a-wiki-link", !resolved && "w3a-wiki-link-missing")}
                              onClick={() => handleJumpWikiTarget(target)}
                            >
                              {seg.text}
                            </button>
                          );
                        })}
                      </p>
                    );
                  })}
                </div>

                <div className="w3a-divider" />

                <div className="w3a-stack-sm" data-wiki-backlinks="">
                  <span className="wb-ctx-sec-head">
                    双向关联（入链 {backlinks?.incoming.length ?? 0} · 出链 {backlinks?.outgoing.length ?? 0}）
                  </span>
                  {(!backlinks || (backlinks.incoming.length === 0 && backlinks.outgoing.length === 0 && backlinks.unresolvedTargets.length === 0)) ? (
                    <span className="w3a-muted">本页暂未与其他知识页建立双向链接。</span>
                  ) : (
                    <div className="w3a-chip-list">
                      {backlinks.incoming.map((link) => {
                        const srcTitle = pages.find((p) => p.id === link.srcNoteId)?.title ?? link.rawTarget;
                        return (
                          <Button
                            key={link.id}
                            size="sm"
                            variant="ghost"
                            leading={<Icon name="link" size="xs" />}
                            onClick={() => handleJumpWikiTarget(srcTitle, link.srcNoteId)}
                          >
                            来自：{srcTitle}
                          </Button>
                        );
                      })}
                      {backlinks.outgoing.map((link) => (
                        <Button
                          key={link.id}
                          size="sm"
                          variant="ghost"
                          leading={<Icon name="arrow-right" size="xs" />}
                          onClick={() => handleJumpWikiTarget(link.rawTarget, link.dstNoteId)}
                        >
                          指向：{link.displayAlias || link.rawTarget}
                        </Button>
                      ))}
                      {backlinks.unresolvedTargets.map((target) => (
                        <Badge key={target} variant="outline">
                          待建：{target}
                        </Badge>
                      ))}
                    </div>
                  )}
                </div>
              </article>

              {/* Quiet Margin Notes Rail */}
              <aside className="w3a-margin-rail" aria-label="纸边静默边注" data-wiki-margin-notes="">
                <div className="w3a-row">
                  <span className="wb-ctx-sec-head">纸边静默边注</span>
                  <Badge variant="outline">{marginNotes.length}</Badge>
                </div>
                {marginNotes.length === 0 ? (
                  <p className="w3a-muted">当前页面暂无纸边边注，阅读过程保持清静无打扰。</p>
                ) : (
                  marginNotes.map((mn) => (
                    <div key={mn.id} className="w3a-margin-card" data-margin-note={mn.id}>
                      <span className="wb-surface-title">{mn.title}</span>
                      <p className="w3a-muted">{mn.body}</p>
                      <span className="w3a-muted">依据：{mn.evidenceQuote}</span>
                      <div className="w3a-page-actions">
                        <Button size="sm" variant="secondary" onClick={() => void handleMarginAction(mn, "accept")}>
                          采纳
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => void handleMarginAction(mn, "dismiss")}>
                          暂不需要
                        </Button>
                      </div>
                    </div>
                  ))
                )}
              </aside>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
