import type { Pool } from "pg";
import {beforeAll,describe,it,expect,vi} from 'vitest';
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const state=vi.hoisted(()=>({pool:null as Pool | null}));
vi.mock('../db.js',()=>({getPool:()=>state.pool}));
import {saveMetricObservation} from '../metricObservations.js';
const url=process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!url)('shared observation imports PostgreSQL',()=>{
  const id='00000000-0000-4000-8000-000000000001';
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async()=>{
    await state.pool.query("INSERT INTO stories(id,user_id,name,metric_config) VALUES($1,$2,'Fixture',$3)",[id,'alice',JSON.stringify({valueType:'percentage',dimensions:['BYD']})]);
  });
  it('serializes concurrent same-period imports, refuses conflicts and foreign owners',async()=>{
    const input={value:15,recorded_at:'2026-09-30',dimension:'BYD',source_url:'https://official.example/report'};
    const results=await Promise.all([saveMetricObservation('alice',id,input),saveMetricObservation('alice',id,input)]);
    expect(results.map(r=>r.status).sort()).toEqual(['created','duplicate']);
    expect((await state.pool.query('SELECT * FROM story_metric_values')).rowCount).toBe(1);
    await expect(saveMetricObservation('alice',id,{...input,value:16})).rejects.toThrow('different value');
    await expect(saveMetricObservation('bob',id,input)).rejects.toThrow('not found');
    await expect(saveMetricObservation('alice',id,{...input,dimension:'Typo'})).rejects.toThrow('Dimension');
    expect((await state.pool.query('SELECT value FROM story_metric_values')).rows[0].value).toBe('15');
    const corrected=await saveMetricObservation('alice',id,{...input,value:16,replace_existing_id:results[0].metric.id,expected_revision:0});
    expect(corrected.status).toBe('corrected');expect(corrected.metric.revision_history).toHaveLength(1);expect(corrected.metric.revision_history[0].value).toBe('15');
    await expect(saveMetricObservation('alice',id,{...input,value:17,replace_existing_id:results[0].metric.id,expected_revision:0})).rejects.toThrow('changed');
  });
});
