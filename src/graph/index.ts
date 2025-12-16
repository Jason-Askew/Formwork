/**
 * Graph module exports
 */

export {
  getSession,
  runQuery,
  writeTransaction,
  isNeo4jAvailable,
  closeDriver,
  FormNode,
  SectionNode,
  FieldNode,
  AnswerNode,
  createFormSimilarities,
} from './neo4j-service.js';

export {
  addFormToGraph,
  getFormContext,
  getFieldContext,
  findCoOccurringFields,
  getGraphBasedSuggestions,
  storeAnswerInGraph,
  queryGraph,
  buildGraphContext,
  type GraphFormContext,
  type GraphFieldContext,
} from './graph-rag.js';

export {
  initializeSchema,
  getSchemaStats,
  clearGraph,
  exportSchemaAsCypher,
  SCHEMA,
} from './schema.js';
