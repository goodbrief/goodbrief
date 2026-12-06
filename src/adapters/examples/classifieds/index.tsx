import { lazy } from "react";
import { Tags } from "lucide-react";
import type { UiAdapter } from "../../types";

const AddNewsletter = lazy(() => import("@/components/AddNewsletter"));
const subtype = "listing_bulletin";

export const classifieds: UiAdapter = {
  newsletter: {
    subtype, nav: { key: "listing_bulletins", label: "Listing bulletins", emoji: "🏷️" }, Icon: Tags,
    emptyText: "No classifieds feeds yet.",
    Add: props => <AddNewsletter {...props} feedSubtype={subtype} />,
    View: ({ articles, loading, onSelectArticle, hasMore, loadingMore, onLoadMore }) => {
      if (loading) return <p>Loading listings…</p>;
      return <section aria-label="Classified listings">
        {articles.length === 0 && <p>No listings received yet.</p>}
        <ul>{articles.map(article =>
          <li key={article.id}><button onClick={() => onSelectArticle(article.id)}>{article.title}</button></li>
        )}</ul>
        {hasMore && <button disabled={loadingMore} onClick={onLoadMore}>Load more listings</button>}
      </section>;
    },
    prompt: {
      id: "classifieds_summary", label: "Listing summary", description: "Suggested listing summary.",
      fallback: "Summarize the available items.", help: "The deterministic listing parser uses no model.",
    },
  },
};
