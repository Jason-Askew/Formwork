/**
 * Qdrant Vector Database Service
 *
 * Manages vector storage and retrieval using Qdrant.
 * Replaces ChromaDB with same interface.
 */

import { QdrantClient } from '@qdrant/js-client-rest';
import { getConfig } from '../config.js';
import { generateEmbedding, generateEmbeddings } from './embedding-service.js';

// Collection names
const COLLECTIONS = {
  FORMS: 'form_templates',
  FIELDS: 'field_descriptions',
  ANSWERS: 'question_answers',
} as const;

// OpenAI text-embedding-3-small produces 1536 dimensions
const VECTOR_SIZE = 1536;

export interface FormDocument {
  id: string;
  title: string;
  formType: string;
  description: string;
  fieldCount: number;
  sections: string[];
  filePath?: string;
}

export interface FieldDocument {
  id: string;
  formId: string;
  pdfFieldName: string;
  label: string;
  description: string;
  fieldType: string;
  section?: string;
  required: boolean;
}

export interface AnswerDocument {
  id: string;
  formId: string;
  fieldId: string;
  fieldLabel: string;
  value: string;
  timestamp: string;
}

let qdrantClient: QdrantClient | null = null;

/**
 * Get or create Qdrant client
 */
function getQdrantClient(): QdrantClient {
  if (!qdrantClient) {
    const config = getConfig();
    const host = config.qdrant?.host || 'localhost';
    const port = config.qdrant?.port || 6333;

    qdrantClient = new QdrantClient({
      url: `http://${host}:${port}`,
    });
  }
  return qdrantClient;
}

/**
 * Ensure collection exists with correct configuration
 */
async function ensureCollection(name: string): Promise<void> {
  const client = getQdrantClient();

  try {
    await client.getCollection(name);
  } catch {
    // Collection doesn't exist, create it
    await client.createCollection(name, {
      vectors: {
        size: VECTOR_SIZE,
        distance: 'Cosine',
      },
    });
  }
}

/**
 * Generate a numeric ID from a string ID
 */
function stringToNumericId(str: string): number {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32bit integer
  }
  return Math.abs(hash);
}

/**
 * Add a form to the vector store
 */
export async function addForm(form: FormDocument): Promise<void> {
  await ensureCollection(COLLECTIONS.FORMS);
  const client = getQdrantClient();

  // Create text for embedding
  const text = `${form.title}. ${form.description}. Type: ${form.formType}. Sections: ${form.sections.join(', ')}`;
  const embedding = await generateEmbedding(text);

  await client.upsert(COLLECTIONS.FORMS, {
    wait: true,
    points: [
      {
        id: stringToNumericId(form.id),
        vector: embedding,
        payload: {
          originalId: form.id,
          title: form.title,
          formType: form.formType,
          description: form.description,
          fieldCount: form.fieldCount,
          sections: form.sections,
          filePath: form.filePath || '',
        },
      },
    ],
  });
}

/**
 * Add fields to the vector store
 */
export async function addFields(fields: FieldDocument[]): Promise<void> {
  if (fields.length === 0) return;

  await ensureCollection(COLLECTIONS.FIELDS);
  const client = getQdrantClient();

  // Create texts for embedding
  const texts = fields.map(f =>
    `${f.label}. ${f.description}. Type: ${f.fieldType}. Section: ${f.section || 'General'}`
  );

  const embeddings = await generateEmbeddings(texts);

  const points = fields.map((f, index) => ({
    id: stringToNumericId(f.id),
    vector: embeddings[index].embedding,
    payload: {
      originalId: f.id,
      formId: f.formId,
      pdfFieldName: f.pdfFieldName,
      label: f.label,
      description: f.description,
      fieldType: f.fieldType,
      section: f.section || '',
      required: f.required,
    },
  }));

  await client.upsert(COLLECTIONS.FIELDS, {
    wait: true,
    points,
  });
}

/**
 * Add an answer to the vector store
 */
export async function addAnswer(answer: AnswerDocument): Promise<void> {
  await ensureCollection(COLLECTIONS.ANSWERS);
  const client = getQdrantClient();

  const text = `Question: ${answer.fieldLabel}. Answer: ${answer.value}`;
  const embedding = await generateEmbedding(text);

  await client.upsert(COLLECTIONS.ANSWERS, {
    wait: true,
    points: [
      {
        id: stringToNumericId(answer.id),
        vector: embedding,
        payload: {
          originalId: answer.id,
          formId: answer.formId,
          fieldId: answer.fieldId,
          fieldLabel: answer.fieldLabel,
          value: answer.value,
          timestamp: answer.timestamp,
        },
      },
    ],
  });
}

/**
 * Search for similar forms
 */
export async function searchForms(
  query: string,
  limit: number = 5
): Promise<Array<FormDocument & { similarity: number }>> {
  try {
    await ensureCollection(COLLECTIONS.FORMS);
  } catch {
    return [];
  }

  const client = getQdrantClient();
  const queryEmbedding = await generateEmbedding(query);

  const results = await client.search(COLLECTIONS.FORMS, {
    vector: queryEmbedding,
    limit,
    with_payload: true,
  });

  return results.map(result => ({
    id: result.payload?.originalId as string || String(result.id),
    title: result.payload?.title as string || '',
    formType: result.payload?.formType as string || '',
    description: result.payload?.description as string || '',
    fieldCount: result.payload?.fieldCount as number || 0,
    sections: result.payload?.sections as string[] || [],
    filePath: result.payload?.filePath as string,
    similarity: result.score,
  }));
}

/**
 * Search for similar fields
 */
export async function searchFields(
  query: string,
  limit: number = 10,
  formId?: string
): Promise<Array<FieldDocument & { similarity: number }>> {
  try {
    await ensureCollection(COLLECTIONS.FIELDS);
  } catch {
    return [];
  }

  const client = getQdrantClient();
  const queryEmbedding = await generateEmbedding(query);

  const filter = formId
    ? {
        must: [
          {
            key: 'formId',
            match: { value: formId },
          },
        ],
      }
    : undefined;

  const results = await client.search(COLLECTIONS.FIELDS, {
    vector: queryEmbedding,
    limit,
    with_payload: true,
    filter,
  });

  return results.map(result => ({
    id: result.payload?.originalId as string || String(result.id),
    formId: result.payload?.formId as string || '',
    pdfFieldName: result.payload?.pdfFieldName as string || '',
    label: result.payload?.label as string || '',
    description: result.payload?.description as string || '',
    fieldType: result.payload?.fieldType as string || '',
    section: result.payload?.section as string,
    required: result.payload?.required as boolean || false,
    similarity: result.score,
  }));
}

/**
 * Search for similar answers (for suggestion)
 */
export async function searchAnswers(
  fieldLabel: string,
  limit: number = 5
): Promise<Array<AnswerDocument & { similarity: number }>> {
  try {
    await ensureCollection(COLLECTIONS.ANSWERS);
  } catch {
    return [];
  }

  const client = getQdrantClient();
  const queryEmbedding = await generateEmbedding(fieldLabel);

  const results = await client.search(COLLECTIONS.ANSWERS, {
    vector: queryEmbedding,
    limit,
    with_payload: true,
  });

  return results.map(result => ({
    id: result.payload?.originalId as string || String(result.id),
    formId: result.payload?.formId as string || '',
    fieldId: result.payload?.fieldId as string || '',
    fieldLabel: result.payload?.fieldLabel as string || '',
    value: result.payload?.value as string || '',
    timestamp: result.payload?.timestamp as string || '',
    similarity: result.score,
  }));
}

/**
 * Get all ingested forms
 */
export async function listIngestedForms(): Promise<FormDocument[]> {
  try {
    await ensureCollection(COLLECTIONS.FORMS);
  } catch {
    return [];
  }

  const client = getQdrantClient();

  // Scroll through all points in the collection
  const results = await client.scroll(COLLECTIONS.FORMS, {
    limit: 100,
    with_payload: true,
  });

  return results.points.map(point => ({
    id: point.payload?.originalId as string || String(point.id),
    title: point.payload?.title as string || '',
    formType: point.payload?.formType as string || '',
    description: point.payload?.description as string || '',
    fieldCount: point.payload?.fieldCount as number || 0,
    sections: point.payload?.sections as string[] || [],
    filePath: point.payload?.filePath as string,
  }));
}

/**
 * Delete a form and its fields
 */
export async function deleteForm(formId: string): Promise<void> {
  const client = getQdrantClient();

  // Delete form
  try {
    await client.delete(COLLECTIONS.FORMS, {
      wait: true,
      points: [stringToNumericId(formId)],
    });
  } catch {
    // Collection might not exist
  }

  // Delete associated fields
  try {
    await client.delete(COLLECTIONS.FIELDS, {
      wait: true,
      filter: {
        must: [
          {
            key: 'formId',
            match: { value: formId },
          },
        ],
      },
    });
  } catch {
    // Collection might not exist
  }
}

/**
 * Find a form by file path
 */
export async function findFormByFilePath(filePath: string): Promise<FormDocument | null> {
  try {
    await ensureCollection(COLLECTIONS.FORMS);
  } catch {
    return null;
  }

  const client = getQdrantClient();

  // Scroll through forms and find by filePath
  const results = await client.scroll(COLLECTIONS.FORMS, {
    limit: 100,
    with_payload: true,
    filter: {
      must: [
        {
          key: 'filePath',
          match: { value: filePath },
        },
      ],
    },
  });

  if (results.points.length === 0) {
    return null;
  }

  const point = results.points[0];
  return {
    id: point.payload?.originalId as string || String(point.id),
    title: point.payload?.title as string || '',
    formType: point.payload?.formType as string || '',
    description: point.payload?.description as string || '',
    fieldCount: point.payload?.fieldCount as number || 0,
    sections: point.payload?.sections as string[] || [],
    filePath: point.payload?.filePath as string,
  };
}

/**
 * Get all fields for a form by formId
 */
export async function getFieldsByFormId(formId: string): Promise<FieldDocument[]> {
  try {
    await ensureCollection(COLLECTIONS.FIELDS);
  } catch {
    return [];
  }

  const client = getQdrantClient();

  // Scroll through all fields for this form
  const results = await client.scroll(COLLECTIONS.FIELDS, {
    limit: 500, // Forms can have many fields
    with_payload: true,
    filter: {
      must: [
        {
          key: 'formId',
          match: { value: formId },
        },
      ],
    },
  });

  return results.points.map(point => ({
    id: point.payload?.originalId as string || String(point.id),
    formId: point.payload?.formId as string || '',
    pdfFieldName: point.payload?.pdfFieldName as string || '',
    label: point.payload?.label as string || '',
    description: point.payload?.description as string || '',
    fieldType: point.payload?.fieldType as string || '',
    section: point.payload?.section as string,
    required: point.payload?.required as boolean || false,
  }));
}

/**
 * Check if Qdrant is available
 */
export async function isQdrantAvailable(): Promise<boolean> {
  try {
    const client = getQdrantClient();
    await client.getCollections();
    return true;
  } catch {
    return false;
  }
}
