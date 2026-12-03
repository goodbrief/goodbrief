import {render,screen,fireEvent,cleanup} from '@testing-library/react';
import {afterEach,describe,it,expect} from 'vitest';
import SourceHealthActions from './SourceHealthActions';
afterEach(cleanup);
describe('Persistent source action results',()=>{
 it('keeps recovered emails visible with dates, listing counts and article links',()=>{
  render(<SourceHealthActions rows={[
   {id:'one',feed_id:'f',source_type:'newsletter',source_title:'Example newsletter',title:'One new property',event:'retry',created_at:'2026-10-22T20:00:00Z',result_article_id:'result',outcome:{status:'completed',pending:false,label:'Recovered · 1 listing',finished_at:'2026-10-22T20:05:00Z'}},
   {id:'two',feed_id:'f',source_type:'newsletter',source_title:'Example newsletter',title:'Another property',event:'retry',created_at:'2026-10-22T20:00:00Z',outcome:{status:'queued',pending:true,label:'Retry queued'}},
  ]}/>);
  expect(screen.getByText('Recovered · 1 listing')).toBeTruthy();
  expect(screen.getByRole('link',{name:'Open result'}).getAttribute('href')).toBe('?article=result');
  fireEvent.click(screen.getByRole('button',{name:'In progress'}));
  expect(screen.queryByText('One new property')).toBeNull();
  expect(screen.getByText('Another property')).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Finished'}));
  expect(screen.getByText('One new property')).toBeTruthy();
 });
});
