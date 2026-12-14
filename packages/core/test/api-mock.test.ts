import { describe, expect, it } from 'vitest';
import { generateStates, inferApiMocks, mockApiPayload } from '../src';

describe('inferApiMocks', () => {
  it('detects axios calls without response types and infers paged shape from usage', () => {
    const src = `
      import axios from 'axios';
      export function UserList() {
        const [data, setData] = useState(null);
        useEffect(() => { axios.get('/api/users').then((res) => setData(res.data)); }, []);
        return <ul>{data?.items.map((u) => <li key={u.id}>{u.name}</li>)}</ul>;
      }`;
    const pats = inferApiMocks(src);
    expect(pats).toHaveLength(1);
    expect(pats[0]).toMatchObject({ kind: 'axios', match: '/api/users', shape: 'paged' });
    const payload = mockApiPayload(pats[0]!, 'default') as any;
    expect(payload.items).toHaveLength(3);
    expect(payload.total).toBe(3);
    expect(payload.items[0].name).toBeTruthy();
  });

  it('detects tRPC procedures and distinguishes list from detail', () => {
    const src = `
      const list = trpc.post.list.useQuery();
      const detail = api.post.getById.useQuery({ id });`;
    const pats = inferApiMocks(src);
    expect(pats.map((p) => [p.kind, p.match, p.shape])).toEqual([
      ['trpc', 'post.list', 'paged'],
      ['trpc', 'post.getById', 'object'],
    ]);
  });

  it('detects Supabase table selects, single rows and auth user', () => {
    const src = `
      const { data } = await supabase.from('posts').select('id, title, price');
      const one = await supabase.from('profiles').select('*').single();
      const user = await supabase.auth.getUser();`;
    const pats = inferApiMocks(src);
    expect(pats[0]).toMatchObject({ kind: 'supabase', match: 'posts', shape: 'list' });
    expect(pats[0]!.fields).toEqual(['id', 'title', 'price']);
    expect(pats[1]).toMatchObject({ match: 'profiles', shape: 'object' });
    expect(pats[2]).toMatchObject({ match: 'auth:user' });
    const rows = mockApiPayload(pats[0]!, 'default') as any[];
    expect(rows[0].price).toBe(12900);
    expect(mockApiPayload(pats[2]!, 'default')).toMatchObject({ email: 'minsu.kim@example.com' });
  });

  it('infers list shape from data.map usage on untyped fetch', () => {
    const src = `
      const res = await fetch('/api/products');
      const data = await res.json();
      return data.map((p) => p.title);`;
    const pats = inferApiMocks(src);
    expect(pats[0]).toMatchObject({ kind: 'fetch', shape: 'list' });
    expect(mockApiPayload(pats[0]!, 'empty')).toEqual([]);
    expect(mockApiPayload(pats[0]!, 'longText')).toHaveLength(10);
  });

  it('returns nothing for components without API calls', () => {
    expect(inferApiMocks('export const A = () => <div>hi</div>;')).toEqual([]);
  });
});

describe('generateStates with api mocks', () => {
  it('answers default and longText with data instead of pending', () => {
    const pats = inferApiMocks("axios.get('/api/users')");
    const { fixtures, coverage } = generateStates({ type: 'object', properties: {} }, ['axios'], pats);
    expect(fixtures.default.fetch).toBe('data');
    expect(fixtures.longText.fetch).toBe('data');
    expect(fixtures.loading.fetch).toBe('pending');
    expect(fixtures.default.api).toEqual(pats);
    expect(coverage[0]!.reason).toContain('API 응답 Fixture');
    expect(coverage.filter((c) => c.effective).map((c) => c.state)).toContain('loading');
  });
});
