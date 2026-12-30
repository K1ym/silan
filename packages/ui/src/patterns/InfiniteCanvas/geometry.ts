import type { InfiniteCanvasNodeMove } from "./types.ts";

export interface CanvasRect {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface SnapGuideResult {
  readonly x: number;
  readonly y: number;
  readonly verticalGuide?: number;
  readonly horizontalGuide?: number;
}

/**
 * Magnetic alignment solver for InfiniteCanvas.
 * Checks left/center/right X anchors and top/center/bottom Y anchors against
 * sibling nodes and snaps within `threshold` px, returning exact flow-space
 * coordinates for visual helper guides.
 */
export function computeSnapAndGuides(
  moving: CanvasRect,
  candidates: readonly CanvasRect[],
  threshold = 6,
): SnapGuideResult {
  let snappedX = moving.x;
  let snappedY = moving.y;
  let bestDx = threshold + 1;
  let bestDy = threshold + 1;
  let verticalGuide: number | undefined;
  let horizontalGuide: number | undefined;

  const movingLeft = moving.x;
  const movingRight = moving.x + moving.width;
  const movingCenterX = moving.x + moving.width / 2;

  const movingTop = moving.y;
  const movingBottom = moving.y + moving.height;
  const movingCenterY = moving.y + moving.height / 2;

  for (const target of candidates) {
    if (target.id === moving.id) continue;

    const targetLeft = target.x;
    const targetRight = target.x + target.width;
    const targetCenterX = target.x + target.width / 2;

    const xPairs: ReadonlyArray<readonly [number, number, number]> = [
      // [delta, resultingX, guideLineX]
      [targetLeft - movingLeft, targetLeft, targetLeft],
      [targetRight - movingRight, targetRight - moving.width, targetRight],
      [targetRight - movingLeft, targetRight, targetRight],
      [targetLeft - movingRight, targetLeft - moving.width, targetLeft],
      [targetCenterX - movingCenterX, targetCenterX - moving.width / 2, targetCenterX],
    ];

    for (const [delta, nextX, guideX] of xPairs) {
      const dist = Math.abs(delta);
      if (dist <= threshold && dist < bestDx) {
        bestDx = dist;
        snappedX = nextX;
        verticalGuide = guideX;
      }
    }

    const targetTop = target.y;
    const targetBottom = target.y + target.height;
    const targetCenterY = target.y + target.height / 2;

    const yPairs: ReadonlyArray<readonly [number, number, number]> = [
      // [delta, resultingY, guideLineY]
      [targetTop - movingTop, targetTop, targetTop],
      [targetBottom - movingBottom, targetBottom - moving.height, targetBottom],
      [targetBottom - movingTop, targetBottom, targetBottom],
      [targetTop - movingBottom, targetTop - moving.height, targetTop],
      [targetCenterY - movingCenterY, targetCenterY - moving.height / 2, targetCenterY],
    ];

    for (const [delta, nextY, guideY] of yPairs) {
      const dist = Math.abs(delta);
      if (dist <= threshold && dist < bestDy) {
        bestDy = dist;
        snappedY = nextY;
        horizontalGuide = guideY;
      }
    }
  }

  return {
    x: snappedX,
    y: snappedY,
    verticalGuide,
    horizontalGuide,
  };
}

/**
 * JSON Canvas 1.0 geometric containment detector:
 * returns IDs of nodes whose center point lies inside the given `group` rect.
 */
export function findContainedNodeIds(
  group: CanvasRect,
  nodes: readonly CanvasRect[],
): string[] {
  const minX = group.x;
  const maxX = group.x + group.width;
  const minY = group.y;
  const maxY = group.y + group.height;

  const contained: string[] = [];
  for (const node of nodes) {
    if (node.id === group.id) continue;
    const cx = node.x + node.width / 2;
    const cy = node.y + node.height / 2;
    if (cx >= minX && cx <= maxX && cy >= minY && cy <= maxY) {
      contained.push(node.id);
    }
  }
  return contained;
}

/**
 * Applies a group's (dx, dy) translation to a snapshot of contained child nodes.
 */
export function translateContainedNodes(
  containedStarts: readonly InfiniteCanvasNodeMove[],
  dx: number,
  dy: number,
): InfiniteCanvasNodeMove[] {
  return containedStarts.map((item) => ({
    id: item.id,
    x: Math.round(item.x + dx),
    y: Math.round(item.y + dy),
  }));
}
