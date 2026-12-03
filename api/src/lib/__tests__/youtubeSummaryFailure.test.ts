import { describe,it,expect } from 'vitest';
import { youtubeSummaryFailure } from '../youtubeSummaryFailure.js';
import { LLMProviderError,LLMRateLimitError,LLMTransientError } from '../llm.js';
import { YOUTUBE_ACCESS_DENIED } from '../youtubeAvailability.js';
import { processingFailureReason } from '../processingFailures.js';
import { adminSignal } from '../adminAlertPolicy.js';

const context={userId:'alice',keySource:'custom' as const,keyId:'own-gemini' as const,model:'gemini-3.8-flash',feature:'story-youtube'};
describe('shared safe YouTube summary failure policy',()=>{
  it('explains an ambiguous Gemini 403 without blaming a key or declaring the video private',()=>{
    const failure=youtubeSummaryFailure(new LLMProviderError('gemini',403,'PRIVATE-PAYLOAD https://private/?token=secret',context,'stream'));
    expect(failure).toMatchObject({status:403,error:YOUTUBE_ACCESS_DENIED,reason:'access',terminal:true,managed:true,
      diagnostics:{provider:'gemini',httpStatus:403,keyId:'own-gemini',model:'gemini-3.8-flash',code:'youtube_access_denied'}});
    expect(failure.error).toContain('did not identify');
    expect(failure.error).not.toContain('video is private');
    expect(JSON.stringify(failure)).not.toMatch(/PRIVATE-PAYLOAD|token=secret/);
    expect(processingFailureReason(new Error(failure.error))).toBe(failure.error);
  });
  it.each([401,402])('stops denied authorization/billing %i without a network explanation',status=>{
    const failure=youtubeSummaryFailure(new LLMProviderError('gemini',status,'PRIVATE-PAYLOAD',context));
    expect(failure).toMatchObject({status:403,reason:'credentials',terminal:true,retryable:false});
    expect(failure.error).toContain('AI Settings');expect(failure.error).not.toContain('PRIVATE-PAYLOAD');
  });
  it.each([new LLMRateLimitError('gemini','PRIVATE-PAYLOAD',context),new LLMTransientError('gemini','PRIVATE-PAYLOAD',context)])('retains capacity status without promising an unqueued retry',error=>{
    const failure=youtubeSummaryFailure(error);
    expect([429,503]).toContain(failure.status);expect(failure.retryable).toBe(true);
    expect(failure.error).not.toMatch(/Automatic work will retry|PRIVATE-PAYLOAD/);
  });
  it('retains bounded input handling and never leaks a provider body or unknown exception',()=>{
    const failure=youtubeSummaryFailure(new LLMProviderError('gemini',400,'PRIVATE-PAYLOAD',context));
    expect(failure).toMatchObject({status:422,reason:'format',terminal:false});
    expect(failure.error).toContain('may not be ready');
    expect(youtubeSummaryFailure(new Error('PRIVATE-PAYLOAD')).error).not.toContain('PRIVATE-PAYLOAD');
    expect(youtubeSummaryFailure(new Error('Empty YouTube summary')).diagnostics.code).toBe('youtube_empty_summary');
    expect(youtubeSummaryFailure(new Error('Unavailable video'))).toMatchObject({status:422,terminal:true});
  });
  it.each([new TypeError('cannot read properties PRIVATE-PAYLOAD'),new Error('column ai_summary does not exist PRIVATE-PAYLOAD'),new LLMProviderError('gemini',400,'unsupported model PRIVATE-PAYLOAD',context)])('keeps actual application/database/model contract errors actionable for admins',error=>{
    const failure=youtubeSummaryFailure(error);
    expect(failure.managed).toBe(false);expect(failure.status).toBe(500);
    expect(failure.error).not.toContain('PRIVATE-PAYLOAD');
    expect(adminSignal({functionName:'summarize-youtube',message:failure.error,error})).not.toBeNull();
  });
});
