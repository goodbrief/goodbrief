// Typed tags CRUD — closes the 3a spec gap so the shim's last table
// dependency can be removed in Phase 3f. Schema: tags(id, user_id, name,
// color, created_at) UNIQUE(user_id, name); article_tags has ON DELETE
// CASCADE to tags, so tag deletion needs no child cleanup.

import { Hono } from "hono";
import { requireAuth } from "../middleware/auth.js";
import { query, queryOne, queryRows } from "../lib/db.js";

export const tagsRoutes = new Hono();

tagsRoutes.get("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const rows = await queryRows(
      `SELECT id, name, color, created_at FROM tags WHERE user_id = $1 ORDER BY name`,
      [userId],
    );
    return c.json(rows);
  } catch (err: unknown) {
    console.error("GET /tags error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

tagsRoutes.post("/", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const body = await c.req.json().catch(() => ({}));
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    if (!name) return c.json({ error: "name required" }, 400);
    const color = typeof body?.color === "string" ? body.color : null;

    const row = await queryOne(
      `INSERT INTO tags (user_id, name${color ? ", color" : ""})
       VALUES ($1, $2${color ? ", $3" : ""})
       RETURNING id, name, color, created_at`,
      color ? [userId, name, color] : [userId, name],
    );
    return c.json(row);
  } catch (err: unknown) {
    if (String((err as Error)?.message || "").includes("duplicate key")) {
      return c.json({ error: "Tag already exists" }, 409);
    }
    console.error("POST /tags error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

tagsRoutes.patch("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const tagId = c.req.param("id");
    const body = await c.req.json().catch(() => ({}));

    const sets: string[] = [];
    const params: unknown[] = [];
    if (typeof body?.name === "string" && body.name.trim()) {
      params.push(body.name.trim());
      sets.push(`name = $${params.length}`);
    }
    if (typeof body?.color === "string") {
      params.push(body.color);
      sets.push(`color = $${params.length}`);
    }
    if (!sets.length) return c.json({ error: "Nothing to update" }, 400);

    params.push(tagId, userId);
    const row = await queryOne(
      `UPDATE tags SET ${sets.join(", ")}
       WHERE id = $${params.length - 1} AND user_id = $${params.length}
       RETURNING id, name, color, created_at`,
      params,
    );
    if (!row) return c.json({ error: "Tag not found" }, 404);
    return c.json(row);
  } catch (err: unknown) {
    if (String((err as Error)?.message || "").includes("duplicate key")) {
      return c.json({ error: "Tag already exists" }, 409);
    }
    console.error("PATCH /tags/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});

tagsRoutes.delete("/:id", requireAuth, async (c) => {
  try {
    const userId = c.get("userId");
    const tagId = c.req.param("id");
    // article_tags rows go via ON DELETE CASCADE.
    await query(`DELETE FROM tags WHERE id = $1 AND user_id = $2`, [tagId, userId]);
    return c.json({ ok: true });
  } catch (err: unknown) {
    console.error("DELETE /tags/:id error:", err);
    return c.json({ error: "An unexpected error occurred." }, 500);
  }
});
