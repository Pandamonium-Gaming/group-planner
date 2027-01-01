type QueryResult = { data: unknown; error: unknown };

type SupabaseQueryMock = {
  select: jest.Mock;
  eq: jest.Mock;
  gte: jest.Mock;
  gt: jest.Mock;
  in: jest.Mock;
  order: jest.Mock;
  limit: jest.Mock;
  then: (resolve: (result: QueryResult) => unknown) => Promise<unknown>;
};

export const createSupabaseQueryMock = (data: unknown, error: unknown = null): SupabaseQueryMock => {
  const query: SupabaseQueryMock = {
    select: jest.fn(),
    eq: jest.fn(),
    gte: jest.fn(),
    gt: jest.fn(),
    in: jest.fn(),
    order: jest.fn(),
    limit: jest.fn(),
    then: (resolve) => Promise.resolve({ data, error }).then(resolve),
  };

  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.gte.mockReturnValue(query);
  query.gt.mockReturnValue(query);
  query.in.mockReturnValue(query);
  query.order.mockReturnValue(query);
  query.limit.mockReturnValue(query);

  return query;
};
