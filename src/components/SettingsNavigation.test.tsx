import { render,screen,fireEvent,cleanup } from '@testing-library/react';
import { afterEach,describe,it,expect,vi } from 'vitest';
vi.mock('@/lib/feedAdapters',()=>({fetchFeedAdapters:vi.fn().mockResolvedValue([])}));
vi.mock('@/lib/http',()=>({http:{}}));
vi.mock('@/lib/auth',()=>({getCurrentUser:vi.fn()}));
vi.mock('@/hooks/use-toast',()=>({useToast:()=>({toast:vi.fn()})}));
import IntegrationsSettings from './IntegrationsSettings';
import TagManager from './TagManager';
afterEach(cleanup);
describe('Settings page return navigation',()=>{
 it.each(['integrations','tags'])('%s separates back from close',async(page)=>{
  const back=vi.fn(),close=vi.fn();
  render(page==='integrations'?<IntegrationsSettings open onBack={back} onClose={close} feeds={[]}/>:<TagManager open onBack={back} onOpenChange={close} tags={[]} onTagsChanged={vi.fn()}/>);
  fireEvent.click(screen.getByRole('button',{name:'Back to Settings'}));
  expect(back).toHaveBeenCalledOnce();expect(close).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Close settings'}));expect(close).toHaveBeenCalledOnce();
 });
});
