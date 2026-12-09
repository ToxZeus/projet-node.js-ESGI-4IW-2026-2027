import type { DatabaseClient } from './pool.ts';

export type WhereOperator = '=' | '!=' | '<' | '<=' | '>' | '>=' | 'LIKE' | 'ILIKE';
export type JoinType = 'INNER' | 'LEFT' | 'RIGHT';
export type AggregateFunction = 'COUNT' | 'SUM' | 'AVG' | 'MIN' | 'MAX';
export type SortDirection = 'ASC' | 'DESC';

export interface CompiledQuery {
  text: string;
  values: unknown[];
}

// Union discriminée : chaque type de condition porte exactement ses champs (pas de champ optionnel à deviner).
type WhereClause =
  | { kind: 'compare'; column: string; operator: WhereOperator; value: unknown }
  | { kind: 'in'; column: string; values: unknown[] }
  | { kind: 'null'; column: string; not: boolean };

interface JoinClause {
  type: JoinType;
  table: string;
  leftColumn: string;
  rightColumn: string;
  whereNullColumn: string | null;
}

interface AggregateClause {
  fn: AggregateFunction;
  column: string;
  alias: string | null;
}

interface OrderClause {
  column: string;
  direction: SortDirection;
}

const identifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*(\.[a-zA-Z_][a-zA-Z0-9_]*)?$/;
const simpleIdentifierRegex = /^[a-zA-Z_][a-zA-Z0-9_]*$/;

const allowedOperators = new Set<WhereOperator>(['=', '!=', '<', '<=', '>', '>=', 'LIKE', 'ILIKE']);
const allowedJoinTypes = new Set<JoinType>(['INNER', 'LEFT', 'RIGHT']);
const allowedAggregates = new Set<AggregateFunction>(['COUNT', 'SUM', 'AVG', 'MIN', 'MAX']);

const assertIdentifier = (value: string): string => {
  if (!identifierRegex.test(value)) {
    throw new Error(`Identifiant SQL invalide : ${value}`);
  }
  return value;
};

const assertSimpleIdentifier = (value: string): string => {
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

const buildWhereSql = (clauses: WhereClause[], values: unknown[]): string => {
  if (clauses.length === 0) {
    return '';
  }

  const parts: string[] = [];
  for (const clause of clauses) {
    if (clause.kind === 'null') {
      parts.push(`${clause.column} ${clause.not ? 'IS NOT NULL' : 'IS NULL'}`);
    } else if (clause.kind === 'in') {
      const list = clause.values;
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

const buildReturningSql = (columns: string[]): string => {
  if (columns.length === 0) {
    return '';
  }
  return ` RETURNING ${columns.join(', ')}`;
};

export interface SelectQuery<T> {
  select: (...columns: string[]) => SelectQuery<T>;
  selectAs: (column: string, alias: string) => SelectQuery<T>;
  aggregate: (fn: AggregateFunction, column: string, alias?: string) => SelectQuery<T>;
  join: (
    table: string,
    leftColumn: string,
    rightColumn: string,
    type?: JoinType,
    whereNullColumn?: string,
  ) => SelectQuery<T>;
  where: (column: string, operator: WhereOperator, value: unknown) => SelectQuery<T>;
  whereIn: (column: string, list: unknown[]) => SelectQuery<T>;
  whereNull: (column: string, not?: boolean) => SelectQuery<T>;
  groupBy: (...columns: string[]) => SelectQuery<T>;
  orderBy: (column: string, direction: SortDirection, allowedColumns: readonly string[]) => SelectQuery<T>;
  limit: (value: number) => SelectQuery<T>;
  offset: (value: number) => SelectQuery<T>;
  toSql: () => CompiledQuery;
  execute: (client: DatabaseClient) => Promise<T[]>;
  first: (client: DatabaseClient) => Promise<T | null>;
}

export interface MutationQuery<T> {
  returning: (...columns: string[]) => MutationQuery<T>;
  toSql: () => CompiledQuery;
  execute: (client: DatabaseClient) => Promise<T[]>;
}

export interface InsertQuery<T> extends MutationQuery<T> {
  // Ignore la ligne si elle viole une contrainte d'unicité : celle des colonnes données, ou n'importe laquelle.
  onConflictDoNothing: (...columns: string[]) => InsertQuery<T>;
  returning: (...columns: string[]) => InsertQuery<T>;
}

export interface ConditionalMutationQuery<T> extends MutationQuery<T> {
  where: (column: string, operator: WhereOperator, value: unknown) => ConditionalMutationQuery<T>;
  whereIn: (column: string, list: unknown[]) => ConditionalMutationQuery<T>;
  whereNull: (column: string, not?: boolean) => ConditionalMutationQuery<T>;
  returning: (...columns: string[]) => ConditionalMutationQuery<T>;
}

export const from = <T = Record<string, unknown>>(table: string): SelectQuery<T> => {
  const tableName = assertSimpleIdentifier(table);
  const selectedColumns: string[] = [];
  const aggregates: AggregateClause[] = [];
  const joins: JoinClause[] = [];
  const wheres: WhereClause[] = [];
  const groupColumns: string[] = [];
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
    selectAs: (column, alias) => {
      selectedColumns.push(`${assertIdentifier(column)} AS ${assertSimpleIdentifier(alias)}`);
      return builder;
    },
    aggregate: (fn, column, alias) => {
      if (!allowedAggregates.has(fn)) {
        throw new Error(`Fonction d'agrégation invalide : ${fn}`);
      }
      const targetCol = column === '*' ? '*' : assertIdentifier(column);
      const targetAlias = alias !== undefined ? assertSimpleIdentifier(alias) : null;
      aggregates.push({ fn, column: targetCol, alias: targetAlias });
      return builder;
    },
    join: (joinTable, leftColumn, rightColumn, type = 'INNER', whereNullColumn) => {
      if (!allowedJoinTypes.has(type)) {
        throw new Error(`Type de jointure invalide : ${type}`);
      }
      joins.push({
        type,
        table: assertSimpleIdentifier(joinTable),
        leftColumn: assertIdentifier(leftColumn),
        rightColumn: assertIdentifier(rightColumn),
        whereNullColumn: whereNullColumn !== undefined ? assertIdentifier(whereNullColumn) : null,
      });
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
    groupBy: (...columns) => {
      for (const col of columns) {
        groupColumns.push(assertIdentifier(col));
      }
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
      const selectParts = [...selectedColumns];
      for (const agg of aggregates) {
        const expr = `${agg.fn}(${agg.column})`;
        selectParts.push(agg.alias !== null ? `${expr} AS ${agg.alias}` : expr);
      }

      const projection = selectParts.length > 0 ? selectParts.join(', ') : '*';
      let text = `SELECT ${projection} FROM ${tableName}`;

      for (const j of joins) {
        text += ` ${j.type} JOIN ${j.table} ON ${j.leftColumn} = ${j.rightColumn}`;
        if (j.whereNullColumn !== null) {
          text += ` AND ${j.whereNullColumn} IS NULL`;
        }
      }

      text += buildWhereSql(wheres, values);

      if (groupColumns.length > 0) {
        text += ` GROUP BY ${groupColumns.join(', ')}`;
      }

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

export const insertInto = <T = Record<string, unknown>>(
  table: string,
  data: Record<string, unknown>,
): InsertQuery<T> => {
  const tableName = assertSimpleIdentifier(table);
  const entries = Object.entries(data);
  if (entries.length === 0) {
    throw new Error('INSERT nécessite au moins une colonne');
  }

  const columns: string[] = [];
  const rawValues: unknown[] = [];
  for (const [key, value] of entries) {
    columns.push(assertSimpleIdentifier(key));
    rawValues.push(value);
  }

  const returningColumns: string[] = [];
  let conflictClause = '';

  const builder: InsertQuery<T> = {
    onConflictDoNothing: (...cols) => {
      const target = cols.map((col) => assertSimpleIdentifier(col));
      conflictClause = target.length === 0 ? ' ON CONFLICT DO NOTHING' : ` ON CONFLICT (${target.join(', ')}) DO NOTHING`;
      return builder;
    },
    returning: (...cols) => {
      for (const col of cols) {
        returningColumns.push(assertIdentifier(col));
      }
      return builder;
    },
    toSql: () => {
      const placeholders = rawValues.map((_, index) => `$${index + 1}`);
      const text =
        `INSERT INTO ${tableName} (${columns.join(', ')}) VALUES (${placeholders.join(', ')})` +
        conflictClause +
        buildReturningSql(returningColumns);
      return { text, values: [...rawValues] };
    },
    execute: async (client) => {
      const { text, values } = builder.toSql();
      const result = await client.query<T>(text, values);
      return result.rows;
    },
  };

  return builder;
};

export const updateTable = <T = Record<string, unknown>>(
  table: string,
  data: Record<string, unknown>,
): ConditionalMutationQuery<T> => {
  const tableName = assertSimpleIdentifier(table);
  const entries = Object.entries(data);
  if (entries.length === 0) {
    throw new Error('UPDATE nécessite au moins une colonne');
  }

  const columns: string[] = [];
  const rawValues: unknown[] = [];
  for (const [key, value] of entries) {
    columns.push(assertSimpleIdentifier(key));
    rawValues.push(value);
  }

  const wheres: WhereClause[] = [];
  const returningColumns: string[] = [];

  const builder: ConditionalMutationQuery<T> = {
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
    returning: (...cols) => {
      for (const col of cols) {
        returningColumns.push(assertIdentifier(col));
      }
      return builder;
    },
    toSql: () => {
      const values: unknown[] = [...rawValues];
      const sets = columns.map((col, index) => `${col} = $${index + 1}`);
      const text =
        `UPDATE ${tableName} SET ${sets.join(', ')}` +
        buildWhereSql(wheres, values) +
        buildReturningSql(returningColumns);
      return { text, values };
    },
    execute: async (client) => {
      const { text, values } = builder.toSql();
      const result = await client.query<T>(text, values);
      return result.rows;
    },
  };

  return builder;
};

export const deleteFrom = <T = Record<string, unknown>>(table: string): ConditionalMutationQuery<T> => {
  const tableName = assertSimpleIdentifier(table);
  const wheres: WhereClause[] = [];
  const returningColumns: string[] = [];

  const builder: ConditionalMutationQuery<T> = {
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
    returning: (...cols) => {
      for (const col of cols) {
        returningColumns.push(assertIdentifier(col));
      }
      return builder;
    },
    toSql: () => {
      const values: unknown[] = [];
      const text =
        `DELETE FROM ${tableName}` +
        buildWhereSql(wheres, values) +
        buildReturningSql(returningColumns);
      return { text, values };
    },
    execute: async (client) => {
      const { text, values } = builder.toSql();
      const result = await client.query<T>(text, values);
      return result.rows;
    },
  };

  return builder;
};
