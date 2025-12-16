/**
 * Graph RAG
 *
 * Combines graph traversal with retrieval for enhanced context.
 */

import {
  runQuery,
  FormNode,
  FieldNode,
  SectionNode,
  AnswerNode,
} from './neo4j-service.js';
import type { FieldMapping } from '../vision/field-mapper.js';
import type { FormAnalysis } from '../vision/index.js';

export interface GraphFormContext {
  form: any;
  sections: any[];
  fields: any[];
  relatedForms: any[];
  answerHistory: any[];
}

export interface GraphFieldContext {
  field: any;
  form: any;
  section?: any;
  similarFields: any[];
  previousAnswers: any[];
}

/**
 * Add a form and its structure to the knowledge graph
 */
export async function addFormToGraph(
  formId: string,
  title: string,
  formType: string,
  analysis: FormAnalysis,
  mappings: FieldMapping[],
  filePath?: string
): Promise<{ nodesCreated: number }> {
  let nodesCreated = 0;

  // Create form node
  await FormNode.create({
    id: formId,
    title,
    formType,
    description: analysis.description,
    filePath,
  });
  nodesCreated++;

  // Create sections
  const sections = [...new Set(mappings.map(m => m.section).filter(Boolean) as string[])];
  for (let i = 0; i < sections.length; i++) {
    const sectionName = sections[i];
    const sectionId = `${formId}_section_${i}`;
    await SectionNode.create({
      id: sectionId,
      name: sectionName,
      order: i,
      formId,
    });
    nodesCreated++;
  }

  // Create field nodes
  for (let i = 0; i < mappings.length; i++) {
    const mapping = mappings[i];
    const fieldId = `${formId}_field_${i}`;
    const sectionIndex = mapping.section ? sections.indexOf(mapping.section) : -1;
    const sectionId = sectionIndex >= 0 ? `${formId}_section_${sectionIndex}` : undefined;

    await FieldNode.create({
      id: fieldId,
      pdfFieldName: mapping.pdfFieldName,
      label: mapping.label,
      description: mapping.description,
      fieldType: mapping.fieldType,
      required: mapping.required,
      formId,
      sectionId,
    });
    nodesCreated++;
  }

  return { nodesCreated };
}

/**
 * Get full context for a form from the graph
 */
export async function getFormContext(formId: string): Promise<GraphFormContext | null> {
  const form = await FormNode.findById(formId);
  if (!form) return null;

  const sections = await SectionNode.findByForm(formId);
  const fields = await FieldNode.findByForm(formId);

  // Find related forms
  const relatedResults = await runQuery(
    `MATCH (f:Form {id: $formId})-[:SIMILAR_TO]->(related:Form)
     RETURN related
     LIMIT 5`,
    { formId }
  );
  const relatedForms = relatedResults.map(r => r.related.properties);

  // Get recent answers for this form's fields
  const answerResults = await runQuery(
    `MATCH (f:Form {id: $formId})-[:HAS_FIELD]->(fld:Field)<-[:ANSWERS]-(a:Answer)
     RETURN a, fld
     ORDER BY a.timestamp DESC
     LIMIT 20`,
    { formId }
  );
  const answerHistory = answerResults.map(r => ({
    answer: r.a.properties,
    field: r.fld.properties,
  }));

  return {
    form,
    sections,
    fields,
    relatedForms,
    answerHistory,
  };
}

/**
 * Get context for a specific field
 */
export async function getFieldContext(fieldId: string): Promise<GraphFieldContext | null> {
  const results = await runQuery(
    `MATCH (fld:Field {id: $fieldId})<-[:HAS_FIELD]-(f:Form)
     OPTIONAL MATCH (s:Section)-[:CONTAINS]->(fld)
     RETURN fld, f, s`,
    { fieldId }
  );

  if (results.length === 0) return null;

  const field = results[0].fld.properties;
  const form = results[0].f.properties;
  const section = results[0].s?.properties;

  // Find similar fields across all forms
  const similarFields = await FieldNode.findSimilar(field.label, 5);

  // Get previous answers for this field
  const previousAnswers = await AnswerNode.findByField(fieldId);

  return {
    field,
    form,
    section,
    similarFields: similarFields.filter(f => f.id !== fieldId),
    previousAnswers,
  };
}

/**
 * Find fields that commonly appear together
 */
export async function findCoOccurringFields(fieldLabel: string): Promise<any[]> {
  const results = await runQuery(
    `MATCH (fld1:Field)
     WHERE toLower(fld1.label) CONTAINS toLower($label)
     MATCH (fld1)<-[:HAS_FIELD]-(f:Form)-[:HAS_FIELD]->(fld2:Field)
     WHERE fld1 <> fld2
     WITH fld2.label as label, fld2.fieldType as fieldType, count(*) as occurrences
     ORDER BY occurrences DESC
     RETURN label, fieldType, occurrences
     LIMIT 10`,
    { label: fieldLabel }
  );
  return results;
}

/**
 * Get answer suggestions based on graph relationships
 */
export async function getGraphBasedSuggestions(
  fieldLabel: string,
  fieldType: string,
  formType?: string
): Promise<Array<{ value: string; confidence: number; reason: string }>> {
  const suggestions: Array<{ value: string; confidence: number; reason: string }> = [];

  // Find answers for similar fields
  const similarFieldAnswers = await runQuery(
    `MATCH (fld:Field)<-[:ANSWERS]-(a:Answer)
     WHERE toLower(fld.label) CONTAINS toLower($label)
        OR toLower(fld.description) CONTAINS toLower($label)
     WITH a.value as value, count(*) as frequency
     ORDER BY frequency DESC
     RETURN value, frequency
     LIMIT 5`,
    { label: fieldLabel }
  );

  for (const result of similarFieldAnswers) {
    suggestions.push({
      value: result.value,
      confidence: Math.min(0.9, 0.5 + (result.frequency / 10)),
      reason: `Used ${result.frequency} times for similar fields`,
    });
  }

  // If form type is specified, look for answers from same form type
  if (formType) {
    const formTypeAnswers = await runQuery(
      `MATCH (f:Form {formType: $formType})-[:HAS_FIELD]->(fld:Field)<-[:ANSWERS]-(a:Answer)
       WHERE fld.fieldType = $fieldType
       WITH a.value as value, count(*) as frequency
       ORDER BY frequency DESC
       RETURN value, frequency
       LIMIT 3`,
      { formType, fieldType }
    );

    for (const result of formTypeAnswers) {
      if (!suggestions.some(s => s.value === result.value)) {
        suggestions.push({
          value: result.value,
          confidence: Math.min(0.8, 0.4 + (result.frequency / 10)),
          reason: `Common in ${formType} forms`,
        });
      }
    }
  }

  return suggestions.sort((a, b) => b.confidence - a.confidence).slice(0, 5);
}

/**
 * Store an answer in the graph
 */
export async function storeAnswerInGraph(
  formId: string,
  fieldIndex: number,
  value: string,
  userId?: string
): Promise<void> {
  const fieldId = `${formId}_field_${fieldIndex}`;
  const answerId = `${fieldId}_answer_${Date.now()}`;

  await AnswerNode.create({
    id: answerId,
    value: String(value),
    fieldId,
    userId,
  });
}

/**
 * Query the graph with natural language (simplified)
 */
export async function queryGraph(query: string): Promise<any[]> {
  const lowerQuery = query.toLowerCase();

  // Simple pattern matching for common queries
  if (lowerQuery.includes('form') && (lowerQuery.includes('list') || lowerQuery.includes('all'))) {
    return FormNode.findAll();
  }

  if (lowerQuery.includes('similar') && lowerQuery.includes('form')) {
    const results = await runQuery(
      `MATCH (f1:Form)-[r:SIMILAR_TO]->(f2:Form)
       RETURN f1, f2, r.commonFields as commonFields
       LIMIT 10`
    );
    return results;
  }

  if (lowerQuery.includes('answer') && lowerQuery.includes('recent')) {
    return AnswerNode.findRecent(10);
  }

  if (lowerQuery.includes('field') && lowerQuery.includes('required')) {
    const results = await runQuery(
      `MATCH (f:Form)-[:HAS_FIELD]->(fld:Field {required: true})
       RETURN f.title as form, fld.label as field
       LIMIT 20`
    );
    return results;
  }

  // Default: search for forms matching the query
  const results = await runQuery(
    `MATCH (f:Form)
     WHERE toLower(f.title) CONTAINS toLower($query)
        OR toLower(f.description) CONTAINS toLower($query)
        OR toLower(f.formType) CONTAINS toLower($query)
     RETURN f
     LIMIT 10`,
    { query }
  );
  return results.map(r => r.f.properties);
}

/**
 * Build context string for LLM from graph data
 */
export async function buildGraphContext(formId: string, fieldLabel?: string): Promise<string> {
  const context: string[] = [];

  const formContext = await getFormContext(formId);
  if (formContext) {
    context.push(`Form: ${formContext.form.title} (${formContext.form.formType})`);
    context.push(`Fields: ${formContext.fields.length}`);
    context.push(`Sections: ${formContext.sections.map(s => s.name).join(', ') || 'None'}`);

    if (formContext.relatedForms.length > 0) {
      context.push(`\nRelated forms:`);
      for (const rf of formContext.relatedForms) {
        context.push(`- ${rf.title}`);
      }
    }

    if (fieldLabel && formContext.answerHistory.length > 0) {
      const relevantAnswers = formContext.answerHistory.filter(
        ah => ah.field.label.toLowerCase().includes(fieldLabel.toLowerCase())
      );
      if (relevantAnswers.length > 0) {
        context.push(`\nPrevious answers for similar fields:`);
        for (const ah of relevantAnswers.slice(0, 3)) {
          context.push(`- ${ah.field.label}: "${ah.answer.value}"`);
        }
      }
    }
  }

  return context.join('\n');
}
