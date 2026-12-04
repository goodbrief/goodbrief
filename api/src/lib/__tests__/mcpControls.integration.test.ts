import type { Pool } from "pg";
import {beforeAll,describe,it,expect,vi} from 'vitest';
import { useBaselineDatabase } from "../../test/baselineDatabase.js";
const state=vi.hoisted(()=>({pool:null as Pool | null,signed:vi.fn(async()=>['https://storage.googleapis.com/test-only']),storagePath:''}));
vi.mock('@google-cloud/storage',()=>({Storage:class {bucket(){return {file:(path:string)=>{state.storagePath=path;return {getSignedUrl:state.signed};}};}}}));
vi.mock('../db.js',()=>({getPool:()=>state.pool,query:(sql:string,args:unknown[])=>state.pool.query(sql,args),
  queryOne:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows[0]||null,
  queryRows:async(sql:string,args:unknown[])=>(await state.pool.query(sql,args)).rows}));
vi.mock('../secrets.js',()=>({getSecret:async()=>''}));
vi.mock('../firebase.js',()=>({getAuth:()=>({verifyIdToken:vi.fn()})}));
import { executeReadTool } from '../mcpReadTools.js';
import { scheduleTimeZone } from '../cloudResources.js';
import {executeControl} from '../mcpControlTools.js';
const url=process.env.MCP_TEST_DATABASE_URL;
describe.skipIf(!url)('MCP user controls through real UI routes and PostgreSQL',()=>{
  useBaselineDatabase(url, db => { state.pool = db; });
  beforeAll(async()=>{
    await state.pool.query(`INSERT INTO profiles(user_id,preferences) VALUES('alice','{"api_keys":{"gemini":"test-secret-not-returned"},"model_preferences":{"podcast_summary":"existing"}}'),('bob','{"model_preferences":{"digest":"bob-private"}}');
      INSERT INTO feeds(id,user_id,title,feed_type,url) VALUES('00000000-0000-4000-8000-000000000010','alice','Notes','notes','notes://local'),('00000000-0000-4000-8000-000000000020','bob','Notes','notes','notes://local');
      INSERT INTO articles(id,user_id,feed_id,content_source,note_folder,title,url) VALUES('00000000-0000-4000-8000-000000000001','alice','00000000-0000-4000-8000-000000000010','note','before','Note','notes://before'),
        ('00000000-0000-4000-8000-000000000002','bob','00000000-0000-4000-8000-000000000020','note','before','Note','notes://before');`);
  });
  it('accepts settings consent and rejects administrative permissions',async()=>{
    await state.pool.query(`INSERT INTO mcp_oauth_clients(client_id,client_name,redirect_uris) VALUES('fixture','Fixture','[]');
      INSERT INTO mcp_oauth_tokens(user_id,client_id,access_token_hash,refresh_token_hash,scope,access_expires_at,refresh_expires_at)
      VALUES('alice','fixture','fixture-access','fixture-refresh','articles:read',now(),now())`);
    await state.pool.query("UPDATE mcp_oauth_tokens SET write_permissions=ARRAY['settings']");
    await state.pool.query("INSERT INTO mcp_usage(user_id,tool_name,status,write_permission) VALUES('alice','fixture','ok','settings')");
    await expect(state.pool.query("UPDATE mcp_oauth_tokens SET write_permissions=ARRAY['admin']")).rejects.toMatchObject({code:'23514'});
    expect((await state.pool.query("SELECT write_permissions FROM mcp_oauth_tokens")).rows[0].write_permissions).toEqual(['settings']);
  });
  it('patches only the caller settings through the same PATCH handler as the UI',async()=>{
    const result=await executeControl('alice','update_user_settings',{settings:{model_preferences:{digest:'new-model'}}},new Set(['settings','ai_actions']));
    expect(result).toEqual({success:true});
    const rows=(await state.pool.query('SELECT user_id,preferences FROM profiles ORDER BY user_id')).rows;
    expect(rows[0].preferences.model_preferences).toEqual({podcast_summary:'existing',digest:'new-model'});
    expect(rows[0].preferences.api_keys.gemini).toBe('test-secret-not-returned');
    expect(rows[1].preferences.model_preferences.digest).toBe('bob-private');
  });
  it('reads and writes the owner time zone through MCP and clears to the installation default', async () => {
    const read = (owner: string) => executeReadTool(owner, new Set(['settings:read']), 'get_user_settings', {});
    const write = (time_zone: unknown) => executeControl('alice', 'update_user_settings', {settings:{time_zone}}, new Set(['settings','ai_actions']));
    const fallback = {settings:{time_zone:null},schedule_timezone:scheduleTimeZone};
    expect(await read('alice')).toMatchObject(fallback);
    for (const clear of [null, '']) {
      await write('Asia/Tokyo');
      for (const invalid of ['Bad/Zone', '+05:30', ' ', 7]) await expect(write(invalid)).rejects.toThrow('time_zone');
      expect(await read('alice')).toMatchObject({settings:{time_zone:'Asia/Tokyo'},schedule_timezone:'Asia/Tokyo'});
      expect(await read('bob')).toMatchObject(fallback);
      await write(clear);
      expect(await read('alice')).toMatchObject(fallback);
    }
  });
  it('can reset a custom prompt without erasing other feature prompts',async()=>{
    const rights=new Set(['settings','ai_actions']);
    await executeControl('alice','update_user_settings',{settings:{custom_prompts:{attachment_ocr:'read charts',crawler_diff:'custom'}}},rights);
    await executeControl('alice','update_user_settings',{settings:{custom_prompts:{crawler_diff:''}}},rights);
    const prefs=(await state.pool.query("SELECT preferences FROM profiles WHERE user_id='alice'")).rows[0].preferences;
    expect(prefs.custom_prompts).toEqual({attachment_ocr:'read charts',crawler_diff:''});
  });
  it('cannot rename another user folder even when its exact source ID is supplied',async()=>{
    const rights=new Set(['library']);
    await executeControl('alice','rename_note_folder',{feed_id:'00000000-0000-4000-8000-000000000020',name:'before',new_name:'attack'},rights);
    expect((await state.pool.query("SELECT note_folder FROM articles WHERE user_id='bob'")).rows[0].note_folder).toBe('before');
    await executeControl('alice','rename_note_folder',{feed_id:'00000000-0000-4000-8000-000000000010',name:'before',new_name:'after'},rights);
    expect((await state.pool.query("SELECT note_folder FROM articles WHERE user_id='alice'")).rows[0].note_folder).toBe('after');
  });
  it('binds publication upload size, non-overwrite and owner to the signed capability',async()=>{
    const result=await executeControl('alice','prepare_publication_upload',{file_name:'issue.pdf',size_bytes:4096},new Set(['library']));
    expect(state.storagePath).toMatch(/^alice\/publication-imports\//);
    expect(result.headers).toEqual({'Content-Type':'application/pdf','x-goog-content-length-range':'4096,4096','x-goog-if-generation-match':'0'});
    expect(state.signed).toHaveBeenCalledWith(expect.objectContaining({extensionHeaders:{'x-goog-content-length-range':'4096,4096','x-goog-if-generation-match':'0'}}));
  });
  it('creates and edits a standalone note with idempotent creation and owner checks',async()=>{
    const rights=new Set(['library']),args={feed_id:'00000000-0000-4000-8000-000000000010',request_id:'00000000-0000-4000-8000-000000000030',title:'My note',content:'<p>Research</p>'};
    const created=await executeControl('alice','create_note',args,rights);
    expect(created[0].title).toBe('My note');
    expect(await executeControl('alice','create_note',args,rights)).toEqual([]);
    await expect(executeControl('bob','update_note',{article_id:created[0].id,content:'overwrite'},rights)).rejects.toThrow('Note not found');
    await executeControl('alice','update_note',{article_id:created[0].id,content:'<p>Revised</p>'},rights);
    expect((await state.pool.query('SELECT content FROM articles WHERE id=$1',[created[0].id])).rows[0].content).toBe('<p>Revised</p>');
  });
});
