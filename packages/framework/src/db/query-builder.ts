import type { DatabaseClient } from './pool.ts';

export type WhereOperator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'LIKE' | 'ILIKE';
export type SortDirection = 'ASC' | 'DESC';

export interface CompiledQuery {
  text: string;
  values: unknown[];
}

export interface WhereClause {
  kind: 'compare' | 'in' | 'null';
  column: string;
  operator?: WhereOperator;
  value?: unknown;
  values?: unknown[];
  not?: boolean;
}

interface OrderClause {
  column: string;
  direction: SortDirection;
}

const identifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;
const simpleIdentifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

export const allowedOperators = new Set<WhereOperator>(['=', '!=', '<', '<=', '>', '>=', 'LIKE', 'ILIKE']);

export const assertIdentifier = (value: string): string => {
  if (!identifierRegex.test(value)) {
    throw new Error(`Identifiant SQL invalide : ${value}`);
  }
  return value;
};

export const assertSimpleIdentifier = (value: string): string => {
  if (!simpleIdentifierRegex.test(value)) {
    throw new Error(`Identifiant SQL invalide : ${value}`);
  }
  return value;
};

const assertNonNegativeInt = (value: number, label: string): number => {
  if (!Number.isInteger(value) || value < 0) {
    throw new Error(`${label} doit être un entier positif ou nul`);
  }
  return value;
};

export const buildWhereSql = (clauses: WhereClause[], values: unknown[]): string => {
  if (clauses.length === 0) {
    return '';
  }

  const parts: string[] = [];
  for (const clause of clauses) {
    if (clause.kind === 'null') {
      parts.push(`${clause.column} ${clause.not ? 'IS NOT NULL' : 'IS NULL'}`);
    } else if (clause.kind === 'in') {
      const list = clause.values ?? [];
      if (list.length === 0) {
        parts.push('1 = 0');
      } else {
        const placeholders: string[] = [];
        for (const item of list) {
          values.push(item);
          placeholders.push(`$${values.length}`);
        }
        parts.push(`${clause.column} IN (${placeholders.join(', ')})`);
      }
    } else {
      values.push(clause.value);
      parts.push(`${clause.column} ${clause.operator} $${values.length}`);
    }
  }

  return ` WHERE ${parts.join(' AND ')}`;
};

export interface SelectQuery<T> {
  select: (...columns: string[]) => SelectQuery<T>;
  where: (column: string, operator: WhereOperator, value: unknown) => SelectQuery<T>;
  whereIn: (column: string, list: unknown[]) => SelectQuery<T>;
  whereNull: (column: string, not?: boolean) => SelectQuery<T>;
  orderBy: (column: string, direction: SortDirection, allowedColumns: readonly string[]) => SelectQuery<T>;
  limit: (value: number) => SelectQuery<T>;
  offset: (value: number) => SelectQuery<T>;
  toSql: () => CompiledQuery;
  execute: (client: DatabaseClient) => Promise<T[]>;
  first: (client: DatabaseClient) => Promise<T | null>;
}

export const from = <T = Record<string, unknown>>(table: string): SelectQuery<T> => {
  const tableName = assertSimpleIdentifier(table);
  const selectedColumns: string[] = [];
  const wheres: WhereClause[] = [];
  const orders: OrderClause[] = [];
  let limitValue: number | null = null;
  let offsetValue: number | null = null;

  const builder: SelectQuery<T> = {
    select: (...columns) => {
      for (const col of columns) {
        selectedColumns.push(assertIdentifier(col));
      }
      return builder;
    },
    where: (column, operator, value) => {
      if (!allowedOperators.has(operator)) {
        throw new Error(`Opérateur SQL invalide : ${operator}`);
      }
      wheres.push({ kind: 'compare', column: assertIdentifier(column), operator, value });
      return builder;
    },
    whereIn: (column, list) => {
      wheres.push({ kind: 'in', column: assertIdentifier(column), values: list });
      return builder;
    },
    whereNull: (column, not = false) => {
      wheres.push({ kind: 'null', column: assertIdentifier(column), not });
      return builder;
    },
    orderBy: (column, direction, allowedColumns) => {
      if (!allowedColumns.includes(column)) {
        throw new Error(`Colonne de tri non autorisée : ${column}`);
      }
      if (direction !== 'ASC' && direction !== 'DESC') {
        throw new Error(`Direction de tri invalide : ${direction}`);
      }
      orders.push({ column: assertIdentifier(column), direction });
      return builder;
    },
    limit: (value) => {
      limitValue = assertNonNegativeInt(value, 'LIMIT');
      return builder;
    },
    offset: (value) => {
      offsetValue = assertNonNegativeInt(value, 'OFFSET');
      return builder;
    },
    toSql: () => {
      const values: unknown[] = [];
      const projection = selectedColumns.length > 0 ? selectedColumns.join(', ') : '*';
      let text = `SELECT ${projection} FROM ${tableName}`;

      text += buildWhereSql(wheres, values);

      if (orders.length > 0) {
        const orderParts = orders.map((o) => `${o.column} ${o.direction}`);
        text += ` ORDER BY ${orderParts.join(', ')}`;
      }

      if (limitValue !== null) {
        values.push(limitValue);
        text += ` LIMIT $${values.length}`;
      }

      if (offsetValue !== null) {
        values.push(offsetValue);
        text += ` OFFSET $${values.length}`;
      }

      return { text, values };
    },
    execute: async (client) => {
      const { text, values } = builder.toSql();
      const result = await client.query<T>(text, values);
      return result.rows;
    },
    first: async (client) => {
      const rows = await builder.execute(client);
      return rows[0] ?? null;
    },
  };

  return builder;
};
