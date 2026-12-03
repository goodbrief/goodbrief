import {describe,it,expect} from 'vitest';
import {storyLibraryQuery} from '../storyLibraryQuery.js';

describe('story library query grammar',()=>{
  it('anchors every OR branch to explicit subjects without interpolating them',()=>{
    const q=storyLibraryQuery('"IQM Quantum" partnership OR contract',['IQM','IQMX']);
    expect(q.sql).toContain("((phraseto_tsquery('english',($2::text[])[4]) || phraseto_tsquery('english',($2::text[])[5])) && (");
    expect(q.values).toEqual(['IQM Quantum','partnership','contract','IQM','IQMX']);
    const malformed=storyLibraryQuery('bad (query',['IQM']);
    expect(malformed.values).toEqual(['bad (query','IQM']);
    expect(malformed.sql).toContain("($2::text[])[2]");
  });
  it('binds grouped alternatives to the subject and preserves phrases',()=>{
    const q=storyLibraryQuery('"IQM Quantum Computers" (earnings OR "Q3 2026" OR revenue)');
    expect(q.values).toEqual(['IQM Quantum Computers','earnings','Q3 2026','revenue']);
    expect(q.sql).toBe("(phraseto_tsquery('english',($2::text[])[1]) && ((plainto_tsquery('english',($2::text[])[2]) || phraseto_tsquery('english',($2::text[])[3])) || plainto_tsquery('english',($2::text[])[4])))");
  });
  it('gives implicit/explicit AND precedence over OR',()=>{
    expect(storyLibraryQuery('a b OR c AND d').sql).toBe("((plainto_tsquery('english',($2::text[])[1]) && plainto_tsquery('english',($2::text[])[2])) || (plainto_tsquery('english',($2::text[])[3]) && plainto_tsquery('english',($2::text[])[4])))");
  });
  it.each(['company (revenue OR)','(company','company)','-company','NOT company','"unfinished','('.repeat(18)+'x'+')'.repeat(18)])('falls back to literal AND for malformed/unsupported %s',text=>{
    expect(storyLibraryQuery(text)).toEqual({sql:"plainto_tsquery('english',($2::text[])[1])",candidateSql:"plainto_tsquery('english',($2::text[])[1])",values:[text]});
  });
  it('relaxes only positions, retaining every subject and Boolean branch',()=>{
    const q=storyLibraryQuery('Iran ("Epic Fury" OR "Pickaxe Mountain" OR strike OR nuclear)',['Iran','Strait of Hormuz']);
    expect(q.candidateSql).toBe(q.sql.replaceAll('phraseto_tsquery','plainto_tsquery'));
    expect(q.candidateSql).not.toContain('phraseto_tsquery');
    expect(q.values).toEqual(['Iran','Epic Fury','Pickaxe Mountain','strike','nuclear','Iran','Strait of Hormuz']);
  });
  it('never puts input text into SQL and bounds input',()=>{
    const q=storyLibraryQuery("company'; DROP TABLE articles; --");
    expect(q.sql).not.toContain('DROP');expect(q.sql).not.toContain('company');
    expect(storyLibraryQuery('x'.repeat(500)).values[0]).toHaveLength(200);
  });
});
