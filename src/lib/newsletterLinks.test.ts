import { afterEach, describe, expect, it, vi } from "vitest";
import { installNewsletterLinkBridge } from "./newsletterLinks";

afterEach(() => {
  document.body.replaceChildren();
});

function clickLink(href: string, child = false) {
  document.body.innerHTML = child
    ? `<a href="${href}"><span>Open</span></a>`
    : `<a href="${href}">Open</a>`;
  const open = vi.fn();
  const remove = installNewsletterLinkBridge(document, open);
  const target = document.querySelector(child ? "span" : "a")!;
  const event = new MouseEvent("click", { bubbles: true, cancelable: true });
  target.dispatchEvent(event);
  remove();
  return { event, open };
}

describe("installNewsletterLinkBridge", () => {
  it("opens an HTTPS redirect from the parent with opener isolation", () => {
    const { event, open } = clickLink("https://substack.com/redirect/2/signed-token", true);

    expect(event.defaultPrevented).toBe(true);
    expect(open).toHaveBeenCalledWith(
      "https://substack.com/redirect/2/signed-token",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("allows HTTP and mailto links", () => {
    const http = clickLink("http://example.com/path");
    const mail = clickLink("mailto:editor@example.com");

    expect(http.open).toHaveBeenCalledOnce();
    expect(mail.open).toHaveBeenCalledWith(
      "mailto:editor@example.com",
      "_blank",
      "noopener,noreferrer",
    );
  });

  it("leaves relative and in-document links inside the iframe", () => {
    const relative = clickLink("/manage-subscription");
    const hash = clickLink("#section");

    expect(relative.event.defaultPrevented).toBe(false);
    expect(relative.open).not.toHaveBeenCalled();
    expect(hash.event.defaultPrevented).toBe(false);
    expect(hash.open).not.toHaveBeenCalled();
  });

  it("does not open unsafe schemes", () => {
    const javascript = clickLink("javascript:alert(1)");
    const data = clickLink("data:text/html,hello");

    expect(javascript.open).not.toHaveBeenCalled();
    expect(data.open).not.toHaveBeenCalled();
  });

  it("removes the bridge cleanly", () => {
    document.body.innerHTML = '<a href="https://example.com">Open</a>';
    const open = vi.fn();
    const remove = installNewsletterLinkBridge(document, open);
    remove();

    document.querySelector("a")!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    expect(open).not.toHaveBeenCalled();
  });

  it("replaces an existing bridge instead of opening a link twice", () => {
    document.body.innerHTML = '<a href="https://example.com">Open</a>';
    const firstOpen = vi.fn();
    const secondOpen = vi.fn();
    installNewsletterLinkBridge(document, firstOpen);
    const remove = installNewsletterLinkBridge(document, secondOpen);

    document.querySelector("a")!.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true }),
    );
    remove();

    expect(firstOpen).not.toHaveBeenCalled();
    expect(secondOpen).toHaveBeenCalledOnce();
  });
});
