import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks=vi.hoisted(()=>({query:vi.fn(),release:vi.fn(),remove:vi.fn(),file:vi.fn()}));
vi.mock("../db.js",()=>({getPool:()=>({connect:async()=>({query:mocks.query,release:mocks.release})})}));
vi.mock("@google-cloud/storage",()=>({Storage:class {bucket(){return {file:mocks.file};}}}));
import { cleanupArticleAttachments } from "../articleAttachmentStorage.js";

describe("durable attachment cleanup",()=>{
  const path="alice/article-attachments/file-id";
  beforeEach(()=>{
    vi.resetAllMocks();
    mocks.file.mockReturnValue({delete:mocks.remove});
    mocks.query.mockImplementation(async(sql:string)=>({rows:sql.startsWith("SELECT storage_path")?[{storage_path:path,user_id:"alice"}]:[]}));
  });
  it("deletes abandoned bytes only after the reservation expires",async()=>{
    await cleanupArticleAttachments("alice");
    expect(mocks.query).toHaveBeenCalledWith(expect.stringContaining("not_before<=now()"),["alice"]);
    expect(mocks.file).toHaveBeenCalledWith(path);
    expect(mocks.remove).toHaveBeenCalledWith({ignoreNotFound:true});
    expect(mocks.query).toHaveBeenCalledWith("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[path]);
  });
  it("never erases a published file if a duplicate completion crashed after reserving cleanup",async()=>{
    mocks.query.mockImplementation(async(sql:string)=>({rows:sql.startsWith("SELECT storage_path")?[{storage_path:path,user_id:"alice"}]:sql.startsWith("SELECT id FROM article_attachments")?[{id:"file-id"}]:[]}));
    await cleanupArticleAttachments();
    expect(mocks.file).not.toHaveBeenCalled();
    expect(mocks.query).toHaveBeenCalledWith("DELETE FROM article_attachment_cleanup WHERE storage_path=$1",[path]);
  });
  it("retains failed storage deletions for the next cleanup pass",async()=>{
    mocks.remove.mockRejectedValue(new Error("temporary storage failure"));
    await cleanupArticleAttachments();
    expect(mocks.query.mock.calls.some(([sql])=>sql.startsWith("DELETE"))).toBe(false);
    expect(mocks.query).toHaveBeenCalledWith("COMMIT");
  });
});
