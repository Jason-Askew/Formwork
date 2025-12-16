#!/bin/bash

# Test script for MCP Form Server
# This demonstrates proper session management and tool calling

BASE_URL="${1:-http://localhost:3000}"
MCP_URL="$BASE_URL/mcp"

echo "Testing MCP server at: $MCP_URL"
echo "========================================"

# Step 1: Initialize session
echo -e "\n1. Initializing MCP session..."
INIT_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "method": "initialize",
    "params": {
      "protocolVersion": "2024-11-05",
      "capabilities": {},
      "clientInfo": {"name": "test-client", "version": "1.0.0"}
    },
    "id": 1
  }')

# Extract session ID from response headers (we need to capture it differently)
# For simplicity, let's make a request that returns the session ID
SESSION_ID=$(curl -s -i -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{
    "jsonrpc": "2.0",
    "method": "initialize",
    "params": {
      "protocolVersion": "2024-11-05",
      "capabilities": {},
      "clientInfo": {"name": "test-client", "version": "1.0.0"}
    },
    "id": 1
  }' 2>/dev/null | grep -i "mcp-session-id" | cut -d' ' -f2 | tr -d '\r')

echo "Session ID: $SESSION_ID"

if [ -z "$SESSION_ID" ]; then
  echo "ERROR: Failed to get session ID"
  exit 1
fi

# Step 2: Send initialized notification
echo -e "\n2. Sending initialized notification..."
curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "notifications/initialized"
  }'

# Step 3: List available tools
echo -e "\n3. Listing available tools..."
TOOLS_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/list",
    "id": 2
  }')

echo "$TOOLS_RESPONSE" | python3 -c "import sys,json; d=json.load(sys.stdin); tools=[t['name'] for t in d.get('result',{}).get('tools',[])]; print('Available tools:', ', '.join(tools))" 2>/dev/null || echo "$TOOLS_RESPONSE"

# Step 4: Load a form (using a test PDF path)
echo -e "\n4. Loading form..."
LOAD_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "load_form",
      "arguments": {
        "filePath": "/Users/J/Library/CloudStorage/OneDrive-Personal/KAI/test_docs/BTF34024-0823_Panorama_Super_transfer_form.pdf"
      }
    },
    "id": 3
  }')

echo "$LOAD_RESPONSE" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d, indent=2))" 2>/dev/null || echo "$LOAD_RESPONSE"

# Step 5: Get progress
echo -e "\n5. Getting form progress..."
PROGRESS_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "get_progress",
      "arguments": {}
    },
    "id": 4
  }')

echo "$PROGRESS_RESPONSE" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d, indent=2))" 2>/dev/null || echo "$PROGRESS_RESPONSE"

# Step 6: Answer a question
echo -e "\n6. Answering first question..."
ANSWER_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "answer_current",
      "arguments": {
        "answer": "John Smith"
      }
    },
    "id": 5
  }')

echo "$ANSWER_RESPONSE" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d, indent=2))" 2>/dev/null || echo "$ANSWER_RESPONSE"

# Step 7: Export filled PDF
echo -e "\n7. Exporting filled PDF..."
EXPORT_RESPONSE=$(curl -s -X POST "$MCP_URL" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json" \
  -H "Mcp-Session-Id: $SESSION_ID" \
  -d '{
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
      "name": "export_filled_pdf",
      "arguments": {}
    },
    "id": 6
  }')

echo "$EXPORT_RESPONSE" | python3 -c "import sys,json; d=json.load(sys.stdin); print(json.dumps(d, indent=2))" 2>/dev/null || echo "$EXPORT_RESPONSE"

echo -e "\n========================================"
echo "Test complete!"
