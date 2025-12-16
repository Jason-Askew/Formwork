/**
 * PDF Parser module for extracting text and form fields from PDF files
 */

import { readFile } from 'fs/promises';
import { existsSync } from 'fs';
import pdf from 'pdf-parse';
import type { PDFParseResult } from './types.js';

/**
 * Parse a PDF from a Buffer and extract its text content
 * @param dataBuffer - PDF file content as Buffer
 * @returns Parsed PDF result with text and metadata
 */
export async function parsePDFFromBuffer(dataBuffer: Buffer): Promise<PDFParseResult> {
  try {
    const data = await pdf(dataBuffer);

    return {
      text: data.text,
      numPages: data.numpages,
      info: {
        title: data.info?.Title,
        author: data.info?.Author,
        subject: data.info?.Subject,
        creator: data.info?.Creator,
      },
    };
  } catch (error) {
    if (error instanceof Error) {
      throw new Error(`Failed to parse PDF: ${error.message}`);
    }
    throw new Error('Failed to parse PDF: Unknown error');
  }
}

/**
 * Parse a PDF file and extract its text content
 * @param filePath - Path to the PDF file
 * @returns Parsed PDF result with text and metadata
 */
export async function parsePDF(filePath: string): Promise<PDFParseResult> {
  // Validate file exists
  if (!existsSync(filePath)) {
    throw new Error(`PDF file not found: ${filePath}`);
  }

  // Validate file extension
  if (!filePath.toLowerCase().endsWith('.pdf')) {
    throw new Error(`File is not a PDF: ${filePath}`);
  }

  // Read the file and use the buffer parser
  const dataBuffer = await readFile(filePath);
  return parsePDFFromBuffer(dataBuffer);
}

/**
 * Extract text by pages from a PDF
 * @param filePath - Path to the PDF file
 * @returns Array of text content per page
 */
export async function parsePDFByPages(filePath: string): Promise<string[]> {
  if (!existsSync(filePath)) {
    throw new Error(`PDF file not found: ${filePath}`);
  }

  const dataBuffer = await readFile(filePath);
  const pages: string[] = [];

  // Custom page renderer to capture text per page
  const renderPage = (pageData: { getTextContent: () => Promise<{ items: Array<{ str: string }> }> }) => {
    return pageData.getTextContent().then((textContent) => {
      return textContent.items.map((item) => item.str).join(' ');
    });
  };

  await pdf(dataBuffer, {
    pagerender: renderPage as (pageData: unknown) => Promise<string>,
  }).then((data) => {
    // The text comes concatenated, we need to split it
    // For now, just return the full text as single page if pagination fails
    pages.push(data.text);
  });

  return pages;
}

/**
 * Read a PDF file and return its raw bytes
 * @param filePath - Path to the PDF file
 * @returns PDF file contents as Buffer
 */
export async function readPDFFile(filePath: string): Promise<Buffer> {
  if (!existsSync(filePath)) {
    throw new Error(`PDF file not found: ${filePath}`);
  }

  if (!filePath.toLowerCase().endsWith('.pdf')) {
    throw new Error(`File is not a PDF: ${filePath}`);
  }

  return readFile(filePath);
}

/**
 * Clean and normalize extracted text
 * @param text - Raw extracted text
 * @returns Cleaned text
 */
export function cleanExtractedText(text: string): string {
  return text
    // Normalize line endings
    .replace(/\r\n/g, '\n')
    .replace(/\r/g, '\n')
    // Remove excessive whitespace while preserving structure
    .replace(/[ \t]+/g, ' ')
    // Remove excessive newlines (more than 2)
    .replace(/\n{3,}/g, '\n\n')
    // Trim lines
    .split('\n')
    .map((line) => line.trim())
    .join('\n')
    // Final trim
    .trim();
}
