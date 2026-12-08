import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import MarkdownContent from "./MarkdownContent";

const { get, signNote } = vi.hoisted(() => ({ get: vi.fn(), signNote: vi.fn() }));
vi.mock("@/lib/http", () => ({ http: { get } }));
vi.mock("@/lib/storage", () => ({ createSignedUrl: signNote }));

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const article = id(1);
const base = `/api/articles/${article}/attachments`;
const file = (n: number, file_name: string, mime_type: string) => ({ id: id(n), file_name, mime_type });
const uri = (n: number) => `goodbrief://article_attachment/${id(n)}`;
const image = "https://example.com/image";
const cachedImage = "/api/storage/cached-image/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.png";
const embed = (target: string) => `![Chart](${target})`;

describe("article Markdown image resolution", () => {
  beforeEach(() => vi.resetAllMocks());
  afterEach(cleanup);

  it("signs a completed image once for both its URI and its exact filename", async () => {
    get.mockResolvedValueOnce([file(2, "chart.png", "image/png")]).mockResolvedValueOnce({ url: image });
    render(<MarkdownContent agentNewsArticleId={article} markdown={`${embed(uri(2))}\n\n[![Chart](chart.png)](https://example.com/report)`}/>);
    expect(screen.queryByRole("img")).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("img", { name: "Chart" })).toHaveLength(2));
    for (const img of screen.getAllByRole("img")) {
      expect(img.getAttribute("src")).toBe(image);
      expect(img.getAttribute("referrerpolicy")).toBe("no-referrer");
    }
    expect(screen.getByRole("link").getAttribute("target")).toBe("_blank");
    expect(get.mock.calls.map(([path]) => path)).toEqual([base, `${base}/${id(2)}/inline-image`]);
    expect(signNote).not.toHaveBeenCalled();
  });

  it("leaves ambiguous, missing, wrong-article, path and non-image references as alt text", async () => {
    get.mockResolvedValue([file(2, "chart.png", "image/png"), file(3, "chart.png", "image/png"),
      file(4, "diagram.svg", "image/svg+xml"), file(5, "report.pdf", "application/pdf")]);
    const targets = ["chart.png", "missing.jpg", "CHART.png", uri(9), "../chart.png", "/chart.png",
      "//example.com/chart.png", "diagram.svg", uri(4), uri(5)];
    const markdown = targets.map(embed).join("\n\n") + "\n\n**Report** <script>bad()</script>";
    const { container } = render(<MarkdownContent agentNewsArticleId={article} markdown={markdown}/>);
    await act(async () => {});
    expect(get.mock.calls.map(([path]) => path)).toEqual([base]);
    expect(container.querySelector("img,script")).toBeNull();
    expect(container.textContent?.match(/Chart/g)).toHaveLength(targets.length);
    expect(screen.getByText("Report").tagName).toBe("STRONG");
  });

  it("keeps a successful image when another signing request fails", async () => {
    get.mockResolvedValueOnce([file(2, "chart.webp", "image/webp"), file(3, "photo.jpg", "image/jpeg")])
      .mockRejectedValueOnce(new Error("Unavailable")).mockResolvedValueOnce({ url: image });
    render(<MarkdownContent agentNewsArticleId={article} markdown="![Chart](chart.webp) ![Photo](photo.jpg)"/>);
    expect((await screen.findByRole("img", { name: "Photo" })).getAttribute("src")).toBe(image);
    expect(screen.queryByRole("img", { name: "Chart" })).toBeNull();
    expect(screen.getByText("Chart")).toBeTruthy();
  });

  it("blocks arbitrary remote, data, and blob images while keeping cached images, code, and links outside attachment lookup", () => {
    const markdown = [
      "`![Chart](chart.png)`",
      embed(image),
      embed("data:image/png;base64,AAAA"),
      embed("blob:https://example.com/1"),
      '<img src="https://example.com/raw-track.png" alt="raw">',
      embed(cachedImage),
      "[chart.png](https://example.com/report)",
    ].join("\n\n");
    render(<MarkdownContent agentNewsArticleId={article} markdown={markdown}/>);
    const imgs = screen.getAllByRole("img");
    expect(imgs).toHaveLength(1);
    expect(imgs[0].getAttribute("src")).toBe(cachedImage);
    expect(imgs[0].getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screen.getByRole("link").textContent).toBe("chart.png");
    expect(screen.getByText("![Chart](chart.png)").tagName).toBe("CODE");
    expect(get).not.toHaveBeenCalled();
  });

  it("discards an outstanding signature when the reader switches articles", async () => {
    let finish: (value: { url: string }) => void;
    get.mockResolvedValueOnce([file(2, "chart.png", "image/png")])
      .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
      .mockResolvedValueOnce([]);
    const { rerender } = render(<MarkdownContent agentNewsArticleId={article} markdown={embed("chart.png")}/>);
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    rerender(<MarkdownContent agentNewsArticleId={id(8)} markdown={embed("chart.png")}/>);
    await act(async () => finish({ url: image }));
    expect(screen.queryByRole("img")).toBeNull();
  });

  it("uses the existing Notes signer for note attachment images and links while blocking arbitrary remote images", async () => {
    signNote.mockResolvedValue({ data: { signedUrl: image }, error: null });
    render(
      <MarkdownContent
        markdown="![Chart](attachment://note-attachments/example/chart.png) ![Remote](https://other.example/pixel.png) [File](attachment://note-attachments/example/file.pdf)"
      />,
    );
    await waitFor(() => expect(screen.getByRole("img").getAttribute("src")).toBe(image));
    expect(screen.getAllByRole("img")).toHaveLength(1);
    expect(screen.getByRole("img").getAttribute("referrerpolicy")).toBe("no-referrer");
    expect(screen.getByRole("link").getAttribute("href")).toBe(image);
    expect(signNote).toHaveBeenCalledWith("note-attachments", "example/chart.png", 3600);
    expect(signNote).toHaveBeenCalledWith("note-attachments", "example/file.pdf", 3600);
    expect(get).not.toHaveBeenCalled();
  });

  it("blocks remote images and skips attachment signing in aiOnly mode", () => {
    render(
      <MarkdownContent
        aiOnly
        markdown="## Update\n\n![Leak](https://other.example/leak.png)\n\n[Source](https://example.com/article)"
      />,
    );
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.getByRole("link", { name: "Source" }).getAttribute("href")).toBe("https://example.com/article");
    expect(signNote).not.toHaveBeenCalled();
    expect(get).not.toHaveBeenCalled();
  });
});
