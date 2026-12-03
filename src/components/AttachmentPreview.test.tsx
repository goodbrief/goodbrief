import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
import { http } from "@/lib/http";
import AttachmentPreview from "./AttachmentPreview";
vi.mock("@/lib/http",()=>({http:{get:vi.fn(),getBlob:vi.fn()}}));
vi.mock("sonner",()=>({toast:{success:vi.fn(),error:vi.fn()}}));
const preview={file_name:"Research.pdf",mime_type:"application/pdf",indexing_status:"indexed",total_characters:20000,
  offset:12000,end_offset:18000,previous_offset:6000,next_offset:18000,
  parts:[{text:"Before <script>alert(1)</script> ",match:false},{text:"funding",match:true},{text:" after",match:false}],
  location:{offset:12600,revision:"12345678901234567890",page:3},match_location:{offset:12600},location_changed:false,
  preview_url:"https://app.goodbrief.co/?article=a&file=f",pdf_page_links_available:true};
const file={id:"f",file_name:"Research.pdf",mime_type:"application/pdf"};
const create=vi.fn(),revoke=vi.fn();
function Address(){const loc=useLocation();return <output data-testid="address">{loc.search}</output>;}
function open(query="?article=a&file=f&fileQuery=funding&fileOffset=12600&fileRevision=12345678901234567890",mime="application/pdf") {
  return render(<MemoryRouter initialEntries={[query]}><AppRouteProvider><AttachmentPreview articleId="a" file={{...file,mime_type:mime}} onClose={()=>{}} /><Address /></AppRouteProvider></MemoryRouter>);
}
describe("private attachment previews",()=>{
  beforeEach(()=>{
    vi.resetAllMocks();
    vi.mocked(http.get).mockResolvedValue(preview);
    vi.mocked(http.getBlob).mockResolvedValue(new Blob(["%PDF-1.7"],{type:"application/pdf"}));
    create.mockReturnValue("blob:private-file");
    const RealURL=globalThis.URL;
    vi.stubGlobal("URL",class extends RealURL {static createObjectURL=create;static revokeObjectURL=revoke;});
  });
  afterEach(()=>{cleanup();vi.unstubAllGlobals();});
  it("opens the matched passage with safely escaped highlights, without downloading the PDF",async()=>{
    const {container}=open();
    await screen.findByText("funding",{selector:"mark"});
    expect(http.get).toHaveBeenCalledWith("/api/articles/a/attachments/f/preview",expect.objectContaining({query:{query:"funding",offset:"12600",revision:"12345678901234567890"}}));
    expect(container.querySelector("script")).toBeNull();
    expect(http.getBlob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Next passage"}));
    await waitFor(()=>expect(screen.getByTestId("address").textContent).toContain("fileOffset=18000"));
  });
  it("loads the original PDF on request at the matching page and revokes its private blob",async()=>{
    const view=open();await screen.findByText("funding",{selector:"mark"});
    fireEvent.click(screen.getByRole("button",{name:"Original PDF"}));
    const frame=await screen.findByTitle("PDF preview: Research.pdf");
    expect(frame.getAttribute("src")).toBe("blob:private-file#page=3&view=FitH");
    expect(http.getBlob).toHaveBeenCalledWith("/api/articles/a/attachments/f/download",{timeoutMs:120000});
    view.unmount();expect(revoke).toHaveBeenCalledWith("blob:private-file");
  });
  it("previews raster images without a third-party viewer",async()=>{
    vi.mocked(http.get).mockResolvedValue({...preview,mime_type:"image/png",total_characters:0,parts:[],indexing_status:"no_text"});
    open("?article=a&file=f","image/png");
    const image=await screen.findByRole("img");expect(image.getAttribute("src")).toBe("blob:private-file");
    expect(screen.queryByTitle(/PDF preview/)).toBeNull();
  });
  it("keeps DOCX as escaped text and explains stale locations",async()=>{
    vi.mocked(http.get).mockResolvedValue({...preview,mime_type:"application/vnd.openxmlformats-officedocument.wordprocessingml.document",location_changed:true});
    open(undefined,"application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    await screen.findByText(/text index changed/);
    expect(screen.queryByRole("button",{name:"Original PDF"})).toBeNull();
    expect(http.getBlob).not.toHaveBeenCalled();
  });
  it("offers an explicit retry if the file is unavailable",async()=>{
    vi.mocked(http.get).mockRejectedValueOnce(new Error("File not found"));open();
    await screen.findByRole("alert");
    fireEvent.click(screen.getByRole("button",{name:"Retry"}));
    await screen.findByText("funding",{selector:"mark"});
    expect(http.get).toHaveBeenCalledTimes(2);
  });
  it("shows a slide-labelled escaped PPTX passage without downloading or embedding a deck",async()=>{
    const mime="application/vnd.openxmlformats-officedocument.presentationml.presentation";
    vi.mocked(http.get).mockResolvedValue({...preview,mime_type:mime,pdf_page_links_available:false});
    const {container}=open(undefined,mime);
    await screen.findByText("Slide 3");
    await screen.findByText(/speaker notes/);
    expect(container.querySelector("script,iframe,img")).toBeNull();
    expect(http.getBlob).not.toHaveBeenCalled();
    expect(screen.queryByRole("button",{name:"Original PDF"})).toBeNull();
  });
});
