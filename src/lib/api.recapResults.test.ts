import { describe, expect, it, vi } from "vitest";
vi.mock("@/lib/firebase-auth",()=>({getIdToken:vi.fn(),getCurrentUser:vi.fn()}));
import { assertDigestRunSucceeded,digestRunIsPending } from "./api";
describe("Recap generation outcomes",()=>{
  it('distinguishes queued/running work from publication or failure',()=>{
    for(const status of ['queued','running']){
      const response={results:[{status}]};expect(digestRunIsPending(response)).toBe(true);
      expect(()=>assertDigestRunSucceeded(response)).toThrow();
    }
    expect(digestRunIsPending({results:[{status:'stopped'}]})).toBe(false);
    expect(digestRunIsPending({error:'failed',results:[{status:'queued'}]})).toBe(false);
  });
  it("never reports success when nothing ran",()=>{
    for(const value of [{results:[]},{},null,{results:[{status:"skipped",reason:"already exists"}]}]) expect(()=>assertDigestRunSucceeded(value)).toThrow();
  });
  it("accepts a published empty-period report without inventing a failure",()=>{
    for(const status of ["ok","success","empty"]) expect(()=>assertDigestRunSucceeded({results:[{status}]})).not.toThrow();
  });
});
