import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TtsSettings } from "./TtsSettings";
import { listTtsVoices, previewTts, type TtsSettings as Settings } from "@/lib/ttsApi";
vi.mock("@/lib/http",()=>({http:{get:vi.fn(),post:vi.fn()}}));
vi.mock("@/lib/ttsApi",async importOriginal=>({...await importOriginal<typeof import("@/lib/ttsApi")>(),listTtsVoices:vi.fn(),previewTts:vi.fn()}));
const modern: Settings={provider:"gemini",model:"gemini-3.8-flash-lite-tts",voice:"Kore"};
function Editor({initial=modern}:{initial?:Settings}) {const [value,setValue]=useState(initial);return <TtsSettings value={value} onChange={setValue}/>;}
beforeEach(()=>{vi.clearAllMocks();URL.createObjectURL=vi.fn(()=>"blob:preview");URL.revokeObjectURL=vi.fn();});
afterEach(()=>cleanup());
describe("speech settings",()=>{
  it("never changes saved settings or calls providers on mount",()=>{
    const change=vi.fn(),value={provider:"xai" as const,voice:"ara",model:"saved-model"};
    render(<TtsSettings value={value} onChange={change}/>);
    expect(change).not.toHaveBeenCalled();expect(previewTts).not.toHaveBeenCalled();expect(listTtsVoices).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Voice ID")).toHaveValue("ara");
  });
  it("shows Flash as the Gemini default with styles and only current model choices",()=>{
    const change=vi.fn();render(<TtsSettings value={{provider:"gemini"}} onChange={change}/>);
    const select=screen.getByLabelText("Speech model") as HTMLSelectElement;
    expect(select).toHaveValue("gemini-3.8-flash-tts");
    expect(Array.from(select.options, option => option.value)).toEqual(["gemini-3.8-flash-tts","gemini-3.8-flash-lite-tts"]);
    expect(screen.getByLabelText("Delivery style")).toBeVisible();
    expect(change).not.toHaveBeenCalled();
  });
  it("keeps model and voice when editing style; changes are opt-in",()=>{
    const change=vi.fn();render(<TtsSettings value={modern} onChange={change}/>);
    fireEvent.change(screen.getByLabelText("Delivery style"),{target:{value:"Calm, clear newsreader."}});
    expect(change).toHaveBeenCalledWith({...modern,style:"Calm, clear newsreader."});
  });
  it("uses the live paginated catalog and selects a returned voice ID",async()=>{
    vi.mocked(listTtsVoices).mockResolvedValueOnce({voices:[{id:"first",name:"First",description:"Warm",language:"en-US",accent:"American"}],next_page_token:"next"}).mockResolvedValueOnce({voices:[{id:"second",name:"Second",description:"Clear",language:"en-GB",accent:"British"}]});
    render(<Editor/>);fireEvent.click(screen.getByText("Browse Gemini voices"));fireEvent.click(screen.getByRole("button",{name:"Search voices"}));
    await screen.findByText("First");fireEvent.click(screen.getByRole("button",{name:"Load more voices"}));await screen.findByText("Second");
    expect(listTtsVoices).toHaveBeenLastCalledWith(expect.objectContaining({page_token:"next"}));
    fireEvent.click(screen.getByText("Second"));expect(screen.getByLabelText("Voice ID")).toHaveValue("second");
  });
  it("previews the unsaved selection without saving it, then revokes the private blob",async()=>{
    vi.mocked(previewTts).mockResolvedValue(new Blob(["audio"],{type:"audio/wav"}));
    const change=vi.fn();const {unmount}=render(<TtsSettings value={modern} onChange={change}/>);
    fireEvent.click(screen.getByRole("button",{name:"Generate voice preview (uses quota)"}));
    await screen.findByLabelText("Generated voice preview");
    expect(previewTts).toHaveBeenCalledWith(modern,expect.any(String));expect(change).not.toHaveBeenCalled();
    unmount();expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:preview");
  });
  it("does not let a stale preview play after a model change",async()=>{
    let done:(value:Blob)=>void;
    vi.mocked(previewTts).mockReturnValue(new Promise(resolve=>{done=resolve;}));
    render(<Editor/>);fireEvent.click(screen.getByRole("button",{name:"Generate voice preview (uses quota)"}));
    fireEvent.change(screen.getByLabelText("Speech model"),{target:{value:"gemini-3.8-flash-tts"}});
    done!(new Blob(["old"]));await waitFor(()=>expect(screen.queryByLabelText("Generated voice preview")).toBeNull());
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });
  it("shows missing-key failures without changing a provider",async()=>{
    vi.mocked(previewTts).mockRejectedValue(new Error("Add your Gemini key"));render(<Editor/>);
    fireEvent.click(screen.getByRole("button",{name:"Generate voice preview (uses quota)"}));
    expect(await screen.findByRole("alert")).toHaveTextContent("Add your Gemini key");
    expect(screen.getByLabelText("Speech model")).toHaveValue(modern.model);
  });
});
