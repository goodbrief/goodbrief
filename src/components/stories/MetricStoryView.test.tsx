import type { Story, StoryMetricValue } from "@/types/stories";
import {beforeEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor} from '@testing-library/react';
import MetricStoryView from './MetricStoryView';
const state=vi.hoisted(()=>({load:vi.fn(),post:vi.fn(),get:vi.fn(),toast:vi.fn()}));
vi.mock('@/lib/storiesApi',()=>({fetchMetricValues:state.load,addMetricValue:vi.fn(),deleteMetricValue:vi.fn(),fetchStories:vi.fn()}));
vi.mock('@/lib/http',()=>({http:{get:state.get,post:state.post}}));
vi.mock('@/hooks/use-toast',()=>({useToast:()=>({toast:state.toast})}));
vi.mock('recharts',()=>({ResponsiveContainer:({children}: React.PropsWithChildren)=><div>{children}</div>,LineChart:({data}: { data: unknown[] })=><div data-testid="chart">{JSON.stringify(data)}</div>,Line:()=>null,XAxis:()=>null,YAxis:()=>null,CartesianGrid:()=>null,Tooltip:()=>null,Legend:()=>null,ReferenceLine:()=>null}));
const story: Story = {
  id: "story", name: "Retail", description: "", icon: "", summary: "", storyType: "narrative",
  createdAt: "", updatedAt: "", autoEnrichSchedule: null, lastEnrichedAt: null,
  summaryUpdatedAt: null, archived: false,
  metricConfig: {
    title: "Retail share", unit: "%", definition: "Only finalized published observations",
    geography: "", preferredSources: "", frequency: "monthly", valueType: "percentage",
    directionGoal: "neutral", dataSource: "grounded_search", dimensions: [],
  },
};
const point: StoryMetricValue = {
  id: "point", storyId: story.id, userId: "demo", value: 15, recordedAt: "2026-09-30T00:00:00Z",
  sourceLabel: "Final source", sourceUrl: "https://example.test/final", dimension: null,
  notes: null, isAiSourced: false, createdAt: "2026-09-30T00:00:00Z", eligibleForChart: true,
};
beforeEach(()=>{vi.clearAllMocks();vi.spyOn(document,'hidden','get').mockReturnValue(false);state.load.mockResolvedValue([point]);});
describe('chart data and durable completion',()=>{
  it('keeps an excluded preliminary observation in history but out of the chart',async()=>{
    state.load.mockResolvedValue([point,{...point,id:'preliminary',value:99,recordedAt:'2026-10-31T00:00:00Z',eligibleForChart:false,observationWarning:'Preliminary source; excluded'}]);
    render(<MetricStoryView story={story} onStoryUpdated={vi.fn()}/>);
    expect(await screen.findByText(/1 preliminary or projected observation/)).toBeInTheDocument();
    expect(screen.getByTestId('chart')).not.toHaveTextContent('99');expect(screen.getByText('Data & sources (2 observations)')).toBeInTheDocument();
    expect(screen.getByText('Preliminary source; excluded')).toBeInTheDocument();
  });
  it('refreshes after a queued chart job completes and never queues a second run',async()=>{
    state.post.mockResolvedValue({results:[{status:'queued',run_id:'run'}]});
    state.get.mockResolvedValue({runs:[{id:'run',status:'updated',result:{reason:'Chart updated'}}]});
    render(<MetricStoryView story={story} onStoryUpdated={vi.fn()}/>);
    fireEvent.click(await screen.findByRole('button',{name:'Sync chart'}));
    await waitFor(()=>expect(state.toast).toHaveBeenCalledWith(expect.objectContaining({title:'Chart check complete'})));
    expect(state.post).toHaveBeenCalledTimes(1);expect(state.post.mock.calls[0][1]).toMatchObject({storyId:'story',datasetKey:'main'});
    expect(state.get).toHaveBeenCalledWith('/api/stories/runs',{query:{story_id:'story'}});expect(state.load.mock.calls.length).toBeGreaterThan(1);
  });
});
