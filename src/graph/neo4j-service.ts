/**
 * Neo4j Service
 *
 * Manages connections and operations with Neo4j graph database.
 */

import neo4j, { Driver, Session } from 'neo4j-driver';
import { getConfig, isNeo4jConfigured } from '../config.js';

let driver: Driver | null = null;

/**
 * Get or create the Neo4j driver
 */
function getDriver(): Driver {
  if (!driver) {
    if (!isNeo4jConfigured()) {
      throw new Error('Neo4j not configured. Set NEO4J_URI and NEO4J_PASSWORD environment variables.');
    }

    const config = getConfig();
    driver = neo4j.driver(
      config.neo4j.uri,
      neo4j.auth.basic(config.neo4j.user, config.neo4j.password)
    );
  }
  return driver;
}

/**
 * Get a Neo4j session
 */
export function getSession(): Session {
  return getDriver().session();
}

/**
 * Run a Cypher query
 */
export async function runQuery<T = any>(
  query: string,
  params: Record<string, any> = {}
): Promise<T[]> {
  const session = getSession();
  try {
    const result = await session.run(query, params);
    return result.records.map(record => record.toObject() as T);
  } finally {
    await session.close();
  }
}

/**
 * Run a write transaction
 */
export async function writeTransaction<T = any>(
  query: string,
  params: Record<string, any> = {}
): Promise<T[]> {
  const session = getSession();
  try {
    const result = await session.executeWrite(async tx => {
      return tx.run(query, params);
    });
    return result.records.map(record => record.toObject() as T);
  } finally {
    await session.close();
  }
}

/**
 * Check if Neo4j is available
 */
export async function isNeo4jAvailable(): Promise<boolean> {
  try {
    const d = getDriver();
    await d.verifyConnectivity();
    return true;
  } catch {
    return false;
  }
}

/**
 * Close the driver connection
 */
export async function closeDriver(): Promise<void> {
  if (driver) {
    await driver.close();
    driver = null;
  }
}

/**
 * Form node operations
 */
export const FormNode = {
  async create(form: {
    id: string;
    title: string;
    formType: string;
    description: string;
    filePath?: string;
  }): Promise<void> {
    await writeTransaction(
      `CREATE (f:Form {
        id: $id,
        title: $title,
        formType: $formType,
        description: $description,
        filePath: $filePath,
        createdAt: datetime()
      })`,
      form
    );
  },

  async findById(id: string): Promise<any | null> {
    const results = await runQuery(
      `MATCH (f:Form {id: $id}) RETURN f`,
      { id }
    );
    return results.length > 0 ? results[0].f.properties : null;
  },

  async findAll(): Promise<any[]> {
    const results = await runQuery(`MATCH (f:Form) RETURN f`);
    return results.map(r => r.f.properties);
  },

  async delete(id: string): Promise<void> {
    await writeTransaction(
      `MATCH (f:Form {id: $id})
       OPTIONAL MATCH (f)-[r]-()
       DELETE r, f`,
      { id }
    );
  },
};

/**
 * Section node operations
 */
export const SectionNode = {
  async create(section: {
    id: string;
    name: string;
    order: number;
    formId: string;
  }): Promise<void> {
    await writeTransaction(
      `MATCH (f:Form {id: $formId})
       CREATE (s:Section {
         id: $id,
         name: $name,
         order: $order
       })
       CREATE (f)-[:HAS_SECTION]->(s)`,
      section
    );
  },

  async findByForm(formId: string): Promise<any[]> {
    const results = await runQuery(
      `MATCH (f:Form {id: $formId})-[:HAS_SECTION]->(s:Section)
       RETURN s ORDER BY s.order`,
      { formId }
    );
    return results.map(r => r.s.properties);
  },
};

/**
 * Field node operations
 */
export const FieldNode = {
  async create(field: {
    id: string;
    pdfFieldName: string;
    label: string;
    description: string;
    fieldType: string;
    required: boolean;
    formId: string;
    sectionId?: string;
  }): Promise<void> {
    if (field.sectionId) {
      await writeTransaction(
        `MATCH (f:Form {id: $formId})
         MATCH (s:Section {id: $sectionId})
         CREATE (fld:Field {
           id: $id,
           pdfFieldName: $pdfFieldName,
           label: $label,
           description: $description,
           fieldType: $fieldType,
           required: $required
         })
         CREATE (f)-[:HAS_FIELD]->(fld)
         CREATE (s)-[:CONTAINS]->(fld)`,
        field
      );
    } else {
      await writeTransaction(
        `MATCH (f:Form {id: $formId})
         CREATE (fld:Field {
           id: $id,
           pdfFieldName: $pdfFieldName,
           label: $label,
           description: $description,
           fieldType: $fieldType,
           required: $required
         })
         CREATE (f)-[:HAS_FIELD]->(fld)`,
        field
      );
    }
  },

  async findByForm(formId: string): Promise<any[]> {
    const results = await runQuery(
      `MATCH (f:Form {id: $formId})-[:HAS_FIELD]->(fld:Field)
       RETURN fld`,
      { formId }
    );
    return results.map(r => r.fld.properties);
  },

  async findSimilar(label: string, limit: number = 5): Promise<any[]> {
    // Simple text similarity using contains
    const results = await runQuery(
      `MATCH (fld:Field)
       WHERE toLower(fld.label) CONTAINS toLower($label)
          OR toLower(fld.description) CONTAINS toLower($label)
       RETURN fld
       LIMIT $limit`,
      { label, limit: neo4j.int(limit) }
    );
    return results.map(r => r.fld.properties);
  },

  async createSimilarityRelationship(fieldId1: string, fieldId2: string, similarity: number): Promise<void> {
    await writeTransaction(
      `MATCH (f1:Field {id: $fieldId1})
       MATCH (f2:Field {id: $fieldId2})
       MERGE (f1)-[r:SIMILAR_TO]->(f2)
       SET r.similarity = $similarity`,
      { fieldId1, fieldId2, similarity }
    );
  },
};

/**
 * Answer node operations
 */
export const AnswerNode = {
  async create(answer: {
    id: string;
    value: string;
    fieldId: string;
    userId?: string;
  }): Promise<void> {
    if (answer.userId) {
      await writeTransaction(
        `MATCH (fld:Field {id: $fieldId})
         MERGE (u:User {id: $userId})
         CREATE (a:Answer {
           id: $id,
           value: $value,
           timestamp: datetime()
         })
         CREATE (a)-[:ANSWERS]->(fld)
         CREATE (u)-[:PROVIDED]->(a)`,
        answer
      );
    } else {
      await writeTransaction(
        `MATCH (fld:Field {id: $fieldId})
         CREATE (a:Answer {
           id: $id,
           value: $value,
           timestamp: datetime()
         })
         CREATE (a)-[:ANSWERS]->(fld)`,
        answer
      );
    }
  },

  async findByField(fieldId: string): Promise<any[]> {
    const results = await runQuery(
      `MATCH (a:Answer)-[:ANSWERS]->(fld:Field {id: $fieldId})
       RETURN a ORDER BY a.timestamp DESC`,
      { fieldId }
    );
    return results.map(r => r.a.properties);
  },

  async findRecent(limit: number = 10): Promise<any[]> {
    const results = await runQuery(
      `MATCH (a:Answer)-[:ANSWERS]->(fld:Field)<-[:HAS_FIELD]-(f:Form)
       RETURN a, fld, f
       ORDER BY a.timestamp DESC
       LIMIT $limit`,
      { limit: neo4j.int(limit) }
    );
    return results.map(r => ({
      answer: r.a.properties,
      field: r.fld.properties,
      form: r.f.properties,
    }));
  },
};

/**
 * Create form similarity relationships based on shared field types
 */
export async function createFormSimilarities(): Promise<void> {
  await writeTransaction(
    `MATCH (f1:Form)-[:HAS_FIELD]->(fld1:Field)
     MATCH (f2:Form)-[:HAS_FIELD]->(fld2:Field)
     WHERE f1 <> f2
       AND fld1.fieldType = fld2.fieldType
       AND toLower(fld1.label) = toLower(fld2.label)
     WITH f1, f2, count(*) as commonFields
     WHERE commonFields > 2
     MERGE (f1)-[r:SIMILAR_TO]->(f2)
     SET r.commonFields = commonFields`
  );
}
