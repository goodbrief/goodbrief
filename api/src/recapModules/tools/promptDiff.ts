/** Single unified hunk. Common leading/trailing lines are omitted without
 * allocating a quadratic edit matrix for long user-authored prompts. */
export function promptDiff(before:string,after:string):string {
  if(before===after)return "";
  const a=before.split("\n"),b=after.split("\n");
  let start=0,end=0;
  while(start<a.length&&start<b.length&&a[start]===b[start])start++;
  while(end<a.length-start&&end<b.length-start&&a[a.length-end-1]===b[b.length-end-1])end++;
  const removed=a.slice(start,a.length-end),added=b.slice(start,b.length-end);
  return ["--- saved","+++ proposed",`@@ -${start+(removed.length?1:0)},${removed.length} +${start+(added.length?1:0)},${added.length} @@`,
    ...removed.map(line=>"-"+line),...added.map(line=>"+"+line)].join("\n");
}
