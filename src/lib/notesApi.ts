import type { FeedRow } from "@/types/apiRows";
import { http } from "@/lib/http";
import { getCurrentUser } from "@/lib/auth";
import type { Feed } from "@/types/rss";

const NOTES_FEED_URL = "notes://local";

type FolderRow = { name: string; count: number };

export async function getOrCreateNotesFeed(): Promise<Feed> {
  const user = getCurrentUser();
  if (!user) throw new Error("Not authenticated");

  // Lookup errors are swallowed (the old shim discarded the select error and
  // fell through to the insert) — only the create path may throw.
  let existing: FeedRow | null = null;
  try {
    const rows = await http.get<FeedRow[]>("/api/feeds", { query: { feed_type: "notes" } });
    existing = rows?.[0] ?? null;
  } catch {
    existing = null;
  }

  if (existing) {
    return {
      id: existing.id,
      title: existing.title,
      url: existing.url,
      category: existing.category || "Notes",
      icon: existing.icon || "📝",
      feedType: "notes",
      excludeFromAll: existing.exclude_from_all ?? true,
      includeInRecaps: existing.include_in_recaps ?? false,
      recapSignalOnly: existing.recap_signal_only ?? false,
      recapPrompt: existing.recap_prompt || undefined,
    };
  }

  const data = await http.post<FeedRow>("/api/feeds", {
    title: "Notes",
    url: NOTES_FEED_URL,
    category: "Notes",
    icon: "📝",
    feed_type: "notes",
    exclude_from_all: true,
    include_in_recaps: false,
  });

  return {
    id: data.id,
    title: data.title,
    url: data.url,
    category: "Notes",
    icon: "📝",
    feedType: "notes",
    excludeFromAll: true,
    includeInRecaps: false,
    recapSignalOnly: false,
    recapPrompt: undefined,
  };
}

export async function deleteNote(articleId: string): Promise<void> {
  await http.del(`/api/articles/${articleId}`);
}

/** Fetch distinct folder names for the current user's notes */
export async function getNoteFolders(notesFeedId: string): Promise<string[]> {
  const rows = await http.get<FolderRow[]>("/api/articles/note-folders", {
    query: { feed_id: notesFeedId },
  });
  return (rows ?? []).map((r) => r.name);
}

/** Move a note to a different folder (or clear it) */
export async function moveNote(articleId: string, folder: string | null): Promise<void> {
  await http.patch(`/api/articles/${articleId}`, { note_folder: folder });
}

/** Distinct folder names with note counts. */
export async function getNoteFoldersWithCounts(notesFeedId: string): Promise<{ folder: string; count: number }[]> {
  const rows = await http.get<FolderRow[]>("/api/articles/note-folders", {
    query: { feed_id: notesFeedId },
  });
  return (rows ?? []).map((r) => ({ folder: r.name, count: r.count }));
}

/** Rename a folder — bulk-update note_folder across all matching notes. */
export async function renameNoteFolder(notesFeedId: string, oldName: string, newName: string): Promise<void> {
  await http.post("/api/articles/note-folders/rename", {
    feed_id: notesFeedId,
    name: oldName,
    new_name: newName,
  });
}

/** Delete a folder — clears note_folder on its notes (leaving the notes intact and unfiled).
 *  Pass `deleteNotes=true` to also delete the notes themselves. */
export async function deleteNoteFolder(notesFeedId: string, name: string, deleteNotes: boolean): Promise<void> {
  await http.post("/api/articles/note-folders/delete", {
    feed_id: notesFeedId,
    name,
    delete_notes: deleteNotes,
  });
}
