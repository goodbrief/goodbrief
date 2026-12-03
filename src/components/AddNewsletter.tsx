import { Modal } from "@/components/ui/modal";
import { useState } from "react";
import { X, Mail, Copy, Check, RefreshCw } from "lucide-react";
import { addNewsletterFeed } from "@/lib/api";
import { useToast } from "@/hooks/use-toast";

interface AddNewsletterProps {
  feedSubtype?: string;
  onClose: () => void;
  onFeedAdded: () => void;
}

export default function AddNewsletter({ onClose, onFeedAdded, feedSubtype }: AddNewsletterProps) {
  const { toast } = useToast();
  const [title, setTitle] = useState("");
  const [category, setCategory] = useState("Newsletters");
  const [creating, setCreating] = useState(false);
  const [createdAddress, setCreatedAddress] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);


  const handleCreate = async () => {
    if (!title.trim()) {
      toast({ title: "Name required", description: "Enter a name for this newsletter.", variant: "destructive" });
      return;
    }
    setCreating(true);
    try {
      const feed = await addNewsletterFeed(title.trim(), category.trim() || "Newsletters", feedSubtype);
      setCreatedAddress(feed.newsletterAddress || null);
      onFeedAdded();
      toast({ title: "Feed created!", description: "Subscribe using the generated email address." });
    } catch (err) {
      toast({ title: "Failed", description: (err as Error).message, variant: "destructive" });
    } finally {
      setCreating(false);
    }
  };

  const handleCopy = async () => {
    if (!createdAddress) return;
    await navigator.clipboard.writeText(createdAddress);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  return (
    <Modal label="Add newsletter" onClose={onClose}><div className="fixed inset-0 z-50 bg-foreground/40 backdrop-blur-sm flex items-end sm:items-center justify-center">
      <div className="bg-background rounded-t-2xl sm:rounded-2xl w-full max-w-md flex flex-col safe-bottom">
        <div className="flex items-center justify-between px-5 py-4 border-b border-border">
          <h2 className="font-serif text-lg font-semibold">Add Newsletter</h2>
          <button onClick={onClose} className="p-1 rounded-lg hover:bg-secondary transition-colors">
            <X className="w-5 h-5 text-muted-foreground" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {!createdAddress ? (
            <>
              <p className="text-sm text-muted-foreground">
                Create a unique email address for a newsletter. Subscribe with it, and incoming emails will appear as articles.
              </p>

              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Name</label>
                <input
                  value={title}
                  onChange={(e) => setTitle(e.target.value)}
                  placeholder="e.g. Morning Brew, The Hustle…"
                  className="mt-1 w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary"
                />
              </div>

              <div>
                <label className="text-xs font-medium text-muted-foreground uppercase tracking-wider">Category</label>
                <input
                  value={category}
                  onChange={(e) => setCategory(e.target.value)}
                  placeholder="Newsletters"
                  className="mt-1 w-full text-sm bg-secondary rounded-lg px-3 py-2.5 outline-none ring-1 ring-transparent focus:ring-primary"
                />
              </div>

              <button
                onClick={handleCreate}
                disabled={creating}
                className="w-full flex items-center justify-center gap-2 py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity disabled:opacity-50"
              >
                {creating ? <RefreshCw className="w-4 h-4 animate-spin" /> : <Mail className="w-4 h-4" />}
                Generate Email Address
              </button>
            </>
          ) : (
            <>
              <div className="text-center">
                <div className="w-12 h-12 rounded-full bg-primary/10 flex items-center justify-center mx-auto mb-3">
                  <span className="text-2xl">📧</span>
                </div>
                <h3 className="font-serif text-lg font-semibold mb-1">Feed Ready!</h3>
                <p className="text-sm text-muted-foreground">
                  Subscribe to <strong className="text-foreground">{title}</strong> using this email:
                </p>
              </div>

              <div className="flex items-center gap-2 p-3 rounded-lg bg-secondary">
                <code className="flex-1 text-sm text-foreground break-all select-all">{createdAddress}</code>
                <button
                  onClick={handleCopy}
                  className="flex-shrink-0 p-2 rounded-lg hover:bg-background transition-colors"
                >
                  {copied ? <Check className="w-4 h-4 text-primary" /> : <Copy className="w-4 h-4 text-muted-foreground" />}
                </button>
              </div>

              <p className="text-xs text-muted-foreground text-center">
                Use this address when subscribing. Incoming emails will automatically appear in your feed.
              </p>

              <button
                onClick={onClose}
                className="w-full py-2.5 rounded-lg bg-primary text-primary-foreground font-medium text-sm hover:opacity-90 transition-opacity"
              >
                Done
              </button>
            </>
          )}
        </div>
      </div>
    </div></Modal>
  );
}
