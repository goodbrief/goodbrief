import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import AllStories from './AllStories';

vi.mock('./StoryActivity', () => ({ default: () => <p>Research run history</p> }));
afterEach(cleanup);

describe('All Stories feed', () => {
  it('shows the shared article feed full-width, with only Updates and Activity', () => {
    const { container } = render(<AllStories><p>Shared article rows</p></AllStories>);
    expect(screen.getAllByRole('tab').map(tab => tab.textContent)).toEqual(['Updates', 'Activity']);
    expect(screen.getByRole('tab', { name: 'Updates' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByText('Shared article rows')).toBeVisible();
    expect(container.querySelector('[class*="max-w-"]:not([role="tablist"])')).toBeNull();
    expect(screen.queryByText('Research run history')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Activity' }), { button: 0, ctrlKey: false });
    expect(screen.getByText('Research run history')).toBeVisible();
    expect(screen.queryByText('Shared article rows')).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Updates' }), { button: 0, ctrlKey: false });
    expect(screen.getByText('Shared article rows')).toBeVisible();
  });
});
