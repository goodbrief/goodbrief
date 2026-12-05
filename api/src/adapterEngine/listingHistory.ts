import { bindingParents, recordArticleGuard } from "./persistence.js";

// Bindings only advance within one owned definition. The pin stores the names
// that changed type or disappeared for each earlier revision, once per version.
export const versionInHistory = (alias: "o" | "newer") =>
  `(${alias}.definition_version_id=b.definition_version_id OR b.listing_history ? ${alias}.definition_version_id::text)`;

// An empty union means every historical revision has the same field names and types.
export const allFieldsCompatible = "(b.listing_history->'legacy'='[]'::jsonb)";
export const recordFields = "(CASE WHEN cardinality(r.listing_excluded_fields)=0 THEN r.fields ELSE r.fields-r.listing_excluded_fields END)";
const mask = "(b.listing_history->o.definition_version_id::text)";
export const observationSnapshot = "(o.fields || coalesce(o.resolution,'{}'))";
export const observationFields = `(CASE WHEN coalesce(jsonb_array_length(${mask}),0)=0 THEN ${observationSnapshot}
  ELSE ${observationSnapshot}-ARRAY(SELECT jsonb_array_elements_text(${mask})) END)`;
export const compatibleSlot = (name: string) => `NOT coalesce(${mask} ? ${name},false)`;

export const hasListingPopulation = `(EXISTS (SELECT 1 FROM adapter_records r
    WHERE r.user_id=b.user_id AND r.binding_id=b.id AND r.feed_id=b.feed_id AND ${recordArticleGuard})
  OR (v.definition #>> '{view,listing,population}'='observations' AND EXISTS (SELECT 1 FROM adapter_record_observations o
    WHERE o.binding_id=b.id AND o.user_id=b.user_id AND o.identity_key IS NULL AND ${versionInHistory("o")})))`;

// An issue copy can supply a newer observation while the published child keeps
// its ID and article. Split the sparse overrides from the ordinary record scan
// so the ordinary branch still uses the declared-search GIN index. Seek the
// two linked rows by primary key even before an import has planner statistics.
const issueCopies = `SELECT child.id,child.user_id,child.binding_id,child.feed_id,child.article_id,child.created_at,
    link.identity_key,child.observed_at AS published_at,link.representative,
    o.id AS observation_id,o.observed_at,o.definition_version_id,o.fields || coalesce(o.resolution,'{}') AS fields
  FROM adapter_issue_copy_children link
  JOIN LATERAL (
    SELECT id,user_id,binding_id,feed_id,article_id,created_at,observed_at FROM adapter_records WHERE id=link.record_id LIMIT 1
  ) child ON child.user_id=link.user_id AND child.binding_id=link.binding_id
  JOIN LATERAL (
    SELECT id,user_id,binding_id,identity_key,copied,observed_at,definition_version_id,fields,resolution
    FROM adapter_record_observations WHERE id=link.copy_head_id LIMIT 1
  ) o ON o.user_id=link.user_id
    AND o.binding_id=link.binding_id AND o.identity_key=link.identity_key AND o.copied
  JOIN feed_adapter_bindings b ON b.id=child.binding_id AND b.user_id=child.user_id AND b.feed_id=child.feed_id
  WHERE link.user_id=$1 AND b.publish_mode='issue' AND ${versionInHistory("o")}`;

// A live issue has one child per delivery. Compare its listing identity across
// all visible revisions before applying text, facet, date or cursor predicates.
// The owner is parameter one in every reader. Build the set of superseded
// live children once, even when a new copy has invalidated planner estimates.
export const latestIssueRecord = `r.id NOT IN (SELECT current_record_id FROM (
  SELECT o.current_record_id, row_number() OVER (PARTITION BY o.binding_id,o.identity_key
    ORDER BY o.observed_at DESC,o.card_index DESC,o.observation_key DESC) AS position
  FROM feed_adapter_bindings b JOIN adapter_record_observations o ON o.user_id=b.user_id AND o.binding_id=b.id
  JOIN LATERAL (SELECT user_id,binding_id,feed_id FROM adapter_records WHERE id=o.current_record_id LIMIT 1) child
    ON child.user_id=b.user_id AND child.binding_id=b.id AND child.feed_id=b.feed_id
  WHERE b.user_id=$1 AND b.publish_mode='issue' AND NOT o.copied AND o.current_record_id IS NOT NULL
    AND ${versionInHistory("o")}
) ranked WHERE position>1)`;

function projectedRecords(includeEarlierChildren = false) {
  const override = includeEarlierChildren ? "c.representative AND c.observed_at>c.published_at"
    : "NOT c.representative OR c.observed_at>c.published_at";
  return `(WITH copies AS MATERIALIZED (${issueCopies})
  SELECT p.id,p.user_id,p.binding_id,p.feed_id,p.article_id,p.created_at,p.identity_key,p.observed_at,p.fields,
    p.listing_version_id,p.listing_excluded_fields,p.search_fields,NULL::uuid AS copy_observation_id
  FROM adapter_records p WHERE p.id NOT IN (SELECT c.id FROM copies c WHERE ${override})
  UNION ALL
  SELECT c.id,c.user_id,c.binding_id,c.feed_id,c.article_id,c.created_at,c.identity_key,c.observed_at,c.fields,
    c.definition_version_id,mask.excluded,ARRAY(SELECT names.field_name FROM jsonb_array_elements_text(coalesce(
        v.definition #> '{view,listing,searchFields}',v.definition #> '{view,searchFields}','["title","description"]')) AS names(field_name)
      WHERE NOT names.field_name=ANY(mask.excluded)),c.observation_id
  FROM copies c JOIN (${bindingParents}) ON b.id=c.binding_id AND b.user_id=c.user_id AND b.feed_id=c.feed_id
  CROSS JOIN LATERAL (SELECT ARRAY(SELECT jsonb_array_elements_text(b.listing_history->c.definition_version_id::text)) AS excluded) mask
  WHERE c.representative AND c.observed_at>c.published_at) r`;
}

export const listingRecords = projectedRecords();
const parents = `JOIN (${bindingParents}) ON b.id=r.binding_id AND b.user_id=r.user_id AND b.feed_id=r.feed_id`;
export const listingRecordParents = `${listingRecords} ${parents}`;
export const issueArchiveParents = `${projectedRecords(true)} ${parents}`;
