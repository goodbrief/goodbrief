// Per-instance memory admission, not an authorization boundary. Two small jobs
// may run together; total declared input stays <=100 MiB. No unbounded queue.
// Admission is synchronous, held across awaits and always released on failure.
let active=0, reserved=0;
const MAX_BYTES=100*1024*1024;
export class AttachmentWorkError extends Error {}
export async function withAttachmentWork<T>(bytes:number,work:()=>Promise<T>):Promise<T> {
  if(!Number.isSafeInteger(bytes)||bytes<1||bytes>MAX_BYTES)throw new AttachmentWorkError("Invalid attachment size.");
  if(active>=2||reserved+bytes>MAX_BYTES)throw new AttachmentWorkError("Attachment processing is busy. Retry shortly using the same upload ID; do not upload another copy.");
  active++;reserved+=bytes;
  try{return await work();}finally{active--;reserved-=bytes;}
}
