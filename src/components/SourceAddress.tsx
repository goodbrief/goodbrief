import { Copy } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { Button } from "./ui/button";
import { Input } from "./ui/input";

export default function SourceAddress({ address }: { address: string }) {
  const { toast } = useToast();
  async function copy() {
    try {
      await navigator.clipboard.writeText(address);
      toast({ title: "Email address copied" });
    } catch {
      toast({ title: "Select the address to copy it manually", variant: "destructive" });
    }
  }
  return <div className="flex items-center gap-2">
    <Input readOnly aria-label="Inbound address" value={address} onFocus={e => e.target.select()} className="h-8 min-w-0 font-mono text-xs" />
    <Button type="button" size="icon" variant="ghost" aria-label="Copy email address" onClick={copy}><Copy className="h-4 w-4" /></Button>
  </div>;
}
