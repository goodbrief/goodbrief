import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SettingsPagePresentation } from "./SettingsSurface";
import NavCustomizer from "../NavCustomizer";
import SettingsSectionHeader from "./SettingsSectionHeader";
import { readFileSync } from "node:fs";
afterEach(cleanup);
describe("Shared settings presentation", () => {
  it("uses the same header and body in every settings section", () => {
    for (const file of ["AISettings","AdminErrorDashboard","AppearanceSettings","FeedImporter","IntegrationsSettings","McpSettings","NavCustomizer","NewsletterSettings","ProfileSettings","SourceHealth","TagManager"]) {
      const source = readFileSync(`${process.cwd()}/src/components/${file}.tsx`, "utf8");
      expect(source, file).toContain("<SettingsSectionHeader");
      expect(source, file).toContain("<SettingsSectionBody");
      expect(source, file).not.toMatch(/<h2[^>]*text-(?:2xl|xl|lg)/);
    }
  });
  it("embeds the real form without an overlay and keeps failed saves actionable", async () => {
    const change=vi.fn().mockRejectedValueOnce(new Error("Please retry")).mockResolvedValue(undefined), close=vi.fn(), back=vi.fn();
    const view=render(<SettingsPagePresentation><NavCustomizer open order={[]} hidden={[]} onChange={change} onClose={close} onBack={back}/></SettingsPagePresentation>);
    expect(view.container.querySelector(".fixed")).toBeNull();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.queryByRole("heading",{name:"Navigation"})).toBeNull(); // Workspace owns the heading.
    fireEvent.click(screen.getByRole("button",{name:"Save"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("Please retry");
    expect(close).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button",{name:"Save"}));
    await waitFor(()=>expect(close).toHaveBeenCalledOnce());
    expect(screen.queryByRole("button",{name:"Back to Settings"})).toBeNull();
  });
  it("preserves embedded section actions without repeating title/back/close chrome",()=>{
    render(<SettingsPagePresentation><SettingsSectionHeader title="Administration" onClose={vi.fn()} onBack={vi.fn()}><button>Refresh</button></SettingsSectionHeader></SettingsPagePresentation>);
    expect(screen.getByRole("button",{name:"Refresh"})).toBeInTheDocument();
    expect(screen.queryByRole("heading",{name:"Administration"})).toBeNull();
    expect(screen.queryByRole("button",{name:"Close settings"})).toBeNull();
  });
});
