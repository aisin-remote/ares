import { LiveSearch } from '../ui/live-search';

export function CutoffSearch({ query }: { query: string }) {
  return <LiveSearch query={query} path="/settings/cutoff" placeholder="Cari nama atau kode supplier" />;
}
