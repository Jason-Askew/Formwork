#!/bin/bash
# Test MCP API endpoints

BASE_URL="http://localhost:3000/mcp"

# Required headers for StreamableHTTP transport
HEADERS=(-H "Content-Type: application/json" -H "Accept: application/json, text/event-stream")

echo "=== Testing MCP Form Server ==="
echo ""

# Step 1: Initialize session
echo "1. Initialize MCP session..."
INIT_RESPONSE=$(curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2024-11-05","capabilities":{},"clientInfo":{"name":"test-client","version":"1.0.0"}}}')

echo "$INIT_RESPONSE" | jq -r '.result.serverInfo.name // .error.message // "No response"' 2>/dev/null || echo "$INIT_RESPONSE"

# Get session ID from response header
SESSION_ID=$(echo "$INIT_RESPONSE" | jq -r '.sessionId // empty' 2>/dev/null)
echo "Session ID: ${SESSION_ID:-'(using default)'}"
echo ""

# Step 2: Get service status
echo "2. Check service status..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"get_service_status","arguments":{}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

# Step 3: List ingested forms
echo "3. List ingested forms..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"list_ingested_forms","arguments":{}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

# Step 4: Load a form
echo "4. Loading form: BTF32033-Partial_transfer_within_Panorama_Super.pdf..."
LOAD_RESPONSE=$(curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":4,"method":"tools/call","params":{"name":"load_form","arguments":{"filePath":"/Users/J/git/Formwork/forms/BTF32033-Partial_transfer_within_Panorama_Super.pdf"}}}')

echo "$LOAD_RESPONSE" | jq '.result.content[0].text | fromjson | {success, message, metadata: {sessionId, title, totalQuestions, requiredQuestions}}' 2>/dev/null || echo "$LOAD_RESPONSE"
echo ""

# Step 5: List first 5 questions
echo "5. List questions (first 5)..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":5,"method":"tools/call","params":{"name":"list_questions","arguments":{}}}' | jq '.result.content[0].text | fromjson | {totalQuestions, questions: .questions[:5]}' 2>/dev/null
echo ""

# Step 6: Get current question
echo "6. Get current question..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":6,"method":"tools/call","params":{"name":"get_current_question","arguments":{}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

# Step 7: Answer a question
echo "7. Answer first question with test value..."
FIRST_Q=$(curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":7,"method":"tools/call","params":{"name":"list_questions","arguments":{}}}' | jq -r '.result.content[0].text | fromjson | .questions[0].id' 2>/dev/null)

if [ -n "$FIRST_Q" ] && [ "$FIRST_Q" != "null" ]; then
  echo "  Question ID: $FIRST_Q"
  curl -s -X POST "$BASE_URL" \
    "${HEADERS[@]}" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":8,\"method\":\"tools/call\",\"params\":{\"name\":\"answer_question\",\"arguments\":{\"questionId\":\"$FIRST_Q\",\"answer\":\"Test Value\"}}}" | jq '.result.content[0].text | fromjson' 2>/dev/null
else
  echo "  No questions found"
fi
echo ""

# Step 8: Get progress
echo "8. Get form progress..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"get_progress","arguments":{}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

# Step 9: Query knowledge graph (Neo4j)
echo "9. Query knowledge graph for forms..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":10,"method":"tools/call","params":{"name":"query_knowledge_graph","arguments":{"query":"list all forms"}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

# Step 10: Get suggestions for a field
echo "10. Get answer suggestions for 'First name' field..."
curl -s -X POST "$BASE_URL" \
  "${HEADERS[@]}" \
  -d '{"jsonrpc":"2.0","id":11,"method":"tools/call","params":{"name":"suggest_answer","arguments":{"fieldLabel":"First name","fieldType":"text"}}}' | jq '.result.content[0].text | fromjson' 2>/dev/null
echo ""

echo "=== Test Complete ==="
