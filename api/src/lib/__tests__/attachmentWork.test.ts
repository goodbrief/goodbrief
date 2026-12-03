import {describe,it,expect,vi} from "vitest";
import {withAttachmentWork} from "../attachmentWork.js";
describe("attachment memory admission",()=>{
  it("bounds concurrent input bytes before work and releases after success/failure",async()=>{
    let release!:()=>void;const blocked=vi.fn();
    const first=withAttachmentWork(100*1024*1024,()=>new Promise<void>(resolve=>{release=resolve;}));
    await expect(withAttachmentWork(1,blocked)).rejects.toThrow("busy");expect(blocked).not.toHaveBeenCalled();
    release();await first;
    await expect(withAttachmentWork(100*1024*1024,async()=>{throw new Error("failed");})).rejects.toThrow("failed");
    expect(await withAttachmentWork(100*1024*1024,async()=>"released")).toBe("released");
  });
  it("bounds job count independently of size, without a growing queue",async()=>{
    const releases:(()=>void)[]=[];
    const tasks=[1,2].map(()=>withAttachmentWork(1,()=>new Promise<void>(resolve=>releases.push(resolve))));
    await expect(withAttachmentWork(1,async()=>{})).rejects.toThrow("busy");
    releases.forEach(fn=>fn());await Promise.all(tasks);
    for(const size of [0,-1,NaN,Infinity,104857601])await expect(withAttachmentWork(size,async()=>{})).rejects.toThrow("Invalid");
  });
});
