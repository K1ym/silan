export const CITATION_SCHEME = "silan-citation://";

/** Rewrites `[记忆:id]` or `[记忆:id|title]` outside fenced code blocks into safe citation links. */
export function transformCitationTokens(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?```)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part.replace(/\[记忆:([a-zA-Z0-9_.:-]+)(?:\|([^\]]+))?\]/g, (_m, id: string, title?: string) =>
            `[${(title ?? id).trim()}](${CITATION_SCHEME}${encodeURIComponent(id)})`,
          ),
    )
    .join("");
}
