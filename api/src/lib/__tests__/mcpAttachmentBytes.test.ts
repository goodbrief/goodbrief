import {describe,it,expect} from "vitest";
import {decodeMcpAttachment,MAX_MCP_ATTACHMENT_BYTES} from "../articleAttachmentUploads.js";

describe("MCP inline file decoding",()=>{
  it("preserves exact binary bytes and fits the unchanged request budget",()=>{
    const bytes=Buffer.alloc(MAX_MCP_ATTACHMENT_BYTES,255);
    const encoded=bytes.toString("base64");
    expect(decodeMcpAttachment(encoded)).toEqual(bytes);
    expect(Buffer.byteLength(JSON.stringify({jsonrpc:"2.0",id:1,method:"tools/call",params:{name:"upload_agent_news_attachment",arguments:{article_id:"a".repeat(36),upload_id:"b".repeat(36),file_name:"a".repeat(200),content_base64:encoded}}}))).toBeLessThan(256*1024);
  });
  it.each([undefined,null,12,{},"","Zg","Zg=","Zh==","Zg==\n","data:text/plain;base64,Zg==","!!!!","====","SGVsbG8_","SGVsbG8-",Buffer.alloc(MAX_MCP_ATTACHMENT_BYTES+1).toString("base64")])("rejects noncanonical, empty or oversized input %#",value=>{
    expect(()=>decodeMcpAttachment(value)).toThrow();
  });
});
