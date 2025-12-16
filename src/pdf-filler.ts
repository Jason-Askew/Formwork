/**
 * PDF Form Filler
 *
 * Fills PDF form fields with collected answers
 */

import { PDFDocument, PDFTextField, PDFCheckBox, PDFDropdown, PDFRadioGroup } from 'pdf-lib';
import { writeFile, mkdir } from 'fs/promises';
import { existsSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Directory for completed forms
const COMPLETED_FORMS_DIR = join(__dirname, '..', 'completed_forms');

export interface FieldMapping {
  questionId: string;
  pdfFieldName: string;
}

export interface FillResult {
  success: boolean;
  filename: string;
  filepath: string;
  downloadUrl?: string;
  fieldsFilled: number;
  fieldsTotal: number;
  errors: string[];
}

/**
 * Extended field info with additional metadata
 */
export interface PDFFieldInfo {
  name: string;
  type: string;
  value?: string;
  // Additional metadata
  tooltip?: string;
  options?: string[];
  maxLength?: number;
  isReadOnly?: boolean;
  isRequired?: boolean;
  pageNumber?: number;
  rect?: { x: number; y: number; width: number; height: number };
}

/**
 * Get all form fields from a PDF with extended metadata
 */
export async function getPDFFormFields(pdfBytes: Buffer): Promise<PDFFieldInfo[]> {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const form = pdfDoc.getForm();
  const fields = form.getFields();
  const pages = pdfDoc.getPages();

  return fields.map(field => {
    let value: string | undefined;
    let options: string[] | undefined;
    let maxLength: number | undefined;

    if (field instanceof PDFTextField) {
      value = field.getText() || undefined;
      maxLength = field.getMaxLength();
    } else if (field instanceof PDFCheckBox) {
      value = field.isChecked() ? 'checked' : 'unchecked';
    } else if (field instanceof PDFDropdown) {
      const selected = field.getSelected();
      value = selected.length > 0 ? selected[0] : undefined;
      options = field.getOptions();
    } else if (field instanceof PDFRadioGroup) {
      options = field.getOptions();
      value = field.getSelected();
    }

    // Get widget annotations for position info
    const widgets = field.acroField.getWidgets();
    let pageNumber: number | undefined;
    let rect: { x: number; y: number; width: number; height: number } | undefined;

    if (widgets.length > 0) {
      const widget = widgets[0];
      const widgetRect = widget.getRectangle();
      rect = {
        x: widgetRect.x,
        y: widgetRect.y,
        width: widgetRect.width,
        height: widgetRect.height,
      };

      // Find which page this widget is on
      const widgetPage = widget.P();
      if (widgetPage) {
        for (let i = 0; i < pages.length; i++) {
          if (pages[i].ref === widgetPage) {
            pageNumber = i + 1;
            break;
          }
        }
      }
    }

    // Try to get the alternate name (tooltip/description)
    let tooltip: string | undefined;
    try {
      const altName = field.acroField.dict.get(pdfDoc.context.obj('TU'));
      if (altName) {
        tooltip = altName.toString();
      }
    } catch {
      // No tooltip available
    }

    return {
      name: field.getName(),
      type: field.constructor.name.replace('PDF', '').replace('Field', ''),
      value,
      tooltip,
      options,
      maxLength,
      isReadOnly: field.isReadOnly(),
      pageNumber,
      rect,
    };
  });
}

/**
 * Get form fields grouped by page with nearby text context
 */
export async function getPDFFormFieldsWithContext(pdfBytes: Buffer): Promise<{
  fields: PDFFieldInfo[];
  pageCount: number;
}> {
  const fields = await getPDFFormFields(pdfBytes);
  const pdfDoc = await PDFDocument.load(pdfBytes);

  return {
    fields,
    pageCount: pdfDoc.getPageCount(),
  };
}

/**
 * Fill a PDF form with the provided answers
 *
 * @param pdfBytes - Original PDF as Buffer
 * @param answers - Map of question IDs to answers
 * @param fieldMappings - Optional mappings from question IDs to PDF field names
 * @param baseUrl - Base URL for download links
 */
export async function fillPDFForm(
  pdfBytes: Buffer,
  answers: Map<string, { value: any; isValid: boolean }>,
  fieldMappings?: FieldMapping[],
  baseUrl?: string
): Promise<FillResult> {
  const errors: string[] = [];
  let fieldsFilled = 0;

  try {
    const pdfDoc = await PDFDocument.load(pdfBytes);
    const form = pdfDoc.getForm();
    const fields = form.getFields();
    const fieldsTotal = fields.length;

    // Create a map of PDF field names for quick lookup
    const pdfFieldNames = new Set(fields.map(f => f.getName()));

    // If we have explicit mappings, use them
    if (fieldMappings && fieldMappings.length > 0) {
      for (const mapping of fieldMappings) {
        const answer = answers.get(mapping.questionId);
        if (!answer || !answer.isValid) continue;

        try {
          const filled = fillField(form, mapping.pdfFieldName, answer.value);
          if (filled) fieldsFilled++;
        } catch (err) {
          errors.push(`Failed to fill field ${mapping.pdfFieldName}: ${err}`);
        }
      }
    } else {
      // Try to match question IDs directly to field names
      for (const [questionId, answer] of answers) {
        if (!answer.isValid) continue;

        // Try exact match first
        if (pdfFieldNames.has(questionId)) {
          try {
            const filled = fillField(form, questionId, answer.value);
            if (filled) fieldsFilled++;
          } catch (err) {
            errors.push(`Failed to fill field ${questionId}: ${err}`);
          }
        }
      }
    }

    // Flatten form to prevent further editing (optional)
    // form.flatten();

    // Ensure completed_forms directory exists
    if (!existsSync(COMPLETED_FORMS_DIR)) {
      await mkdir(COMPLETED_FORMS_DIR, { recursive: true });
    }

    // Generate unique filename
    const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `filled_form_${timestamp}.pdf`;
    const filepath = join(COMPLETED_FORMS_DIR, filename);

    // Save the filled PDF
    const filledPdfBytes = await pdfDoc.save();
    await writeFile(filepath, filledPdfBytes);

    // Build download URL
    const downloadUrl = baseUrl ? `${baseUrl}/downloads/${filename}` : undefined;

    return {
      success: true,
      filename,
      filepath,
      downloadUrl,
      fieldsFilled,
      fieldsTotal,
      errors,
    };
  } catch (err) {
    return {
      success: false,
      filename: '',
      filepath: '',
      fieldsFilled: 0,
      fieldsTotal: 0,
      errors: [`Failed to process PDF: ${err}`],
    };
  }
}

/**
 * Fill a single form field
 */
function fillField(form: ReturnType<PDFDocument['getForm']>, fieldName: string, value: any): boolean {
  try {
    const field = form.getField(fieldName);

    if (field instanceof PDFTextField) {
      field.setText(String(value));
      return true;
    } else if (field instanceof PDFCheckBox) {
      const shouldCheck = value === true || value === 'true' || value === 'yes' || value === 'Yes' || value === 'checked';
      if (shouldCheck) {
        field.check();
      } else {
        field.uncheck();
      }
      return true;
    } else if (field instanceof PDFDropdown) {
      field.select(String(value));
      return true;
    } else if (field instanceof PDFRadioGroup) {
      field.select(String(value));
      return true;
    }

    return false;
  } catch {
    return false;
  }
}

/**
 * List all completed forms
 */
export async function listCompletedForms(): Promise<string[]> {
  const { readdir } = await import('fs/promises');

  if (!existsSync(COMPLETED_FORMS_DIR)) {
    return [];
  }

  const files = await readdir(COMPLETED_FORMS_DIR);
  return files.filter(f => f.endsWith('.pdf'));
}

/**
 * Get path to a completed form
 */
export function getCompletedFormPath(filename: string): string | null {
  const filepath = join(COMPLETED_FORMS_DIR, filename);

  // Security check - prevent directory traversal
  if (!filepath.startsWith(COMPLETED_FORMS_DIR)) {
    return null;
  }

  if (!existsSync(filepath)) {
    return null;
  }

  return filepath;
}
