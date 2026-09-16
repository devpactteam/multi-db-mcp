export interface ColumnInfo {
  name: string;
  type: string;
  nullable?: boolean;
  default?: unknown;
  extra?: string;
}

export interface TableSummary {
  rowCount?: number;
  sizeBytes?: number;
  sizeReadable?: string;
}

export interface QueryResult {
  columns: string[];
  rows: Record<string, unknown>[];
  rowCount: number;
  truncated: boolean;
}

export interface EngineAdapter {
  connect(): Promise<void>;
  disconnect(): Promise<void>;
  listDatabases(): Promise<string[]>;
  listTables(database?: string): Promise<{ name: string; schema?: string }[]>;
  getSchema(table: string, database?: string): Promise<ColumnInfo[]>;
  getSummary(table: string, database?: string): Promise<TableSummary>;
  runSelect(query: string, maxRows: number): Promise<QueryResult>;
}
