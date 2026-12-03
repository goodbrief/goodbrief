import { useState } from "react";
import { Tag as TagIcon, Plus, X } from "lucide-react";
import { addTagToArticle, removeTagFromArticle, createTagInDb } from "@/lib/api";
import type { Tag } from "@/types/rss";

interface QuickTaggerProps {
  articleId: string;
  articleTags: string[];
  tags: Tag[];
  onTagsChanged: () => void;
  onTagCreated: () => void;
}

export default function QuickTagger({ articleId, articleTags, tags, onTagsChanged, onTagCreated }: QuickTaggerProps) {
  const [isAdding, setIsAdding] = useState(false);
  const [newTagName, setNewTagName] = useState("");
  const [busy, setBusy] = useState(false);

  const handleToggleTag = async (tagId: string, isActive: boolean) => {
    setBusy(true);
    try {
      if (isActive) {
        await removeTagFromArticle(articleId, tagId);
      } else {
        await addTagToArticle(articleId, tagId);
      }
      onTagsChanged();
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(false);
    }
  };

  const handleCreateTag = async () => {
    if (!newTagName.trim()) return;
    setBusy(true);
    try {
      const tag = await createTagInDb(newTagName.trim());
      await addTagToArticle(articleId, tag.id);
      setNewTagName("");
      setIsAdding(false);
      onTagCreated();
      onTagsChanged();
    } catch (err) {
      console.error(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={`flex flex-wrap items-center gap-2 ${busy ? "opacity-60 pointer-events-none" : ""}`}>
      <TagIcon className="w-3.5 h-3.5 text-muted-foreground" />
      {tags.map((tag) => {
        const isActive = articleTags.includes(tag.id);
        return (
          <button
            key={tag.id}
            onClick={() => handleToggleTag(tag.id, isActive)}
            className={`text-xs font-medium px-2.5 py-1 rounded-full transition-all duration-150 ${
              isActive ? "bg-tag text-tag-foreground ring-1 ring-accent/30" : "bg-secondary text-muted-foreground hover:bg-tag hover:text-tag-foreground"
            }`}
          >
            {tag.name}
            {isActive && <X className="w-3 h-3 ml-1 inline" />}
          </button>
        );
      })}
      {isAdding ? (
        <input
          autoFocus
          value={newTagName}
          onChange={(e) => setNewTagName(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter") handleCreateTag(); if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setIsAdding(false); } }}
          placeholder="Tag name…"
          className="text-xs px-2 py-1 rounded-full bg-secondary text-foreground outline-none ring-1 ring-border focus:ring-primary w-24"
        />
      ) : (
        <button onClick={() => setIsAdding(true)} className="text-xs text-muted-foreground hover:text-foreground flex items-center gap-0.5 px-2 py-1 rounded-full hover:bg-secondary transition-colors">
          <Plus className="w-3 h-3" /> New
        </button>
      )}
    </div>
  );
}
