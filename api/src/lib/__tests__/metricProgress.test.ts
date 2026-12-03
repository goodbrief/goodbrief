import {describe,it,expect,vi} from 'vitest';
import {metricProgress,checkedMetricSeries} from '../metricProgress.js';

describe('private per-series chart progress',()=>{
  it('retains corrected observations as completed work without counting them as newly added',async()=>{
    const progress=metricProgress(null),work=vi.fn().mockResolvedValue({added:0,updated:1,reason:'observation corrected'});
    const story={metric_progress:progress,save_metric_progress:vi.fn()};
    await checkedMetricSeries(story,null,work);await checkedMetricSeries(story,null,work);
    expect(work).toHaveBeenCalledTimes(1);expect(story.save_metric_progress).toHaveBeenCalledTimes(1);
  });
  it('checkpoints each verified series and skips it on resume without another model call',async()=>{
    const progress=metricProgress(null),save=vi.fn(),work=vi.fn().mockResolvedValue({added:1,reason:'new observation'});
    const story={dataset_key:'retail',metric_progress:progress,save_metric_progress:save};
    await checkedMetricSeries(story,'BYD',work);
    await checkedMetricSeries({...story,metric_progress:metricProgress(JSON.parse(JSON.stringify(progress)))},'BYD',work);
    expect(work).toHaveBeenCalledTimes(1);expect(save).toHaveBeenCalledTimes(1);
    await checkedMetricSeries({...story,dataset_key:'exports'},'BYD',work);
    await checkedMetricSeries(story,'Geely',work);
    expect(work).toHaveBeenCalledTimes(3);
  });
  it('does not accept incomplete/no-citation results as completed checks',async()=>{
    const story={metric_progress:metricProgress(null),save_metric_progress:vi.fn()};
    const work=vi.fn().mockResolvedValue({added:0,reason:'no cited search results'});
    await checkedMetricSeries(story,null,work);await checkedMetricSeries(story,null,work);
    expect(work).toHaveBeenCalledTimes(2);expect(story.save_metric_progress).not.toHaveBeenCalled();
  });
  it('retains successful no-change checks and never slides their original 24-hour expiry',async()=>{
    const now=Date.now(),progress=metricProgress(null,now),save=vi.fn();
    await checkedMetricSeries({metric_progress:progress,save_metric_progress:save},null,async()=>({added:0,reason:'no new data'}));
    expect(metricProgress(progress,now+3600000).as_of).toBe(progress.as_of);
    expect(metricProgress(progress,now+86400000).completed).toEqual({});
    expect(metricProgress({...progress,as_of:new Date(now+100).toISOString()},now).completed).toEqual({});
  });
  it('fences cancelled work and persists before attempting another series',async()=>{
    const abort=new AbortController();abort.abort(new Error('cancelled'));
    const work=vi.fn();await expect(checkedMetricSeries({signal:abort.signal},null,work)).rejects.toThrow('cancelled');
    expect(work).not.toHaveBeenCalled();
    await expect(checkedMetricSeries({metric_progress:metricProgress(null),save_metric_progress:async()=>{throw Error('lease lost');}},null,
      async()=>({added:1}))).rejects.toThrow('lease lost');
  });
  it('bounds persisted progress to the maximum supported chart series',()=>{
    expect(metricProgress({as_of:new Date().toISOString(),completed:Object.fromEntries(Array.from({length:65},(_,i)=>[i,{}]))}).completed).toEqual({});
  });
});
