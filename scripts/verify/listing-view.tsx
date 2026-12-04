import { createRoot } from "react-dom/client";
import { ListingView } from "../../src/components/adapters/ListingView";
import "../../src/index.css";

const props = await (await fetch("/fixture.json")).json();
createRoot(document.getElementById("root")!).render(<ListingView {...props} />);
