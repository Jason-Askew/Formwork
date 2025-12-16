/**
 * Test MCP Form Server workflow
 *
 * Uses proper session management for StreamableHTTP transport
 */

const BASE_URL = 'http://localhost:3000/mcp';
let sessionId = null;
let messageId = 0;

async function mcpRequest(method, params = {}) {
  messageId++;
  const headers = {
    'Content-Type': 'application/json',
    'Accept': 'application/json, text/event-stream',
  };

  if (sessionId) {
    headers['Mcp-Session-Id'] = sessionId;
  }

  const body = {
    jsonrpc: '2.0',
    id: messageId,
    method,
    params,
  };

  const response = await fetch(BASE_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });

  // Capture session ID from response header
  const newSessionId = response.headers.get('Mcp-Session-Id');
  if (newSessionId) {
    sessionId = newSessionId;
  }

  const text = await response.text();

  // Handle SSE format - extract JSON from "data:" lines
  if (text.includes('data:')) {
    const lines = text.split('\n').filter(l => l.startsWith('data:'));
    for (const line of lines) {
      const jsonStr = line.replace('data:', '').trim();
      if (jsonStr) {
        try {
          return JSON.parse(jsonStr);
        } catch {
          // Continue to next line
        }
      }
    }
  }

  try {
    return JSON.parse(text);
  } catch {
    return { raw: text };
  }
}

async function callTool(name, args = {}) {
  const result = await mcpRequest('tools/call', { name, arguments: args });
  // Debug: log raw result if parsing fails
  if (result.result?.content?.[0]?.text) {
    try {
      return JSON.parse(result.result.content[0].text);
    } catch {
      return result.result.content[0].text;
    }
  }
  if (result.error) {
    console.log(`   [ERROR] ${name}: ${result.error.message}`);
    return { error: result.error.message };
  }
  // If we got raw text, show part of it
  if (result.raw) {
    console.log(`   [RAW] ${result.raw.substring(0, 200)}`);
  }
  return result;
}

async function main() {
  console.log('=== MCP Form Server End-to-End Test ===\n');

  // Step 1: Initialize session
  console.log('1. Initialize MCP session...');
  const initResult = await mcpRequest('initialize', {
    protocolVersion: '2024-11-05',
    capabilities: {},
    clientInfo: { name: 'test-client', version: '1.0.0' },
  });
  console.log('   Server:', initResult.result?.serverInfo?.name || initResult.error?.message);
  console.log('   Session ID:', sessionId || '(none)');
  console.log();

  // Step 2: Check service status
  console.log('2. Check service status...');
  const status = await callTool('get_service_status');
  console.log('   OpenAI:', status.services?.openai?.configured ? '✓ configured' : '✗ not configured');
  console.log('   ChromaDB:', status.services?.chromadb?.available ? '✓ available' : '✗ not available');
  console.log('   Neo4j:', status.services?.neo4j?.available ? '✓ available' : '✗ not available');
  console.log();

  // Step 3: List ingested forms from Neo4j
  console.log('3. List ingested forms from knowledge base...');
  const forms = await callTool('list_ingested_forms');
  console.log('   Total forms:', forms.totalForms || 0);
  if (forms.forms) {
    forms.forms.slice(0, 3).forEach(f => {
      console.log(`   - ${f.title} (${f.formType})`);
    });
  }
  console.log();

  // Step 4: Load a form
  console.log('4. Load form: BTF32033-Partial_transfer_within_Panorama_Super.pdf...');
  const loadResult = await callTool('load_form', {
    filePath: '/Users/J/git/Formwork/forms/BTF32033-Partial_transfer_within_Panorama_Super.pdf',
  });
  console.log('   Success:', loadResult.success);
  console.log('   Title:', loadResult.metadata?.title);
  console.log('   Total questions:', loadResult.metadata?.totalQuestions);
  console.log('   Required questions:', loadResult.metadata?.requiredQuestions);
  console.log();

  // Step 5: List first few questions
  console.log('5. List first 5 questions...');
  const questions = await callTool('list_questions');
  console.log('   Total questions:', questions.totalQuestions);
  questions.questions?.slice(0, 5).forEach((q, i) => {
    console.log(`   ${i + 1}. [${q.id}] ${q.text} (${q.type}${q.required ? ', required' : ''})`);
  });
  console.log();

  // Step 6: Get current question
  console.log('6. Get current question...');
  const current = await callTool('get_current_question');
  console.log('   Question:', current.question?.text || current.message);
  console.log('   ID:', current.question?.id);
  console.log();

  // Step 7: Answer a question
  if (current.question?.id) {
    console.log('7. Answer first question...');
    const answerResult = await callTool('answer_question', {
      questionId: current.question.id,
      answer: 'Test Value',
    });
    console.log('   Success:', answerResult.success);
    console.log('   Valid:', answerResult.isValid);
    console.log();
  }

  // Step 8: Get progress
  console.log('8. Get form progress...');
  const progress = await callTool('get_progress');
  console.log('   Answered:', progress.answeredQuestions);
  console.log('   Total:', progress.totalQuestions);
  console.log('   Percentage:', progress.percentComplete + '%');
  console.log();

  // Step 9: Query knowledge graph
  console.log('9. Query Neo4j knowledge graph...');
  const graphResult = await callTool('query_knowledge_graph', {
    query: 'list all forms',
  });
  console.log('   Query result:', JSON.stringify(graphResult.results || graphResult, null, 2).substring(0, 200));
  console.log();

  // Step 10: Get answer suggestions
  console.log('10. Get answer suggestions for "First name"...');
  const suggestions = await callTool('suggest_answer', {
    fieldLabel: 'First name',
    fieldType: 'text',
  });
  console.log('   Suggestions:', suggestions.suggestions?.length || 0);
  suggestions.suggestions?.slice(0, 3).forEach(s => {
    console.log(`   - ${s.value} (${s.confidence} - ${s.source})`);
  });
  console.log();

  // Step 11: Export filled PDF
  console.log('11. Export filled PDF...');
  const pdfResult = await callTool('export_filled_pdf');
  console.log('   Success:', pdfResult.success);
  console.log('   Filename:', pdfResult.filename);
  console.log('   Download URL:', pdfResult.downloadUrl);
  console.log('   Fields filled:', pdfResult.fieldsFilled);
  console.log();

  console.log('=== Test Complete ===');
}

main().catch(console.error);
