/**
 * Configuration for the Formwork agentic system
 */

import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

export interface Config {
  openai: {
    apiKey: string;
    visionModel: string;
    embeddingModel: string;
  };
  qdrant: {
    host: string;
    port: number;
  };
  neo4j: {
    uri: string;
    user: string;
    password: string;
  };
  dataDir: string;
}

function getEnvVar(name: string, defaultValue?: string): string {
  const value = process.env[name];
  if (!value && defaultValue === undefined) {
    throw new Error(`Environment variable ${name} is required but not set`);
  }
  return value || defaultValue || '';
}

function getEnvVarOptional(name: string): string | undefined {
  return process.env[name];
}

export function loadConfig(): Config {
  return {
    openai: {
      apiKey: getEnvVar('OPENAI_API_KEY', ''),
      visionModel: getEnvVar('OPENAI_VISION_MODEL', 'gpt-4o'),
      embeddingModel: getEnvVar('OPENAI_EMBEDDING_MODEL', 'text-embedding-3-small'),
    },
    qdrant: {
      host: getEnvVar('QDRANT_HOST', 'localhost'),
      port: parseInt(getEnvVar('QDRANT_PORT', '6333')),
    },
    neo4j: {
      uri: getEnvVar('NEO4J_URI', 'bolt://localhost:7687'),
      user: getEnvVar('NEO4J_USER', 'neo4j'),
      password: getEnvVar('NEO4J_PASSWORD', 'formwork123'),
    },
    dataDir: getEnvVar('DATA_DIR', join(__dirname, '..', 'data')),
  };
}

// Lazy-loaded singleton config
let _config: Config | null = null;

export function getConfig(): Config {
  if (!_config) {
    _config = loadConfig();
  }
  return _config;
}

// Check if services are configured
export function isOpenAIConfigured(): boolean {
  return !!process.env.OPENAI_API_KEY;
}

export function isNeo4jConfigured(): boolean {
  return !!process.env.NEO4J_PASSWORD || !!process.env.NEO4J_URI;
}

export function isQdrantConfigured(): boolean {
  // Qdrant can run locally without configuration
  return true;
}
