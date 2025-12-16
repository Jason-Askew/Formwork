#!/usr/bin/env python3
"""
Test script for MCP Form Server
Demonstrates proper session management and tool calling
"""

import requests
import json
import sys

BASE_URL = sys.argv[1] if len(sys.argv) > 1 else "http://localhost:3000"
MCP_URL = f"{BASE_URL}/mcp"

print(f"Testing MCP server at: {MCP_URL}")
print("=" * 50)

session = requests.Session()

# Step 1: Initialize
print("\n1. Initializing MCP session...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "initialize",
    "params": {
        "protocolVersion": "2024-11-05",
        "capabilities": {},
        "clientInfo": {"name": "test-client", "version": "1.0.0"}
    },
    "id": 1
}, headers={"Accept": "application/json, text/event-stream"})

print(f"Status: {resp.status_code}")
session_id = resp.headers.get("Mcp-Session-Id")
print(f"Session ID: {session_id}")

if not session_id:
    print("ERROR: No session ID received")
    print(f"Response: {resp.text[:500]}")
    sys.exit(1)

# Step 2: Send initialized notification
print("\n2. Sending initialized notification...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "notifications/initialized"
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
print(f"Status: {resp.status_code}")

# Step 3: List tools
print("\n3. Listing tools...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "tools/list",
    "id": 2
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
data = resp.json()
if "result" in data and "tools" in data["result"]:
    tools = [t["name"] for t in data["result"]["tools"]]
    print(f"Available tools: {', '.join(tools)}")
else:
    print(f"Response: {json.dumps(data, indent=2)}")

# Step 4: Load form
print("\n4. Loading form...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
        "name": "load_form",
        "arguments": {
            "filePath": "/Users/J/Library/CloudStorage/OneDrive-Personal/KAI/test_docs/BTF34024-0823_Panorama_Super_transfer_form.pdf"
        }
    },
    "id": 3
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
data = resp.json()
print(f"Status: {resp.status_code}")
if "result" in data:
    content = data["result"].get("content", [])
    if content:
        try:
            parsed = json.loads(content[0].get("text", "{}"))
            print(f"Form loaded: {parsed.get('message', 'unknown')}")
            print(f"Total questions: {parsed.get('metadata', {}).get('totalQuestions', 'unknown')}")
        except:
            print(content[0].get("text", "")[:200])
else:
    print(f"Error: {json.dumps(data, indent=2)[:500]}")

# Step 5: Get progress
print("\n5. Getting progress...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
        "name": "get_progress",
        "arguments": {}
    },
    "id": 4
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
data = resp.json()
if "result" in data:
    content = data["result"].get("content", [])
    if content:
        try:
            parsed = json.loads(content[0].get("text", "{}"))
            print(f"Progress: {parsed.get('answered', 0)}/{parsed.get('total', 0)} ({parsed.get('percentage', 0)}%)")
        except:
            print(content[0].get("text", "")[:200])

# Step 6: Answer a question
print("\n6. Answering first question...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
        "name": "answer_current",
        "arguments": {
            "answer": "John Smith"
        }
    },
    "id": 5
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
data = resp.json()
if "result" in data:
    content = data["result"].get("content", [])
    if content:
        try:
            parsed = json.loads(content[0].get("text", "{}"))
            print(f"Answered: {parsed.get('answeredQuestion', 'unknown')}")
            print(f"Next question: {parsed.get('nextQuestion', {}).get('text', 'none')[:50]}...")
        except:
            print(content[0].get("text", "")[:200])

# Step 7: Export filled PDF
print("\n7. Exporting filled PDF...")
resp = session.post(MCP_URL, json={
    "jsonrpc": "2.0",
    "method": "tools/call",
    "params": {
        "name": "export_filled_pdf",
        "arguments": {}
    },
    "id": 6
}, headers={
    "Mcp-Session-Id": session_id,
    "Accept": "application/json, text/event-stream"
})
data = resp.json()
print(f"Status: {resp.status_code}")
if "result" in data:
    content = data["result"].get("content", [])
    if content:
        try:
            parsed = json.loads(content[0].get("text", "{}"))
            print(f"Success: {parsed.get('success', False)}")
            print(f"Download URL: {parsed.get('downloadUrl', 'none')}")
            print(f"Fields filled: {parsed.get('fieldsFilled', 0)}/{parsed.get('totalFields', 0)}")
        except Exception as e:
            print(f"Parse error: {e}")
            print(content[0].get("text", "")[:500])
else:
    print(f"Error: {json.dumps(data, indent=2)[:500]}")

print("\n" + "=" * 50)
print("Test complete!")
