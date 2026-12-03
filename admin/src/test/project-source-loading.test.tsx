import { act, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectSourceEnquiry } from '../components/ProjectSourceEnquiry';

const { api } = vi.hoisted(() => ({
  api: { getEnquiry: vi.fn(), listEnquiryFiles: vi.fn() },
}));
vi.mock('../lib/session', () => ({ useApi: () => api }));
vi.mock('../lib/i18n', () => ({ useLanguage: () => ({ language: 'en', t: (key: string) => key }) }));
vi.mock('../components/ClientBrief', () => ({ ClientBrief: ({ text }: { text: string }) => <p>{text}</p> }));
vi.mock('../components/SignedImage', () => ({ SignedImage: () => null }));

function enquiry(idea: string) {
  return { idea, project_type: 'Colour realism', placement: null, approximate_size: null, cover_up: null, project_details: null };
}

describe('source enquiry loading and access', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    api.getEnquiry.mockResolvedValue(enquiry('First original brief'));
    api.listEnquiryFiles.mockResolvedValue([]);
  });

  it('preserves original brief when reference loading fails', async () => {
    api.listEnquiryFiles.mockRejectedValue(new Error('Unavailable'));
    render(<ProjectSourceEnquiry enquiryId="a" role="owner" />);
    expect(await screen.findByText('First original brief')).toBeInTheDocument();
    expect(await screen.findByText('Photos could not be loaded.')).toBeInTheDocument();
    expect(screen.queryByText('No photos')).not.toBeInTheDocument();
  });

  it('distinguishes loading references from an empty successful response', async () => {
    let finish!: (rows: unknown[]) => void;
    api.listEnquiryFiles.mockReturnValue(new Promise(resolve => { finish = resolve; }));
    render(<ProjectSourceEnquiry enquiryId="a" role="owner" />);
    expect(await screen.findByText('Loading photos…')).toBeInTheDocument();
    expect(screen.queryByText('No photos')).not.toBeInTheDocument();
    await act(async () => finish([]));
    expect(await screen.findByText('No photos')).toBeInTheDocument();
  });

  it('never retains a previous brief when changing record identity', async () => {
    const { rerender } = render(<ProjectSourceEnquiry enquiryId="a" role="owner" />);
    expect(await screen.findByText('First original brief')).toBeInTheDocument();
    api.getEnquiry.mockReturnValue(new Promise(() => {}));
    rerender(<ProjectSourceEnquiry enquiryId="b" role="owner" />);
    expect(screen.queryByText('First original brief')).not.toBeInTheDocument();
    expect(screen.getByText('Loading original request…')).toBeInTheDocument();
  });

  it('does not request photos for read-only role or source records without access', async () => {
    const { rerender } = render(<ProjectSourceEnquiry enquiryId="a" role="read_only" />);
    expect(await screen.findByText('First original brief')).toBeInTheDocument();
    expect(api.listEnquiryFiles).not.toHaveBeenCalled();
    rerender(<ProjectSourceEnquiry enquiryId="b" role={null} />);
    expect(api.getEnquiry).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('First original brief')).not.toBeInTheDocument();
  });
});
