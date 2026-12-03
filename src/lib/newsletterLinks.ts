export type NewsletterLinkOpener = (
  url: string,
  target: string,
  features: string,
) => unknown;

const SAFE_EXTERNAL_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);
const installedBridges = new WeakMap<Document, (event: MouseEvent) => void>();

/**
 * Open sanitized newsletter links from the parent application rather than
 * from the iframe. Popups created by a sandboxed iframe inherit its sandbox;
 * that breaks legitimate redirect/login/unsubscribe flows which need normal
 * browser capabilities. Keeping the bridge in the parent lets the iframe stay
 * scriptless and prevents arbitrary newsletter HTML from escaping it.
 */
export function installNewsletterLinkBridge(
  document: Document,
  open: NewsletterLinkOpener = (url, target, features) => window.open(url, target, features),
): () => void {
  const previous = installedBridges.get(document);
  if (previous) document.removeEventListener("click", previous);

  const handleClick = (event: MouseEvent) => {
    const node = event.target as Node | null;
    const element = node?.nodeType === 1 ? node as Element : node?.parentElement;
    const anchor = element?.closest("a[href]");
    const rawHref = anchor?.getAttribute("href")?.trim();
    if (!rawHref) return;

    // Only absolute, explicitly safe schemes cross the iframe boundary.
    // Relative/hash links retain their ordinary in-document behavior.
    let destination: URL;
    try {
      destination = new URL(rawHref);
    } catch {
      return;
    }
    if (!SAFE_EXTERNAL_PROTOCOLS.has(destination.protocol)) return;

    event.preventDefault();
    event.stopPropagation();
    open(destination.href, "_blank", "noopener,noreferrer");
  };

  document.addEventListener("click", handleClick);
  installedBridges.set(document, handleClick);
  return () => {
    document.removeEventListener("click", handleClick);
    if (installedBridges.get(document) === handleClick) installedBridges.delete(document);
  };
}
