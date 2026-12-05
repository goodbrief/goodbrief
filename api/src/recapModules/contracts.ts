import { CITATION_CONTRACT, BULLET_EMOJI_RULE, EPISODE_METADATA_RULE } from "../lib/prompts.js";
import { buildRecapPresentationPolicy } from "../lib/feedRecapPolicy.js";
import { appendRecapOutputLanguage } from "../lib/recapLanguage.js";
import { xRecapAttributionRule } from "../lib/xAttribution.js";
import type { RecapItem } from "./types.js";

export interface PromptContext {language?:string; deduplication?:{system:string;context:string}|null; user?:string; defaultPrompt?:string}
export function completeSummary(a:RecapItem) {
  return !!a.ai_summary && (a.feed_type!=="podcast"||a.podcast_transcript_status==="complete");
}
export function finishPrompt(base:string,pool:RecapItem[],ctx:PromptContext,legacyRules=""){
  let systemPrompt=base+CITATION_CONTRACT+BULLET_EMOJI_RULE;
  if(pool.some(a=>(a.feed_type==="youtube"||a.feed_type==="podcast")&&!completeSummary(a)))systemPrompt+=EPISODE_METADATA_RULE;
  systemPrompt+=legacyRules+buildRecapPresentationPolicy(pool);
  if(pool.some(a=>a.feed_type==="agent_news")) {
    systemPrompt += "\nAGENT NEWS TIMESTAMPS: Received by GoodBrief determines this report's arrival window; Published may be the earlier original X/source timestamp. A delayed delivery is eligible in its receipt window, not retroactively in an already finished recap. Do not describe the underlying event as new today merely because it was received today. Apply the same material-change/deduplication rules to both timestamps; never invent an updated publication date.";
  }
  systemPrompt+=xRecapAttributionRule(pool);
  if(pool.some((a)=>a.content_source==='story_update'||a.feed_type==='story'))systemPrompt+='\nFOLLOWED STORY UPDATES: Treat these as synthesized research, not independent corroboration. Merge overlapping findings with their underlying source articles rather than counting or summarizing the same event twice. Preserve the report’s caveats, observation dates and forecasts-versus-facts distinctions.';
  return appendRecapOutputLanguage(systemPrompt+(ctx.deduplication?.system??""),ctx.language);
}
