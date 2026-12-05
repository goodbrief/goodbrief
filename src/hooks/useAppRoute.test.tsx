import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { MemoryRouter, useLocation, useNavigate } from "react-router-dom";
import { AppRouteProvider, useRouteField, useRoutePanel } from "./useAppRoute";

afterEach(cleanup);
function Probe() {
  const [feed, setFeed] = useRouteField("feed");
  const [article, setArticle] = useRouteField("article");
  const [tags, setTags] = useRouteField("tags");
  const [settings, showSettings] = useRoutePanel("settings");
  const [ai, showAi] = useRoutePanel("ai");
  const [tab, setTab] = useRouteField("aiTab");
  const [panel] = useRouteField("panel");
  const [sub] = useRouteField("sub");
  const location = useLocation();
  const navigate = useNavigate();
  return <>
    <output data-testid="state">{JSON.stringify({feed, article, tags, settings, ai, tab, panel, sub})}</output>
    <output data-testid="url">{location.search}</output>
    <button onClick={() => { setFeed("feed-2"); setArticle("article-2"); setTags(p => [...p, "tag-2"]); }}>Open</button>
    <button onClick={() => showSettings(true)}>Settings</button>
    <button onClick={() => { showSettings(false); showAi(true); setTab("keys"); }}>Keys</button>
    <button onClick={() => navigate(-1)}>Back</button>
    <button onClick={() => navigate(1)}>Forward</button>
  </>;
}
const state = () => JSON.parse(screen.getByTestId("state").textContent!);
describe("URL as the navigation source of truth", () => {
  it("batches a navigation into one entry, then restores Back and Forward", async () => {
    render(<MemoryRouter initialEntries={["/?feed=feed-1&tags=tag-1"]}><AppRouteProvider><Probe /></AppRouteProvider></MemoryRouter>);
    fireEvent.click(screen.getByText("Open"));
    await waitFor(() => expect(state()).toMatchObject({feed:"feed-2",article:"article-2",tags:["tag-1","tag-2"]}));
    fireEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(state()).toMatchObject({feed:"feed-1",article:null,tags:["tag-1"]}));
    fireEvent.click(screen.getByText("Forward"));
    await waitFor(() => expect(state().article).toBe("article-2"));
  });
  it("deep links settings tabs and keeps panel transitions atomic", async () => {
    render(<MemoryRouter initialEntries={["/?panel=settings&mcp_authorize=keep"]}><AppRouteProvider><Probe /></AppRouteProvider></MemoryRouter>);
    expect(state().settings).toBe(true);
    fireEvent.click(screen.getByText("Keys"));
    await waitFor(() => expect(state()).toMatchObject({settings:false,panel:"connections",sub:"provider-keys"}));
    expect(screen.getByTestId("url").textContent).toContain("mcp_authorize=keep");
    fireEvent.click(screen.getByText("Back"));
    await waitFor(() => expect(state()).toMatchObject({settings:true,ai:false,tab:"recaps"}));
  });
});
