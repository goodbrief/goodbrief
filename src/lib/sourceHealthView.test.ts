import {describe,it,expect} from 'vitest';
import {healthGroups,visibleHealthGroups,recommendedDecisions} from './sourceHealthView';
describe('source health hierarchy',()=>{
 const data={feeds:[
  {id:'pod',title:'Working podcast',feed_type:'podcast',needs_attention:false},
  {id:'stopped',title:'Stopped podcast',feed_type:'podcast',paused:true,needs_attention:false},
  {id:'rss',title:'Broken RSS',feed_type:'rss',needs_attention:true,work_key:'sync:rss',version:2,recommendation:{action:'check'}},
  {id:'book',title:'Bookmarks',url:'bookmarks://local',feed_type:'rss',needs_attention:false},
 ],work:[{feed_id:'pod',title:'Old failed episode',historical:true,kind:'podcast'}],stories:[]};
 it('filters whole sources, including their children, without repeating old episodes in every tab',()=>{
  const groups=healthGroups(data);
  expect(visibleHealthGroups(groups,'attention','all','').map(g=>g.id)).toEqual(['rss']);
  expect(visibleHealthGroups(groups,'stopped','all','').map(g=>g.id)).toEqual(['stopped']);
  expect(visibleHealthGroups(groups,'all','all','')).toHaveLength(4);
  expect(visibleHealthGroups(groups,'all','podcast','old failed')[0].id).toBe('pod');
  expect(visibleHealthGroups(groups,'attention','podcast','')).toHaveLength(0);
 });
 it('groups internal bookmarks separately and selects only actionable visible recommendations',()=>{
  expect(healthGroups(data).find(g=>g.id==='book')?.type).toBe('bookmarks');
  expect(recommendedDecisions(healthGroups(data))).toEqual([{key:'sync:rss',version:2,action:'check'}]);
 });
 it('represents native stories once rather than counting their generated article feeds twice',()=>{
  const groups=healthGroups({feeds:[{id:'feed',feed_type:'story',title:'Delivery',url:'story://s'}],
   stories:[{id:'s',name:'Watch',archived:false}],work:[{kind:'story',target_id:'s',title:'Watch',needs_attention:true}]});
  expect(groups).toHaveLength(1);expect(groups[0].type).toBe('story');expect(groups[0].attention).toBe(true);
 });
});
