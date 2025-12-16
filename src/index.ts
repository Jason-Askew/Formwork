#!/usr/bin/env node

/**
 * MCP Form Server
 *
 * An MCP server that ingests PDF forms and provides a conversational
 * flow for filling out the form questions.
 */

import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  ListResourcesRequestSchema,
  ReadResourceRequestSchema,
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { FormSessionManager } from './form-session.js';
import { fillPDFForm, getCompletedFormPath, getPDFFormFields } from './pdf-filler.js';
import type { FormQuestion, ExportedFormData } from './types.js';
import { readFile } from 'fs/promises';
import {
  getOrchestratorStatus,
  ingestForm as orchestratorIngestForm,
  getAnswerSuggestions,
  searchSimilarForms,
  queryKnowledgeGraph,
  listForms as listIngestedForms,
} from './agent/index.js';
import { analyzeFormWithVision } from './vision/index.js';

// Parse command line arguments
const args = process.argv.slice(2);
const useHttp = args.includes('--http');
const portIndex = args.indexOf('--port');
const httpPort = portIndex !== -1 && args[portIndex + 1] ? parseInt(args[portIndex + 1], 10) : 3000;

// Base URL for download links (set dynamically when HTTP server starts)
let httpBaseUrl: string | undefined;

// Create form session manager instance
const formManager = new FormSessionManager();

// Create MCP server
const server = new Server(
  {
    name: 'mcp-form-server',
    version: '1.0.0',
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

// ============================================================================
// Tool Schemas
// ============================================================================

const LoadFormSchema = z.object({
  filePath: z.string().optional().describe('Absolute path to the PDF form file'),
  content: z.string().optional().describe('Base64-encoded PDF file content (for uploaded files)'),
  fileName: z.string().optional().describe('Original filename (used when providing content)'),
}).refine(data => data.filePath || data.content, {
  message: 'Either filePath or content must be provided',
});

const AnswerQuestionSchema = z.object({
  questionId: z.string().describe('ID of the question to answer'),
  answer: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
  ]).describe('The answer to the question'),
});

const AnswerCurrentSchema = z.object({
  answer: z.union([
    z.string(),
    z.number(),
    z.boolean(),
    z.array(z.string()),
  ]).describe('The answer to the current question'),
});

const GetQuestionSchema = z.object({
  questionId: z.string().describe('ID of the question to retrieve'),
});

const SkipToQuestionSchema = z.object({
  questionId: z.string().describe('ID of the question to skip to'),
});

const ExportFormatSchema = z.object({
  format: z.enum(['json', 'markdown', 'text']).default('json')
    .describe('Export format: json, markdown, or text'),
});

// ============================================================================
// Tool Handlers
// ============================================================================

/**
 * List available tools
 */
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: 'load_form',
        description: 'Load a PDF form from a file path OR from uploaded file content. This extracts all questions and prepares the form for conversational filling.',
        inputSchema: {
          type: 'object',
          properties: {
            filePath: {
              type: 'string',
              description: 'Absolute path to the PDF form file',
            },
            content: {
              type: 'string',
              description: 'Base64-encoded PDF file content (for uploaded files)',
            },
            fileName: {
              type: 'string',
              description: 'Original filename (used when providing content)',
            },
          },
        },
      },
      {
        name: 'list_questions',
        description: 'List all questions extracted from the currently loaded form. Shows question IDs, text, type, and whether they are required.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'get_question',
        description: 'Get details about a specific question by its ID.',
        inputSchema: {
          type: 'object',
          properties: {
            questionId: {
              type: 'string',
              description: 'ID of the question to retrieve',
            },
          },
          required: ['questionId'],
        },
      },
      {
        name: 'get_current_question',
        description: 'Get the current question in the conversational flow. Use this to know what question to ask the user next.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'answer_question',
        description: 'Answer a specific question by its ID. The answer will be validated according to the question type.',
        inputSchema: {
          type: 'object',
          properties: {
            questionId: {
              type: 'string',
              description: 'ID of the question to answer',
            },
            answer: {
              oneOf: [
                { type: 'string' },
                { type: 'number' },
                { type: 'boolean' },
                { type: 'array', items: { type: 'string' } },
              ],
              description: 'The answer to the question',
            },
          },
          required: ['questionId', 'answer'],
        },
      },
      {
        name: 'answer_current',
        description: 'Answer the current question in the conversational flow and automatically move to the next question.',
        inputSchema: {
          type: 'object',
          properties: {
            answer: {
              oneOf: [
                { type: 'string' },
                { type: 'number' },
                { type: 'boolean' },
                { type: 'array', items: { type: 'string' } },
              ],
              description: 'The answer to the current question',
            },
          },
          required: ['answer'],
        },
      },
      {
        name: 'get_progress',
        description: 'Get the current form completion progress, including number of answered questions, percentage complete, and remaining required questions.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'get_next_unanswered',
        description: 'Get the next unanswered question in the form.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'skip_to_question',
        description: 'Skip to a specific question in the form by its ID.',
        inputSchema: {
          type: 'object',
          properties: {
            questionId: {
              type: 'string',
              description: 'ID of the question to skip to',
            },
          },
          required: ['questionId'],
        },
      },
      {
        name: 'clear_answer',
        description: 'Clear the answer for a specific question, allowing it to be answered again.',
        inputSchema: {
          type: 'object',
          properties: {
            questionId: {
              type: 'string',
              description: 'ID of the question to clear',
            },
          },
          required: ['questionId'],
        },
      },
      {
        name: 'export_form',
        description: 'Export all form data including questions and answers in the specified format.',
        inputSchema: {
          type: 'object',
          properties: {
            format: {
              type: 'string',
              enum: ['json', 'markdown', 'text'],
              description: 'Export format: json, markdown, or text',
              default: 'json',
            },
          },
        },
      },
      {
        name: 'get_summary',
        description: 'Get a summary of the current form session, including title, progress, and completion status.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'reset_form',
        description: 'Clear all answers and start the form over from the beginning.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'close_form',
        description: 'Close the current form session. You will need to load a new form to continue.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'export_filled_pdf',
        description: 'Fill the PDF form with collected answers and generate a downloadable PDF file. Returns a URL where the filled form can be downloaded.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'get_pdf_fields',
        description: 'Get all fillable form fields from the current PDF. Useful for understanding what fields can be filled programmatically.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      // Agentic tools
      {
        name: 'get_service_status',
        description: 'Check the status of AI services (OpenAI, ChromaDB, Neo4j). Shows which services are configured and available.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'analyze_form_visually',
        description: 'Analyze a PDF form using GPT-4 Vision to extract human-readable field labels and understand the form layout. Requires OpenAI API key.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
      {
        name: 'ingest_form',
        description: 'Ingest the current form into the vector database (ChromaDB) and knowledge graph (Neo4j) for RAG-based suggestions. Optionally uses vision analysis.',
        inputSchema: {
          type: 'object',
          properties: {
            useVision: {
              type: 'boolean',
              description: 'Whether to use GPT-4 Vision for field label extraction (default: true)',
              default: true,
            },
          },
        },
      },
      {
        name: 'suggest_answer',
        description: 'Get AI-powered answer suggestions for a field based on historical answers and similar fields from RAG.',
        inputSchema: {
          type: 'object',
          properties: {
            fieldLabel: {
              type: 'string',
              description: 'The label/question text of the field',
            },
            fieldType: {
              type: 'string',
              description: 'The type of field (text, date, email, etc.)',
            },
            formType: {
              type: 'string',
              description: 'Optional form type for better suggestions',
            },
          },
          required: ['fieldLabel', 'fieldType'],
        },
      },
      {
        name: 'search_similar_forms',
        description: 'Search for similar forms in the knowledge base using semantic search.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Search query to find similar forms',
            },
            limit: {
              type: 'number',
              description: 'Maximum number of results (default: 5)',
              default: 5,
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'query_knowledge_graph',
        description: 'Query the Neo4j knowledge graph with natural language to find forms, fields, and answer patterns.',
        inputSchema: {
          type: 'object',
          properties: {
            query: {
              type: 'string',
              description: 'Natural language query (e.g., "list all forms", "find similar forms", "recent answers")',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'list_ingested_forms',
        description: 'List all forms that have been ingested into the knowledge base.',
        inputSchema: {
          type: 'object',
          properties: {},
        },
      },
    ],
  };
});

/**
 * Handle tool calls
 */
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  // Log tool calls for debugging
  console.error(`[${new Date().toISOString()}] TOOL CALL: ${name}`);
  console.error(`  Args: ${JSON.stringify(args)}`);

  try {
    switch (name) {
      case 'load_form': {
        const { filePath, content, fileName } = LoadFormSchema.parse(args);

        let metadata;
        if (content) {
          // Load from uploaded content
          metadata = await formManager.loadFormFromContent(content, fileName);
        } else if (filePath) {
          // Load from file path
          metadata = await formManager.loadForm(filePath);
        } else {
          throw new McpError(ErrorCode.InvalidParams, 'Either filePath or content must be provided');
        }

        const questions = formManager.getQuestions();

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: `Form loaded successfully: "${metadata.title}"`,
                metadata: {
                  sessionId: metadata.sessionId,
                  title: metadata.title,
                  totalQuestions: metadata.totalQuestions,
                  requiredQuestions: metadata.requiredQuestions,
                  sections: metadata.sections,
                },
                firstQuestion: questions[0] ? formatQuestionResponse(questions[0]) : null,
              }, null, 2),
            },
          ],
        };
      }

      case 'list_questions': {
        ensureFormLoaded();
        const questions = formManager.getQuestions();
        const answers = formManager.getAnswers();

        const questionList = questions.map((q) => ({
          id: q.id,
          text: q.text,
          type: q.type,
          required: q.required,
          section: q.section,
          answered: answers.has(q.id),
          options: q.options,
        }));

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                totalQuestions: questions.length,
                questions: questionList,
              }, null, 2),
            },
          ],
        };
      }

      case 'get_question': {
        ensureFormLoaded();
        const { questionId } = GetQuestionSchema.parse(args);
        const question = formManager.getQuestion(questionId);

        if (!question) {
          throw new McpError(ErrorCode.InvalidRequest, `Question not found: ${questionId}`);
        }

        const answer = formManager.getAnswer(questionId);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                question: formatQuestionResponse(question),
                currentAnswer: answer ? {
                  value: answer.value,
                  isValid: answer.isValid,
                  validationError: answer.validationError,
                } : null,
              }, null, 2),
            },
          ],
        };
      }

      case 'get_current_question': {
        ensureFormLoaded();
        const question = formManager.getCurrentQuestion();

        if (!question) {
          const progress = formManager.getProgress();
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  message: 'All questions have been answered!',
                  progress,
                  isComplete: progress.requiredRemaining === 0,
                }, null, 2),
              },
            ],
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                question: formatQuestionResponse(question),
                prompt: formManager.formatQuestionForDisplay(question),
              }, null, 2),
            },
          ],
        };
      }

      case 'answer_question': {
        ensureFormLoaded();
        const { questionId, answer } = AnswerQuestionSchema.parse(args);
        const result = formManager.answerQuestion(questionId, answer);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: result.isValid,
                questionId,
                answer: result.value,
                isValid: result.isValid,
                validationError: result.validationError,
                progress: formManager.getProgress(),
              }, null, 2),
            },
          ],
        };
      }

      case 'answer_current': {
        ensureFormLoaded();
        const { answer } = AnswerCurrentSchema.parse(args);
        const { answer: result, nextQuestion } = formManager.answerCurrentQuestion(answer);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: result.isValid,
                answeredQuestion: result.questionId,
                answer: result.value,
                isValid: result.isValid,
                validationError: result.validationError,
                nextQuestion: nextQuestion ? formatQuestionResponse(nextQuestion) : null,
                nextPrompt: nextQuestion ? formManager.formatQuestionForDisplay(nextQuestion) : null,
                progress: formManager.getProgress(),
              }, null, 2),
            },
          ],
        };
      }

      case 'get_progress': {
        ensureFormLoaded();
        const progress = formManager.getProgress();

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify(progress, null, 2),
            },
          ],
        };
      }

      case 'get_next_unanswered': {
        ensureFormLoaded();
        const question = formManager.getNextUnansweredQuestion();

        if (!question) {
          return {
            content: [
              {
                type: 'text',
                text: JSON.stringify({
                  message: 'All questions have been answered!',
                  progress: formManager.getProgress(),
                }, null, 2),
              },
            ],
          };
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                question: formatQuestionResponse(question),
                prompt: formManager.formatQuestionForDisplay(question),
              }, null, 2),
            },
          ],
        };
      }

      case 'skip_to_question': {
        ensureFormLoaded();
        const { questionId } = SkipToQuestionSchema.parse(args);
        const question = formManager.getQuestion(questionId);

        if (!question) {
          throw new McpError(ErrorCode.InvalidRequest, `Question not found: ${questionId}`);
        }

        const session = formManager.getSession()!;
        const index = session.questions.findIndex((q) => q.id === questionId);
        session.currentQuestionIndex = index;

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: `Skipped to question: ${question.text}`,
                question: formatQuestionResponse(question),
                prompt: formManager.formatQuestionForDisplay(question),
              }, null, 2),
            },
          ],
        };
      }

      case 'clear_answer': {
        ensureFormLoaded();
        const { questionId } = GetQuestionSchema.parse(args);
        const success = formManager.clearAnswer(questionId);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success,
                message: success
                  ? `Answer cleared for question: ${questionId}`
                  : `No answer found for question: ${questionId}`,
              }, null, 2),
            },
          ],
        };
      }

      case 'export_form': {
        ensureFormLoaded();
        const { format } = ExportFormatSchema.parse(args || {});
        const data = formManager.exportFormData();

        let output: string;

        switch (format) {
          case 'markdown':
            output = formatAsMarkdown(data);
            break;
          case 'text':
            output = formatAsText(data);
            break;
          case 'json':
          default:
            output = JSON.stringify(data, null, 2);
        }

        return {
          content: [
            {
              type: 'text',
              text: output,
            },
          ],
        };
      }

      case 'get_summary': {
        ensureFormLoaded();
        return {
          content: [
            {
              type: 'text',
              text: formManager.getSessionSummary(),
            },
          ],
        };
      }

      case 'reset_form': {
        ensureFormLoaded();
        formManager.resetForm();
        const firstQuestion = formManager.getQuestions()[0];

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: 'Form has been reset. All answers cleared.',
                firstQuestion: firstQuestion ? formatQuestionResponse(firstQuestion) : null,
              }, null, 2),
            },
          ],
        };
      }

      case 'close_form': {
        formManager.closeSession();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: 'Form session closed.',
              }, null, 2),
            },
          ],
        };
      }

      case 'export_filled_pdf': {
        ensureFormLoaded();
        const pdfBytes = formManager.getPDFBytes();
        if (!pdfBytes) {
          throw new McpError(ErrorCode.InvalidRequest, 'No PDF data available for filling');
        }

        // Get the answers in the format expected by fillPDFForm
        const answers = formManager.getAnswers();
        const answerMap = new Map<string, { value: any; isValid: boolean }>();
        for (const [id, answer] of answers) {
          answerMap.set(id, { value: answer.value, isValid: answer.isValid });
        }

        // Fill the PDF
        const result = await fillPDFForm(pdfBytes, answerMap, undefined, httpBaseUrl);

        if (!result.success) {
          throw new McpError(ErrorCode.InternalError, `Failed to fill PDF: ${result.errors.join(', ')}`);
        }

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                message: 'PDF form filled successfully',
                filename: result.filename,
                downloadUrl: result.downloadUrl,
                fieldsFilled: result.fieldsFilled,
                totalFields: result.fieldsTotal,
                note: result.downloadUrl
                  ? `Download your filled form at: ${result.downloadUrl}`
                  : 'Form saved locally. Enable HTTP mode to get download URL.',
                warnings: result.errors.length > 0 ? result.errors : undefined,
              }, null, 2),
            },
          ],
        };
      }

      case 'get_pdf_fields': {
        ensureFormLoaded();
        const pdfBytes = formManager.getPDFBytes();
        if (!pdfBytes) {
          throw new McpError(ErrorCode.InvalidRequest, 'No PDF data available');
        }

        const fields = await getPDFFormFields(pdfBytes);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                totalFields: fields.length,
                fields: fields,
              }, null, 2),
            },
          ],
        };
      }

      // Agentic tools
      case 'get_service_status': {
        const status = await getOrchestratorStatus();
        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                services: {
                  openai: {
                    configured: status.openai,
                    description: status.openai ? 'OpenAI API key is set' : 'Set OPENAI_API_KEY to enable vision and embeddings',
                  },
                  qdrant: {
                    available: status.qdrant,
                    description: status.qdrant ? 'Qdrant is running' : 'Qdrant not available - RAG features disabled',
                  },
                  neo4j: {
                    available: status.neo4j,
                    description: status.neo4j ? 'Neo4j is connected' : 'Neo4j not available - Graph RAG disabled',
                  },
                },
              }, null, 2),
            },
          ],
        };
      }

      case 'analyze_form_visually': {
        ensureFormLoaded();
        const pdfBytes = formManager.getPDFBytes();
        if (!pdfBytes) {
          throw new McpError(ErrorCode.InvalidRequest, 'No PDF data available');
        }

        const existingFields = await getPDFFormFields(pdfBytes);
        const analysis = await analyzeFormWithVision(pdfBytes, existingFields);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: true,
                title: analysis.title,
                formType: analysis.formType,
                description: analysis.description,
                pageCount: analysis.pages.length,
                fieldsFound: analysis.allFields.length,
                fields: analysis.allFields.map(f => ({
                  label: f.label,
                  description: f.description,
                  section: f.section,
                  type: f.fieldType,
                  required: f.required,
                  confidence: f.confidence,
                  page: f.position.page,
                })),
              }, null, 2),
            },
          ],
        };
      }

      case 'ingest_form': {
        ensureFormLoaded();
        const pdfBytes = formManager.getPDFBytes();
        if (!pdfBytes) {
          throw new McpError(ErrorCode.InvalidRequest, 'No PDF data available');
        }

        const useVision = (args as any)?.useVision !== false;
        const metadata = formManager.getMetadata()!;

        const result = await orchestratorIngestForm(pdfBytes, metadata.filePath, useVision);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                success: result.errors.length === 0,
                formId: result.formId,
                title: result.title,
                formType: result.formType,
                fieldCount: result.fieldCount,
                storage: {
                  visionAnalyzed: result.visionAnalyzed,
                  vectorStored: result.vectorStored,
                  graphStored: result.graphStored,
                },
                errors: result.errors.length > 0 ? result.errors : undefined,
              }, null, 2),
            },
          ],
        };
      }

      case 'suggest_answer': {
        const { fieldLabel, fieldType, formType } = args as { fieldLabel: string; fieldType: string; formType?: string };

        if (!fieldLabel || !fieldType) {
          throw new McpError(ErrorCode.InvalidParams, 'fieldLabel and fieldType are required');
        }

        const suggestions = await getAnswerSuggestions(fieldLabel, fieldType, formType);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                fieldLabel,
                fieldType,
                suggestions: suggestions.map(s => ({
                  value: s.value,
                  confidence: Math.round(s.confidence * 100) + '%',
                  source: s.source,
                  reason: s.reason,
                })),
              }, null, 2),
            },
          ],
        };
      }

      case 'search_similar_forms': {
        const { query, limit } = args as { query: string; limit?: number };

        if (!query) {
          throw new McpError(ErrorCode.InvalidParams, 'query is required');
        }

        const results = await searchSimilarForms(query, limit || 5);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                query,
                results: results.map(r => ({
                  id: r.id,
                  title: r.title,
                  formType: r.formType,
                  relevance: Math.round(r.relevance * 100) + '%',
                })),
              }, null, 2),
            },
          ],
        };
      }

      case 'query_knowledge_graph': {
        const { query } = args as { query: string };

        if (!query) {
          throw new McpError(ErrorCode.InvalidParams, 'query is required');
        }

        const results = await queryKnowledgeGraph(query);

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                query,
                results,
              }, null, 2),
            },
          ],
        };
      }

      case 'list_ingested_forms': {
        const forms = await listIngestedForms();

        return {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                totalForms: forms.length,
                forms: forms.map(f => ({
                  id: f.id,
                  title: f.title,
                  formType: f.formType,
                  filePath: f.filePath,
                })),
              }, null, 2),
            },
          ],
        };
      }

      default:
        throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    }
  } catch (error) {
    if (error instanceof McpError) {
      throw error;
    }
    if (error instanceof z.ZodError) {
      throw new McpError(
        ErrorCode.InvalidParams,
        `Invalid parameters: ${error.errors.map((e) => e.message).join(', ')}`
      );
    }
    throw new McpError(
      ErrorCode.InternalError,
      error instanceof Error ? error.message : 'Unknown error'
    );
  }
});

// ============================================================================
// Resource Handlers
// ============================================================================

/**
 * List available resources
 */
server.setRequestHandler(ListResourcesRequestSchema, async () => {
  const resources = [];

  if (formManager.hasActiveSession()) {
    const metadata = formManager.getMetadata()!;

    resources.push(
      {
        uri: 'form://current',
        name: 'Current Form',
        description: `Current form session: ${metadata.title}`,
        mimeType: 'application/json',
      },
      {
        uri: 'form://questions',
        name: 'Form Questions',
        description: 'All questions extracted from the current form',
        mimeType: 'application/json',
      },
      {
        uri: 'form://answers',
        name: 'Form Answers',
        description: 'Current answers provided for the form',
        mimeType: 'application/json',
      },
      {
        uri: 'form://raw-text',
        name: 'Raw Form Text',
        description: 'Raw text extracted from the PDF',
        mimeType: 'text/plain',
      }
    );
  }

  return { resources };
});

/**
 * Read resource content
 */
server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  const { uri } = request.params;

  if (!formManager.hasActiveSession()) {
    throw new McpError(ErrorCode.InvalidRequest, 'No form is currently loaded');
  }

  switch (uri) {
    case 'form://current': {
      const metadata = formManager.getMetadata()!;
      const progress = formManager.getProgress();

      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ metadata, progress }, null, 2),
          },
        ],
      };
    }

    case 'form://questions': {
      const questions = formManager.getQuestions();
      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(questions, null, 2),
          },
        ],
      };
    }

    case 'form://answers': {
      const answers = formManager.getAnswers();
      const answersObj = Object.fromEntries(answers);

      return {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify(answersObj, null, 2),
          },
        ],
      };
    }

    case 'form://raw-text': {
      const rawText = formManager.getRawText();
      return {
        contents: [
          {
            uri,
            mimeType: 'text/plain',
            text: rawText || '',
          },
        ],
      };
    }

    default:
      throw new McpError(ErrorCode.InvalidRequest, `Unknown resource: ${uri}`);
  }
});

// ============================================================================
// Helper Functions
// ============================================================================

/**
 * Ensure a form is loaded, throw error if not
 */
function ensureFormLoaded(): void {
  if (!formManager.hasActiveSession()) {
    throw new McpError(
      ErrorCode.InvalidRequest,
      'No form is currently loaded. Use load_form first.'
    );
  }
}

/**
 * Format a question for API response
 */
function formatQuestionResponse(question: FormQuestion) {
  return {
    id: question.id,
    text: question.text,
    type: question.type,
    required: question.required,
    options: question.options,
    helpText: question.helpText,
    section: question.section,
    order: question.order,
  };
}

/**
 * Format exported data as Markdown
 */
function formatAsMarkdown(data: ExportedFormData): string {
  let md = `# ${data.metadata.title}\n\n`;
  md += `**File:** ${data.metadata.filePath}\n`;
  md += `**Exported:** ${data.metadata.exportedAt}\n`;
  md += `**Completion:** ${data.metadata.completionPercentage}%\n\n`;
  md += `---\n\n`;
  md += `## Responses\n\n`;

  let currentSection = '';
  for (const response of data.responses) {
    if (response.section && response.section !== currentSection) {
      currentSection = response.section;
      md += `### ${currentSection}\n\n`;
    }

    const answerText = response.answer !== null
      ? (Array.isArray(response.answer) ? response.answer.join(', ') : String(response.answer))
      : '_Not answered_';

    md += `**${response.question}**\n`;
    md += `${answerText}\n\n`;
  }

  return md;
}

/**
 * Format exported data as plain text
 */
function formatAsText(data: ExportedFormData): string {
  let text = `${data.metadata.title}\n`;
  text += `${'='.repeat(data.metadata.title.length)}\n\n`;
  text += `File: ${data.metadata.filePath}\n`;
  text += `Exported: ${data.metadata.exportedAt}\n`;
  text += `Completion: ${data.metadata.completionPercentage}%\n\n`;
  text += `Responses:\n`;
  text += `${'-'.repeat(40)}\n\n`;

  let currentSection = '';
  for (const response of data.responses) {
    if (response.section && response.section !== currentSection) {
      currentSection = response.section;
      text += `\n[${currentSection}]\n\n`;
    }

    const answerText = response.answer !== null
      ? (Array.isArray(response.answer) ? response.answer.join(', ') : String(response.answer))
      : '(Not answered)';

    text += `Q: ${response.question}\n`;
    text += `A: ${answerText}\n\n`;
  }

  return text;
}

// ============================================================================
// Server Startup
// ============================================================================

/**
 * Start the MCP server with stdio transport
 */
async function startStdioServer() {
  const transport = new StdioServerTransport();

  await server.connect(transport);

  // Log to stderr to not interfere with MCP protocol on stdout
  console.error('MCP Form Server started (stdio mode)');
  console.error('Ready to receive commands...');
}

/**
 * Start the MCP server with Streamable HTTP transport
 */
async function startHttpServer() {
  // Create the transport with session management
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: () => randomUUID(),
  });

  // Connect the server to the transport
  await server.connect(transport);

  // Create HTTP server to handle requests
  const httpServer = createServer(async (req: IncomingMessage, res: ServerResponse) => {
    // Log incoming requests for debugging
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.url}`);
    console.error(`  Headers: ${JSON.stringify(req.headers)}`);

    // Set CORS headers for browser clients
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Accept, Mcp-Session-Id, Last-Event-Id');
    res.setHeader('Access-Control-Expose-Headers', 'Mcp-Session-Id');

    // Handle preflight requests
    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    // Set the base URL from request headers (for Cloudflare tunnel or proxy)
    if (!httpBaseUrl) {
      const host = req.headers.host || `localhost:${httpPort}`;
      const proto = req.headers['x-forwarded-proto'] || 'http';
      httpBaseUrl = `${proto}://${host}`;
    }

    // Route MCP endpoint to the transport (support both /mcp and root /)
    if (req.url === '/mcp' || req.url?.startsWith('/mcp?') || req.url === '/' || req.url?.startsWith('/?')) {
      await transport.handleRequest(req, res);
    } else if (req.url === '/health') {
      // Health check endpoint
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', mode: 'http' }));
    } else if (req.url?.startsWith('/downloads/')) {
      // Serve completed PDF forms
      const filename = req.url.replace('/downloads/', '');
      const filepath = getCompletedFormPath(filename);

      if (!filepath) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'File not found' }));
        return;
      }

      try {
        const fileContent = await readFile(filepath);
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${filename}"`,
          'Content-Length': fileContent.length,
        });
        res.end(fileContent);
      } catch (err) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Failed to read file' }));
      }
    } else {
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: 'Not found' }));
    }
  });

  httpServer.listen(httpPort, () => {
    console.error(`MCP Form Server started (HTTP mode)`);
    console.error(`Listening on http://localhost:${httpPort}`);
    console.error(`MCP endpoint: http://localhost:${httpPort}/mcp`);
    console.error('Ready to receive commands...');
  });

  // Handle graceful shutdown
  process.on('SIGINT', async () => {
    console.error('\nShutting down...');
    await transport.close();
    httpServer.close();
    process.exit(0);
  });

  process.on('SIGTERM', async () => {
    console.error('\nShutting down...');
    await transport.close();
    httpServer.close();
    process.exit(0);
  });
}

/**
 * Main entry point
 */
async function main() {
  if (useHttp) {
    await startHttpServer();
  } else {
    await startStdioServer();
  }
}

main().catch((error) => {
  console.error('Failed to start server:', error);
  process.exit(1);
});
