/**
 * Question Extractor module for identifying questions from form text
 */

import type { FormQuestion, QuestionType } from './types.js';
import { v4 as uuidv4 } from 'uuid';

// Since we can't use uuid, we'll create a simple ID generator
function generateId(): string {
  return `q_${Date.now()}_${Math.random().toString(36).substring(2, 9)}`;
}

/**
 * Patterns for detecting different question types
 */
const QUESTION_PATTERNS = {
  // Direct questions ending with ?
  directQuestion: /^(.+\?)\s*$/m,

  // Label patterns (Name:, Address:, etc.)
  labelPattern: /^([A-Z][A-Za-z\s]{1,50}):\s*(?:_+|\.{3,}|\s*)$/m,

  // Fill in the blank patterns
  fillBlank: /^(.+?)(?:_{3,}|\.{5,}|\[\s*\])\s*$/m,

  // Checkbox patterns
  checkbox: /^[\[\(\s]*[\s☐□◯○][\]\)\s]*\s*(.+)$/m,

  // Yes/No patterns
  yesNo: /^(.+?)\s*(?:\[\s*\]\s*Yes\s*\[\s*\]\s*No|\(\s*\)\s*Yes\s*\(\s*\)\s*No|Yes\s*\/\s*No)/im,

  // Multiple choice with letters/numbers
  multipleChoice: /^([A-D][\.\)]\s*.+)$/m,

  // Date field patterns
  dateField: /(?:date|dob|birth\s*date|mm\/dd\/yyyy|dd\/mm\/yyyy)/i,

  // Signature field patterns
  signatureField: /(?:signature|sign\s*here|authorized\s*signature)/i,

  // Phone field patterns
  phoneField: /(?:phone|telephone|mobile|cell|fax)\s*(?:number|#|no\.?)?/i,

  // Email field patterns
  emailField: /(?:e-?mail|email\s*address)/i,

  // SSN field patterns
  ssnField: /(?:ssn|social\s*security|social\s*security\s*number)/i,

  // Address field patterns
  addressField: /(?:address|street|city|state|zip|postal)/i,

  // Currency/amount patterns
  currencyField: /(?:amount|\$|price|cost|fee|payment|salary|income)/i,
};

/**
 * Section header patterns
 */
const SECTION_PATTERNS = [
  /^(?:SECTION|PART|CHAPTER)\s*[A-Z0-9]+[:\.\s]/i,
  /^[IVX]+\.\s+[A-Z]/,
  /^[A-Z][A-Z\s]{5,}$/,
  /^#{1,3}\s+.+/,
];

/**
 * Determine the type of question based on its text and context
 */
function detectQuestionType(text: string, context?: string): QuestionType {
  const lowerText = text.toLowerCase();
  const lowerContext = context?.toLowerCase() || '';
  const combined = `${lowerText} ${lowerContext}`;

  // Check for specific field types first
  if (QUESTION_PATTERNS.signatureField.test(combined)) {
    return 'signature';
  }
  if (QUESTION_PATTERNS.ssnField.test(combined)) {
    return 'ssn';
  }
  if (QUESTION_PATTERNS.emailField.test(combined)) {
    return 'email';
  }
  if (QUESTION_PATTERNS.phoneField.test(combined)) {
    return 'phone';
  }
  if (QUESTION_PATTERNS.dateField.test(combined)) {
    return 'date';
  }
  if (QUESTION_PATTERNS.addressField.test(combined)) {
    return 'address';
  }
  if (QUESTION_PATTERNS.currencyField.test(combined)) {
    return 'currency';
  }

  // Check for yes/no questions
  if (QUESTION_PATTERNS.yesNo.test(text) ||
      /\b(?:yes|no)\b.*\b(?:yes|no)\b/i.test(text)) {
    return 'yes_no';
  }

  // Check for checkbox (multiple selection) patterns
  if (QUESTION_PATTERNS.checkbox.test(text) ||
      /(?:check\s*all|select\s*all)/i.test(text)) {
    return 'checkbox';
  }

  // Check for number fields
  if (/(?:number|#|amount|quantity|how\s*many|age)/i.test(lowerText) &&
      !QUESTION_PATTERNS.phoneField.test(combined)) {
    return 'number';
  }

  // Default to text
  return 'text';
}

/**
 * Check if a line is a section header
 */
function isSectionHeader(line: string): boolean {
  return SECTION_PATTERNS.some((pattern) => pattern.test(line.trim()));
}

/**
 * Extract the section name from a header line
 */
function extractSectionName(line: string): string {
  return line.replace(/^(?:SECTION|PART|CHAPTER)\s*[A-Z0-9]+[:\.\s]*/i, '')
             .replace(/^[IVX]+\.\s+/, '')
             .replace(/^#{1,3}\s+/, '')
             .trim();
}

/**
 * Extract questions from form text
 * @param text - The text content from the form
 * @returns Array of extracted questions
 */
export function extractQuestions(text: string): FormQuestion[] {
  const questions: FormQuestion[] = [];
  const lines = text.split('\n');
  let currentSection: string | undefined;
  let order = 0;

  // Track seen questions to avoid duplicates
  const seenQuestions = new Set<string>();

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();

    if (!line) continue;

    // Check for section headers
    if (isSectionHeader(line)) {
      currentSection = extractSectionName(line) || line;
      continue;
    }

    // Get context from surrounding lines
    const context = [
      lines[i - 1] || '',
      lines[i + 1] || '',
    ].join(' ');

    // Try to extract a question from this line
    const question = extractQuestionFromLine(line, context, currentSection, order);

    if (question) {
      // Create a normalized key for duplicate detection
      const normalizedKey = question.text.toLowerCase().replace(/\s+/g, ' ').trim();

      if (!seenQuestions.has(normalizedKey)) {
        seenQuestions.add(normalizedKey);
        questions.push(question);
        order++;
      }
    }
  }

  // Post-process: detect multiple choice groups
  return groupMultipleChoiceQuestions(questions);
}

/**
 * Try to extract a question from a single line
 */
function extractQuestionFromLine(
  line: string,
  context: string,
  section: string | undefined,
  order: number
): FormQuestion | null {
  // Skip very short lines or obvious non-questions
  if (line.length < 3) return null;
  if (/^page\s*\d+/i.test(line)) return null;
  if (/^[\d\.\-\s]+$/.test(line)) return null;

  let questionText: string | null = null;
  let questionType: QuestionType = 'text';
  let required = false;
  let options: string[] | undefined;

  // Check for direct questions
  const directMatch = line.match(QUESTION_PATTERNS.directQuestion);
  if (directMatch) {
    questionText = directMatch[1].trim();
  }

  // Check for label patterns (Name: _____)
  if (!questionText) {
    const labelMatch = line.match(QUESTION_PATTERNS.labelPattern);
    if (labelMatch) {
      questionText = labelMatch[1].trim();
    }
  }

  // Check for fill-in-the-blank
  if (!questionText) {
    const fillMatch = line.match(QUESTION_PATTERNS.fillBlank);
    if (fillMatch) {
      questionText = fillMatch[1].trim();
    }
  }

  // Check for yes/no questions
  if (!questionText) {
    const yesNoMatch = line.match(QUESTION_PATTERNS.yesNo);
    if (yesNoMatch) {
      questionText = yesNoMatch[1].trim();
      questionType = 'yes_no';
      options = ['Yes', 'No'];
    }
  }

  // Check for checkbox items
  if (!questionText) {
    const checkboxMatch = line.match(QUESTION_PATTERNS.checkbox);
    if (checkboxMatch) {
      questionText = checkboxMatch[1].trim();
      questionType = 'checkbox';
    }
  }

  if (!questionText) return null;

  // Clean up the question text
  questionText = questionText
    .replace(/[:\s]*$/, '')
    .replace(/^\d+[\.\)]\s*/, '')
    .trim();

  // Skip if too short after cleaning
  if (questionText.length < 2) return null;

  // Detect required fields
  if (/\*|required/i.test(line)) {
    required = true;
  }

  // Detect question type if not already set
  if (questionType === 'text') {
    questionType = detectQuestionType(questionText, context);
  }

  return {
    id: generateId(),
    text: questionText,
    type: questionType,
    required,
    options,
    section,
    order,
  };
}

/**
 * Group consecutive multiple choice options into single questions
 */
function groupMultipleChoiceQuestions(questions: FormQuestion[]): FormQuestion[] {
  const result: FormQuestion[] = [];
  let i = 0;

  while (i < questions.length) {
    const current = questions[i];

    // Check if this looks like the start of multiple choice options
    if (/^[A-Da-d][\.\)]\s/.test(questions[i]?.text || '')) {
      // Look for a preceding question that might be the prompt
      const options: string[] = [];
      let j = i;

      // Collect consecutive options
      while (j < questions.length && /^[A-Da-d][\.\)]\s/.test(questions[j]?.text || '')) {
        options.push(questions[j].text);
        j++;
      }

      if (options.length >= 2 && result.length > 0) {
        // Add options to the previous question
        const prevQuestion = result[result.length - 1];
        prevQuestion.type = 'multiple_choice';
        prevQuestion.options = options;
        i = j;
        continue;
      }
    }

    result.push(current);
    i++;
  }

  return result;
}

/**
 * Get a validation pattern for a question type
 */
export function getValidationPattern(type: QuestionType): string | undefined {
  switch (type) {
    case 'email':
      return '^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$';
    case 'phone':
      return '^[\\d\\-\\+\\(\\)\\s]{7,20}$';
    case 'date':
      return '^\\d{1,2}[\\/\\-]\\d{1,2}[\\/\\-]\\d{2,4}$';
    case 'ssn':
      return '^\\d{3}-?\\d{2}-?\\d{4}$';
    case 'number':
    case 'currency':
      return '^[\\d,\\.\\$\\-]+$';
    default:
      return undefined;
  }
}

/**
 * Validate an answer against its question type
 */
export function validateAnswer(
  answer: string | string[] | boolean | number,
  question: FormQuestion
): { isValid: boolean; error?: string } {
  // Empty check for required fields
  if (question.required) {
    if (answer === '' || answer === null || answer === undefined) {
      return { isValid: false, error: 'This field is required' };
    }
    if (Array.isArray(answer) && answer.length === 0) {
      return { isValid: false, error: 'Please select at least one option' };
    }
  }

  // Type-specific validation
  const stringAnswer = String(answer);
  const pattern = question.validationPattern || getValidationPattern(question.type);

  if (pattern && stringAnswer) {
    const regex = new RegExp(pattern, 'i');
    if (!regex.test(stringAnswer)) {
      return {
        isValid: false,
        error: `Invalid format for ${question.type.replace('_', ' ')}`,
      };
    }
  }

  // Multiple choice validation
  if (question.type === 'multiple_choice' && question.options) {
    if (!question.options.some(opt =>
      opt.toLowerCase().includes(stringAnswer.toLowerCase()) ||
      stringAnswer.toLowerCase().includes(opt.toLowerCase())
    )) {
      return {
        isValid: false,
        error: `Please select from: ${question.options.join(', ')}`,
      };
    }
  }

  // Yes/No validation
  if (question.type === 'yes_no') {
    const normalized = stringAnswer.toLowerCase();
    if (!['yes', 'no', 'y', 'n', 'true', 'false'].includes(normalized)) {
      return { isValid: false, error: 'Please answer Yes or No' };
    }
  }

  return { isValid: true };
}
