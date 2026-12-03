export type Query = Record<string, string>;

export const parseQuery = (url: string): Query => {
  const query: Query = {};
  const searchParams = new URL(url, 'http://localhost').searchParams;

  for (const [key, value] of searchParams) {
    query[key] = value;
  }

  return query;
};
