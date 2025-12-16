/**
 * Form Session module for managing form state and answers
 */

import type {
  FormSession,
  FormMetadata,
  FormQuestion,
  FormAnswer,
  FormProgress,
  ExportedFormData,
  QuestionType,
} from './types.js';
import { parsePDF, parsePDFFromBuffer, cleanExtractedText, readPDFFile } from './pdf-parser.js';
import { extractQuestions, validateAnswer } from './question-extractor.js';
import { getPDFFormFields } from './pdf-filler.js';
import { findFormByFilePath, getFieldsByFormId, type FieldDocument } from './rag/index.js';

/**
 * Generate a unique session ID
 */
function generateSessionId(): string {
  return `session_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
}

/**
 * Convert a PDF field name to a more human-readable question text
 */
function fieldNameToQuestionText(fieldName: string): string {
  // Remove common prefixes like numbers, underscores
  let text = fieldName
    .replace(/^[\d_]+/, '') // Remove leading numbers/underscores
    .replace(/_/g, ' ')     // Replace underscores with spaces
    .replace(/([a-z])([A-Z])/g, '$1 $2') // Add space before capitals
    .trim();

  // If the field name is just a number or very short, keep original
  if (!text || text.length < 2) {
    text = `Field: ${fieldName}`;
  }

  // Capitalize first letter
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * Map PDF field type to FormQuestion type
 */
function pdfFieldTypeToQuestionType(pdfType: string): QuestionType {
  switch (pdfType.toLowerCase()) {
    case 'checkbox':
      return 'yes_no';
    case 'dropdown':
      return 'multiple_choice';
    case 'radiogroup':
      return 'multiple_choice';
    case 'text':
    default:
      return 'text';
  }
}

/**
 * Extract questions from PDF form fields
 * If storedFieldMappings is provided, use the stored Vision-analyzed labels instead of deriving from field names
 */
async function extractQuestionsFromPDFFields(
  pdfBytes: Buffer,
  storedFieldMappings?: Map<string, FieldDocument>
): Promise<FormQuestion[]> {
  const fields = await getPDFFormFields(pdfBytes);

  return fields.map((field, index) => {
    // Check if we have a stored Vision-analyzed label for this field
    const storedField = storedFieldMappings?.get(field.name);

    // Use stored label if available, then tooltip, then derive from field name
    let questionText: string;
    let section: string | undefined;

    if (storedField && storedField.label) {
      // Use the Vision-analyzed label from Qdrant
      questionText = storedField.label;
      section = storedField.section;
    } else {
      // Fall back to tooltip or derive from field name
      questionText = field.tooltip || fieldNameToQuestionText(field.name);
    }

    // If we have position info, add page context
    let helpText: string | undefined;
    if (storedField?.description) {
      helpText = storedField.description;
    } else if (field.pageNumber) {
      helpText = `Page ${field.pageNumber}`;
      if (field.rect) {
        // Add rough position hint (top/middle/bottom of page)
        const yPos = field.rect.y;
        if (yPos > 600) helpText += ', top';
        else if (yPos > 300) helpText += ', middle';
        else helpText += ', bottom';
      }
    }

    return {
      id: field.name, // Use field name as ID for direct mapping when filling
      text: questionText,
      type: pdfFieldTypeToQuestionType(field.type),
      required: storedField?.required ?? field.isRequired ?? false,
      options: field.options,
      helpText,
      section,
      order: index,
      pdfFieldName: field.name, // Store original field name
      pdfFieldType: field.type,
    };
  });
}

/**
 * Form Session Manager - handles all form-related operations
 */
export class FormSessionManager {
  private currentSession: FormSession | null = null;

  /**
   * Load a PDF form and create a new session
   * @param filePath - Path to the PDF file
   * @returns The created form session metadata
   */
  async loadForm(filePath: string): Promise<FormMetadata> {
    // Read the PDF bytes first (for later form filling)
    const pdfBytes = await readPDFFile(filePath);

    // Parse the PDF for text (used for title extraction and fallback)
    const parseResult = await parsePDF(filePath);
    const cleanedText = cleanExtractedText(parseResult.text);

    // Check if this form has been previously ingested with Vision analysis
    let storedFieldMappings: Map<string, FieldDocument> | undefined;
    let storedTitle: string | undefined;

    try {
      const storedForm = await findFormByFilePath(filePath);
      if (storedForm) {
        storedTitle = storedForm.title;
        const storedFields = await getFieldsByFormId(storedForm.id);
        if (storedFields.length > 0) {
          // Create a map of pdfFieldName -> FieldDocument for quick lookup
          storedFieldMappings = new Map();
          for (const field of storedFields) {
            storedFieldMappings.set(field.pdfFieldName, field);
          }
        }
      }
    } catch {
      // Qdrant not available or error - continue without stored mappings
    }

    // Try to extract questions from PDF form fields first (preferred)
    // Pass stored field mappings if available for Vision-analyzed labels
    let questions = await extractQuestionsFromPDFFields(pdfBytes, storedFieldMappings);

    // If no PDF form fields found, fall back to text extraction
    if (questions.length === 0) {
      questions = extractQuestions(cleanedText);
    }

    // Determine form title (prefer stored Vision-analyzed title)
    const title = storedTitle ||
                  parseResult.info?.title ||
                  this.extractTitleFromText(cleanedText) ||
                  filePath.split('/').pop()?.replace('.pdf', '') ||
                  'Untitled Form';

    // Extract unique sections
    const sections = [...new Set(
      questions
        .map(q => q.section)
        .filter((s): s is string => !!s)
    )];

    // Create metadata
    const metadata: FormMetadata = {
      sessionId: generateSessionId(),
      filePath,
      title,
      description: parseResult.info?.subject,
      loadedAt: new Date(),
      totalQuestions: questions.length,
      answeredQuestions: 0,
      requiredQuestions: questions.filter(q => q.required).length,
      sections,
    };

    // Create the session
    this.currentSession = {
      metadata,
      questions,
      answers: new Map(),
      currentQuestionIndex: 0,
      isComplete: false,
      rawText: cleanedText,
      pdfBytes,
    };

    return metadata;
  }

  /**
   * Load a PDF form from base64-encoded content
   * @param content - Base64-encoded PDF content
   * @param fileName - Optional filename for display purposes
   * @returns The created form session metadata
   */
  async loadFormFromContent(content: string, fileName?: string): Promise<FormMetadata> {
    // Decode base64 content to Buffer (store for later form filling)
    const pdfBytes = Buffer.from(content, 'base64');

    // Parse the PDF from buffer for text (used for title extraction and fallback)
    const parseResult = await parsePDFFromBuffer(pdfBytes);
    const cleanedText = cleanExtractedText(parseResult.text);

    // Try to extract questions from PDF form fields first (preferred)
    let questions = await extractQuestionsFromPDFFields(pdfBytes);

    // If no PDF form fields found, fall back to text extraction
    if (questions.length === 0) {
      questions = extractQuestions(cleanedText);
    }

    // Determine form title
    const displayName = fileName || 'Uploaded Form';
    const title = parseResult.info?.title ||
                  this.extractTitleFromText(cleanedText) ||
                  displayName.replace('.pdf', '') ||
                  'Untitled Form';

    // Extract unique sections
    const sections = [...new Set(
      questions
        .map(q => q.section)
        .filter((s): s is string => !!s)
    )];

    // Create metadata
    const metadata: FormMetadata = {
      sessionId: generateSessionId(),
      filePath: `[uploaded] ${displayName}`,
      title,
      description: parseResult.info?.subject,
      loadedAt: new Date(),
      totalQuestions: questions.length,
      answeredQuestions: 0,
      requiredQuestions: questions.filter(q => q.required).length,
      sections,
    };

    // Create the session
    this.currentSession = {
      metadata,
      questions,
      answers: new Map(),
      currentQuestionIndex: 0,
      isComplete: false,
      rawText: cleanedText,
      pdfBytes,
    };

    return metadata;
  }

  /**
   * Try to extract a title from the form text
   */
  private extractTitleFromText(text: string): string | undefined {
    const lines = text.split('\n').slice(0, 10);

    for (const line of lines) {
      const trimmed = line.trim();
      // Look for title-like lines (short, capitalized, no punctuation at end)
      if (trimmed.length > 3 &&
          trimmed.length < 100 &&
          /^[A-Z]/.test(trimmed) &&
          !/[:\?]$/.test(trimmed)) {
        return trimmed;
      }
    }

    return undefined;
  }

  /**
   * Get the current session
   */
  getSession(): FormSession | null {
    return this.currentSession;
  }

  /**
   * Check if a session is active
   */
  hasActiveSession(): boolean {
    return this.currentSession !== null;
  }

  /**
   * Get all questions from the current form
   */
  getQuestions(): FormQuestion[] {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }
    return this.currentSession.questions;
  }

  /**
   * Get a specific question by ID
   */
  getQuestion(questionId: string): FormQuestion | undefined {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }
    return this.currentSession.questions.find(q => q.id === questionId);
  }

  /**
   * Get the current question in the conversational flow
   */
  getCurrentQuestion(): FormQuestion | undefined {
    if (!this.currentSession) {
      return undefined;
    }
    return this.currentSession.questions[this.currentSession.currentQuestionIndex];
  }

  /**
   * Get the next unanswered question
   */
  getNextUnansweredQuestion(): FormQuestion | undefined {
    if (!this.currentSession) {
      return undefined;
    }

    return this.currentSession.questions.find(
      q => !this.currentSession!.answers.has(q.id)
    );
  }

  /**
   * Answer a question
   * @param questionId - ID of the question to answer
   * @param value - The answer value
   * @returns The validated answer
   */
  answerQuestion(
    questionId: string,
    value: string | string[] | boolean | number
  ): FormAnswer {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }

    const question = this.getQuestion(questionId);
    if (!question) {
      throw new Error(`Question not found: ${questionId}`);
    }

    // Validate the answer
    const validation = validateAnswer(value, question);

    const answer: FormAnswer = {
      questionId,
      value,
      timestamp: new Date(),
      isValid: validation.isValid,
      validationError: validation.error,
    };

    // Store the answer
    this.currentSession.answers.set(questionId, answer);

    // Update metadata
    this.currentSession.metadata.answeredQuestions =
      this.currentSession.answers.size;

    // Move to next question if in conversational flow
    const questionIndex = this.currentSession.questions.findIndex(
      q => q.id === questionId
    );
    if (questionIndex >= this.currentSession.currentQuestionIndex) {
      this.currentSession.currentQuestionIndex = questionIndex + 1;
    }

    // Check if form is complete
    this.updateCompletionStatus();

    return answer;
  }

  /**
   * Answer the current question and move to next
   */
  answerCurrentQuestion(
    value: string | string[] | boolean | number
  ): { answer: FormAnswer; nextQuestion?: FormQuestion } {
    const currentQuestion = this.getCurrentQuestion();
    if (!currentQuestion) {
      throw new Error('No current question available');
    }

    const answer = this.answerQuestion(currentQuestion.id, value);
    const nextQuestion = this.getNextUnansweredQuestion();

    return { answer, nextQuestion };
  }

  /**
   * Update the completion status of the form
   */
  private updateCompletionStatus(): void {
    if (!this.currentSession) return;

    const requiredQuestions = this.currentSession.questions.filter(q => q.required);
    const allRequiredAnswered = requiredQuestions.every(
      q => this.currentSession!.answers.has(q.id)
    );

    const allAnswersValid = [...this.currentSession.answers.values()].every(
      a => a.isValid
    );

    this.currentSession.isComplete = allRequiredAnswered && allAnswersValid;
  }

  /**
   * Get form completion progress
   */
  getProgress(): FormProgress {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }

    const total = this.currentSession.questions.length;
    const answered = this.currentSession.answers.size;
    const percentage = total > 0 ? Math.round((answered / total) * 100) : 0;

    const requiredQuestions = this.currentSession.questions.filter(q => q.required);
    const unansweredRequired = requiredQuestions
      .filter(q => !this.currentSession!.answers.has(q.id))
      .map(q => q.id);

    return {
      total,
      answered,
      percentage,
      requiredRemaining: unansweredRequired.length,
      nextQuestion: this.getNextUnansweredQuestion(),
      unansweredRequired,
    };
  }

  /**
   * Get all answers
   */
  getAnswers(): Map<string, FormAnswer> {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }
    return this.currentSession.answers;
  }

  /**
   * Get a specific answer
   */
  getAnswer(questionId: string): FormAnswer | undefined {
    if (!this.currentSession) {
      return undefined;
    }
    return this.currentSession.answers.get(questionId);
  }

  /**
   * Clear a specific answer
   */
  clearAnswer(questionId: string): boolean {
    if (!this.currentSession) {
      return false;
    }

    const deleted = this.currentSession.answers.delete(questionId);
    if (deleted) {
      this.currentSession.metadata.answeredQuestions =
        this.currentSession.answers.size;
      this.updateCompletionStatus();
    }

    return deleted;
  }

  /**
   * Export the completed form data
   */
  exportFormData(): ExportedFormData {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }

    const progress = this.getProgress();

    const responses = this.currentSession.questions.map(question => {
      const answer = this.currentSession!.answers.get(question.id);
      return {
        question: question.text,
        questionType: question.type,
        answer: answer?.value ?? null,
        section: question.section,
      };
    });

    return {
      metadata: {
        title: this.currentSession.metadata.title,
        filePath: this.currentSession.metadata.filePath,
        exportedAt: new Date().toISOString(),
        completionPercentage: progress.percentage,
      },
      responses,
    };
  }

  /**
   * Reset the current form (clear all answers)
   */
  resetForm(): void {
    if (!this.currentSession) {
      throw new Error('No form is currently loaded');
    }

    this.currentSession.answers.clear();
    this.currentSession.currentQuestionIndex = 0;
    this.currentSession.isComplete = false;
    this.currentSession.metadata.answeredQuestions = 0;
  }

  /**
   * Close the current session
   */
  closeSession(): void {
    this.currentSession = null;
  }

  /**
   * Get form metadata
   */
  getMetadata(): FormMetadata | null {
    return this.currentSession?.metadata ?? null;
  }

  /**
   * Get the raw extracted text from the form
   */
  getRawText(): string | null {
    return this.currentSession?.rawText ?? null;
  }

  /**
   * Get the original PDF bytes for form filling
   */
  getPDFBytes(): Buffer | null {
    return this.currentSession?.pdfBytes ?? null;
  }

  /**
   * Format a question for display in conversation
   */
  formatQuestionForDisplay(question: FormQuestion): string {
    let display = question.text;

    if (question.required) {
      display += ' *';
    }

    if (question.type === 'multiple_choice' && question.options) {
      display += '\nOptions: ' + question.options.join(', ');
    }

    if (question.type === 'yes_no') {
      display += ' (Yes/No)';
    }

    if (question.helpText) {
      display += `\n(${question.helpText})`;
    }

    return display;
  }

  /**
   * Get a summary of the current form session
   */
  getSessionSummary(): string {
    if (!this.currentSession) {
      return 'No form is currently loaded.';
    }

    const { metadata } = this.currentSession;
    const progress = this.getProgress();

    let summary = `📋 Form: ${metadata.title}\n`;
    summary += `📁 File: ${metadata.filePath}\n`;
    summary += `📊 Progress: ${progress.answered}/${progress.total} questions (${progress.percentage}%)\n`;

    if (metadata.sections.length > 0) {
      summary += `📑 Sections: ${metadata.sections.join(', ')}\n`;
    }

    if (progress.requiredRemaining > 0) {
      summary += `⚠️ Required questions remaining: ${progress.requiredRemaining}\n`;
    }

    if (this.currentSession.isComplete) {
      summary += `✅ Form is complete!\n`;
    }

    return summary;
  }
}

// Export a singleton instance for simple usage
export const formSession = new FormSessionManager();
