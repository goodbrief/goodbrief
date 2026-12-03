import type { File } from "@google-cloud/storage";

export async function readPrivateObject(file: File, maxBytes: number, timeoutMs = 30_000): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const stream = file.createReadStream();
    let size = 0;
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => stream.destroy(new Error("Private file download timed out")), timeoutMs);
    stream.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) stream.destroy(new Error("Private file exceeds its size limit"));
      else chunks.push(chunk);
    });
    stream.once("error", error => { clearTimeout(timer); reject(error); });
    stream.once("end", () => { clearTimeout(timer); resolve(Buffer.concat(chunks)); });
  });
}
