import { describe, expect, it } from 'vitest';
import { headlineParts, chronologicalSearchSql, lightChronologicalSearchSql, searchMatchesSql } from './articleSearch.js';

describe('search match transport', () => {
  it('materializes the chronological ID page before enrichment and keeps light rows body-free',()=>{
    expect(lightChronologicalSearchSql).toContain('page AS MATERIALIZED');
    expect(lightChronologicalSearchSql).toContain("left(coalesce(a.excerpt,''),1000)");
    expect(lightChronologicalSearchSql).not.toContain('SELECT a.*');
    expect(lightChronologicalSearchSql).not.toContain('ts_headline');
    expect(lightChronologicalSearchSql.split('SELECT a.id,a.feed_id')[0]).toBe(chronologicalSearchSql.split('SELECT a.*')[0]);
  });
  it('returns structured highlights instead of executable markup', () => {
    expect(headlineParts('Before <mark>Skalar</mark> after <img src=x onerror=alert(1)>')).toEqual([
      {text:'Before ',match:false}, {text:'Skalar',match:true},
      {text:' after <img src=x onerror=alert(1)>',match:false},
    ]);
  });
  it('keeps multiple highlights and handles negative-only matches', () => {
    expect(headlineParts('<mark>taxes</mark> and <mark>tax</mark>').filter(p => p.match).map(p => p.text)).toEqual(['taxes','tax']);
    expect(headlineParts('No positive highlight')).toEqual([{text:'No positive highlight',match:false}]);
    expect(headlineParts('')).toEqual([]);
  });
  it('sorts the complete candidate set by date before limiting', () => {
    expect(chronologicalSearchSql).toContain('ORDER BY a.published_at DESC NULLS LAST,a.id DESC LIMIT $3');
    expect(chronologicalSearchSql).not.toContain('search_articles_full(');
    expect(chronologicalSearchSql).toContain('full_matches AS MATERIALIZED');
    expect(chronologicalSearchSql).toContain('(SELECT count(*) FROM recent_hits)<$3');
    expect(chronologicalSearchSql).toContain('(SELECT count(*) FROM recent)=greatest(256,$3::int*8)');
  });
  it('bounds snippets and scopes both child and parent ownership', () => {
    expect(searchMatchesSql).toContain('pt.user_id=$1 AND pt.article_id=ANY($3::uuid[])');
    expect(searchMatchesSql).toContain('c.user_id=$1 AND c.article_id=ANY($3::uuid[])');
    expect(searchMatchesSql).toContain('x.user_id=$1 AND x.article_id=ANY($3::uuid[])');
    expect(searchMatchesSql.match(/a.user_id=\$1/g)?.length).toBe(4);
  });
});
