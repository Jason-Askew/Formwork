/**
 * RAG Query Engine
 *
 * Provides high-level RAG operations combining embeddings and vector search.
 */

import {
  searchForms,
  searchFields,
  searchAnswers,
  addForm,
  addFields,
  addAnswer,
  type FormDocument,
  type FieldDocument,
  type AnswerDocument,
} from './qdrant-service.js';
import type { FormAnalysis } from '../vision/index.js';
import type { FieldMapping } from '../vision/field-mapper.js';

export interface AnswerSuggestion {
  value: string;
  confidence: number;
  source: 'history' | 'similar_field';
  context?: string;
}

export interface FormSearchResult {
  form: FormDocument;
  relevance: number;
  matchedFields?: string[];
}

/**
 * Ingest a form with its visual analysis into the vector store
 */
export async function ingestForm(
  formId: string,
  title: string,
  formType: string,
  analysis: FormAnalysis,
  mappings: FieldMapping[],
  filePath?: string
): Promise<{ formId: string; fieldsIngested: number }> {
  // Create form document
  const formDoc: FormDocument = {
    id: formId,
    title,
    formType,
    description: analysis.description,
    fieldCount: mappings.length,
    sections: [...new Set(mappings.map(m => m.section).filter(Boolean) as string[])],
    filePath,
  };

  await addForm(formDoc);

  // Create field documents
  const fieldDocs: FieldDocument[] = mappings.map((m, index) => ({
    id: `${formId}_field_${index}`,
    formId,
    pdfFieldName: m.pdfFieldName,
    label: m.label,
    description: m.description,
    fieldType: m.fieldType,
    section: m.section,
    required: m.required,
  }));

  await addFields(fieldDocs);

  return {
    formId,
    fieldsIngested: fieldDocs.length,
  };
}

/**
 * Store an answer for future suggestions
 */
export async function storeAnswer(
  formId: string,
  fieldId: string,
  fieldLabel: string,
  value: string
): Promise<void> {
  const answerDoc: AnswerDocument = {
    id: `${formId}_${fieldId}_${Date.now()}`,
    formId,
    fieldId,
    fieldLabel,
    value: String(value),
    timestamp: new Date().toISOString(),
  };

  await addAnswer(answerDoc);
}

/**
 * Get answer suggestions for a field based on historical data
 */
export async function suggestAnswers(
  fieldLabel: string,
  fieldType: string,
  limit: number = 3
): Promise<AnswerSuggestion[]> {
  const suggestions: AnswerSuggestion[] = [];

  // Search for similar answers from history
  const historicalAnswers = await searchAnswers(fieldLabel, limit * 2);

  for (const answer of historicalAnswers) {
    if (answer.similarity > 0.7) {
      suggestions.push({
        value: answer.value,
        confidence: answer.similarity,
        source: 'history',
        context: `Previously used for "${answer.fieldLabel}"`,
      });
    }
  }

  // Search for similar fields that might have answers
  const similarFields = await searchFields(fieldLabel, limit);

  for (const field of similarFields) {
    if (field.similarity > 0.8 && !suggestions.some(s => s.value === field.label)) {
      // This is a similar field - could suggest based on field type patterns
      suggestions.push({
        value: getDefaultForFieldType(fieldType),
        confidence: field.similarity * 0.5, // Lower confidence for type-based suggestions
        source: 'similar_field',
        context: `Similar to "${field.label}"`,
      });
    }
  }

  // Sort by confidence and deduplicate
  const seen = new Set<string>();
  return suggestions
    .filter(s => {
      if (seen.has(s.value)) return false;
      seen.add(s.value);
      return true;
    })
    .sort((a, b) => b.confidence - a.confidence)
    .slice(0, limit);
}

/**
 * Find similar forms for context
 */
export async function findSimilarForms(
  query: string,
  limit: number = 5
): Promise<FormSearchResult[]> {
  const forms = await searchForms(query, limit);

  return forms.map(form => ({
    form,
    relevance: form.similarity,
  }));
}

/**
 * Find fields matching a query across all forms
 */
export async function findMatchingFields(
  query: string,
  limit: number = 10
): Promise<Array<FieldDocument & { similarity: number }>> {
  return searchFields(query, limit);
}

/**
 * Get a default value suggestion based on field type
 */
function getDefaultForFieldType(fieldType: string): string {
  switch (fieldType.toLowerCase()) {
    case 'date':
      return new Date().toISOString().split('T')[0];
    case 'email':
      return '[email address]';
    case 'phone':
      return '[phone number]';
    case 'checkbox':
    case 'yes_no':
      return 'Yes';
    case 'number':
    case 'currency':
      return '0';
    default:
      return '';
  }
}

/**
 * Build context for LLM from RAG results
 */
export async function buildRAGContext(
  query: string,
  _currentFormType?: string
): Promise<string> {
  const context: string[] = [];

  // Find similar forms
  const similarForms = await findSimilarForms(query, 3);
  if (similarForms.length > 0) {
    context.push('Similar forms found:');
    for (const result of similarForms) {
      context.push(`- ${result.form.title} (${result.form.formType}): ${result.relevance.toFixed(2)} relevance`);
    }
  }

  // Find relevant fields
  const matchingFields = await findMatchingFields(query, 5);
  if (matchingFields.length > 0) {
    context.push('\nRelevant fields:');
    for (const field of matchingFields) {
      context.push(`- ${field.label}: ${field.description} (${field.similarity.toFixed(2)} match)`);
    }
  }

  return context.join('\n');
}
