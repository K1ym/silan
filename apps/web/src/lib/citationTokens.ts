export const CITATION_SCHEME = "streamdown://silan-citation/";

/** Rewrites `[记忆:id]` or `[记忆:id|title]` outside fenced/open code blocks & inline code into safe citation links. */
export function transformCitationTokens(markdown: string): string {
  return markdown
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]+`)/g)
    .map((part, idx) =>
      idx % 2 === 1
        ? part
        : part.replace(/\[记忆:([a-zA-Z0-9_.:-]+)(?:\|([^\]]+))?\]/g, (_m, id: string, title?: string) =>
            `[${(title ?? id).trim()}](${CITATION_SCHEME}${encodeURIComponent(id)})`,
          ),
    )
    .join("");
}
