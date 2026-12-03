import type { ReactNode } from 'react';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import StoryActivity from './StoryActivity';

/** Updates use the same reader/list pipeline as every other source-type feed. */
export default function AllStories({ children, refreshKey = 0 }: { children: ReactNode; refreshKey?: number }) {
  return <Tabs defaultValue="updates" className="w-full">
    <div className="border-b border-border px-4 py-2">
      <TabsList aria-label="All Stories views">
        <TabsTrigger value="updates">Updates</TabsTrigger>
        <TabsTrigger value="activity">Activity</TabsTrigger>
      </TabsList>
    </div>
    <TabsContent value="updates" className="mt-0">{children}</TabsContent>
    <TabsContent value="activity" className="mt-0 px-4 sm:px-6">
      <StoryActivity key={refreshKey}/>
    </TabsContent>
  </Tabs>;
}
