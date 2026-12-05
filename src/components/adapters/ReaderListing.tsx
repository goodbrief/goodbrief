import { useEffect, useState } from "react";
import { ApiError, http } from "@/lib/http";
import { useReaderTimeZone } from "@/hooks/useReaderTimeZone";
import { ListingView, type ListingViewProps } from "./ListingView";

interface ListingResponse {
  listing: ListingViewProps["viewDefinition"];
  network?: ListingViewProps["deps"]["network"];
  records: ListingViewProps["records"];
}

export default function ReaderListing({ path }: { path: string }) {
  const { zone } = useReaderTimeZone();
  const [data, setData] = useState<ListingResponse | null>(null);
  const [error, setError] = useState("");
  const [now] = useState(Date.now);
  useEffect(() => {
    const controller = new AbortController();
    http.get<ListingResponse>(path, { signal: controller.signal, retry: false }).then(response => {
      if (!controller.signal.aborted) setData(response);
    }).catch((err: unknown) => {
      if (!controller.signal.aborted) setError(err instanceof ApiError && err.status === 413
        ? "This listing exceeds the reader’s display limit." : "This listing could not be opened.");
    });
    return () => controller.abort();
  }, [path]);
  if (error) return <p role="alert">{error}</p>;
  if (!data) return <p role="status">Loading listings…</p>;
  return <ListingView viewDefinition={data.listing} records={data.records} deps={{ now, timeZone: zone, network: data.network }} />;
}
