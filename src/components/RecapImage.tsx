import { useEffect, useState, type ImgHTMLAttributes, type ReactNode } from "react";
import { http } from "@/lib/http";
import { parseRecapAttachmentPath } from "../../api/src/lib/recapAttachmentPath";

type Props = ImgHTMLAttributes<HTMLImageElement> & { src: string; caption?: ReactNode };

function PrivateRecapImage({ src, caption, ...props }: Props) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string;
    http.getBlob(src, { signal: controller.signal, timeoutMs: 15000 }).then(blob => {
      if (!controller.signal.aborted) {
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      }
    }).catch(() => { /* Missing or inaccessible optional image. */ });
    return () => {
      controller.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [src]);

  return url ? <><img {...props} src={url} onError={() => setUrl(undefined)} />{caption}</> : null;
}

export function RecapImage({ src, caption, ...props }: Props) {
  if (parseRecapAttachmentPath(src)) return <PrivateRecapImage key={src} src={src} caption={caption} {...props} />;
  return <><img {...props} src={src} />{caption}</>;
}
