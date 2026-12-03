/** PostgreSQL websearch_to_tsquery ignores parentheses. Compile the small
 * planner query grammar explicitly so `company (contract OR revenue)` cannot
 * silently become `(company AND contract) OR revenue`. Values stay parameters.
 * This is only for generated story queries, not a change to UI/MCP search. */
export function storyLibraryQuery(input: string, subjects: string[] = []): {sql: string; candidateSql: string; values: string[]} {
  const text=input.slice(0,200);
  const tokens=text.match(/"[^"\n]*"|[()]|[^\s()]+/g)||[];
  const values:string[]=[];
  let at=0;
  type Node={sql:string; candidateSql:string};
  const literal=(value:string,phrase=false):Node=>{
    values.push(phrase?value.slice(1,-1):value);
    return {sql:`${phrase?'phraseto_tsquery':'plainto_tsquery'}('english',($2::text[])[${values.length}])`,
      candidateSql:`plainto_tsquery('english',($2::text[])[${values.length}])`};
  };
  function atom(depth:number):Node {
    if(depth>16)throw Error('Query nesting');
    const token=tokens[at++];
    if(!token||token===')'||token==='OR'||token==='AND')throw Error('Query operand');
    if(token==='('){const node=or(depth+1);if(tokens[at++]!==')')throw Error('Query group');return node;}
    // Exclusions are unnecessary for discovery and risk unbounded negative-only
    // scans. Treat unsupported syntax as a literal AND query below.
    if(token==='NOT'||token.startsWith('-')||token.includes('"')&&!/^"[^"\n]+"$/.test(token))throw Error('Query syntax');
    return literal(token,token.startsWith('"'));
  }
  function and(depth:number):Node {
    let node=atom(depth);
    while(at<tokens.length&&tokens[at]!==')'&&tokens[at]!=='OR'){
      if(tokens[at]==='AND')at++;
      const right=atom(depth);node={sql:`(${node.sql} && ${right.sql})`,candidateSql:`(${node.candidateSql} && ${right.candidateSql})`};
    }
    return node;
  }
  function or(depth:number):Node {
    let node=and(depth);
    while(tokens[at]==='OR'){at++;const right=and(depth);node={sql:`(${node.sql} || ${right.sql})`,candidateSql:`(${node.candidateSql} || ${right.candidateSql})`};}
    return node;
  }
  const anchored=(node:Node)=>{
    const anchors=subjects.filter(s=>typeof s==='string'&&s.trim()).slice(0,12).map(s=>{
      values.push(s.trim().slice(0,100));
      return {sql:`phraseto_tsquery('english',($2::text[])[${values.length}])`,
        candidateSql:`plainto_tsquery('english',($2::text[])[${values.length}])`};
    });
    // Model-generated OR branches may be valid syntax but semantically too broad
    // (e.g. "IQM Quantum" partnership OR contract). Subject scope is structural,
    // outside the entire expression; no branch can escape it.
    // This grammar contains only positive AND/OR expressions. Removing phrase
    // positions therefore produces a conservative superset, never a cutoff.
    return {sql:anchors.length?`((${anchors.map(a=>a.sql).join(' || ')}) && (${node.sql}))`:node.sql,
      candidateSql:anchors.length?`((${anchors.map(a=>a.candidateSql).join(' || ')}) && (${node.candidateSql}))`:node.candidateSql,values};
  };
  try {
    const node=or(0);if(at!==tokens.length)throw Error('Query remainder');
    return anchored(node);
  } catch {
    // Malformed model output must not widen the search or become raw SQL.
    values.splice(0,values.length,text);
    const sql="plainto_tsquery('english',($2::text[])[1])";
    return anchored({sql,candidateSql:sql});
  }
}
