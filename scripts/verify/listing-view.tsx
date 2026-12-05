import { createRoot } from "react-dom/client";
import { ListingPreview } from "../../src/components/adapters/ListingPreview";
import "../../src/index.css";

const props = await (await fetch("/fixture.json")).json();
createRoot(document.getElementById("root")!).render(<ListingPreview {...props} />);
