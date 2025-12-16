#!/bin/bash
# Test script to ingest a PDF form

PDF_PATH="${1:-}"

if [ -z "$PDF_PATH" ]; then
  echo "Usage: ./test-ingest.sh /path/to/form.pdf"
  exit 1
fi

if [ ! -f "$PDF_PATH" ]; then
  echo "Error: File not found: $PDF_PATH"
  exit 1
fi

echo "Initializing MCP session..."
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"capabilities":{}}}' | jq .

echo ""
echo "Ingesting form: $PDF_PATH"
curl -s -X POST http://localhost:3000/mcp \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d "{\"jsonrpc\":\"2.0\",\"id\":2,\"method\":\"tools/call\",\"params\":{\"name\":\"ingest_form\",\"arguments\":{\"file_path\":\"$PDF_PATH\",\"use_vision\":true}}}" | jq .
