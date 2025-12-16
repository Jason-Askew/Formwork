/**
 * Neo4j Schema Management
 *
 * Defines and initializes the knowledge graph schema.
 */

import { writeTransaction, runQuery, isNeo4jAvailable } from './neo4j-service.js';

/**
 * Schema definition for the knowledge graph
 */
export const SCHEMA = {
  nodes: {
    Form: {
      properties: ['id', 'title', 'formType', 'description', 'filePath', 'createdAt'],
      indexes: ['id', 'formType'],
    },
    Section: {
      properties: ['id', 'name', 'order'],
      indexes: ['id'],
    },
    Field: {
      properties: ['id', 'pdfFieldName', 'label', 'description', 'fieldType', 'required'],
      indexes: ['id', 'fieldType', 'label'],
    },
    Answer: {
      properties: ['id', 'value', 'timestamp'],
      indexes: ['id'],
    },
    User: {
      properties: ['id', 'name'],
      indexes: ['id'],
    },
  },
  relationships: {
    HAS_SECTION: { from: 'Form', to: 'Section' },
    HAS_FIELD: { from: 'Form', to: 'Field' },
    CONTAINS: { from: 'Section', to: 'Field' },
    ANSWERS: { from: 'Answer', to: 'Field' },
    PROVIDED: { from: 'User', to: 'Answer' },
    SIMILAR_TO_FORM: { from: 'Form', to: 'Form', properties: ['commonFields'] },
    SIMILAR_TO_FIELD: { from: 'Field', to: 'Field', properties: ['similarity'] },
  },
};

/**
 * Initialize the schema with constraints and indexes
 */
export async function initializeSchema(): Promise<{ success: boolean; created: string[] }> {
  if (!(await isNeo4jAvailable())) {
    return { success: false, created: [] };
  }

  const created: string[] = [];

  // Create constraints for unique IDs
  const constraints = [
    { name: 'form_id_unique', query: 'CREATE CONSTRAINT form_id_unique IF NOT EXISTS FOR (f:Form) REQUIRE f.id IS UNIQUE' },
    { name: 'section_id_unique', query: 'CREATE CONSTRAINT section_id_unique IF NOT EXISTS FOR (s:Section) REQUIRE s.id IS UNIQUE' },
    { name: 'field_id_unique', query: 'CREATE CONSTRAINT field_id_unique IF NOT EXISTS FOR (f:Field) REQUIRE f.id IS UNIQUE' },
    { name: 'answer_id_unique', query: 'CREATE CONSTRAINT answer_id_unique IF NOT EXISTS FOR (a:Answer) REQUIRE a.id IS UNIQUE' },
    { name: 'user_id_unique', query: 'CREATE CONSTRAINT user_id_unique IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE' },
  ];

  for (const constraint of constraints) {
    try {
      await writeTransaction(constraint.query);
      created.push(`Constraint: ${constraint.name}`);
    } catch (error: any) {
      // Constraint might already exist
      if (!error.message?.includes('already exists')) {
        console.error(`Failed to create constraint ${constraint.name}:`, error.message);
      }
    }
  }

  // Create indexes for frequently queried properties
  const indexes = [
    { name: 'form_type_idx', query: 'CREATE INDEX form_type_idx IF NOT EXISTS FOR (f:Form) ON (f.formType)' },
    { name: 'field_type_idx', query: 'CREATE INDEX field_type_idx IF NOT EXISTS FOR (f:Field) ON (f.fieldType)' },
    { name: 'field_label_idx', query: 'CREATE INDEX field_label_idx IF NOT EXISTS FOR (f:Field) ON (f.label)' },
    { name: 'answer_timestamp_idx', query: 'CREATE INDEX answer_timestamp_idx IF NOT EXISTS FOR (a:Answer) ON (a.timestamp)' },
  ];

  for (const index of indexes) {
    try {
      await writeTransaction(index.query);
      created.push(`Index: ${index.name}`);
    } catch (error: any) {
      // Index might already exist
      if (!error.message?.includes('already exists')) {
        console.error(`Failed to create index ${index.name}:`, error.message);
      }
    }
  }

  return { success: true, created };
}

/**
 * Get schema statistics
 */
export async function getSchemaStats(): Promise<{
  nodeCount: Record<string, number>;
  relationshipCount: Record<string, number>;
}> {
  const nodeCountQuery = `
    MATCH (n)
    RETURN labels(n)[0] as label, count(n) as count
  `;

  const relCountQuery = `
    MATCH ()-[r]->()
    RETURN type(r) as type, count(r) as count
  `;

  const nodeResults = await runQuery(nodeCountQuery);
  const relResults = await runQuery(relCountQuery);

  const nodeCount: Record<string, number> = {};
  for (const r of nodeResults) {
    nodeCount[r.label] = r.count.toNumber ? r.count.toNumber() : r.count;
  }

  const relationshipCount: Record<string, number> = {};
  for (const r of relResults) {
    relationshipCount[r.type] = r.count.toNumber ? r.count.toNumber() : r.count;
  }

  return { nodeCount, relationshipCount };
}

/**
 * Clear all data from the graph (use with caution!)
 */
export async function clearGraph(): Promise<void> {
  await writeTransaction('MATCH (n) DETACH DELETE n');
}

/**
 * Export graph schema as Cypher statements
 */
export function exportSchemaAsCypher(): string {
  const statements: string[] = [
    '// Formwork Knowledge Graph Schema',
    '// Node Labels and Properties',
    '',
    '// Form - Represents a PDF form',
    '// Properties: id, title, formType, description, filePath, createdAt',
    '',
    '// Section - A section within a form',
    '// Properties: id, name, order',
    '',
    '// Field - A form field',
    '// Properties: id, pdfFieldName, label, description, fieldType, required',
    '',
    '// Answer - An answer provided for a field',
    '// Properties: id, value, timestamp',
    '',
    '// User - A user who provides answers',
    '// Properties: id, name',
    '',
    '// Relationships',
    '// (Form)-[:HAS_SECTION]->(Section)',
    '// (Form)-[:HAS_FIELD]->(Field)',
    '// (Section)-[:CONTAINS]->(Field)',
    '// (Answer)-[:ANSWERS]->(Field)',
    '// (User)-[:PROVIDED]->(Answer)',
    '// (Form)-[:SIMILAR_TO {commonFields: int}]->(Form)',
    '// (Field)-[:SIMILAR_TO {similarity: float}]->(Field)',
    '',
    '// Constraints',
    'CREATE CONSTRAINT form_id_unique IF NOT EXISTS FOR (f:Form) REQUIRE f.id IS UNIQUE;',
    'CREATE CONSTRAINT section_id_unique IF NOT EXISTS FOR (s:Section) REQUIRE s.id IS UNIQUE;',
    'CREATE CONSTRAINT field_id_unique IF NOT EXISTS FOR (f:Field) REQUIRE f.id IS UNIQUE;',
    'CREATE CONSTRAINT answer_id_unique IF NOT EXISTS FOR (a:Answer) REQUIRE a.id IS UNIQUE;',
    'CREATE CONSTRAINT user_id_unique IF NOT EXISTS FOR (u:User) REQUIRE u.id IS UNIQUE;',
    '',
    '// Indexes',
    'CREATE INDEX form_type_idx IF NOT EXISTS FOR (f:Form) ON (f.formType);',
    'CREATE INDEX field_type_idx IF NOT EXISTS FOR (f:Field) ON (f.fieldType);',
    'CREATE INDEX field_label_idx IF NOT EXISTS FOR (f:Field) ON (f.label);',
    'CREATE INDEX answer_timestamp_idx IF NOT EXISTS FOR (a:Answer) ON (a.timestamp);',
  ];

  return statements.join('\n');
}
