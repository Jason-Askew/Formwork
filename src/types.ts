/**
 * Type definitions for the MCP Form Server
 */

/**
 * Represents a question extracted from a form
 */
export interface FormQuestion {
  /** Unique identifier for the question */
  id: string;
  /** The question text */
  text: string;
  /** Type of expected answer */
  type: QuestionType;
  /** Whether this question is required */
  required: boolean;
  /** Available options for multiple choice questions */
  options?: string[];
  /** Validation pattern (regex) for the answer */
  validationPattern?: string;
  /** Help text or description */
  helpText?: string;
  /** Section or group this question belongs to */
  section?: string;
  /** Order/position in the form */
  order: number;
  /** Original PDF field name (for direct mapping when filling) */
  pdfFieldName?: string;
  /** Original PDF field type */
  pdfFieldType?: string;
}

/**
 * Types of questions that can be extracted
 */
export type QuestionType =
  | 'text'           // Free-form text input
  | 'number'         // Numeric input
  | 'date'           // Date input
  | 'email'          // Email address
  | 'phone'          // Phone number
  | 'address'        // Address field
  | 'yes_no'         // Yes/No question
  | 'multiple_choice'// Multiple choice with options
  | 'checkbox'       // Multiple selections allowed
  | 'signature'      // Signature field
  | 'ssn'            // Social Security Number
  | 'currency'       // Money/currency amount
  | 'paragraph';     // Long text/paragraph

/**
 * An answer provided by the user
 */
export interface FormAnswer {
  /** ID of the question being answered */
  questionId: string;
  /** The answer value */
  value: string | string[] | boolean | number;
  /** When the answer was provided */
  timestamp: Date;
  /** Whether this answer passed validation */
  isValid: boolean;
  /** Validation error message if invalid */
  validationError?: string;
}

/**
 * Metadata about a loaded form
 */
export interface FormMetadata {
  /** Unique identifier for this form session */
  sessionId: string;
  /** Original file path of the form */
  filePath: string;
  /** Name/title of the form */
  title: string;
  /** Form description if available */
  description?: string;
  /** When the form was loaded */
  loadedAt: Date;
  /** Total number of questions */
  totalQuestions: number;
  /** Number of questions answered */
  answeredQuestions: number;
  /** Number of required questions */
  requiredQuestions: number;
  /** Detected form sections */
  sections: string[];
}

/**
 * Current state of a form filling session
 */
export interface FormSession {
  /** Form metadata */
  metadata: FormMetadata;
  /** All extracted questions */
  questions: FormQuestion[];
  /** Answers provided so far */
  answers: Map<string, FormAnswer>;
  /** Current question index in conversational flow */
  currentQuestionIndex: number;
  /** Whether the form is complete */
  isComplete: boolean;
  /** Raw text extracted from the PDF */
  rawText: string;
  /** Original PDF bytes for form filling */
  pdfBytes?: Buffer;
}

/**
 * Result of parsing a PDF form
 */
export interface PDFParseResult {
  /** Extracted text content */
  text: string;
  /** Number of pages */
  numPages: number;
  /** PDF metadata if available */
  info?: {
    title?: string;
    author?: string;
    subject?: string;
    creator?: string;
  };
}

/**
 * Progress information for form completion
 */
export interface FormProgress {
  /** Total questions */
  total: number;
  /** Questions answered */
  answered: number;
  /** Completion percentage */
  percentage: number;
  /** Required questions remaining */
  requiredRemaining: number;
  /** Next unanswered question */
  nextQuestion?: FormQuestion;
  /** List of unanswered required question IDs */
  unansweredRequired: string[];
}

/**
 * Exported form data
 */
export interface ExportedFormData {
  /** Form metadata */
  metadata: {
    title: string;
    filePath: string;
    exportedAt: string;
    completionPercentage: number;
  };
  /** Questions and their answers */
  responses: Array<{
    question: string;
    questionType: QuestionType;
    answer: string | string[] | boolean | number | null;
    section?: string;
  }>;
}
