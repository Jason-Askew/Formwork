/**
 * Agentic Orchestrator
 *
 * Coordinates Vision, Vector, and Graph components for intelligent form filling.
 */

import { getPDFFormFields } from '../pdf-filler.js';
import { isOpenAIConfigured } from '../config.js';
import {
  analyzeFormWithVision,
  mapFieldsToVision,
  createBasicFieldMappings,
  type FormAnalysis,
  type FieldMapping,
} from '../vision/index.js';
import {
  ingestForm as ingestToVector,
  storeAnswer as storeAnswerToVector,
  suggestAnswers,
  findSimilarForms,
  listIngestedForms,
  isQdrantAvailable,
} from '../rag/index.js';
import {
  addFormToGraph,
  storeAnswerInGraph,
  getGraphBasedSuggestions,
  queryGraph,
  getFormContext,
  isNeo4jAvailable,
  initializeSchema,
} from '../graph/index.js';

export interface IngestResult {
  formId: string;
  title: string;
  formType: string;
  fieldCount: number;
  visionAnalyzed: boolean;
  vectorStored: boolean;
  graphStored: boolean;
  mappings: FieldMapping[];
  errors: string[];
}

export interface AnswerSuggestion {
  value: string;
  confidence: number;
  source: 'vector' | 'graph' | 'combined';
  reason?: string;
}

export interface OrchestratorStatus {
  openai: boolean;
  qdrant: boolean;
  neo4j: boolean;
}

/**
 * Check status of all services
 */
export async function getOrchestratorStatus(): Promise<OrchestratorStatus> {
  const [qdrant, neo4j] = await Promise.all([
    isQdrantAvailable(),
    isNeo4jAvailable(),
  ]);

  return {
    openai: isOpenAIConfigured(),
    qdrant,
    neo4j,
  };
}

/**
 * Initialize services (like Neo4j schema)
 */
export async function initializeOrchestrator(): Promise<{ initialized: string[] }> {
  const initialized: string[] = [];

  // Initialize Neo4j schema if available
  if (await isNeo4jAvailable()) {
    const result = await initializeSchema();
    if (result.success) {
      initialized.push('neo4j_schema');
    }
  }

  return { initialized };
}

/**
 * Ingest a form using all available services
 */
export async function ingestForm(
  pdfBytes: Buffer,
  filePath?: string,
  useVision: boolean = true
): Promise<IngestResult> {
  const errors: string[] = [];
  const formId = `form_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  // Step 1: Extract PDF form fields
  const pdfFields = await getPDFFormFields(pdfBytes);

  // Step 2: Analyze with vision (if enabled and configured)
  let visionAnalysis: FormAnalysis | null = null;
  let mappings: FieldMapping[] = [];
  let visionAnalyzed = false;

  if (useVision && isOpenAIConfigured() && pdfFields.length > 0) {
    try {
      visionAnalysis = await analyzeFormWithVision(pdfBytes, pdfFields);
      const mappingResult = mapFieldsToVision(pdfFields, visionAnalysis);
      mappings = mappingResult.mappings;
      visionAnalyzed = true;
    } catch (error: any) {
      errors.push(`Vision analysis failed: ${error.message}`);
      // Fall back to basic mappings
      const basicResult = createBasicFieldMappings(pdfFields);
      mappings = basicResult.mappings;
    }
  } else {
    // Use basic mappings without vision
    const basicResult = createBasicFieldMappings(pdfFields);
    mappings = basicResult.mappings;
  }

  // Determine form title and type
  const title = visionAnalysis?.title || filePath?.split('/').pop()?.replace('.pdf', '') || 'Untitled Form';
  const formType = visionAnalysis?.formType || 'Unknown';

  // Step 3: Store in vector database
  let vectorStored = false;
  if (await isQdrantAvailable()) {
    try {
      await ingestToVector(
        formId,
        title,
        formType,
        visionAnalysis || {
          title,
          description: `Form with ${mappings.length} fields`,
          formType,
          pages: [],
          allFields: [],
        },
        mappings,
        filePath
      );
      vectorStored = true;
    } catch (error: any) {
      errors.push(`Vector store failed: ${error.message}`);
    }
  }

  // Step 4: Store in graph database
  let graphStored = false;
  if (await isNeo4jAvailable()) {
    try {
      await addFormToGraph(
        formId,
        title,
        formType,
        visionAnalysis || {
          title,
          description: `Form with ${mappings.length} fields`,
          formType,
          pages: [],
          allFields: [],
        },
        mappings,
        filePath
      );
      graphStored = true;
    } catch (error: any) {
      errors.push(`Graph store failed: ${error.message}`);
    }
  }

  return {
    formId,
    title,
    formType,
    fieldCount: mappings.length,
    visionAnalyzed,
    vectorStored,
    graphStored,
    mappings,
    errors,
  };
}

/**
 * Get answer suggestions combining vector and graph RAG
 */
export async function getAnswerSuggestions(
  fieldLabel: string,
  fieldType: string,
  formType?: string,
  limit: number = 5
): Promise<AnswerSuggestion[]> {
  const suggestions: AnswerSuggestion[] = [];
  const seenValues = new Set<string>();

  // Get suggestions from vector store
  if (await isQdrantAvailable()) {
    try {
      const vectorSuggestions = await suggestAnswers(fieldLabel, fieldType, limit);
      for (const s of vectorSuggestions) {
        if (!seenValues.has(s.value)) {
          seenValues.add(s.value);
          suggestions.push({
            value: s.value,
            confidence: s.confidence,
            source: 'vector',
            reason: s.context,
          });
        }
      }
    } catch {
      // Vector suggestions failed, continue
    }
  }

  // Get suggestions from graph
  if (await isNeo4jAvailable()) {
    try {
      const graphSuggestions = await getGraphBasedSuggestions(fieldLabel, fieldType, formType);
      for (const s of graphSuggestions) {
        if (!seenValues.has(s.value)) {
          seenValues.add(s.value);
          suggestions.push({
            value: s.value,
            confidence: s.confidence,
            source: 'graph',
            reason: s.reason,
          });
        } else {
          // Boost confidence if both sources agree
          const existing = suggestions.find(e => e.value === s.value);
          if (existing) {
            existing.confidence = Math.min(0.99, existing.confidence + 0.1);
            existing.source = 'combined';
          }
        }
      }
    } catch {
      // Graph suggestions failed, continue
    }
  }

  return suggestions
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, limit);
}

/**
 * Store an answer for future suggestions
 */
export async function storeAnswer(
  formId: string,
  fieldIndex: number,
  fieldLabel: string,
  value: string,
  userId?: string
): Promise<{ vectorStored: boolean; graphStored: boolean }> {
  let vectorStored = false;
  let graphStored = false;

  const fieldId = `${formId}_field_${fieldIndex}`;

  // Store in vector database
  if (await isQdrantAvailable()) {
    try {
      await storeAnswerToVector(formId, fieldId, fieldLabel, value);
      vectorStored = true;
    } catch {
      // Failed to store in vector
    }
  }

  // Store in graph database
  if (await isNeo4jAvailable()) {
    try {
      await storeAnswerInGraph(formId, fieldIndex, value, userId);
      graphStored = true;
    } catch {
      // Failed to store in graph
    }
  }

  return { vectorStored, graphStored };
}

/**
 * Search for similar forms
 */
export async function searchSimilarForms(
  query: string,
  limit: number = 5
): Promise<Array<{ id: string; title: string; formType: string; relevance: number }>> {
  if (!(await isQdrantAvailable())) {
    return [];
  }

  const results = await findSimilarForms(query, limit);
  return results.map(r => ({
    id: r.form.id,
    title: r.form.title,
    formType: r.form.formType,
    relevance: r.relevance,
  }));
}

/**
 * Query the knowledge graph
 */
export async function queryKnowledgeGraph(query: string): Promise<any[]> {
  if (!(await isNeo4jAvailable())) {
    return [];
  }

  return queryGraph(query);
}

/**
 * Get context for a form from graph
 */
export async function getFormGraphContext(formId: string): Promise<any | null> {
  if (!(await isNeo4jAvailable())) {
    return null;
  }

  return getFormContext(formId);
}

/**
 * List all ingested forms
 */
export async function listForms(): Promise<Array<{ id: string; title: string; formType: string; filePath?: string }>> {
  if (!(await isQdrantAvailable())) {
    return [];
  }

  const forms = await listIngestedForms();
  return forms.map(f => ({
    id: f.id,
    title: f.title,
    formType: f.formType,
    filePath: f.filePath,
  }));
}
