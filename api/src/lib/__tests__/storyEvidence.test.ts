import {describe,it,expect,vi,beforeEach} from 'vitest';
const mock=vi.hoisted(()=>({fetch:vi.fn()}));
vi.mock('../ssrf.js',()=>({safeFetch:mock.fetch}));
import {directStorySources,isGroundingRedirect,canonicalEvidenceUrl,normalizeComparableUrl,storyFailureCode,repairableStoryResponse,retryableStoryFailure,isProviderRateLimitError,storyHealthReasonInput,materializeStoryCitations,normalizeStoryCitations,sanitizeDiagnosticLink,collectValidationDiagnostics,storyEvidenceContext} from '../storyEvidence.js';
import {LLMRateLimitError,LLMProviderError} from '../llm.js';
import {processingErrorDiagnostics,transportFailureCode} from '../processingDiagnostics.js';
const redirect='https://vertexaisearch.cloud.google.com/grounding-api-redirect/test';
describe('Story evidence and safe diagnostics',()=>{
  it.each([401,402,403,404])('does not retry a confirmed provider contract/access rejection HTTP%s unchanged',status=>{
    expect(retryableStoryFailure({provider:'gemini',status,message:'Provider rejected request'})).toBe(false);
  });
  it('deduplicates shared evidence while retaining every citation and distinct excerpt',()=>{
    const evidence=Array.from({length:16},(_,i)=>({id:`W${i+1}`,title:`Source ${i+1}`,url:`https://official.example/${i}`,text:i<8?'First round':'Second round'}));
    const result=JSON.parse(storyEvidenceContext(evidence,140000));
    expect(result.map((e)=>e.id)).toEqual(evidence.map(e=>e.id));
    expect(result.map((e)=>e.url)).toEqual(evidence.map(e=>e.url));
    expect(result.filter((e)=>e.text)).toHaveLength(2);
    expect(result[1].text_ref).toBe('W1');expect(result[9].text_ref).toBe('W9');
    expect(evidence[1].text).toBe('First round'); // Existing checkpoints are not mutated.
  });
  it('bounds JSON-escaped and multibyte evidence by bytes, never silently dropping citations',()=>{
    const evidence=Array.from({length:4},(_,i)=>({id:`L${i}`,title:'Evidence',url:`https://example.test/${i}`,text:'漢字\\"\n'.repeat(1000)+i}));
    const serialized=storyEvidenceContext(evidence,2000);
    expect(Buffer.byteLength(serialized)).toBeLessThanOrEqual(2000);
    expect(JSON.parse(serialized)).toHaveLength(4);
    expect(()=>storyEvidenceContext(evidence,10)).toThrow('metadata exceeds');
  });
  it('preserves only safe route/status and nested transport codes, including cyclic causes',()=>{
    const error=Object.assign(new TypeError('fetch failed with SECRET'),{cause:{code:'UND_ERR_HEADERS_TIMEOUT',url:'https://secret'},provider:'gemini',credentialContext:{keyId:'own-gemini-grounding',model:'gemini-3.8-flash',key:'SECRET'}});
    expect(storyFailureCode(error)).toBe('transport_timeout');
    expect(processingErrorDiagnostics(error)).toMatchObject({provider:'gemini',keyId:'own-gemini-grounding',transportCode:'UND_ERR_HEADERS_TIMEOUT'});
    expect(JSON.stringify(processingErrorDiagnostics(error))).not.toContain('SECRET');
    expect(JSON.stringify(processingErrorDiagnostics(error))).not.toContain('secret');
    const cyclic: {code:string;cause?:unknown}={code:'SECRET'};cyclic.cause=cyclic;
    expect(transportFailureCode(cyclic)).toBeUndefined();
    expect(storyFailureCode({provider:'gemini',status:503})).toBe('provider_503');
  });
  beforeEach(()=>vi.resetAllMocks());
  it('resolves only exact provider-host redirects through bounded safe transport',async()=>{
    const cancel=vi.fn();
    mock.fetch.mockResolvedValue({url:'https://official.example/report',ok:true,body:{cancel}});
    const signal=new AbortController().signal;
    const result=await directStorySources([{url:redirect,title:'Official'},{url:'https://vertexaisearch.cloud.google.com.attacker.test/x'}],signal);
    expect(result[0].url).toBe('https://official.example/report');
    expect(mock.fetch).toHaveBeenCalledTimes(1);
    expect(mock.fetch.mock.calls[0][1]).toMatchObject({method:'HEAD',signal,timeoutMs:4000,maxBytes:65536});
    expect(cancel).toHaveBeenCalled();
  });
  it('retains a valid provider citation when publisher access is unavailable',async()=>{
    mock.fetch.mockRejectedValue(new Error('Blocked destination'));
    expect(await directStorySources([{url:redirect}],new AbortController().signal)).toEqual([{url:redirect}]);
    expect(mock.fetch).toHaveBeenCalledTimes(2);
  });
  it('does not swallow the overall run deadline',async()=>{
    const controller=new AbortController();controller.abort();
    await expect(directStorySources([{url:redirect}],controller.signal)).rejects.toThrow();
    expect(mock.fetch).not.toHaveBeenCalled();
  });
  it('assembles exact URLs from selected evidence IDs, including Markdown-sensitive paths',()=>{
    const result=materializeStoryCitations({evidence_ids:['W1'],report:'[Official](evidence:W1)',understanding:'[Prior evidence](evidence:W1)'},[{id:'W1',url:'https://official.example/report(2026)?a=1&b=2'}]);
    expect(result.report).toBe('[Official](https://official.example/report%282026%29?a=1&b=2)');
    expect(result.understanding).toContain('https://official.example/');
  });
  it('rejects unsafe evidence URLs while downgrading unknown or unselected evidence: links to plain text',()=>{
    const evidence=[{id:'W1',url:'https://official.example/report'}];
    expect(materializeStoryCitations({evidence_ids:[],report:'[Fake](evidence:W9) and [Unselected](evidence:W1)',understanding:'[Unknown](evidence:W9)'},evidence))
      .toMatchObject({report:'Fake and Unselected',understanding:'Unknown'});
    expect(()=>materializeStoryCitations({evidence_ids:['W1'],report:'[Bad](evidence:W1)',understanding:''},[{id:'W1',url:'javascript:alert(1)'}])).toThrow('unverified');
  });
  it('expands grouped citations without losing selected sources or readable labels',()=>{
    const evidence=[{id:'W29',url:'https://official.example/table'},{id:'W50',url:'https://official.example/filing'}];
    const result=materializeStoryCitations({evidence_ids:['W29','W50'],report:'[Sales table](evidence:W29, evidence:W50)',understanding:'[Baseline](evidence:W29; W50; W29)'},evidence);
    expect(result.report).toBe('[Sales table](https://official.example/table) [Sales table — supporting source 2](https://official.example/filing)');
    expect(result.understanding.match(/https:/g)).toHaveLength(2);
    expect(JSON.stringify(result)).not.toContain('evidence:');
  });
  it('normalises mixed, titled, case-variant and leftover evidence: text cleanly',()=>{
    const evidence=[{id:'W1',url:'https://official.example/report'}];
    expect(materializeStoryCitations({evidence_ids:['W1'],report:'[Keep](evidence:W1, evidence:W9)',understanding:''},evidence).report)
      .toBe('[Keep](https://official.example/report)');
    expect(materializeStoryCitations({evidence_ids:['W1'],report:'[Keep](evidence:W1, https://attacker.example)',understanding:''},evidence).report)
      .toBe('[Keep](https://official.example/report)');
    expect(materializeStoryCitations({evidence_ids:['W1'],report:'[Case](Evidence:W1) and [Titled](evidence:W1 "Official")',understanding:'Unresolved evidence:W1 and Evidence: none'},evidence))
      .toMatchObject({
        report:'[Case](https://official.example/report) and [Titled](https://official.example/report)',
        understanding:'Unresolved W1 and Evidence — none',
      });
  });
  it('normalises comparable URLs across scheme, host case, default port, trailing slash, fragment and tracking params',()=>{
    const base=normalizeComparableUrl('https://official.example/report?b=2&a=1');
    expect(normalizeComparableUrl('http://OFFICIAL.EXAMPLE:80/report/?a=1&utm_source=news&fbclid=xyz&gclid=1&mc_cid=2&mc_eid=3&b=2#top')).toBe(base);
    expect(normalizeComparableUrl('https://official.example:443/report?a=1&b=2')).toBe(base);
    expect(normalizeComparableUrl('https://user:pass@official.example/report')).toBeNull();
    expect(normalizeComparableUrl('javascript:alert(1)')).toBeNull();
  });
  it('records normalization counts and bounded, sanitized operator diagnostics without credentials or query strings',()=>{
    const evidence=[{id:'W1',url:'https://official.example/report',title:'Official'}];
    const {result,stats,droppedLinks}=normalizeStoryCitations({
      evidence_ids:['W1'],
      report:'[Good](http://OFFICIAL.EXAMPLE/report/?utm_source=x) [Bad](https://user:secret@unverified.example/a?token=SECRET_TOKEN#frag) [JS](javascript:alert(1))',
      understanding:'See https://other.example/b?api_key=SECRET2',
    },evidence);
    expect(result.report).toBe('[Good](https://official.example/report) Bad JS');
    expect(stats).toMatchObject({raw_url_normalized:1,dropped_unmatched:1,dropped_unsafe_scheme:1,neutralized_bare_url:1});
    expect(droppedLinks).toEqual(['https://unverified.example/a','javascript:alert(1)','https://other.example/b']);
    const diag=collectValidationDiagnostics({report:'<a href="https://user:pw@evil.example/x?secret=123">x</a>',understanding:''},new Error('Report contains disallowed HTML'),droppedLinks,stats);
    expect(diag?.offending_links).toContain('https://evil.example/x');
    expect(diag?.offending_links?.length).toBeLessThanOrEqual(5);
    expect(JSON.stringify(diag)).not.toContain('SECRET');
    expect(JSON.stringify(diag)).not.toContain('secret=123');
    const snippetDiag=collectValidationDiagnostics({report:'Draft [a](https://e.example/p?token=SECRET6 "t") [b](<https://e.example/q?token=SECRET7>) [d](data:text/plain,SECRET8) person@example.com',understanding:''},new Error('Report contains an unverified source link'),[],{});
    expect(JSON.stringify(snippetDiag)).not.toContain('SECRET');
    expect(JSON.stringify(snippetDiag)).not.toContain('person@example.com');
    expect(JSON.stringify(diag)).not.toContain('user:pw');
    expect(sanitizeDiagnosticLink(`https://example.com/${'a'.repeat(300)}?token=1`)?.length).toBeLessThanOrEqual(200);
    expect(sanitizeDiagnosticLink('data:text/html;base64,SGVsbG8=')).toBe('data:text/html');
    expect(collectValidationDiagnostics({report:'raw'},new SyntaxError('unexpected token'))).toBeNull();
  });
  it('classifies Gemini HTTP 429 errors as quota and retryable even when provider text mentions billing or spend cap',()=>{
    const billing429=new LLMRateLimitError('gemini','You exceeded your current quota, please check your plan and billing details and spend cap.');
    const status429=new LLMProviderError('gemini',429,'Quota exhausted; check billing account or 402 plan limits');
    const plain429={provider:'gemini',status:429,message:'billing plan limit 401'};
    for(const err of [billing429,status429,plain429]){
      expect(isProviderRateLimitError(err)).toBe(true);
      expect(retryableStoryFailure(err)).toBe(true);
      const reasonInput=storyHealthReasonInput(err);
      expect(reasonInput).toMatch(/429|quota/i);
      expect(reasonInput).not.toMatch(/billing|401|402|key|spend.?cap/i);
      expect(storyFailureCode(err)).toBe('provider_429');
    }
    const auth401=new LLMProviderError('gemini',401,'API_KEY_INVALID');
    expect(isProviderRateLimitError(auth401)).toBe(false);
    expect(retryableStoryFailure(auth401)).toBe(false);
    expect(storyHealthReasonInput(auth401)).toContain('API_KEY_INVALID');
  });
  it('never reflects provider payloads into diagnostic codes',()=>{
    expect(storyFailureCode(new Error('secret-key-in-provider-response'))).toBe('research_failed');
    expect(storyFailureCode(new Error('Report contains an unverified source link'))).toBe('unverified_citation');
    expect(storyFailureCode(new Error('Report contains disallowed HTML'))).toBe('disallowed_html');
    expect(repairableStoryResponse(new Error('Report contains disallowed HTML'))).toBe(true);
    expect(() => canonicalEvidenceUrl('not-a-url')).toThrow('Report contains an unverified source link');
    expect(storyFailureCode(new SyntaxError('private input'))).toBe('response_json');
    expect(storyFailureCode({code:'23503',message:'private row'})).toBe('database_23503');
    expect(repairableStoryResponse(new Error('Research incomplete; required checks could not be verified'))).toBe(false);
  });
  it('matches only exact HTTPS vertexaisearch grounding redirect URLs', () => {
    expect(isGroundingRedirect(redirect)).toBe(true);
    for (const bad of [
      'http://vertexaisearch.cloud.google.com/grounding-api-redirect/test',
      'https://vertexaisearch.cloud.google.com/other-path',
      'https://vertexaisearch.cloud.google.com.attacker.example/grounding-api-redirect/test',
      'https://attacker.example/?vertexaisearch.cloud.google.com/grounding-api-redirect/test',
      'not-a-url',
    ]) {
      expect(isGroundingRedirect(bad)).toBe(false);
    }
  });
});
