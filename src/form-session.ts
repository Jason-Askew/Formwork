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
} from './types.js';
import { parsePDF, parsePDFFromBuffer, cleanExtractedText } from './pdf-parser.js';
import { extractQuestions, validateAnswer } from './question-extractor.js';

/**
 * Generate a unique session ID
 */
function generateSessionId(): string {
  return `session_${Date.now()}_${Math.random().toString(36).substring(2, 11)}`;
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
    // Parse the PDF
    const parseResult = await parsePDF(filePath);
    const cleanedText = cleanExtractedText(parseResult.text);

    // Extract questions
    const questions = extractQuestions(cleanedText);

    // Determine form title
    const title = parseResult.info?.title ||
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
    // Decode base64 content to Buffer
    const dataBuffer = Buffer.from(content, 'base64');

    // Parse the PDF from buffer
    const parseResult = await parsePDFFromBuffer(dataBuffer);
    const cleanedText = cleanExtractedText(parseResult.text);

    // Extract questions
    const questions = extractQuestions(cleanedText);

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
