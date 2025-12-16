/**
 * PDF Vision Analyzer
 *
 * Uses OpenAI GPT-4 Vision to analyze PDF form pages and extract
 * human-readable field labels and context.
 */

import OpenAI from 'openai';
import { pdf } from 'pdf-to-img';
import { readFile } from 'fs/promises';
import { getConfig, isOpenAIConfigured } from '../config.js';
import type { PDFFieldInfo } from '../pdf-filler.js';

export interface VisualFieldInfo {
  fieldName: string;
  label: string;
  description: string;
  section?: string;
  position: {
    page: number;
    location: 'top' | 'middle' | 'bottom';
  };
  fieldType: string;
  required: boolean;
  confidence: number;
}

export interface PageAnalysis {
  pageNumber: number;
  sections: string[];
  fields: VisualFieldInfo[];
  rawAnalysis: string;
}

export interface FormAnalysis {
  title: string;
  description: string;
  formType: string;
  pages: PageAnalysis[];
  allFields: VisualFieldInfo[];
}

/**
 * Convert PDF pages to base64 images
 */
async function pdfToImages(pdfBytes: Buffer): Promise<{ page: number; base64: string }[]> {
  const images: { page: number; base64: string }[] = [];
  const maxPages = 20; // Limit to prevent processing too many pages

  let pageNum = 0;
  const document = await pdf(pdfBytes, { scale: 2.0 });

  for await (const image of document) {
    pageNum++;
    if (pageNum > maxPages) break;

    // Convert the image buffer to base64
    const base64 = image.toString('base64');
    images.push({ page: pageNum, base64 });
  }

  return images;
}

/**
 * Analyze a single page with GPT-4 Vision
 */
async function analyzePageWithVision(
  openai: OpenAI,
  imageBase64: string,
  pageNumber: number,
  existingFields: PDFFieldInfo[],
  model: string
): Promise<PageAnalysis> {
  // Create a description of fields on this page for context
  const fieldsOnPage = existingFields.filter(f => f.pageNumber === pageNumber);
  const fieldContext = fieldsOnPage.length > 0
    ? `Known PDF form fields on this page: ${fieldsOnPage.map(f => `"${f.name}" (${f.type})`).join(', ')}`
    : 'No known PDF form fields detected on this page.';

  const prompt = `Analyze this PDF form page and identify all form fields, their labels, and their purpose.

${fieldContext}

For each field you can see in the image, provide:
1. The field label (what the user sees as the question/prompt)
2. A brief description of what information should be entered
3. The section it belongs to (if any)
4. Whether it appears to be required (look for asterisks or "required" text)
5. The type of field (text, checkbox, date, dropdown, signature, etc.)

Also identify:
- The page title or section headers
- Any instructions or help text

Respond in this JSON format:
{
  "sections": ["Section Name 1", "Section Name 2"],
  "fields": [
    {
      "pdfFieldName": "exact PDF field name if known, or null",
      "label": "Human readable label",
      "description": "What information goes here",
      "section": "Section name or null",
      "fieldType": "text|checkbox|date|dropdown|signature|phone|email|address|ssn|currency|number",
      "required": true|false,
      "verticalPosition": "top|middle|bottom"
    }
  ],
  "pageTitle": "Title of this page/section if visible",
  "instructions": "Any instructions visible on this page"
}`;

  const response = await openai.chat.completions.create({
    model,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          {
            type: 'image_url',
            image_url: {
              url: `data:image/png;base64,${imageBase64}`,
              detail: 'high',
            },
          },
        ],
      },
    ],
    max_tokens: 4096,
  });

  const content = response.choices[0]?.message?.content || '{}';

  // Extract JSON from the response (it might be wrapped in markdown code blocks)
  let jsonContent = content;
  const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
  if (jsonMatch) {
    jsonContent = jsonMatch[1];
  }

  let parsed: any;
  try {
    parsed = JSON.parse(jsonContent);
  } catch {
    parsed = { sections: [], fields: [], pageTitle: '', instructions: '' };
  }

  // Convert to our format
  const fields: VisualFieldInfo[] = (parsed.fields || []).map((f: any, index: number) => ({
    fieldName: f.pdfFieldName || `page${pageNumber}_field${index}`,
    label: f.label || 'Unknown field',
    description: f.description || '',
    section: f.section || parsed.pageTitle,
    position: {
      page: pageNumber,
      location: f.verticalPosition || 'middle',
    },
    fieldType: f.fieldType || 'text',
    required: f.required || false,
    confidence: f.pdfFieldName ? 0.9 : 0.7, // Higher confidence if we matched a known field
  }));

  return {
    pageNumber,
    sections: parsed.sections || [],
    fields,
    rawAnalysis: content,
  };
}

/**
 * Analyze a PDF form using GPT-4 Vision
 */
export async function analyzeFormWithVision(
  pdfBytes: Buffer,
  existingFields: PDFFieldInfo[] = []
): Promise<FormAnalysis> {
  if (!isOpenAIConfigured()) {
    throw new Error('OpenAI API key not configured. Set OPENAI_API_KEY environment variable.');
  }

  const config = getConfig();
  const openai = new OpenAI({ apiKey: config.openai.apiKey });

  // Convert PDF to images
  const images = await pdfToImages(pdfBytes);

  if (images.length === 0) {
    throw new Error('Could not convert PDF to images');
  }

  // Analyze each page
  const pageAnalyses: PageAnalysis[] = [];

  for (const img of images) {
    const analysis = await analyzePageWithVision(
      openai,
      img.base64,
      img.page,
      existingFields,
      config.openai.visionModel
    );
    pageAnalyses.push(analysis);
  }

  // Combine all fields
  const allFields = pageAnalyses.flatMap(p => p.fields);

  // Determine form type from field content
  let formType = 'Unknown';
  const fieldLabels = allFields.map(f => f.label.toLowerCase()).join(' ');

  if (fieldLabels.includes('tax') || fieldLabels.includes('income')) {
    formType = 'Tax Form';
  } else if (fieldLabels.includes('insurance') || fieldLabels.includes('policy')) {
    formType = 'Insurance Form';
  } else if (fieldLabels.includes('employment') || fieldLabels.includes('job')) {
    formType = 'Employment Form';
  } else if (fieldLabels.includes('medical') || fieldLabels.includes('health')) {
    formType = 'Medical Form';
  } else if (fieldLabels.includes('bank') || fieldLabels.includes('account')) {
    formType = 'Financial Form';
  } else if (fieldLabels.includes('super') || fieldLabels.includes('retirement')) {
    formType = 'Superannuation Form';
  }

  return {
    title: pageAnalyses[0]?.sections[0] || 'Untitled Form',
    description: `${formType} with ${allFields.length} fields across ${images.length} pages`,
    formType,
    pages: pageAnalyses,
    allFields,
  };
}

/**
 * Analyze a PDF file from path
 */
export async function analyzeFormFileWithVision(
  filePath: string,
  existingFields: PDFFieldInfo[] = []
): Promise<FormAnalysis> {
  const pdfBytes = await readFile(filePath);
  return analyzeFormWithVision(pdfBytes, existingFields);
}
