/**
 * RAG module exports
 */

export {
  generateEmbedding,
  generateEmbeddings,
  cosineSimilarity,
  findMostSimilar,
  type EmbeddingResult,
} from './embedding-service.js';

export {
  addForm,
  addFields,
  addAnswer,
  searchForms,
  searchFields,
  searchAnswers,
  listIngestedForms,
  deleteForm,
  isQdrantAvailable,
  findFormByFilePath,
  getFieldsByFormId,
  type FormDocument,
  type FieldDocument,
  type AnswerDocument,
} from './qdrant-service.js';

// Alias for backward compatibility
export { isQdrantAvailable as isVectorDbAvailable } from './qdrant-service.js';

export {
  ingestForm,
  storeAnswer,
  suggestAnswers,
  findSimilarForms,
  findMatchingFields,
  buildRAGContext,
  type AnswerSuggestion,
  type FormSearchResult,
} from './query-engine.js';
