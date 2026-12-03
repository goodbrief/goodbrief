import {beforeAll,afterAll,describe,it,expect} from 'vitest';
import {Pool} from 'pg';
import {storyLibraryQuery} from '../storyLibraryQuery.js';
import {storyLibrarySearch} from '../storyLibrarySearch.js';
import {planNodes} from '../../test/queryPlan.js';

const url=process.env.MCP_TEST_DATABASE_URL;
const feed='00000000-0000-4000-8000-000000000080',tag='00000000-0000-4000-8000-000000000081';
describe.skipIf(!url)('Story library ordered exact recheck PostgreSQL',()=>{
  let pool:Pool;
  beforeAll(async()=>{
    const target=new URL(url!);
    if(!['localhost','127.0.0.1'].includes(target.hostname)||target.pathname!='/mcp_test')throw Error('Disposable DB only');
    pool=new Pool({connectionString:url,options:'-c search_path=story_library_recheck_test,public -c statement_timeout=10000'});
    await pool.query(`CREATE SCHEMA story_library_recheck_test;
      CREATE TABLE articles(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),user_id text,feed_id uuid,
        title text,url text,excerpt text,content text,ai_summary text,published_at timestamptz,content_source text,search_vec tsvector);
      CREATE TABLE article_tags(article_id uuid,tag_id uuid);
      CREATE INDEX article_search ON articles USING gin(search_vec);
      CREATE INDEX article_owner ON articles(user_id);
      CREATE INDEX article_tags_lookup ON article_tags(article_id,tag_id);
      INSERT INTO articles(user_id,title,search_vec,published_at)
        SELECT 'alice','Unrelated',to_tsvector('english','Unrelated gardening news'),'2026-01-01'
        FROM generate_series(1,20000);
      INSERT INTO articles(user_id,title,search_vec,published_at)
        SELECT 'alice','Recent non-phrase',to_tsvector('english','quartz something intervenes beacon'),'2026-01-01'
        FROM generate_series(1,1000);
      INSERT INTO articles(user_id,title,content,ai_summary,search_vec,published_at)
        SELECT 'alice','Old exact '||n,repeat('body ',4000),CASE WHEN n=35 THEN 'Saved summary' ELSE '' END,
          to_tsvector('english','quartz beacon'), '2001-01-01'::timestamptz+n*interval '1 day'
        FROM generate_series(1,35)n;
      INSERT INTO articles(user_id,title,search_vec,published_at)
        SELECT 'alice','Plan exact '||n,to_tsvector('english','planfixture exactmatch'),'2026-01-01'
        FROM generate_series(1,120)n;`);
    const texts=[
      'Iran Epic Fury strike','Iran Epic sudden Fury nuclear','Iran Pickaxe Mountain nuclear',
      'Strait of Hormuz tanker attack','Strait Hormuz tanker shipping','Strait wide of Hormuz shipping',
      'Theodore Roosevelt military deployment','Theodore another Roosevelt deployment',
      'Kataib Hezbollah military strike','Makin Island strike','George H.W. Bush military',
      'IQM Quantum contract','IQM many Quantum words contract','IQMX partnership',
      'Swiss AI-native Über company revenue','Swiss AI native Über company revenue',
      'Rock and roll music','Rock roll music','the and of',
    ];
    await pool.query(`INSERT INTO articles(user_id,feed_id,title,content,url,search_vec,published_at,content_source)
      SELECT owner,CASE WHEN n%2=0 THEN $2::uuid END,body,body,'https://test.invalid/'||n,
        to_tsvector('english',body),CASE WHEN n%3=0 THEN NULL ELSE '2000-01-01'::timestamptz END,
        CASE WHEN n%5=0 THEN 'story_update' END
      FROM unnest($1::text[]) WITH ORDINALITY AS t(body,n) CROSS JOIN (VALUES('alice'),('bob')) o(owner)`,[texts,feed]);
    await pool.query('INSERT INTO article_tags SELECT id,$1 FROM articles WHERE feed_id=$2',[tag,feed]);
    // Flush the GIN pending list from the bulk insert before measuring its steady-state plan.
    await pool.query('VACUUM (ANALYZE) articles');
    await pool.query('ANALYZE article_tags');
  },30000);
  afterAll(async()=>{if(pool){await pool.query('DROP SCHEMA story_library_recheck_test CASCADE');await pool.end();}});

  async function compare(term:string,subjects:string[]=[],owner='alice',feeds:string[]=[],tags:string[]=[]){
    const query=storyLibrarySearch(owner,term,subjects,feeds,tags);
    const got=(await pool.query(query.sql,query.values)).rows;
    const exact=storyLibraryQuery(term,subjects);
    // Deliberately simple independent reference: exact matching on all history
    // before sorting/limiting. This is the previous semantic contract.
    const expected=(await pool.query(`SELECT a.id FROM articles a WHERE a.user_id=$1
      AND coalesce(a.content_source,'')<>'story_update'
      AND (cardinality($3::uuid[])=0 OR a.feed_id=ANY($3::uuid[]))
      AND (cardinality($4::uuid[])=0 OR EXISTS(SELECT 1 FROM article_tags t WHERE t.article_id=a.id AND t.tag_id=ANY($4::uuid[])))
      AND a.search_vec @@ ${exact.sql}
      ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT 25`,query.values)).rows;
    expect(got.map(r=>r.id)).toEqual(expected.map(r=>r.id));
    return got;
  }
  it('reaches old exact matches past 1,000 newer lexical false positives, then limits bodies',async()=>{
    const hits=await compare('"quartz beacon"');
    expect(hits).toHaveLength(25);
    expect(hits[0]).toMatchObject({title:'Old exact 35',body:'Saved summary'});
    expect(hits[1].body).toHaveLength(16000);
    expect(hits[24].title).toBe('Old exact 11');
  });
  const subjects=['Iran','Strait of Hormuz','Theodore Roosevelt','Makin Island','Kataib Hezbollah',
    'Pickaxe Mountain','Epic Fury','Pete Hegseth','George H.W. Bush','George Washington','VLCC'];
  it.each([
    'Iran ("Epic Fury" OR "Pickaxe Mountain" OR strike OR nuclear)',
    '"Strait of Hormuz" (attack OR tanker OR VLCC OR shipping)',
    '("Theodore Roosevelt" OR "Makin Island" OR "Kataib Hezbollah") (deployment OR strike OR military)',
  ])('preserves the incident query and subject semantics: %s',async term=>{
    expect((await compare(term,subjects)).length).toBeGreaterThan(0);
  });
  it.each([
    '"Strait of Hormuz" OR ("IQM Quantum" AND contract)',
    '"George H.W. Bush" OR "AI-native Über"',
    '"Rock and roll" OR "the and of"',
    'IQM (contract OR)',
    '-company',
  ])('preserves stopword positions, punctuation, Unicode and fallback: %s',async term=>{
    await compare(term);
  });
  it('keeps subject phrases exact and every branch scoped',async()=>{
    const hits=await compare('contract OR partnership',['IQM Quantum','IQMX']);
    expect(hits.map(h=>h.title)).toEqual(expect.arrayContaining(['IQM Quantum contract','IQMX partnership']));
    expect(hits.map(h=>h.title)).not.toContain('IQM many Quantum words contract');
  });
  it('applies owner, feed, tag and generated-report exclusion before the result limit',async()=>{
    for(const owner of ['alice','bob','absent']){
      for(const [feeds,tags] of [[[feed],[]],[[],[tag]],[[feed],[tag]]] as [string[],string[]][]){
        await compare('Iran OR military OR contract OR tanker',[],owner,feeds,tags);
      }
    }
    expect(await compare('"quartz beacon"',[],'bob')).toEqual([]);
    expect(await compare('"quartz beacon"',[],'alice',[feed],[tag])).toEqual([]);
  });
  it('uses indexed lookups to recheck only the first 25 qualifying candidates',async()=>{
    const query=storyLibrarySearch('alice','"planfixture exactmatch"',[],[],[]);
    const plan=(await pool.query('EXPLAIN (ANALYZE, FORMAT JSON, TIMING OFF) '+query.sql,query.values)).rows[0]['QUERY PLAN'][0].Plan;
    const nodes=planNodes(plan);
    // The planner can scan this small fixture to discover candidates. The
    // expensive positional recheck must still use an index and stop at 25.
    const recheck=nodes.find(n=>n.Alias==='exact');
    expect(recheck).toBeDefined();
    expect(planNodes(recheck).some(n=>Boolean(n['Index Name']))).toBe(true);
    expect(recheck['Actual Loops']).toBe(25);
    const candidates=nodes.find(n=>n['Subplan Name']==='CTE candidates');
    expect(candidates?.['Actual Rows']).toBe(120);
    expect(nodes.find(n=>n['Subplan Name']==='CTE matched')?.['Actual Rows']).toBe(25);
  });
  it('can use the full-text index for candidate discovery',async()=>{
    const query=storyLibrarySearch('alice','"planfixture exactmatch"',[],[],[]);
    const client=await pool.connect();
    try {
      await client.query('BEGIN');
      // Test index eligibility separately from the default planner's cost estimates.
      await client.query('SET LOCAL enable_seqscan=off');
      const result=await client.query('EXPLAIN (FORMAT JSON) '+query.sql,query.values);
      const nodes=planNodes(result.rows[0]['QUERY PLAN'][0].Plan);
      const candidates=nodes.find(n=>n['Subplan Name']==='CTE candidates');
      expect(candidates).toBeDefined();
      expect(planNodes(candidates).some(n=>n['Index Name']==='article_search')).toBe(true);
    } finally {
      try {await client.query('ROLLBACK');} finally {client.release();}
    }
  });
});
