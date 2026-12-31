/**
 * Physical Geometry, Viewport Clipping, Touch/Click Target Size, Gap Jamming,
 * and Real `document.elementFromPoint(cx, cy)` Occlusion Scanner.
 */
export async function scanScreenGeometry(page, screenLabel) {
  return await page.evaluate((label) => {
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const docScrollWidth = document.documentElement.scrollWidth;
    const docClientWidth = document.documentElement.clientWidth;
    const bodyScrollWidth = document.body ? document.body.scrollWidth : 0;

    const describeEl = (el) => {
      if (!el || !(el instanceof Element)) return "null";
      const tag = el.tagName.toLowerCase();
      const aria = el.getAttribute("aria-label") || "";
      const title = el.getAttribute("title") || "";
      const testId = el.getAttribute("data-testid") || "";
      const dragRegion = el.hasAttribute("data-tauri-drag-region");
      const text = (el.textContent || "").trim().replace(/\s+/g, " ").slice(0, 36);
      const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 5).join(".") : "";
      const parts = [tag];
      if (dragRegion) parts.push("[data-tauri-drag-region]");
      if (testId) parts.push(`[data-testid="${testId}"]`);
      if (aria) parts.push(`[aria="${aria}"]`);
      else if (title) parts.push(`[title="${title}"]`);
      else if (text) parts.push(`"${text}"`);
      if (cls) parts.push(`(${cls})`);
      return parts.join(" ");
    };

    const roundRect = (r) => ({
      x: Math.round(r.left * 10) / 10,
      y: Math.round(r.top * 10) / 10,
      w: Math.round(r.width * 10) / 10,
      h: Math.round(r.height * 10) / 10,
      right: Math.round(r.right * 10) / 10,
      bottom: Math.round(r.bottom * 10) / 10,
    });

    const isActuallyVisible = (el) => {
      if (!(el instanceof HTMLElement || el instanceof SVGElement)) return false;
      let cur = el;
      while (cur && cur !== document.documentElement) {
        const cs = window.getComputedStyle(cur);
        if (cs.display === "none" || cs.visibility === "hidden" || parseFloat(cs.opacity || "1") < 0.05) {
          return false;
        }
        if (cs.pointerEvents === "none") return false;
        cur = cur.parentElement;
      }
      const rect = el.getBoundingClientRect();
      return rect.width > 0.5 && rect.height > 0.5;
    };

    const isClippedByScrollAncestor = (el, rect) => {
      let p = el.parentElement;
      while (p && p !== document.body && p !== document.documentElement) {
        const cs = window.getComputedStyle(p);
        if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
          const pr = p.getBoundingClientRect();
          if (
            rect.bottom <= pr.top + 1 ||
            rect.top >= pr.bottom - 1 ||
            rect.right <= pr.left + 1 ||
            rect.left >= pr.right - 1
          ) {
            return { clippedByAncestor: true, ancestor: describeEl(p), ancestorRect: roundRect(pr) };
          }
        }
        p = p.parentElement;
      }
      return { clippedByAncestor: false };
    };

    const openDialogs = Array.from(
      document.querySelectorAll('[role="dialog"], [role="alertdialog"]'),
    ).filter((d) => isActuallyVisible(d));
    const topDialog = openDialogs.length > 0 ? openDialogs[openDialogs.length - 1] : null;

    const selector = [
      "button",
      "[role='button']",
      "a[href]",
      "input:not([type='hidden'])",
      "textarea",
      "select",
      "[role='tab']",
      "[role='menuitem']",
      "[role='option']",
      "[role='switch']",
      "[role='checkbox']",
      "[role='combobox']",
    ].join(", ");

    const rawCandidates = Array.from(document.querySelectorAll(selector));
    const occlusions = [];
    const partialOcclusions = [];
    const viewportClips = [];
    const tinyTargets = [];
    const jammedPairs = [];
    const visibleItems = [];

    for (const el of rawCandidates) {
      if (!isActuallyVisible(el)) continue;
      if (topDialog && !topDialog.contains(el)) {
        const inWindowControls = Boolean(el.closest('[aria-label="桌面窗口控制"]'));
        if (!inWindowControls) continue;
      }

      const rect = el.getBoundingClientRect();
      const anc = isClippedByScrollAncestor(el, rect);
      if (anc.clippedByAncestor) continue;

      const rr = roundRect(rect);
      const desc = describeEl(el);
      visibleItems.push({ el, rect, rr, desc });

      if (rect.left < -1 || rect.right > vw + 1 || rect.top < -1 || rect.bottom > vh + 1) {
        const inScrollablePane = (() => {
          let p = el.parentElement;
          while (p && p !== document.body) {
            const cs = window.getComputedStyle(p);
            if (/(auto|scroll)/.test(cs.overflowY) && p.scrollHeight > p.clientHeight + 2) return true;
            p = p.parentElement;
          }
          return false;
        })();
        const isHorizontalClip = rect.left < -1 || rect.right > vw + 1;
        const isVerticalUnscrollableClip = !inScrollablePane && (rect.top < -1 || rect.bottom > vh + 1);
        if (isHorizontalClip || isVerticalUnscrollableClip) {
          viewportClips.push({
            target: desc,
            rect: rr,
            viewport: { vw, vh },
            horizontalClip: isHorizontalClip,
          });
        }
      }

      if (rect.width < 24 || rect.height < 24) {
        tinyTargets.push({
          target: desc,
          rect: rr,
        });
      }

      const cx = rect.left + rect.width / 2;
      const cy = rect.top + rect.height / 2;
      const isHitSelf = (hit) => {
        if (!hit) return false;
        if (hit === el || el.contains(hit)) return true;
        if (hit.tagName === "LABEL" && hit.contains(el)) return true;
        return false;
      };

      const isPointVisibleWithinScrollAncestors = (x, y) => {
        let p = el.parentElement;
        while (p && p !== document.body && p !== document.documentElement) {
          const cs = window.getComputedStyle(p);
          if (/(auto|scroll|hidden|clip)/.test(cs.overflowX + cs.overflowY)) {
            const pr = p.getBoundingClientRect();
            if (x < pr.left + 1 || x > pr.right - 1 || y < pr.top + 1 || y > pr.bottom - 1) {
              return false;
            }
          }
          p = p.parentElement;
        }
        return true;
      };

      if (cx >= 0 && cx <= vw && cy >= 0 && cy <= vh && isPointVisibleWithinScrollAncestors(cx, cy)) {
        const hit = document.elementFromPoint(cx, cy);
        if (!isHitSelf(hit)) {
          const hitRect = hit ? roundRect(hit.getBoundingClientRect()) : null;
          occlusions.push({
            target: desc,
            targetRect: rr,
            samplePoint: { x: Math.round(cx * 10) / 10, y: Math.round(cy * 10) / 10 },
            occludedBy: describeEl(hit),
            occluderRect: hitRect,
            isTauriWindowControls: Boolean(hit?.closest?.('[aria-label="桌面窗口控制"]')),
            isTauriDragRegion: Boolean(hit?.closest?.("[data-tauri-drag-region]")),
          });
        } else {
          const insetX = Math.min(4, rect.width / 4);
          const insetY = Math.min(4, rect.height / 4);
          const corners = [
            { corner: "top-left", x: rect.left + insetX, y: rect.top + insetY },
            { corner: "top-right", x: rect.right - insetX, y: rect.top + insetY },
            { corner: "bottom-right", x: rect.right - insetX, y: rect.bottom - insetY },
          ];
          for (const pt of corners) {
            if (
              pt.x >= 0 &&
              pt.x <= vw &&
              pt.y >= 0 &&
              pt.y <= vh &&
              isPointVisibleWithinScrollAncestors(pt.x, pt.y)
            ) {
              const cHit = document.elementFromPoint(pt.x, pt.y);
              if (!isHitSelf(cHit)) {
                partialOcclusions.push({
                  target: desc,
                  targetRect: rr,
                  corner: pt.corner,
                  samplePoint: { x: Math.round(pt.x * 10) / 10, y: Math.round(pt.y * 10) / 10 },
                  occludedBy: describeEl(cHit),
                  isTauriWindowControls: Boolean(cHit?.closest?.('[aria-label="桌面窗口控制"]')),
                  isTauriDragRegion: Boolean(cHit?.closest?.("[data-tauri-drag-region]")),
                });
                break;
              }
            }
          }
        }
      }
    }

    for (let i = 0; i < visibleItems.length; i += 1) {
      for (let j = i + 1; j < visibleItems.length; j += 1) {
        const a = visibleItems[i];
        const b = visibleItems[j];
        if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
        if (a.el.parentElement !== b.el.parentElement) continue;
        const dx = Math.max(0, Math.max(a.rect.left - b.rect.right, b.rect.left - a.rect.right));
        const dy = Math.max(0, Math.max(a.rect.top - b.rect.bottom, b.rect.top - a.rect.bottom));
        const dist = Math.hypot(dx, dy);
        if (dist < 2) {
          jammedPairs.push({
            a: a.desc,
            aRect: a.rr,
            b: b.desc,
            bRect: b.rr,
            gapPx: Math.round(dist * 10) / 10,
          });
        }
      }
    }

    const floatingSelectors = [
      "[role='menu']",
      "[role='listbox']",
      "[data-testid='paper-slash-menu']",
      "[data-testid='paper-selection-toolbar']",
      "[data-testid='paper-block-menu']",
      "[data-testid='note-cover-picker']",
    ];
    const floatingClips = [];
    for (const fEl of document.querySelectorAll(floatingSelectors.join(", "))) {
      if (!isActuallyVisible(fEl)) continue;
      const r = fEl.getBoundingClientRect();
      if (r.left < 0 || r.top < 0 || r.right > vw || r.bottom > vh || fEl.scrollWidth > fEl.clientWidth + 2) {
        floatingClips.push({
          floating: describeEl(fEl),
          rect: roundRect(r),
          scrollWidth: fEl.scrollWidth,
          clientWidth: fEl.clientWidth,
          viewport: { vw, vh },
        });
      }
    }

    return {
      screenLabel: label,
      viewport: { vw, vh },
      horizontalOverflow: docScrollWidth > vw + 1 || bodyScrollWidth > vw + 1,
      docScrollWidth,
      docClientWidth,
      bodyScrollWidth,
      interactiveCount: visibleItems.length,
      occlusions,
      partialOcclusions,
      viewportClips,
      floatingClips,
      tinyTargets,
      jammedPairs,
    };
  }, screenLabel);
}
