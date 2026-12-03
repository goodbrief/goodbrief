import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render as renderView, screen, waitFor } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { AppRouteProvider } from "@/hooks/useAppRoute";
const render=(view:React.ReactNode)=>renderView(<MemoryRouter><AppRouteProvider>{view}</AppRouteProvider></MemoryRouter>);
vi.mock("@/lib/http",()=>({http:{get:vi.fn(),post:vi.fn(),del:vi.fn(),getBlob:vi.fn()}}));
vi.mock("sonner",()=>({toast:{success:vi.fn(),error:vi.fn(),info:vi.fn()}}));
import { http } from "@/lib/http";
import ArticleAttachments from "./ArticleAttachments";
import { toast } from "sonner";
const file={id:"file-id",file_name:"Research.pdf",size_bytes:1024,indexing_status:"indexed"};

describe("article file controls",()=>{
  beforeEach(()=>{vi.resetAllMocks();vi.mocked(http.get).mockImplementation(async path=>path.includes("ocr-settings")?{model:"gemini-3.8-flash",ready:true,reason:""}:[file]);});
  afterEach(()=>{cleanup();vi.unstubAllGlobals();});
  it("defaults OCR off and only sends explicit consent when checked",async()=>{
    vi.mocked(http.post).mockResolvedValueOnce({id:"new-file",url:"https://storage.googleapis.com/capability",headers:{}}).mockResolvedValueOnce({...file,id:"new-file",file_name:"Scan.pdf"});
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:true}));
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText("Research.pdf");
    const box=screen.getByRole("checkbox",{name:/Run OCR after upload/}) as HTMLInputElement;
    expect(box.checked).toBe(false);fireEvent.click(box);
    await screen.findByText(/gemini-3.8-flash/);
    fireEvent.change(screen.getByLabelText("Choose a file to attach"),{target:{files:[new File(["%PDF-"],"Scan.pdf")]}});
    await screen.findByText("Scan.pdf");
    expect(http.post).toHaveBeenCalledWith("/api/articles/article-id/attachments/new-file/complete",{file_name:"Scan.pdf",run_ocr:true},{timeoutMs:120000});
  });
  it("shows actual indexing status and keeps removal behind confirmation",async()=>{
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText("Research.pdf");
    expect(screen.getByText(/Text searchable/)).toBeTruthy();
    vi.spyOn(window,"confirm").mockReturnValue(false);
    fireEvent.click(screen.getByRole("button",{name:"Remove Research.pdf"}));
    expect(http.del).not.toHaveBeenCalled();
    vi.mocked(window.confirm).mockReturnValue(true);
    fireEvent.click(screen.getByRole("button",{name:"Remove Research.pdf"}));
    await waitFor(()=>expect(http.del).toHaveBeenCalledWith("/api/articles/article-id/attachments/file-id"));
    await waitFor(()=>expect(screen.queryByText("Research.pdf")).toBeNull());
  });
  it("distinguishes failed extraction from a missing attachment and offers retry",async()=>{
    vi.mocked(http.get).mockResolvedValue([{...file,indexing_status:"failed"}]);
    vi.mocked(http.post).mockResolvedValue(file);
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText(/text extraction failed/);
    fireEvent.click(screen.getByRole("button",{name:"Retry text extraction for Research.pdf"}));
    await screen.findByText(/Text searchable/);
    expect(http.post).toHaveBeenCalledWith("/api/articles/article-id/attachments/file-id/reindex",undefined,{timeoutMs:60000});
  });
  it("uploads 100 MiB directly without sending app credentials to storage, then finalizes",async()=>{
    const headers={"Content-Type":"application/pdf","x-goog-content-length-range":"104857600,104857600","x-goog-if-generation-match":"0"};
    vi.mocked(http.post).mockResolvedValueOnce({id:"new-file",url:"https://storage.googleapis.com/capability",headers}).mockResolvedValueOnce({...file,id:"new-file",file_name:"Large.pdf"});
    const put=vi.fn().mockResolvedValue({ok:true});vi.stubGlobal("fetch",put);
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText("Research.pdf");
    const large=new File(["%PDF-"],"Large.pdf",{type:"application/pdf"});
    Object.defineProperty(large,"size",{value:104857600});
    fireEvent.change(screen.getByLabelText("Choose a file to attach"),{target:{files:[large]}});
    await screen.findByText("Large.pdf");
    expect(http.post).toHaveBeenNthCalledWith(1,"/api/articles/article-id/attachments/upload-url",{file_name:"Large.pdf",size_bytes:104857600});
    expect(put).toHaveBeenCalledWith("https://storage.googleapis.com/capability",{method:"PUT",headers,body:large,signal:expect.any(AbortSignal),credentials:"omit"});
    expect(http.post).toHaveBeenNthCalledWith(2,"/api/articles/article-id/attachments/new-file/complete",{file_name:"Large.pdf"},{timeoutMs:120000});
  });
  it("rejects files over 100 MiB before requesting an upload",async()=>{
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText("Research.pdf");
    const large=new File(["x"],"Large.txt");Object.defineProperty(large,"size",{value:104857601});
    fireEvent.change(screen.getByLabelText("Choose a file to attach"),{target:{files:[large]}});
    expect(toast.error).toHaveBeenCalledWith("Files must be at most 100 MB.");
    expect(http.post).not.toHaveBeenCalled();
  });
  it("does not finalize a failed storage upload",async()=>{
    vi.mocked(http.post).mockResolvedValue({id:"new-file",url:"https://storage.googleapis.com/capability",headers:{}});
    vi.stubGlobal("fetch",vi.fn().mockResolvedValue({ok:false}));
    render(<ArticleAttachments articleId="article-id" />);
    await screen.findByText("Research.pdf");
    fireEvent.change(screen.getByLabelText("Choose a file to attach"),{target:{files:[new File(["text"],"Research.txt")]}});
    await waitFor(()=>expect(toast.error).toHaveBeenCalledWith("File upload failed. Please try again."));
    expect(http.post).toHaveBeenCalledTimes(1);
  });
});
