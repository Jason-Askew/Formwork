/**
 * Field Mapper
 *
 * Maps cryptic PDF field names to human-readable labels
 * using vision analysis and caching.
 */

import type { PDFFieldInfo } from '../pdf-filler.js';
import type { FormAnalysis } from './pdf-vision-analyzer.js';

export interface FieldMapping {
  pdfFieldName: string;
  label: string;
  description: string;
  section?: string;
  fieldType: string;
  required: boolean;
  confidence: number;
  source: 'vision' | 'tooltip' | 'derived' | 'unknown';
}

export interface FieldMappingResult {
  mappings: FieldMapping[];
  unmappedFields: string[];
  mappingRate: number;
}

/**
 * Map PDF fields to vision-analyzed fields
 */
export function mapFieldsToVision(
  pdfFields: PDFFieldInfo[],
  visionAnalysis: FormAnalysis
): FieldMappingResult {
  const mappings: FieldMapping[] = [];
  const mappedFieldNames = new Set<string>();

  // First pass: exact matches by field name
  for (const pdfField of pdfFields) {
    const exactMatch = visionAnalysis.allFields.find(
      vf => vf.fieldName === pdfField.name
    );

    if (exactMatch) {
      mappings.push({
        pdfFieldName: pdfField.name,
        label: exactMatch.label,
        description: exactMatch.description,
        section: exactMatch.section,
        fieldType: exactMatch.fieldType,
        required: exactMatch.required,
        confidence: exactMatch.confidence,
        source: 'vision',
      });
      mappedFieldNames.add(pdfField.name);
    }
  }

  // Second pass: use tooltip if available
  for (const pdfField of pdfFields) {
    if (mappedFieldNames.has(pdfField.name)) continue;

    if (pdfField.tooltip) {
      mappings.push({
        pdfFieldName: pdfField.name,
        label: pdfField.tooltip,
        description: pdfField.tooltip,
        fieldType: mapPdfTypeToFieldType(pdfField.type),
        required: pdfField.isRequired || false,
        confidence: 0.85,
        source: 'tooltip',
      });
      mappedFieldNames.add(pdfField.name);
    }
  }

  // Third pass: position-based matching
  for (const pdfField of pdfFields) {
    if (mappedFieldNames.has(pdfField.name)) continue;

    // Find vision fields on the same page and position
    const candidates = visionAnalysis.allFields.filter(vf => {
      if (pdfField.pageNumber && vf.position.page !== pdfField.pageNumber) {
        return false;
      }

      // Check vertical position match
      if (pdfField.rect) {
        const pdfPosition = pdfField.rect.y > 600 ? 'top' :
                           pdfField.rect.y > 300 ? 'middle' : 'bottom';
        if (vf.position.location !== pdfPosition) {
          return false;
        }
      }

      // Check if not already used
      return !mappings.some(m => m.label === vf.label);
    });

    if (candidates.length === 1) {
      const match = candidates[0];
      mappings.push({
        pdfFieldName: pdfField.name,
        label: match.label,
        description: match.description,
        section: match.section,
        fieldType: match.fieldType,
        required: match.required,
        confidence: 0.6, // Lower confidence for position-based
        source: 'vision',
      });
      mappedFieldNames.add(pdfField.name);
    }
  }

  // Fourth pass: derive labels from field names
  for (const pdfField of pdfFields) {
    if (mappedFieldNames.has(pdfField.name)) continue;

    const derivedLabel = deriveLabel(pdfField.name);
    mappings.push({
      pdfFieldName: pdfField.name,
      label: derivedLabel,
      description: `Field: ${pdfField.name}`,
      fieldType: mapPdfTypeToFieldType(pdfField.type),
      required: pdfField.isRequired || false,
      confidence: 0.3,
      source: 'derived',
    });
    mappedFieldNames.add(pdfField.name);
  }

  const unmappedFields = pdfFields
    .filter(f => !mappedFieldNames.has(f.name))
    .map(f => f.name);

  return {
    mappings,
    unmappedFields,
    mappingRate: mappings.length / pdfFields.length,
  };
}

/**
 * Derive a human-readable label from a field name
 */
function deriveLabel(fieldName: string): string {
  // Remove common prefixes
  let label = fieldName
    .replace(/^(tx|cb|rb|dd|sig|tf|btn)_?/i, '') // Common field type prefixes
    .replace(/^[\d_]+/, '') // Leading numbers/underscores
    .replace(/_/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();

  // If nothing left, use original
  if (!label || label.length < 2) {
    label = `Field ${fieldName}`;
  }

  // Capitalize first letter of each word
  return label
    .split(' ')
    .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

/**
 * Map PDF field type to our field type
 */
function mapPdfTypeToFieldType(pdfType: string): string {
  const type = pdfType.toLowerCase();
  if (type.includes('checkbox')) return 'checkbox';
  if (type.includes('radio')) return 'multiple_choice';
  if (type.includes('dropdown')) return 'dropdown';
  if (type.includes('signature')) return 'signature';
  return 'text';
}

/**
 * Create field mappings without vision analysis (fallback)
 */
export function createBasicFieldMappings(pdfFields: PDFFieldInfo[]): FieldMappingResult {
  const mappings: FieldMapping[] = pdfFields.map(field => ({
    pdfFieldName: field.name,
    label: field.tooltip || deriveLabel(field.name),
    description: field.tooltip || `Enter value for ${field.name}`,
    fieldType: mapPdfTypeToFieldType(field.type),
    required: field.isRequired || false,
    confidence: field.tooltip ? 0.8 : 0.3,
    source: field.tooltip ? 'tooltip' : 'derived' as const,
  }));

  return {
    mappings,
    unmappedFields: [],
    mappingRate: 1.0,
  };
}

/**
 * Merge mappings from multiple sources, preferring higher confidence
 */
export function mergeMappings(...mappingResults: FieldMappingResult[]): FieldMappingResult {
  const mergedMap = new Map<string, FieldMapping>();

  for (const result of mappingResults) {
    for (const mapping of result.mappings) {
      const existing = mergedMap.get(mapping.pdfFieldName);
      if (!existing || mapping.confidence > existing.confidence) {
        mergedMap.set(mapping.pdfFieldName, mapping);
      }
    }
  }

  const mappings = [...mergedMap.values()];

  return {
    mappings,
    unmappedFields: [],
    mappingRate: 1.0,
  };
}
