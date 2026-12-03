/** Only expected upstream source problems are moved out of the default admin
 * view. Programming/SQL/model-contract errors must remain conspicuous. */
export function isManagedSourceError(functionName:string,message:string):boolean {
 if(!['sync-all-feeds','fetch-feed','fetch-youtube','fetch-x-feed','fetch-x-news','crawl-feed','polymarket-fetch'].includes(functionName))return false;
 if(/syntax|SQLSTATE|column.*does not exist|relation.*does not exist|upsert|constraint|schema|invalid.argument|TypeError|ReferenceError/i.test(message))return false;
 return /\b(401|402|403|404|410|429)\b|ENOTFOUND|EAI_AGAIN|ECONNRESET|ETIMEDOUT|missing.{0,30}key|key.{0,30}required|access denied|paywall|rate.limit|spend.?cap/i.test(message);
}
