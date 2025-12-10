# MCP Form Server

An MCP (Model Context Protocol) server that ingests PDF forms and provides a conversational flow for filling out form questions.

## Features

- **PDF Form Ingestion**: Load PDF forms and automatically extract questions
- **Question Detection**: Intelligent extraction of various question types (text, date, email, phone, yes/no, multiple choice, etc.)
- **Conversational Flow**: Guide users through form questions one at a time
- **Answer Validation**: Validate answers based on question type (email format, phone numbers, dates, etc.)
- **Progress Tracking**: Track form completion progress and identify unanswered required questions
- **Export Options**: Export completed form data in JSON, Markdown, or plain text formats
- **Section Support**: Automatically detect and organize questions by form sections

## Installation

```bash
# Clone the repository
git clone <repository-url>
cd Formwork

# Install dependencies
npm install

# Build the project
npm run build
```

## Usage

### Running the Server

```bash
# Start the MCP server
npm start

# Or run directly
node dist/index.js
```

### Configuring with Claude Desktop

Add the server to your Claude Desktop configuration (`claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "form-server": {
      "command": "node",
      "args": ["/path/to/Formwork/dist/index.js"]
    }
  }
}
```

## Available Tools

### Form Loading

| Tool | Description |
|------|-------------|
| `load_form` | Load a PDF form from a file path |
| `close_form` | Close the current form session |

### Question Navigation

| Tool | Description |
|------|-------------|
| `list_questions` | List all questions in the form |
| `get_question` | Get details about a specific question |
| `get_current_question` | Get the current question in the flow |
| `get_next_unanswered` | Get the next unanswered question |
| `skip_to_question` | Skip to a specific question |

### Answering Questions

| Tool | Description |
|------|-------------|
| `answer_question` | Answer a specific question by ID |
| `answer_current` | Answer current question and move to next |
| `clear_answer` | Clear an answer to re-answer it |

### Progress & Export

| Tool | Description |
|------|-------------|
| `get_progress` | Get form completion progress |
| `get_summary` | Get a summary of the current session |
| `export_form` | Export form data (JSON/Markdown/text) |
| `reset_form` | Clear all answers and start over |

## Resources

The server exposes the following resources:

| URI | Description |
|-----|-------------|
| `form://current` | Current form metadata and progress |
| `form://questions` | All extracted questions |
| `form://answers` | Current answers |
| `form://raw-text` | Raw text extracted from the PDF |

## Supported Question Types

The server automatically detects and handles these question types:

- **text**: Free-form text input
- **number**: Numeric values
- **date**: Date fields (MM/DD/YYYY, etc.)
- **email**: Email addresses
- **phone**: Phone numbers
- **address**: Address fields
- **yes_no**: Yes/No questions
- **multiple_choice**: Multiple choice with options
- **checkbox**: Multiple selections
- **signature**: Signature fields
- **ssn**: Social Security Numbers
- **currency**: Money/currency amounts
- **paragraph**: Long text responses

## Example Conversation Flow

```
User: Load the form at /path/to/application.pdf
Claude: I'll load that form for you.
[Uses load_form tool]
Form loaded: "Job Application Form"
Found 15 questions in 3 sections.

Let's start filling out the form. First question:
**Full Name:** (required)

User: John Smith

Claude: [Uses answer_current tool]
Got it! Next question:
**Email Address:** (required)

User: john.smith@email.com

Claude: [Uses answer_current tool]
Email recorded. Next:
**Phone Number:**

... [continues through all questions]

User: How much have we completed?

Claude: [Uses get_progress tool]
You've completed 10 of 15 questions (67%).
5 questions remaining, including 2 required fields.

User: Export what we have so far

Claude: [Uses export_form tool with format: "markdown"]
Here's your form data exported as Markdown...
```

## Architecture

```
┌─────────────────────────────────────────────────────────────┐
│                    MCP Form Server                          │
├─────────────────────────────────────────────────────────────┤
│  Tools                           Resources                  │
│  ├── load_form                   ├── form://current         │
│  ├── list_questions              ├── form://questions       │
│  ├── answer_question             ├── form://answers         │
│  ├── get_progress                └── form://raw-text        │
│  ├── export_form                                            │
│  └── reset_form                                             │
├─────────────────────────────────────────────────────────────┤
│  Core Modules                                               │
│  ├── pdf-parser.ts      - Extract text from PDFs            │
│  ├── question-extractor.ts - Identify questions             │
│  ├── form-session.ts    - Manage form state                 │
│  └── index.ts           - MCP server implementation         │
└─────────────────────────────────────────────────────────────┘
```

## Development

```bash
# Run in development mode (watch for changes)
npm run dev

# Type checking
npm run typecheck

# Run tests
npm test
```

## Project Structure

```
Formwork/
├── src/
│   ├── index.ts           # MCP server entry point
│   ├── types.ts           # TypeScript type definitions
│   ├── pdf-parser.ts      # PDF text extraction
│   ├── question-extractor.ts  # Question detection logic
│   └── form-session.ts    # Session state management
├── dist/                  # Built output (generated)
├── package.json
├── tsconfig.json
└── README.md
```

## Limitations (MVP)

- Only supports PDF format (other formats planned for future)
- Question extraction is heuristic-based and may miss some questions
- Does not handle fillable PDF form fields directly (extracts from text)
- Single form session at a time

## Future Enhancements

- Support for additional formats (DOCX, images with OCR)
- Fillable PDF form field detection
- Multiple concurrent form sessions
- Form template saving and reuse
- Answer persistence to file
- Form field auto-fill from previous responses

## License

MIT
