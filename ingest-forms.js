/**
 * Direct form ingestion script
 *
 * Note: This uses direct imports from source files since tsup bundles
 * everything into a single dist/index.js file.
 */

import { readFile } from 'fs/promises';
import { getPDFFormFields } from './dist/pdf-filler.js';
import { analyzeFormWithVision, mapFieldsToVision, createBasicFieldMappings } from './dist/vision/index.js';
import { ingestForm as ingestToVector, isQdrantAvailable } from './dist/rag/index.js';
import { addFormToGraph, isNeo4jAvailable } from './dist/graph/index.js';
import { isOpenAIConfigured } from './dist/config.js';

// Re-implement orchestrator ingest for this script
async function ingestForm(pdfBytes, filePath, useVision = true) {
  const errors = [];
  const formId = `form_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;

  // Step 1: Extract PDF form fields
  const pdfFields = await getPDFFormFields(pdfBytes);

  // Step 2: Analyze with vision (if enabled and configured)
  let visionAnalysis = null;
  let mappings = [];
  let visionAnalyzed = false;

  if (useVision && isOpenAIConfigured() && pdfFields.length > 0) {
    try {
      visionAnalysis = await analyzeFormWithVision(pdfBytes, pdfFields);
      const mappingResult = mapFieldsToVision(pdfFields, visionAnalysis);
      mappings = mappingResult.mappings;
      visionAnalyzed = true;
    } catch (error) {
      errors.push(`Vision analysis failed: ${error.message}`);
      const basicResult = createBasicFieldMappings(pdfFields);
      mappings = basicResult.mappings;
    }
  } else {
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
    } catch (error) {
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
    } catch (error) {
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

async function getOrchestratorStatus() {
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

async function main() {
  const forms = [
    '/Users/J/git/Formwork/forms/BTF32033-Partial_transfer_within_Panorama_Super.pdf',
    '/Users/J/git/Formwork/forms/BTF34024-BTSuperInvest_Super_account_to_account_transfers-partial.pdf'
  ];

  console.log('Checking service status...');
  const status = await getOrchestratorStatus();
  console.log('Services:', status);

  for (const formPath of forms) {
    console.log(`\n${'='.repeat(60)}`);
    console.log(`Ingesting: ${formPath.split('/').pop()}`);
    console.log('='.repeat(60));

    try {
      const pdfBytes = await readFile(formPath);
      const result = await ingestForm(pdfBytes, formPath, true);

      console.log('\nResult:');
      console.log(`  Form ID: ${result.formId}`);
      console.log(`  Title: ${result.title}`);
      console.log(`  Type: ${result.formType}`);
      console.log(`  Fields: ${result.fieldCount}`);
      console.log(`  Vision analyzed: ${result.visionAnalyzed}`);
      console.log(`  Vector stored: ${result.vectorStored}`);
      console.log(`  Graph stored: ${result.graphStored}`);

      if (result.errors.length > 0) {
        console.log(`  Errors: ${result.errors.join(', ')}`);
      }

      console.log('\nField mappings (first 5):');
      result.mappings.slice(0, 5).forEach((m, i) => {
        console.log(`  ${i+1}. ${m.pdfFieldName} -> "${m.label}" (${m.source}, ${(m.confidence * 100).toFixed(0)}%)`);
      });
      if (result.mappings.length > 5) {
        console.log(`  ... and ${result.mappings.length - 5} more fields`);
      }
    } catch (error) {
      console.error(`Error ingesting ${formPath}:`, error.message);
    }
  }
}

main().catch(console.error);
